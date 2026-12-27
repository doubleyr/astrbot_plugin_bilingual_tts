"""Coordinate one native voice decision with AstrBot's independent presenter."""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from astrbot.api.message_components import Plain

from ..compat import ResultContentType
from .tags import ReplyText, has_rows, join_fragments, parse_reply, tool_script, trim_body

if TYPE_CHECKING:
    from asyncio import Event

    from .outbound import BodyReceipt
    from .plans import VoiceSnapshot
    from .synthesis import DeferredSpeech


def normalized(text: str) -> str:
    return "".join(text.split())


def _render_rows(chain, body, offsets):
    """Adapters may concatenate Plain components without any separator."""
    if len(offsets) < 2 or not has_rows(body):
        return chain
    output = list(chain)
    starts = iter(offsets)
    end = 0
    for i, part in enumerate(chain):
        if isinstance(part, Plain):
            start = next(starts)
            text = part.text or ""
            if start > end:
                output[i] = Plain(body[end:start] + text)
            end = start + len(text)
    return output


def clean_chain(chain: list, *, fallback=False) -> tuple[ReplyText, list]:
    """Remove controls across text fragments without moving attachments or quotes."""
    if len(chain) == 1 and isinstance(chain[0], Plain):
        answer = parse_reply(chain[0].text or "")
        if answer.changed:
            text = answer.visible if fallback else answer.body
            chain = [Plain(text)] if text else []
        return answer, chain

    texts = [item.text or "" for item in chain if isinstance(item, Plain)]
    removed = []
    joined, offsets = join_fragments(texts)
    answer = parse_reply(joined, removed=removed)
    if not answer.changed:
        return answer, _render_rows(chain, joined, offsets)

    output = []
    starts = iter(offsets)
    index = 0
    for item in chain:
        if not isinstance(item, Plain):
            output.append(item)
            continue
        text = item.text or ""
        pos = next(starts)
        end = pos + len(text)
        start = pos
        keep = []
        while index < len(removed) and removed[index][0] < end:
            left, right = removed[index]
            if left > start:
                keep.append(text[start-pos:left-pos])
            start = right
            if right > end:
                break
            index += 1
        if start < end:
            keep.append(text[start-pos:])
        cleaned = "".join(keep)
        if cleaned.strip():
            output.append(item if cleaned == text else Plain(trim_body(cleaned)))
    # Match later presenter output using the actual surviving components.
    body, offsets = join_fragments([item.text for item in output if isinstance(item, Plain)])
    output = _render_rows(output, body, offsets)
    if fallback and not answer.body:
        first = next(i for i, part in enumerate(chain) if isinstance(part, Plain))
        output.insert(first, Plain(answer.visible))
    return ReplyText(trim_body(body), answer.script, answer.score, changed=True), output


def body_text(text: str) -> str:
    if not isinstance(text, str):
        return ""
    return trim_body(parse_reply(text).body)


def tool_answer(reply_text, speech_text, narration: str) -> str:
    """Recognize an existing answer without inventing one from a script or preamble."""
    if body := body_text(reply_text):
        return body
    answer = parse_reply(narration)
    body = trim_body(answer.body)
    # A paired script identifies the accompanying prose as the answer. It
    # never authorizes speech in tool mode, even when the tool text is empty.
    return body if answer.script or body == tool_script(speech_text) else ""


def narration_of(decision) -> str:
    parts = getattr(decision, "content", None)
    if isinstance(parts, str):
        return parts
    return "".join(
        part.text or "" for part in parts or () if getattr(part, "type", None) == "text"
    )


def _field(value, key):
    return value.get(key) if isinstance(value, dict) else getattr(value, key, None)


def _voice_call(call) -> bool:
    return _field(_field(call, "function"), "name") == "send_voice_message"


def voice_score(raw) -> int | None:
    """JSON numbers may be integral floats. Booleans are not ratings."""
    return int(raw) if type(raw) in (int, float) and raw in (1, 2, 3, 4, 5) else None


def _voice_args(call, smart, narration):
    args = _field(_field(call, "function"), "arguments")
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except (ValueError, RecursionError):
            return "", None
    if not isinstance(args, dict):
        return "", None
    text = args.get("text", "")
    score = voice_score(args.get("score")) if smart else None
    return tool_answer(args.get("reply_text"), text, narration), (text, score)


