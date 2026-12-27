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


async def check_satori_and_line(event, path, platform):
    from astrbot.api.event import ResultContentType
    from astrbot.api.message_components import Image, Plain
    from astrbot.api.provider import LLMResponse, ProviderRequest
    from astrbot.core import astrbot_config, file_token_service
    from astrbot.core.platform.sources.line.line_api import LineAPIClient
    from astrbot.core.platform.sources.line.line_event import LineMessageEvent
    from astrbot.core.platform.sources.satori.satori_adapter import SatoriPlatformAdapter
    from astrbot.core.platform.sources.satori.satori_event import SatoriPlatformEvent
    from astrbot.core.utils import media_utils
    from astrbot_replay import voice_config

    plugin_type = import_module(ROOT.name + ".main").BetterTTSPlugin

    class Config(dict):
        def save_config(self):
            pass

    @asynccontextmanager
    async def chat(target, mode, *, tool=False, body="明天见"):
        config = Config(voice_config(mode, tool=tool, smart=False))
        plugin = plugin_type(NS(get_config=lambda **kw: astrbot_config), config)
        try:
            plugin.synthesis.synthesize_with_custom_tts = AsyncMock(return_value=str(path))
            await plugin.inject_voice_prompt(target, ProviderRequest(prompt="晚安"))
            if tool:
                turn = NS(input=NS(event=target), emit=lambda _: None, cancellation_requested=False)
                run = NS(
                    context=NS(_output_turn=turn, send_to_user=True),
                    run_end_reason="completed",
                    messages=[NS(role="user"), NS(
                        role="assistant", content="过场白",
                        tool_calls=[{"function": {"name": "send_voice_message"}}],
                    )],
                )
                await plugin.begin_voice_turn(target, run)
                assert await plugin.send_voice_message_tool(target, text="おやすみ", reply_text=body) is None
                await plugin.finish_voice_turn(target, run, None)
                result = target.plain_result("过场白")
            else:
                response = LLMResponse(role="assistant", completion_text=body + "<voice>おやすみ</voice>")
                await plugin.strip_voice_tags_from_llm_response(target, response)
                result = target.plain_result(response.completion_text)
            target.set_result(result.set_result_content_type(ResultContentType.LLM_RESULT))
            yield plugin
        finally:
            await plugin.terminate()

    async def deliver(plugin, target):
        await plugin.handle_bilingual_tts(target)
        if target.get_result().chain:
            await target.send(target.get_result())
            await plugin.on_after_message_sent(target)
            await plugin.on_after_message_sent(target)
        await asyncio.wait_for(plugin.delivery.queue.idle.wait(), 2)
        return platform.reply_state(target).log["status"]

    class Http:
        """Observe the actual HTTP payload after the host has split/converted it."""

        closed = False

        def __init__(self, *statuses):
            self.calls = []
            self.statuses = iter(statuses)

        @asynccontextmanager
        async def request(self, method, url, *, json, headers):
            self.calls.append((url.rsplit("/", 1)[-1], json))
            status = next(self.statuses, 200)
            if status is None:
                raise TimeoutError()
            yield NS(
                status=status, text=AsyncMock(return_value="error"),
                json=AsyncMock(return_value=[{"id": "out"}]),
            )

        def post(self, url, **kwargs):
            return self.request("POST", url, **kwargs)

    for receipt, expected in (
        (None, "unknown"), ({}, "unknown"), ([], "unknown"), ([None], "unknown"),
        ({"error": "failed"}, "send"), ([{"id": "s1"}], "sent"),
    ):
        request = AsyncMock(side_effect=[receipt, [{"id": "s2"}]])
        target = event(
            SatoriPlatformEvent, "satori", group="G1", adapter=NS(send_http_request=request),
            source={"login": {"platform": "qq", "user": {"id": "bot"}}},
        )
        async with chat(target, "voice_only") as plugin:
            status = await deliver(plugin, target)
            assert status == expected
            calls = [call.args for call in request.await_args_list]
            assert calls[0][:2] == ("POST", "/message.create")
            assert calls[0][2]["channel_id"] == "G1" and calls[0][3:] == ("qq", "bot")
            assert calls[0][2]["content"].startswith('<audio src="data:audio/')
            assert [args[2]["content"] for args in calls[1:]] == ([] if expected == "sent" else ["明天见"])

    for mode, first, expected in (
        ("voice_only", None, "unknown"), ("voice_only", 403, "send"),
        ("text_then_voice", 403, "unconfirmed"), ("text_then_voice", None, "unconfirmed"),
        ("text_async_voice", 403, "sent"),
    ):
        http = Http(first)
        adapter = SatoriPlatformAdapter({"id": "offline"}, {}, asyncio.Queue())
        adapter.session = http
        target = event(
            SatoriPlatformEvent, "satori", group="G1", adapter=adapter,
            source={"login": {"platform": "qq", "user": {"id": "bot"}}},
        )
        async with chat(target, mode, tool=True) as plugin:
            assert await deliver(plugin, target) == expected
            content = [msg["content"] for _, msg in http.calls]
            assert content.count("明天见") == 1
            assert sum(item.startswith("<audio ") for item in content) == int(expected != "unconfirmed")
            assert adapter.session is http

    target = event(
        SatoriPlatformEvent, "satori", adapter=NS(send_http_request=AsyncMock()),
        source={"login": {"platform": "qq", "user": {"id": "bot"}}},
    )
    target.session_id = ""
    async with chat(target, "voice_only") as plugin:
        assert await deliver(plugin, target) == "unsupported_platform"
        plugin.synthesis.synthesize_with_custom_tts.assert_not_awaited()
        target.adapter.send_http_request.assert_not_awaited()

    source = dict(replyToken="once", source=dict(type="group", groupId="G1", userId="U7"))

    def make_line(*statuses):
        api = LineAPIClient(channel_access_token="", channel_secret="")
        api._session = http = Http(*statuses)
        return event(LineMessageEvent, "line", group="G1", source=source, line_api=api), http

    with patch.object(platform, "line_base", return_value="https://unused.invalid"):
        for mode in ("text_async_voice", "text_then_voice"):
            # Keep the text request in progress until audio has been accepted.
            audio = asyncio.Event()

            async def reply(token, messages):
                if mode == "text_async_voice":
                    await asyncio.wait_for(audio.wait(), 2)
                return True

            async def push(recipient, messages):
                audio.set()
                return True

            api = NS(reply_message=AsyncMock(side_effect=reply), push_message=AsyncMock(side_effect=push))
            target = event(LineMessageEvent, "line", group="G1", source=source, line_api=api)
            async with chat(target, mode) as plugin:
                assert await deliver(plugin, target) == "sent"
                api.reply_message.assert_awaited_once_with("once", [{"type": "text", "text": "明天见"}])
                api.push_message.assert_awaited_once()
                recipient, messages = api.push_message.await_args.args
                assert recipient == "G1" and messages[0]["type"] == "audio"
                token = messages[0]["originalContentUrl"].rsplit("/", 1)[-1]
                clip = Path(await file_token_service.handle_file(token))
                assert clip.stat().st_size > 0
            assert not clip.exists()

        for mode, statuses, expected, channels in (
            ("text_then_voice", (403, 403), "unconfirmed", ["reply", "push"]),
            ("text_then_voice", (None,), "unconfirmed", ["reply"]),
            ("text_then_voice", (400, 200), "sent", ["reply", "push", "push"]),
            ("voice_then_text", (200,), "sent", ["reply", "push"]),
            ("voice_only", (None,), "unknown", ["reply", "push"]),
            ("voice_only", (403,), "send", ["reply", "push"]),
            ("text_async_voice", (403, 403), "sent", ["reply", "push", "push"]),
        ):
            target, http = make_line(*statuses)
            async with chat(target, mode, tool=True) as plugin:
                assert await deliver(plugin, target) == expected
                assert [op for op, _ in http.calls] == channels
                kinds = [msg["messages"][0]["type"] for _, msg in http.calls]
                assert kinds.count("audio") == int(expected != "unconfirmed")
                assert [msg["messages"][0]["text"] for _, msg in http.calls
                        if msg["messages"][0]["type"] == "text"] == ["明天见"] * kinds.count("text")
                assert target.line_api._session is http
                assert all(data.get("replyToken") == "once" if op == "reply" else data["to"] == "G1"
                           for op, data in http.calls)

        # Voice push may finish before the first body call. Still reserve reply
        # for the first text and push all subsequent components, even after failure.
        target, http = make_line(200, None, 200, 200)
        async with chat(target, "text_async_voice", tool=True) as plugin:
            await asyncio.wait_for(plugin.delivery.queue.idle.wait(), 2)
            assert [op for op, _ in http.calls] == ["push"]
            await plugin.handle_bilingual_tts(target)
            result = target.get_result()
            result.chain = [Plain("明天"), Plain("见"), Image.fromURL("https://unused.invalid/a.jpg")]
            for item in result.chain:
                await target.send(result.derive([item]))
            await plugin.on_after_message_sent(target)
            assert [op for op, _ in http.calls] == ["push", "reply", "push", "push"]
            assert [msg["messages"][0]["type"] for _, msg in http.calls] == ["audio", "text", "text", "image"]
            assert target.send.__func__ is LineMessageEvent.send

        # Only an attachment remains after a successful voice-only reply.
        # Missing callbacks must not leak a stale observer into the next result.
        for tool in (True, False):
            target, http = make_line()
            async with chat(target, "voice_only", tool=tool) as plugin:
                result = target.get_result()
                result.chain.append(Image.fromURL("https://unused.invalid/first.jpg"))
                await plugin.handle_bilingual_tts(target)
                assert len(result.chain) == 1 and isinstance(result.chain[0], Image)
                await target.send(result)
                notice = target.plain_result("通知").set_result_content_type(ResultContentType.GENERAL_RESULT)
                target.set_result(notice)
                await plugin.handle_bilingual_tts(target)
                await target.send(notice)
                await plugin.on_after_message_sent(target)
                assert [op for op, _ in http.calls] == ["reply", "push", "push"]
                assert [msg["messages"][0]["type"] for _, msg in http.calls] == ["audio", "image", "text"]
                assert target.send.__func__ is LineMessageEvent.send

        for body, status, expected in (
            ("文" * 5000 + "尾", 200, "sent"),
            ("文" * 4999 + "😀" + "文" * 20000, 200, "sent"),
            ("文" * 25000 + "尾", 403, "unconfirmed"),
        ):
            target, http = make_line(200, status)
            async with chat(target, "text_then_voice", body=body) as plugin:
                assert await deliver(plugin, target) == expected
                chunks = [msg for _, payload in http.calls for msg in payload["messages"]]
                texts = [msg["text"] for msg in chunks if msg["type"] == "text"]
                assert "".join(texts) == body
                assert all(len(text.encode("utf-16-le")) <= 10000 for text in texts)
                assert all(1 <= len(payload["messages"]) <= 5 for _, payload in http.calls)
                assert [msg["type"] for msg in chunks] == ["text"] * len(texts) + ["audio"] * (expected == "sent")

        target, http = make_line()
        target.message_obj.raw_message = dict(replyToken="once", source=dict(type="user"))
        async with chat(target, "text_async_voice") as plugin:
            assert await deliver(plugin, target) == "unsupported_platform"
            plugin.synthesis.synthesize_with_custom_tts.assert_not_awaited()
            assert [op for op, _ in http.calls] == ["reply"]

        for stage in ("conversion", "message"):
            api = NS(reply_message=AsyncMock(return_value=True), push_message=AsyncMock())
            target = event(LineMessageEvent, "line", group="G1", source=source, line_api=api)
            async with chat(target, "voice_only") as plugin:
                original = media_utils.convert_audio_format
                build = target.build_line_messages
                clips = []

                async def convert(src, fmt, dest, **kw):
                    clips.append(Path(dest))
                    await original(src, fmt, dest, **kw)
                    if stage == "conversion":
                        assert plugin.settings.command_update(plugin.config, enable=False)

                async def build_messages(chain):
                    messages = await build(chain)
                    if stage == "message" and messages[0]["type"] == "audio":
                        assert plugin.settings.command_update(plugin.config, enable=False)
                    return messages

                with patch.object(media_utils, "convert_audio_format", convert), (
                    patch.object(target, "build_line_messages", build_messages)
                ):
                    assert await deliver(plugin, target) == "blocked"
                assert len(clips) == 1 and not clips[0].exists()
                api.reply_message.assert_awaited_once_with("once", [{"type": "text", "text": "明天见"}])
                api.push_message.assert_not_awaited()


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

    await check_satori_and_line(event, path, platform)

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
