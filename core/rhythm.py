"""Group synthesis intervals and recent transcripts."""

from __future__ import annotations

import time
from collections import Counter, OrderedDict
from dataclasses import dataclass

from astrbot.api.event import AstrMessageEvent
from astrbot.api.message_components import Plain, Record

from ..defaults import (
    MAX_RHYTHM_SESSIONS,
    MAX_SESSION_TRANSCRIPTS,
    VOICE_TRANSCRIPT_TTL_SEC,
)
from .diagnostics import TurnLogs, step
from .platform_receipts import normalized_message_id
from .plans import VoicePlans
from .sessions import SessionDirectory
from .turn import existing_reply, reply_state


@dataclass(slots=True, repr=False)
class _Transcript:
    at: float
    message_id: str
    text: str
    turn: int | None


class ConversationRhythm:
    def __init__(self, *, plans: VoicePlans, sessions: SessionDirectory):
        self.plans = plans
        self.sessions = sessions
        self.group_last_synthesis: dict[tuple[str, str], float] = {}
        self._last_cooldown_prune_ts: float = 0.0
        self.voice_transcripts: OrderedDict[tuple[str, str], list[_Transcript]] = OrderedDict()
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
                value = mtype()
                mt_str = str(getattr(value, "value", value) or "").lower()
                if "group" in mt_str and umo:
                    return self.delivery_key(event)
        except Exception:
            pass
        return ""

    def _prune_expired_cooldowns(self, now: float):
        if len(self.group_last_synthesis) < 256 or (now - self._last_cooldown_prune_ts) < 60.0:
            return
        self._last_cooldown_prune_ts = now
        expired = [k for k, ts in self.group_last_synthesis.items() if (now - ts) >= 3600]
        for k in expired:
            self.group_last_synthesis.pop(k, None)

    def _cooling_down(self, key, now):
        last = self.group_last_synthesis.get(key)
        return last is not None and now - last < self.plans.get_group_cooldown()

    def is_group_in_cooldown(self, event):
        return self._cooling_down(self._get_group_key(event), time.monotonic())

    def try_start_synthesis(self, event):
        """Check and record in one event-loop turn, after admission to the service."""
        key = self._get_group_key(event)
        if not key:
            return True
        now = time.monotonic()
        if self._cooling_down(key, now):
            return False
        # An unlimited plan can still be followed by a plan with an interval.
        self.group_last_synthesis[key] = now
        self._prune_expired_cooldowns(now)
        return True

    def delivery_key(self, event: AstrMessageEvent, *, group=False):
        umo, group_id, _, canonical = self.sessions.extract_event_identity(event)
        bot = getattr(event, "get_self_id", lambda: "")()
        return (str(bot or ""), (canonical or umo or group_id) if group else umo)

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

    def record_voice_transcript(self, event, speech_text, receipt):
        # Stock adapters often return None. Never infer an outgoing ID from the incoming event.
        if receipt is None:
            return
        raw_mid = (
            receipt.get("message_id") or receipt.get("id")
            if isinstance(receipt, dict)
            else getattr(receipt, "message_id", None) or getattr(receipt, "id", None)
        )
        mid = normalized_message_id(raw_mid)
        if not mid or self.plans.closing:
            return
        key = self._transcript_key(event)
        if not key or not speech_text:
            return mid
        now = time.monotonic()
        cache = self.voice_transcripts
        rows = [row for row in cache.pop(key, ()) if now - row.at <= VOICE_TRANSCRIPT_TTL_SEC]
        state = existing_reply(event)
        turn = state.log.get("id") if state and state.log else None
        rows.append(_Transcript(now, mid, speech_text, turn))
        cache[key] = rows[-MAX_SESSION_TRANSCRIPTS:]
        if len(cache) > MAX_RHYTHM_SESSIONS:
            cache.popitem(last=False)
        return mid

    def match_quote(self, event) -> _Transcript | None:
        key = self._transcript_key(event)
        if not key or key not in self.voice_transcripts:
            return None
        chain = getattr(getattr(event, "message_obj", None), "message", None) or []
        replies = [c for c in chain if self._component_type(c) == "reply"]
        if len(replies) != 1:
            return None
        reply = replies[0]
        reply_sender = str(getattr(reply, "sender_id", "") or "").strip()
        # Enforce bot sender check whenever the adapter populates reply.sender_id (e.g. OneBot).
        # Adapters such as QQ Official omit sender_id on Reply, relying on our recorded outgoing ID.
        if reply_sender and reply_sender != key[0]:
            return None
        mid = normalized_message_id(getattr(reply, "id", None))
        if not mid:
            return None
        parts = getattr(reply, "chain", None)
        if parts:
            if not any(isinstance(c, Record) or self._component_type(c) == "record" for c in parts):
                return None
            if any(isinstance(c, Plain) and c.text.strip() for c in parts):
                return None
        now = time.monotonic()
        rows = [row for row in self.voice_transcripts[key] if now - row.at <= VOICE_TRANSCRIPT_TTL_SEC]
        if not rows:
            self.voice_transcripts.pop(key)
            return None
        self.voice_transcripts[key] = rows
        matches = [row for row in rows if row.message_id == mid]
        return matches[0] if len(matches) == 1 else None

    @staticmethod
    def _component_type(component):
        kind = getattr(component, "type", None) or type(component).__name__
        return str(getattr(kind, "value", kind)).lower()

    def skip(self, event, reason):
        if not reply_state(event).skip:
            self.skips[reason] += 1
            step(event, "skip", reason, outcome=reason)
            reply_state(event).skip = reason

    def delivery_summary(self):
        c = self.delivery_counts
        return (
            f"语音（本实例）接口正常返回 {c['sent']}，合成失败 {c['synthesis']}，"
            f"发送异常 {c['send']}，未知 {c['unknown']}，忙碌 {c['busy']}，群聊合成间隔内跳过 {c['cooldown']}，"
            f"过期 {c['expired']}，拦截 {c['blocked']}，取消 {c['cancelled']}"
        )

    def clear(self):
        self.logs.clear()
        self.skips.clear()
        self.decisions.clear()
        self.delivery_counts.clear()
        self.voice_transcripts.clear()
        self.group_last_synthesis.clear()
