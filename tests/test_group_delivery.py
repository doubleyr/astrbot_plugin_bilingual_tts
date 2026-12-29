"""Group intervals track synthesis starts independently of delivery and audio cleanup."""
import asyncio
import gc
import tempfile
import time
import unittest
import weakref
from contextlib import nullcontext
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, patch

import test_audio as audio
import test_plans as cfg
import test_sent_body as chat

Speech = chat.delivery_module.DeferredSpeech


class GroupDeliveryTests(unittest.IsolatedAsyncioTestCase):
    def two_plans(self, rhythm, delivery):
        config = cfg.PlanTests()
        config.setUp()
        first = deepcopy(config.row)
        first.update(plan_id="unlimited", name="不限", users=["@main/17"])
        first["settings"]["group_cooldown"] = 0
        config.row["settings"]["group_cooldown"] = 60
        config.config["voice_plans"].insert(0, first)
        rhythm.plans = delivery.plans = config.plans
        rhythm.sessions = config.sessions
        e1, e2 = cfg.event(sender="17"), cfg.event(sender="18")
        e1.is_stopped = e2.is_stopped = lambda: False
        return config, e1, e2

    async def test_zero_interval_is_visible_to_other_plans(self):
        _, rhythm, _, _, delivery, _ = chat.ProductTests().stack()
        config, e1, e2 = self.two_plans(rhythm, delivery)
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

    def service_stack(self, limit):
        plans, rhythm, _, _, delivery, event = chat.ProductTests().stack()
        plans.get_group_cooldown.return_value = 60
        plans.voice["tts_provider_id"] = "shared"
        plans.config["tts_concurrency"] = limit
        delivery.synthesis = chat.Synthesizer(plans=plans, files=None, catalog=None, library=None, http=None)
        delivery.synthesis.provider_audio = AsyncMock(return_value=__file__)
        return rhythm, delivery, event

    async def test_cancellation_before_synthesis_task_runs_does_not_consume_interval(self):
        rhythm, delivery, event = self.service_stack(1)
        work = asyncio.create_task(delivery.speak(event, Speech("取消")))
        await asyncio.sleep(0)
        self.assertTrue(delivery._synthesizing)
        work.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await work
        delivery.synthesis.provider_audio.assert_not_awaited()
        self.assertFalse(rhythm.is_group_in_cooldown(event))
        self.assertFalse(delivery.synthesis._slots)
        self.assertFalse(delivery._synthesizing)

    async def test_concurrent_waiters_check_the_interval_when_service_slots_open(self):
        rhythm, delivery, first = self.service_stack(2)
        second = NS(get_self_id=first.get_self_id, is_stopped=lambda: False)
        syn = delivery.synthesis
        with patch.object(chat.delivery_module, "send_record", AsyncMock(return_value=True)) as send:
            async with syn.speech_slot(service=("host", "shared")), syn.speech_slot(service=("host", "shared")):
                replies = [asyncio.create_task(delivery.speak(e, Speech("晚安"))) for e in (first, second)]
                await asyncio.sleep(0)
                self.assertFalse(rhythm.is_group_in_cooldown(first))
                self.assertTrue(all(not task.done() for task in replies))
            self.assertCountEqual(await asyncio.gather(*replies), [True, False])
            send.assert_awaited_once()
        syn.provider_audio.assert_awaited_once()
        self.assertEqual(rhythm.delivery_counts, {"sent": 1, "cooldown": 1})
        self.assertFalse(syn._slots)

    def assert_queue_outcome(self, delivery, expected):
        report = delivery.diagnostics()
        row, = report["recent"]
        self.assertEqual(
            [(s["stage"], s["status"]) for s in row["steps"] if s["stage"] in ("queue", "delivery")],
            [("queue", expected), ("delivery", expected)],
        )
        self.assertEqual(row["status"], expected)
        self.assertEqual(report["counts"], {expected: 1})

    async def test_full_queue_and_wait_timeout_keep_text_and_report_distinct_outcomes(self):
        for waiters, expected in ((64, "busy"), (0, "expired")):
            with self.subTest(waiters=waiters):
                rhythm, delivery, event = self.service_stack(1)
                syn = delivery.synthesis
                self.simple_reply(event)

                async def wait_for_slot():
                    async with syn.speech_slot():
                        pass

                async with asyncio.TaskGroup() as group, syn.speech_slot():
                    for _ in range(waiters):
                        group.create_task(wait_for_slot())
                    await asyncio.sleep(0)
                    with patch.dict(syn.speech_slot.__wrapped__.__globals__, TTS_QUEUE_SEC=0.02):
                        await delivery.handle_bilingual_tts(event)
                self.assertEqual(event.result.chain, [chat.Plain("正文")])
                await event.send(event.result)
                await delivery.on_after_message_sent(event)
                self.assert_queue_outcome(delivery, expected)
                syn.provider_audio.assert_not_awaited()
                self.assertFalse(rhythm.is_group_in_cooldown(event))
                self.assertFalse(syn._slots)

    async def test_queue_timeout_and_revocation_do_not_start_an_interval(self):
        rhythm, delivery, event = self.service_stack(1)
        self.assertFalse(await delivery.speak(event, Speech("超时"), submitted=time.monotonic() - 31))
        self.assert_queue_outcome(delivery, "expired")
        syn = delivery.synthesis
        async with syn.speech_slot(service=("host", "shared")):
            waiting = asyncio.create_task(delivery.speak(event, Speech("撤权")))
            await asyncio.sleep(0)
            self.assertFalse(waiting.done())
            delivery.plans.still_allowed.return_value = False
        self.assertFalse(await waiting)
        syn.provider_audio.assert_not_awaited()
        self.assertFalse(rhythm.is_group_in_cooldown(event))
        self.assertEqual(rhythm.delivery_counts, {"expired": 1, "blocked": 1})

    def test_zero_interval_restarts_clock_and_private_chats_never_do(self):
        plans, rhythm, _, _, _, event = chat.ProductTests().stack()
        with patch.dict(rhythm.try_start_synthesis.__globals__, time=NS(monotonic=lambda: now)):
            now = 100
            self.assertTrue(rhythm.try_start_synthesis(event))
            now += 2
            self.assertTrue(rhythm.try_start_synthesis(event))
            plans.get_group_cooldown.return_value = 5
            now += 4
            self.assertFalse(rhythm.try_start_synthesis(event))
            now += 1
            self.assertTrue(rhythm.try_start_synthesis(event))
        rhythm.sessions.extract_event_identity.return_value = ("private", "", "u1", "")
        self.assertTrue(rhythm.try_start_synthesis(event))
        self.assertTrue(rhythm.try_start_synthesis(event))
        self.assertEqual(len(rhythm.group_last_synthesis), 1)

    def pending_stack(self, output="text_then_voice"):
        plans, rhythm, _, tool, delivery, event = chat.ProductTests().stack(output=output)
        plans.get_group_cooldown.return_value = 5
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        delivery.files = files = audio.speech.AudioFiles(config={})
        self.addAsyncCleanup(files.close)
        files._get_temp_dir = lambda: Path(folder.name)
        path = files.write_temp_audio_sync(audio.MP3, "mp3")
        delivery.synthesis.provider_audio = AsyncMock(return_value=path)
        return rhythm, tool, delivery, event, path

    def simple_reply(self, event):
        state = chat.reply_state(event)
        state.mode = "simple"
        event.result = NS(chain=[chat.Plain("正文<voice>晚安</voice>")], result_content_type="llm")
        return state

    async def prepare_clip(self, delivery, event, path):
        speech = Speech("晚安", after_body=True)
        self.assertFalse(await delivery.speak(event, speech))
        self.assertIs(chat.reply_state(event).pending, speech)
        self.assertEqual(speech.audio_path, path)

    async def waiting_for_receipt(self):
        rhythm, _, delivery, _, path = self.pending_stack()
        config, first, other = self.two_plans(rhythm, delivery)
        # The fallback has identical voice settings. A later match cannot
        # inherit the first plan's authorization for a prepared recording.
        config.config["voice_plans"][0]["settings"]["group_cooldown"] = 60
        delivery.synthesis.synthesize_with_custom_tts = AsyncMock(return_value=path)
        first.result = NS(chain=[chat.Plain("正文")], result_content_type="llm")
        first.get_result = lambda: first.result
        first.send = AsyncMock(return_value=True)
        async with config.plans.voice_scope(first):
            rhythm.logs.begin(first, config.plans)
            await self.prepare_clip(delivery, first, path)
            delivery._bind_body(first, first.result)
            await first.send(first.result)
        return config, first, other, rhythm, delivery, path

    async def test_disabling_a_waiting_plan_releases_only_its_clip_before_a_late_receipt(self):
        config, first, other, rhythm, delivery, path = await self.waiting_for_receipt()
        state = chat.reply_state(first)
        speech = state.pending
        timer = delivery.files._timers[path]
        async with config.plans.voice_scope(other):
            self.assertTrue(rhythm.is_group_in_cooldown(other))
            payload = config.payload()
            payload["voice_plans"][0]["status"] = "disabled"
            config.config.writable = False
            self.assertIn("error", await config.save(payload))
            config.config.writable = True
            await config.edit_plan(name="新名称")
            self.assertIs(state.pending, speech)
            self.assertFalse(timer.cancelled())

            await config.edit_plan(status="disabled")
            self.assertIsNone(state.pending)
            self.assertTrue(timer.cancelled())
            self.assertIn(path, delivery.files._timers)
            self.assertFalse(speech.audio_path)
            self.assertTrue(config.plans.still_allowed(other))
            self.assertTrue(rhythm.is_group_in_cooldown(other))
            await config.edit_plan(status="enabled")
            with patch.object(chat.delivery_module, "send_record", AsyncMock()) as send:
                await delivery.on_after_message_sent(first)
                send.assert_not_awaited()
            self.assertTrue(rhythm.is_group_in_cooldown(other))
            self.assertEqual(state.log["status"], "blocked")
            self.assertEqual(rhythm.delivery_counts["blocked"], 1)

    async def test_disabling_after_a_clip_is_claimed_waits_for_the_platform_result(self):
        config, first, other, rhythm, delivery, path = await self.waiting_for_receipt()
        started, release = asyncio.Event(), asyncio.Event()

        async def sending(*args, **kwargs):
            started.set()
            await release.wait()
            return True

        with patch.object(chat.delivery_module, "send_record", sending):
            work = asyncio.create_task(delivery.on_after_message_sent(first))
            await asyncio.wait_for(started.wait(), 1)
            await config.edit_plan(status="disabled")
            self.assertNotIn(path, delivery.files._timers)
            async with config.plans.voice_scope(other):
                self.assertTrue(rhythm.is_group_in_cooldown(other))
                started_at = rhythm.group_last_synthesis.copy()
                release.set()
                await asyncio.wait_for(work, 1)
                self.assertEqual(rhythm.group_last_synthesis, started_at)
                self.assertEqual(rhythm.delivery_counts["sent"], 1)

    async def test_no_body_callback_releases_simple_and_native_turns(self):
        for native in (False, True):
            with self.subTest(native=native):
                rhythm, tool, delivery, event, path = self.pending_stack()
                state = chat.reply_state(event)
                # Control both ends of the exact five-second cooldown. Adding 5
                # to a real monotonic timestamp can round the interval down.
                now = 100
                with (
                    patch.dict(rhythm.try_start_synthesis.__globals__, time=NS(monotonic=lambda: now)),
                    patch.object(chat.delivery_module, "DEFERRED_CACHE_DELETE_DELAY_SEC", 0.05),
                ):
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
                        self.simple_reply(event)
                        await delivery.handle_bilingual_tts(event)
                        await event.send(event.result)
                    self.assertEqual(state.pending.audio_path, path)
                    self.assertTrue(rhythm.is_group_in_cooldown(event))
                    started_at, = rhythm.group_last_synthesis.values()
                    now += 5
                    self.assertIsNotNone(state.pending)
                    self.assertTrue(rhythm.try_start_synthesis(event))
                async with asyncio.timeout(2):
                    while Path(path).exists():
                        await asyncio.sleep(.005)
                self.assertIsNone(state.pending)
                self.assertEqual(rhythm.delivery_counts["expired"], 1)
                self.assertEqual(state.log["status"], "body_expired")
                with patch.object(chat.delivery_module, "send_record", AsyncMock()) as send:
                    if native:
                        await delivery.handle_bilingual_tts(event)
                        await event.send(event.result)
                    await delivery.on_after_message_sent(event)
                    send.assert_not_called()
                self.assertEqual(list(rhythm.group_last_synthesis.values()), [started_at + 5])

    async def test_both_sync_modes_hold_the_presenter_until_synthesis_finishes(self):
        for mode in ("text_then_voice", "voice_then_text"):
            with self.subTest(mode=mode):
                rhythm, _, delivery, event, path = self.pending_stack(mode)
                state = self.simple_reply(event)
                started, release = asyncio.Event(), asyncio.Event()

                async def paused(*args, **kwargs):
                    started.set()
                    await release.wait()
                    return path

                delivery.synthesis.provider_audio.side_effect = paused
                with patch.object(chat.delivery_module, "send_record", AsyncMock(return_value=True)) as send:
                    presenter = asyncio.create_task(delivery.handle_bilingual_tts(event))
                    await asyncio.wait_for(started.wait(), 1)
                    self.assertFalse(presenter.done())
                    self.assertTrue(rhythm.is_group_in_cooldown(event))
                    self.assertIsNone(state.pending)
                    send.assert_not_called()
                    release.set()
                    await asyncio.wait_for(presenter, 1)
                    self.assertEqual(event.result.chain, [chat.Plain("正文")])
                    if mode == "text_then_voice":
                        self.assertEqual(state.pending.audio_path, path)
                        send.assert_not_called()
                    else:
                        self.assertIsNone(state.pending)
                        send.assert_awaited_once()
                    await event.send(event.result)
                    await delivery.on_after_message_sent(event)
                    send.assert_awaited_once()
                delivery.synthesis.provider_audio.assert_awaited_once()
                self.assertTrue(rhythm.is_group_in_cooldown(event))

    async def test_only_host_cancellation_cancels_the_presenter(self):
        for mode in ("text_then_voice", "voice_then_text"):
            for source in ("reload", "host", "host_late_file", "provider"):
                with self.subTest(mode=mode, source=source):
                    rhythm, _, delivery, event, path = self.pending_stack(mode)
                    state = self.simple_reply(event)
                    started, cancelled = asyncio.Event(), asyncio.Event()

                    async def paused(*args, **kwargs):
                        started.set()
                        try:
                            if source == "provider":
                                raise asyncio.CancelledError
                            await asyncio.Event().wait()
                        except asyncio.CancelledError:
                            cancelled.set()
                            if source == "host_late_file":
                                # A provider may suppress cancellation and return a finished file.
                                return path
                            raise

                    delivery.synthesis.provider_audio.side_effect = paused
                    with patch.object(chat.delivery_module, "send_record", AsyncMock()) as send:
                        presenter = asyncio.create_task(delivery.handle_bilingual_tts(event))
                        await asyncio.wait_for(started.wait(), 1)
                        if source == "reload":
                            delivery.plans.closing = True
                            await asyncio.wait_for(delivery.close(), 1)
                        if source in ("host", "host_late_file"):
                            presenter.cancel()
                            with self.assertRaises(asyncio.CancelledError):
                                await asyncio.wait_for(presenter, 1)
                            if source == "host_late_file":
                                self.assertIn(path, delivery.files._timers)
                        else:
                            await asyncio.wait_for(presenter, 1)
                            self.assertEqual(event.result.chain, [chat.Plain("正文")])
                            await event.send(event.result)
                            await delivery.on_after_message_sent(event)
                        send.assert_not_called()
                    self.assertTrue(cancelled.is_set())
                    delivery.synthesis.provider_audio.assert_awaited_once()
                    self.assertIsNone(state.pending)
                    self.assertTrue(rhythm.is_group_in_cooldown(event))
                    if source == "provider":
                        self.assertEqual(rhythm.delivery_counts, {"cancelled": 1})

    async def test_synthesis_timeout_keeps_the_interval_and_the_body(self):
        for mode in ("text_then_voice", "voice_then_text"):
            with self.subTest(mode=mode):
                rhythm, _, delivery, event, _ = self.pending_stack(mode)
                state = self.simple_reply(event)

                async def stalled(*args, **kwargs):
                    await asyncio.Event().wait()

                delivery.synthesis.speech_slot.return_value = nullcontext(.05)
                delivery.synthesis.provider_audio.side_effect = stalled
                with patch.object(chat.delivery_module, "send_record", AsyncMock()) as send:
                    await asyncio.wait_for(delivery.handle_bilingual_tts(event), 1)
                    self.assertEqual(event.result.chain, [chat.Plain("正文")])
                    await event.send(event.result)
                    await delivery.on_after_message_sent(event)
                    send.assert_not_called()
                delivery.synthesis.provider_audio.assert_awaited_once()
                self.assertEqual(rhythm.delivery_counts, {"synthesis": 1})
                self.assertIsNone(state.pending)
                self.assertTrue(rhythm.is_group_in_cooldown(event))

    async def test_only_one_matching_callback_can_claim_inflight_audio(self):
        rhythm, _, delivery, event, path = self.pending_stack()
        started, release = asyncio.Event(), asyncio.Event()

        async def paused_send(*args, **kwargs):
            started.set()
            await release.wait()
            return True

        state = self.simple_reply(event)
        with patch.object(chat.delivery_module, "send_record", AsyncMock(side_effect=paused_send)) as send:
            await delivery.handle_bilingual_tts(event)
            self.assertEqual(state.pending.audio_path, path)
            await event.send(event.result)
            send.assert_not_called()
            body = event.result
            event.result = NS(chain=[chat.Plain("正文")], result_content_type="llm")
            await delivery.on_after_message_sent(event)
            send.assert_not_called()
            event.result = body
            first = asyncio.create_task(delivery.on_after_message_sent(event))
            await asyncio.wait_for(started.wait(), 1)
            self.assertIsNone(state.pending)
            self.assertTrue(rhythm.is_group_in_cooldown(event))
            await asyncio.wait_for(delivery.on_after_message_sent(event), 1)
            send.assert_awaited_once()
            release.set()
            await asyncio.wait_for(first, 1)
            await delivery.on_after_message_sent(event)
            send.assert_awaited_once()
        delivery.synthesis.provider_audio.assert_awaited_once()
        self.assertEqual(state.log["status"], "sent")
        self.assertEqual(rhythm.delivery_counts, {"sent": 1})

    async def test_rejected_or_timed_out_last_body_segment_discards_ready_audio(self):
        for failure in (False, TimeoutError()):
            with self.subTest(failure=failure):
                rhythm, _, delivery, event, path = self.pending_stack()
                state = self.simple_reply(event)
                event.send = AsyncMock(side_effect=[True, failure])
                with patch.object(chat.delivery_module, "send_record", AsyncMock()) as send:
                    await delivery.handle_bilingual_tts(event)
                    self.assertEqual(state.pending.audio_path, path)
                    expiry = delivery.files._timers[path]
                    first, last = event.result.chain = [chat.Plain("正"), chat.Plain("文")]
                    await event.send(NS(chain=[first]))
                    send.assert_not_called()
                    if failure is False:
                        self.assertFalse(await event.send(NS(chain=[last])))
                    else:
                        with self.assertRaises(TimeoutError):
                            await event.send(NS(chain=[last]))
                    # Some adapters never invoke the final hook after a failure.
                    self.assertIsNone(state.pending)
                    self.assertTrue(expiry.cancelled())
                    self.assertIn(path, delivery.files._timers)
                    await delivery.on_after_message_sent(event)
                    send.assert_not_called()
                self.assertEqual(state.log["status"], "unconfirmed")
                self.assertTrue(rhythm.is_group_in_cooldown(event))
                delivery.synthesis.provider_audio.assert_awaited_once()

    async def test_voice_timeout_after_body_never_retries(self):
        rhythm, _, delivery, event, path = self.pending_stack()
        state = self.simple_reply(event)
        with patch.object(chat.delivery_module, "send_record", AsyncMock(side_effect=TimeoutError)) as send:
            await delivery.handle_bilingual_tts(event)
            await event.send(event.result)
            await delivery.on_after_message_sent(event)
            await delivery.on_after_message_sent(event)
            send.assert_awaited_once()
        self.assertTrue(state.send_unknown)
        self.assertIsNone(state.pending)
        self.assertIn(path, delivery.files._timers)
        self.assertTrue(rhythm.is_group_in_cooldown(event))
        delivery.synthesis.provider_audio.assert_awaited_once()

    async def test_late_callback_before_timer_tick_cannot_start_a_send(self):
        rhythm, _, delivery, event, path = self.pending_stack()
        await self.prepare_clip(delivery, event, path)
        chat.reply_state(event).pending.expires_at = 1
        with patch.object(chat.delivery_module, "send_record", AsyncMock()) as send:
            self.assertFalse(await delivery.flush_pending_voice(event))
            send.assert_not_called()
        self.assertTrue(Path(path).exists())
        self.assertTrue(rhythm.is_group_in_cooldown(event))

    async def test_confirmed_clip_is_owned_by_send_until_it_finishes(self):
        rhythm, _, delivery, event, path = self.pending_stack()
        with patch.object(chat.delivery_module, "DEFERRED_CACHE_DELETE_DELAY_SEC", 0.05):
            await self.prepare_clip(delivery, event, path)

        async def slow_send(*args, **kwargs):
            await asyncio.sleep(.08)
            self.assertTrue(Path(path).is_file())
            self.assertTrue(rhythm.is_group_in_cooldown(event))
            return True

        with patch.object(chat.delivery_module, "send_record", slow_send):
            self.assertTrue(await delivery.flush_pending_voice(event))
        self.assertTrue(rhythm.is_group_in_cooldown(event))
        self.assertFalse(rhythm.delivery_counts["expired"])

    async def test_timer_never_retains_the_reply(self):
        rhythm, _, delivery, event, path = self.pending_stack()
        await self.prepare_clip(delivery, event, path)
        pending = weakref.ref(chat.reply_state(event).pending)
        for mock in (delivery.plans, delivery.synthesis, rhythm.sessions):
            mock.reset_mock()
        del event
        gc.collect()
        self.assertIsNone(pending())
        self.assertTrue(rhythm.is_group_in_cooldown(NS(get_self_id=lambda: "A")))
        self.assertTrue(Path(path).is_file())
