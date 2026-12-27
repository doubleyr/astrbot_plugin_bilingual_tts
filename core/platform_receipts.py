"""Native LINE and Satori discard delivery results in send(). Keep them per request."""

from __future__ import annotations

from contextlib import asynccontextmanager
from copy import copy
from types import SimpleNamespace

from astrbot.api.message_components import Plain


class DeliveryUnknown(RuntimeError):
    """A submit may have succeeded. Do not repeat it."""


def native_sender(sender):
    """Only use stock wire formats for the corresponding unmodified send method."""
    method = getattr(sender, "__func__", None)
    module = getattr(method, "__module__", "") or ""
    if module.endswith(".line_event"):
        from astrbot.core.platform.sources.line.line_event import LineMessageEvent

        if method is LineMessageEvent.send:
            return "line"
    if module.endswith(".satori_event"):
        from astrbot.core.platform.sources.satori.satori_event import SatoriPlatformEvent

        if method is SatoriPlatformEvent.send:
            return "satori"
    return ""


class _Status:
    """Observe the response before the host folds HTTP errors and timeouts together."""

    code = None

    def observe(self, request):
        @asynccontextmanager
        async def wrapped(*args, **kwargs):
            async with request(*args, **kwargs) as response:
                self.code = response.status
                yield response
        return wrapped

    def refused(self):
        return self.code is not None and 400 <= self.code < 500 and self.code != 408


async def _record_send(event, chain):
    from astrbot.api import logger
    from astrbot.api.event import AstrMessageEvent

    try:
        await AstrMessageEvent.send(event, chain)
    except Exception:
        logger.warning("平台已接受消息，宿主发送记录更新失败。")


def satori_route(event):
    channel = str(getattr(event, "session_id", "") or "").strip()
    platform = getattr(event, "platform", None)
    user = getattr(event, "user_id", None)
    if not channel or not callable(getattr(getattr(event, "adapter", None), "send_http_request", None)):
        return None
    if not platform or not user:
        # The stock adapter defaults to its first login. An omitted login is
        # unambiguous only when there is exactly one connected account.
        logins = getattr(event.adapter, "logins", ()) or ()
        if len(logins) != 1:
            return None
        platform = logins[0].get("platform")
        user = (logins[0].get("user") or {}).get("id")
    return (channel, platform, user) if platform and user else None


async def send_satori(event, chain, check=None):
    from astrbot.api.message_components import Node, Nodes
    from astrbot.core.platform.sources.satori.satori_adapter import SatoriPlatformAdapter

    parts = []
    for item in chain.chain:
        if isinstance(item, Node):
            content = await event._convert_node_to_satori(item)
        elif isinstance(item, Nodes):
            content = await event._convert_nodes_to_satori(item)
        else:
            content = await event._convert_component_to_satori(item)
        if content:
            parts.append(content)
        elif isinstance(item, Plain) and item.text.strip():
            return False
    if not parts or not (route := satori_route(event)):
        return False
    channel, platform, user = route
    adapter = event.adapter
    status = _Status()
    if (getattr(adapter.send_http_request, "__func__", None) is SatoriPlatformAdapter.send_http_request
            and adapter.session):
        # Never swap the shared adapter's session, even briefly.
        adapter = copy(adapter)
        adapter.session = SimpleNamespace(request=status.observe(adapter.session.request))
    if check:
        check()
    response = await adapter.send_http_request(
        "POST", "/message.create", {"channel_id": channel, "content": "".join(parts)}, platform, user,
    )
    if status.refused() or response is False:
        return False
    messages = response if isinstance(response, list) else [response]
    if not messages:
        raise DeliveryUnknown
    for message in messages:
        if not isinstance(message, dict):
            raise DeliveryUnknown
        if (message.get("error") or message.get("success") is False or message.get("status") == "failed"
                or message.get("retcode", 0) not in (0, "0")):
            return False
        mid = message.get("id")
        if type(mid) not in (int, str) or not str(mid).strip():
            raise DeliveryUnknown
    await _record_send(event, chain)
    return messages[0] if len(messages) == 1 else True


def line_route(event, *, push=False):
    raw = getattr(getattr(event, "message_obj", None), "raw_message", None)
    token = str(raw.get("replyToken") or "").strip() if isinstance(raw, dict) else ""
    api = getattr(event, "line_api", None)
    used = getattr(event, "_btts_line_replied", getattr(event, "_has_send_oper", False))
    if token and not push and not used:
        return getattr(api, "reply_message", None), token, True
    source = raw.get("source") if isinstance(raw, dict) else None
    if isinstance(source, dict):
        key = {"group": "groupId", "room": "roomId", "user": "userId"}.get(source.get("type"))
        target = str(source.get(key) or "").strip() if key else ""
    else:
        group = getattr(event, "get_group_id", None)
        sender = getattr(event, "get_sender_id", None)
        target = str((group() if callable(group) else None) or (sender() if callable(sender) else None) or "").strip()
    return getattr(api, "push_message", None), target, False


async def _line_request(send, target, messages):
    from astrbot.core.platform.sources.line.line_api import LineAPIClient

    status = _Status()
    method = getattr(send, "__func__", None)
    api = getattr(send, "__self__", None)
    if (method in (LineAPIClient.reply_message, LineAPIClient.push_message)
            and getattr(api._post_json, "__func__", None) is LineAPIClient._post_json):
        # Keep the original client's authentication, timeout and shared session.
        # Only this invocation needs to know whether a failed reply can be replaced.
        async def session():
            client = await api._get_session()
            return SimpleNamespace(post=status.observe(client.post))

        local = copy(api)
        local._get_session = session
        result = await method(local, target, messages)
    else:
        result = await send(target, messages)
    if result is True and (status.code is None or 200 <= status.code < 300):
        return True
    if status.refused():
        return False
    raise DeliveryUnknown


async def send_line(event, chain, messages, *, independent=False, body=False):
    # Claim the token before the first await. A fast independent push must
    # leave it available to the body even after the host sets _has_send_oper.
    if not hasattr(event, "_btts_line_replied"):
        event._btts_line_replied = bool(getattr(event, "_has_send_oper", False))
    for start in range(0, len(messages), 5):
        batch = messages[start:start + 5]
        send, target, reply = line_route(event, push=independent)
        if not target or not callable(send):
            return False
        if reply:
            event._btts_line_replied = True
        if not await _line_request(send, target, batch):
            if not (body and reply):
                return False
            # Only an explicit rejection permits the host's text fallback.
            push, recipient, _ = line_route(event, push=True)
            if not recipient or not callable(push) or not await _line_request(push, recipient, batch):
                return False
    await _record_send(event, chain)
    return True


async def send_line_body(event, chain):
    # build_line_messages truncates each Plain to 5000 and drops messages
    # beyond the first five. Retain all the text, including split boundaries.
    messages = []
    for item in chain.chain:
        if not isinstance(item, Plain):
            if converted := await event._component_to_message_object(item):
                messages.append(converted)
            continue
        text = item.text or ""
        if not text.strip():
            continue
        # LINE counts UTF-16 units. Do not split a non-BMP character in two.
        start = units = 0
        for index, char in enumerate(text):
            width = 2 if ord(char) > 0xFFFF else 1
            if units + width > 5000:
                messages.append({"type": "text", "text": text[start:index]})
                start, units = index, 0
            units += width
        messages.append({"type": "text", "text": text[start:]})
    return bool(messages) and await send_line(event, chain, messages, body=True)
