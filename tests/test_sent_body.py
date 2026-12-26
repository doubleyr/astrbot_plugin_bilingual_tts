"""Offline regression tests for AstrBot's concurrent RespondStage and tool loop."""
import asyncio
import importlib
import sys
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, MagicMock, patch


def load_services():
    root = Path(__file__).resolve().parents[1]
    modules = {"tts_test": NS(__path__=[str(root)], __spec__=importlib.machinery.ModuleSpec("tts_test", None, is_package=True))}
    for name in ("astrbot", "astrbot.api", "astrbot.api.event", "astrbot.api.provider",
                 "astrbot.api.message_components", "tts_test.compat"):
        modules[name] = MagicMock()
    for name in ("catalog", "cleaning", "errors", "files", "plans", "platforms", "expression",
                 "rhythm", "sessions", "runtime", "synthesis"):
        modules["tts_test.core." + name] = MagicMock()
    modules["tts_test.providers"] = MagicMock()
    modules["tts_test.core.errors"].SpeechQueueFull = type("SpeechQueueFull", (Exception,), {})
    modules["tts_test.core.errors"].preview_error = str
    with patch.dict(sys.modules, modules):
        prompts = importlib.import_module("tts_test.core.prompts")
        tools = importlib.import_module("tts_test.core.tools")
        delivery = importlib.import_module("tts_test.core.delivery")
    class Plain(NS):
        def __init__(self, text):
            super().__init__(text=text)

    delivery.Plain = Plain
    delivery.ResultContentType = NS(LLM_RESULT="llm", STREAMING_FINISH="finish")
    caps = NS(platform="aiocqhttp", send_timeout_sec=1, allow_background_async=False)
    delivery.check_delivery_allowed = lambda *_: (True, "", caps)
    delivery.inspect_event_platform = lambda _: caps
    delivery.needs_silk = lambda _: False
    tools.Message = tools.TextPart = tools.PlainOutput = tools.MessageCompleted = NS
    tools.check_delivery_allowed = delivery.check_delivery_allowed
    tools.DeferredSpeech = lambda text, *args, **kw: NS(text=text, **kw)
    return tools.SpeechTool, delivery.ReplyDelivery, prompts.PromptBuilder, Plain, delivery, tools


SpeechTool, ReplyDelivery, PromptBuilder, Plain, delivery_module, tool_module = load_services()


class SentBodyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.event = e = NS(_btts_trigger="tool_calling", is_stopped=lambda: False, result=None)
        e.get_result = lambda: e.result
        e.clear_result = lambda: setattr(e, "result", None)
        self.turn = NS(input=NS(event=e, streaming=False), cancellation_requested=False, emit=MagicMock())
        self.decision = NS(role="assistant", content="正文",
                           tool_calls=[{"function": {"name": "send_voice_message"}}])
        self.run = NS(context=NS(_output_turn=self.turn, send_to_user=True),
                      run_end_reason="completed", messages=[NS(role="user"), self.decision])
        plans = MagicMock(voice={}, closing=False)
        plans.get_enable_smart_judge.return_value = plans.get_enable_text_clean.return_value = False
        plans.get_max_voice_length.return_value = 100
        plans.get_output_mode.return_value = "text_then_voice"
        plans.get_active_custom_tts_model.return_value = None
        plans.voice_scope.return_value = nullcontext()
        e._btts_generation = plans.generation
        services = {k: MagicMock() for k in ("catalog", "cleaning", "files", "prompts", "rhythm", "synthesis")}
        self.tool = SpeechTool(plans=plans, **services)
        self.tool.prompts.extract_tags_from_text = PromptBuilder.extract_tags_from_text
        self.tool.cleaning.check_skip_before_tts.return_value = None
        self.tool.rhythm.try_reserve_group_cooldown.return_value = True, "", None
        self.tool.rhythm.is_group_in_cooldown.return_value = False
        self.tool.synthesis.speech_slot.return_value = nullcontext(5)
        self.tool.synthesis.provider_audio = AsyncMock(return_value="voice.wav")
        self.delivery = ReplyDelivery(plans=plans, sessions=MagicMock(), **services)
        self.delivery._flush_deferred = AsyncMock()
        await self.tool.begin_voice_turn(e, self.run)

    async def call(self):
        return await self.tool.send_voice_message_tool_scoped(self.event, "你好", "", "", 1, "正文")

    async def done(self):
        await self.tool.finish_voice_turn(self.event, self.run, None, self.delivery)

    async def sent(self):
        self.event.result = NS(chain=[Plain(text="正文")])
        await self.delivery.on_after_message_sent(self.event)

    async def test_concurrent_send(self):
        self.event.result = NS(chain=[Plain(text="正文")])
        task = asyncio.create_task(self.call())
        await asyncio.sleep(0)
        await self.delivery.on_after_message_sent(self.event)
        self.event.clear_result()
        self.assertIsNone(await task)
        await self.done()
        await self.done()
        self.delivery._flush_deferred.assert_awaited_once()
        self.turn.emit.assert_not_called()
        self.assertEqual(len(self.run.messages), 2)

    async def test_stale_result_and_async_voice(self):
        self.tool.plans.get_output_mode.return_value = "text_async_voice"
        await self.sent()
        self.assertIsNone(await self.call())
        self.assertIsNone(self.event.get_result())
        await self.done()
        self.delivery._flush_deferred.assert_awaited_once()
        self.turn.emit.assert_not_called()

    async def test_synthesis_failure(self):
        await self.sent()
        self.event.clear_result()
        self.tool.synthesis.provider_audio.return_value = ""
        self.assertIsNone(await self.call())
        await self.done()
        self.turn.emit.assert_not_called()
        self.delivery._flush_deferred.assert_not_awaited()

    async def test_regular_single_round(self):
        self.decision.content = None
        self.assertIsNone(await self.call())
        await self.done()
        self.turn.emit.assert_called_once()
        self.assertEqual(len(self.run.messages), 3)

    async def test_multiple_calls_keep_loop(self):
        self.decision.tool_calls.append({"function": {"name": "other"}})
        await self.sent()
        self.assertIsInstance(await self.call(), str)

    async def test_failure_emits_clean_body_and_history_once(self):
        self.tool.synthesis.provider_audio.side_effect = RuntimeError("offline")
        self.decision.content = "前置文字"
        result = await self.tool.send_voice_message_tool_scoped(
            self.event, "你好", "", "", 1, "[voice]正文<voice score='4'>你好</voice><jp>こんにちは</jp>"
        )
        self.assertIsNone(result)
        await self.done()
        self.turn.emit.assert_called_once()
        self.assertEqual(self.turn.emit.call_args.args[0].content[0].text, "正文")
        self.assertEqual(self.run.messages[-1].content[0].text, "正文")
        self.delivery._flush_deferred.assert_not_awaited()

    async def test_voice_only_failure_uses_visible_text(self):
        self.tool.plans.get_output_mode.return_value = "voice_only"
        self.tool.synthesis.provider_audio.return_value = ""
        self.decision.content = [NS(type="think", text="隐藏"), NS(type="text", text="正文<jp>你好</jp>")]
        self.assertIsNone(await self.tool.send_voice_message_tool_scoped(self.event, "你好", "", "", 1, ""))
        await self.done()
        self.assertEqual(self.turn.emit.call_args.args[0].content[0].text, "正文")

    async def test_skip_reuses_body(self):
        self.tool.plans.still_allowed.return_value = False
        self.assertIsNone(await self.call())
        await self.done()
        self.turn.emit.assert_called_once()
        self.tool.synthesis.provider_audio.assert_not_awaited()

    async def test_already_cleaned(self):
        self.decision.content = None
        await self.sent()
        self.assertIsNone(await self.tool.send_voice_message_tool_scoped(
            self.event, "你好", "", "", 1, "正文<jp>你好</jp>"
        ))
        await self.done()
        self.turn.emit.assert_not_called()
        self.delivery._flush_deferred.assert_awaited_once()

    async def test_unrelated_message(self):
        self.event.result = NS(chain=[Plain(text="插件通知")])
        await self.delivery.on_after_message_sent(self.event)
        self.assertIsInstance(await self.call(), str)
        self.assertIsNotNone(self.event.result)

    async def test_decision_text_parts(self):
        self.decision.content = [NS(type="think"), NS(type="text", text="先发的回复")]
        self.event.result = NS(chain=[Plain(text="先发的回复")])
        await self.delivery.on_after_message_sent(self.event)
        self.assertIsNone(await self.call())
        await self.done()
        self.delivery._flush_deferred.assert_awaited_once()
        self.turn.emit.assert_not_called()

    async def test_cancelled_turn(self):
        await self.sent()
        self.assertIsNone(await self.call())
        self.turn.cancellation_requested = True
        await self.done()
        self.delivery._flush_deferred.assert_not_awaited()
        self.tool.rhythm.rollback_group_cooldown.assert_called_once()

    async def test_no_tool_cleans_history_and_body(self):
        self.event._btts_trigger = False
        raw = "正文[voice]<voice>台词</voice><jp>こんにちは</jp>"
        response = NS(completion_text=raw)
        await self.delivery.strip_voice_tags_from_llm_response(self.event, response)
        self.assertEqual(response.completion_text, "正文")
        image = object()
        self.event.result = NS(chain=[image, Plain(raw)])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [image, Plain("正文")])
        self.tool.plans.voice_scope.assert_not_called()
        self.tool.synthesis.provider_audio.assert_not_awaited()

    async def test_no_trigger_keeps_code_and_voice_only_text(self):
        del self.event._btts_trigger
        self.event.result = NS(result_content_type="llm", chain=[Plain("<jp>你好</jp>")])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("你好")])
        example = "示例 `<voice>保留</voice>`[voice]"
        self.event.result.chain = [Plain(example)]
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("示例 `<voice>保留</voice>`")])

    async def test_unrelated_command_untouched(self):
        self.event._btts_trigger = False
        raw = "<voice>示例</voice>"
        self.event.result = NS(result_content_type="command", chain=[Plain(raw)])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain(raw)])

    async def test_tool_available_but_not_called(self):
        self.event.result = NS(result_content_type="llm", chain=[Plain("[voice]正文")])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("正文")])
        self.tool.synthesis.provider_audio.assert_not_awaited()

    async def test_failed_tool_does_not_resynthesize_tags(self):
        self.tool.synthesis.provider_audio.return_value = ""
        self.assertIsNone(await self.call())
        await self.done()
        self.event.result = NS(chain=[Plain("正文<jp>こんにちは</jp>")])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("正文")])
        self.tool.synthesis.provider_audio.assert_awaited_once()

    async def test_no_replay_after_adapter_exception(self):
        self.event._btts_trigger = "self_smart"
        self.event.result = NS(chain=[Plain("正文<jp>こんにちは</jp>")])
        self.tool.plans.get_output_mode.return_value = "voice_then_text"
        with patch.object(delivery_module, "send_record", AsyncMock(side_effect=OSError)) as send:
            await self.delivery.handle_bilingual_tts(self.event)
            send.assert_awaited_once()
        self.assertEqual(self.event.result.chain, [Plain("正文")])
        self.tool.rhythm.rollback_group_cooldown.assert_called_once()

    async def test_tool_timeout_no_retry(self):
        self.tool.plans.get_output_mode.return_value = "voice_only"
        with patch.object(tool_module, "send_record", AsyncMock(side_effect=TimeoutError)) as send:
            self.assertIsNone(await self.call())
            await self.done()
            await self.call()
            send.assert_awaited_once()
        self.assertTrue(self.event._btts_send_unknown)
        self.turn.emit.assert_called_once()

    async def test_deferred_delivery_once(self):
        del self.delivery._flush_deferred
        self.tool.synthesis.provider_audio.return_value = __file__
        async def inline(fn, *args):
            return fn(*args)

        with (
            patch.object(delivery_module, "send_record", AsyncMock()) as send,
            patch.object(delivery_module, "logger") as log,
            patch.object(asyncio, "to_thread", inline),
        ):
            self.assertIsNone(await self.call())
            await self.done()
            self.event.result = NS(chain=[Plain("正文")])
            await self.delivery.handle_bilingual_tts(self.event)
            send.assert_not_awaited()
            await self.delivery.on_after_message_sent(self.event)
            await self.delivery.on_after_message_sent(self.event)
            send.assert_awaited_once()
            log.warning.assert_not_called()
        self.assertIsNone(self.event._btts_deferred)

    async def test_blocked_during_synthesis(self):
        def revoke(*args, **kwargs):
            self.tool.plans.still_allowed.return_value = False
            raise RuntimeError("permission changed")

        self.tool.synthesis.provider_audio.side_effect = revoke
        with patch.object(tool_module, "logger") as log:
            self.assertIsNone(await self.call())
            await self.done()
            log.error.assert_not_called()
            log.warning.assert_not_called()
        self.turn.emit.assert_called_once()
