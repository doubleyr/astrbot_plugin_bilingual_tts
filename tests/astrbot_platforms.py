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


async def check_receipts(event, path, chat, deliver):
    from astrbot.api.message_components import Record
    from astrbot.core.platform.sources.aiocqhttp.aiocqhttp_message_event import AiocqhttpMessageEvent
    from astrbot.core.platform.sources.misskey.misskey_adapter import MisskeyPlatformAdapter
    from astrbot.core.platform.sources.misskey.misskey_api import MisskeyAPI
    from astrbot.core.platform.sources.misskey.misskey_event import MisskeyPlatformEvent
    from astrbot.core.platform.sources.wecom import wecom_event
    from astrbot.core.platform.sources.weixin_official_account import weixin_offacc_event

    for group in ("55", ""):
        for fault, expected in (
            ("", "sent"), ("disable", "blocked"), ("empty", "unknown"), ("deny", "send"), ("no_id", "sent"),
        ):
            calls = []
            original = Record.convert_to_base64

            async def convert(record):
                data = await original(record)
                if fault == "disable":
                    assert not calls and plugin.settings.set_enabled(False)
                return data

            async def post(message, **route):
                calls.append((route, message[0]))
                if message[0]["type"] == "record":
                    if fault == "empty":
                        return None
                    if fault == "deny":
                        return {"retcode": 1}
                    if fault == "no_id":
                        return {"status": "ok", "retcode": 0, "echo": "private"}
                return {"message_id": 17}

            bot = NS(send_group_msg=post, send_private_msg=post)
            target = event(AiocqhttpMessageEvent, "aiocqhttp", bot=bot, group=group)
            target.message_obj.sender.user_id = "7"
            async with chat(target, "voice_only") as plugin:
                with patch.object(Record, "convert_to_base64", convert):
                    assert await deliver(plugin, target) == expected
                assert "send_message" not in vars(target)
                kinds = [msg["type"] for _, msg in calls]
                assert kinds.count("record") == int(fault != "disable")
                assert [msg["data"]["text"] for _, msg in calls if msg["type"] == "text"] == (
                    [] if expected == "sent" else ["明天见"]
                )
                assert all(route == ({"group_id": 55} if group else {"user_id": 7}) for route, _ in calls)
                assert bool(plugin.rhythm.group_last_synthesis) == bool(group)
                if fault == "no_id":
                    row, = plugin.rhythm.logs.export()
                    assert not plugin.rhythm.voice_transcripts and "private" not in str(row)
                    assert any("原生接口" in s.get("detail", "") for s in row["steps"])

    cases = (
        ("voice_only", "", "sent"), ("voice_only", "upload", "send"), ("voice_only", "refused", "send"),
        ("voice_only", "missing", "unknown"), ("voice_only", "timeout", "unknown"),
        ("voice_only", "revoke", "blocked"), ("text_then_voice", "body", "unconfirmed"),
        ("text_then_voice", "", "sent"),
    )
    for kind in ("app", "kf", "public"):
        for mode, fault, expected in cases:
            calls = []
            loop = asyncio.get_running_loop()
            public = kind == "public"
            name = "weixin_official_account" if public else "wecom"
            adapter = weixin_offacc_event if public else wecom_event
            cls = adapter.WeixinOfficialAccountPlatformEvent if public else adapter.WecomPlatformEvent
            converted = path.with_suffix(".amr")

            async def convert(source):
                converted.write_bytes(Path(source).read_bytes())
                return str(converted)

            def upload(media_type, file):
                calls.append(("upload", media_type, file.read(4)))
                if fault == "upload":
                    raise PermissionError("upload rejected")
                if fault == "revoke":
                    loop.call_soon_threadsafe(lambda: plugin.settings.set_enabled(False))
                return {"media_id": "clip"}

            def voice(*args):
                calls.append(("voice", *args))
                if fault == "timeout":
                    raise TimeoutError
                if fault == "missing":
                    return None
                if fault == "refused":
                    return {"errcode": 0, "invaliduser": "U7"}
                return {"errcode": 0, "msgid": "ok"}

            def body(*args):
                calls.append(("body", *args))
                return {"errcode": 1 if fault == "body" else 0}

            api = NS(send_voice=voice, send_text=body)
            client = NS(media=NS(upload=upload), message=api)
            if kind == "kf":
                client.kf_message = wecom_event.WeChatKFMessage(client)
                client.kf_message.send_voice = voice
                client.kf_message.send_text = body
            target = event(cls, name, client=client, group="55", source={"active_send_mode": True},
                           **({"message_out": {}} if public else {}))
            target.message_obj.session_id = "app-user"
            route = {"app": ("42", "app-user"), "kf": ("U7", "42"), "public": ("U7",)}[kind]
            async with chat(target, mode) as plugin:
                with patch.object(adapter, "convert_audio_to_amr", convert):
                    status = await deliver(plugin, target)
                    assert status == expected, (kind, mode, fault, status, calls)
                assert not converted.exists()
                assert calls.count(("upload", "voice", b"RIFF")) == int(fault != "body")
                assert calls.count(("voice", *route, "clip")) == int(fault not in ("upload", "revoke", "body"))
                assert [row[1:] for row in calls if row[0] == "body"] == (
                    [] if mode == "voice_only" and not fault else [(*route, "明天见")]
                )
                assert plugin.rhythm.group_last_synthesis

    class MisskeyHTTP:
        closed = False

        @asynccontextmanager
        async def post(self, url, *, json=None, data=None, **kwargs):
            op = url.split("/api/")[1]
            status = 200
            if data is not None:
                calls.append(("upload", op))
                assert op == "drive/files/create"
                if fault == "revoke":
                    assert plugin.settings.set_enabled(False)
                receipt = {} if fault == "upload" else {"id": "clip"}
            else:
                audio = bool(json.get("fileId") or json.get("fileIds"))
                calls.append(("voice" if audio else "body", op, json))
                if audio and fault == "timeout":
                    status = 503
                if (audio and fault == "refused") or (not audio and fault == "body"):
                    status = 403
                receipt = {"id": "ok"}
                if audio:
                    receipt.update(fileId="clip" if fault != "detached" else None)
                if audio and fault == "missing":
                    receipt = {}
                if kind == "note":
                    receipt = {"createdNote": receipt}
            yield NS(status=status, text=AsyncMock(return_value="error"), json=AsyncMock(return_value=receipt))

    for kind in ("note", "chat", "room"):
        for mode, fault, expected in (*cases, ("voice_only", "detached", "send")):
            calls = []
            client = MisskeyPlatformAdapter({"id": "offline"}, {}, asyncio.Queue())
            client.api = MisskeyAPI("https://unused.invalid", "offline")
            client.api._session = http = MisskeyHTTP()
            client.bot_self_id = "42"
            # A newer post in the same sender cache must not redirect a private reply.
            client._user_cache["U7"] = {"reply_to_note_id": "later", "visibility": "public"}
            source = {"id": "1", "visibility": "specified", "visibleUserIds": ["U8"], "userId": "U7"}
            target = event(MisskeyPlatformEvent, "misskey", group="55" if kind == "room" else "",
                           source=source, client=client)
            target.session_id = kind + ("%55" if kind == "room" else "%U7")
            async with chat(target, mode) as plugin:
                status = await deliver(plugin, target)
                assert status == expected, (kind, mode, fault, status, calls)
                assert client.api._session is http
                assert calls.count(("upload", "drive/files/create")) == int(fault != "body")
                assert sum(row[0] == "voice" for row in calls) == int(fault not in ("upload", "revoke", "body"))
                texts = [row[2]["text"] for row in calls if row[0] == "body"]
                assert texts == ([] if mode == "voice_only" and not fault else ["明天见"])
                for action, op, *payload in calls:
                    if action == "upload":
                        continue
                    data, = payload
                    if kind == "note":
                        assert op == "notes/create" and data["replyId"] == "1"
                        assert data["visibility"] == "specified" and set(data["visibleUserIds"]) == {"U7", "U8", "42"}
                        assert data.get("fileIds") == (["clip"] if action == "voice" else None)
                    else:
                        assert op == "chat/messages/create-to-" + ("room" if kind == "room" else "user")
                        assert data.get("fileId") == ("clip" if action == "voice" else None)
                        assert data["toRoomId"] == "55" if kind == "room" else data["toUserId"] == "U7"
                if kind == "room":
                    assert plugin.rhythm.group_last_synthesis


