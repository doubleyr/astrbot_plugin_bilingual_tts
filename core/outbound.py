"""Event-local observation of native sends."""
from __future__ import annotations

import time
from collections import Counter

from astrbot.api.message_components import Plain

from .diagnostics import step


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
        self.start = time.monotonic()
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
            started = time.monotonic()
            try:
                response = await self.original(*args, **kwargs)
            except BaseException as exc:
                if parts:
                    step(event, "body", "failed", start=started, error=type(exc).__name__,
                         outcome="unconfirmed" if getattr(event, "_btts_target_result", None) is result else None)
                    self.restore(event)
                raise
            if parts:
                step(event, "body", "rejected" if response is False else "returned", start=started,
                     parts=sum(parts.values()), required=sum(self.required.values()))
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
