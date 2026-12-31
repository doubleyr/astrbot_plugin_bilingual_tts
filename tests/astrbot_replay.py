"""Offline replay on AstrBot 4.30.5. Run directly from a clean Python environment."""

import asyncio
import copy
import json
import os
import sys
import tempfile
import wave
from contextlib import nullcontext
from importlib import import_module
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch

# Importing AstrBot initializes its data directory. Never use a live bot's files.
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT.parent))


REPLIES = {
    "raw_script": ("请看示例", "**TTS**  *微笑*\n`go` https://example.org；"),
    "raw_code": ("请看代码", "    print(1)"),
    "raw_link": ("请看链接", "https://example.org"),
    "link": ("下载地址 https://example.org/file", "ダウンロード先は example ドット org スラッシュ file です。"),
    "code": ("打开 `config.ini`。", "コンフィグドットイニを開いてください。"),
    "table": ("| 时间 | 地点 |\n| --- | --- |\n| 明天 | 公园 |", "明日、公園で会いましょう。"),
    "steps": ("一、关闭窗口\n二、重新打开", "ウィンドウを閉じてから、もう一度開いてください。"),
    "circled": ("① 关闭窗口\n② 重新打开", "ウィンドウを閉じてから、もう一度開いてください。"),
    "quoted_steps": ("> - 关闭窗口\n> - 重新打开", "ウィンドウを閉じてから、もう一度開いてください。"),
    "short_translation": ("お誕生日おめでとうございます。", "生日快乐！"),
    "translated_time": ("请于 18:45 前到达。", "十八時四十五分までに来てください。"),
}


def voice_config(mode, *, tool, smart, probability=100):
    defaults = import_module(ROOT.name + ".defaults")
    settings = dict(
        enable_advanced_tts=tool,
        enable_smart_judge=smart,
        threshold=3,
        speak_probability=probability,
        voice_language="日语",
        output_mode=mode,
        max_voice_length=200,
        group_cooldown=0,
    )
    return dict(
        config_version=4,
        enable=True,
        tts_concurrency=4,
        provider_models=[],
        voice_rules=[dict(id="r", name="规则", **defaults.RULE_DEFAULTS)],
        custom_tts_models=[dict(id="service", name="本地服务", protocol="edge_tts", model="", base_url="", api_key="")],
        voice_presets=[dict(id="p", name="示例", active_custom_tts_id="service", tts_provider_id="", voice_id="voice")],
        voice_plans=[
            dict(plan_id="plan", name="本地", status="enabled", all_sessions=True, sessions=[], personas=[],
                 users=[], preset_id="p", rule_id="r", settings=settings)
        ],
    )