async def check_onebot(event, path, platform, chat, deliver):
    from aiocqhttp import Event
    from astrbot.api.event import MessageChain
    from astrbot.api.message_components import Plain, Record, Reply
    from astrbot.api.provider import ProviderRequest
    from astrbot.core.platform.sources.aiocqhttp.aiocqhttp_message_event import AiocqhttpMessageEvent

    # A wrapping sender still delegates to stock send(), which returns None.
    # A shared bot can also post a different message while this voice is pending.
    posted, release = asyncio.Event(), asyncio.Event()
    calls = []

    async def post(message, **route):
        calls.append((message[0]["type"], route))
        if message[0]["type"] != "record":
            return {"message_id": "text"}
        if "group_id" in route:
            return {"message_id": -17}
        posted.set()
        await release.wait()
        return {"status": "ok", "retcode": 0, "data": {"message_id": "voice"}, "echo": "private"}

    bot = NS(send_group_msg=post, send_private_msg=post)
    raw = Event.from_payload({"post_type": "message", "message_type": "private", "self_id": 42, "user_id": 7})
    target = event(AiocqhttpMessageEvent, "aiocqhttp", bot=bot, source=raw)
    target.session_id = target.message_obj.sender.user_id = "7"
    other = event(AiocqhttpMessageEvent, "aiocqhttp", bot=bot, group="55")
    original = target.send
    forwarded = []

    async def forward(chain):
        forwarded.append(type(chain.chain[0]))
        await original(chain)

    target.send = forward
    async with chat(target, "text_then_voice", tool=True) as plugin:
        pending = asyncio.create_task(deliver(plugin, target))
        try:
            await asyncio.wait_for(posted.wait(), 2)
            await original(MessageChain([Plain("额外通知")]))
            record = platform.build_voice_record(str(path), "另一条语音")
            assert await platform.send_record(other, record, None) == {"message_id": -17}
        finally:
            release.set()
            status = await pending
        assert status == "sent" and forwarded == [Plain, Record]
        assert target.bot is other.bot is bot and target.send is forward
        assert "send_message" not in vars(target) and "send_message" not in vars(other)
        assert calls == [
            ("text", {"user_id": 7, "self_id": 42}), ("record", {"user_id": 7, "self_id": 42}),
            ("text", {"user_id": 7, "self_id": 42}), ("record", {"group_id": 55}),
        ]
        row, = plugin.rhythm.logs.export()
        assert [s["message_id"] for s in row["steps"] if s.get("message_id")] == ["voice"]
        for session in ("7", "8"):
            follow = event(AiocqhttpMessageEvent, "aiocqhttp", bot=bot, source=raw)
            follow.session_id = follow.message_obj.sender.user_id = session
            follow.message_obj.message = [Reply(id="voice", sender_id="42")]
            request = ProviderRequest(prompt="刚才说了什么？")
            for _ in range(2):
                await plugin.inject_voice_prompt(follow, request)
            assert request.system_prompt.count("[语音指令]") == 1
            assert len(request.extra_user_content_parts) == int(session == "7")
            if session == "7":
                part, = request.extra_user_content_parts
                assert part.model_dump_for_context().get("_no_save") is True
                assert part.text.count("[引用语音上下文]") == 1
            assert "おやすみ" not in request.system_prompt
            hits = [s for s in next(plugin.rhythm.logs.export())["steps"] if s["stage"] == "quote"]
            assert [s["source_turn"] for s in hits] == ([row["id"]] if session == "7" else [])
            assert any("おやすみ" in p.text for p in request.extra_user_content_parts) == (session == "7")
        for mid, sender in (("1", "42"), ("text", "42"), ("-17", "42"), ("voice", "7"), ("voice", "42")):
            target.message_obj.message = [Reply(id=mid, sender_id=sender)]
            expected = "おやすみ" if (mid, sender) == ("voice", "42") else ""
            match = plugin.rhythm.match_quote(target)
            assert (match.text if match else "") == expected
        target.session_id = "8"
        assert plugin.rhythm.match_quote(target) is None

    # Custom transports retain full ownership. Ignore unrelated IDs and raw
    # payloads, and don't turn a rejection into success even if it has an ID.
    for receipt, expected, detail in (
        (None, "sent", "未返回回执"),
        ({"echo": "private", "id": 77}, "sent", "没有消息编号"),
        ({"message_id": 0}, "sent", "编号无效"),
        ({"message_id": True}, "sent", "编号无效"),
        ({"retcode": 1, "data": {"message_id": 17}}, "send", ""),
        ({"status": "failed", "message_id": 17}, "send", ""),
        ({"status": "pending", "data": {"message_id": 17}}, "unknown", ""),
    ):
        target = event(AiocqhttpMessageEvent, "aiocqhttp", bot=NS())
        target.send = AsyncMock(return_value=receipt)
        async with chat(target, "voice_only") as plugin:
            assert await deliver(plugin, target) == expected
            assert sum(isinstance(call.args[0].chain[0], Record) for call in target.send.await_args_list) == 1
            assert "send_message" not in vars(target) and not plugin.rhythm.voice_transcripts
            row, = plugin.rhythm.logs.export()
            assert "private" not in str(row)
            if detail:
                assert any(detail in s.get("detail", "") for s in row["steps"] if s["stage"] == "send")