def voice_decision(run, *, smart=False):
    """Find a voice-only decision and reconcile repeated calls before executing any."""
    messages = run.messages
    if len(messages) < 2 or getattr(messages[-2], "role", None) not in ("user", "tool"):
        return None, False, ""
    decision = messages[-1]
    calls = getattr(decision, "tool_calls", None) or ()
    if getattr(decision, "role", None) != "assistant" or not calls or not all(map(_voice_call, calls)):
        return None, False, ""
    # Distinct answers must go back to the agent. A single shared answer is
    # usable even if the calls disagree on what to speak.
    if len(calls) == 1:
        return decision, False, ""
    narration = narration_of(decision)
    options = [_voice_args(call, smart, narration) for call in calls]
    answers = {body for body, _ in options if body}
    if len(answers) != 1:
        return None, False, ""
    conflict = any(voice != options[0][1] for _, voice in options[1:])
    return decision, conflict, answers.pop()


def plain_text(chain) -> str:
    return "".join(c.text or "" for c in chain if isinstance(c, Plain))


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
    conflicting_voice: bool = False
    narration: str = ""
    body: str = ""
    held_result: Any = None
    held_chain: list = field(default_factory=list)
    sent: set[str] = field(default_factory=set)
    sent_result: Any = None
    presenting: Any = None
    notice: Any = None
    speech: DeferredSpeech | None = None
    spoke: bool = False
    hide_body: bool = False
    tool_timeout: float | None = None

    @property
    def extra(self):
        return [part for part in self.held_chain if not isinstance(part, Plain)]

    def _narration_chain(self):
        if self.held_chain:
            return self.held_chain
        # AstrBot 4.30.5 flattens the history before the tool runs. With a
        # buffered presenter the original parts still precede this tool event.
        events = getattr(self.turn, "_events", ())
        if not isinstance(events, list) or len(events) < 2:
            return []
        message, started = (_field(event, "payload") for event in events[-2:])
        if (_field(message, "type") != "message.completed" or _field(started, "type") != "tool.started"
                or not any(_field(call, "id") == started.call_id for call in self.decision.tool_calls)):
            return []
        return [Plain(part.text) for part in message.content if part.type == "plain"]

    def structured_body(self, body: str) -> str:
        """Restore component boundaries only for the answer selected by the tool."""
        if body != body_text(self.narration):
            return body
        chain = self._narration_chain()
        if len(chain) < 2:
            return body
        answer, _ = clean_chain(chain)
        return answer.body if normalized(answer.body) == normalized(body) else body

    def pending_call(self, *, other_only=False) -> bool:
        messages = self.run.messages
        if not messages:
            return False
        if getattr(messages[-1], "role", None) == "tool":
            return True
        calls = getattr(messages[-1], "tool_calls", None) or ()
        return any(not _voice_call(call) for call in calls) if other_only else bool(calls)

    def remember_notice(self, result):
        # The presenter can replace a pending general result before tool entry.
        if (
            getattr(result, "chain", None)
            and ResultContentType is not None
            and getattr(result, "result_content_type", None) == ResultContentType.GENERAL_RESULT
            and result is not self.sent_result and result is not self.presenting
            and voice_decision(self.run)[0] is not None
        ):
            self.notice = result

    def prepare_result(self, event):
        # None lets ToolExecutor send a pending result. Keep this independent
        # of the final body and never replay a sent or in-flight chain.
        current = event.get_result()
        if getattr(current, "chain", None):
            if current is self.sent_result or current is self.presenting:
                event.clear_result()
            else:
                self.capture(current)
        if (
            self.notice is not None and self.notice is not self.sent_result
            and self.notice is not self.presenting and not getattr(event.get_result(), "chain", None)
        ):
            event.set_result(self.notice)

    def capture(self, result) -> bool:
        # The presenter may run before tool entry, during synthesis, or after tool
        # return but before on_agent_done. Never wait here for the producer.
        if self.held_result is not None or not getattr(result, "chain", None):
            return False
        decision = self.decision or voice_decision(self.run)[0]
        if decision is None:
            return False
        narration = narration_of(decision)
        if not narration.strip() or not _is_llm(result) or not _same_text(plain_text(result.chain), narration):
            return False
        self.decision = decision
        self.narration = narration
        self.held_chain = result.chain
        self.held_result = result
        result.chain = []
        return True

    def already_sent(self) -> bool:
        return bool(self.body) and normalized(self.body) in self.sent

    def record_sent(self, result):
        self.sent_result = result
        if not _is_llm(result):
            return
        # Without a component receipt, sent_any identifies the body only
        # when this result cannot contain a second, independent send.
        if result is not None and result is self.held_result:
            text = self.narration if not self.extra else ""
        elif len(getattr(result, "chain", ()) or ()) == 1:
            text = plain_text(result.chain)
        else:
            return
        if clean := normalized(body_text(text)):
            self.sent.add(clean)

    def queued_narration(self) -> bool:
        return bool(
            self.narration.strip() and self.held_result is None
            and normalized(body_text(self.narration)) not in self.sent
        )


