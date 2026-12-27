"""Observe Lark and DingTalk replies at the per-request API boundary."""
from __future__ import annotations

import json
from copy import copy
from types import SimpleNamespace

from .platform_receipts import DeliveryUnknown


async def send_lark(event, chain, check):
    from astrbot.core.platform.sources.lark.lark_event import LarkMessageEvent

    client = event.bot.im.v1
    receipt = False

    async def upload(request):
        check()
        return await client.file.acreate(request)

    async def submit(request):
        nonlocal receipt
        if check:
            check()
        reply = await client.message.areply(request)
        if not callable(getattr(reply, "success", None)):
            raise DeliveryUnknown
        if reply.success():
            mid = getattr(getattr(reply, "data", None), "message_id", None)
            receipt = {"message_id": mid} if mid else True
        return reply

    # Use the host's Opus conversion, cleanup, post formatting and reply UUID.
    # Its upload helper can return None on exceptions, including a revoked guard.
    api = SimpleNamespace(file=SimpleNamespace(acreate=upload), message=SimpleNamespace(areply=submit))
    await LarkMessageEvent.send_message_chain(
        chain, SimpleNamespace(im=SimpleNamespace(v1=api)),
        reply_message_id=event.message_obj.message_id, message_type=event.message_obj.type.value,
    )
    if check and not receipt:
        check()
    return receipt


async def _ding_post(token, payload, check):
    """The stock final POST logs HTTP failures and discards even the success JSON."""
    import aiohttp

    route = "groupMessages/send" if "openConversationId" in payload else "oToMessages/batchSend"
    url = f"https://api.dingtalk.com/v1.0/robot/{route}"
    headers = {"x-acs-dingtalk-access-token": token}
    trace = aiohttp.TraceConfig()

    async def ready(*_):
        if check:
            check()

    trace.on_request_headers_sent.append(ready)
    async with aiohttp.ClientSession(trace_configs=[trace]) as session:
        async with session.post(url, headers=headers, json=payload, allow_redirects=False) as response:
            if 400 <= response.status < 500 and response.status != 408:
                return False
            if response.status != 200:
                raise DeliveryUnknown
            try:
                data = await response.json(content_type=None)
            except ValueError as exc:
                raise DeliveryUnknown from exc
    if not isinstance(data, dict):
        raise DeliveryUnknown
    if (data.get("invalidStaffIdList") or data.get("flowControlledStaffIdList")
            or data.get("errcode", 0) not in (0, "0") or data.get("code")):
        return False
    if not data.get("processQueryKey"):
        raise DeliveryUnknown
    return True


async def send_dingtalk(event, chain, check):
    from astrbot.core.platform.astr_message_event import MessageSesion

    # Keep routing, staff mapping, conversion, upload and duration in AstrBot.
    # Capture the requests first so its broad audio exception handler cannot
    # turn a failed or timed-out final submission into an apparent success.
    adapter = copy(event.adapter)
    messages = []

    async def capture(*, robot_code, msg_key, msg_param, open_conversation_id=None, staff_id=None):
        if not robot_code or not (open_conversation_id or staff_id):
            return
        dest = {"openConversationId": open_conversation_id} if open_conversation_id else {"userIds": [staff_id]}
        messages.append(dict(**dest, robotCode=robot_code, msgKey=msg_key,
                             msgParam=json.dumps(msg_param, ensure_ascii=False)))

    async def access_token():
        token = await event.adapter.get_access_token()
        if check:
            check()
        return token

    adapter._send_group_message = adapter._send_private_message = capture
    adapter.get_access_token = access_token
    incoming = event.message_obj.raw_message
    if hasattr(incoming, "conversation_type"):
        await adapter.send_message_chain_with_incoming(incoming, chain)
    else:
        session = MessageSesion(platform_name=event.platform_meta.id,
                                message_type=event.get_message_type(), session_id=event.session_id)
        await adapter.send_by_session(session, chain)
    if check:
        check()
        if len(messages) != 1 or messages[0]["msgKey"] != "sampleAudio":
            return False
    for payload in messages:
        token = await access_token()
        if not token or not await _ding_post(token, payload, check):
            return False
    return bool(messages)
