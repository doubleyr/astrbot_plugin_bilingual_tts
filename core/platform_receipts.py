"""Per-request receipts for adapters that discard results in send()."""

from __future__ import annotations

import asyncio
import sys
from contextlib import asynccontextmanager, suppress
from copy import copy
from pathlib import Path
from types import SimpleNamespace

from astrbot.api.message_components import Plain


class DeliveryUnknown(RuntimeError):
    """A submit may have succeeded. Do not repeat it."""


def normalized_message_id(value):
    """Use the same opaque identifier for sent receipts and incoming quotes."""
    if type(value) not in (str, int):
        return ""
    mid = str(value).strip()
    return mid if mid != "0" and len(mid) <= 128 and mid.isprintable() else ""


# Late lookup keeps optional adapter SDKs out of unrelated plugin loads.
_NATIVE_SENDERS = {
    "aiocqhttp.aiocqhttp_message_event": "AiocqhttpMessageEvent",
    "dingtalk.dingtalk_event": "DingtalkMessageEvent",
    "discord.discord_platform_event": "DiscordPlatformEvent",
    "kook.kook_event": "KookEvent",
    "lark.lark_event": "LarkMessageEvent",
    "line.line_event": "LineMessageEvent",
    "mattermost.mattermost_event": "MattermostMessageEvent",
    "misskey.misskey_event": "MisskeyPlatformEvent",
    "satori.satori_event": "SatoriPlatformEvent",
    "slack.slack_event": "SlackMessageEvent",
    "telegram.tg_event": "TelegramPlatformEvent",
    "wecom.wecom_event": "WecomPlatformEvent",
    "weixin_official_account.weixin_offacc_event": "WeixinOfficialAccountPlatformEvent",
}


def native_sender(sender, method_name="send"):
    """Only use stock wire formats for the corresponding unmodified send method."""
    method = getattr(sender, "__func__", None)
    module = getattr(method, "__module__", "") or ""
    source = module.removeprefix("astrbot.core.platform.sources.")
    if name := _NATIVE_SENDERS.get(source):
        cls = getattr(sys.modules.get(module), name, None)
        registered = getattr(cls, method_name, None)
        if method is getattr(registered, "__func__", registered):
            return source.split(".", 1)[0]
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


def _wechat_result(receipt):
    """An application can reject its sole addressee even with errcode 0."""
    if receipt is False:
        return False
    if not isinstance(receipt, dict) or "errcode" not in receipt:
        raise DeliveryUnknown
    if receipt["errcode"] not in (0, "0") or receipt.get("invaliduser") or receipt.get("unlicenseduser"):
        return False
    return {"message_id": receipt["msgid"]} if receipt.get("msgid") else True


async def send_wechat(event, chain, check=None):
    """Observe WeChat's synchronous API before send() replaces upload errors with text."""
    from wechatpy.exceptions import WeChatClientException

    client, msg = event.client, event.message_obj
    public = event.get_platform_name() == "weixin_official_account"
    kf = not public and hasattr(client, "kf_message")
    if public:
        if not isinstance(msg.raw_message, dict) or msg.raw_message.get("active_send_mode") is not True:
            return False
        from astrbot.core.platform.sources.weixin_official_account import weixin_offacc_event as adapter

        api, route = client.message, (msg.sender.user_id,)
    else:
        from astrbot.core.platform.sources.wecom import wecom_event as adapter

        if kf:
            api, route = client.kf_message, (event.get_sender_id(), event.get_self_id())
        else:
            api, route = client.message, (msg.self_id, msg.session_id)
    if not api or not all(route):
        return False

    if check:
        original = await chain.chain[0].convert_to_file_path()
        converted = await adapter.convert_audio_to_amr(original)

        loop, owner = asyncio.get_running_loop(), asyncio.current_task()

        async def authorize():
            # Plan snapshots and host event state belong to the event loop.
            if owner.done() or owner.cancelling():
                raise asyncio.CancelledError
            check()

        def guarded(call, *args):
            # A queued worker must never start after the event-loop timeout.
            if owner.done() or owner.cancelling():
                raise asyncio.CancelledError
            asyncio.run_coroutine_threadsafe(authorize(), loop).result()
            return call(*args)

        def upload():
            with open(converted, "rb") as media:
                return guarded(client.media.upload, "voice", media)

        try:
            check()
            uploaded = await asyncio.to_thread(upload)
        finally:
            if converted != original:
                with suppress(OSError):
                    Path(converted).unlink()
        if not isinstance(uploaded, dict) or uploaded.get("errcode", 0) not in (0, "0"):
            return False
        media_id = uploaded.get("media_id")
        if not media_id:
            return False

        check()
        try:
            response = _wechat_result(await asyncio.to_thread(guarded, api.send_voice, *route, media_id))
        except OSError as exc:
            raise DeliveryUnknown from exc
    else:
        response = False
        for item in chain.chain:
            for chunk in await event.split_plain(item.text):
                if response and not public:
                    await asyncio.sleep(0.5)
                try:
                    result = await asyncio.to_thread(api.send_text, *route, chunk)
                except WeChatClientException as exc:
                    if not kf or exc.errcode != 40096:
                        raise
                    # The stock KF text route falls back only for an invalid external ID.
                    result = await asyncio.to_thread(client.message.send_text, *reversed(route), chunk)
                response = _wechat_result(result)
                if not response:
                    return False
    return response