@dataclass
class FinalBody:
    """The next matching chain is either queued narration or a fresh MessageCompleted."""
    expected: str
    body: str
    held_chain: list = field(default_factory=list)

    def _suffix(self, chain, indices):
        # AstrBot appends the components of each buffered message verbatim.
        # Only consume complete Plain components, never a suffix of the query.
        expected = normalized(self.expected)
        end = len(expected)
        for offset in range(len(indices) - 1, -1, -1):
            part = normalized(chain[indices[offset]].text or "")
            if not expected.endswith(part, 0, end):
                break
            end -= len(part)
            if end == 0 and expected:
                return indices[offset:]
        return []

    def apply(self, result) -> bool:
        if not _is_llm(result) or not getattr(result, "chain", None):
            return False
        # A buffered chain can include earlier tool output. Replace only the
        # matching final text, keeping earlier results and other components.
        indices = [i for i, p in enumerate(result.chain) if isinstance(p, Plain)]
        if not indices:
            return False
        matched = self._suffix(result.chain, indices)
        if matched:
            indices = matched
        elif not _same_text(plain_text(result.chain), self.expected):
            # Some presenters have already stripped the speech controls.
            if not _same_text(result.chain[indices[-1]].text or "", self.expected):
                return False
            indices = indices[-1:]
        first, end = indices[0], indices[-1] + 1
        source = self.held_chain or result.chain[first:end]
        attachments = [part for part in source if not isinstance(part, Plain)]
        replacement = ([Plain(self.body)] if self.body else []) + attachments
        if self.body and attachments:
            # An adapter can concatenate the parts verbatim. Reuse their
            # positions only if that would deliver the exact selected text.
            _, cleaned = clean_chain(source)
            if plain_text(cleaned) == self.body:
                replacement = cleaned
        result.chain = result.chain[:first] + replacement + result.chain[end:]
        return True


@dataclass(slots=True, weakref_slot=True, repr=False)
class ReplyState:
    """One event owns its decision, answer and at most one voice attempt."""

    # Request. Only the initial decision can roll the dice.
    voice: VoiceSnapshot | None = None
    mode: str = ""
    decision: str = ""
    threshold: int | None = None
    blocked: str = ""
    skip: str = ""

    # Native agent and presenter run concurrently.
    native: VoiceTurn | None = None
    other_tools: bool = False
    unfinished_tool: bool = False
    tool_running: bool = False
    completed: bool = False
    final: FinalBody | None = None
    answer: ReplyText | None = None

    # Delivery. Take pending speech before awaiting the adapter.
    attempted: bool = False
    tool_sent: bool = False
    pending: DeferredSpeech | None = None
    receipt: BodyReceipt | None = None
    send_unknown: bool = False
    receipt_detail: str = ""
    join: Event | None = None

    # Diagnostics live only as long as the event or its bounded log entry.
    deciding: float | None = None
    model_start: float | None = None
    log: dict | None = None

    def take_pending(self):
        speech, self.pending = self.pending, None
        if self.voice and speech and speech.after_body:
            self.voice.on_revoke = None
        return speech


def existing_reply(event) -> ReplyState | None:
    return getattr(event, "_btts_reply", None)


def voice_allowed(event, plans) -> bool:
    """Apply the same live grant to queue admission, synthesis and platform submission."""
    state = existing_reply(event)
    native = state.native if state else None
    stopped = getattr(event, "is_stopped", None)
    return (
        not plans.closing and plans.still_allowed(event)
        and not (stopped and stopped())
        and not (native and native.turn.cancellation_requested)
    )


def reply_state(event) -> ReplyState:
    state = existing_reply(event)
    if state is None:
        event._btts_reply = state = ReplyState()
    return state
