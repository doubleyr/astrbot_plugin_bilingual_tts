"""Offline regression tests for AstrBot v4.30.5 concurrent RespondStage and tool loop."""
import asyncio
import importlib
import json
import sys
import unittest
from collections import Counter
from contextlib import nullcontext
from itertools import product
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
        "tts_test.providers.common",
    ):
        modules[name] = MagicMock()
    for name in (
        "catalog",
        "files",
        "plans",
        "platforms",
        "sessions",
        "http",
        "library",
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
    prompts.TextPart = NS
    prompts.check_delivery_allowed = delivery.check_delivery_allowed
    return (
        turn.reply_state, turn.parse_reply,
        tools.SpeechTool,
        delivery.ReplyDelivery,
        prompts.PromptBuilder,
        rhythm.ConversationRhythm,
        Plain,
        delivery,
        tools,
        outbound,
        delivery.Synthesizer,
    )


(
    reply_state, parse_reply,
    SpeechTool,
    ReplyDelivery,
    PromptBuilder,
    ConversationRhythm,
    Plain,
    delivery_module,
    tool_module,
    outbound_module,
    Synthesizer,
) = load_services()


def make_plans():
    plans = MagicMock(voice={}, closing=False, config={"enable": True})
    plans.voice_enabled.return_value = True
    plans.still_allowed.return_value = True
    plans.get_enable_advanced_tts.return_value = True
    plans.get_enable_smart_judge.return_value = False
    plans.get_custom_judge_rules.return_value = ""
    plans.get_custom_prompt_template.return_value = ""
    plans.get_custom_clean_rules.return_value = ""
    plans.get_max_voice_length.return_value = 100
    plans.get_output_mode.return_value = "text_then_voice"
    plans.get_active_custom_tts_model.return_value = None
    plans.get_group_cooldown.return_value = 0
    plans.get_speak_tendency.return_value = 3
    plans.get_speak_probability.return_value = 100
    plans.is_split_language_mode.return_value = False
    plans.get_target_language.return_value = "日语"
    plans.uses_direct_model.return_value = False
    plans.voice_scope.return_value = nullcontext()
    return plans


class SentBodyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.event = e = NS(is_stopped=lambda: False, result=None)
        reply_state(e).mode = "tool"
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
        services = {k: MagicMock() for k in ("catalog", "cleaning", "files", "rhythm", "synthesis")}
        services["rhythm"].delivery_counts = Counter()
        self.delivery = ReplyDelivery(plans=plans, sessions=MagicMock(), **services)
        self.tool = SpeechTool(self.delivery)
        self.delivery.cleaning.prepare_speech.side_effect = lambda line: line
        self.delivery.rhythm.try_start_synthesis.return_value = True
        self.delivery.rhythm.is_group_in_cooldown.return_value = False
        self.delivery.synthesis.speech_slot.return_value = nullcontext(5)
        self.delivery.synthesis.provider_audio = AsyncMock(return_value="voice.wav")
        self.delivery._flush_deferred = AsyncMock()
        await self.tool.begin_voice_turn(e, self.run)

    async def call(self, reply_text="正文", text="你好"):
        return await self.tool.send_voice_message_tool_scoped(self.event, text, reply_text)

    async def done(self):
        await self.tool.finish_voice_turn(self.event, self.run, None)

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
        self.delivery.synthesis.provider_audio.return_value = ""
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
        self.delivery.synthesis.provider_audio.side_effect = TimeoutError()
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
        self.delivery.synthesis.provider_audio.assert_awaited_once()
        self.assertEqual(reply_state(self.event).final.body, "正文")

    async def test_unrequested_options_cannot_change_speech_or_split_a_voice_attempt(self):
        self.decision.tool_calls = [
            NS(id=n, function=NS(name="send_voice_message", arguments={
                "reply_text": "正文", "text": "你好", **options,
            }))
            for n, options in enumerate(({}, {"emotion": "sad", "style": "x", "speed": 2, "score": 1}))
        ]
        self.assertIsNone(await self.call())
        await self.done()
        self.delivery.synthesis.provider_audio.assert_awaited_once()
        self.assertEqual([c.id for c in self.decision.tool_calls], [0, 1])
        self.assertEqual(set(self.delivery.synthesis.provider_audio.await_args.kwargs), {"total_timeout"})

    async def test_conflicting_scores_are_only_relevant_to_smart_judgement(self):
        self.plans.get_enable_smart_judge.return_value = True
        reply_state(self.event).threshold = 3
        self.decision.tool_calls = [
            NS(function=NS(name="send_voice_message", arguments={"reply_text": "正文", "text": "你好", "score": n}))
            for n in (1, 5)
        ]
        self.assertIsNone(await self.tool.send_voice_message_tool_scoped(self.event, "你好", "正文", score=5))
        await self.done()
        self.delivery.synthesis.provider_audio.assert_not_awaited()
        self.delivery.rhythm.skip.assert_called_once_with(self.event, "conflicting_voice")
        self.assertEqual(reply_state(self.event).final.body, "正文")

    async def test_boolean_and_one_are_not_the_same_smart_score(self):
        self.plans.get_enable_smart_judge.return_value = True
        reply_state(self.event).threshold = 1
        self.decision.tool_calls = [
            NS(function=NS(name="send_voice_message", arguments={"reply_text": "正文", "text": "好", "score": n}))
            for n in (1, True)
        ]
        await self.tool.send_voice_message_tool_scoped(self.event, "好", "正文", score=1)
        await self.done()
        self.delivery.synthesis.provider_audio.assert_not_awaited()
        self.delivery.rhythm.skip.assert_called_once_with(self.event, "conflicting_voice")
        self.assertEqual(reply_state(self.event).final.body, "正文")

    async def test_conflicting_speech_keeps_shared_answer_without_another_turn(self):
        self.decision.tool_calls = [
            NS(function=NS(name="send_voice_message", arguments={"reply_text": "正文", "text": t}))
            for t in ("你好", "再见")
        ]
        self.assertIsNone(await self.call())
        await self.done()
        self.delivery.synthesis.provider_audio.assert_not_awaited()
        self.assertEqual(reply_state(self.event).final.body, "正文")

    async def test_distinct_voice_calls_do_not_count_as_a_single_decision(self):
        self.decision.tool_calls = [
            {"function": {"name": "send_voice_message", "arguments": {"text": t}}}
            for t in ("你好", "再见")
        ]
        self.assertIsInstance(await self.call(), str)
        self.delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_mixed_tool_waits_for_answer_and_allows_later_voice(self):
        self.decision.content = "检索中<voice>等等</voice>"
        self.decision.tool_calls.append({"function": {"name": "lookup"}})
        self.assertIsInstance(await self.call("", "等等"), str)
        self.delivery.synthesis.provider_audio.assert_not_awaited()
        self.assertEqual(self.decision.content, "检索中")
        self.run.messages.extend([NS(role="tool"), NS(
            role="assistant", content=None, tool_calls=[{"function": {"name": "send_voice_message"}}]
        )])
        self.assertIsNone(await self.call("查到了。"))
        await self.done()
        self.event.result = NS(chain=[Plain("检索中<voice>等等</voice>"), Plain("查到了。")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("检索中"), Plain("查到了。")])
        self.delivery.synthesis.provider_audio.assert_awaited_once()

    async def test_empty_reply_with_only_preamble_leaves_work_to_agent(self):
        self.decision.content = "稍等，我查查。"
        self.assertIsInstance(await self.call(""), str)
        self.delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_same_turn_answer_does_not_require_repeating_the_reply_field(self):
        self.decision.content = [NS(type="text", text="你"), NS(type="text", text="好")]
        self.assertIsNone(await self.call("", "你好"))
        await self.done()
        self.assertEqual(reply_state(self.event).final.body, "你好")
        self.assertEqual([part.text for part in self.decision.content], ["你", "好"])
        self.delivery.synthesis.provider_audio.assert_awaited_once()

    async def test_paired_body_finishes_the_turn_but_only_tool_text_is_spoken(self):
        self.decision.content = "晚安<voice>另一个版本</voice>"
        self.assertIsNone(await self.call("[Voice]", "おやすみ"))
        await self.done()
        self.assertEqual(self.decision.content, "晚安")
        self.assertEqual(reply_state(self.event).final.body, "晚安")
        self.delivery.cleaning.prepare_speech.assert_called_once_with("おやすみ")
        self.delivery.synthesis.provider_audio.assert_awaited_once()

    async def test_repeated_calls_with_one_omitted_reply_share_the_existing_answer(self):
        self.decision.content = None
        self.decision.tool_calls = [
            NS(function=NS(name="send_voice_message", arguments=args))
            for args in ({"text": "你好"}, {"text": "你好", "reply_text": "你好"})
        ]
        self.assertIsNone(await self.call("", "你好"))
        await self.done()
        self.assertEqual(reply_state(self.event).final.body, "你好")
        self.delivery.synthesis.provider_audio.assert_awaited_once()

    async def test_incomplete_duplicate_keeps_unique_explicit_answer_without_speaking(self):
        self.decision.content = None
        self.decision.tool_calls = [
            NS(function=NS(name="send_voice_message", arguments=args))
            for args in ({"text": "等等"}, {"text": "こんにちは", "reply_text": "你好"})
        ]
        self.assertIsNone(await self.call("", "等等"))
        await self.done()
        self.assertEqual(reply_state(self.event).final.body, "你好")
        self.delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_distinct_answers_do_not_end_the_turn(self):
        self.decision.tool_calls = [
            NS(function=NS(name="send_voice_message", arguments={"text": "你好", "reply_text": body}))
            for body in ("甲", "乙")
        ]
        self.assertIsInstance(await self.call("甲", "你好"), str)
        self.delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_missing_reply_is_not_inferred_from_a_marker_or_speech_alone(self):
        for narration in (None, "[Voice]", "<voice>你好</voice>", "等等<voice> </voice>"):
            self.decision.content = narration
            self.assertIsInstance(await self.call("", "你好"), str)
            self.assertFalse(reply_state(self.event).attempted)
            self.assertFalse(reply_state(self.event).completed)
            self.delivery.synthesis.provider_audio.assert_not_awaited()
        reply_state(self.event).native = None
        self.assertIsInstance(await self.call("", "你好"), str)
        self.delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_pending_notice_survives_early_narration_without_unlocking_audio(self):
        notice = NS(chain=[Plain("独立通知")], result_content_type="general")
        reply_state(self.event).native.remember_notice(notice)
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
            patch.object(delivery_module, "send_record", AsyncMock()),
            patch.object(tool_module, "MessageChain", NS),
            patch.object(tool_module, "content_from_chain", lambda chain: tuple(chain.chain)),
        ):
            self.assertIsNone(await self.call())
            await self.done()
        self.assertEqual(self.decision.content, "正文")
        self.turn.emit.assert_called_once()
        self.assertEqual(self.turn.emit.call_args.args[0].content, (image,))

    async def test_voice_only_failure_keeps_the_supplied_body_and_inline_image(self):
        self.plans.get_output_mode.return_value = "voice_only"
        self.delivery.synthesis.provider_audio.return_value = ""
        image = object()
        first, second = "下载 https://example.org", "\n安装后重启"
        tagged = second + "<voice>旧台词</voice>"
        self.decision.content = first + tagged
        self.event.result = NS(chain=[Plain(first), image, Plain(tagged)], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [])
        self.assertIsNone(await self.call(reply_text=first + second, text="下载安装后重启"))
        await self.done()
        self.delivery.synthesis.provider_audio.assert_awaited_once()
        self.assertEqual(self.decision.content, first + second)
        self.turn.emit.assert_called_once()
        emitted = self.turn.emit.call_args.args[0].content[0].text
        self.event.result = NS(chain=[Plain(emitted)], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain(first), image, Plain(second)])

    async def test_buffered_photo_keeps_the_explicit_word_separator(self):
        image = object()
        self.decision.content = "See photo for shade samples"
        self.assertIsNone(await self.call(reply_text=self.decision.content))
        await self.done()
        self.event.result = NS(chain=[Plain("See photo"), image, Plain("for shade samples")],
                               result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        chain = self.event.result.chain
        self.assertEqual("".join(p.text for p in chain if isinstance(p, Plain)), "See photo for shade samples")
        self.assertEqual(chain.count(image), 1)

    async def test_voice_only_does_not_hide_an_unrelated_answer_with_different_word_boundaries(self):
        self.plans.get_output_mode.return_value = "voice_only"
        reply_state(self.event).native = None
        with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)):
            await self.call("AB", "你好")
        for parts in (["A B"], ["A ", "B"], ["A", " B"], ["A", " ", "B"]):
            with self.subTest(parts=parts):
                self.event.result = NS(chain=list(map(Plain, parts)), result_content_type="llm")
                await self.delivery.handle_bilingual_tts(self.event)
                self.assertEqual(self.event.result.chain, list(map(Plain, parts)))

    async def test_early_fragments_are_replaced_by_the_explicit_tool_answer(self):
        self.decision.content = [NS(type="text", text=t) for t in ("A", "B")]
        self.event.result = NS(chain=[Plain("A"), Plain("B")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [])
        self.delivery.synthesis.provider_audio.return_value = ""
        self.assertIsNone(await self.call("完整回答"))
        await self.done()
        self.assertEqual(self.turn.emit.call_args.args[0].content[0].text, "完整回答")
        self.assertEqual([p.text for p in self.decision.content], ["完整回答"])

    async def test_older_host_only_hides_the_answer_it_spoke(self):
        self.plans.get_output_mode.return_value = "voice_only"
        reply_state(self.event).native = None
        with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)):
            self.assertIsInstance(await self.call("你好", "你好"), str)
        image = object()
        self.event.result = NS(chain=[Plain("补充链接 https://example.org"), image, Plain("你好")])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("补充链接 https://example.org"), image])

    async def test_completed_earlier_tool_with_buffered_output(self):
        self.run.messages.insert(-1, NS(role="tool"))
        self.decision.content = "等一下"
        self.assertIsNone(await self.call(reply_text="查到了。<voice>結果</voice>"))
        await self.done()
        self.turn.emit.assert_not_called()
        image = object()
        self.event.result = NS(chain=[Plain("检索中"), image, Plain("等一下")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("检索中"), image, Plain("查到了。")])
        await self.event.send(self.event.result)
        await self.delivery.on_after_message_sent(self.event)
        self.delivery._flush_deferred.assert_awaited_once()

    async def test_buffered_preamble_replaces_only_the_last_complete_components(self):
        self.run.messages.insert(-1, NS(role="tool"))
        self.decision.content = [NS(type="text", text="要不"), NS(type="text", text="等等")]
        self.assertIsNone(await self.call(reply_text="查到了。"))
        await self.done()
        image = object()
        self.event.result = NS(chain=[Plain("查询中要不"), Plain("等等")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertIsNotNone(reply_state(self.event).final)
        self.event.result = NS(
            chain=[Plain("查询中"), Plain("要不"), image, Plain("等等")], result_content_type="llm"
        )
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("查询中"), Plain("查到了。"), image])
        await self.event.send(self.event.result)
        await self.delivery.on_after_message_sent(self.event)
        self.delivery._flush_deferred.assert_awaited_once()
        self.turn.emit.assert_not_called()

    async def test_empty_tool_controls_cannot_hide_body_or_create_speech(self):
        self.plans.get_output_mode.return_value = "voice_only"
        self.assertIsNone(await self.call(text="[voice]<voice> </voice><voice></voice>"))
        await self.done()
        self.delivery.synthesis.provider_audio.assert_not_awaited()
        self.assertEqual(reply_state(self.event).final.body, "正文")

    async def test_tool_speaks_only_words_inside_controls(self):
        self.assertIsNone(await self.call(text='[voice]<voice score="4">晚安</voice>'))
        self.delivery.cleaning.prepare_speech.assert_called_once_with("晚安")

    async def test_tool_discards_inline_script_with_indented_end_in_answer_and_history(self):
        self.assertIsNone(await self.call(reply_text="回答<voice>旧台词\r\n\t</voice>", text="工具台词"))
        await self.done()
        self.assertEqual(self.decision.content, "回答")
        self.assertEqual(reply_state(self.event).final.body, "回答")
        self.delivery.synthesis.provider_audio.assert_awaited_once()
        self.delivery.cleaning.prepare_speech.assert_called_once_with("工具台词")

    async def test_mixed_tool_preamble_does_not_synthesize_tags(self):
        self.decision.tool_calls.append({"function": {"name": "other"}})
        self.decision.content = "正在查询<voice>こんにちは</voice>"
        self.event.result = NS(chain=[Plain(self.decision.content)], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("正在查询")])
        self.delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_query_progress_never_speaks_or_leaks_tags(self):
        reply_state(self.event).mode = "simple"
        self.decision.tool_calls = [{"function": {"name": "lookup"}}]
        self.decision.content = "查询中<voice>等待</voice>"
        self.event.result = NS(chain=[Plain(self.decision.content)], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("查询中")])
        self.delivery.synthesis.provider_audio.assert_not_awaited()
        self.tool.before_tool(self.event, NS(name="lookup"))
        self.assertEqual(self.decision.content, "查询中")
        self.run.messages.append(NS(role="assistant", content="正文"))
        await self.delivery.strip_voice_tags_from_llm_response(
            self.event, NS(completion_text="正文<voice>正文</voice>")
        )
        self.event.result = NS(chain=[Plain("查询中<voice>等待</voice> 正文")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.delivery.cleaning.prepare_speech.assert_called_once_with("正文")

    async def test_failed_adapter_dictionary_does_not_confirm_body(self):
        for response in ({"status": "failed"}, {"retcode": 500}, False):
            self.event.result = NS(chain=[Plain("正文")])
            self.event.send.return_value = response
            receipt = outbound_module.BodyReceipt(self.event, self.event.result)
            await self.event.send(self.event.result)
            self.assertFalse(receipt.complete())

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
        self.delivery.synthesis.provider_audio.side_effect = RuntimeError("offline")
        self.decision.content = None
        result = await self.tool.send_voice_message_tool_scoped(
            self.event, "你好", "[voice]正文<voice score='4'>你好</voice><voice>こんにちは</voice>"
        )
        self.assertIsNone(result)
        await self.done()
        self.turn.emit.assert_called_once()
        self.assertEqual(self.turn.emit.call_args.args[0].content[0].text, "正文")
        self.assertEqual(self.run.messages[-1].content[0].text, "正文")
        self.delivery._flush_deferred.assert_not_awaited()

    async def test_failure_with_pending_narration_does_not_duplicate_body_or_history(self):
        self.delivery.synthesis.provider_audio.side_effect = RuntimeError("offline")
        self.decision.content = "前置文字<voice>こんにちは</voice>"
        self.assertIsNone(await self.call(reply_text="正文"))
        await self.done()
        self.turn.emit.assert_not_called()
        self.assertEqual(len(self.run.messages), 2)
        self.assertEqual(self.decision.content, "正文")
        self.delivery._flush_deferred.assert_not_awaited()

    async def test_voice_only_failure_with_narration_cleans_history_without_reemit(self):
        self.tool.plans.get_output_mode.return_value = "voice_only"
        self.delivery.synthesis.provider_audio.return_value = ""
        self.decision.content = [NS(type="think", text="隐藏"), NS(type="text", text="正文<voice>你好</voice>")]
        self.assertIsNone(await self.tool.send_voice_message_tool_scoped(self.event, "你好", "正文"))
        await self.done()
        self.turn.emit.assert_not_called()
        self.assertEqual(len(self.run.messages), 2)
        self.assertEqual(self.decision.content[1].text, "正文")

    async def test_missing_body_returns_status_without_rewrite_instruction(self):
        self.tool.plans.get_output_mode.return_value = "voice_only"
        self.delivery.synthesis.provider_audio.return_value = ""
        self.decision.content = [NS(type="think", text="隐藏")]
        res = await self.tool.send_voice_message_tool_scoped(self.event, "你好", "")
        self.assertIsInstance(res, str)
        self.assertNotIn("文字回复", res)

    async def test_skip_without_narration_reuses_body(self):
        self.decision.content = None
        self.tool.plans.still_allowed.return_value = False
        self.assertIsNone(await self.call())
        await self.done()
        self.turn.emit.assert_called_once()
        self.delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_already_cleaned(self):
        self.decision.content = None
        await self.sent()
        self.assertIsNone(
            await self.tool.send_voice_message_tool_scoped(self.event, "你好", "正文<voice>你好</voice>")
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
        self.assertEqual(reply_state(self.event).final.body, "正文")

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
        # Cancelling before synthesis starts does not start the group interval.
        self.tool.rhythm.try_start_synthesis.assert_not_called()
        self.delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_no_tool_cleans_history_and_body(self):
        self.decision.tool_calls = []
        raw = "正文[voice]<voice>台词</voice><voice>こんにちは</voice>"
        response = NS(completion_text=raw)
        await self.delivery.strip_voice_tags_from_llm_response(self.event, response)
        self.assertEqual(response.completion_text, "正文")
        image = object()
        self.event.result = NS(chain=[image, Plain(raw)])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [image, Plain("正文")])
        self.tool.plans.voice_scope.assert_not_called()
        self.delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_disabled_plugin_does_not_strip_unrelated_llm_tags(self):
        self.plans.config["enable"] = False
        reply_state(self.event).mode = ""
        raw = "讨论标签 <voice>示例</voice> 和 [voice]"
        response = NS(completion_text=raw)
        await self.delivery.strip_voice_tags_from_llm_response(self.event, response)
        self.assertEqual(response.completion_text, raw)
        self.event.result = NS(result_content_type="llm", chain=[Plain(raw)])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain(raw)])

    async def test_without_a_voice_request_the_presenter_preserves_literal_tags(self):
        reply_state(self.event).mode = ""
        raw = "讨论 [Voice] 和 <voice>你好</voice>"
        self.event.result = NS(result_content_type="llm", chain=[Plain(raw)])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain(raw)])

    async def test_unrelated_command_untouched(self):
        reply_state(self.event).mode = ""
        raw = "<voice>示例</voice>"
        self.event.result = NS(result_content_type="command", chain=[Plain(raw)])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain(raw)])

    async def test_tool_available_but_not_called(self):
        self.decision.tool_calls = []
        self.event.result = NS(result_content_type="llm", chain=[Plain("[voice]正文")])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("正文")])
        self.delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_failed_tool_does_not_resynthesize_tags(self):
        self.delivery.synthesis.provider_audio.return_value = ""
        self.assertIsNone(await self.call())
        await self.done()
        self.event.result = NS(chain=[Plain("正文<voice>こんにちは</voice>")])
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [Plain("正文")])
        self.delivery.synthesis.provider_audio.assert_awaited_once()

    async def test_no_replay_after_adapter_exception(self):
        reply_state(self.event).mode = "simple"
        self.event.result = NS(chain=[Plain("正文<voice>こんにちは</voice>")])
        self.tool.plans.get_output_mode.return_value = "voice_then_text"
        with patch.object(delivery_module, "send_record", AsyncMock(side_effect=OSError)) as send:
            await self.delivery.handle_bilingual_tts(self.event)
            send.assert_awaited_once()
        self.assertEqual(self.event.result.chain, [Plain("正文")])
        self.tool.rhythm.try_start_synthesis.assert_called_once_with(self.event)

    async def test_ordered_modes_end_the_tool_loop_then_wait_for_synthesis(self):
        for mode in ("text_then_voice", "voice_then_text"):
            with self.subTest(mode=mode):
                plans, _, _, tool, delivery, event, _ = AstrBot4305RuntimeRegressionTests()._build_stack(output_mode=mode)
                turn = NS(input=NS(event=event), cancellation_requested=False, emit=MagicMock())
                decision = NS(role="assistant", content=None,
                              tool_calls=[{"function": {"name": "send_voice_message"}}])
                run = NS(context=NS(_output_turn=turn, send_to_user=True), run_end_reason="completed",
                         messages=[NS(role="user"), decision])
                await tool.begin_voice_turn(event, run)
                tool.before_tool(event, NS(name="send_voice_message", execution_timeout=0.05))
                started, release = asyncio.Event(), asyncio.Event()

                async def slow(*args, **kwargs):
                    started.set()
                    await release.wait()
                    return __file__

                delivery.synthesis.provider_audio.side_effect = slow
                result = await asyncio.wait_for(tool.send_voice_message_tool_scoped(event, "你好", "正文"), 0.5)
                self.assertIsNone(result)
                delivery.synthesis.provider_audio.assert_not_awaited()
                with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)) as send:
                    done = asyncio.create_task(tool.finish_voice_turn(event, run, None))
                    await asyncio.wait_for(started.wait(), 1)
                    turn.emit.assert_not_called()
                    send.assert_not_awaited()
                    self.assertFalse(done.done())
                    release.set()
                    await asyncio.wait_for(done, 1)
                    turn.emit.assert_called_once()
                    self.assertEqual(send.await_count, int(mode == "voice_then_text"))
                    self.assertEqual(reply_state(event).final.body, "正文")
                    delivery.synthesis.provider_audio.assert_awaited_once()

    async def test_cancel_while_synthesizing_keeps_early_narration_hidden(self):
        started, release = asyncio.Event(), asyncio.Event()

        async def slow(*args, **kwargs):
            started.set()
            await release.wait()
            return __file__

        self.delivery.synthesis.provider_audio.side_effect = slow
        self.assertIsNone(await self.call())
        done = asyncio.create_task(self.done())
        await asyncio.wait_for(started.wait(), 1)
        self.event.result = NS(chain=[Plain("正文")], result_content_type="llm")
        await self.delivery.handle_bilingual_tts(self.event)
        self.assertEqual(self.event.result.chain, [])
        self.turn.cancellation_requested = True
        release.set()
        await asyncio.wait_for(done, 1)
        self.turn.emit.assert_not_called()
        self.delivery._flush_deferred.assert_not_awaited()
        self.assertIsNone(reply_state(self.event).pending)
        self.tool.rhythm.try_start_synthesis.assert_called_once_with(self.event)

    async def test_voice_only_still_observes_the_host_tool_deadline(self):
        self.plans.get_output_mode.return_value = "voice_only"
        self.tool.before_tool(self.event, NS(name="send_voice_message", execution_timeout=0.05))

        async def slow(*args, **kwargs):
            await asyncio.sleep(2)

        self.delivery.synthesis.provider_audio.side_effect = slow
        self.assertIsNone(await asyncio.wait_for(self.call(), 0.5))
        await self.done()
        self.delivery.synthesis.provider_audio.assert_awaited_once()
        self.assertEqual(reply_state(self.event).final.body, "正文")

    async def test_tool_timeout_no_retry(self):
        self.decision.content = None
        self.tool.plans.get_output_mode.return_value = "voice_only"
        with patch.object(delivery_module, "send_record", AsyncMock(side_effect=TimeoutError)) as send:
            self.assertIsNone(await self.call())
            await self.done()
            await self.call()
            send.assert_awaited_once()
        self.assertTrue(reply_state(self.event).send_unknown)
        self.turn.emit.assert_called_once()

    async def test_deferred_delivery_once(self):
        del self.delivery._flush_deferred
        self.delivery.synthesis.provider_audio.return_value = __file__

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
        self.assertIsNone(reply_state(self.event).pending)

    async def test_blocked_during_synthesis(self):
        self.decision.content = None

        def revoke(*args, **kwargs):
            self.tool.plans.still_allowed.return_value = False
            raise RuntimeError("permission changed")

        self.delivery.synthesis.provider_audio.side_effect = revoke
        with patch.object(tool_module, "logger") as log:
            self.assertIsNone(await self.call())
            await self.done()
            log.error.assert_not_called()
            log.warning.assert_not_called()
        self.turn.emit.assert_called_once()

    async def test_flush_pending_voice_blocked_cleans_up(self):
        del self.delivery._flush_deferred
        self.plans.still_allowed.return_value = False
        reply_state(self.event).pending = tool_module.DeferredSpeech("你好", audio_path="a.wav")
        await self.delivery.flush_pending_voice(self.event, spoke=False)
        self.assertEqual(self.delivery.rhythm.delivery_counts["blocked"], 1)
        self.delivery.files.schedule_cache_cleanup.assert_called_once()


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
        cleaning.prepare_speech.side_effect = lambda line: line
        files = MagicMock()
        catalog = MagicMock()
        synthesis = MagicMock()
        synthesis.speech_slot.return_value = nullcontext(5)
        synthesis.provider_audio = AsyncMock(return_value=__file__)
        delivery = ReplyDelivery(
            catalog=catalog,
            cleaning=cleaning,
            files=files,
            plans=plans,
            rhythm=rhythm,
            sessions=sessions,
            synthesis=synthesis,
        )
        event = NS(is_stopped=lambda: False, result=None)
        reply_state(event).mode = "tool"
        event.get_result = lambda: event.result
        event.send = AsyncMock(return_value=None)
        event.set_result = lambda res: setattr(event, "result", res)
        event.clear_result = lambda: setattr(event, "result", None)
        return plans, rhythm, prompts, SpeechTool(delivery), delivery, event, streaming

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

        delivery.synthesis.provider_audio = AsyncMock(side_effect=fake_provider_audio)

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

        async def fake_send_record(_event, record, _files, **kwargs):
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
            patch.object(asyncio, "to_thread", inline),
        ):
            pipeline_task = asyncio.create_task(present_turn_task())
            if narration_before_tool:
                # Let present_turn run ResultDecorateStage (and start RespondStage) BEFORE tool starts
                await asyncio.sleep(0)
                await asyncio.sleep(0)

            reply_state(event).tool_running = True
            try:
                tool_ret = await tool.send_voice_message_tool_scoped(
                    event, speech_text, reply_text
                )
            finally:
                reply_state(event).tool_running = False

            # Simulate tool_executor.py L677-685 when tool returns None
            if tool_ret is None:
                res = event.get_result()
                if res is not None and getattr(res, "chain", None):
                    tool_direct_resends.append(res.chain)
            # Simulate MainAgentHooks.on_tool_end L96
            event.clear_result()

            if tool_ret is None:
                await tool.finish_voice_turn(event, run, None)
            turn.emit("TURN_FINISHED")
            await pipeline_task
            await delivery.queue.idle.wait()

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

    async def test_early_narration_before_tool_no_double_voice(self):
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
        self.assertEqual(res["rhythm"].delivery_counts["sent"], 1)

        # Case B: early narration accidentally carries <voice> tag -> must NOT double synthesize!
        res_tag = await self._run_simulated_turn(
            narration="早到的正文<voice>こんにちは</voice>",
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
            ret = await tool.send_voice_message_tool_scoped(event, "こんにちは", "完整正文")
            self.assertIsNone(ret)
            await tool.finish_voice_turn(event, run, None)
            self.assertEqual(turn.emit.call_count, int(not narration))
            delivery._flush_deferred = AsyncMock()
            event.result = NS(chain=[Plain("其他消息")], result_content_type="finish")
            await delivery.handle_bilingual_tts(event)
            delivery._flush_deferred.assert_not_awaited()
            event.result = NS(chain=[Plain("完整正文")], result_content_type="finish")
            await delivery.handle_bilingual_tts(event)
            await delivery.handle_bilingual_tts(event)
            delivery._flush_deferred.assert_not_awaited()
            req = NS(system_prompt="", extra_user_content_parts=[], func_tool=None)
            await prompts.inject_voice_prompt_scoped(event, req)
            self.assertNotIn("输出简短的文字回复", req.extra_user_content_parts[-1].text)

    async def test_round2_with_existing_narration_warns_not_to_repeat_body(self):
        plans, rhythm, prompts, tool, delivery, event, _ = self._build_stack(
            streaming=False, output_mode="text_then_voice"
        )
        reply_state(event).tool_sent = True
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
            narration="兜底文字<voice>こんにちは</voice>",
            reply_text="兜底文字",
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

                    async def send(*args, **kwargs):
                        timeline.append("voice")
                        if failure == "voice":
                            raise TimeoutError()

                    delivery.synthesis.provider_audio = synth
                    reply_state(event).mode = "simple"
                    event.result = NS(chain=[Plain("正文<voice>こんにちは</voice>")], result_content_type="llm")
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
                    self.assertTrue(rhythm.is_group_in_cooldown(event))

    async def test_sent_any_requires_every_final_plain_segment(self):
        for mode in ("text_then_voice", "text_async_voice"):
            for failure in ("none", "second", "both", "unconfirmed", "copied", "no_text", "image"):
                with self.subTest(mode=mode, failure=failure):
                    _, rhythm, _, tool, delivery, event, _ = self._build_stack(output_mode=mode)
                    reply_state(event).mode = "simple"
                    event.result = NS(chain=[Plain("正文<voice>你好</voice>")], result_content_type="llm")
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
                    self.assertEqual(delivery._flush_deferred.await_count, int(mode == "text_async_voice" or failure in ("none", "image")))
                    # Only the independent queue is mocked out before synthesis.
                    self.assertEqual(delivery.synthesis.provider_audio.await_count, int(mode == "text_then_voice"))
                    self.assertEqual(bool(rhythm.group_last_synthesis), mode == "text_then_voice")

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
                        reply_text="答案是 42。<voice>答え</voice>",
                        speech_text="答えは42です。",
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
            for narration in ("[voice]", "<voice>こんにちは</voice>", "稍等。", None):
                with self.subTest(mode=mode, narration=narration):
                    res = await self._run_simulated_turn(
                        narration=narration, reply_text="[voice]正确答案<voice>台词</voice>",
                        output_mode=mode, synth_error=TimeoutError(), narration_before_tool=True,
                    )
                    self.assertIsNone(res["tool_ret"])
                    self.assertEqual(res["sent_texts"], ["正确答案"])
                    self.assertEqual(res["sent_records"], [])
                    if mode == "text_async_voice":
                        self.assertCountEqual(res["timeline"], ["text", "synth_done"])
                    else:
                        self.assertEqual(res["timeline"], ["synth_done", "text"])

    async def test_failed_body_only_blocks_ordered_voice(self):
        for mode in ("text_then_voice", "text_async_voice"):
            res = await self._run_simulated_turn(
                narration="原文", body_failed=True, output_mode=mode, cooldown=60, narration_before_tool=True
            )
            independent = mode == "text_async_voice"
            self.assertTrue(res["rhythm"].is_group_in_cooldown(res["event"]))
            self.assertEqual(res["timeline"], ["synth_done", "voice"] if independent else ["synth_done"])

    async def test_voice_timeout_never_retries_or_loses_body(self):
        for mode in ("text_then_voice", "voice_then_text", "voice_only", "text_async_voice"):
            res = await self._run_simulated_turn(
                narration="早到", output_mode=mode, send_error=TimeoutError(), cooldown=60, narration_before_tool=True
            )
            self.assertEqual(res["timeline"].count("voice"), 1)
            self.assertEqual(res["sent_texts"], ["正文"])
            self.assertTrue(reply_state(res["event"]).send_unknown)
            self.assertTrue(res["rhythm"].is_group_in_cooldown(res["event"]))
            self.assertIsNone(res["tool_ret"])


class ProductTests(unittest.IsolatedAsyncioTestCase):
    def stack(self, *, smart=False, output="voice_then_text"):
        plans, rhythm, prompts, tool, delivery, event, _ = (
            AstrBot4305RuntimeRegressionTests()._build_stack(output_mode=output, smart=smart)
        )
        delivery.cleaning = delivery_module.SpeechCleaner(plans=plans)
        event.get_self_id = lambda: "A"
        rhythm.logs.begin(event, plans)
        return plans, rhythm, prompts, tool, delivery, event

    async def test_prompt_and_schema_follow_output_mode_without_model_voice_controls(self):
        old = {"language": {}, "speed": {}, "style": {}, "emotion": {}, "intensity": {}}
        shared = NS(tools=[NS(name="send_voice_message", parameters={"properties": old})])
        for only, advanced, split, smart in product((True, False), repeat=4):
            with self.subTest(only=only, advanced=advanced, split=split, smart=smart):
                mode = "voice_only" if only else "text_then_voice"
                plans, _, prompts, _, _, event = self.stack(output=mode, smart=smart)
                plans.get_enable_advanced_tts.return_value = advanced
                plans.is_split_language_mode.return_value = split
                plans.voice.update(_expression={"mode": "fixed"}, emotion="sad")
                plans.get_custom_prompt_template.return_value = '<voice emotion="sad">使用{lang}</voice>'
                plans.get_custom_judge_rules.return_value = "按自定义规则"
                req = NS(system_prompt="", extra_user_content_parts=[], func_tool=shared if advanced else None)
                await prompts.inject_voice_prompt_scoped(event, req)
                message = req.system_prompt
                self.assertEqual(req.extra_user_content_parts, [])
                self.assertIn("必须同时提交完整正文", message)
                self.assertEqual("低分也要提交" in message, smart)
                self.assertEqual("评分" in message, smart)
                self.assertNotRegex(message, r"适合发声|适合朗读|门槛|[1-5]/5")
                self.assertIn("先等其他工具完成", message)
                self.assertIn("最终答复", message)
                if advanced:
                    schema = req.func_tool.tools[0].parameters
                    fields = {"reply_text", "text"} | ({"score"} if smart else set())
                    self.assertEqual(set(schema["properties"]), fields)
                    self.assertEqual(set(schema["required"]), fields)
                    hint = schema["properties"]["text"]["description"]
                    self.assertIn(hint, message)
                    self.assertNotIn("最多", hint)
                    self.assertNotIn("空字符串", str(schema))
                    self.assertIn("必须调用一次 `send_voice_message`", message)
                    self.assertIn("每轮最终答复", req.func_tool.tools[0].description)
                    self.assertIn("简短问候或确认", message)
                    self.assertIn("不要直接用文字结束", message)
                    self.assertIn("不模拟调用", message)
                    self.assertNotIn("本轮要求提交台词时", message)
                    self.assertNotIn("短语音", req.func_tool.tools[0].description)
                else:
                    self.assertIn("正文末尾另起一行附一次", message)
                    self.assertEqual("score=" in message, smart)
                    self.assertNotIn("不要在正文中另附台词", message)
                    example = next(s for s in message.split("`") if s.startswith("<voice"))
                    parsed = parse_reply(example)
                    self.assertEqual(parsed.script, "台词")
                    self.assertEqual(parsed.score, 3 if smart else None)
                self.assertEqual(message.count("最多 100 字"), 1)
                self.assertNotIn("按完整回复选一档", message)
                self.assertEqual("用自然口语，不写动作、链接或代码。" in message, not split)
                self.assertEqual("用日语" in message, split)
                self.assertEqual("按自定义规则" in message, smart)
                self.assertEqual("使用日语" in message, split)
                self.assertEqual("独立、完整" in message, only)
                self.assertNotIn("纯代码或纯链接只发文字", message)
                self.assertNotIn("只发完整文字", message)
                self.assertEqual("一两句重点" in message, not only)
                self.assertNotIn("sad", message)
                self.assertFalse(any(name in message for name in old))
                self.assertIs(shared.tools[0].parameters["properties"], old)

    async def test_empty_rules_restore_default_prompts_and_keep_submitted_text(self):
        script = "，**示例**  *微笑*\n    print(1)\n`TTS` https://example.org；"
        for tool, split in product((True, False), repeat=2):
            plans, _, prompts, _, delivery, event = self.stack(smart=True)
            plans.get_enable_advanced_tts.return_value = tool
            plans.is_split_language_mode.return_value = split
            req = NS(system_prompt="", extra_user_content_parts=[])
            await prompts.inject_voice_prompt_scoped(event, req)
            original = req.system_prompt
            self.assertIn("按完整回复选一档", original)
            self.assertIn("用自然口语，不写动作、链接或代码。", original)
            self.assertEqual(delivery.clean_line(event, script), script)
            plans.get_custom_judge_rules.return_value = "问候打 4 分"
            plans.get_custom_prompt_template.return_value = "用{lang}表达"
            await prompts.inject_voice_prompt_scoped(event, req)
            self.assertIn("问候打 4 分", req.system_prompt)
            self.assertNotIn("3 是问候示例", req.system_prompt)
            self.assertNotIn("按完整回复选一档", req.system_prompt)
            self.assertEqual("用日语表达" in req.system_prompt, split)
            plans.get_custom_judge_rules.return_value = ""
            plans.get_custom_prompt_template.return_value = ""
            await prompts.inject_voice_prompt_scoped(event, req)
            self.assertEqual(req.system_prompt, original)

    async def test_removing_voice_controls_preserves_original_spacing_and_attachments(self):
        for first, second in (("前一行\n", "下一行"), ("前一行", "\n下一行"), ("See ", "photo")):
            with self.subTest(first=first, second=second):
                _, _, _, _, delivery, event = self.stack(output="voice_only")
                reply_state(event).mode = "simple"
                delivery.synthesis.provider_audio.return_value = ""
                image = object()
                tag = "<voice>说明</voice>"
                result = NS(chain=[Plain(first + tag), image, Plain(second + tag)], result_content_type="llm")
                await delivery.strip_voice_tags_from_llm_response(event, NS(result_chain=result))
                event.result = result
                await delivery.handle_bilingual_tts(event)
                self.assertEqual(result.chain, [Plain(first), image, Plain(second)])
                delivery.synthesis.provider_audio.assert_awaited_once()

    def test_empty_controls_do_not_invent_a_reply(self):
        for chain in ([Plain("<voice></voice>")], [Plain("[Vo"), Plain("ice]")]):
            result = NS(chain=chain)
            self.assertEqual(ReplyDelivery._read_chain(result).visible, "")
            self.assertEqual(result.chain, [])

    async def test_voice_only_speaks_the_script_without_reformatting_split_text(self):
        image = object()
        for parts in (
            [Plain("\n"), image, Plain("打开设置")],
            [Plain("-"), Plain(" 备份"), image, Plain("- 安装")],
            [Plain("先打开 `config."), Plain("ini`"), image, Plain("再安装")],
        ):
            with self.subTest(parts=parts):
                _, _, _, _, delivery, event = self.stack(output="voice_only")
                reply_state(event).mode = "simple"
                result = NS(chain=[*parts, Plain("<voice>先备份再安装</voice>")], result_content_type="llm")
                await delivery.strip_voice_tags_from_llm_response(event, NS(result_chain=result))
                self.assertEqual(result.chain, parts)
                event.result = result
                with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)) as send:
                    await delivery.handle_bilingual_tts(event)
                send.assert_awaited_once()
                delivery.synthesis.provider_audio.assert_awaited_once()
                self.assertEqual(delivery.synthesis.provider_audio.await_args.args[1], "先备份再安装")
                self.assertEqual(result.chain, [image])

    async def test_voice_only_uses_the_script_regardless_of_body_format_or_translation(self):
        for source, (body, script) in product(("tool", "simple"), (
            ("https://example.org", "请打开下载页"),
            ("```sh\npwd\n```\n", "显示当前路径"),
            ("日期 ｜ 星期\n今天 ｜ 周一", "今天是周一"),
            ("①备份\n②安装", "先备份再安装"),
            ("下午 3 点见", "午後三時に会おう"),
            ("明天 18:45 发车", "明天发车"),
            ("价格是 45.5 元", "价格是 45 元"),
            ("涨幅 12%", "涨幅 12"),
            ("气温 -5 度", "气温 5 度"),
        )):
            with self.subTest(source=source, body=body):
                plans, rhythm, prompts, tool, delivery, event = self.stack(output="voice_only")
                plans.get_enable_advanced_tts.return_value = source == "tool"
                await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
                with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)) as send:
                    if source == "tool":
                        await tool.send_voice_message_tool_scoped(event, script, body)
                    else:
                        event.result = NS(chain=[Plain(body + "<voice>" + script + "</voice>")], result_content_type="llm")
                        await delivery.handle_bilingual_tts(event)
                        self.assertEqual(event.result.chain, [])
                    send.assert_awaited_once()
                delivery.synthesis.provider_audio.assert_awaited_once()
                self.assertEqual(delivery.synthesis.provider_audio.await_args.args[1], script)
                self.assertFalse(rhythm.skips)

    async def test_voice_only_filters_the_script_and_keeps_text_when_nothing_remains(self):
        for script, spoken in (("请看 https://example.org", "请看"), ("https://example.org", "")):
            with self.subTest(script=script):
                plans, _, _, _, delivery, event = self.stack(output="voice_only")
                plans.get_custom_clean_rules.return_value = "@跳过链接"
                reply_state(event).mode = "simple"
                event.result = NS(chain=[Plain(f"正文<voice>{script}</voice>")], result_content_type="llm")
                with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)) as send:
                    await delivery.handle_bilingual_tts(event)
                self.assertEqual(send.await_count, int(bool(spoken)))
                self.assertEqual(event.result.chain, [] if spoken else [Plain("正文")])
                if spoken:
                    self.assertEqual(delivery.synthesis.provider_audio.await_args.args[1], spoken)
                else:
                    delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_voice_only_keeps_short_complete_answers_and_translations(self):
        for body, script in (
            ("好啊。", "嗯"),
            ("晚安，明天见。", "おやすみ、また明日ね！"),
            ("Thanks very much!", "谢谢"),
            ("お誕生日おめでとうございます。", "生日快乐！"),
            ("Congratulations on your graduation!", "毕业快乐！"),
            ("明天 １８:４５ 发车", "明日18時45分に発車します。"),
            ("请把旧文件复制到新文件夹，然后关闭窗口。", "古いファイルを新しいフォルダにコピーしてから閉じてください。"),
            ("①备份，②安装。", "先备份再安装。"),
            ("•备份，•安装。", "先备份再安装。"),
            ("-1℃\n-2℃", "零下一度到零下两度"),
            ("> 晚安\n> 明天见。", "おやすみ、また明日。"),
            ("1.5 米\n2.5 米", "一米五和两米五。"),
        ):
            plans, _, prompts, _, delivery, event = self.stack(output="voice_only")
            plans.get_enable_advanced_tts.return_value = False
            await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
            image = object()
            event.result = NS(chain=[image, Plain(body + "\n<voice>" + script + "</voice>")], result_content_type="llm")
            with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)):
                await delivery.handle_bilingual_tts(event)
            self.assertEqual(event.result.chain, [image])
            self.assertEqual(delivery.synthesis.provider_audio.await_args.args[1], script)

    async def test_voice_only_tool_accepts_concise_translations_with_normal_synthesis_budget(self):
        for body, script in (("お誕生日おめでとうございます。", "生日快乐！"),
                             ("Congratulations on your graduation!", "毕业快乐！")):
            plans, _, prompts, tool, delivery, event = self.stack(output="voice_only")
            await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
            with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)) as send:
                await tool.send_voice_message_tool_scoped(event, script, body)
            send.assert_awaited_once()
            self.assertEqual(delivery.synthesis.speech_slot.call_args.args, (15, event))
            self.assertEqual(delivery.synthesis.provider_audio.await_args.args[1], script)

    async def test_no_user_keyword_can_turn_prose_into_speech(self):
        cases = (
            ("我发一条语音，你帮我转成文字。", "好的，你发过来吧。"),
            ("把“我想听语音”翻译成英语", "I want to hear a voice message."),
            ("他让我发一条语音，该怎么回？", "问问对方是否方便。"),
            ("发语音", '明天见。<voice score="5"></voice>'),
            ("发语音", "明天见。<voice>晚安"),
            ("发语音", "明天见。[voice]"),
        )
        for user, raw in cases:
            for rate in (1, 5):
                plans, _, prompts, _, delivery, event = self.stack(smart=True, output="voice_only")
                plans.get_enable_advanced_tts.return_value = False
                plans.get_speak_tendency.return_value = rate
                event.message_str = user
                req = NS(system_prompt="", extra_user_content_parts=[])
                await prompts.inject_voice_prompt_scoped(event, req)
                response = NS(completion_text=raw)
                await delivery.strip_voice_tags_from_llm_response(event, response)
                event.result = NS(chain=[Plain(response.completion_text)], result_content_type="llm")
                await delivery.handle_bilingual_tts(event)
                delivery.synthesis.provider_audio.assert_not_awaited()
                self.assertTrue(event.result.chain[0].text)
                self.assertNotIn("<voice", event.result.chain[0].text)

    async def test_simple_prefix_stays_stable_under_cooldown_and_no_keyword_override(self):
        variants = []
        for user, cooling in (("晚安", False), ("请用语音", False), ("只发文字", False), ("晚安", True)):
            plans, rhythm, prompts, _, _, event = self.stack(smart=True)
            plans.get_enable_advanced_tts.return_value = False
            event.message_str = user
            rhythm.is_group_in_cooldown = lambda _: cooling
            req = NS(system_prompt="原始", extra_user_content_parts=[])
            await prompts.inject_voice_prompt_scoped(event, req)
            variants.append((req.system_prompt, "".join(p.text for p in req.extra_user_content_parts)))
        self.assertEqual(len(set(variants[:3])), 1)
        self.assertEqual(len({x[0] for x in variants}), 1)
        self.assertIn("冷却", variants[-1][1])

    def test_retired_tags_are_ordinary_text_and_extra_attributes_do_not_authorize_scores(self):
        raw = '正文<jp score="5">早安</jp>'
        self.assertFalse(parse_reply(raw).changed)
        self.assertEqual(parse_reply(raw).body, raw)
        self.assertEqual(parse_reply("<voice>你好</jp>").script, "")
        self.assertIsNone(parse_reply('正文<voice intent="request" score="2">早安</voice>').score)

    def test_invalid_replacement_rejected_before_use(self):
        validate = delivery_module.SpeechCleaner.validate_custom_clean_rules
        self.assertTrue(validate(r"/(hi)/ => \2"))
        self.assertIsNone(validate(r"/(hi)/ => \1"))

    def test_code_examples_are_literal_in_body_and_silent_in_speech(self):
        plans, _, _, _, delivery, _ = self.stack()
        plans.get_custom_clean_rules.return_value = "@跳过代码"
        cleaner = delivery.cleaning
        for wrapper in ("    %s", "\t%s", "~~~py\n%s\n~~~", "\x60\x60%s\x60\x60"):
            raw = "开始\n" + wrapper % '<voice score="5">x=3</voice>' + "\n结束"
            self.assertEqual(parse_reply(raw).body, raw)
            self.assertEqual(parse_reply(raw).script, "")
            self.assertEqual(cleaner.prepare_speech(raw).split(), ["开始", "结束"])

    def test_quoted_fences_and_split_examples_are_literal(self):
        example = '<voice score="5">不读示例</voice>'
        for prefix in ("> ", "> > ", "  >"):
            quoted = f"{prefix}~~~xml\n{prefix}{example}\n{prefix}~~~"
            raw = quoted + '\n正文<voice score="3">真台词</voice>'
            answer = parse_reply(raw)
            self.assertEqual((answer.body, answer.script, answer.score), (quoted + "\n正文", "真台词", 3))
        indented = "    " + example
        answer = parse_reply(indented + "\n正文<voice>真台词</voice>")
        self.assertEqual(answer.body, indented + "\n正文")
        self.assertFalse(parse_reply(answer.body).changed)
        code = f"~~~xml\n{example}\n~~~"
        parts = [Plain("开头"), Plain(code), Plain("结尾<voice>真台词</voice>")]
        result = NS(chain=parts)
        answer = ReplyDelivery._read_chain(result)
        self.assertEqual(result.chain, [parts[0], parts[1], Plain("结尾")])
        self.assertEqual((answer.body, answer.script), ("开头\n" + code + "\n结尾", "真台词"))
        self.assertFalse(parse_reply(answer.body).changed)
        for fence in ("```", "~~~"):
            block = f"> {fence}xml\n> {example}\n> {fence}"
            raw = block + '\n<voice score="3">真台词</voice>'
            for cut in range(1, len(block)):
                result = NS(chain=[Plain(raw[:cut]), Plain(raw[cut:])])
                answer = ReplyDelivery._read_chain(result)
                self.assertEqual((answer.script, answer.score), ("真台词", 3), (block, cut))
            result = NS(chain=[Plain(block), Plain("<vo"), Plain("ice>真台词</voice>")])
            self.assertEqual(ReplyDelivery._read_chain(result).script, "真台词")
            for left, right in (("\n", ""), ("", "\n"), ("\r", "\n"), ("", "")):
                parts = [Plain(f"> {fence}xml{left}"), Plain(""), Plain(f"{right}> {example}\n> {fence}"),
                         Plain('<voice score="3">真台词</voice>')]
                result = NS(chain=parts)
                answer = ReplyDelivery._read_chain(result)
                self.assertEqual((answer.script, answer.score), ("真台词", 3))
                self.assertIn(example, answer.body)

    def test_indented_fragment_cannot_turn_a_closing_tag_into_code(self):
        for name in ("voice", "VOICE"):
            for indent in ("    ", "\t"):
                opener = f'正文<{name} score="5">'
                closer = f"</{name}>"
                for first, second in (("晚安", ""), ("", "晚安")):
                    raw = opener + first + indent + second + closer + "结束"
                    expected = parse_reply(raw)
                    self.assertEqual((expected.script, expected.score), ("晚安", 5))
                    for cut in range(len(closer)):
                        parts = [Plain(opener + first), Plain(indent + second + closer[:cut]),
                                 Plain(closer[cut:] + "结束")]
                        result = NS(chain=parts)
                        answer = ReplyDelivery._read_chain(result)
                        self.assertEqual((answer.script, answer.score), ("晚安", 5), parts)
                        self.assertEqual(result.chain, [Plain("正文"), Plain("结束")])
                example = indent + opener + "示例" + closer
                result = NS(chain=[Plain("说明"), Plain(example)])
                self.assertFalse(ReplyDelivery._read_chain(result).script)
                self.assertEqual(result.chain[1].text, example)

    def test_indented_end_of_active_script_survives_every_component_boundary(self):
        for name in ("voice", "VOICE"):
            for newline in ("\n", "\r\n"):
                for indent in ("    ", "\t", "     \t"):
                    opening = f'<{name} score="5">晚安'
                    closing = f"{newline}{indent}</{name.upper()}>"
                    raw = "回答" + opening + closing
                    removed = []
                    answer = parse_reply(raw + " \t" + newline, removed=removed)
                    self.assertEqual((answer.body, answer.script, answer.score), ("回答", "晚安", 5))
                    self.assertEqual(removed, [(2, len(raw))])
                    for cut in range(len(closing) + 1):
                        media = object()
                        chain = [Plain("回答" + opening + closing[:cut]), media,
                                 Plain(closing[cut:]), Plain("后续")]
                        result = NS(chain=chain)
                        answer = ReplyDelivery._read_chain(result)
                        self.assertEqual((answer.script, answer.score), ("晚安", 5), (raw, cut))
                        self.assertEqual(result.chain, [Plain("回答"), media, Plain("后续")])

    def test_indented_examples_do_not_open_or_close_a_script_when_split(self):
        for example in ("    </voice>", "\t<voice>示例</voice>", "    [voice]", "    </jp>"):
            for cut in range(1, len(example)):
                chain = [Plain("示例\n" + example[:cut]), Plain(example[cut:] + "\n结束")]
                result = NS(chain=chain.copy())
                self.assertFalse(ReplyDelivery._read_chain(result).changed, (example, cut))
                self.assertEqual(result.chain, chain)
        for example in ("    </jp>", "    </voice> 示例", "    print('</voice>')",
                        ">     </voice>", "`</voice>`", "~~~xml\n    </voice>\n~~~"):
            raw = f"正文<voice>前\n{example}\n后\n    </voice>"
            answer = parse_reply(raw)
            self.assertEqual((answer.body, answer.script), ("正文", f"前\n{example}\n后"))
            for cut in range(1, len(example)):
                result = NS(chain=[Plain("正文<voice>前\n" + example[:cut]),
                                   Plain(example[cut:] + "\n后\n    </voice>")])
                self.assertEqual(ReplyDelivery._read_chain(result), answer, (example, cut))
        self.assertEqual(parse_reply("回答<voice>晚安\n    </jp>").visible, "回答晚安\n    </jp>")

    def test_long_indented_controls_remain_local_to_their_line(self):
        examples = "    </jp>\n" * 2000
        raw = "正文<voice>晚安\n" + examples + " " * 40000 + "</voice>"
        answer = parse_reply(raw)
        self.assertEqual((answer.body, answer.script), ("正文", "晚安\n" + examples.rstrip()))

    def test_script_code_and_padding_at_every_component_boundary(self):
        plans, _, _, _, delivery, _ = self.stack()
        plans.get_custom_clean_rules.return_value = "@跳过代码"
        cleaner = delivery.cleaning
        for script in ("晚安    `说明`", "\n    print(1)\n晚安", "\n\tprint(1)\n晚安"):
            for cut in range(len(script) + 1):
                result = NS(chain=[
                    Plain('正文<voice score="5">'), Plain(script[:cut]), Plain(script[cut:] + "</voice>")
                ])
                answer = ReplyDelivery._read_chain(result)
                self.assertEqual(answer.body, "正文")
                self.assertEqual(cleaner.prepare_speech(answer.script).replace(" ", ""), "晚安")
        parts = [Plain("<voice>晚安"), Plain("    `说"), Plain("明`</voice>")]
        answer = ReplyDelivery._read_chain(NS(chain=parts))
        self.assertEqual(cleaner.prepare_speech(answer.script), "晚安")
        for example in ("    <voice>示例</voice>", "\tprint(1)"):
            result = NS(chain=[Plain(example), Plain("正文<voice>晚安</voice>")])
            self.assertEqual(ReplyDelivery._read_chain(result).script, "晚安")
            self.assertEqual(result.chain, [Plain(example), Plain("正文")])

    def test_indented_script_lines_survive_until_code_filtering(self):
        plans, _, _, _, delivery, _ = self.stack()
        for indent in ("    ", "\t"):
            for tail in ("", "晚安"):
                script = f"\n{indent}print(1)\n{tail}"
                for prefix in ("", "<voice>早安</voice>"):
                    answer = parse_reply(f"正文{prefix}<voice>{script}</voice>")
                    plans.get_custom_clean_rules.return_value = "@跳过代码"
                    expected = ("早安 " if prefix else "") + tail
                    self.assertEqual(delivery.cleaning.prepare_speech(answer.script), expected.strip())
                    plans.get_custom_clean_rules.return_value = ""
                    self.assertIn("print(1)", delivery.cleaning.prepare_speech(answer.script))

    def test_long_fence_without_newline_does_not_consume_following_controls(self):
        raw = "> " + "~" * 40000
        self.assertEqual(parse_reply(raw + "<voice>真话</voice>").body, raw)

    def test_controls_split_inside_names_attributes_and_markers(self):
        raw = '前[voice]<voice score="5">好</voice>后'
        for cut in range(1, len(raw)):
            with self.subTest(cut=cut):
                result = NS(chain=[Plain(raw[:cut]), Plain(raw[cut:])])
                answer = ReplyDelivery._read_chain(result)
                self.assertEqual((answer.body, answer.script, answer.score), ("前 后", "好", 5))
                self.assertEqual(result.chain, [Plain("前"), Plain("后")])
        result = NS(chain=[Plain(c) for c in "前<voice>好</voice>后"])
        self.assertEqual(ReplyDelivery._read_chain(result).script, "好")
        self.assertEqual(result.chain, [Plain("前"), Plain("后")])

    def test_controls_never_swallow_unpaired_text(self):
        self.assertEqual(parse_reply("正文</voice>").visible, "正文")
        self.assertEqual(parse_reply("正文<voice>" * 1000).visible, "正文" * 1000)
        answer = parse_reply('`<voice>代码</voice>` 正文<voice score="5">再见</voice>')
        self.assertEqual((answer.script, answer.score), ("再见", 5))
        self.assertEqual(answer.body, '`<voice>代码</voice>` 正文')

    def test_only_explicit_text_rules_apply_in_line_order(self):
        plans, _, _, _, delivery, _ = self.stack()
        raw = "**TTS** *微笑* `foo` https://example.org"
        for rule, spoken in (
            ("", raw),
            ("   \n# 注释", raw),
            ("TTS => 语音", raw.replace("TTS", "语音")),
            ("@跳过代码", "**TTS** *微笑* https://example.org"),
            ("@跳过链接", "**TTS** *微笑* `foo`"),
            ("@清理格式和动作", "TTS `foo` https://example.org"),
            ("@跳过代码\n@跳过链接\n@清理格式和动作\nTTS => 语音", "语音"),
            ("@跳过代码\nTTS => `示例`", "**`示例`** *微笑* https://example.org"),
            ("TTS => `示例`\n@跳过代码", "** ** *微笑* https://example.org"),
            ("", raw),
        ):
            plans.get_custom_clean_rules.return_value = rule
            self.assertEqual(delivery.cleaning.prepare_speech(raw), spoken, rule)

    def test_rule_changes_apply_immediately_and_reject_overflow(self):
        plans, _, _, _, delivery, _ = self.stack()
        clean = delivery.cleaning
        self.assertIn("第 2 行", clean.validate_custom_clean_rules("# ok\n/a{9999999999999999999}/"))
        for replacement in ("猫", "狗", "猫"):
            plans.get_custom_clean_rules.return_value = f"宠物=>{replacement}"
            self.assertEqual(clean.prepare_speech("宠物"), replacement)

    async def test_fragments_keep_attachments_and_quotes_in_place(self):
        *_, delivery, event = self.stack()
        quote, image = object(), object()
        result = NS(chain=[quote, Plain("前"), image, Plain("后<voice>好"), Plain("呀</voice>")])
        await delivery.strip_voice_tags_from_llm_response(event, NS(result_chain=result))
        self.assertEqual(result.chain, [quote, Plain("前"), image, Plain("后")])
        self.assertEqual(reply_state(event).answer.script, "好 呀")

    async def test_tag_only_with_attachment_preserves_fallback_without_drawing(self):
        for rate in (0, 40, 100):
            plans, rhythm, prompts, _, delivery, event = self.stack()
            plans.get_enable_advanced_tts.return_value = False
            plans.get_speak_probability.return_value = rate
            await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
            image = object()
            result = NS(chain=[image, Plain("<voice>晚安</voice>")], result_content_type="llm")
            await delivery.strip_voice_tags_from_llm_response(event, NS(result_chain=result))
            self.assertEqual(result.chain, [image, Plain("晚安")])
            event.result = result
            with patch.object(delivery_module.random, "random") as roll:
                await delivery.handle_bilingual_tts(event)
                roll.assert_not_called()
            delivery.synthesis.provider_audio.assert_not_awaited()
            self.assertEqual(rhythm.skips, {"unfinished": 1})
            self.assertEqual(result.chain, [image, Plain("晚安")])

    async def test_notice_cannot_consume_simple_reply(self):
        plans, _, prompts, _, delivery, event = self.stack()
        plans.get_enable_advanced_tts.return_value = False
        await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
        await delivery.strip_voice_tags_from_llm_response(event, NS(completion_text="正文<voice>你好</voice>"))
        event.result = NS(chain=[Plain("通知")], result_content_type="general")
        await delivery.handle_bilingual_tts(event)
        delivery.synthesis.provider_audio.assert_not_awaited()
        self.assertEqual(event.result.chain, [Plain("通知")])
        event.result = NS(chain=[Plain("正文")], result_content_type="llm")
        with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)):
            await delivery.handle_bilingual_tts(event)
        delivery.synthesis.provider_audio.assert_awaited_once()

    def test_quote_and_group_isolation_by_account_and_conversation(self):
        plans, rhythm, _, _, _, event = self.stack()
        plans.get_group_cooldown.return_value = 60
        rhythm.sessions.extract_event_identity.return_value = ("first", "group", "u1", "shared")
        event.message_obj = NS(message=[NS(type="reply", id="m")])
        rhythm.record_voice_transcript(event, "只在本会话可见", {"message_id": "m"})
        self.assertTrue(rhythm.try_start_synthesis(event))
        self.assertEqual(rhythm.match_quote(event).text, "只在本会话可见")
        event.get_self_id = lambda: "B"
        self.assertFalse(rhythm.is_group_in_cooldown(event))
        self.assertIsNone(rhythm.match_quote(event))
        event.get_self_id = lambda: "A"
        rhythm.sessions.extract_event_identity.return_value = ("second", "group", "u2", "shared")
        self.assertTrue(rhythm.is_group_in_cooldown(event))
        self.assertIsNone(rhythm.match_quote(event))

    async def test_smart_threshold_is_local_even_under_reentry_and_cooldown(self):
        prefixes, instructions = {}, {}
        params = {"properties": {"text": {}, "reply_text": {}}}
        shared = NS(tools=[NS(name="send_voice_message", parameters=params)])
        scenarios = (("晚安", False), ("只发文字", False), ("晚安", True))
        for advanced, tier, (text, cooldown) in product((False, True), range(1, 6), scenarios):
            plans, rhythm, prompts, _, _, event = self.stack(smart=True)
            plans.get_enable_advanced_tts.return_value = advanced
            plans.get_speak_tendency.return_value = tier
            event.message_str = text
            rhythm.is_group_in_cooldown = lambda _: cooldown
            req = NS(system_prompt="原始", extra_user_content_parts=[], func_tool=shared if advanced else None)
            for _ in range(2):
                await prompts.inject_voice_prompt_scoped(event, req)
                schema = json.dumps(vars(req.func_tool.tools[0])) if advanced else None
                prefixes.setdefault(advanced, set()).add((req.system_prompt, schema))
                self.assertEqual(len(req.extra_user_content_parts), int(cooldown))
                if cooldown:
                    part, = req.extra_user_content_parts
                    instructions.setdefault(advanced, set()).add(part.text)
                    self.assertIn("冷却", part.text)
                self.assertIn("低分也要提交", req.system_prompt)
            if not cooldown:
                self.assertEqual(reply_state(event).threshold, tier)
            self.assertEqual(sum(rhythm.decisions.values()), 1)
        for variants in (*prefixes.values(), *instructions.values()):
            self.assertEqual(len(variants), 1)
        self.assertEqual(params, {"properties": {"text": {}, "reply_text": {}}})

    async def test_reentry_replaces_only_our_own_quote_and_instruction(self):
        plans, rhythm, prompts, _, _, event = self.stack(smart=True)
        rhythm.match_quote = lambda _: NS(text="早安", turn=9)
        original = [NS(text="用户原文")]
        req = NS(system_prompt="人设", extra_user_content_parts=original)
        await prompts.inject_voice_prompt_scoped(event, req)
        self.assertEqual(len(original), 1)
        self.assertEqual(len(req.extra_user_content_parts), 2)
        temp = req.extra_user_content_parts[-1].text
        self.assertIn("早安", temp)
        self.assertNotIn("[语音指令]", temp)
        self.assertIn("低分也要提交", req.system_prompt)
        other = NS(text=temp)
        req.extra_user_content_parts.append(other)
        req.system_prompt = "前缀" + req.system_prompt + "附加"
        before = req.system_prompt
        await prompts.inject_voice_prompt_scoped(event, req)
        self.assertEqual(req.system_prompt, before)
        self.assertEqual(len(req.extra_user_content_parts), 3)
        self.assertEqual(req.extra_user_content_parts[1].text, temp)
        self.assertIs(req.extra_user_content_parts[2], other)
        reply_state(event).tool_sent = True
        await prompts.inject_voice_prompt_scoped(event, req)
        self.assertIn("不要重复", req.extra_user_content_parts[1].text)
        self.assertNotIn("低分也要提交", req.extra_user_content_parts[1].text)
        self.assertEqual(req.system_prompt, before)
        self.assertEqual(sum(rhythm.decisions.values()), 1)
        plans.still_allowed.return_value = False
        await prompts.inject_voice_prompt_scoped(event, req)
        self.assertEqual(req.system_prompt, "前缀人设附加")
        self.assertEqual(req.extra_user_content_parts, [original[0], other])

    async def test_legacy_host_without_temp_parts_does_not_accumulate_instructions(self):
        _, rhythm, prompts, _, _, event = self.stack(smart=True)
        req = NS(system_prompt="人设")
        for _ in range(3):
            await prompts.inject_voice_prompt_scoped(event, req)
        self.assertEqual(req.system_prompt.count("[语音工具调用规则]"), 1)
        self.assertEqual(req.system_prompt.count("低分也要提交"), 1)
        self.assertNotIn("3/5", req.system_prompt)
        self.assertEqual(sum(rhythm.decisions.values()), 1)
        reply_state(event).attempted = True
        await prompts.inject_voice_prompt_scoped(event, req)
        self.assertEqual(req.system_prompt.count("[语音指令]"), 1)
        self.assertEqual(req.system_prompt.count("[语音状态]"), 1)
        self.assertIn("本轮只回文字", req.system_prompt)

    async def test_score_at_and_below_each_threshold(self):
        for threshold in range(1, 6):
            for score in (threshold, threshold - 1, None):
                with self.subTest(threshold=threshold, score=score):
                    plans, _, prompts, tool, delivery, event = self.stack(smart=True)
                    plans.get_speak_tendency.return_value = threshold
                    event.message_str = "请发语音"
                    req = NS(system_prompt="", extra_user_content_parts=[])
                    await prompts.inject_voice_prompt_scoped(event, req)
                    with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)) as send:
                        await tool.send_voice_message_tool_scoped(event, "好", "好啊", score=score)
                    self.assertEqual(send.await_count, int(score == threshold))
                    self.assertEqual(delivery.synthesis.provider_audio.await_count, send.await_count)

    async def test_unmatched_chat_keeps_literal_controls_in_history_tools_and_output(self):
        plans, _, prompts, tool, delivery, event = self.stack()
        plans.voice_enabled.return_value = False
        plans.voice = {"_source": "未匹配方案", "_enabled": False}
        req = NS(system_prompt="人设", extra_user_content_parts=[])
        await prompts.inject_voice_prompt_scoped(event, req)
        self.assertEqual(req.system_prompt, "人设")
        self.assertEqual(reply_state(event).decision, "unmatched")
        raw = "点 [Voice]，示例 <voice>晚安</voice>。"
        decision = NS(role="assistant", content=raw, tool_calls=[{"function": {"name": "lookup"}}])
        turn = NS(input=NS(event=event), emit=MagicMock())
        run = NS(context=NS(_output_turn=turn, send_to_user=True), run_end_reason="completed",
                 messages=[NS(role="user"), decision])
        await tool.begin_voice_turn(event, run)
        tool.before_tool(event, NS(name="lookup"))
        self.assertEqual(decision.content, raw)
        response = NS(completion_text=raw)
        await delivery.strip_voice_tags_from_llm_response(event, response)
        self.assertEqual(response.completion_text, raw)
        image = object()
        parts = [Plain("点 [Voice]，"), image, Plain("示例 <voice>晚安</voice>。")]
        event.result = NS(chain=list(parts), result_content_type="llm")
        await delivery.handle_bilingual_tts(event)
        self.assertEqual(event.result.chain, parts)
        delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_probability_only_draws_after_submission_and_never_changes_prompt(self):
        for advanced in (False, True):
            variants = set()
            for rate, draw, allowed in ((0, 0, False), (40, .4, False), (40, .39, True), (100, .99, True)):
                with self.subTest(advanced=advanced, rate=rate, draw=draw):
                    plans, rhythm, prompts, tool, delivery, event = self.stack()
                    plans.get_enable_advanced_tts.return_value = advanced
                    plans.get_speak_probability.return_value = rate
                    event.message_str = "请发语音"
                    tools = NS(tools=[NS(name="send_voice_message")]) if advanced else None
                    req = NS(system_prompt="原始", extra_user_content_parts=[], func_tool=tools)
                    with (
                        patch.object(delivery_module.random, "random", return_value=draw) as roll,
                        patch.object(delivery_module, "send_record", AsyncMock(return_value=True)) as send,
                    ):
                        for _ in range(2):
                            await prompts.inject_voice_prompt_scoped(event, req)
                            schema = json.dumps(vars(req.func_tool.tools[0])) if advanced else ""
                            variants.add((req.system_prompt, schema))
                            self.assertIn("必须同时提交完整正文和台词", req.system_prompt)
                            self.assertNotRegex(req.system_prompt + schema, r"评分|score|概率|抽中|%")
                            self.assertEqual(req.extra_user_content_parts, [])
                        self.assertEqual(rhythm.decisions, {"eligible": 1})
                        roll.assert_not_called()
                        if advanced:
                            for _ in range(2):
                                await tool.send_voice_message_tool_scoped(event, "早安", "好啊")
                        else:
                            response = NS(completion_text="好啊<voice>早安</voice>")
                            await delivery.strip_voice_tags_from_llm_response(event, response)
                            event.result = NS(chain=[Plain(response.completion_text)], result_content_type="llm")
                            for _ in range(2):
                                await delivery.handle_bilingual_tts(event)
                            self.assertEqual(event.result.chain, [Plain("好啊")])
                    self.assertEqual(roll.call_count, int(0 < rate < 100))
                    self.assertEqual(send.await_count, int(allowed))
                    self.assertEqual(delivery.synthesis.provider_audio.await_count, send.await_count)
                    self.assertEqual(rhythm.skips, {} if allowed else {"probability": 1})
                    row, = rhythm.logs.export()
                    decision, = [s for s in row["steps"] if s["stage"] == "probability"]
                    self.assertEqual(decision["status"], "selected" if allowed else "missed")
                    self.assertEqual(decision["draw"], draw if 0 < rate < 100 else None)
            self.assertEqual(len(variants), 1)

    async def test_tool_mode_cleans_tags_but_only_simple_mode_authorizes_tagged_speech(self):
        for simple in (True, False):
            plans, rhythm, prompts, _, delivery, event = self.stack()
            plans.get_enable_advanced_tts.return_value = not simple
            plans.get_custom_clean_rules.return_value = "@跳过链接\n/编号[0-9]+/"
            await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
            body = "正文有编号123，也有 https://example.com"
            response = NS(completion_text=body + "<voice>好，编号9，https://example.org。再见</voice>")
            await delivery.strip_voice_tags_from_llm_response(event, response)
            self.assertEqual(response.completion_text, body)
            event.result = NS(chain=[Plain(body)], result_content_type="llm")
            with patch.object(delivery_module, "send_record", AsyncMock(return_value={"message_id": 19})):
                await delivery.handle_bilingual_tts(event)
                await delivery.handle_bilingual_tts(event)
            if not simple:
                delivery.synthesis.provider_audio.assert_not_awaited()
                self.assertEqual(rhythm.skips, {"no_tool": 1})
                self.assertEqual(event.result.chain, [Plain(body)])
                continue
            delivery.synthesis.provider_audio.assert_awaited_once()
            self.assertEqual(delivery.synthesis.provider_audio.await_args.args[1], "好。再见")
            row, = rhythm.logs.export()
            self.assertNotIn("content", row)
            self.assertEqual(row["status"], "sent")
            self.assertIn("simple", [s["status"] for s in row["steps"]])
            self.assertEqual([s["message_id"] for s in row["steps"] if "message_id" in s], ["19"])

    async def test_slow_synthesis_and_send_do_not_extend_the_group_interval(self):
        plans, rhythm, _, _, delivery, event = self.stack(output="voice_only")
        plans.get_group_cooldown.return_value = 1
        rhythm.sessions.extract_event_identity.return_value = ("group:user", "group", "u1", "shared")
        working, finish = asyncio.Event(), asyncio.Event()

        async def synth(*args, **kwargs):
            working.set()
            await finish.wait()
            return __file__

        delivery.synthesis.provider_audio = synth
        speech = delivery_module.DeferredSpeech("晚安")
        with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)), patch.dict(
            rhythm.try_start_synthesis.__globals__, time=NS(monotonic=lambda: clock)
        ):
            clock = 100
            task = asyncio.create_task(delivery.speak(event, speech))
            await asyncio.wait_for(working.wait(), 1)
            self.assertTrue(rhythm.is_group_in_cooldown(event))
            clock += 1
            self.assertFalse(rhythm.is_group_in_cooldown(event))
            finish.set()
            self.assertTrue(await task)
            self.assertFalse(rhythm.is_group_in_cooldown(event))

    async def test_debug_logs_record_body_before_hiding_it(self):
        for raw in ("明天见。<voice>晚安</voice>", "明天见。"):
            _, rhythm, _, _, delivery, event = self.stack(output="voice_only")
            reply_state(event).mode = "simple"
            reply_state(event).log["content"] = {}
            event.result = NS(chain=[Plain(raw)], result_content_type="llm")
            with patch.object(delivery_module, "send_record", AsyncMock(return_value=True)):
                await delivery.handle_bilingual_tts(event)
            self.assertEqual(next(rhythm.logs.export())["content"]["body"], "明天见。")
            if raw == "明天见。":
                await event.send(event.result)
                await delivery.on_after_message_sent(event)
                self.assertTrue(any(s["stage"] == "body" for s in reply_state(event).log["steps"]))
            else:
                self.assertFalse(event.result.chain)

    async def test_failed_text_cancels_audio_without_resetting_the_interval(self):
        for error in (None, RuntimeError("failed")):
            with self.subTest(error=error):
                plans, rhythm, _, _, delivery, event = self.stack(output="text_then_voice")
                plans.get_group_cooldown.return_value = 60
                reply_state(event).mode = "simple"
                event.result = NS(chain=[Plain("正文<voice>嗯</voice>")], result_content_type="llm")
                event.send = AsyncMock(return_value=False, side_effect=error)
                await delivery.handle_bilingual_tts(event)
                self.assertTrue(rhythm.is_group_in_cooldown(event))
                if error:
                    with self.assertRaises(RuntimeError):
                        await event.send(event.result)
                else:
                    self.assertFalse(await event.send(event.result))
                self.assertTrue(rhythm.is_group_in_cooldown(event))
                self.assertIsNone(reply_state(event).pending)
                await delivery.on_after_message_sent(event)
                self.assertTrue(rhythm.is_group_in_cooldown(event))

    async def test_active_interval_does_not_suppress_the_voice_that_started_it(self):
        plans, rhythm, _, _, delivery, event = self.stack(output="text_then_voice")
        plans.get_group_cooldown.return_value = 60
        reply_state(event).mode = "simple"
        event.result = NS(chain=[Plain("正文<voice>嗯</voice>")], result_content_type="llm")
        await delivery.handle_bilingual_tts(event)
        self.assertFalse(rhythm.try_start_synthesis(event))
        with patch.object(delivery_module, "send_record", AsyncMock(return_value=None)) as send, (
            patch.object(asyncio, "to_thread", AsyncMock(return_value=True))
        ):
            await event.send(event.result)
            await delivery.on_after_message_sent(event)
            await delivery.on_after_message_sent(event)
            send.assert_awaited_once()
        self.assertTrue(rhythm.is_group_in_cooldown(event))
        event.get_self_id = lambda: "B"
        self.assertFalse(rhythm.is_group_in_cooldown(event))

    async def test_refusal_does_not_hide_voice_only_body(self):
        _, rhythm, _, _, delivery, event = self.stack(output="voice_only")
        reply_state(event).mode = "simple"
        event.result = NS(chain=[Plain("正文<voice>嗯</voice>")], result_content_type="llm")
        with patch.object(delivery_module, "send_record", AsyncMock(return_value=False)) as send:
            await delivery.handle_bilingual_tts(event)
            send.assert_awaited_once()
        self.assertEqual(event.result.chain, [Plain("正文")])
        self.assertEqual(next(rhythm.logs.export())["status"], "send")

    async def test_cleaning_only_drops_matching_parts(self):
        plans, _, _, _, delivery, _ = self.stack()
        clean = delivery.clean_line
        plans.get_custom_clean_rules.return_value = "测试\nBot => 助手"
        self.assertEqual(clean(NS(), "Bot测试"), "助手")
        self.assertEqual(clean(NS(), "嗯"), "嗯")
        self.assertEqual(clean(NS(), "https://example.com"), "https://example.com")
        plans.get_custom_clean_rules.return_value = "@跳过代码\n@跳过链接"
        self.assertEqual(clean(NS(), "https://example.com"), "")
        ticks = chr(96) * 3
        self.assertEqual(clean(NS(), "早呀" + ticks + "code" + ticks + "晚安"), "早呀 晚安")

    async def test_service_limits_are_independent_and_preserve_budget(self):
        plans = make_plans()
        plans.config["tts_concurrency"] = 1
        syn = Synthesizer(plans=plans, files=None, catalog=None, library=None, http=None)
        seen = []

        async def job(service):
            async with syn.speech_slot(15, service=("direct", service), queued=2.5) as budget:
                seen.append((service, budget))
        async with syn.speech_slot(15, service=("direct", "A")):
            pending = asyncio.create_task(job("A"))
            await asyncio.wait_for(job("B"), .5)
            self.assertEqual(seen, [("B", 15)])
        await pending
        self.assertEqual(seen[-1], ("A", 15))
        self.assertFalse(syn._slots)

    async def test_new_synthesis_even_for_concurrent_identical_lines(self):
        syn = Synthesizer(plans=make_plans(), files=MagicMock(), catalog=None, library=None, http=None)
        syn._prepare_custom_tts_request = MagicMock()
        local = AsyncMock(return_value=(b"\xff\xfb\x90\x64" + bytes(413), "mp3"))
        with patch.dict(syn.synthesize_with_custom_tts.__func__.__globals__, codec=lambda _: NS(
            LOCAL_ASYNC=True, synthesize_local=local
        )), patch.object(asyncio, "to_thread", AsyncMock(return_value=__file__)):
            await asyncio.gather(*(syn.synthesize_with_custom_tts({}, "好") for _ in range(2)))
            await syn.synthesize_with_custom_tts({}, "好")
        self.assertEqual(local.await_count, 3)
