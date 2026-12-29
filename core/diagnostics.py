"""One bounded, event-local timeline. Only explicitly selected fields are recorded."""
from __future__ import annotations

import time
from collections import deque
from contextvars import ContextVar
from itertools import count

from .turn import existing_reply, reply_state

current_speech = ContextVar("btts_current_speech", default=None)


def elapsed(start):
    return round((time.monotonic() - start) * 1000)


def step(event, stage, status, *, start=None, outcome=None, **fields):
    step_state(existing_reply(event), stage, status, start=start, outcome=outcome, **fields)


def step_state(state, stage, status, *, start=None, outcome=None, **fields):
    row = state.log if state else None
    if row is None:
        return
    ms = elapsed(row["_start"])
    if start is not None:
        fields["ms"] = elapsed(start)
    if outcome:
        row["status"] = outcome
    elif stage == "mode" and status in ("tool", "simple") and row["status"] == "unfinished":
        # A new submission resumes the live timer. Keep the earlier attempt in steps.
        row["status"] = "pending"
    row["ms"] = ms
    row["steps"].append(dict(at=ms, stage=stage, status=status, **fields))


def content(event, key, text):
    state = existing_reply(event)
    row = state.log if state else None
    if row is not None and "content" in row and text:
        row["content"][key] = str(text)[:10000] + ("…（已截断）" if len(str(text)) > 10000 else "")


def record_voice_tool(state, source, *, agent=False):
    """Observe host tool lists only. Providers may still filter tools later."""
    row = state.log
    if row is None or state.mode != "tool" or state.decision != "eligible" or state.attempted:
        return
    # A later request can replace both observations before the final reply.
    row.pop("agent_tool", None)
    if not agent:
        row.pop("request_tool", None)
    key = "agent_tool" if agent else "request_tool"
    tool_set = getattr(source, "tools" if agent else "func_tool", ...)
    # An explicit None means no tools. Absent fields and unfamiliar formats
    # give no evidence about whether the voice tool was available.
    tools = [] if tool_set is None else getattr(tool_set, "tools", None)
    if not isinstance(tools, list):
        return
    for tool in tools:
        name = getattr(tool, "name", None)
        if not isinstance(name, str):
            return
        if name == "send_voice_message":
            row[key] = "listed" if getattr(tool, "active", True) else "disabled"
            return
    row[key] = "missing"


def quote_matched(event, source_turn):
    """A turn may prepare multiple model requests for the same reply."""
    state = existing_reply(event)
    row = state.log if state else None
    if row is not None and "_quote" not in row:
        row["_quote"] = source_turn
        step_state(state, "quote", "matched")


def model_done(event):
    state = existing_reply(event)
    if state and state.model_start is not None:
        start, state.model_start = state.model_start, None
        step(event, "model", "returned", start=start)


class TurnLogs:
    def __init__(self):
        self.rows = deque(maxlen=200)
        self.seq = count(1)
        self.debug = False

    def begin(self, event, plans):
        state = reply_state(event)
        if state.log is not None:
            return
        voice = plans.voice
        start = state.deciding or time.monotonic()
        row = dict(id=next(self.seq), at=round(time.time() * 1000) - elapsed(start), _start=start,
                   bot=str(getattr(event, "get_self_id", lambda: "")() or ""),
                   chat=str(getattr(event, "unified_msg_origin", "") or ""),
                   persona=voice.get("_persona_id", ""),
                   plan=voice.get("_source", ""), preset=voice.get("_preset_id", ""),
                   mode="tool" if plans.get_enable_advanced_tts() else "simple",
                   output=plans.get_output_mode(), status="pending", ms=0, steps=[])
        # Keep display labels with their turn. Looking up the live library on
        # export could attribute an old reply to a renamed or deleted voice.
        if voice.get("_plan_id"):
            preset = plans.routes.presets.get(row["preset"], {})
            row["preset_name"] = preset.get("name", "")
            if plans.get_enable_smart_judge():
                row["tier"] = plans.get_tendency_tier(plans.get_speak_tendency())[0]
        # The presence of this container is the permission for this entire
        # turn. The live switch only applies when the next turn begins.
        if self.debug:
            row["content"] = {}
        self.rows.appendleft(row)
        state.log = row

    def clear(self):
        self.rows.clear()

    def export(self):
        retained = {row["id"] for row in self.rows}
        for row in self.rows:
            data = {k: v for k, v in row.items() if not k.startswith("_")}
            data["content_enabled"] = "content" in row
            # Transcript lookup outlives cleared and evicted diagnostic rows.
            if (source := row.get("_quote")) in retained:
                data["steps"] = [
                    dict(s, source_turn=source) if s["stage"] == "quote" else s for s in row["steps"]
                ]
            if row["status"] in ("pending", "waiting_body"):
                data["ms"] = min(elapsed(row["_start"]), row["ms"] + 60000)
                if data["ms"] - row["ms"] >= 60000:
                    data["status"] = "no_hook" if row["status"] == "waiting_body" else "incomplete_turn"
            yield data
