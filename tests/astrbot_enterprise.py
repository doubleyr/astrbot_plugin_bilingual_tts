"""Per-request checks run by astrbot_platforms.py with real AstrBot senders."""
from contextlib import asynccontextmanager
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch


async def check_enterprise(event, path, platform, chat, deliver):
    import aiohttp
    from astrbot.api.message_components import Record
    from astrbot.core.platform.sources.dingtalk import dingtalk_adapter
    from astrbot.core.platform.sources.dingtalk.dingtalk_event import DingtalkMessageEvent
    from astrbot.core.platform.sources.lark import lark_event
    from astrbot.core.platform.sources.webchat.webchat_event import WebChatMessageEvent, webchat_queue_mgr

    # Unsuccessful voice-only turns retain their
    # body. A negative body receipt must never trigger the waiting voice.
    cases = (
        ("ok", "sent"), ("upload", "send"), ("reject", "send"), ("timeout", "unknown"),
        ("empty", "unknown"), ("disable", "blocked"), ("text", "unconfirmed"),
    )

    async def run(target):
        mode = "text_then_voice" if fault == "text" else "voice_only"
        async with chat(target, mode) as plugin:
            await plugin.handle_bilingual_tts(target)
            assert target.get_result().get_plain_text() == ("" if fault == "ok" else "明天见")
            if fault == "text":
                await target.send(target.get_result())
                await plugin.on_after_message_sent(target)
            status = platform.reply_state(target).log["status"]
            assert status == expected, (target.get_platform_name(), fault, status, calls)
            assert bool(plugin.rhythm.group_last_voice_ts) == (fault == "ok" and bool(target.get_group_id()))
            if fault == "text":
                # A synchronous rejection may precede admission to the service.
                assert plugin.synthesis.synthesize_with_custom_tts.await_count <= 1
                assert not platform.reply_state(target).pending
            else:
                plugin.synthesis.synthesize_with_custom_tts.assert_awaited_once()
            assert calls == (["body"] if fault == "text" else ["upload"] if fault in ("upload", "disable")
                             else ["upload", "voice"]), (fault, calls)

    for fault, expected in cases:
        calls = []

        async def upload(request):
            calls.append("upload")
            assert request.request_body.file_type == "opus"
            if fault == "disable":
                target.stop_event()
            return NS(success=lambda: fault != "upload", code=1, msg="offline", data=NS(file_key="k"))

        async def post(request):
            calls.append("body" if request.request_body.msg_type == "post" else "voice")
            if fault == "timeout":
                raise TimeoutError
            if fault == "empty":
                return None
            return NS(success=lambda: fault not in ("reject", "text"), code=1, msg="offline", data=NS(message_id="m"))

        api = NS(file=NS(acreate=upload), message=NS(areply=post))
        target = event(lark_event.LarkMessageEvent, "lark", bot=NS(im=NS(v1=api)), group="55")
        with patch.object(lark_event, "convert_audio_to_opus", AsyncMock(return_value=str(path))):
            await run(target)
        assert api.file.acreate is upload and api.message.areply is post

    for group in ("55", ""):
        for fault, expected in cases:
            calls = []
            adapter = object.__new__(dingtalk_adapter.DingtalkPlatformAdapter)
            adapter.client_id = "fake"
            adapter.config = {"id": "offline"}
            adapter.get_access_token = AsyncMock(return_value="fake")
            adapter._prepare_voice_for_dingtalk = AsyncMock(return_value=(str(path), False))

            @asynccontextmanager
            async def post(session, url, **kwargs):
                if "media/upload" in url:
                    calls.append("upload")
                    if fault == "disable":
                        target.stop_event()
                    data = {"errcode": int(fault == "upload"), "media_id": "fake"}
                else:
                    payload = kwargs["json"]
                    assert (payload.get("openConversationId") == group if group else payload["userIds"] == ["staff"])
                    assert not kwargs["allow_redirects"]
                    calls.append("voice" if payload["msgKey"] == "sampleAudio" else "body")
                    if fault == "timeout":
                        raise TimeoutError
                    data = {} if fault == "empty" else {"processQueryKey": "q"}
                    if fault in ("reject", "text"):
                        data["invalidStaffIdList"] = ["staff"]
                yield NS(status=200, json=AsyncMock(return_value=data))

            incoming = NS(conversation_type="2" if group else "1", conversation_id=group,
                          sender_id="U7", sender_staff_id="staff")
            target = event(DingtalkMessageEvent, "dingtalk", group=group, source=incoming, adapter=adapter)
            with patch.object(aiohttp.ClientSession, "post", post):
                await run(target)
            assert "_send_private_message" not in vars(adapter) and "_send_group_message" not in vars(adapter)

    target = event(WebChatMessageEvent, "webchat")
    original = Record.convert_to_base64

    async def stop_during_conversion(record):
        data = await original(record)
        target.stop_event()
        return data

    async with chat(target, "voice_only") as plugin:
        with patch.object(Record, "convert_to_base64", stop_during_conversion), patch.object(
            webchat_queue_mgr, "put_back_queue", AsyncMock(return_value=True)
        ) as enqueue:
            await plugin.handle_bilingual_tts(target)
            assert platform.reply_state(target).log["status"] == "blocked"
            assert target.get_result().get_plain_text() == "明天见"
            enqueue.assert_not_called()
