"""Cooldown reservations, temporary mute and recent transcripts."""

from __future__ import annotations

import time
from typing import Any

from astrbot.api.event import AstrMessageEvent
from astrbot.api.message_components import Plain, Record

from ..defaults import (
    INTENT_MUTE_PATTERN,
    INTENT_SPEAK_PATTERN,
    MAX_RHYTHM_SESSIONS,
    MAX_SESSION_TRANSCRIPTS,
    QUOTED_VOICE_TEXT_PATTERN,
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
        self.session_rhythm: dict[str, dict[str, Any]] = {}
        self.voice_transcripts: dict[str, list[tuple[float, str]]] = {}

    def _get_group_key(self, event: AstrMessageEvent) -> str:
        umo, group_id, _, _ = self.sessions.extract_event_identity(event)
        if group_id:
            return self.get_rhythm_key(event)
        if ":GroupMessage:" in umo or ":group:" in umo.lower():
            return umo
        return ""

    def _prune_expired_cooldowns(self, now: float):
        if len(self.group_last_voice_ts) < 256:
            return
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
        umo, group_id, _, canonical_group_umo = self.sessions.extract_event_identity(event)
        return canonical_group_umo or group_id or umo

    def get_rhythm_state(self, rkey: str) -> dict[str, Any]:
        if not rkey:
            return {
                "consecutive_voice": 0,
                "consecutive_text": 0,
                "mute_until": 0.0,
                "mute_turns": 0,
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
                "mute_until": 0.0,
                "mute_turns": 0,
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
        if INTENT_MUTE_PATTERN.search(user_msg):
            return "mute"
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

    @staticmethod
    def extract_quoted_voice_flag(event: AstrMessageEvent) -> bool:
        msg_obj = getattr(event, "message_obj", None)
        chain = getattr(msg_obj, "message", None) if msg_obj is not None else None
        if not isinstance(chain, (list, tuple)):
            return False
        self_id = ""
        try:
            if hasattr(event, "get_self_id") and callable(event.get_self_id):
                self_id = str(event.get_self_id() or "").strip()
        except Exception:
            pass
        if not self_id and msg_obj is not None:
            self_id = str(getattr(msg_obj, "self_id", "") or "").strip()

        for comp in chain:
            ctype = str(getattr(comp, "type", "") or type(comp).__name__).lower()
            if ctype != "reply":
                continue
            reply_sender = str(
                getattr(comp, "sender_id", "")
                or getattr(comp, "user_id", "")
                or getattr(comp, "qq", "")
                or ""
            ).strip()
            if self_id and reply_sender and reply_sender != self_id:
                continue
            sub_chain = getattr(comp, "chain", None)
            if isinstance(sub_chain, (list, tuple)) and sub_chain:
                has_record = False
                has_text = False
                for sc in sub_chain:
                    sctype = str(getattr(sc, "type", "") or type(sc).__name__).lower()
                    if sctype == "record" or isinstance(sc, Record):
                        has_record = True
                    elif sctype == "plain" or isinstance(sc, Plain):
                        if str(getattr(sc, "text", "") or "").strip():
                            has_text = True
                if has_record and not has_text:
                    return True
            else:
                if getattr(comp, "is_record", False):
                    return True
                qtext = str(getattr(comp, "message_str", "") or getattr(comp, "text", "") or "").strip()
                if qtext and QUOTED_VOICE_TEXT_PATTERN.search(qtext):
                    return True
        return False

    def record_voice_transcript(self, event: AstrMessageEvent, speech_text: str):
        rkey = self.get_rhythm_key(event)
        text = (speech_text or "").strip()
        if not rkey or not text:
            return
        now = time.monotonic()
        if rkey not in self.voice_transcripts and len(self.voice_transcripts) >= MAX_RHYTHM_SESSIONS:
            oldest = min(self.voice_transcripts, key=lambda k: self.voice_transcripts[k][-1][0])
            self.voice_transcripts.pop(oldest)
        buf = self.voice_transcripts.setdefault(rkey, [])
        buf = [(ts, t) for ts, t in buf if (now - ts) <= VOICE_TRANSCRIPT_TTL_SEC]
        buf.append((now, text))
        if len(buf) > MAX_SESSION_TRANSCRIPTS:
            buf = buf[-MAX_SESSION_TRANSCRIPTS:]
        self.voice_transcripts[rkey] = buf

    def get_latest_voice_transcript(self, event: AstrMessageEvent) -> str:
        rkey = self.get_rhythm_key(event)
        if not rkey:
            return ""
        buf = self.voice_transcripts.get(rkey)
        if not buf:
            return ""
        now = time.monotonic()
        valid = [(ts, t) for ts, t in buf if (now - ts) <= VOICE_TRANSCRIPT_TTL_SEC]
        if not valid:
            self.voice_transcripts.pop(rkey, None)
            return ""
        self.voice_transcripts[rkey] = valid
        return valid[-1][1]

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
        rkey = self.get_rhythm_key(event)
        if not rkey:
            return
        state = self.get_rhythm_state(rkey)
        now = time.monotonic()
        state["last_updated"] = now

        if force_speak:
            state["mute_until"] = 0.0
            state["mute_turns"] = 0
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
        self.voice_transcripts.clear()
        self.session_rhythm.clear()
        self.group_last_voice_ts.clear()