async def check_native_clients(event, path, platform):
    from astrbot.core.platform.sources.kook.kook_client import KookApiPaths, KookClient
    from astrbot.core.platform.sources.kook.kook_event import KookEvent
    from astrbot.core.platform.sources.mattermost.client import MattermostClient
    from astrbot.core.platform.sources.mattermost.mattermost_event import MattermostMessageEvent
    from astrbot.core.platform.sources.slack.slack_event import SlackMessageEvent
    from astrbot.core.platform.sources.telegram.tg_event import TelegramPlatformEvent
    from telegram.error import BadRequest

    for name in ("kook", "mattermost", "telegram", "slack"):
        for fault in ("", "revoke", "refuse"):
            calls = []
            allowed = True

            async def prepare(*args, **kwargs):
                nonlocal allowed
                calls.append("prepare")
                if fault == "revoke":
                    allowed = False
                if name == "slack":
                    return {"channel": {"id": "D7"}}
                return "clip"

            async def post(*args, **kwargs):
                calls.append("post")
                if fault == "refuse":
                    return False
                return {"id": "out", "ok": True}

            @asynccontextmanager
            async def kook_post(url, *, json):
                calls.append(("post", url, json))
                yield NS(status=200, json=AsyncMock(return_value={"code": int(fault == "refuse")}))

            if name == "kook":
                client = KookClient.__new__(KookClient)
                client.upload_asset = prepare
                client._http_client = NS(post=kook_post)
                target = event(KookEvent, name, client=client, group="G1")
            elif name == "telegram":
                client = NS(send_chat_action=prepare, send_voice=post)
                target = event(TelegramPlatformEvent, name, client=client, group="42#3")
            elif name == "slack":
                target = event(SlackMessageEvent, name, web_client=NS(conversations_open=prepare, files_upload_v2=post))
            else:
                client = MattermostClient("https://unused.invalid", "offline")
                client.upload_file, client.create_post = prepare, post
                target = event(MattermostMessageEvent, name, client=client)
            record = platform.build_voice_record(str(path), "おやすみ")
            try:
                result = await platform.send_record(target, record, None, can_deliver=lambda _: allowed)
            except platform.DeliveryBlocked:
                assert fault == "revoke" and calls == ["prepare"]
            else:
                assert fault != "revoke" and bool(result) == (not fault), (name, fault, calls, result)
                assert len(calls) == 2 and calls[0] == "prepare"
                if name == "kook":
                    _, url, data = calls[1]
                    assert url == KookApiPaths.CHANNEL_MESSAGE_CREATE
                    assert data["target_id"] == "G1" and "clip" in data["content"]
                else:
                    assert calls[1] == "post"

    client = NS(send_chat_action=AsyncMock(), send_voice=AsyncMock(side_effect=BadRequest("Voice_messages_forbidden")),
                send_document=AsyncMock(return_value=NS(message_id=5)))
    target = event(TelegramPlatformEvent, "telegram", client=client, group="42#3")
    await platform.send_record(target, platform.build_voice_record(str(path), "おやすみ"), None)
    client.send_voice.assert_awaited_once()
    assert client.send_document.await_args.kwargs == dict(
        caption="おやすみ", document=str(path), chat_id="42", message_thread_id="3",
    )


