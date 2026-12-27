"""Exercise turn evidence from the same selection and cleaning code used in chat."""
import json
import unittest
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

import test_plans as plan_cases
import test_sent_body as reply_cases


class DiagnosticsTests(unittest.IsolatedAsyncioTestCase):
    async def test_snapshot_labels_stay_with_turn_and_credentials_stay_out(self):
        fixture = plan_cases.PlanTests()
        fixture.setUp()
        fixture.row["settings"].update(enable_smart_judge=True, speak_tendency=50)
        rhythm = plan_cases.ConversationRhythm(plans=fixture.plans, sessions=fixture.sessions)
        event = plan_cases.event()
        async with fixture.plans.voice_scope(event):
            rhythm.logs.begin(event, fixture.plans)
        fixture.config["voice_presets"][0]["name"] = "新声音"
        fixture.row.update(name="新方案")
        fixture.row["settings"]["speak_tendency"] = 100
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
        plans, rhythm, _, _, delivery, event = reply_cases.ProductTests().stack()
        plans.get_max_voice_length.return_value = 10
        self.assertEqual(delivery.clean_line(event, "一二三四五六七八九十百 https://example.invalid"), "")
        plans.get_max_voice_length.return_value = 50
        row, = rhythm.logs.export()
        self.assertEqual(row["status"], "long")
        clean = next(s for s in row["steps"] if s["stage"] == "clean")
        self.assertEqual((clean["after"], clean["max_length"]), (11, 10))
        self.assertGreater(clean["before"], clean["after"])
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

    async def test_plain_replies_use_their_own_recording_permission_despite_later_switches(self):
        plans, rhythm, prompts, _, delivery, _ = reply_cases.ProductTests().stack(smart=True)
        for tool in (True, False):
            plans.get_enable_advanced_tts.return_value = tool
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
            row = delivery.diagnostics()["recent"][0]
            self.assertIs(row["content_enabled"], True)
            self.assertEqual(row["content"], {"body": "纯文字答复"})
            self.assertEqual(row["status"], "no_tool" if tool else "no_tag")
            self.assertNotIn("mode", [s["stage"] for s in row["steps"]])
            self.assertIn("confirmed", [s["status"] for s in row["steps"]])
            delivery.synthesis.provider_audio.assert_not_awaited()