def _misskey_once(api):
    """Use the native payload builder and connection pool without its POST retries."""
    from aiohttp import ClientError
    from astrbot.core.platform.sources.misskey.misskey_api import (
        APIConnectionError, APIError, APIRateLimitError, MisskeyAPI,
    )

    if getattr(getattr(api, "_make_request", None), "__func__", None) is not MisskeyAPI._make_request:
        return api

    @asynccontextmanager
    async def post(*args, **kwargs):
        try:
            async with api.session.post(*args, **kwargs, allow_redirects=False) as response:
                yield response
        except APIRateLimitError as exc:
            raise APIError from exc
        except (ClientError, APIConnectionError, OSError) as exc:
            raise DeliveryUnknown from exc

    local = copy(api)
    local._session = SimpleNamespace(closed=False, post=post)
    return local


async def _misskey_native(event, chain, check, kind, recipient):
    from astrbot.core.platform.sources.misskey.misskey_utils import (
        add_at_mention_if_needed, resolve_message_visibility, serialize_message_chain,
    )

    client = event.client
    api = _misskey_once(client.api)
    text, has_at = ("", False) if check else serialize_message_chain(chain.chain)
    text = add_at_mention_if_needed(text, client._user_cache.get(recipient), has_at)
    file_id = None
    if check:
        path = await chain.chain[0].convert_to_file_path()
        check()
        upload = await api.upload_file(path, Path(path).name, client.upload_folder)
        file_id = upload.get("id") if isinstance(upload, dict) else None
        if not file_id:
            return False
        check()
    if kind == "note":
        # Cache entries can already belong to a later turn by the same user.
        raw = event.message_obj.raw_message
        visibility, users = resolve_message_visibility(
            raw_message=raw, self_id=client.bot_self_id, default_visibility=client.default_visibility,
        )
        result = await api.create_note(
            text=text or None, file_ids=[file_id] if file_id else None, reply_id=event.message_obj.message_id,
            local_only=client.local_only, visibility=visibility, visible_user_ids=users,
        )
    else:
        room = kind == "room"
        payload = {"toRoomId" if room else "toUserId": recipient}
        if text:
            payload["text"] = text
        if file_id:
            payload["fileId"] = file_id
        result = await (api.send_room_message if room else api.send_message)(payload)
    if result is False or isinstance(result, dict) and result.get("error"):
        return False
    response = result.get("createdNote") if kind == "note" and isinstance(result, dict) else result
    if not isinstance(response, dict) or not response.get("id"):
        raise DeliveryUnknown
    if file_id and ("fileId" in response or "fileIds" in response):
        if response.get("fileId") != file_id and file_id not in (response.get("fileIds") or []):
            return False
    return response


async def send_misskey(event, chain, check=None):
    """A successful post without the requested file is not a voice receipt."""
    from astrbot.core.platform.message_session import MessageSession
    from astrbot.core.platform.sources.misskey.misskey_adapter import MisskeyPlatformAdapter
    from astrbot.core.platform.sources.misskey.misskey_api import APIConnectionError, APIError
    from astrbot.core.platform.sources.misskey.misskey_event import MisskeyPlatformEvent

    client = event.client
    send = getattr(client, "send_by_session", None)
    if callable(send) and getattr(send, "__func__", None) is not MisskeyPlatformAdapter.send_by_session:
        # A custom transport may expose its own receipt. Call it once, before
        # the stock event method has a chance to swallow a failure.
        session = MessageSession(event.platform_meta.name, event.get_message_type(), event.session_id)
        if check:
            check()
        response = await send(session, chain)
        if response is None:
            raise DeliveryUnknown
    else:
        kind, _, recipient = (event.session_id or "").partition("%")
        valid = kind in ("room", "chat", "note") and recipient not in ("", "unknown") and "%" not in recipient
        if not (valid and callable(send) and client.api):
            if check:
                return False
            await MisskeyPlatformEvent.send(event, chain)
            raise DeliveryUnknown
        try:
            response = await _misskey_native(event, chain, check, kind, recipient)
        except (APIConnectionError, OSError) as exc:
            raise DeliveryUnknown from exc
        except APIError:
            return False
    return response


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
