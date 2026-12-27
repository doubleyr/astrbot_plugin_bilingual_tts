"""Event-local observation of native sends."""
from __future__ import annotations

import time
from collections import Counter

from astrbot.api.message_components import Plain

from .diagnostics import step
from .platform_receipts import DeliveryUnknown, native_sender, send_line_body, send_satori
from .turn import reply_state


class DeliveryBlocked(RuntimeError):
    """The event lost permission before submitting the voice to the platform."""


def rejected(response):
    """None is a normal return on many adapters. Explicit failures are not."""
    return response is False or (isinstance(response, dict) and (
        response.get("status") == "failed" or response.get("retcode", 0) not in (0, "0")
    ))


def is_stock_webchat(sender):
    if getattr(sender, "_btts_webchat", None) is True:
        return True
    method = getattr(sender, "__func__", None)
    if not (getattr(method, "__module__", "") or "").endswith(".webchat_event"):
        return False
    from astrbot.core.platform.sources.webchat.webchat_event import WebChatMessageEvent

    return method is WebChatMessageEvent.send


def guard_webchat_close(event, join):
    """Only hold this request's end frame. Failed body sends may have no callback."""
    original = getattr(event, "send", None)
    if not is_stock_webchat(original):
        return
    local = "send" in vars(event)

    async def send(message):
        if message is None:
            try:
                await join.wait()
            finally:
                if getattr(event, "send", None) is send:
                    if local:
                        event.send = original
                    else:
                        del event.send
        return await original(message)

    send._btts_webchat = True
    event.send = send


async def send_webchat(event, chain):
    """Mirror WebChatMessageEvent.send for body/audio chains, retaining queue acceptance."""
    from astrbot.api import logger
    from astrbot.api.event import AstrMessageEvent, MessageChain
    from astrbot.core.platform.sources.webchat.webchat_event import WebChatMessageEvent

    message_id = event.message_obj.message_id
    session_id = event.get_extra("view_session_id", event.session_id)
    if reasoning := event._extras.pop("_webchat_pending_reasoning", None):
        await event._send(message_id, MessageChain(type="reasoning").message(reasoning), session_id)
    accepted = await WebChatMessageEvent._send(
        message_id, chain, session_id=session_id,
        history_platform_id=event.get_extra("view_history_platform_id", "webchat"),
    )
    if not accepted:
        return False
    try:
        await AstrMessageEvent.send(event, chain)
    except Exception:
        logger.warning("WebChat 已接受消息，宿主发送记录更新失败。")
    return True


def _plain_ids(chain):
    return Counter(
        id(c) for c in getattr(chain, "chain", ()) or () if isinstance(c, Plain) and (c.text or "").strip()
    )


class BodyReceipt:
    """RespondStage fires after_message_sent even if only an image succeeded.

    Its derived chains reuse the final Plain objects, including after splitting
    and prefixing. Observe only this event, without changing the adapter class.
    """

    def __init__(self, event, result, *, cancel_voice=None):
        self.cancel_voice = cancel_voice
        self.start = time.monotonic()
        self.result = result
        self.required = None
        self.delivered = Counter()
        self.original = getattr(event, "send", None)
        self.local = "send" in vars(event)
        native = native_sender(self.original)

        async def observe(*args, **kwargs):
            message = args[0] if args else kwargs.get("message", kwargs.get("chain"))
            if event.get_result() is not result or (message is None and is_stock_webchat(self.original)):
                self.restore(event)
                return await self.original(*args, **kwargs)
            # Splitting happens after decoration, before the first send.
            if self.required is None:
                self.required = _plain_ids(result)
            parts = _plain_ids(message)
            started = time.monotonic()
            unknown = False
            try:
                if native == "line":
                    response = await send_line_body(event, message)
                elif parts and native == "satori":
                    response = await send_satori(event, message)
                elif parts and is_stock_webchat(self.original):
                    response = await send_webchat(event, message)
                else:
                    response = await self.original(*args, **kwargs)
            except DeliveryUnknown:
                response, unknown = False, True
            except BaseException as exc:
                if parts:
                    step(event, "body", "failed", start=started, error=type(exc).__name__,
                         outcome="unconfirmed" if self.cancel_voice else None)
                    self.cancel(event, restore=native != "line")
                raise
            failed = rejected(response)
            if parts:
                status = "unknown" if unknown else "rejected" if failed else "returned"
                step(event, "body", status, start=started,
                     parts=sum(parts.values()), required=sum(self.required.values()),
                     outcome="unconfirmed" if failed and self.cancel_voice else None)
                if not failed:
                    self.delivered.update(parts)
            # LINE sends later segments and attachments through the same
            # one-shot token. Keep observing through the host's final hook.
            if parts and failed:
                self.cancel(event, restore=native != "line")
            elif native != "line" and (self.complete() or not self.required):
                self.restore(event)
            return response

        self.observe = observe
        if callable(self.original):
            event.send = observe

    def cancel(self, event, *, restore=True):
        # Release pending audio now, even when no host callback follows.
        if restore:
            self.restore(event)
        if self.cancel_voice and (speech := reply_state(event).take_pending()):
            self.cancel_voice(speech)

    def restore(self, event):
        if getattr(event, "send", None) is self.observe:
            if self.local:
                event.send = self.original
            else:
                del event.send

    def complete(self):
        return bool(self.required) and self.required <= self.delivered
