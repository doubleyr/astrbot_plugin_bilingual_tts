"""Offline audio regression tests. No AstrBot installation, service keys or external network."""

import asyncio
import base64
import gc
import importlib
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import weakref
from collections import Counter
from contextlib import asynccontextmanager
from contextvars import ContextVar
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, MagicMock, patch


def load_audio():
    root = Path(__file__).resolve().parents[1]
    modules = {
        "tts_audio": NS(
            __path__=[str(root)], __spec__=importlib.machinery.ModuleSpec("tts_audio", None, is_package=True)
        ),
        "astrbot": None,
        "astrbot.api": NS(logger=MagicMock(), AstrBotConfig=dict),
        "astrbot.api.star": NS(Context=object),
        "astrbot.api.message_components": NS(Plain=object),
        "tts_audio.core.plans": NS(VoicePlans=object),
        "tts_audio.core.settings": NS(Settings=object),
    }
    with patch.dict(sys.modules, modules):
        return tuple(
            importlib.import_module(f"tts_audio.{name}")
            for name in (
                "core.synthesis",
                "core.http",
                "core.preview",
                "providers",
                "core.runtime",
            )
        )


speech, network, preview, providers, runtime = load_audio()
MODEL = {"id": "voice", "protocol": "openai", "base_url": "https://example.invalid", "api_key": "secret"}


class AudioTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.files = speech.AudioFiles(config={})
        self.files._get_temp_dir = lambda: self.folder
        self.files.get_plugin_data_dir = lambda: self.folder
        self.library = speech.VoiceLibrary(files=self.files)
        self.addCleanup(self.library.close_sample_reader)
        self.addAsyncCleanup(self.files.close)
        self.plans = NS(
            closing=False,
            config={"tts_concurrency": 1},
            voice={"tts_provider_id": "A"},
            get_enable_advanced_tts=lambda: True,
            get_enable_text_clean=lambda: False,
            get_target_language=lambda: "中文",
            get_active_custom_tts_model=lambda _: None,
        )
        self.http = network.Transport()
        self.addAsyncCleanup(self.http.close)
        self.catalog = MagicMock()
        self.catalog.connection_request.return_value = dict(MODEL, id="host:A")
        self.syn = speech.Synthesizer(
            files=self.files, library=self.library, plans=self.plans, http=self.http, catalog=self.catalog
        )
        self.preview = preview.Preview(
            context=NS(),
            catalog=self.catalog,
            plans=self.plans,
            cleaning=None,
            http=self.http,
            settings=NS(resolve_saved_key=lambda model: model),
            synthesis=self.syn,
        )
        self.enterContext(patch.object(preview, "json_response", lambda obj: obj))
        self.enterContext(
            patch.object(preview, "error_response", lambda msg, status_code: (msg, status_code))
        )
        self.enterContext(patch.object(speech, "TTS_RETRY_BACKOFF_SEC", 0))

    async def test_background_queue_preserves_each_turn_and_releases_waiters(self):
        queue = runtime.DeliveryQueue(Counter())
        self.addAsyncCleanup(queue.close)
        actor = ContextVar("voice")
        entered = []
        gate = asyncio.Event()

        async def send(_):
            entered.append(actor.get())
            await gate.wait()

        def submit(chat, index):
            event = NS()
            join = runtime.reply_state(event).join = asyncio.Event()
            token = actor.set(index)
            queue.submit(chat, send, event)
            actor.reset(token)
            return join

        joins = [submit("A", i) for i in range(6)]
        joins.append(submit("B", 6))
        await asyncio.sleep(0)
        self.assertEqual(entered, [0, 6])
        self.assertTrue(joins[5].is_set())
        self.assertEqual(queue.counts["busy"], 1)
        gate.set()
        await asyncio.wait_for(queue.idle.wait(), 1)
        self.assertEqual(entered, [0, 6, 1, 2, 3, 4])
        self.assertTrue(all(join.is_set() for join in joins))
        self.assertEqual(queue.depth, 0)

        gate.clear()
        active = submit("A", 7)
        with patch.object(runtime, "TTS_QUEUE_SEC", 0.01):
            await asyncio.wait_for(submit("A", 8).wait(), 1)
        self.assertEqual(queue.counts["expired"], 1)
        pending = submit("A", 9)
        await queue.close()
        self.assertTrue(active.is_set() and pending.is_set())
        self.assertEqual(entered[-1], 7)

    async def test_stepfun_download_wraps_pcm_once(self):
        model = dict(MODEL, protocol="stepfun", format="pcm16", sample_rate=24000, extra={"timestamp": True})
        wav = speech.pcm16_to_wav_bytes(b"1234", 24000)
        for body in (b"1234", wav):
            self.http.request = AsyncMock(
                side_effect=[
                    (200, b'{"data":{"url":"https://cdn.invalid/audio"}}'),
                    (200, body),
                ]
            )
            self.assertEqual(await self.syn.render_audio(model, "好"), (wav, "wav"))

    async def test_queue_resize_cancellation_and_independent_service(self):
        entered = []

        async def job(index, service="A"):
            async with self.syn.speech_slot(15, queued=27, service=("host", service)) as budget:
                entered.append((index, budget))

        async with self.syn.speech_slot():
            pending = [asyncio.create_task(job(i)) for i in range(3)]
            await asyncio.sleep(0)
            pending[1].cancel()
            with self.assertRaises(asyncio.CancelledError):
                await pending[1]
            await asyncio.wait_for(job(3, "B"), 1)
            self.assertEqual(entered, [(3, 15)])
            self.plans.config["tts_concurrency"] = 2
            await asyncio.wait_for(job(4), 1)
            await asyncio.gather(pending[0], pending[2])
        self.assertEqual(entered, [(3, 15), (0, 15), (2, 15), (4, 15)])
        self.assertFalse(self.syn._slots)

    async def test_close_releases_queued_calls_and_blocks_new_work(self):
        async def wait():
            async with self.syn.speech_slot():
                self.fail("closed service admitted another request")

        async with self.syn.speech_slot():
            pending = asyncio.create_task(wait())
            await asyncio.sleep(0)
            self.syn.close()
            with self.assertRaisesRegex(RuntimeError, "卸载"):
                await asyncio.wait_for(pending, 1)
            with self.assertRaisesRegex(RuntimeError, "卸载"):
                await wait()
        self.assertFalse(self.syn._slots)

    async def test_expired_wait_never_starts(self):
        async with self.syn.speech_slot():
            for queued in (30, 29.995):
                with self.assertRaises(speech.SpeechQueueFull):
                    async with self.syn.speech_slot(queued=queued):
                        self.fail()
        self.assertFalse(self.syn._slots)

    async def test_preview_and_ping_do_not_write_output_files(self):
        self.http.request = AsyncMock(return_value=(200, b"audio"))
        payload = {"custom_tts_model": MODEL, "text": "你好"}
        self.preview._discover_models = AsyncMock(return_value=[])
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
            self.assertEqual(
                await self.preview.api_preview_tts(),
                {
                    "text_used": "你好",
                    "audio_base64": "YXVkaW8=",
                    "mime": "audio/mpeg",
                },
            )
            self.assertTrue((await self.preview.api_ping_custom_tts())["ok"])
        self.assertEqual(list(self.folder.iterdir()), [])
        self.assertEqual(self.http.request.await_count, 2)

    async def test_connection_uses_directory_without_synthesis_and_explains_redirects(self):
        self.http.request = AsyncMock(return_value=(200, b'{"data":[{"id":"tts-1"},{"id":"secret"}]}'))
        payload = {"custom_tts_model": MODEL}
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
            result = await self.preview.api_ping_custom_tts()
            self.assertEqual(result["models"], ["tts-1"])
            self.http.request.assert_awaited_once()
            self.assertEqual(self.http.request.await_args.kwargs["max_bytes"], 2 * 1024 * 1024)
            self.http.request.side_effect = network.HTTPStatusError(302)
            message, code = await self.preview.api_ping_custom_tts()
            self.assertEqual(code, 400)
            self.assertIn("最终接口地址", message)
            self.assertNotIn("secret", message)

    async def test_host_ping_uses_chat_limit(self):
        self.http.request = AsyncMock(return_value=(200, b"audio"))
        self.preview._discover_models = AsyncMock(return_value=[])
        payload = {"tts_provider_id": "A"}
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
            async with self.syn.speech_slot():
                task = asyncio.create_task(self.preview._test_connection())
                await asyncio.wait_for(self._wait_until(lambda: len(self.syn._slots[("host", "A")]) == 2), 1)
                self.http.request.assert_not_called()
            self.assertTrue((await task)["ok"])

    async def test_missing_model_fails_before_translation(self):
        self.preview._translate_for_preview = AsyncMock()
        result = await self.preview._preview_voice(
            {"custom_tts_id": "deleted", "text": "好", "voice_language": "日语"}
        )
        self.assertEqual(result[1], 400)
        self.preview._translate_for_preview.assert_not_called()

    async def test_download_retry_never_resynthesizes_or_forwards_key(self):
        self.http.request = AsyncMock(
            side_effect=[
                (200, b'{"data":{"audio":"https://cdn.invalid/audio"}}'),
                network.HTTPStatusError(503),
                (200, b"download"),
            ]
        )
        data, _ = await self.syn.render_audio(dict(MODEL, protocol="minimax"), "好", max_retries=2)
        self.assertEqual(data, b"download")
        post, first, second = self.http.request.await_args_list
        self.assertTrue(post.kwargs["data"])
        self.assertIn("Authorization", post.kwargs["headers"])
        for call in (first, second):
            self.assertEqual(call.args[0], "https://cdn.invalid/audio")
            self.assertIsNone(call.kwargs["data"])
            self.assertEqual(set(call.kwargs["headers"]), {"User-Agent"})

    async def test_only_transient_failures_retry_and_stay_within_budget(self):
        for status, retries, budget, expected in (
            (503, 0, 15, 1),
            (503, 2, 30, 3),
            (401, 2, 30, 1),
            (503, 2, 1, 1),
        ):
            with self.subTest(status=status, retries=retries, budget=budget):
                self.http.request = AsyncMock(side_effect=network.HTTPStatusError(status))
                with self.assertRaises(network.HTTPStatusError):
                    await self.syn.render_audio(MODEL, "好", max_retries=retries, total_timeout=budget)
                self.assertEqual(self.http.request.await_count, expected)
        self.assertEqual(list(self.folder.iterdir()), [])

    async def test_invalid_audio_is_never_delivered_or_retried(self):
        for data in (b"", b'{"error":"secret"}', b"<html>", b"RIFF1234WAVE"):
            self.http.request = AsyncMock(return_value=(200, data))
            with self.assertRaises(RuntimeError):
                await self.syn.synthesize_with_custom_tts(MODEL, "好", max_retries=2)
            self.http.request.assert_awaited_once()
        self.assertEqual(list(self.folder.iterdir()), [])

    async def test_both_transports_reject_redirect_and_hide_error_body(self):
        @asynccontextmanager
        async def request(*args, **kwargs):
            self.assertFalse(kwargs["allow_redirects"])
            yield NS(status=302)

        response = urllib.error.HTTPError("https://example.invalid", 302, "secret", {}, io.BytesIO(b"secret"))
        with patch.object(self.http, "open_urllib", side_effect=response):
            for session in (NS(request=request), None):
                if session and network.aiohttp is None:
                    continue
                with patch.object(self.http, "get_http_session", return_value=session):
                    with self.assertRaises(network.HTTPStatusError) as error:
                        await self.syn.render_audio(MODEL, "好", max_retries=2)
                    self.assertEqual(error.exception.status, 302)
                    self.assertNotIn("secret", str(error.exception))

    async def test_fallback_stops_retrying_after_cancellation(self):
        started, release = threading.Event(), threading.Event()

        def slow(*args, **kwargs):
            started.set()
            release.wait(2)
            raise TimeoutError()

        with (
            patch.object(self.http, "get_http_session", return_value=None),
            patch.object(self.http, "open_urllib", side_effect=slow) as calls,
        ):
            task = asyncio.create_task(self.syn.synthesize_with_custom_tts(MODEL, "好", max_retries=2))
            self.assertTrue(await asyncio.to_thread(started.wait, 1))
            task.cancel()
            release.set()
            with self.assertRaises(asyncio.CancelledError):
                await task
            calls.assert_called_once()
        self.assertEqual(list(self.folder.iterdir()), [])

    async def test_bounded_transfer(self):
        async def chunks(size):
            yield b"123"
            yield b"4"

        response = NS(content=NS(iter_chunked=chunks))
        for limit in (3, 4):
            if limit == 3:
                with self.assertRaises(RuntimeError):
                    self.http.read_urllib_bytes_limited(io.BytesIO(b"1234"), limit)
                with self.assertRaises(RuntimeError):
                    await self.http.read_aiohttp_bytes_limited(response, limit)
            else:
                self.assertEqual(self.http.read_urllib_bytes_limited(io.BytesIO(b"1234"), limit), b"1234")
                self.assertEqual(await self.http.read_aiohttp_bytes_limited(response, limit), b"1234")

    @staticmethod
    async def _wait_until(predicate):
        while not predicate():
            await asyncio.sleep(0.001)

    async def test_cancelled_write_discards_late_file(self):
        started, release = threading.Event(), threading.Event()
        write = self.files.write_temp_audio_sync
        produced = []

        def slow(*args):
            started.set()
            release.wait(2)
            produced.append(Path(write(*args)))
            return str(produced[0])

        self.http.request = AsyncMock(return_value=(200, b"audio"))
        with patch.object(self.files, "write_temp_audio_sync", side_effect=slow):
            task = asyncio.create_task(self.syn.synthesize_with_custom_tts(MODEL, "好"))
            self.assertTrue(await asyncio.to_thread(started.wait, 1))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            release.set()
            await asyncio.wait_for(self._wait_until(lambda: produced and not produced[0].exists()), 1)

    async def test_timers_free_context_and_clean_only_owned_files(self):
        self.http.request = AsyncMock(return_value=(200, b"audio"))
        path = Path(await self.syn.synthesize_with_custom_tts(dict(MODEL, format="opus"), "好"))
        self.assertEqual(path.suffix, ".opus")
        foreign = path.with_name("other.opus")
        foreign.write_bytes(b"keep")
        link = path.with_name("btts_alias.opus")
        link.symlink_to(foreign)
        self.files.schedule_cache_cleanup(str(link))
        self.files.schedule_cache_cleanup(str(foreign))
        extra = ContextVar("request")
        event = MagicMock()
        weak = weakref.ref(event)
        token = extra.set(event)
        self.files.schedule_cache_cleanup(str(path), 600)
        extra.reset(token)
        del event
        gc.collect()
        self.assertIsNone(weak())
        self.files.schedule_cache_cleanup(str(path), 0)
        await asyncio.wait_for(self._wait_until(lambda: not path.exists()), 1)
        await self.files.close()
        self.assertTrue(link.is_symlink())
        self.assertEqual(foreign.read_bytes(), b"keep")

    async def test_invalid_protocol_does_not_contact_another_service(self):
        self.http.request = AsyncMock()
        payload = {"custom_tts_model": dict(MODEL, protocol="unknown"), "text": "好"}
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
            self.assertEqual((await self.preview.api_preview_tts())[1], 400)
            self.assertEqual((await self.preview.api_ping_custom_tts())[1], 400)
        self.http.request.assert_not_called()

    async def test_service_errors_never_echo_raw_response(self):
        replies = {
            "minimax": b'{"base_resp":{"status_code": 1004, "status_msg":"secret"}}',
            "gemini": b'{"error":{"message":"secret","code":403}}',
            "volcengine": b'{"code":"secret","message":"secret"}',
            "dashscope": b'{"code":"secret","message":"secret"}',
            "mimo": b"secret",
        }
        for protocol, raw in replies.items():
            with self.subTest(protocol=protocol):
                self.http.request = AsyncMock(return_value=(200, raw))
                with self.assertRaises((ValueError, RuntimeError)) as error:
                    await self.syn.render_audio(dict(MODEL, protocol=protocol), "好", max_retries=2)
                self.assertNotIn("secret", str(error.exception))
                self.http.request.assert_awaited_once()

    async def test_temporary_reference_is_removed_on_provider_failure(self):
        clip = speech.pcm16_to_wav_bytes(b"1234")
        key = self.library.execute({"action": "upload", "audio": base64.b64encode(clip).decode()})["id"]
        model = {"protocol": "gpt_sovits", "base_url": "http://127.0.0.1:9880", "sample_id": key}
        self.http.request = AsyncMock(side_effect=TimeoutError())
        with self.assertRaises(TimeoutError):
            await self.syn.render_audio(model, "好")
        path = Path(json.loads(self.http.request.await_args.kwargs["data"])["ref_audio_path"])
        self.assertFalse(path.exists())
        self.assertEqual(self.library.read_clip(key)[2], clip)

    def test_stale_cleanup_preserves_neighboring_files(self):
        expired = Path(self.files.write_temp_audio_sync(b"old", "opus"))
        fresh = Path(self.files.write_temp_audio_sync(b"new", "mp3"))
        unrelated = self.folder / "external.mp3"
        unrelated.write_bytes(b"keep")
        link = self.folder / "btts_link.mp3"
        link.symlink_to(unrelated)
        for path in (expired, unrelated):
            os.utime(path, (1, 1))
        self.assertEqual(self.files._cleanup_stale_audio_cache_sync(), 1)
        self.assertFalse(expired.exists())
        self.assertTrue(link.is_symlink() and fresh.exists() and unrelated.exists())

    async def test_reference_reader_sees_changes_without_reloading(self):
        clip = speech.pcm16_to_wav_bytes(b"1234")
        key = self.library.execute(
            {"action": "upload", "name": "a", "audio": base64.b64encode(clip).decode()}
        )["id"]
        self.assertEqual(self.library.read_clip(key), ("a", "audio/wav", clip))
        self.library.execute({"action": "rename", "id": key, "name": "b"})
        self.assertEqual(self.library.read_clip(key)[0], "b")
        self.library.execute({"action": "delete", "id": key})
        with self.assertRaisesRegex(ValueError, "不存在"):
            self.library.read_clip(key)

    async def test_formats_for_all_registered_services(self):
        wav = speech.pcm16_to_wav_bytes(b"1234")
        replies = {
            "mimo": b'{"choices":[{"message":{"audio":{"data":"MTIzNA=="}}}]}',
            "minimax": b'{"data":{"audio":"31323334"}}',
            "gemini": b'{"candidates":[{"content":{"parts":[{"inlineData":{"data":"MTIzNA=="}}]}}]}',
            "volcengine": b'{"code":0,"data":"MTIzNA=="}',
            "dashscope": b'{"output":{"audio":{"data":"MTIzNA=="}}}',
        }
        for protocol in providers.AUDIO_PROFILES:
            with self.subTest(protocol=protocol):
                cfg = dict(MODEL, protocol=protocol, voice_id="test")
                self.http.request = AsyncMock(return_value=(200, replies.get(protocol, wav)))
                with patch.object(
                    speech.codec("edge_tts"), "synthesize_local", AsyncMock(return_value=(wav, "mp3"))
                ):
                    data, extension = await self.syn.render_audio(cfg, "你好")
                self.assertTrue(data.endswith(b"1234"))
                self.assertIn("." + extension, preview.AUDIO_MIME_MAP)
                self.assertEqual(self.http.request.await_count, int(protocol != "edge_tts"))
