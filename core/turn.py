"""Coordinate one native voice decision with AstrBot's independent presenter."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from astrbot.api.message_components import Plain

from ..compat import ResultContentType
from ..defaults import MAX_TEXT_FIELD_LEN
from .prompts import PromptBuilder


def normalized(text: str) -> str:
    return "".join(text.split())


def body_text(text: str) -> str:
    if not isinstance(text, str) or len(text) > MAX_TEXT_FIELD_LEN:
        return ""
    return PromptBuilder.extract_tags_from_text(text.strip(), empty_fallback=False)[3].strip()


def narration_of(decision) -> str:
    parts = getattr(decision, "content", None)
    if isinstance(parts, str):
        return parts
    return "".join(
        part.text or "" for part in parts or () if getattr(part, "type", None) == "text"
    )


def _voice_call(call) -> bool:
    fn = call.get("function") if isinstance(call, dict) else getattr(call, "function", None)
    name = fn.get("name") if isinstance(fn, dict) else getattr(fn, "name", None)
    return name == "send_voice_message"


def voice_decision(run):
    """Only the current decision must be independent. Earlier tools may have finished."""
    messages = run.messages
    if len(messages) < 2 or getattr(messages[-2], "role", None) not in ("user", "tool"):
        return None
    decision = messages[-1]
    calls = getattr(decision, "tool_calls", None) or ()
    if getattr(decision, "role", None) != "assistant" or len(calls) != 1:
        return None
    return decision if _voice_call(calls[0]) else None


def plain_text(result) -> str:
    return "".join(c.text or "" for c in getattr(result, "chain", ()) or () if isinstance(c, Plain))


def _is_llm(result) -> bool:
    kind = getattr(result, "result_content_type", None)
    return kind is None or ResultContentType is None or kind == ResultContentType.LLM_RESULT


def _same_text(actual: str, original: str) -> bool:
    text = normalized(actual)
    if not text:
        return False
    if text == normalized(original):
        return True
    clean = normalized(body_text(original))
    return bool(clean) and clean == normalized(body_text(actual))


@dataclass
class VoiceTurn:
    run: Any
    turn: Any
    decision: Any = None
    narration: str = ""
    body: str = ""
    held_result: Any = None
    extra: list = field(default_factory=list)
    sent: set[str] = field(default_factory=set)
    sent_result: Any = None
    completed: bool = False
    spoke: bool = False

    def pending_call(self) -> bool:
        messages = self.run.messages
        calls = getattr(messages[-1], "tool_calls", None) if messages else None
        return any(_voice_call(call) for call in calls or ())

    def capture(self, result) -> bool:
        # The presenter may run before tool entry, during synthesis, or after tool
        # return but before on_agent_done. Never wait here for the producer.
        if self.held_result is not None or not getattr(result, "chain", None):
            return False
        decision = self.decision or voice_decision(self.run)
        if decision is None:
            return False
        narration = narration_of(decision)
        if not narration.strip() or not _is_llm(result) or not _same_text(plain_text(result), narration):
            return False
        self.decision = decision
        self.narration = narration
        self.extra = [c for c in result.chain if not isinstance(c, Plain)]
        self.held_result = result
        result.chain = []
        return True

    def already_sent(self, result=None) -> bool:
        if result is not None:
            return result is self.sent_result and any(
                _same_text(plain_text(result), s) for s in (self.body, self.narration) if s
            )
        return any(normalized(s) in self.sent for s in (self.body, self.narration, body_text(self.narration)) if s)


@dataclass
class FinalBody:
    """The next matching chain is either queued narration or a fresh MessageCompleted."""
    expected: str
    body: str
    speech: Any = None
    extra: list = field(default_factory=list)

    def matches_stream(self, result) -> bool:
        text = plain_text(result)
        return _same_text(text, self.expected) or _same_text(text, self.body)

    def apply(self, result) -> bool:
        if not _is_llm(result) or not getattr(result, "chain", None):
            return False
        # A buffered chain can include earlier tool output. Replace only the
        # matching final text, keeping earlier results and other components.
        indices = [i for i, p in enumerate(result.chain) if isinstance(p, Plain)]
        if not indices:
            return False
        if not _same_text(plain_text(result), self.expected):
            if not _same_text(result.chain[indices[-1]].text or "", self.expected):
                return False
            indices = indices[-1:]
        first = indices[0]
        replaced = set(indices)
        chain = [part for i, part in enumerate(result.chain) if i not in replaced]
        if self.body:
            chain.insert(first, Plain(self.body))
        result.chain = [*chain, *self.extra]
        return True
