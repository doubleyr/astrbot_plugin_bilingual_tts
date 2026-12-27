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


async def replay(mode, *, tool, buffer, problem="", narration="", split=False):
    from astrbot.api.event import AstrMessageEvent, ResultContentType
    from astrbot.api.message_components import Plain, Record
    from astrbot.api.provider import LLMResponse, ProviderRequest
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
    from astrbot.core.platform.message_type import MessageType
    from astrbot.core.platform.sources.webchat.webchat_event import (
        WebChatMessageEvent,
        webchat_queue_mgr,
    )
    from astrbot.core.provider.register import llm_tools
    from astrbot.core.star.star_handler import EventType

    plugin_type = import_module(ROOT.name + ".main").BetterTTSPlugin
    timeline, texts, history, spoken = [], [], [], []
    body, script = "明天见。好好休息。", "おやすみ"
    prompt = "只发文字" if problem == "refuse" else "晚安"
    settings = dict(
        enable_advanced_tts=tool,
        enable_smart_judge=True,
        speak_tendency=50,
        enable_custom_judge=False,
        custom_judge_rules="",
        voice_language="日语",
        advanced={},
        output_mode=mode,
    )
    config = dict(
        enable=True,
        persona_config_version=2,
        voice_rules=[dict(id="r")],
        custom_tts_models=[dict(id="service", protocol="edge_tts")],
        voice_presets=[dict(id="p", active_custom_tts_id="service", tts_provider_id="", voice_id="voice")],
        voice_plans=[
            dict(name="本地", enabled=True, all_sessions=True, preset_id="p", rule_id="r", settings=settings)
        ],
    )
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
    req = ProviderRequest(prompt=prompt, func_tool=tools, conversation=NS(token_usage=0, cid="x"))
    await plugin.inject_voice_prompt(event, req)
    assert ("send_voice_message" in req.func_tool.names()) == tool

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
        if queries > 1 + int(problem == "query"):
            raise AssertionError("extra model request")
        if problem == "text":
            return LLMResponse(role="assistant", completion_text=body)
        if tool and problem != "fallback":
            return LLMResponse(
                role="assistant",
                completion_text=narration,
                tools_call_args=[dict(text=script, reply_text=body, score=4)],
                tools_call_name=["send_voice_message"],
                tools_call_ids=["b"],
            )
        return LLMResponse(role="assistant", completion_text=body + f'<voice score="4">{script}</voice>')

    async def synth(model, line, **kwargs):
        timeline.append("synth")
        spoken.append(line)
        await asyncio.sleep(0.005)
        timeline.append("ready")
        if problem == "synth":
            raise TimeoutError()
        if problem == "empty":
            return ""
        return str(path)

    async def send(message):
        if any(isinstance(x, Record) for x in message.chain):
            timeline.append("voice")
            if problem == "send":
                raise TimeoutError()
            return {"message_id": "out"}
        if problem == "slow":
            await asyncio.sleep(0.04)
        text = message.get_plain_text()
        timeline.append("body")
        texts.append(text)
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
            timeline.append("voice")
            return problem != "webchat_voice"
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
        if kind == EventType.OnAfterMessageSentEvent and problem == "missing_hook":
            return False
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
            patch("astrbot.core.astr_agent_runtime.hooks.call_event_hook", hook),
            patch.object(respond, "call_event_hook", hook),
            patch.object(decorate.star_handlers_registry, "get_handlers_by_event_type", return_value=[]),
            patch.object(webchat_queue_mgr, "put_back_queue", enqueue) if webchat else nullcontext(),
        ):
            await asyncio.wait_for(asyncio.gather(run_model(), present()), 4)
            await asyncio.wait_for(plugin.delivery.queue.idle.wait(), 1)
    finally:
        foreign = ("/other-plugin", send, ["GET"], "test")
        context.registered_web_apis.append(foreign)
        await plugin.terminate()
        assert context.registered_web_apis == [foreign]

    label = (mode, tool, buffer, problem, split, timeline, texts)
    assert timeline.count("model") == 1 + int(problem == "query"), label
    silent = problem in ("refuse", "text")
    assert timeline.count("synth") == int(not silent), label
    assert spoken == ([] if silent else [script]), (label, spoken)
    unconfirmed = problem in ("rejected", "missing_hook", "body_error", "webchat_body")
    voice = (
        not silent and problem not in ("synth", "empty") and not (unconfirmed and mode == "text_then_voice")
    )
    assert timeline.count("voice") == int(voice), label
    visible = mode != "voice_only" or not voice or problem in ("send", "webchat_voice")
    assert "".join(texts).count(body) == int(visible), label
    assert not any("<voice" in text or script in text or narration and narration in text for text in texts), (
        label
    )
    assistant = json.dumps(
        [row.get("content") for row in history if row["role"] == "assistant"], ensure_ascii=False
    )
    assert assistant.count(body) == 1 and "<voice" not in assistant, (label, assistant)
    if mode != "text_async_voice" and not silent and problem != "query":
        assert timeline.index("ready") < min(timeline.index(x) for x in ("body", "voice") if x in timeline), (
            label
        )
    if voice and "body" in timeline and problem != "query":
        if mode == "text_then_voice":
            assert timeline[-1] == "voice", label
        if mode == "voice_then_text" or mode == "text_async_voice" and problem == "slow":
            assert timeline.index("voice") < timeline.index("body"), label


async def main():
    cases = 0
    for mode in ("text_then_voice", "voice_then_text", "voice_only", "text_async_voice"):
        for tool in (True, False):
            for buffer in (False, True):
                for problem in (
                    "",
                    "refuse",
                    "synth",
                    "empty",
                    "send",
                    "slow",
                    "rejected",
                    "missing_hook",
                    "body_error",
                    "double_hook",
                    "query",
                    "fallback",
                    "text",
                    "webchat_body",
                    "webchat_voice",
                ):
                    await replay(
                        mode,
                        tool=tool,
                        buffer=buffer,
                        problem=problem,
                        narration="等一等" if buffer or problem in ("slow", "send") else "",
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
