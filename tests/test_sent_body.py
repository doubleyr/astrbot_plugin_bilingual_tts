"""Offline regression tests for AstrBot v4.30.5 concurrent RespondStage and tool loop."""
import asyncio
import importlib
import sys
import unittest
from collections import Counter
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, MagicMock, patch


def load_services():
    root = Path(__file__).resolve().parents[1]
    modules = {
        "tts_test": NS(
            __path__=[str(root)],
            __spec__=importlib.machinery.ModuleSpec("tts_test", None, is_package=True),
        )
    }
    for name in (
        "astrbot",
        "astrbot.api",
        "astrbot.api.event",
        "astrbot.api.provider",
        "astrbot.api.message_components",
        "tts_test.compat",
    ):
        modules[name] = MagicMock()
    for name in (
        "catalog",
        "cleaning",
        "files",
        "plans",
        "platforms",
        "expression",
        "sessions",
        "runtime",
        "synthesis",
    ):
        modules["tts_test.core." + name] = MagicMock()
    modules["tts_test.providers"] = MagicMock()
    with patch.dict(sys.modules, modules):
        rhythm = importlib.import_module("tts_test.core.rhythm")
        prompts = importlib.import_module("tts_test.core.prompts")
        turn = importlib.import_module("tts_test.core.turn")
        outbound = importlib.import_module("tts_test.core.outbound")
        tools = importlib.import_module("tts_test.core.tools")
        delivery = importlib.import_module("tts_test.core.delivery")

    class Plain(NS):
        def __init__(self, text):
            super().__init__(text=text)

    turn.Plain = delivery.Plain = outbound.Plain = Plain
    turn.ResultContentType = delivery.ResultContentType = NS(
        LLM_RESULT="llm", STREAMING_FINISH="finish", GENERAL_RESULT="general"
    )
    caps = NS(platform="aiocqhttp", send_timeout_sec=1, allow_background_async=False)
    delivery.check_delivery_allowed = lambda *_: (True, "", caps)
    delivery.inspect_event_platform = lambda _: caps
    tools.Message = tools.TextPart = tools.PlainOutput = tools.MessageCompleted = NS
    tools.check_delivery_allowed = delivery.check_delivery_allowed
    delivery.DeferredSpeech = tools.DeferredSpeech = lambda text, *args, **kw: NS(
        text=text,
        audio_path=kw.get("audio_path"),
        gkey=kw.get("gkey", ""),
        reservation=kw.get("reservation"),
        synth_ms=kw.get("synth_ms"),
        emotion=args[0] if len(args) > 0 else kw.get("emotion", ""),
        speed=args[1] if len(args) > 1 else kw.get("speed"),
        style=kw.get("style", ""),
        intensity=kw.get("intensity"),
    )
    prompts.TextPart = NS
    prompts.check_delivery_allowed = delivery.check_delivery_allowed
    return (
        tools.SpeechTool,
        delivery.ReplyDelivery,
        prompts.PromptBuilder,
        rhythm.ConversationRhythm,
        Plain,
        delivery,
        tools,
        prompts,
        outbound,
    )


(
    SpeechTool,
    ReplyDelivery,
    PromptBuilder,
    ConversationRhythm,
    Plain,
    delivery_module,
    tool_module,
    prompts_module,
    outbound_module,
) = load_services()


def make_plans():
    plans = MagicMock(voice={}, closing=False, config={"enable": True})
    plans.generation = object()
    plans.voice_enabled.return_value = True
    plans.still_allowed.return_value = True
    plans.get_enable_advanced_tts.return_value = True
    plans.get_enable_smart_judge.return_value = False
    plans.get_enable_text_clean.return_value = False
    plans.get_max_voice_length.return_value = 100
    plans.get_output_mode.return_value = "text_then_voice"
    plans.get_active_custom_tts_model.return_value = None
    plans.get_group_cooldown.return_value = 0
    plans.get_speak_tendency.return_value = 50
    plans.get_speak_probability.return_value = 100
    plans.is_split_language_mode.return_value = False
    plans.get_target_language.return_value = "日语"
    plans.uses_direct_model.return_value = False
    plans.voice_scope.return_value = nullcontext()
    return plans


class SentBodyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.event = e = NS(_btts_trigger="tool_calling", is_stopped=lambda: False, result=None)
        e.get_result = lambda: e.result
        e.set_result = lambda result: setattr(e, "result", result)
        e.send = AsyncMock(return_value=None)
        e.clear_result = lambda: setattr(e, "result", None)
        self.turn = NS(input=NS(event=e, streaming=False), cancellation_requested=False, emit=MagicMock())
        self.decision = NS(
            role="assistant",
            content="正文",
            tool_calls=[{"function": {"name": "send_voice_message"}}],
        )
        self.run = NS(
            context=NS(_output_turn=self.turn, send_to_user=True),
            run_end_reason="completed",
            messages=[NS(role="user"), self.decision],
        )
        self.plans = plans = make_plans()
        e._btts_generation = plans.generation
        services = {k: MagicMock() for k in ("catalog", "cleaning", "files", "prompts", "rhythm", "synthesis")}
        services["rhythm"].delivery_counts = Counter()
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

    async def call(self, reply_text="正文", text="你好"):
        return await self.tool.send_voice_message_tool_scoped(self.event, text, "", "", 1, reply_text)

    async def done(self):
        await self.tool.finish_voice_turn(self.event, self.run, None, self.delivery)

    async def sent(self, text="正文"):
        self.event.result = NS(chain=[Plain(text=text)], result_content_type="llm")
        await self.delivery.on_after_message_sent(self.event)

    async def test_concurrent_send(self):
        self.event.result = NS(chain=[Plain(text="正文")], result_content_type="llm")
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

    async def test_long_answer_replaces_preamble_even_when_synthesis_fails(self):
        answer = "完整答案" * 1500
        self.decision.content = "稍等。"
        self.tool.synthesis.provider_audio.side_effect = TimeoutError()
        self.assertIsNone(await self.call(answer + "[voice]"))
        await self.done()
        self.event.result = NS(chain=[Plain("稍等。")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain(answer)])
        self.assertEqual(self.decision.content, answer)
        self.turn.emit.assert_not_called()

    async def test_same_voice_calls_end_loop_once_without_losing_ids(self):
        self.decision.tool_calls = [
            NS(id="first", function=NS(name="send_voice_message", arguments='{"text":"你好","reply_text":"正文"}')),
            NS(id="second", function=NS(name="send_voice_message", arguments='{"reply_text":"正文", "text":"你好"}')),
        ]
        self.assertIsNone(await self.call())
        await self.call()
        await self.done()
        self.assertEqual([c.id for c in self.decision.tool_calls], ["first", "second"])
        self.tool.synthesis.provider_audio.assert_awaited_once()
        self.assertEqual(self.event._btts_final_body.body, "正文")

    async def test_distinct_voice_calls_do_not_count_as_a_single_decision(self):
        self.decision.tool_calls = [
            {"function": {"name": "send_voice_message", "arguments": {"text": t}}}
            for t in ("你好", "再见")
        ]
        self.assertIsInstance(await self.call(), str)
        self.tool.synthesis.provider_audio.assert_not_awaited()

    async def test_mixed_tool_waits_for_answer_and_allows_later_voice(self):
        self.decision.content = "检索中<jp>等等</jp>"
        self.decision.tool_calls.append({"function": {"name": "lookup"}})
        self.assertIsInstance(await self.call("", "等等"), str)
        self.tool.synthesis.provider_audio.assert_not_awaited()
        self.assertEqual(self.decision.content, "检索中")
        self.run.messages.extend([NS(role="tool"), NS(
            role="assistant", content=None, tool_calls=[{"function": {"name": "send_voice_message"}}]
        )])
        self.assertIsNone(await self.call("查到了。"))
        await self.done()
        self.event.result = NS(chain=[Plain("检索中<jp>等等</jp>"), Plain("查到了。")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("检索中"), Plain("查到了。")])
        self.tool.synthesis.provider_audio.assert_awaited_once()

    async def test_empty_reply_with_only_preamble_leaves_work_to_agent(self):
        self.decision.content = "稍等，我查查。"
        self.assertIsInstance(await self.call(""), str)
        self.tool.synthesis.provider_audio.assert_not_awaited()

    async def test_pending_notice_survives_early_narration_without_unlocking_audio(self):
        notice = NS(chain=[Plain("独立通知")], result_content_type="general")
        self.event._btts_turn.remember_notice(notice)
        self.event.result = NS(chain=[Plain("正文")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.event.clear_result()
        self.assertIsNone(await self.call())
        self.assertIs(self.event.result, notice)
        await self.event.send(notice)
        self.event.clear_result()
        await self.done()
        self.turn.emit.assert_called_once()
        self.delivery._flush_deferred.assert_not_awaited()
        self.assertEqual(self.turn.emit.call_args.args[0].content[0].text, "正文")

    async def test_stale_notice_with_identical_text_cannot_confirm_the_answer(self):
        self.event.result = NS(chain=[Plain("正文")], result_content_type="general")
        await self.delivery.on_after_message_sent(self.event)
        self.decision.content = None
        self.assertIsNone(await self.call())
        await self.done()
        self.delivery._flush_deferred.assert_not_awaited()
        self.turn.emit.assert_called_once()

    async def test_voice_only_keeps_early_attachment_and_readable_history(self):
        self.plans.get_output_mode.return_value = "voice_only"
        image = object()
        self.event.result = NS(chain=[Plain("正文"), image], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        with (
            patch.object(tool_module, "send_record", AsyncMock()),
            patch.object(tool_module, "MessageChain", NS),
            patch.object(tool_module, "content_from_chain", lambda chain: tuple(chain.chain)),
        ):
            self.assertIsNone(await self.call())
            await self.done()
        self.assertEqual(self.decision.content, "正文")
        self.turn.emit.assert_called_once()
        self.assertEqual(self.turn.emit.call_args.args[0].content, (image,))

    async def test_completed_earlier_tool_with_buffered_output(self):
        self.run.messages.insert(-1, NS(role="tool"))
        self.decision.content = "等一下"
        self.assertIsNone(await self.call(reply_text="查到了。<jp>結果</jp>"))
        await self.done()
        self.turn.emit.assert_not_called()
        image = object()
        self.event.result = NS(chain=[Plain("检索中"), image, Plain("等一下")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("检索中"), image, Plain("查到了。")])
        await self.event.send(self.event.result)
        await self.delivery.on_after_message_sent(self.event)
        self.delivery._flush_deferred.assert_awaited_once()

    async def test_mixed_tool_preamble_does_not_synthesize_tags(self):
        self.decision.tool_calls.append({"function": {"name": "other"}})
        self.decision.content = "正在查询<jp>こんにちは</jp>"
        self.event.result = NS(chain=[Plain(self.decision.content)], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("正在查询")])
        self.tool.synthesis.provider_audio.assert_not_awaited()

    async def test_cancelled_turn_discards_queued_narration(self):
        self.assertIsNone(await self.call())
        self.turn.cancellation_requested = True
        await self.done()
        self.event.result = NS(chain=[Plain("正文")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [])
        self.delivery._flush_deferred.assert_not_awaited()

    async def test_multiple_calls_keep_loop(self):
        self.decision.tool_calls.append({"function": {"name": "other"}})
        await self.sent()
        res = await self.call()
        self.assertIsInstance(res, str)
        self.assertNotIn("请继续输出", res)

    async def test_failure_without_narration_emits_clean_body_and_history_once(self):
        self.tool.synthesis.provider_audio.side_effect = RuntimeError("offline")
        self.decision.content = None
        result = await self.tool.send_voice_message_tool_scoped(
            self.event, "你好", "", "", 1, "[voice]正文<voice score='4'>你好</voice><jp>こんにちは</jp>"
        )
        self.assertIsNone(result)
        await self.done()
        self.turn.emit.assert_called_once()
        self.assertEqual(self.turn.emit.call_args.args[0].content[0].text, "正文")
        self.assertEqual(self.run.messages[-1].content[0].text, "正文")
        self.delivery._flush_deferred.assert_not_awaited()

    async def test_failure_with_pending_narration_does_not_duplicate_body_or_history(self):
        self.tool.synthesis.provider_audio.side_effect = RuntimeError("offline")
        self.decision.content = "前置文字<jp>こんにちは</jp>"
        self.assertIsNone(await self.call(reply_text="正文"))
        await self.done()
        self.turn.emit.assert_not_called()
        self.assertEqual(len(self.run.messages), 2)
        self.assertEqual(self.decision.content, "正文")
        self.delivery._flush_deferred.assert_not_awaited()

    async def test_voice_only_failure_with_narration_cleans_history_without_reemit(self):
        self.tool.plans.get_output_mode.return_value = "voice_only"
        self.tool.synthesis.provider_audio.return_value = ""
        self.decision.content = [NS(type="think", text="隐藏"), NS(type="text", text="正文<jp>你好</jp>")]
        self.assertIsNone(await self.tool.send_voice_message_tool_scoped(self.event, "你好", "", "", 1, ""))
        await self.done()
        self.turn.emit.assert_not_called()
        self.assertEqual(len(self.run.messages), 2)
        self.assertEqual(self.decision.content[1].text, "正文")

    async def test_missing_body_returns_status_without_rewrite_instruction(self):
        self.tool.plans.get_output_mode.return_value = "voice_only"
        self.tool.synthesis.provider_audio.return_value = ""
        self.decision.content = [NS(type="think", text="隐藏")]
        res = await self.tool.send_voice_message_tool_scoped(self.event, "你好", "", "", 1, "")
        self.assertIsInstance(res, str)
        self.assertNotIn("文字回复", res)

    async def test_skip_without_narration_reuses_body(self):
        self.decision.content = None
        self.tool.plans.still_allowed.return_value = False
        self.assertIsNone(await self.call())
        await self.done()
        self.turn.emit.assert_called_once()
        self.tool.synthesis.provider_audio.assert_not_awaited()

    async def test_already_cleaned(self):
        self.decision.content = None
        await self.sent()
        self.assertIsNone(
            await self.tool.send_voice_message_tool_scoped(self.event, "你好", "", "", 1, "正文<jp>你好</jp>")
        )
        await self.done()
        self.turn.emit.assert_not_called()
        self.delivery._flush_deferred.assert_awaited_once()

    async def test_sent_notice_does_not_force_a_rewrite_or_direct_resend(self):
        self.event.result = NS(chain=[Plain(text="插件通知")])
        await self.delivery.on_after_message_sent(self.event)
        self.assertIsNone(await self.call())
        self.assertIsNone(self.event.result)
        await self.done()
        self.delivery._flush_deferred.assert_not_awaited()
        self.assertEqual(self.event._btts_final_body.body, "正文")

    async def test_unrelated_notice_then_cleared_does_not_block_real_narration(self):
        self.event.result = NS(chain=[Plain(text="插件通知")])
        await self.delivery.on_after_message_sent(self.event)
        self.event.clear_result()
        await self.sent("正文")
        self.event.clear_result()
        self.assertIsNone(await self.call())
        await self.done()
        self.delivery._flush_deferred.assert_awaited_once()
        self.turn.emit.assert_not_called()

    async def test_sent_preamble_is_not_the_answer(self):
        self.decision.content = [NS(type="think"), NS(type="text", text="先发的回复")]
        self.event.result = NS(chain=[Plain(text="先发的回复")])
        await self.delivery.on_after_message_sent(self.event)
        self.assertIsNone(await self.call())
        await self.done()
        self.delivery._flush_deferred.assert_not_awaited()
        self.turn.emit.assert_called_once()
        self.assertEqual(self.turn.emit.call_args.args[0].content[0].text, "正文")
        self.assertEqual(self.decision.content[0].type, "think")
        self.assertEqual(self.decision.content[1].text, "正文")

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

    async def test_disabled_plugin_does_not_strip_unrelated_llm_tags(self):
        self.plans.config["enable"] = False
        del self.event._btts_trigger
        raw = "讨论标签 <voice>示例</voice> 和 [voice]"
        response = NS(completion_text=raw)
        await self.delivery.strip_voice_tags_from_llm_response(self.event, response)
        self.assertEqual(response.completion_text, raw)
        self.event.result = NS(result_content_type="llm", chain=[Plain(raw)])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain(raw)])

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
        self.decision.tool_calls = []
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
        self.decision.content = None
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
            await self.event.send(self.event.result)
            await self.delivery.on_after_message_sent(self.event)
            await self.delivery.on_after_message_sent(self.event)
            send.assert_awaited_once()
            log.warning.assert_not_called()
        self.assertIsNone(self.event._btts_deferred)

    async def test_blocked_during_synthesis(self):
        self.decision.content = None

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

    async def test_finish_after_sent_body_blocked_updates_counts_and_rhythm(self):
        del self.delivery._flush_deferred
        self.plans.still_allowed.return_value = False
        self.event._btts_deferred = tool_module.DeferredSpeech("你好", audio_path="a.wav", gkey="g", reservation=(1, None))
        await self.delivery.finish_after_sent_body(self.event, spoke=False)
        self.assertEqual(self.delivery.rhythm.delivery_counts["blocked"], 1)
        self.delivery.rhythm.rollback_group_cooldown.assert_called_once()
        self.delivery.rhythm.update_rhythm_after_turn.assert_called_once_with(self.event, spoke_voice=False)


class AstrBot4305RuntimeRegressionTests(unittest.IsolatedAsyncioTestCase):
    """Simulate AstrBot v4.30.5 native runner + present_turn + ResultDecorateStage + RespondStage."""

    def _build_stack(self, *, streaming=False, output_mode="text_then_voice", smart=False):
        plans = make_plans()
        plans.get_output_mode.return_value = output_mode
        plans.get_enable_smart_judge.return_value = smart
        sessions = MagicMock()
        sessions.extract_event_identity.return_value = ("aiocqhttp:GroupMessage:100", "100", "u1", "aiocqhttp:GroupMessage:100")
        rhythm = ConversationRhythm(plans=plans, sessions=sessions)
        prompts = PromptBuilder(plans=plans, rhythm=rhythm, sessions=sessions)
        cleaning = MagicMock()
        cleaning.check_skip_before_tts.return_value = None
        files = MagicMock()
        catalog = MagicMock()
        synthesis = MagicMock()
        synthesis.speech_slot.return_value = nullcontext(5)
        synthesis.provider_audio = AsyncMock(return_value=__file__)
        tool = SpeechTool(
            catalog=catalog,
            cleaning=cleaning,
            files=files,
            plans=plans,
            prompts=prompts,
            rhythm=rhythm,
            synthesis=synthesis,
        )
        delivery = ReplyDelivery(
            catalog=catalog,
            cleaning=cleaning,
            files=files,
            plans=plans,
            prompts=prompts,
            rhythm=rhythm,
            sessions=sessions,
            synthesis=synthesis,
        )
        event = NS(_btts_trigger="tool_calling", is_stopped=lambda: False, result=None)
        event.get_result = lambda: event.result
        event.send = AsyncMock(return_value=None)
        event.set_result = lambda res: setattr(event, "result", res)
        event.clear_result = lambda: setattr(event, "result", None)
        event._btts_generation = plans.generation
        return plans, rhythm, prompts, tool, delivery, event, streaming

    async def _run_simulated_turn(
        self,
        *,
        narration,
        reply_text="正文",
        speech_text="こんにちは",
        output_mode="text_then_voice",
        buffer_intermediate=False,
        reply_prefix="",
        strip_punctuation=False,
        narration_before_tool=False,
        respond_delay=0.0,
        synth_delay=0.0,
        synth_result=__file__,
        synth_error=None,
        decorate_delay=0.0,
        body_failed=False,
        send_error=None,
        cooldown=0,
    ):
        plans, rhythm, prompts, tool, delivery, event, _ = self._build_stack(
            streaming=False, output_mode=output_mode
        )
        plans.get_group_cooldown.return_value = cooldown
        timeline = []
        sent_texts = []
        sent_records = []
        tool_direct_resends = []

        async def fake_provider_audio(*args, **kwargs):
            if synth_delay:
                await asyncio.sleep(synth_delay)
            timeline.append("synth_done")
            if synth_error is not None:
                raise synth_error
            return synth_result

        tool.synthesis.provider_audio = AsyncMock(side_effect=fake_provider_audio)

        queue: asyncio.Queue = asyncio.Queue()
        turn = NS(input=NS(event=event, streaming=False), cancellation_requested=False)
        turn.emit = lambda payload: queue.put_nowait(payload)

        decision = NS(
            role="assistant",
            content=narration,
            tool_calls=[{"function": {"name": "send_voice_message"}}],
        )
        run = NS(
            context=NS(_output_turn=turn, send_to_user=True),
            run_end_reason="completed",
            messages=[NS(role="user"), decision],
        )
        await tool.begin_voice_turn(event, run)

        async def deliver_chain(chain):
            result = NS(chain=list(chain), result_content_type="llm")
            event.set_result(result)
            # ResultDecorateStage: on_decorating_result first, then host reply_prefix / segmented_reply
            await delivery.handle_bilingual_tts(event)
            result = event.get_result()
            if result is None or not result.chain:
                event.clear_result()
                return
            if reply_prefix:
                for comp in result.chain:
                    if isinstance(comp, Plain):
                        comp.text = reply_prefix + comp.text
                        break
            if strip_punctuation:
                new_chain = []
                for comp in result.chain:
                    if isinstance(comp, Plain):
                        cleaned = comp.text.rstrip("。？！~…")
                        if cleaned:
                            new_chain.append(Plain(cleaned))
                    else:
                        new_chain.append(comp)
                result.chain = new_chain
            if decorate_delay:
                await asyncio.sleep(decorate_delay)
            result = event.get_result()
            if result is None:
                return
            # RespondStage holds local reference `result` across await event.send(...)
            if respond_delay:
                await asyncio.sleep(respond_delay)
            if body_failed:
                event.clear_result()
                return
            text = "".join(c.text or "" for c in result.chain if isinstance(c, Plain))
            if text.strip():
                await event.send(result)
                timeline.append("text")
                sent_texts.append(text)
            await delivery.on_after_message_sent(event)
            event.clear_result()

        async def present_turn_task():
            buffered = []
            while True:
                item = await queue.get()
                if item == "TURN_FINISHED":
                    if buffered:
                        await deliver_chain(buffered)
                    return
                chain = [Plain(p.text) for p in item.content if getattr(p, "text", None)]
                if not chain:
                    continue
                if buffer_intermediate:
                    buffered.extend(chain)
                else:
                    await deliver_chain(chain)

        async def fake_send_record(_event, record, _files):
            timeline.append("voice")
            if send_error:
                raise send_error
            sent_records.append(record)
            return {"message_id": f"m{len(sent_records)}"}

        async def inline(fn, *args):
            return fn(*args)

        # AstrBot ToolLoopAgentRunner L2233-2234 emits narration BEFORE entering tool
        if narration:
            visible = narration if isinstance(narration, str) else "".join(
                getattr(p, "text", "") or "" for p in narration if getattr(p, "type", None) == "text"
            )
            if visible:
                turn.emit(NS(content=(NS(text=visible),)))

        with (
            patch.object(delivery_module, "send_record", AsyncMock(side_effect=fake_send_record)),
            patch.object(tool_module, "send_record", AsyncMock(side_effect=fake_send_record)),
            patch.object(asyncio, "to_thread", inline),
        ):
            pipeline_task = asyncio.create_task(present_turn_task())
            if narration_before_tool:
                # Let present_turn run ResultDecorateStage (and start RespondStage) BEFORE tool starts
                await asyncio.sleep(0)
                await asyncio.sleep(0)

            event._btts_tool_running = True
            try:
                tool_ret = await tool.send_voice_message_tool_scoped(
                    event, speech_text, "", "", 1.0, reply_text
                )
            finally:
                event._btts_tool_running = False

            # Simulate tool_executor.py L677-685 when tool returns None
            if tool_ret is None:
                res = event.get_result()
                if res is not None and getattr(res, "chain", None):
                    tool_direct_resends.append(res.chain)
            # Simulate MainAgentHooks.on_tool_end L96
            event.clear_result()

            if tool_ret is None:
                await tool.finish_voice_turn(event, run, None, delivery)
            turn.emit("TURN_FINISHED")
            await pipeline_task

        return {
            "timeline": timeline,
            "tool_ret": tool_ret,
            "sent_texts": sent_texts,
            "sent_records": sent_records,
            "tool_direct_resends": tool_direct_resends,
            "messages": run.messages,
            "rhythm": rhythm,
            "event": event,
        }

    async def test_fast_tool_with_narration_no_duplicate_body_or_history(self):
        # Tool returns immediately before present_turn even wakes up to call event.set_result
        res = await self._run_simulated_turn(
            narration="前置正文",
            reply_text="工具正文",
            output_mode="text_async_voice",
            narration_before_tool=False,
        )
        self.assertIsNone(res["tool_ret"])
        self.assertEqual(res["sent_texts"], ["工具正文"])
        self.assertEqual(res["messages"][1].content, "工具正文")
        self.assertEqual(len(res["sent_records"]), 1)
        self.assertEqual(res["tool_direct_resends"], [])
        self.assertEqual(len(res["messages"]), 2)

    async def test_buffer_intermediate_messages_single_body_and_voice(self):
        res = await self._run_simulated_turn(
            narration="缓冲正文",
            reply_text="缓冲正文",
            output_mode="text_then_voice",
            buffer_intermediate=True,
        )
        self.assertIsNone(res["tool_ret"])
        self.assertEqual(res["sent_texts"], ["缓冲正文"])
        self.assertEqual(len(res["sent_records"]), 1)
        self.assertEqual(res["tool_direct_resends"], [])
        self.assertEqual(len(res["messages"]), 2)

    async def test_early_narration_before_tool_no_double_rhythm_or_double_voice(self):
        # Case A: plain narration arrives at ResultDecorateStage before tool starts
        res = await self._run_simulated_turn(
            narration="早到的正文",
            reply_text="早到的正文",
            output_mode="text_then_voice",
            narration_before_tool=True,
        )
        self.assertIsNone(res["tool_ret"])
        self.assertEqual(res["sent_texts"], ["早到的正文"])
        self.assertEqual(len(res["sent_records"]), 1)
        self.assertEqual(res["rhythm"].skips["no_tool"], 0)
        rkey = res["rhythm"].get_rhythm_key(res["event"])
        self.assertEqual(res["rhythm"].get_rhythm_state(rkey)["consecutive_voice"], 1)

        # Case B: early narration accidentally carries <jp> tag -> must NOT double synthesize!
        res_tag = await self._run_simulated_turn(
            narration="早到的正文<jp>こんにちは</jp>",
            reply_text="早到的正文",
            output_mode="text_then_voice",
            narration_before_tool=True,
        )
        self.assertIsNone(res_tag["tool_ret"])
        self.assertEqual(res_tag["sent_texts"], ["早到的正文"])
        self.assertEqual(len(res_tag["sent_records"]), 1)
        self.assertEqual(res_tag["rhythm"].skips["no_tool"], 0)
        self.assertEqual(res_tag["messages"][1].content, "早到的正文")

    async def test_slow_decorator_and_slow_respond_do_not_resend_body(self):
        res = await self._run_simulated_turn(
            narration="慢速发送的正文",
            reply_text="慢速发送的正文",
            output_mode="text_then_voice",
            narration_before_tool=True,
            respond_delay=0.08,
            synth_delay=0.0,
            decorate_delay=0.02,
        )
        self.assertIsNone(res["tool_ret"])
        self.assertEqual(res["sent_texts"], ["慢速发送的正文"])
        self.assertEqual(len(res["sent_records"]), 1)
        self.assertEqual(res["tool_direct_resends"], [])
        self.assertEqual(len(res["messages"]), 2)

    async def test_reply_prefix_and_segmented_reply_still_match_single_round(self):
        res = await self._run_simulated_turn(
            narration="今天辛苦啦！",
            reply_text="今天辛苦啦！",
            output_mode="text_then_voice",
            narration_before_tool=True,
            reply_prefix="[Bot] ",
            strip_punctuation=True,
        )
        self.assertIsNone(res["tool_ret"])
        self.assertEqual(res["sent_texts"], ["[Bot] 今天辛苦啦"])
        self.assertEqual(len(res["sent_records"]), 1)
        self.assertEqual(res["tool_direct_resends"], [])
        self.assertEqual(len(res["messages"]), 2)

    async def test_streaming_host_does_not_ask_for_a_rewrite(self):
        for narration in ("完整正文", None):
            _, _, prompts, tool, delivery, event, _ = self._build_stack(streaming=True)
            turn = NS(input=NS(event=event, streaming=True), cancellation_requested=False, emit=MagicMock())
            decision = NS(role="assistant", content=narration, tool_calls=[{"function": {"name": "send_voice_message"}}])
            run = NS(context=NS(_output_turn=turn, send_to_user=True), run_end_reason="completed",
                     messages=[NS(role="user"), decision])
            await tool.begin_voice_turn(event, run)
            ret = await tool.send_voice_message_tool_scoped(event, "こんにちは", "", "", 1.0, "完整正文")
            self.assertIsNone(ret)
            await tool.finish_voice_turn(event, run, None, delivery)
            self.assertEqual(turn.emit.call_count, int(not narration))
            delivery._flush_deferred = AsyncMock()
            event.result = NS(chain=[Plain("其他消息")], result_content_type="finish")
            await delivery.handle_bilingual_tts(event)
            delivery._flush_deferred.assert_not_awaited()
            event.result = NS(chain=[Plain("完整正文")], result_content_type="finish")
            await delivery.handle_bilingual_tts(event)
            await delivery.handle_bilingual_tts(event)
            delivery._flush_deferred.assert_awaited_once()
            req = NS(system_prompt="", extra_user_content_parts=[], func_tool=None)
            await prompts.inject_voice_prompt_scoped(event, req)
            self.assertNotIn("输出简短的文字回复", req.extra_user_content_parts[-1].text)

    async def test_round2_with_existing_narration_warns_not_to_repeat_body(self):
        plans, rhythm, prompts, tool, delivery, event, _ = self._build_stack(
            streaming=False, output_mode="text_then_voice"
        )
        event._btts_tool_sent = True
        req = NS(system_prompt="", extra_user_content_parts=[], func_tool=None)
        await prompts.inject_voice_prompt_scoped(event, req)
        hint = req.extra_user_content_parts[-1].text
        self.assertIn("不要重复已发送的正文", hint)

    async def test_voice_only_with_pending_narration_success_suppresses_text_and_failure_keeps_clean_text(self):
        # Success: voice sent, pending narration text stripped by voice_only delivery path
        res_ok = await self._run_simulated_turn(
            narration="多余文字",
            reply_text="多余文字",
            output_mode="voice_only",
            buffer_intermediate=True,
        )
        self.assertIsNone(res_ok["tool_ret"])
        self.assertEqual(res_ok["sent_texts"], [])
        self.assertEqual(len(res_ok["sent_records"]), 1)

        # Failure: voice fails, pending narration cleaned and delivered once as fallback
        res_fail = await self._run_simulated_turn(
            narration="兜底文字<jp>こんにちは</jp>",
            reply_text="",
            output_mode="voice_only",
            buffer_intermediate=True,
            synth_result="",
        )
        self.assertIsNone(res_fail["tool_ret"])
        self.assertEqual(res_fail["sent_texts"], ["兜底文字"])
        self.assertEqual(res_fail["sent_records"], [])
        self.assertEqual(res_fail["messages"][1].content, "兜底文字")

    async def test_simple_mode_delivery_and_failure(self):
        async def inline(fn, *args):
            return fn(*args)

        for mode, expected in {
            "text_then_voice": ["synth", "正文", "voice"],
            "voice_then_text": ["synth", "voice", "正文"],
            "voice_only": ["synth", "voice"],
            "text_async_voice": ["正文", "synth", "voice"],
        }.items():
            for failure in (None, "synth", "voice"):
                with self.subTest(mode=mode, failure=failure):
                    plans, rhythm, _, tool, delivery, event, _ = self._build_stack(output_mode=mode)
                    plans.get_group_cooldown.return_value = 60
                    timeline = []

                    async def synth(*args, **kwargs):
                        timeline.append("synth")
                        if failure == "synth":
                            raise TimeoutError()
                        return __file__

                    async def send(*args):
                        timeline.append("voice")
                        if failure == "voice":
                            raise TimeoutError()

                    tool.synthesis.provider_audio = synth
                    event._btts_trigger = "self_smart"
                    event.result = NS(chain=[Plain("正文<jp>こんにちは</jp>")], result_content_type="llm")
                    with patch.object(delivery_module, "send_record", send), patch.object(asyncio, "to_thread", inline):
                        await delivery.handle_bilingual_tts(event)
                        if event.result.chain:
                            await event.send(event.result)
                            timeline.extend(p.text for p in event.result.chain)
                            await delivery.on_after_message_sent(event)
                            await delivery.on_after_message_sent(event)
                    order = list(expected)
                    if failure and mode == "voice_only":
                        order.append("正文")
                    if failure == "synth":
                        order.remove("voice")
                    self.assertEqual(timeline, order)
                    self.assertEqual(bool(rhythm.group_last_voice_ts), not failure)

    async def test_sent_any_requires_every_final_plain_segment(self):
        for mode in ("text_then_voice", "text_async_voice"):
            for failure in ("none", "second", "both", "unconfirmed", "copied", "no_text", "image"):
                with self.subTest(mode=mode, failure=failure):
                    _, rhythm, _, tool, delivery, event, _ = self._build_stack(output_mode=mode)
                    event._btts_trigger = "self_smart"
                    event.result = NS(chain=[Plain("正文<jp>你好</jp>")], result_content_type="llm")
                    sender = event.send
                    delivery._flush_deferred = AsyncMock()
                    await delivery.handle_bilingual_tts(event)
                    # ResultDecorateStage splits after the plugin returns. An
                    # image succeeds even when every attempt to send text fails.
                    parts = [Plain("前缀 正"), Plain("文")] if failure != "no_text" else []
                    event.result.chain = [*parts, object()]
                    if failure == "image":
                        sender.return_value = False
                        await event.send(NS(chain=event.result.chain[-1:]))
                    for i, part in enumerate(parts):
                        sender.side_effect = RuntimeError() if failure == "both" or (i and failure == "second") else None
                        sender.return_value = False if failure == "unconfirmed" else None
                        try:
                            await event.send(NS(chain=[Plain(part.text) if failure == "copied" else part]))
                        except RuntimeError:
                            pass
                    sender.side_effect = None
                    sender.return_value = None
                    if failure != "image":
                        await event.send(NS(chain=event.result.chain[-1:]))
                    await delivery.on_after_message_sent(event)
                    await delivery.on_after_message_sent(event)
                    self.assertIs(event.send, sender)
                    self.assertEqual(delivery._flush_deferred.await_count, int(failure in ("none", "image")))
                    self.assertEqual(tool.synthesis.provider_audio.await_count, int(mode == "text_then_voice"))
                    self.assertFalse(rhythm.group_last_voice_ts)

    async def test_text_stream_keeps_code_and_attachment_across_split_tags(self):
        image = object()

        def chain(*parts):
            return NS(chain=parts, derive=lambda remaining: chain(*remaining))

        async def source():
            yield chain(Plain("正文。"))
            yield chain(Plain("示例 `<vo"))
            yield chain(Plain("ice>代码</voice>`<v"))
            yield chain(Plain("oice>台词</voice>[vo"))
            yield chain(Plain("ice]"), image)

        class Event:
            async def send_streaming(self, generator, fallback):
                return [part async for chunk in generator for part in chunk.chain], fallback

        event = Event()
        outbound_module.protect_text_stream(event)
        parts, fallback = await event.send_streaming(source(), True)
        self.assertTrue(fallback)
        self.assertEqual(parts, [Plain("正文。"), Plain("示例 `<voice>代码</voice>`"), image])
        self.assertNotIn("send_streaming", vars(event))

    async def test_delivery_timeline(self):
        for mode, expected in {
            "text_then_voice": ["synth_done", "text", "voice"],
            "voice_then_text": ["synth_done", "voice", "text"],
            "voice_only": ["synth_done", "voice"],
            "text_async_voice": ["text", "synth_done", "voice"],
        }.items():
            for timing in ("early", "during", "buffered", "no_narration"):
                with self.subTest(mode=mode, timing=timing):
                    res = await self._run_simulated_turn(
                        narration=None if timing == "no_narration" else "稍等。",
                        reply_text="答案是 42。<jp>答え</jp>",
                        output_mode=mode,
                        narration_before_tool=timing == "early",
                        buffer_intermediate=timing == "buffered",
                        synth_delay=0.005,
                    )
                    self.assertIsNone(res["tool_ret"])
                    self.assertEqual(res["timeline"], expected)
                    self.assertEqual(res["sent_texts"], [] if mode == "voice_only" else ["答案是 42。"])
                    self.assertEqual(res["tool_direct_resends"], [])

    async def test_synthesis_failure_uses_clean_body_once(self):
        for mode in ("text_then_voice", "voice_then_text", "voice_only", "text_async_voice"):
            for narration in ("[voice]", "<jp>こんにちは</jp>", "稍等。", None):
                with self.subTest(mode=mode, narration=narration):
                    res = await self._run_simulated_turn(
                        narration=narration, reply_text="[voice]正确答案<voice>台词</voice>",
                        output_mode=mode, synth_error=TimeoutError(), narration_before_tool=True,
                    )
                    self.assertIsNone(res["tool_ret"])
                    self.assertEqual(res["sent_texts"], ["正确答案"])
                    self.assertEqual(res["sent_records"], [])
                    self.assertEqual(res["timeline"], ["text", "synth_done"] if mode == "text_async_voice"
                                     else ["synth_done", "text"])

    async def test_failed_body_never_triggers_deferred_voice_or_holds_cooldown(self):
        for mode in ("text_then_voice", "text_async_voice"):
            res = await self._run_simulated_turn(
                narration="原文", body_failed=True, output_mode=mode, cooldown=60, narration_before_tool=True
            )
            self.assertFalse(res["rhythm"].group_last_voice_ts)
            self.assertEqual(res["timeline"], [] if mode == "text_async_voice" else ["synth_done"])

    async def test_voice_timeout_never_retries_or_loses_body(self):
        for mode in ("text_then_voice", "voice_then_text", "voice_only", "text_async_voice"):
            res = await self._run_simulated_turn(
                narration="早到", output_mode=mode, send_error=TimeoutError(), cooldown=60, narration_before_tool=True
            )
            self.assertEqual(res["timeline"].count("voice"), 1)
            self.assertEqual(res["sent_texts"], ["正文"])
            self.assertTrue(res["event"]._btts_send_unknown)
            self.assertFalse(res["rhythm"].group_last_voice_ts)
            self.assertIsNone(res["tool_ret"])
