"""Group activity is shared by plans and expires with the pending audio."""
import asyncio
import gc
import tempfile
import unittest
import weakref
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch

import test_audio as audio
import test_plans as cfg
import test_sent_body as chat

Speech = chat.delivery_module.DeferredSpeech


class GroupDeliveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_zero_interval_is_visible_to_other_plans(self):
        config = cfg.PlanTests()
        config.setUp()
        first = deepcopy(config.row)
        first.update(name="不限", users=["@main/17"])
        first["settings"]["advanced"]["group_cooldown"] = 0
        config.row["settings"]["advanced"]["group_cooldown"] = 60
        config.config["voice_plans"].insert(0, first)
        _, rhythm, _, _, delivery, _ = chat.ProductTests().stack()
        rhythm.plans = delivery.plans = config.plans
        rhythm.sessions = config.sessions
        e1, e2 = cfg.event(sender="17"), cfg.event(sender="18")
        e1.is_stopped = e2.is_stopped = lambda: False
        ready, release = asyncio.Event(), asyncio.Event()

        async def synth(*args, **kwargs):
            ready.set()
            await release.wait()
            return __file__

        async def unlimited():
            async with config.plans.voice_scope(e1):
                self.assertEqual(config.plans.get_group_cooldown(), 0)
                return await delivery.speak(e1, Speech("晚安"))

        delivery.synthesis.synthesize_with_custom_tts = synth
        with patch.object(chat.delivery_module, "send_record", AsyncMock(return_value=True)):
            work = asyncio.create_task(unlimited())
            await asyncio.wait_for(ready.wait(), 1)
            async with config.plans.voice_scope(e2):
                self.assertEqual(config.plans.get_group_cooldown(), 60)
                self.assertTrue(rhythm.is_group_in_cooldown(e2))
                self.assertFalse(await delivery.speak(e2, Speech("稍等")))
                release.set()
                self.assertTrue(await work)
                self.assertTrue(rhythm.is_group_in_cooldown(e2))
            async with config.plans.voice_scope(e1):
                self.assertFalse(rhythm.is_group_in_cooldown(e1))

    def test_identical_parallel_clips_finish_independently(self):
        plans, rhythm, _, _, _, event = chat.ProductTests().stack()
        first, second = Speech("同一句"), Speech("同一句")
        key = rhythm.reserve_group(event, first)
        self.assertEqual(key, rhythm.reserve_group(event, second))
        plans.get_group_cooldown.return_value = 5
        with patch.dict(rhythm.finish_group.__globals__, time=NS(monotonic=lambda: now)):
            now = 100
            rhythm.finish_group(key, first, sent=True)
            now += 10
            rhythm.finish_group(key, first, sent=True)
            self.assertTrue(rhythm.is_group_in_cooldown(event))
            rhythm.finish_group(key, second)
            self.assertFalse(rhythm.is_group_in_cooldown(event))
            self.assertEqual(rhythm.group_last_voice_ts[key], 100)
        self.assertFalse(rhythm.in_flight)

    def test_abandoned_turn_does_not_keep_a_group_or_other_speakers(self):
        plans, rhythm, _, _, _, event = chat.ProductTests().stack()
        first, second = Speech("同一句"), Speech("同一句")
        rhythm.reserve_group(event, first)
        rhythm.reserve_group(event, second)
        plans.get_group_cooldown.return_value = 60
        del first
        gc.collect()
        self.assertTrue(rhythm.is_group_in_cooldown(event))
        del second
        gc.collect()
        self.assertFalse(rhythm.is_group_in_cooldown(event))
        self.assertFalse(rhythm.in_flight)

    def pending_stack(self):
        plans, rhythm, _, tool, delivery, event = chat.ProductTests().stack(output="text_then_voice")
        plans.get_group_cooldown.return_value = 5
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        delivery.files = files = audio.speech.AudioFiles(config={})
        self.addAsyncCleanup(files.close)
        files._get_temp_dir = lambda: Path(folder.name)
        path = files.write_temp_audio_sync(audio.MP3, "mp3")
        delivery.synthesis.provider_audio = AsyncMock(return_value=path)
        return rhythm, tool, delivery, event, path

    async def test_no_body_callback_releases_simple_and_native_turns(self):
        for native in (False, True):
            with self.subTest(native=native):
                rhythm, tool, delivery, event, path = self.pending_stack()
                state = chat.reply_state(event)
                with patch.object(chat.delivery_module, "DEFERRED_CACHE_DELETE_DELAY_SEC", 0.05):
                    if native:
                        turn = NS(input=NS(event=event, streaming=False), emit=lambda _: None,
                                  cancellation_requested=False)
                        run = NS(context=NS(_output_turn=turn, send_to_user=True), run_end_reason="completed",
                                 messages=[NS(role="user"), NS(role="assistant", content="正文",
                                     tool_calls=[{"function": {"name": "send_voice_message"}}])])
                        await tool.begin_voice_turn(event, run)
                        await tool.send_voice_message_tool_scoped(event, text="晚安", reply_text="正文")
                        await tool.finish_voice_turn(event, run, None)
                        event.result = NS(chain=[chat.Plain("正文")], result_content_type="llm")
                    else:
                        state.mode = "simple"
                        event.result = NS(chain=[chat.Plain("正文<voice>晚安</voice>")], result_content_type="llm")
                        await delivery.handle_bilingual_tts(event)
                        await event.send(event.result)
                    await asyncio.gather(*delivery.preparing)
                self.assertTrue(rhythm.is_group_in_cooldown(event))
                async with asyncio.timeout(2):
                    while Path(path).exists():
                        await asyncio.sleep(.005)
                self.assertIsNone(state.pending)
                self.assertFalse(rhythm.group_last_voice_ts)
                self.assertFalse(rhythm.is_group_in_cooldown(event))
                self.assertEqual(rhythm.delivery_counts["expired"], 1)
                self.assertEqual(state.log["status"], "body_expired")
                new = Speech("晚安")
                key = rhythm.reserve_group(event, new)
                with patch.object(chat.delivery_module, "send_record", AsyncMock()) as send:
                    if native:
                        await delivery.handle_bilingual_tts(event)
                        await event.send(event.result)
                    await delivery.on_after_message_sent(event)
                    send.assert_not_called()
                self.assertTrue(rhythm.is_group_in_cooldown(event))
                self.assertFalse(rhythm.group_last_voice_ts)
                rhythm.finish_group(key, new)
                self.assertFalse(rhythm.is_group_in_cooldown(event))

    async def test_close_cannot_leave_a_group_reserved_or_cancel_the_presenter(self):
        for when in ("before_start", "waiting_for_synthesis", "after_body"):
            with self.subTest(when=when):
                rhythm, _, delivery, event, path = self.pending_stack()
                started = asyncio.Event()

                async def paused(*args, **kwargs):
                    started.set()
                    await asyncio.Event().wait()

                delivery.synthesis.provider_audio.side_effect = paused
                delivery.start_ordered(event, Speech("只合成一次"))
                self.assertTrue(rhythm.in_flight)
                if when != "before_start":
                    await asyncio.wait_for(started.wait(), 1)
                if when == "after_body":
                    presenter = asyncio.create_task(delivery.flush_pending_voice(event))
                    await asyncio.sleep(0)
                    self.assertIsNone(chat.reply_state(event).pending)
                delivery.plans.closing = True
                async with asyncio.timeout(1):
                    await delivery.close()
                if when == "after_body":
                    self.assertFalse(await presenter)
                self.assertFalse(rhythm.in_flight)
                self.assertFalse(delivery.preparing)
                self.assertIsNone(chat.reply_state(event).pending)
                self.assertFalse(rhythm.group_last_voice_ts)
                self.assertEqual(delivery.synthesis.provider_audio.await_count, int(when != "before_start"))

    async def test_provider_cancellation_does_not_cancel_the_host_callback(self):
        rhythm, _, delivery, event, _ = self.pending_stack()
        started, release = asyncio.Event(), asyncio.Event()

        async def cancel_provider(*args, **kwargs):
            started.set()
            await release.wait()
            raise asyncio.CancelledError

        delivery.synthesis.provider_audio.side_effect = cancel_provider
        delivery.start_ordered(event, Speech("晚安"))
        await asyncio.wait_for(started.wait(), 1)
        asyncio.get_running_loop().call_soon(release.set)
        self.assertFalse(await delivery.flush_pending_voice(event))
        self.assertEqual(rhythm.delivery_counts, {"cancelled": 1})
        self.assertFalse(rhythm.in_flight)
        self.assertIsNone(chat.reply_state(event).pending)

    async def test_only_one_matching_callback_can_claim_inflight_audio(self):
        rhythm, _, delivery, event, path = self.pending_stack()
        started, release = asyncio.Event(), asyncio.Event()

        async def paused(*args, **kwargs):
            started.set()
            await release.wait()
            return path

        delivery.synthesis.provider_audio.side_effect = paused
        state = chat.reply_state(event)
        state.mode = "simple"
        event.result = NS(chain=[chat.Plain("正文<voice>晚安</voice>")], result_content_type="llm")
        with patch.object(chat.delivery_module, "send_record", AsyncMock(return_value=True)) as send:
            await delivery.handle_bilingual_tts(event)
            await asyncio.wait_for(started.wait(), 1)
            await event.send(event.result)
            first = asyncio.create_task(delivery.on_after_message_sent(event))
            await asyncio.sleep(0)
            self.assertIsNone(state.pending)
            self.assertEqual(state.log["status"], "pending")
            await delivery.on_after_message_sent(event)
            send.assert_not_called()
            release.set()
            await asyncio.wait_for(first, 1)
            await delivery.on_after_message_sent(event)
            send.assert_awaited_once()
        delivery.synthesis.provider_audio.assert_awaited_once()
        self.assertEqual(state.log["status"], "sent")
        self.assertEqual(rhythm.delivery_counts, {"sent": 1})
        self.assertFalse(rhythm.in_flight)

    async def test_unconfirmed_body_discards_a_late_file_even_if_synthesis_ignores_cancellation(self):
        rhythm, _, delivery, event, path = self.pending_stack()
        started = asyncio.Event()

        async def late_result(*args, **kwargs):
            started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                return path

        delivery.synthesis.provider_audio.side_effect = late_result
        state = chat.reply_state(event)
        state.mode = "simple"
        event.result = NS(chain=[chat.Plain("正文<voice>晚安</voice>")], result_content_type="llm")
        event.send = AsyncMock(return_value=False)
        with patch.object(chat.delivery_module, "send_record", AsyncMock()) as send:
            await delivery.handle_bilingual_tts(event)
            await asyncio.wait_for(started.wait(), 1)
            await event.send(event.result)
            await asyncio.gather(*delivery.preparing, return_exceptions=True)
            self.assertFalse(rhythm.in_flight)
            self.assertIsNone(state.pending)
            self.assertIn(path, delivery.files._timers)
            await delivery.on_after_message_sent(event)
            send.assert_not_called()
        self.assertEqual(state.log["status"], "unconfirmed")
        self.assertFalse(rhythm.group_last_voice_ts)
        self.assertFalse(rhythm.delivery_counts["cancelled"])

    async def test_late_callback_before_timer_tick_cannot_start_a_send(self):
        rhythm, _, delivery, event, path = self.pending_stack()
        delivery.start_ordered(event, Speech("同一句"))
        await asyncio.gather(*delivery.preparing)
        chat.reply_state(event).pending.expires_at = 1
        with patch.object(chat.delivery_module, "send_record", AsyncMock()) as send:
            self.assertFalse(await delivery.flush_pending_voice(event))
            send.assert_not_called()
        self.assertTrue(Path(path).exists())
        self.assertFalse(rhythm.in_flight)
        self.assertFalse(rhythm.group_last_voice_ts)

    async def test_confirmed_clip_is_owned_by_send_until_it_finishes(self):
        rhythm, _, delivery, event, path = self.pending_stack()
        with patch.object(chat.delivery_module, "DEFERRED_CACHE_DELETE_DELAY_SEC", 0.05):
            delivery.start_ordered(event, Speech("同一句"))
            await asyncio.gather(*delivery.preparing)

        async def slow_send(*args, **kwargs):
            await asyncio.sleep(.08)
            self.assertTrue(Path(path).is_file())
            self.assertTrue(rhythm.is_group_in_cooldown(event))
            self.assertFalse(rhythm.group_last_voice_ts)
            return True

        with patch.object(chat.delivery_module, "send_record", slow_send):
            self.assertTrue(await delivery.flush_pending_voice(event))
        self.assertTrue(rhythm.group_last_voice_ts)
        self.assertFalse(rhythm.in_flight)
        self.assertFalse(rhythm.delivery_counts["expired"])

    async def test_timer_never_retains_the_reply(self):
        rhythm, _, delivery, event, path = self.pending_stack()
        delivery.start_ordered(event, Speech("同一句"))
        await asyncio.gather(*delivery.preparing)
        pending = weakref.ref(chat.reply_state(event).pending)
        for mock in (delivery.plans, delivery.synthesis, rhythm.sessions):
            mock.reset_mock()
        del event
        gc.collect()
        self.assertIsNone(pending())
        self.assertFalse(rhythm.is_group_in_cooldown(NS(get_self_id=lambda: "A")))
        self.assertTrue(Path(path).is_file())