async def check_chats(event, path, platform):
    from astrbot.api.event import ResultContentType
    from astrbot.api.message_components import Image, Plain
    from astrbot_enterprise import check_enterprise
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

    # Use AstrBot's registered command filters, argument parser and admin checks.
    commands = plugin_type.btts.parent_group.sub_command_filters
    assert {name for cmd in commands for name in cmd.get_complete_command_names()} == {
        "btts status", "btts global"
    }
    config = Config(voice_config("voice_only", tool=True, smart=False))
    plugin = plugin_type(NS(get_config=lambda **kw: astrbot_config), config)
    try:
        async def dispatch(text, role):
            target = event(SatoriPlatformEvent, "satori", adapter=NS(), group="G1")
            target.role, target.message_str, target.is_at_or_wake_command = role, "btts " + text, True
            for cmd in commands:
                handler = cmd.get_handler_md()
                if all(f.filter(target, astrbot_config) for f in handler.event_filters):
                    result, = [r async for r in handler.handler(plugin, target, **target.get_extra("parsed_params"))]
                    return result.chain[0].text
            return None

        for text in ("status", "global off", "global on"):
            assert await dispatch(text, "member") is None
        for text in ("lang 英语", "smart on", "adv off", "tendency 25", "off", "on"):
            assert await dispatch(text, "admin") is None
        assert "用法" in await dispatch("global invalid", "admin") and config["enable"]
        assert "所有人格和会话" in await dispatch("global off", "admin") and not config["enable"]
        report = await dispatch("status", "admin")
        assert "全局语音：关闭" in report and "当前方案：本地" in report
        assert "全局" in await dispatch("global on", "admin") and config["enable"]
    finally:
        await plugin.terminate()

    @asynccontextmanager
    async def chat(target, mode, *, tool=False, body="明天见"):
        config = Config(voice_config(mode, tool=tool, smart=False))
        config["voice_plans"][0]["settings"]["group_cooldown"] = 60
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

    await check_receipts(event, path, chat, deliver)
    await check_onebot(event, path, platform, chat, deliver)
    await check_enterprise(event, path, platform, chat, deliver)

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
                        assert plugin.settings.set_enabled(False)

                async def build_messages(chain):
                    messages = await build(chain)
                    if stage == "message" and messages[0]["type"] == "audio":
                        assert plugin.settings.set_enabled(False)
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
            session_id=group or "U7",
        )
        return cls(
            "晚安", message, NS(name=name, id="offline"), group or "U7", **kwargs
        )

    async def voice(target):
        return await platform.send_record(
            target, platform.build_voice_record(str(path), "おやすみ"), None
        )

    await check_native_clients(event, path, platform)
    await check_chats(event, path, platform)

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

    # AstrBot still persists local statistics with remote metrics disabled.
    # Finish those writes before asyncio.run() cancels the remaining tasks.
    from astrbot.core.utils.metrics import Metric

    await asyncio.gather(*(task for task in asyncio.all_tasks()
                           if getattr(task.get_coro(), "cr_code", None) is Metric.upload.__code__))


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Run without -O to enable the checks.")
    with (
        tempfile.TemporaryDirectory() as folder,
        chdir(folder),
        patch.dict(os.environ, ASTRBOT_ROOT=folder, ASTRBOT_DISABLE_METRICS="1"),
    ):
        asyncio.run(asyncio.wait_for(check(), 40))
    print("AstrBot offline platform checks passed")
