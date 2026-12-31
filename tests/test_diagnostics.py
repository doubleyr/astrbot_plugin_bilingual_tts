"""Exercise turn evidence from the same selection and cleaning code used in chat."""
import json
import unittest
from itertools import product
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch

import test_plans as plan_cases
import test_sent_body as reply_cases


class DiagnosticsTests(unittest.IsolatedAsyncioTestCase):
    async def test_voice_tool_snapshots_follow_the_latest_request_and_its_own_agent(self):
        _, rhythm, prompts, tool, _, event = reply_cases.ProductTests().stack()
        voice = NS(name="send_voice_message", active=True)
        other = NS(name="private_lookup")
        shared = NS(tools=[voice, other])
        req = NS(system_prompt="", func_tool=shared)
        turn = NS(input=NS(event=event), emit=lambda _: None)
        run = NS(context=NS(_output_turn=turn, send_to_user=True), messages=[], run_end_reason="",
                 tools=NS(tools=[other]))
        await prompts.inject_voice_prompt_scoped(event, req)
        await tool.begin_voice_turn(event, run)
        row, = rhythm.logs.export()
        self.assertEqual((row["request_tool"], row["agent_tool"]), ("listed", "missing"))
        self.assertNotIn("private_lookup", json.dumps(row))
        self.assertIs(shared.tools[0], voice)

        req.func_tool = None
        await prompts.inject_voice_prompt_scoped(event, req)
        run.context.send_to_user = False
        await tool.begin_voice_turn(event, run)
        run.context.send_to_user = True
        turn.input.event = NS()
        await tool.begin_voice_turn(event, run)
        row, = rhythm.logs.export()
        self.assertEqual(row["request_tool"], "missing")
        self.assertIsNone(req.func_tool)
        self.assertNotIn("agent_tool", row)

        turn.input.event = event
        req.func_tool = NS(tools=[NS(name=voice.name, active=False)])
        run.tools = None
        await prompts.inject_voice_prompt_scoped(event, req)
        await tool.begin_voice_turn(event, run)
        row, = rhythm.logs.export()
        self.assertEqual((row["request_tool"], row["agent_tool"]), ("disabled", "missing"))
        self.assertFalse(req.func_tool.tools[0].active)

        # An older host with no observable tool set must not inherit earlier evidence.
        del req.func_tool
        run.tools = NS(tools=["unknown"])
        await prompts.inject_voice_prompt_scoped(event, req)
        await tool.begin_voice_turn(event, run)
        row, = rhythm.logs.export()
        self.assertNotIn("request_tool", row)
        self.assertNotIn("agent_tool", row)
        self.assertEqual(rhythm.decisions, {"eligible": 1})

    async def test_no_tool_inventory_for_simple_or_blocked_turns(self):
        for advanced in (False, True):
            plans, rhythm, prompts, _, _, event = reply_cases.ProductTests().stack()
            plans.get_enable_advanced_tts.return_value = advanced
            rhythm.is_group_in_cooldown = lambda _: advanced
            await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", func_tool=None))
            row, = rhythm.logs.export()
            self.assertNotIn("request_tool", row)
            self.assertNotIn("agent_tool", row)

    async def test_text_completion_counts_only_the_required_parts_once_before_the_hook(self):
        _, rhythm, _, _, delivery, event = reply_cases.ProductTests().stack()
        first = reply_cases.Plain("第一段")
        last = reply_cases.Plain("第二段")
        event.result = NS(chain=[first, last], result_content_type="llm")
        await delivery.handle_bilingual_tts(event)
        for part in [reply_cases.Plain("额外通知"), first, first, reply_cases.Plain("第二段"), last]:
            await event.send(NS(chain=[part]))
        row, = rhythm.logs.export()
        calls = [s for s in row["steps"] if s["stage"] == "body"]
        self.assertEqual([(s["parts"], s["required"], s["complete"]) for s in calls],
                         [(1, 2, False), (1, 2, True)])
        await delivery.on_after_message_sent(event)
        self.assertEqual(next(rhythm.logs.export())["steps"][-1]["status"], "confirmed")

    async def test_line_token_for_a_notice_does_not_create_text_evidence(self):
        _, rhythm, _, _, delivery, event = reply_cases.ProductTests().stack()
        event.result = NS(chain=[reply_cases.Plain("仅进度")], result_content_type="general")
        with (
            patch.object(reply_cases.delivery_module, "native_sender", return_value="line"),
            patch.object(reply_cases.outbound_module, "native_sender", return_value="line"),
            patch.object(reply_cases.outbound_module, "send_line_body", AsyncMock(return_value=True)) as send,
        ):
            await delivery.handle_bilingual_tts(event)
            await event.send(event.result)
            await delivery.on_after_message_sent(event)
            send.assert_awaited_once()
        self.assertFalse(any(s["stage"] == "body" for s in next(rhythm.logs.export())["steps"]))

    async def test_quote_references_the_matching_turn_without_copying_its_contents(self):
        plans, rhythm, prompts, _, _, source = reply_cases.ProductTests().stack()
        rhythm.record_voice_transcript(source, "较早的台词", {"message_id": -123456})
        newer = NS(get_self_id=source.get_self_id)
        rhythm.logs.begin(newer, plans)
        rhythm.record_voice_transcript(newer, "刚刚的台词", {"message_id": 777})
        rhythm.logs.debug = True

        async def quote():
            event = NS(get_self_id=source.get_self_id,
                       message_obj=NS(message=[NS(type="reply", id="-123456", sender_id="A")]))
            rhythm.logs.begin(event, plans)
            for _ in range(2):
                req = NS(system_prompt="", extra_user_content_parts=[])
                await prompts.inject_voice_prompt_scoped(event, req)
                self.assertIn("较早的台词", req.extra_user_content_parts[0].text)
                self.assertNotIn("刚刚的台词", req.extra_user_content_parts[0].text)
            row = next(rhythm.logs.export())
            self.assertEqual(row["content"], {})
            self.assertNotIn("台词", json.dumps(row, ensure_ascii=False))
            self.assertNotIn("-123456", json.dumps(row))
            match, = [s for s in row["steps"] if s["stage"] == "quote"]
            self.assertEqual(match["status"], "matched")
            return match

        match = await quote()
        self.assertEqual(match["source_turn"], 1)
        # Advance the ring past the original but keep its reply in view.
        for _ in range(rhythm.logs.rows.maxlen - 2):
            rhythm.logs.begin(NS(), plans)
        self.assertNotIn("source_turn", json.dumps(list(rhythm.logs.export())))
        self.assertEqual(match["source_turn"], 1)
        rhythm.logs.clear()
        self.assertNotIn("source_turn", await quote())

    async def test_invalid_ambiguous_or_disallowed_quotes_do_not_claim_a_match(self):
        plans, rhythm, prompts, _, _, source = reply_cases.ProductTests().stack()
        rhythm.record_voice_transcript(source, "这一条", {"message_id": "m"})
        for text in ("甲", "乙"):
            rhythm.record_voice_transcript(source, text, {"message_id": "duplicate"})
        valid = NS(type="reply", id="m", sender_id="A")
        for chain, bot, allowed in (
            ([], "A", True), ([valid, valid], "A", True), ([valid], "B", True),
            ([NS(type="reply", id="m", sender_id="C")], "A", True),
            ([NS(type="reply", id="duplicate")], "A", True),
            ([NS(type="reply", id="unknown")], "A", True), ([valid], "A", False),
        ):
            plans.still_allowed.return_value = allowed
            event = NS(get_self_id=lambda: bot, message_obj=NS(message=chain))
            rhythm.logs.begin(event, plans)
            req = NS(system_prompt="", extra_user_content_parts=[])
            await prompts.inject_voice_prompt_scoped(event, req)
            self.assertFalse(any("引用语音上下文" in p.text for p in req.extra_user_content_parts))
            self.assertFalse(any(s["stage"] == "quote" for s in next(rhythm.logs.export())["steps"]))

    async def test_snapshot_labels_stay_with_turn_and_credentials_stay_out(self):
        fixture = plan_cases.PlanTests()
        fixture.setUp()
        fixture.row["settings"].update(enable_smart_judge=True, threshold=3)
        rhythm = plan_cases.ConversationRhythm(plans=fixture.plans, sessions=fixture.sessions)
        event = plan_cases.event()
        async with fixture.plans.voice_scope(event):
            rhythm.logs.begin(event, fixture.plans)
        fixture.config["voice_presets"][0]["name"] = "新声音"
        fixture.row.update(name="新方案")
        fixture.row["settings"]["threshold"] = 1
        fixture.plans.settings_changed()
        later = plan_cases.event()
        async with fixture.plans.voice_scope(later):
            rhythm.logs.begin(later, fixture.plans)
        new, old = rhythm.logs.export()
        self.assertEqual((old["plan"], old["preset_name"], old["tier"]), ("通用", "声音", "日常"))
        self.assertEqual((new["plan"], new["preset_name"], new["tier"]), ("新方案", "新声音", "频繁"))
        self.assertEqual(old["persona"], "default")
        self.assertNotIn("content", old)
        self.assertNotIn("saved value", json.dumps(old))

    async def test_length_uses_cleaned_line_and_limit_from_that_turn(self):
        words = "一二三四五六七八九十百"
        script = words + " https://example.invalid"
        for rule, status, expected in (("", "unchanged", script), ("@跳过链接", "changed", words)):
            with self.subTest(rule=rule):
                plans, rhythm, _, _, delivery, event = reply_cases.ProductTests().stack()
                plans.get_custom_clean_rules.return_value = rule
                plans.get_max_voice_length.return_value = 10
                self.assertEqual(delivery.clean_line(event, script), "")
                plans.get_max_voice_length.return_value = 50
                row, = rhythm.logs.export()
                self.assertEqual(row["status"], "long")
                clean = next(s for s in row["steps"] if s["stage"] == "clean")
                self.assertEqual(clean["status"], status)
                self.assertEqual((clean["before"], clean["after"]), (len(script), len(expected)))
                self.assertEqual(clean["max_length"], 10)
                self.assertNotIn("content", row)
                self.assertNotIn("example.invalid", json.dumps(row))

    async def test_recording_content_is_opt_in_and_takes_effect_on_next_turn(self):
        plans, rhythm, _, _, delivery, event = reply_cases.ProductTests().stack()
        rhythm.logs.debug = True
        delivery.clean_line(event, "无记录")
        self.assertNotIn("content", next(rhythm.logs.export()))
        next_event = plan_cases.event()
        rhythm.logs.begin(next_event, plans)
        delivery.clean_line(next_event, "下一轮")
        row, old = rhythm.logs.export()
        self.assertEqual(row["content"]["spoken"], "下一轮")
        self.assertIs(row["content_enabled"], True)
        self.assertIs(old["content_enabled"], False)
        self.assertNotIn("content", old)
        rhythm.logs.clear()
        self.assertEqual(list(rhythm.logs.export()), [])

    async def test_resubmission_clears_the_provisional_outcome_while_synthesizing(self):
        _, rhythm, prompts, tool, delivery, event = reply_cases.ProductTests().stack(smart=True)
        await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
        await tool.send_voice_message_tool_scoped(event, "正在查询", "", score=4)
        self.assertEqual(next(rhythm.logs.export())["status"], "unfinished")
        snapshots = []

        async def capture(*args, **kwargs):
            snapshots.append(next(rhythm.logs.export())["status"])
            return "test.wav"

        delivery.synthesis.provider_audio.side_effect = capture
        with patch.object(reply_cases.delivery_module, "send_record", AsyncMock(return_value=True)) as send:
            await tool.send_voice_message_tool_scoped(event, "確認しました。", "已经确认了。", score=4)
        send.assert_awaited_once()
        self.assertEqual(snapshots, ["pending"])
        row, = rhythm.logs.export()
        self.assertEqual([s["status"] for s in row["steps"] if s["stage"] == "mode"], ["unfinished", "tool"])
        self.assertEqual(row["status"], "sent")

    async def test_empty_tool_script_is_not_a_low_score_or_probability_miss(self):
        for smart in (True, False):
            plans, rhythm, prompts, tool, delivery, event = reply_cases.ProductTests().stack(smart=smart)
            plans.get_speak_probability.return_value = 0
            await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
            await tool.send_voice_message_tool_scoped(event, "  ", "已经确认了。", score=2 if smart else None)
            row, = rhythm.logs.export()
            self.assertEqual(row["status"], "short")
            self.assertNotIn("probability", [s["stage"] for s in row["steps"]])
            delivery.synthesis.provider_audio.assert_not_awaited()

    async def test_low_score_and_zero_probability_keep_submission_without_synthesis(self):
        body, script = "已经确认了。", "確認しました。"
        for smart, advanced, record in product((True, False), repeat=3):
            with self.subTest(smart=smart, advanced=advanced, record=record):
                plans, rhythm, prompts, tool, delivery, _ = reply_cases.ProductTests().stack(smart=smart)
                plans.get_enable_advanced_tts.return_value = advanced
                plans.get_speak_probability.return_value = 0
                event = plan_cases.event()
                result = NS(chain=[reply_cases.Plain(body)], result_content_type="llm")
                event.get_result = lambda: result
                event.send = AsyncMock()
                rhythm.logs.debug = record
                rhythm.logs.begin(event, plans)
                await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
                rhythm.logs.debug = not record
                if advanced:
                    await tool.send_voice_message_tool_scoped(event, script, body, score=2 if smart else None)
                else:
                    tag = '<voice score="2">' if smart else '<voice>'
                    result.chain.append(reply_cases.Plain(f'{tag}{script}</voice>'))
                await delivery.handle_bilingual_tts(event)
                self.assertEqual(result.chain, [reply_cases.Plain(body)])
                row = next(rhythm.logs.export())
                self.assertEqual(row["status"], "score" if smart else "probability")
                steps = {s["stage"]: s for s in row["steps"]}
                self.assertEqual(steps["decision"]["status"], "eligible")
                self.assertEqual(steps["mode"].get("score"), 2 if smart else None)
                if smart:
                    self.assertEqual(steps["decision"]["threshold"], 3)
                    self.assertNotIn("probability", steps)
                else:
                    self.assertEqual(steps["decision"]["probability"], 0)
                    self.assertEqual(steps["probability"]["status"], "missed")
                    self.assertEqual(steps["skip"]["status"], "probability")
                self.assertFalse({"queue", "synthesis", "request", "send"} & steps.keys())
                delivery.synthesis.provider_audio.assert_not_awaited()
                if record:
                    self.assertEqual(row["content"], {"body": body, "script": script})
                else:
                    self.assertNotIn("content", row)
                    exported = json.dumps(row, ensure_ascii=False)
                    self.assertNotIn(body, exported)
                    self.assertNotIn(script, exported)

    async def test_plain_replies_use_their_own_recording_permission_despite_later_switches(self):
        for smart, tool in product((True, False), repeat=2):
            plans, rhythm, prompts, _, delivery, _ = reply_cases.ProductTests().stack(smart=smart)
            plans.get_enable_advanced_tts.return_value = tool
            plans.get_speak_probability.return_value = 0
            rhythm.logs.debug = True
            event = plan_cases.event()
            result = NS(chain=[reply_cases.Plain("纯文字答复")], result_content_type="llm")
            event.get_result = lambda: result
            event.send = AsyncMock()
            rhythm.logs.begin(event, plans)
            await prompts.inject_voice_prompt_scoped(event, NS(system_prompt="", extra_user_content_parts=[]))
            rhythm.logs.debug = False
            rhythm.logs.begin(event, plans)
            await delivery.handle_bilingual_tts(event)
            await event.send(result)
            await delivery.on_after_message_sent(event)
            data = delivery.diagnostics()
            self.assertFalse({"median", "p95"} & data.keys())
            row = data["recent"][0]
            self.assertIs(row["content_enabled"], True)
            self.assertEqual(row["content"], {"body": "纯文字答复"})
            self.assertEqual(row["status"], "no_tool" if tool else "no_tag")
            self.assertFalse({"mode", "probability"} & {s["stage"] for s in row["steps"]})
            self.assertIn("confirmed", [s["status"] for s in row["steps"]])
            delivery.synthesis.provider_audio.assert_not_awaited()
