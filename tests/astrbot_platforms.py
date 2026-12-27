"""Run with AstrBot 4.30.5. Only the network endpoints are substituted."""

import asyncio
import os
import sys
import tempfile
import wave
from contextlib import asynccontextmanager, chdir
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parent))


async def check():
    from aiohttp import ServerDisconnectedError
    from astrbot.api.message_components import Plain
    from astrbot.core.platform.message_type import MessageType
    from astrbot.core.platform.sources.discord.discord_platform_event import (
        DiscordPlatformEvent,
    )
    from astrbot.core.platform.sources.qqofficial.qqofficial_message_event import (
        QQOfficialMessageEvent,
    )
    from astrbot.core.platform.sources.qqofficial_webhook.qo_webhook_event import (
        QQOfficialWebhookMessageEvent,
    )
    from astrbot.core.platform.sources.slack.slack_event import SlackMessageEvent
    from astrbot.core.platform.sources.webchat.webchat_event import (
        WebChatMessageEvent,
        webchat_queue_mgr,
    )
    from botpy.api import BotAPI
    from botpy.errors import ForbiddenError, ServerError
    from botpy.http import BotHttp
    from botpy.message import C2CMessage, GroupMessage

    platform = import_module(ROOT.name + ".core.platforms")
    outbound = import_module(ROOT.name + ".core.outbound")
    path = Path.cwd() / "sample.wav"
    with wave.open(str(path), "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(bytes(3200))

    def event(cls, name, *, source=None, group="", **kwargs):
        message = NS(
            type=MessageType.GROUP_MESSAGE if group else MessageType.FRIEND_MESSAGE,
            sender=NS(user_id="U7", nickname="me"),
            self_id="42",
            message_id="1",
            raw_message=source,
            message=[Plain("晚安")],
            group_id=group,
        )
        return cls(
            "晚安", message, NS(name=name, id="offline"), group or "U7", **kwargs
        )

    async def voice(target):
        return await platform.send_record(
            target, platform.build_voice_record(str(path), "おやすみ"), None
        )

    hook = NS(send=AsyncMock(return_value=NS(id="8")))
    discord = event(
        DiscordPlatformEvent, "discord", client=NS(), interaction_followup_webhook=hook
    )
    assert (await voice(discord)).id == "8"
    assert hook.send.await_args.kwargs["wait"] is True
    hook.send.side_effect = PermissionError("attachments disabled")
    try:
        await voice(discord)
    except PermissionError:
        pass
    else:
        raise AssertionError("Discord hid a failed attachment")
    assert hook.send.await_count == 2
    channel = NS(send=AsyncMock(return_value=NS(id="9")))
    client = NS(get_channel=lambda target: channel if target == 123 else None)
    guild = event(DiscordPlatformEvent, "discord", client=client, group="123")
    assert (await voice(guild)).id == "9"
    assert set(channel.send.await_args.kwargs) == {"files"}
    guild.send = AsyncMock(return_value=False)
    assert await voice(guild) is False
    assert guild.send.await_count == channel.send.await_count == 1

    slack = NS(
        conversations_open=AsyncMock(return_value={"channel": {"id": "D7"}}),
        files_upload_v2=AsyncMock(side_effect=[{"ok": False}, {"ok": True}]),
        chat_postMessage=AsyncMock(),
    )
    dm = event(SlackMessageEvent, "slack", web_client=slack)
    assert await voice(dm) is False
    assert slack.files_upload_v2.await_args.kwargs["channel"] == "D7"
    assert (
        await voice(event(SlackMessageEvent, "slack", group="G1", web_client=slack))
        is True
    )
    assert slack.files_upload_v2.await_args.kwargs["channel"] == "G1"
    slack.conversations_open.assert_awaited_once_with(users="U7")
    slack.chat_postMessage.assert_not_awaited()

    # Send the scheduler's end frame without calling after_message_sent.
    for body_accepted in (True, False, None):
        web = event(WebChatMessageEvent, "webchat")
        done = asyncio.Event()
        outbound.guard_webchat_close(web, done)
        body = web.plain_result("明天见")
        web.set_result(body)
        receipt = outbound.BodyReceipt(web, body)
        if body_accepted:
            webchat_queue_mgr.get_or_create_back_queue("1")
        if body_accepted is not None:
            assert await web.send(body) is body_accepted
        assert receipt.complete() is bool(body_accepted)
        queue = webchat_queue_mgr.get_or_create_back_queue("1")
        closing = asyncio.create_task(web.send(None))
        try:
            await asyncio.sleep(0)
            assert not closing.done()
            assert await voice(web)
        finally:
            done.set()
            await asyncio.wait_for(closing, 1)
            webchat_queue_mgr.remove_back_queue("1")
        assert "send" not in vars(web)
        frames = [queue.get_nowait()["type"] for _ in range(queue.qsize())]
        assert frames == (["plain"] if body_accepted else []) + ["record", "end"], (
            frames
        )

    # Exercise normal uploads and the SDK's own timeout/reset handling, including
    # its nested retry path. A second request would have succeeded.
    for group, cls, name in (
        ("", QQOfficialMessageEvent, "qq_official"),
        ("G1", QQOfficialWebhookMessageEvent, "qq_official_webhook"),
    ):
        source = (
            GroupMessage(None, "e", {"group_openid": group})
            if group
            else C2CMessage(None, "e", {"author": {"user_openid": "U7"}})
        )
        for failure in (
            None,
            TimeoutError,
            ConnectionResetError,
            ServerDisconnectedError,
            ServerError,
            ForbiddenError,
        ):
            calls = []

            @asynccontextmanager
            async def request(*, url, json, calls=calls, failure=failure, **kwargs):
                calls.append((url, json))
                if url.endswith("/files"):
                    reply = {"file_uuid": "id", "file_info": "info", "ttl": 60}
                elif failure and len(calls) == 2:
                    raise failure("simulated failure")
                else:
                    reply = {"id": "out"}
                yield NS(
                    request_info=NS(url=url),
                    headers={"content-type": "application/json"},
                    status=200,
                    json=AsyncMock(return_value=reply),
                )

            http = BotHttp(timeout=1)
            http.check_session = AsyncMock()
            http._session = NS(closed=True, request=request)
            bot = NS(api=BotAPI(http))
            qq = event(cls, name, bot=bot, source=source, group=group)
            original = qq.post_c2c_message
            try:
                result = await voice(qq)
            except RuntimeError:
                assert failure
                assert platform.reply_state(qq).send_unknown == (failure is not ForbiddenError)
            else:
                assert not failure and result["id"] == "out" and qq._has_send_oper
            assert len(calls) == 2
            prefix = "/groups/G1/" if group else "/users/U7/"
            assert (
                calls[0][0].endswith(prefix + "files")
                and calls[0][1]["srv_send_msg"] is False
            )
            assert (
                calls[1][0].endswith(prefix + "messages")
                and calls[1][1]["msg_type"] == 7
            )
            payload = calls[1][1]
            assert payload["msg_id"] == "1" and payload["msg_seq"]
            if not group:
                assert None not in payload.values()
            assert qq.post_c2c_message == original and qq.bot.api._http is http


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O to enable the checks.")
    with (
        tempfile.TemporaryDirectory() as folder,
        chdir(folder),
        patch.dict(os.environ, ASTRBOT_ROOT=folder, ASTRBOT_DISABLE_METRICS="1"),
    ):
        asyncio.run(asyncio.wait_for(check(), 20))
    print("AstrBot offline platform checks passed")
