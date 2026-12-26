"""Cooldown reservations, recent transcripts."""

from __future__ import annotations

import time
from collections import Counter, deque
from typing import Any

from astrbot.api.event import AstrMessageEvent
from astrbot.api.message_components import Plain, Record

from ..defaults import (
    NEGATED_VOICE_REQUEST,
    INTENT_SPEAK_PATTERN,
    MAX_RHYTHM_SESSIONS,
    MAX_SESSION_TRANSCRIPTS,
    VOICE_BOOST_DURATION_SEC,
    VOICE_BOOST_TURNS,
    VOICE_TRANSCRIPT_TTL_SEC,
)
from .plans import VoicePlans
from .sessions import SessionDirectory
from .validation import (
    snap_tendency,
)


class ConversationRhythm:
    def __init__(self, *, plans: VoicePlans, sessions: SessionDirectory):
        self.plans = plans
        self.sessions = sessions
        self.group_last_voice_ts: dict[str, float] = {}
        self._last_cooldown_prune_ts: float = 0.0
        self.session_rhythm: dict[str, dict[str, Any]] = {}
        self.voice_transcripts: dict[tuple[str, str], list[tuple[float, str, str]]] = {}
        self.delivery_counts = Counter()
        self.decisions = Counter()
        self.skips = Counter()
        self.started = time.time()
        self.history = deque(maxlen=60)

    def trace(self, stage, status, **metrics):
        # No message, identity, user-supplied label, response body or credentials.
        self.history.appendleft(dict(at=round(time.time() * 1000), stage=stage, status=status, **metrics))

    def _get_group_key(self, event: AstrMessageEvent) -> str:
        umo, group_id, _, _ = self.sessions.extract_event_identity(event)
        if group_id:
            return self.delivery_key(event)
        if ":GroupMessage:" in umo or ":group:" in umo.lower():
            return umo
        try:
            mtype = getattr(event, "get_message_type", None)
            if callable(mtype):
                mt_str = str(getattr(mtype(), "value", mtype()) or "").lower()
                if "group" in mt_str and umo:
                    return umo
        except Exception:
            pass
        return ""

    def _prune_expired_cooldowns(self, now: float):
        if len(self.group_last_voice_ts) < 256 or (now - self._last_cooldown_prune_ts) < 60.0:
            return
        self._last_cooldown_prune_ts = now
        expired = [k for k, ts in self.group_last_voice_ts.items() if (now - ts) >= 3600]
        for k in expired:
            self.group_last_voice_ts.pop(k, None)

    def is_group_in_cooldown(self, event: AstrMessageEvent) -> bool:
        cooldown = self.plans.get_group_cooldown()
        if cooldown <= 0:
            return False
        gkey = self._get_group_key(event)
        if not gkey:
            return False
        last_ts = self.group_last_voice_ts.get(gkey)
        return last_ts is not None and (time.monotonic() - last_ts) < cooldown

    def try_reserve_group_cooldown(
        self, event: AstrMessageEvent
    ) -> tuple[bool, str, tuple[float, float | None] | None]:
        """原子预占群冷却时间槽，防止高并发群聊多条消息同时绕过冷却。"""
        cooldown = self.plans.get_group_cooldown()
        if cooldown <= 0:
            return True, "", None
        gkey = self._get_group_key(event)
        if not gkey:
            return True, "", None
        now = time.monotonic()
        self._prune_expired_cooldowns(now)
        prev_ts = self.group_last_voice_ts.get(gkey)
        if prev_ts is not None and (now - prev_ts) < cooldown:
            return False, gkey, None
        self.group_last_voice_ts[gkey] = now
        return True, gkey, (now, prev_ts)

    def rollback_group_cooldown(self, gkey: str, reservation: tuple[float, float | None] | None):
        if not gkey or reservation is None:
            return
        reserved_at, prev_ts = reservation
        # 旧请求超时期间，另一条消息可能已成功预占下一次冷却。
        if self.group_last_voice_ts.get(gkey) != reserved_at:
            return
        if prev_ts is None:
            self.group_last_voice_ts.pop(gkey, None)
        else:
            self.group_last_voice_ts[gkey] = prev_ts

    def get_rhythm_key(self, event: AstrMessageEvent) -> str:
        return self.delivery_key(event)

    def delivery_key(self, event: AstrMessageEvent) -> str:
        umo, group_id, _, canonical_group_umo = self.sessions.extract_event_identity(event)
        return canonical_group_umo or group_id or umo

    def get_rhythm_state(self, rkey: str) -> dict[str, Any]:
        if not rkey:
            return {
                "consecutive_voice": 0,
                "consecutive_text": 0,
                "boost_until": 0.0,
                "boost_turns": 0,
                "last_updated": time.monotonic(),
            }
        state = self.session_rhythm.get(rkey)
        if state is None:
            if len(self.session_rhythm) >= MAX_RHYTHM_SESSIONS:
                oldest = min(
                    self.session_rhythm.items(),
                    key=lambda kv: float(kv[1].get("last_updated") or 0.0),
                )[0]
                self.session_rhythm.pop(oldest, None)
            state = {
                "consecutive_voice": 0,
                "consecutive_text": 0,
                "boost_until": 0.0,
                "boost_turns": 0,
                "last_updated": time.monotonic(),
            }
            self.session_rhythm[rkey] = state
        return state

    @staticmethod
    def detect_voice_intent(user_msg: str) -> str:
        if not user_msg:
            return ""
        if NEGATED_VOICE_REQUEST.search(user_msg):
            return ""
        if INTENT_SPEAK_PATTERN.search(user_msg):
            return "speak"
        return ""

    @staticmethod
    def is_incoming_voice_event(event: AstrMessageEvent) -> bool:
        if getattr(event, "is_voice", False):
            return True
        msg_obj = getattr(event, "message_obj", None)
        chain = getattr(msg_obj, "message", None) if msg_obj is not None else None
        if isinstance(chain, (list, tuple)):
            for comp in chain:
                if isinstance(comp, Record):
                    return True
                ctype = str(getattr(comp, "type", "") or type(comp).__name__).lower()
                if ctype == "record":
                    return True
        return False

    def _transcript_key(self, event):
        # Keep isolated sessions distinct even though cooldowns are group-wide.
        umo, _, _, _ = self.sessions.extract_event_identity(event)
        try:
            bot = str(event.get_self_id() or "").strip()
        except Exception:
            return None
        if not umo or not bot or bot == "0":
            return None
        return bot, umo

    @staticmethod
    def _message_id(value):
        if type(value) not in (str, int):
            return ""
        mid = str(value).strip()
        return mid if mid != "0" and len(mid) <= 128 else ""

    def record_voice_transcript(self, event, speech_text, receipt):
        # Stock adapters often return None. Never infer an outgoing ID from the incoming event.
        if receipt is None:
            return
        raw_mid = (
            receipt.get("message_id") or receipt.get("id")
            if isinstance(receipt, dict)
            else getattr(receipt, "message_id", None) or getattr(receipt, "id", None)
        )
        mid = self._message_id(raw_mid)
        if not mid or self.plans.closing:
            return
        key = self._transcript_key(event)
        if not key or not speech_text:
            return
        now = time.monotonic()
        cache = self.voice_transcripts
        if key not in cache and len(cache) >= MAX_RHYTHM_SESSIONS:
            cache.pop(min(cache, key=lambda k: cache[k][-1][0]))
        rows = [row for row in cache.get(key, ()) if now - row[0] <= VOICE_TRANSCRIPT_TTL_SEC]
        rows.append((now, mid, speech_text))
        cache[key] = rows[-MAX_SESSION_TRANSCRIPTS:]

    def quoted_transcript(self, event):
        key = self._transcript_key(event)
        if not key or key not in self.voice_transcripts:
            return ""
        chain = getattr(getattr(event, "message_obj", None), "message", None) or []
        replies = [c for c in chain if self._component_type(c) == "reply"]
        if len(replies) != 1:
            return ""
        reply = replies[0]
        reply_sender = str(getattr(reply, "sender_id", "") or "").strip()
        # Enforce bot sender check whenever the adapter populates reply.sender_id (e.g. OneBot).
        # Adapters such as QQ Official omit sender_id on Reply, relying on our recorded outgoing ID.
        if reply_sender and reply_sender != key[0]:
            return ""
        mid = self._message_id(getattr(reply, "id", None))
        if not mid:
            return ""
        parts = getattr(reply, "chain", None)
        if parts:
            if not any(isinstance(c, Record) or self._component_type(c) == "record" for c in parts):
                return ""
            if any(isinstance(c, Plain) and c.text.strip() for c in parts):
                return ""
        now = time.monotonic()
        rows = [row for row in self.voice_transcripts[key] if now - row[0] <= VOICE_TRANSCRIPT_TTL_SEC]
        if not rows:
            self.voice_transcripts.pop(key)
            return ""
        self.voice_transcripts[key] = rows
        matches = [text for _, message_id, text in rows if message_id == mid]
        return matches[0] if len(matches) == 1 else ""

    @staticmethod
    def _component_type(component):
        kind = getattr(component, "type", None) or type(component).__name__
        return str(getattr(kind, "value", kind)).lower()

    def skip(self, event, reason):
        if not getattr(event, "_btts_skip_counted", False):
            self.skips[reason] += 1
            self.trace("skip", reason)
            event._btts_skip_counted = True

    def delivery_summary(self):
        c = self.delivery_counts
        return (
            f"后置语音（本实例）接口正常返回 {c['sent']}，合成失败 {c['synthesis']}，"
            f"发送异常 {c['send']}，忙碌 {c['busy']}，冷却 {c['cooldown']}，"
            f"过期 {c['expired']}，拦截 {c['blocked']}，取消 {c['cancelled']}"
        )

    @staticmethod
    def _base_threshold_from_tendency(tendency: int) -> int:
        val = snap_tendency(tendency, 50)
        if val >= 100:
            return 1
        if val >= 75:
            return 2
        if val >= 50:
            return 3
        return 4

    def compute_effective_threshold(
        self,
        tendency: int,
        state: dict[str, Any],
        is_voice_in: bool,
        force_speak: bool,
    ) -> tuple[int, list[str]]:
        if force_speak:
            return 1, ["用户明确要求发语音"]
        if tendency >= 100:
            return 1, ["总是"]
        base = threshold = self._base_threshold_from_tendency(tendency)
        reasons: list[str] = []
        now = time.monotonic()

        if is_voice_in:
            threshold -= 1
            reasons.append("对方发来语音")

        boost_active = int(state.get("boost_turns") or 0) > 0 and now < float(
            state.get("boost_until") or 0.0
        )
        if boost_active:
            threshold -= 1
            reasons.append("语音活跃加分期")
        else:
            consec_v = int(state.get("consecutive_voice") or 0)
            if consec_v >= 2:
                threshold += 2
                reasons.append("连续语音收敛")
            elif consec_v == 1:
                threshold += 1
                reasons.append("刚发过语音收敛")

        if int(state.get("consecutive_text") or 0) >= 3:
            threshold -= 1
            reasons.append("连续纯文字冒泡")

        # 收敛与加分不能把中间档推到相隔多档的行为。
        return max(base - 1, min(base + 1, threshold)), reasons

    def update_rhythm_after_turn(
        self, event: AstrMessageEvent, spoke_voice: bool, force_speak: bool = False
    ):
        if getattr(event, "_btts_rhythm_updated", False):
            return
        rkey = self.get_rhythm_key(event)
        if not rkey:
            return
        event._btts_rhythm_updated = True
        state = self.get_rhythm_state(rkey)
        now = time.monotonic()
        state["last_updated"] = now

        if force_speak:
            state["boost_until"] = now + VOICE_BOOST_DURATION_SEC
            state["boost_turns"] = VOICE_BOOST_TURNS if self.plans.get_speak_tendency() else 0
            state["consecutive_voice"] = 0
            state["consecutive_text"] = 0
            return

        if int(state.get("boost_turns") or 0) > 0:
            state["boost_turns"] = max(0, int(state["boost_turns"]) - 1)
            if state["boost_turns"] == 0 or now >= float(state.get("boost_until") or 0.0):
                state["boost_until"] = 0.0
                state["boost_turns"] = 0

        if spoke_voice:
            state["consecutive_voice"] = int(state.get("consecutive_voice") or 0) + 1
            state["consecutive_text"] = 0
        else:
            state["consecutive_voice"] = 0
            state["consecutive_text"] = int(state.get("consecutive_text") or 0) + 1

    def clear(self):
        self.history.clear()
        self.skips.clear()
        self.decisions.clear()
        self.delivery_counts.clear()
        self.voice_transcripts.clear()
        self.session_rhythm.clear()
        self.group_last_voice_ts.clear()
