"""Event-local observation of native sends and text-only streaming."""
from __future__ import annotations

from collections import Counter

from astrbot.api.message_components import Plain

from .prompts import PromptBuilder
from .turn import plain_text


async def clean_text_stream(stream):
    """Pass ordinary deltas through. Tags and code fences can span deltas."""
    pending = []
    visible = False
    async for chain in stream:
        if getattr(chain, "type", None) == "reasoning":
            yield chain
            continue
        text = plain_text(chain)
        if not pending and not any(c in text for c in "<[`~"):
            visible = visible or bool(text.strip())
            yield chain
        else:
            pending.append(chain)
    if not pending:
        return
    raw = "".join(plain_text(chain) for chain in pending)
    speech, tagged, marker, clean, _ = PromptBuilder.extract_tags_from_text(raw, empty_fallback=False)
    if not tagged and not marker:
        for chain in pending:
            yield chain
        return
    if not visible and not clean:
        clean = " ".join(speech)
    if clean:
        clean = raw[:len(raw) - len(raw.lstrip())] + clean
    for chain in pending:
        parts = []
        for part in chain.chain:
            if not isinstance(part, Plain):
                parts.append(part)
            elif clean:
                parts.append(Plain(clean))
                clean = ""
        if parts:
            yield chain.derive(parts)


def protect_text_stream(event):
    # STREAMING_RESULT bypasses decoration. Filter before the adapter sees
    # deltas, without changing the host streaming preference for text turns.
    send = getattr(event, "send_streaming", None)
    if not callable(send):
        return
    local = "send_streaming" in vars(event)

    async def filtered(generator, *args, **kwargs):
        if event.send_streaming is filtered:
            if local:
                event.send_streaming = send
            else:
                del event.send_streaming
        return await send(clean_text_stream(generator), *args, **kwargs)

    event.send_streaming = filtered


def _plain_ids(chain):
    return Counter(
        id(c) for c in getattr(chain, "chain", ()) or () if isinstance(c, Plain) and (c.text or "").strip()
    )


class BodyReceipt:
    """RespondStage fires after_message_sent even if only an image succeeded.

    Its derived chains reuse the final Plain objects, including after splitting
    and prefixing. Observe only this event, without changing the adapter class.
    """

    def __init__(self, event, result):
        self.result = result
        self.required = None
        self.delivered = Counter()
        self.original = getattr(event, "send", None)
        self.local = "send" in vars(event)

        async def observe(*args, **kwargs):
            if event.get_result() is not result:
                self.restore(event)
                return await self.original(*args, **kwargs)
            # Splitting happens after decoration, before the first send.
            if self.required is None:
                self.required = _plain_ids(result)
            message = args[0] if args else kwargs.get("message", kwargs.get("chain"))
            parts = _plain_ids(message)
            try:
                response = await self.original(*args, **kwargs)
            except BaseException:
                if parts:
                    self.restore(event)
                raise
            if parts and response is not False:
                self.delivered.update(parts)
            if (parts and response is False) or self.complete() or not self.required:
                self.restore(event)
            return response

        self.observe = observe
        if callable(self.original):
            event.send = observe

    def restore(self, event):
        if getattr(event, "send", None) is self.observe:
            if self.local:
                event.send = self.original
            else:
                del event.send

    def complete(self):
        return bool(self.required) and self.required <= self.delivered
