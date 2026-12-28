"""Event-local observation of native sends."""
from __future__ import annotations

import time
from collections import Counter

from astrbot.api.message_components import Plain

from .diagnostics import step
from .enterprise import send_dingtalk, send_lark
from .platform_receipts import (
    DeliveryUnknown, _record_send, native_sender, send_line_body, send_misskey, send_satori, send_wechat,
)
from .turn import reply_state


class DeliveryBlocked(RuntimeError):
    """The event lost permission before submitting the voice to the platform."""


def rejected(response):
    """None is a normal return on many adapters. Explicit failures are not."""
    return response is False or (isinstance(response, dict) and (
        response.get("status") == "failed" or response.get("retcode", 0) not in (0, "0")
    ))


# Stock send() hides failures on these platforms. Use the same observation
# boundary for a single Record and for a Plain chain authorizing that Record.
OBSERVED_SENDERS = {
    "dingtalk": send_dingtalk,
    "lark": send_lark,
    "misskey": send_misskey,
    "wecom": send_wechat,
    "weixin_official_account": send_wechat,
}


async def send_observed(native, event, chain, check=None):
    receipt = await OBSERVED_SENDERS[native](event, chain, check)
    if rejected(receipt):
        return False
    if not receipt:
        raise DeliveryUnknown
    await _record_send(event, chain)
    return receipt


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


async def _webchat_voice(record, message_id, check):
    """WebChat's stock _send awaits conversion and file I/O before posting to the queue."""
    import asyncio
    import base64
    from pathlib import Path
    from uuid import uuid4

    from astrbot.core.platform.sources.webchat.webchat_event import (
        MEDIA_MIME_EXTENSIONS, attachments_dir, detect_audio_mime_type, webchat_queue_mgr,
    )

    audio = base64.b64decode(await record.convert_to_base64())
    suffix = MEDIA_MIME_EXTENSIONS.get(detect_audio_mime_type(audio), ".mp3")
    path = Path(attachments_dir, f"{uuid4().hex}{suffix}")
    check()
    write = asyncio.create_task(asyncio.to_thread(path.write_bytes, audio))
    try:
        await asyncio.shield(write)
        check()
    except asyncio.CancelledError:
        # The executor can still own the file. Only discard it after the writer exits.
        def discard(done):
            if not done.cancelled():
                done.exception()
                path.unlink(missing_ok=True)

        write.add_done_callback(discard)
        raise
    except Exception:
        path.unlink(missing_ok=True)
        raise
    accepted = await webchat_queue_mgr.put_back_queue(str(message_id), {
        "type": "record", "data": f"[RECORD]{path.name}", "streaming": False, "message_id": message_id,
    })
    if not accepted:
        path.unlink(missing_ok=True)
    return accepted


async def send_webchat(event, chain, check=None):
    """Mirror WebChatMessageEvent.send for body/audio chains, retaining queue acceptance."""
    from astrbot.api.event import MessageChain
    from astrbot.core.platform.sources.webchat.webchat_event import WebChatMessageEvent

    message_id = event.message_obj.message_id
    session_id = event.get_extra("view_session_id", event.session_id)
    if reasoning := event._extras.pop("_webchat_pending_reasoning", None):
        await event._send(message_id, MessageChain(type="reasoning").message(reasoning), session_id)
    if check:
        accepted = await _webchat_voice(chain.chain[0], message_id, check)
    else:
        accepted = await WebChatMessageEvent._send(
            message_id, chain, session_id=session_id,
            history_platform_id=event.get_extra("view_history_platform_id", "webchat"),
        )
    if not accepted:
        return False
    await _record_send(event, chain)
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

    def __init__(self, event, result, *, cancel_voice=None, track_body=True):
        self.cancel_voice = cancel_voice
        self.start = time.monotonic()
        self.result = result
        # A LINE observer can exist solely to share a one-shot reply token
        # across notices and attachments. Those sends are not the answer.
        self.remaining = None if track_body else Counter()
        self.required = 0
        self.original = getattr(event, "send", None)
        self.local = "send" in vars(event)
        native = native_sender(self.original)

        async def observe(*args, **kwargs):
            message = args[0] if args else kwargs.get("message", kwargs.get("chain"))
            if event.get_result() is not result or (message is None and is_stock_webchat(self.original)):
                self.restore(event)
                return await self.original(*args, **kwargs)
            # Splitting happens after decoration, before the first send.
            if self.remaining is None:
                self.remaining = _plain_ids(result)
                self.required = self.remaining.total()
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
                elif parts and native in OBSERVED_SENDERS and (self.cancel_voice or native == "misskey"):
                    # The stock methods can silently discard failed components.
                    # Preserve native rich messages without certifying unobserved text.
                    if not all(isinstance(item, Plain) for item in message.chain):
                        response = await self.original(*args, **kwargs)
                        if self.cancel_voice and response is None:
                            raise DeliveryUnknown
                    else:
                        response = await send_observed(native, event, message)
                else:
                    response = await self.original(*args, **kwargs)
            except DeliveryUnknown:
                response, unknown = False, True
            except BaseException as exc:
                if parts and track_body:
                    step(event, "body", "failed", start=started, error=type(exc).__name__,
                         outcome="unconfirmed" if self.cancel_voice else None)
                    self.cancel(event, restore=native != "line")
                raise
            failed = rejected(response)
            # Count only still missing components of this exact result. Another
            # plugin can send a notice or repeat a segment on the same event.
            matched = parts & self.remaining
            if matched or (failed and parts and track_body):
                status = "unknown" if unknown else "rejected" if failed else "returned"
                if not failed:
                    self.remaining -= matched
                step(event, "body", status, start=started,
                     parts=matched.total(), required=self.required,
                     complete=not failed and self.complete(),
                     outcome="unconfirmed" if failed and self.cancel_voice else None)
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
        return bool(self.required) and not self.remaining