async def replay(
    mode, *, tool, buffer, problem="", narration="", split=False, fragmented=False, indent="", tool_body="",
):
    from astrbot.api.event import AstrMessageEvent, ResultContentType
    from astrbot.api.message_components import Image, Plain, Record
    from astrbot.api.provider import LLMResponse, ProviderRequest
    from astrbot.builtin_stars.builtin_commands.commands.conversation import ConversationCommands
    from astrbot.core import astrbot_config
    from astrbot.core.agent.events import TurnFinished, TurnResult
    from astrbot.core.agent.run_context import ContextWrapper
    from astrbot.core.agent.runners.tool_loop_agent_runner import ToolLoopAgentRunner
    from astrbot.core.agent.runtime import AgentTurn
    from astrbot.core.agent.tool import FunctionTool, ToolSet
    from astrbot.core.agent_output import present_turn
    from astrbot.core.astr_agent_runtime.history import save_agent_history
    from astrbot.core.astr_agent_runtime.hooks import MainAgentHooks
    from astrbot.core.astr_agent_runtime.tool_executor import FunctionToolExecutor
    from astrbot.core.pipeline.respond import stage as respond
    from astrbot.core.pipeline.result_decorate import stage as decorate
    from astrbot.core.platform.astr_message_event import event_context
    from astrbot.core.platform.message_type import MessageType
    from astrbot.core.platform.sources.webchat.webchat_event import (
        WebChatMessageEvent,
        webchat_queue_mgr,
    )
    from astrbot.core.provider.register import llm_tools
    from astrbot.core.star.star_handler import EventType

    plugin_type = import_module(ROOT.name + ".main").BetterTTSPlugin
    timeline, texts, history, spoken = [], [], [], []
    script = "また明日ね。ゆっくり休んでね。" if mode == "voice_only" else "おやすみ"
    body, script = REPLIES.get(problem, ("明天见。好好休息。", script))
    image = Image(file="illustration.png") if tool_body == "attachment" else None
    delivered_images = []
    if image:
        body, script = "①备份 ②安装", "先备份再安装"
    if tool_body == "plain":
        script = body
    supplied = script
    if problem in ("code_only", "mixed_code"):
        supplied = '    print("demo")' + ("\n" + script if problem == "mixed_code" else "")
    if fragmented and not tool:
        body = "明天见。 好好休息。"
    prompt = "请发语音" if problem in ("low_score", "zero_probability", "text") else "晚安"
    smart = problem not in ("zero_probability", "full_probability", "text", "missing_script")
    score = 2 if problem == "low_score" else 4
    if not smart or problem == "missing_score":
        score = None
    config = voice_config(mode, tool=tool, smart=smart, probability=0 if problem == "zero_probability" else 100)
    if problem in ("code_only", "mixed_code"):
        config["voice_rules"][0]["custom_clean_rules"] = "@跳过代码"
    if problem == "short_translation":
        config["voice_plans"][0]["settings"]["voice_language"] = "中文"
    if tool_body == "plain":
        config["voice_plans"][0]["settings"]["voice_language"] = "跟随正文"
    host = dict(astrbot_config)
    host["platform_settings"] = copy.deepcopy(host["platform_settings"])
    host["platform_settings"].update(reply_with_mention=False, reply_with_quote=False)
    host["platform_settings"]["segmented_reply"].update(
        enable=split, interval="0,0", words_count_threshold=100, content_cleanup_rule=""
    )
    context = NS(
        get_config=lambda **kw: host,
        get_using_tts_provider_async=AsyncMock(return_value=None),
        registered_web_apis=[],
        persona_manager=None,
    )
    context.register_web_api = lambda *args: context.registered_web_apis.append(args)
    plugin = plugin_type(context, config)
    assert len(context.registered_web_apis) == 7
    routes = {path: (handler, methods) for path, handler, methods, _ in context.registered_web_apis}
    assert routes["/astrbot_plugin_bilingual_tts/tts/catalog"] == (plugin.preview.api_catalog, ["POST"])
    assert "/astrbot_plugin_bilingual_tts/tts/ping" not in routes
    assert routes["/astrbot_plugin_bilingual_tts/tts/preview"] == (plugin.preview.api_preview_tts, ["POST"])
    webchat = problem.startswith("webchat_")
    adapter = WebChatMessageEvent if webchat else AstrMessageEvent
    event = adapter(
        prompt,
        NS(
            type=MessageType.FRIEND_MESSAGE,
            message=[Plain(prompt)],
            self_id="42",
            sender=NS(user_id="7", nickname="user"),
            message_id="1",
            group_id="",
        ),
        NS(name="webchat" if webchat else "aiocqhttp", id="offline"),
        "7",
    )
    turn = AgentTurn(NS(runtime_name="offline", id="local"), NS(event=event, streaming=False))
    run = ContextWrapper(context=NS(event=event, send_to_user=True, _output_turn=turn))
    voice_tool = copy.copy(llm_tools.get_func("send_voice_message"))
    voice_tool.handler = plugin.send_voice_message_tool

    async def lookup(event):
        return "已取得结果"

    tools = ToolSet(
        [
            voice_tool,
            FunctionTool(
                name="lookup",
                description="查询",
                parameters={"type": "object", "properties": {}},
                handler=lookup,
            ),
        ]
    )

    async def recording(enabled):
        from astrbot.api.web import bind_request_context

        handler, _ = routes["/astrbot_plugin_bilingual_tts/diagnostics"]
        with bind_request_context(NS(method="POST", json=AsyncMock(return_value={"debug": enabled}))):
            result = json.loads((await handler()).body)
        assert result["debug"] is enabled
        return result["recent"]

    record = problem in ("record_text", "record_voice", "zero_probability")
    if record:
        await recording(True)
    req = ProviderRequest(prompt=prompt, func_tool=tools, conversation=NS(token_usage=0, cid="x"))
    await plugin.inject_voice_prompt(event, req)
    if problem == "record_mid_turn":
        await recording(True)
    assert ("send_voice_message" in req.func_tool.names()) == tool
    if tool:
        schema = req.func_tool.get_tool("send_voice_message").parameters
        fields = {"text", "reply_text"} | ({"score"} if smart else set())
        assert set(schema["properties"]) == set(schema["required"]) == fields
        assert ("独立、完整" in schema["properties"]["text"]["description"]) == (mode == "voice_only")
    assert ("独立、完整" in req.system_prompt) == (mode == "voice_only")
    if problem == "tool_removed":
        # Another host hook can remove the tool before the native runner starts.
        req.func_tool.remove_tool("send_voice_message")

    expected_queries = 2 if problem == "query" or tool_body == "placeholder" else 1

    async def model(**kwargs):
        timeline.append("model")
        queries = timeline.count("model")
        if problem == "query" and queries == 1:
            return LLMResponse(
                role="assistant",
                completion_text="查询中<voice>不要说</voice>",
                tools_call_args=[{}],
                tools_call_name=["lookup"],
                tools_call_ids=["a"],
            )
        if queries > expected_queries:
            raise AssertionError("extra model request")
        if problem in ("text", "record_text", "record_mid_turn", "tool_removed"):
            return LLMResponse(role="assistant", completion_text=body)
        if fragmented and not tool:
            return LLMResponse(
                role="assistant",
                result_chain=event.chain_result([
                    Plain('明天见。<voice score="5">'), Plain(script), Plain(indent + "</voice>好好休息。")
                ]),
            )
        if tool and problem != "fallback":
            args = dict(reply_text=body)
            completion = narration
            if tool_body and queries == 1:
                # Only a placeholder needs a second decision with a complete answer.
                if tool_body in ("plain", "attachment"):
                    del args["reply_text"]
                    completion = body
                else:
                    args["reply_text"] = ""
                    completion = "[Voice]" if tool_body == "placeholder" else body + '<voice score="5">旧台词</voice>'
            if problem == "full_probability":
                # An old chat can bias the model to copy obsolete arguments.
                args.update(language="英语", speed=2, emotion="sad", style="x", intensity=1, score=1)
            if score is not None:
                args["score"] = score
            if problem != "missing_script":
                args["text"] = supplied
            if fragmented or image:
                chain = [Plain("要不"), Plain("等等")]
                if image:
                    chain = [Plain("①备份"), image, Plain(f"②安装<voice>{script}</voice>")]
                return LLMResponse(
                    role="assistant",
                    result_chain=event.chain_result(chain),
                    tools_call_args=[args],
                    tools_call_name=["send_voice_message"],
                    tools_call_ids=["b"],
                )
            return LLMResponse(
                role="assistant",
                completion_text=completion,
                tools_call_args=[args],
                tools_call_name=["send_voice_message"],
                tools_call_ids=[f"voice-{queries}"],
            )
        if problem == "missing_script":
            return LLMResponse(role="assistant", completion_text=body + "<voice></voice>")
        attrs = f' score="{score}"' if score is not None else ""
        line = f"\n{supplied}\n" if problem in ("code_only", "mixed_code", "raw_code") else supplied
        return LLMResponse(role="assistant", completion_text=body + f"<voice{attrs}>{line}{indent}</voice>")

    # In independent mode, stall each side in turn until the other finishes.
    body_ack, voice_sent = asyncio.Event(), asyncio.Event()

    async def synth(model, line, **kwargs):
        assert set(kwargs) == {"total_timeout"}
        timeline.append("synth")
        spoken.append(line)
        if problem == "slow_synth":
            if mode == "text_async_voice":
                await body_ack.wait()
            else:
                # Let the buffered presenter run while the provider is busy.
                await asyncio.sleep(0.02)
        timeline.append("synth_done")
        if problem == "synth":
            raise TimeoutError()
        if problem == "empty":
            return ""
        return str(path)

    def completed_bodies():
        row, = plugin.rhythm.logs.export()
        return [s for s in row["steps"] if s["stage"] == "body" and s.get("complete") is True]

    async def start_body(text):
        # Progress can precede synthesis or share a message with the final answer.
        if problem != "query" or body in text or (split and text in body):
            # An exception here could be swallowed by the host. Record any
            # premature completion and check it after the presenter finishes.
            if completed_bodies():
                timeline.append("early_completion")
            timeline.append("body_start")
            if problem == "slow_body":
                await voice_sent.wait()

    async def send_voice():
        timeline.append("voice_start")
        await asyncio.sleep(0)
        timeline.append("voice")
        voice_sent.set()

    async def send(message):
        delivered_images.extend(p for p in message.chain if isinstance(p, Image))
        if any(isinstance(x, Record) for x in message.chain):
            await send_voice()
            if problem == "send":
                raise TimeoutError()
            return {"message_id": "out"}
        if message.chain == [image]:
            return True
        text = message.get_plain_text()
        await start_body(text)
        timeline.append("body")
        texts.append(text)
        if problem == "stop_command" and len(texts) == 1:
            # AstrBot's /stop requests cancellation without stopping event propagation.
            request = copy.copy(event.message_obj)
            request.message_id = "2"
            request.message = [Plain("/stop")]
            command = AstrMessageEvent("/stop", request, event.platform_meta, event.session_id)
            await ConversationCommands(NS(get_locale=AsyncMock(return_value="zh-CN"))).stop(command)
        if problem == "body_error":
            raise TimeoutError()
        return problem != "rejected" or len(texts) == 1 and split

    async def enqueue(request_id, data):
        # WebChat also reports tool activity, separately from plain chat messages.
        if data["type"] not in ("record", "plain") or data.get("chain_type") in (
            "tool_call",
            "tool_call_result",
        ):
            return True
        if data["type"] == "record":
            await send_voice()
            return problem != "webchat_voice"
        await start_body(data["data"])
        timeline.append("body")
        texts.append(data["data"])
        return problem != "webchat_body"

    async def commit(data, usage):
        history.extend(data)

    async def hook(event, kind, *args, **kw):
        handlers = {
            EventType.OnAgentBeginEvent: plugin.begin_voice_turn,
            EventType.OnAgentDoneEvent: plugin.finish_voice_turn,
            EventType.OnLLMResponseEvent: plugin.strip_voice_tags_from_llm_response,
            EventType.OnUsingLLMToolEvent: plugin.remember_pending_notice,
            EventType.OnAfterMessageSentEvent: plugin.on_after_message_sent,
        }
        if kind == EventType.OnAfterMessageSentEvent:
            if completed_bodies():
                timeline.append("complete_before_hook")
            if problem == "missing_hook":
                return False
            if problem == "cancel_hook":
                # Interrupt the hook after it claims the prepared audio.
                task = asyncio.create_task(handlers[kind](event))
                asyncio.get_running_loop().call_soon(task.cancel)
                await asyncio.gather(task, return_exceptions=True)
                assert task.cancelled()
                return False
            if problem == "revoke":
                config["enable"] = False
                plugin.plans.settings_changed()
                assert event._btts_reply.pending is None, (mode, tool, buffer)
                config["enable"] = True
                plugin.plans.settings_changed()
            if problem == "stop":
                event.stop_event()
            body_ack.set()
        if kind in handlers:
            await handlers[kind](event, *args)
            if problem == "double_hook" and kind == EventType.OnAfterMessageSentEvent:
                await handlers[kind](event, *args)
        return False

    path = Path.cwd() / "audio.wav"
    with wave.open(str(path), "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(bytes(3200))
    plugin.synthesis.synthesize_with_custom_tts = synth
    if not webchat:
        event.send = send
    provider = NS(provider_config={"id": "offline"}, text_chat=model, get_model=lambda: "offline")
    runner = ToolLoopAgentRunner()
    await runner.reset(provider, req, run, FunctionToolExecutor, MainAgentHooks(), request_max_retries=0)
    stages = [decorate.ResultDecorateStage(), respond.RespondStage()]
    for stage in stages:
        await stage.initialize(NS(astrbot_config=host, plugin_manager=NS(context=context)))

    async def run_model():
        async for item in runner.step_until_done(4):
            turn.emit(item)
        await save_agent_history(
            req=req,
            llm_response=runner.get_final_llm_resp(),
            all_messages=run.messages,
            runner_stats=runner.stats,
            commit=commit,
        )
        turn.emit(TurnFinished(result=TurnResult()))

    async def present():
        async for message in present_turn(
            turn, streaming=False, show_tool_use=False, buffer_intermediate_messages=buffer
        ):
            event.set_result(
                event.chain_result(message.chain).set_result_content_type(ResultContentType.LLM_RESULT)
            )
            await plugin.handle_bilingual_tts(event)
            async for _ in stages[0].process(event):
                pass
            await stages[1].process(event)

    try:
        with (
            event_context(event) if problem == "stop_command" else nullcontext(),
            patch("astrbot.core.astr_agent_runtime.hooks.call_event_hook", hook),
            patch.object(respond, "call_event_hook", hook),
            patch.object(decorate.star_handlers_registry, "get_handlers_by_event_type", return_value=[]),
            patch.object(webchat_queue_mgr, "put_back_queue", enqueue) if webchat else nullcontext(),
        ):
            await asyncio.wait_for(asyncio.gather(run_model(), present()), 4)
            await asyncio.wait_for(plugin.delivery.queue.idle.wait(), 1)
            if mode == "text_then_voice" and problem in ("body_error", "rejected", "cancel_hook"):
                # A late callback must not send the discarded audio.
                await plugin.on_after_message_sent(event)
            row, = plugin.rhythm.logs.export()
            if problem == "cancel_hook":
                assert any(s["stage"] == "body" and s["status"] == "confirmed" for s in row["steps"])
                assert plugin.rhythm.delivery_counts["cancelled"] == 1
            if record or problem == "record_mid_turn":
                row, = await recording(False)
                assert row["content_enabled"] is record
                if not record:
                    assert "content" not in row
                elif problem == "record_voice":
                    assert row["content"] == dict(body=body, script=script, spoken=script)
                elif problem == "zero_probability":
                    assert row["content"] == dict(body=body, script=script)
                else:
                    assert row["content"] == dict(body=body)
    finally:
        foreign = ("/other-plugin", send, ["GET"], "test")
        context.registered_web_apis.append(foreign)
        await plugin.terminate()
        assert context.registered_web_apis == [foreign]

    label = (mode, tool, buffer, problem, tool_body, split, timeline, texts)
    if problem == "stop_command":
        assert event.get_extra("agent_stop_requested") and not event.is_stopped(), label
    assert timeline.count("model") == expected_queries, label
    if tool:
        assert row["request_tool"] == "listed", label
        assert row["agent_tool"] == ("missing" if problem == "tool_removed" else "listed"), label
        if problem in ("text", "record_text", "record_mid_turn", "tool_removed", "fallback"):
            assert row["status"] == "no_tool", (label, row)
    else:
        assert "request_tool" not in row and "agent_tool" not in row, label
    if problem in ("zero_probability", "full_probability"):
        selected = problem == "full_probability"
        steps = [s for s in row["steps"] if s["stage"] in ("decision", "mode", "probability")]
        assert [(s["stage"], s["status"]) for s in steps] == [
            ("decision", "eligible"), ("mode", "tool" if tool else "simple"),
            ("probability", "selected" if selected else "missed"),
        ], (label, row)
        assert steps[0]["probability"] == (100 if selected else 0), label
        assert steps[1].get("score") is None and steps[2]["draw"] is None, label
        assert row["status"] == ("sent" if selected else "probability"), (label, row)
    assert delivered_images == ([image] if image else []), (label, delivered_images)
    silent = problem in ("low_score", "missing_score", "zero_probability", "text", "missing_script", "code_only")
    silent |= problem in ("record_text", "record_mid_turn", "tool_removed")
    silent |= tool and problem == "fallback"
    assert timeline.count("synth") == int(not silent), label
    assert spoken == ([] if silent else [script]), (label, spoken)
    unconfirmed = problem in ("rejected", "missing_hook", "body_error", "webchat_body")
    voice = (
        not silent and problem not in ("synth", "empty", "revoke", "stop", "stop_command", "cancel_hook")
        and not (unconfirmed and mode == "text_then_voice")
    )
    assert timeline.count("voice_start") == timeline.count("voice") == int(voice), label
    visible = mode != "voice_only" or not voice or problem in ("send", "webchat_voice")
    assert "".join(texts).count(body) == int(visible), label
    if tool_body:
        assert texts == ([body] if visible else []), label
    if split and visible:
        assert timeline.count("body_start") >= 2, label
        assert "".join(texts) == ("查询中" if problem == "query" else "") + body, label
    # Interface return is independent of the host callback. Only a complete
    # final answer counts, including when the host skips or cancels its hook.
    complete = visible and problem not in ("rejected", "body_error", "webchat_body")
    marks = [s for s in row["steps"] if s["stage"] == "body" and s.get("complete") is True]
    assert [s["status"] for s in marks] == (["returned"] if complete else []), (label, row)
    assert "early_completion" not in timeline, label
    assert timeline.count("complete_before_hook") == int(complete), label
    if not silent:
        expected = {
            "synth": "synthesis", "empty": "synthesis", "send": "unknown", "webchat_voice": "send",
        }.get(problem, "sent")
        if mode == "text_then_voice":
            expected = {
                "missing_hook": "waiting_body", "body_error": "unconfirmed", "rejected": "unconfirmed",
                "webchat_body": "unconfirmed", "cancel_hook": "cancelled", "revoke": "blocked",
                "stop": "blocked", "stop_command": "blocked",
            }.get(problem, expected)
        assert row["status"] == expected, (label, row)
    assert ("body_start" in timeline) == visible, label
    if fragmented:
        assert not any("要不" in text or "等等" in text for text in texts), label
    forbidden = ("<voice", "</voice", "[Voice]", "旧台词", script if script != body else "")
    assert not any(word in text for word in (*forbidden, narration) if word for text in texts), label
    assistant = json.dumps(
        [row.get("content") for row in history if row["role"] == "assistant"], ensure_ascii=False
    )
    assert assistant.count(json.dumps(body, ensure_ascii=False)[1:-1]) == 1, (label, assistant)
    assert not any(word in assistant for word in forbidden if word), (label, assistant)
    if mode != "text_async_voice" and not silent:
        first_send = min(timeline.index(x) for x in ("body_start", "voice_start") if x in timeline)
        assert timeline.index("synth_done") < first_send, label
    if voice and visible:
        if mode == "text_then_voice":
            assert timeline[-1] == "voice", label
            stages = [(s["stage"], s["status"]) for s in row["steps"]]
            sent = stages.index(("send", "started"))
            confirmed = stages.index(("body", "confirmed"))
            synthesized = stages.index(("synthesis", "ready"))
            assert synthesized < confirmed < sent, (label, stages)
        if mode == "voice_then_text":
            assert timeline.index("voice") < timeline.index("body_start"), label
        if problem == "slow_body":
            assert timeline.index("voice") < timeline.index("body"), label
        if mode == "text_async_voice" and problem == "slow_synth":
            assert timeline.index("body") < timeline.index("synth_done"), label


async def check_settings():
    from astrbot.api import AstrBotConfig
    from astrbot.core import astrbot_config

    schema = json.loads((ROOT / "_conf_schema.json").read_text())
    plugin_type = import_module(ROOT.name + ".main").BetterTTSPlugin
    path = Path.cwd() / "settings.json"
    context = NS(get_config=lambda **kw: astrbot_config)

    def load():
        return AstrBotConfig(config_path=str(path), schema=schema)

    config = load()
    assert set(config) == set(schema) and len(config) == 8 and config["config_version"] == 4
    assert not config["voice_plans"] and config["voice_rules"][0]["id"] == "default"
    plugin = plugin_type(context, config)
    await plugin.terminate()
    config["voice_rules"] = []
    config.save_config()
    assert load()["voice_rules"] == []

    current = voice_config("text_then_voice", tool=True, smart=True)
    path.write_text(json.dumps(current))
    config = load()
    plugin = plugin_type(context, config)
    try:
        assert config == current
        assert plugin.plans._plan_voice("default", NS(unified_msg_origin="offline:GroupMessage:7"))["_enabled"]
    finally:
        await plugin.terminate()

    # The host can insert the current schema version into old settings.
    # A stale muted row must never silently become an active route.
    del current["config_version"]
    current["voice_plans"][0].update(enabled=True, muted=True)
    path.write_text(json.dumps(current))
    config = load()
    try:
        plugin = plugin_type(context, config)
    except ValueError as exc:
        assert "配置" in str(exc)
    else:
        await plugin.terminate()
        raise AssertionError("accepted incompatible settings")


async def main():
    await check_settings()
    await replay("text_then_voice", tool=True, buffer=False, problem="tool_removed")
    cases = 1
    for mode in ("text_then_voice", "voice_then_text", "voice_only", "text_async_voice"):
        for tool in (True, False):
            for buffer in (False, True):
                if mode in ("text_then_voice", "voice_then_text"):
                    for source in (("", "fallback") if tool else ("",)):
                        await replay(mode, tool=tool, buffer=buffer, problem=source, split=True)
                        cases += 1
                if mode == "text_then_voice":
                    await replay(mode, tool=tool, buffer=buffer, problem="stop_command", split=True)
                    cases += 1
                    for problem in ("revoke", "stop", "record_mid_turn", "record_text", "record_voice", "cancel_hook"):
                        await replay(mode, tool=tool, buffer=buffer, problem=problem)
                        cases += 1
                if mode == "text_async_voice":
                    await replay(mode, tool=tool, buffer=buffer, problem="slow_body", narration="等一等")
                    cases += 1
                await replay(mode, tool=tool, buffer=buffer, problem="query", fragmented=True)
                await replay(mode, tool=tool, buffer=buffer, problem="query", split=True)
                cases += 2
                if tool:
                    for tool_body, problem in (
                        ("plain", ""), ("plain", "synth"), ("tagged", ""), ("tagged", "synth"),
                        ("tagged", "low_score"), ("tagged", "missing_script"), ("placeholder", ""),
                        ("attachment", ""), ("attachment", "synth"), ("attachment", "send"),
                    ):
                        await replay(mode, tool=True, buffer=buffer, tool_body=tool_body, problem=problem)
                        cases += 1
                for indent in ("\n    ", "\r\n\t"):
                    await replay(mode, tool=tool, buffer=buffer, problem="fallback", indent=indent)
                    cases += 1
                if not tool:
                    for indent in ("    ", "\t"):
                        await replay(mode, tool=False, buffer=buffer, problem="query", fragmented=True, indent=indent)
                        cases += 1
                for problem in (
                    "",
                    "low_score",
                    "missing_score",
                    "zero_probability",
                    "full_probability",
                    "missing_script",
                    "code_only",
                    "mixed_code",
                    "synth",
                    "empty",
                    "send",
                    "slow_synth",
                    "rejected",
                    "missing_hook",
                    "body_error",
                    "double_hook",
                    "query",
                    "fallback",
                    "text",
                    "webchat_body",
                    "webchat_voice",
                    *REPLIES,
                ):
                    await replay(
                        mode,
                        tool=tool,
                        buffer=buffer,
                        problem=problem,
                        narration="等一等" if buffer or problem in ("slow_synth", "send") else "",
                        split=problem == "rejected",
                    )
                    cases += 1
    print(f"AstrBot offline: {cases} passed")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        os.environ["ASTRBOT_ROOT"] = folder
        os.chdir(folder)
        if not __debug__:
            raise SystemExit("Run without -O to enable the replay checks.")
        os.environ["ASTRBOT_DISABLE_METRICS"] = "1"
        asyncio.run(main())
