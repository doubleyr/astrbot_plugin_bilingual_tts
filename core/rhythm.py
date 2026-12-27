"""Cooldown reservations, recent transcripts."""

from __future__ import annotations

import time
from collections import Counter

from astrbot.api.event import AstrMessageEvent
from astrbot.api.message_components import Plain, Record

from ..defaults import (
    NEGATED_VOICE_REQUEST,
    INTENT_SPEAK_PATTERN,
    VOICE_HELP_PATTERN,
    MAX_RHYTHM_SESSIONS,
    MAX_SESSION_TRANSCRIPTS,
    VOICE_TRANSCRIPT_TTL_SEC,
)
from .plans import VoicePlans
from .sessions import SessionDirectory
from .diagnostics import TurnLogs, step


class ConversationRhythm:
    def __init__(self, *, plans: VoicePlans, sessions: SessionDirectory):
        self.plans = plans
        self.sessions = sessions
        self.group_last_voice_ts: dict[tuple[str, str], float] = {}
        self._last_cooldown_prune_ts: float = 0.0
        self.voice_transcripts: dict[tuple[str, str], list[tuple[float, str, str]]] = {}
        self.delivery_counts = Counter()
        self.decisions = Counter()
        self.skips = Counter()
        self.started = time.time()
        self.logs = TurnLogs()

    def _get_group_key(self, event: AstrMessageEvent):
        umo, group_id, _, _ = self.sessions.extract_event_identity(event)
        if group_id:
            return self.delivery_key(event, group=True)
        if ":GroupMessage:" in umo or ":group:" in umo.lower():
            return self.delivery_key(event)
        try:
            mtype = getattr(event, "get_message_type", None)
            if callable(mtype):
                mt_str = str(getattr(mtype(), "value", mtype()) or "").lower()
                if "group" in mt_str and umo:
                    return self.delivery_key(event)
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
    ) -> tuple[bool, tuple[str, str] | str, tuple[float, float | None] | None]:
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

    def rollback_group_cooldown(self, gkey, reservation: tuple[float, float | None] | None):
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

    def delivery_key(self, event: AstrMessageEvent, *, group=False):
        umo, group_id, _, canonical = self.sessions.extract_event_identity(event)
        bot = getattr(event, "get_self_id", lambda: "")()
        return (str(bot or ""), (canonical or umo or group_id) if group else umo)

    @staticmethod
    def detect_voice_intent(user_msg: str) -> str:
        if not user_msg:
            return ""
        if NEGATED_VOICE_REQUEST.search(user_msg):
            return "refuse"
        # A question about the feature is not an explicit invitation.
        if VOICE_HELP_PATTERN.search(user_msg):
            return ""
        return "request" if INTENT_SPEAK_PATTERN.search(user_msg) else ""

    @staticmethod
    def threshold(tendency):
        return {25: 4, 50: 3, 75: 2, 100: 1}.get(tendency)

    def allow_intent(self, event, intent):
        if intent == "refuse" or getattr(event, "_btts_intent", "") == "refuse":
            self.skip(event, "refuse")
            return False
        if intent == "request":
            event._btts_force_speak = True
            step(event, "intent", "request", outcome="pending")
        block = getattr(event, "_btts_soft_block", "")
        if block and not getattr(event, "_btts_force_speak", False):
            self.skip(event, block)
            return False
        return True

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
            return mid
        now = time.monotonic()
        cache = self.voice_transcripts
        if key not in cache and len(cache) >= MAX_RHYTHM_SESSIONS:
            cache.pop(min(cache, key=lambda k: cache[k][-1][0]))
        rows = [row for row in cache.get(key, ()) if now - row[0] <= VOICE_TRANSCRIPT_TTL_SEC]
        rows.append((now, mid, speech_text))
        cache[key] = rows[-MAX_SESSION_TRANSCRIPTS:]
        return mid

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
            step(event, "skip", reason, outcome=reason)
            event._btts_skip_counted = True

    def delivery_summary(self):
        c = self.delivery_counts
        return (
            f"语音（本实例）接口正常返回 {c['sent']}，合成失败 {c['synthesis']}，"
            f"发送异常 {c['send']}，未知 {c['unknown']}，忙碌 {c['busy']}，冷却 {c['cooldown']}，"
            f"过期 {c['expired']}，拦截 {c['blocked']}，取消 {c['cancelled']}"
        )

    def clear(self):
        self.logs.clear()
        self.skips.clear()
        self.decisions.clear()
        self.delivery_counts.clear()
        self.voice_transcripts.clear()
        self.group_last_voice_ts.clear()
