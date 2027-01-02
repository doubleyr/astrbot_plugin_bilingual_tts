"""Offline audio regression tests. No AstrBot installation, service keys or external network."""

import asyncio
import base64
import gc
import importlib
import json
import os
import socket
import sqlite3
import sys
import tempfile
import threading
import unittest
import weakref
from collections import Counter
from contextlib import asynccontextmanager
from contextvars import ContextVar
from itertools import product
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
                "core.cloning",
            )
        )


speech, network, preview, providers, runtime, cloning = load_audio()
MODEL = {"id": "voice", "protocol": "openai", "model": "custom-tts", "base_url": "https://example.invalid", "api_key": "secret"}
MP3 = b"\xff\xfb\x90\x64" + bytes(413)
REALTIME = dict(MODEL, model="gpt-realtime-2.1-mini")
PCM = b"\x01\x00\x02\x00"
WAV = providers.common.pcm16_to_wav_bytes(PCM)
# Short, decodable 24 kHz silent recordings from FFmpeg anullsrc. Keep
# just one frame for AAC/FLAC and one complete audio page for Opus.
AAC = bytes.fromhex("fff15840017ffc01182007")
FLAC = bytes.fromhex(
    "664c6143800000220900090000000000121505dc00f00000000000000000000000000000000000000000"
    "fff8470800b2000000cb52"
)
OPUS = base64.b64decode(
    "T2dnUwACAAAAAAAAAAAaWQcCAAAAACE9AVQBE09wdXNIZWFkAQE4AcBdAAAAAABPZ2dTAAAAAAAAAAAAABpZBwIB"
    "AAAAlNYjKAE9T3B1c1RhZ3MMAAAATGF2ZjYxLjcuMTAzAQAAAB0AAABlbmNvZGVyPUxhdmM2MS4xOS4xMDEgbGli"
    "b3B1c09nZ1MABPgiAAAAAAAAGlkHAgIAAADhBne4CgMDAwMDAwMDAwPY//7Y//7Y//7Y//7Y//7Y//7Y//7Y//7Y//7Y//4="
)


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
            catalog=self.catalog,
            plans=self.plans,
            http=self.http,
            settings=NS(resolve_saved_key=lambda model: model),
            synthesis=self.syn,
        )
        self.enterContext(patch.object(preview, "json_response", lambda obj: obj))
        self.enterContext(
            patch.object(preview, "error_response", lambda msg, status_code: (msg, status_code))
        )

    def _realtime_socket(self, *events):
        ws = MagicMock()
        ws.send_json, ws.send_str, ws.close = AsyncMock(), AsyncMock(), AsyncMock()
        ws.__aiter__.return_value = [NS(data=json.dumps(item)) for item in events]
        session = NS(ws_connect=AsyncMock(return_value=ws))
        self.enterContext(patch.object(self.http, "get_http_session", return_value=session))
        return ws, session.ws_connect

    async def test_realtime_submits_one_script_and_returns_complete_wav(self):
        ready = {"type": "session.updated"}
        ws, connect = self._realtime_socket(
            {"type": "session.created"}, ready, ready,
            *({"type": "response.output_audio.delta", "delta": base64.b64encode(part).decode()}
              for part in (PCM[:2], PCM[2:])),
            {"type": "response.done", "response": {"status": "completed"}},
        )
        cfg = dict(REALTIME, base_url="https://relay.invalid/openai", proxy="http://proxy.invalid:1234",
                   voice_id="voice_custom", speed=1.9)
        script = "请照读这句话？"
        # A peer that never acknowledges close must not discard a completed response.
        ws.close.side_effect = asyncio.Event().wait
        self.assertEqual(await self.syn.render_audio(cfg, script, total_timeout=0.1), (WAV, "wav"))
        connect.assert_awaited_once()
        self.assertEqual(connect.await_args.args, ("https://relay.invalid/openai/v1/realtime?model=gpt-realtime-2.1-mini",))
        self.assertEqual(connect.await_args.kwargs["proxy"], cfg["proxy"])
        headers = connect.await_args.kwargs["headers"]
        self.assertEqual(headers["Authorization"], "Bearer secret")
        self.assertNotIn("Content-Type", headers)
        ws.send_json.assert_awaited_once()
        update = ws.send_json.await_args.args[0]
        self.assertEqual(update["type"], "session.update")
        self.assertEqual(update["session"]["audio"]["output"], {
            "format": {"type": "audio/pcm", "rate": 24000}, "speed": 1.5, "voice": {"id": "voice_custom"},
        })
        ws.send_str.assert_awaited_once()
        event = json.loads(ws.send_str.await_args.args[0])
        self.assertEqual(event["type"], "response.create")
        self.assertNotIn(script, event["response"]["instructions"])
        self.assertEqual(event["response"]["input"][0]["content"], [{"type": "input_text", "text": script}])
        ws.close.assert_awaited_once()

    async def test_realtime_never_delivers_partial_audio_or_retries(self):
        chunk = {"type": "response.output_audio.delta", "delta": base64.b64encode(PCM).decode()}
        done = {"type": "response.done", "response": {"status": "completed"}}
        for events in (
            [chunk], [done], [chunk, dict(done, response={"status": "incomplete"})],
            [chunk, dict(done, response={"status": "completed", "audio": {"output": {"format": "mp3"}}})],
            [dict(chunk, delta="%%%")], [chunk, {"type": "error", "error": {"message": "secret"}}],
        ):
            with self.subTest(events=events):
                ws, connect = self._realtime_socket({"type": "session.updated"}, *events)
                with self.assertRaises(RuntimeError) as caught:
                    await self.syn.render_audio(REALTIME, "你好")
                self.assertNotIn("secret", str(caught.exception))
                connect.assert_awaited_once()
                ws.send_str.assert_awaited_once()
                ws.close.assert_awaited_once()

    async def test_realtime_rechecks_access_before_handshake_and_before_text(self):
        started, release, _, sent = self._hold_connection()
        revoked = False

        async def check():
            if revoked:
                raise RuntimeError("权限已变更")

        task = asyncio.create_task(self.syn.render_audio(REALTIME, "你好", check_service=check))
        await asyncio.wait_for(started.wait(), 1)
        revoked = True
        release.set()
        with self.assertRaisesRegex(RuntimeError, "权限已变更"):
            await task
        self.assertEqual(sent, b"")
        ws, _ = self._realtime_socket({"type": "session.updated"})
        revoked = False

        async def revoke(_):
            nonlocal revoked
            revoked = True

        ws.send_json.side_effect = revoke
        with self.assertRaisesRegex(RuntimeError, "权限已变更"):
            await self.syn.render_audio(REALTIME, "你好", check_service=check)
        ws.send_str.assert_not_awaited()
        ws.close.assert_awaited_once()

    async def test_realtime_timeout_and_redirect_do_not_resubmit(self):
        ws, connect = self._realtime_socket({"type": "session.updated"})

        async def stall(_):
            await asyncio.Event().wait()

        ws.send_str.side_effect = stall
        with self.assertRaises(TimeoutError):
            await self.syn.render_audio(REALTIME, "你好", total_timeout=0.05)
        connect.assert_awaited_once()
        ws.send_str.assert_awaited_once()
        ws.close.assert_awaited_once()
        response = NS(status=302, close=MagicMock())

        async def redirect(*args, **kwargs):
            await network._reject_socket_redirect(None, None, NS(response=response))

        connect.side_effect = redirect
        with self.assertRaisesRegex(network.HTTPStatusError, "HTTP 302"):
            await self.syn.render_audio(REALTIME, "你好")
        response.close.assert_called_once()
        self.assertEqual(connect.await_count, 2)
        self.assertIsNone(network._handshake.get())

    def test_only_realtime_and_third_party_models_can_synthesize(self):
        prepare = self.syn._prepare_custom_tts_request
        for model in ("tts-1", "tts-1-hd", "gpt-4o-mini-tts", "gpt-4o-mini-tts-2025-03-20", "gpt-4o-mini-tts-2025-12-15"):
            with self.assertRaisesRegex(ValueError, "模型已移除"):
                prepare(dict(MODEL, model=model), "你好")
        custom = prepare(MODEL, "你好")
        self.assertEqual(json.loads(custom.encoded.payload)["model"], "custom-tts")
        self.assertEqual(custom.request.endpoint, "https://example.invalid/v1/audio/speech")
        cfg = self._host()
        cfg.pop("model")
        host = self.catalog.connected_provider("A")
        for service in (self.catalog.connection_request(host, {}), dict(MODEL, model="")):
            req = prepare(service, "你好")
            self.assertEqual(req.encoded.url, "wss://example.invalid/v1/realtime?model=gpt-realtime-2.1-mini")
            self.assertEqual(req.request.format, "wav")

    def test_fish_blank_models_always_send_free_tier_and_preserve_explicit_tiers(self):
        cfg = self._host()
        cfg.update(type="fishaudio_tts_api", model="")
        host = self.catalog.connected_provider("A")
        self.assertEqual(self.catalog.connection_request(host, {})["model"], "s3-pro-free")
        for model in ("", " ", "s1", "s3-pro", "s3-pro-free", "s2.1-pro-free"):
            selected = model.strip() or "s3-pro-free"
            service = dict(MODEL, protocol="fish_audio", model=model, speed=1.3, volume=4)
            req = self.syn._prepare_custom_tts_request(service, "你好")
            self.assertEqual(req.headers["model"], selected)
            self.assertEqual(json.loads(req.encoded.payload)["prosody"], {
                "speed": 1 if selected.endswith("-free") else 1.3, "volume": 0 if selected.endswith("-free") else 4,
            })

    def test_cosyvoice_profile_and_encoder_agree_without_rewriting_ids(self):
        canonical = "FunAudioLLM/CosyVoice2-0.5B"
        voice = canonical + ":alex"
        audio = base64.b64encode(WAV).decode()
        clip = self.library.execute({"action": "upload", "audio": audio})["id"]
        for model in (canonical, canonical.lower(), " " + canonical.upper() + " "):
            with self.subTest(model=model):
                self.assertEqual(providers.effective_profile("openai", model)["cloning"], "instant")
                req = self.syn._prepare_custom_tts_request(dict(MODEL, model=model, voice_id=voice), "你好")
                payload = json.loads(req.encoded.payload)
                self.assertEqual((payload["model"], payload["voice"]), (model.strip(), voice))
                sample = dict(MODEL, model=model, sample_id=clip, sample_text="原文")
                payload = json.loads(self.syn._prepare_custom_tts_request(sample, "你好").encoded.payload)
                self.assertEqual(payload["references"], [{"audio": "data:audio/wav;base64," + audio, "text": "原文"}])
                self.assertNotIn("voice", payload)
        for model in (canonical + "-other", "my/" + canonical, canonical.replace(".", "x"), "custom-tts"):
            with self.subTest(model=model):
                self.assertEqual(providers.effective_profile("openai", model)["cloning"], "cloud")
                with self.assertRaisesRegex(ValueError, "参考音频"):
                    self.syn._prepare_custom_tts_request(dict(MODEL, model=model, sample_id=clip, sample_text="原文"), "好")

    def test_preview_volume_scale_matches_every_slider_step_on_the_wire(self):
        # Convert each protocol's encoded gain to its smallest integer unit.
        def edge_gain(request):
            percent = providers.edge_tts.format_prosody(request.request)[1]
            return 100 + int(percent.removesuffix("%"))

        def body(request):
            return json.loads(request.encoded.payload)

        for protocol, low, high, gain in (
            ("dashscope", -20, 6, lambda r: body(r)["input"]["volume"]),
            ("volcengine", -6, 6, lambda r: body(r)["req_params"]["audio_params"]["loudness_ratio"] * 100),
            ("stepfun", -20, 6, lambda r: body(r)["volume"] * 100),
            ("edge_tts", -20, 6, edge_gain),
            ("minimax", -20, 20, lambda r: body(r)["voice_setting"]["vol"] * 100),
        ):
            with self.subTest(protocol=protocol):
                profile = providers.effective_profile(protocol)
                self.assertEqual(providers.volume_bounds(profile), (low, high))
                for step in range(-200, 201):
                    cfg = dict(MODEL, protocol=protocol, volume=step / 10)
                    request = self.syn._prepare_custom_tts_request(cfg, "你好")
                    db = max(low, min(high, cfg["volume"]))
                    self.assertEqual(request.request.volume, db)
                    self.assertAlmostEqual(gain(request), round(profile["volume_scale"] * 10 ** (db / 20)))
        for protocol in ("fish_audio", "azure"):
            profile = providers.effective_profile(protocol)
            self.assertNotIn("volume_scale", profile)
            self.assertEqual(providers.volume_bounds(profile), (-20, 20))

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

    async def test_busy_service_leaves_room_for_another_and_close_releases_counts(self):
        queue = runtime.DeliveryQueue(Counter())
        self.addAsyncCleanup(queue.close)
        blocked, delivered = asyncio.Event(), asyncio.Event()

        async def slow(_):
            await blocked.wait()

        async def fast(_):
            delivered.set()

        for i in range(65):
            queue.submit(i // 2, slow, NS(), service="A")
        self.assertEqual(queue.services["A"], 64)
        self.assertEqual(queue.counts["busy"], 1)
        queue.submit("other", fast, NS(), service="B")
        await asyncio.wait_for(delivered.wait(), 1)
        await queue.close()
        self.assertFalse(queue.services)

    def test_opus_rejects_custom_rates_when_the_service_selects_the_rate(self):
        for protocol in ("fish_audio", "elevenlabs"):
            with self.subTest(protocol=protocol):
                model = dict(MODEL, protocol=protocol, format="opus")
                prepared = self.syn._prepare_custom_tts_request(model, "好")
                self.assertEqual(prepared.request.sample_rate, 0)
                with self.assertRaisesRegex(ValueError, "采样率"):
                    self.syn._prepare_custom_tts_request(dict(model, sample_rate=24000), "好")

    async def test_inline_pcm_keeps_the_requested_sample_rate(self):
        data = {"data": base64.b64encode(PCM).decode()}
        expected = providers.common.pcm16_to_wav_bytes(PCM, 16000)
        for protocol, path, response in (
            ("elevenlabs", "", PCM),
            ("dashscope", "", json.dumps({"output": {"audio": data}}).encode()),
            ("volcengine", "/api/v1/tts", json.dumps(data).encode()),
            ("volcengine", "", b"data: " + json.dumps(data).encode()),
        ):
            with self.subTest(protocol=protocol, path=path):
                model = dict(
                    MODEL, protocol=protocol, base_url=MODEL["base_url"] + path, format="pcm16", sample_rate=16000
                )
                self.http.request = AsyncMock(return_value=(200, response))
                self.assertEqual(await self.syn.render_audio(model, "好"), (expected, "wav"))

    async def test_stepfun_download_wraps_pcm_once(self):
        model = dict(MODEL, protocol="stepfun", format="pcm16", sample_rate=24000, extra={"timestamp": True})
        for body in (PCM, WAV):
            self.http.request = AsyncMock(
                side_effect=[
                    (200, b'{"data":{"url":"https://cdn.invalid/audio"}}'),
                    (200, body),
                ]
            )
            self.assertEqual(await self.syn.render_audio(model, "好"), (WAV, "wav"))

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
                with self.assertRaises(speech.SpeechQueueError) as error:
                    async with self.syn.speech_slot(queued=queued):
                        self.fail()
                self.assertEqual(error.exception.status, "expired")
        self.assertFalse(self.syn._slots)

    async def test_preview_and_ping_do_not_write_output_files(self):
        self.http.request = AsyncMock(side_effect=[(200, MP3), (200, b'{"data":["custom-tts"]}')])
        payload = {"custom_tts_model": MODEL, "voice_options": {}, "text": "你好"}
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
            self.assertEqual(
                await self.preview.api_preview_tts(),
                {
                    "text_used": "你好",
                    "audio_base64": base64.b64encode(MP3).decode(),
                    "mime": "audio/mpeg",
                },
            )
            result = await self.preview.api_catalog()
            self.assertTrue(result["ok"])
            self.assertEqual((result["scope"], result["models"]), ("models", ["custom-tts"]))
        self.assertEqual(list(self.folder.iterdir()), [])
        self.assertIsNone(self.http.request.await_args.kwargs["data"])
        self.assertEqual(self.http.request.await_count, 2)

    async def test_connection_filters_credentials_and_bounds_directory_size(self):
        rows = [{"id": name} for name in ("custom-tts", "tts-1", "gpt-4o-mini-tts-2025-12-15", "secret")]
        self.http.request = AsyncMock(return_value=(200, json.dumps({"data": rows}).encode()))
        payload = {"custom_tts_model": MODEL}
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
            result = await self.preview.api_catalog()
            self.assertEqual(result["models"], ["custom-tts"])
            self.http.request.assert_awaited_once()
            self.assertEqual(self.http.request.await_args.kwargs["max_bytes"], 2 * 1024 * 1024)

    async def test_host_ping_uses_chat_limit(self):
        self.http.request = AsyncMock(return_value=(200, b'{"data":[{"id":"custom-tts"}]}'))
        payload = {"tts_provider_id": "A"}
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
            async with self.syn.speech_slot():
                task = asyncio.create_task(self.preview._test_connection())
                await asyncio.wait_for(self._wait_until(lambda: len(self.syn._slots[("host", "A")]) == 2), 1)
                self.http.request.assert_not_called()
            self.assertTrue((await task)["ok"])

    async def _probe(self, **cfg):
        request = {"custom_tts_model": dict(MODEL, **cfg), "text": "不应提交", "sample_id": "a" * 32}
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=request))):
            return await self.preview.api_catalog()

    def _assert_reachable(self, result):
        self.assertTrue(result["ok"])
        self.assertEqual((result["scope"], result["models"]), ("reachable", []))
        self.assertGreaterEqual(result["latency_ms"], 0)
        self.assertRegex(result["detail"], r"^连接成功，未获取目录。\S")
        self.assertNotIn("secret", str(result))

    async def test_read_only_catalog_probes_never_send_text_audio_or_generate_speech(self):
        self.syn.render_audio = AsyncMock()
        models = b'{"data":[{"id":"tts-A"},{"id":"Bearer secret"}]}'
        voices = b'[{"ShortName":"zh-CN-Test"}]'
        for protocol, path, auth, response, scope in (
            ("openai", "/v1/models", "Authorization", models, "models"),
            ("stepfun", "/v1/models", "Authorization", models, "models"),
            ("deepseek", "/v1/models", "Authorization", models, "models"),
            ("mimo", "/v1/models", "api-key", models, "models"),
            ("elevenlabs", "/v1/models", "xi-api-key", b'[{"model_id":"tts-A"}]', "models"),
            ("gemini", "/v1beta/models", "x-goog-api-key",
             b'{"models":[{"name":"models/tts-A"},{"name":"models/chat"}]}', "models"),
            ("fish_audio", "/model?self=true&page_size=1", "Authorization", b'{"items":[{"id":"a"}]}', "voices"),
            ("azure", "/cognitiveservices/voices/list", "Ocp-Apim-Subscription-Key", voices, "voices"),
            ("edge_tts", "/voices/list?", None, voices, "voices"),
        ):
            with self.subTest(protocol=protocol):
                self.http.request = AsyncMock(return_value=(200, response))
                result = await self._probe(protocol=protocol)
                self.assertTrue(result["ok"])
                self.assertEqual(result["scope"], scope)
                self.assertEqual(result["models"], ["tts-A"] if scope == "models" else [])
                self.assertTrue(result["detail"].startswith("连接成功，已获取目录。"))
                self.assertNotIn("secret", str(result))
                self.http.request.assert_awaited_once()
                call = self.http.request.await_args
                self.assertIsNone(call.kwargs["data"])
                self.assertTrue(call.kwargs["before_send"])
                if auth:
                    self.assertEqual(call.args[0], MODEL["base_url"] + path)
                    self.assertIn("secret", call.kwargs["headers"][auth])
                else:
                    self.assertIn(path, call.args[0])
                    self.assertNotIn("secret", str(call))
        self.syn.render_audio.assert_not_called()

    async def test_no_catalog_checks_the_service_origin_without_credentials_or_speech(self):
        self.syn.render_audio = AsyncMock()
        proxy = "http://proxy.invalid:1234"
        origin = MODEL["base_url"] + "/"
        for cfg, expected in (
            ({"protocol": "volcengine"}, origin), ({"protocol": "dashscope"}, origin),
            ({"protocol": "minimax", "api_key": ""}, origin),
            ({"protocol": "minimax", "base_url": origin + "v1/t2a_v2?group=secret"}, origin),
            ({"protocol": "gpt_sovits", "base_url": "http://127.0.0.1:9880/tts"}, "http://127.0.0.1:9880/"),
        ):
            with self.subTest(cfg=cfg):
                self.http.request = AsyncMock(return_value=(200, b""))
                self._assert_reachable(await self._probe(**cfg, proxy=proxy))
                self.http.request.assert_awaited_once()
                call = self.http.request.await_args
                self.assertEqual(call.args[0], expected)
                self.assertTrue(call.kwargs["head_only"])
                self.assertEqual(call.kwargs["headers"], {})
                self.assertIsNone(call.kwargs.get("data"))
                self.assertEqual(call.kwargs["proxy"], proxy)
                self.assertTrue(call.kwargs["before_send"])
        self.syn.render_audio.assert_not_called()

    async def _check_proxy_auth_failure(self, protocol, method):
        proxy = "http://proxy.invalid:1234"
        calls = []

        @asynccontextmanager
        async def request(verb, url, **kwargs):
            calls.append((verb, kwargs["proxy"]))
            yield NS(status=407)

        self.http.get_http_session = lambda: NS(request=request)
        self.syn.render_audio = AsyncMock()
        result = await self._probe(protocol=protocol, base_url="http://example.invalid", proxy=proxy)
        self.assertEqual(result, ("代理认证失败，请检查代理账号和密码。", 502))
        self.assertEqual(calls, [(method, proxy)])
        self.syn.render_audio.assert_not_called()

    async def test_proxy_auth_failure_during_catalog_lookup(self):
        await self._check_proxy_auth_failure("openai", "GET")

    async def test_proxy_auth_failure_without_catalog(self):
        await self._check_proxy_auth_failure("gpt_sovits", "HEAD")

    async def test_catalog_http_responses_prove_reachability_without_a_second_request(self):
        self.syn.render_audio = AsyncMock()
        for code, reason in (
            (302, "最终接口地址"), (401, "密钥"), (403, "权限"), (404, "地址"),
            (405, "接口"), (429, "受限"), (503, "服务"),
        ):
            with self.subTest(code=code):
                self.http.request = AsyncMock(side_effect=network.HTTPStatusError(code))
                result = await self._probe()
                self._assert_reachable(result)
                self.assertIn(reason, result["detail"])
                self.assertIn(f"HTTP {code}", result["detail"])
                self.http.request.assert_awaited_once()
        self.syn.render_audio.assert_not_called()

    async def test_invalid_and_empty_catalogs_never_echo_the_body_or_trigger_speech(self):
        self.syn.render_audio = AsyncMock()
        for protocol, raw in (
            ("openai", b'{"data":[{"error":"secret"}]}'), ("openai", b'{"data":[]}'),
            ("openai", b'{"error":{"message":"secret"}}'), ("openai", b"secret"), ("openai", MP3),
            ("fish_audio", b'{"items":[]}'), ("azure", b"[]"),
            ("minimax", b'{"base_resp":{"status_code":0},"system_voice":[]}'),
        ):
            with self.subTest(protocol=protocol, raw=raw[:50]):
                self.http.request = AsyncMock(return_value=(200, raw))
                self._assert_reachable(await self._probe(protocol=protocol))
                self.http.request.assert_awaited_once()
        self.syn.render_audio.assert_not_called()

    async def test_unreachable_service_fails_with_or_without_a_catalog(self):
        self.syn.render_audio = AsyncMock()
        for protocol in ("openai", "gpt_sovits"):
            for error, reason in ((TimeoutError(), "超时"), (ConnectionError("secret"), "网络")):
                with self.subTest(protocol=protocol, error=error):
                    self.http.request = AsyncMock(side_effect=error)
                    message, code = await self._probe(protocol=protocol)
                    self.assertGreaterEqual(code, 400)
                    self.assertIn(reason, message)
                    self.assertNotIn("secret", message)
                    self.http.request.assert_awaited_once()
        self.syn.render_audio.assert_not_called()
        self.assertFalse(self.syn._slots)

    async def test_connection_errors_explain_the_cause_without_exposing_the_service_url(self):
        for error, reason in (
            (socket.gaierror(1, "secret"), "域名"),
            (ConnectionRefusedError(1, "secret"), "拒绝连接"),
        ):
            with self.subTest(reason=reason):
                session = MagicMock()
                session.request.side_effect = network.aiohttp.ClientConnectorError(None, error)
                self.http.get_http_session = lambda: session
                message, code = await self._probe(protocol="gpt_sovits")
                self.assertEqual(code, 502)
                self.assertIn(reason, message)
                self.assertNotIn("secret", message)
                session.request.assert_called_once()

    async def test_host_catalog_uses_only_the_registered_endpoint_proxy_and_key(self):
        cfg = self._host()
        body = dict(tts_provider_id="A", custom_tts_model=dict(
            MODEL, base_url="https://other.invalid", protocol="minimax", api_key="client",
        ))
        self.http.request = AsyncMock(return_value=(200, b'{"data":[{"id":"custom-tts"}]}'))
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=body))):
            result = await self.preview.api_catalog()
        self.assertEqual(result["scope"], "models")
        call = self.http.request.await_args
        self.assertEqual(call.args[0], cfg["api_base"] + "/models")
        self.assertEqual(call.kwargs["proxy"], cfg["proxy"])
        self.assertEqual(call.kwargs["headers"]["Authorization"], "Bearer " + cfg["api_key"])
        self.assertIsNone(call.kwargs["data"])
        self.assertNotIn("secret", str(result))

    async def test_host_probe_does_not_report_a_stale_or_replaced_connection(self):
        cfg = self._host()
        request = NS(json=AsyncMock(return_value={"tts_provider_id": "A"}))
        self.http.request = AsyncMock()
        with patch.object(preview, "web_request", request):
            async with self.syn.speech_slot():
                work = asyncio.create_task(self.preview.api_catalog())
                await asyncio.wait_for(self._wait_until(lambda: len(self.syn._slots[("host", "A")]) == 2), 1)
                cfg["api_key"] = "rotated"
            self.assertIn("停用或变更", (await work)[0])
            self.http.request.assert_not_called()

            async def respond(*args, **kwargs):
                cfg["enable"] = False
                if failure:
                    raise network.HTTPStatusError(404)
                return 200, b'{"data":[{"id":"custom-tts"}]}'

            self.http.request.side_effect = respond
            for failure in (False, True):
                cfg["enable"] = True
                self.assertIn("停用或变更", (await self.preview.api_catalog())[0])
            self.assertEqual(self.http.request.await_count, 2)

    def _host(self):
        cfg = dict(id="A", type="openai_tts_api", api_base="https://example.invalid/v1",
                   api_key="secret", model="custom-tts", proxy="http://proxy.invalid:1234")
        self.catalog = speech.ProviderCatalog(context=NS(get_all_tts_providers=lambda: [NS(provider_config=cfg)]))
        self.preview.catalog = self.syn.catalog = self.catalog
        return cfg

    def test_hosted_model_and_proxy_follow_astrbot_unless_model_overridden(self):
        cfg = self._host()
        provider = self.catalog.connected_provider("A")
        listed = self.catalog.list_tts_providers()[0]
        self.assertEqual(listed["model"], "custom-tts")
        self.assertNotIn("api_key", listed)
        self.assertNotIn("proxy", listed)
        model = self.catalog.connection_request(provider, self.plans.voice)
        self.assertEqual((model["model"], model["proxy"]), ("custom-tts", cfg["proxy"]))
        self.assertEqual(self.catalog.connection_request(provider, {"model_id": "custom-tts-hd"})["model"], "custom-tts-hd")
        key = self.catalog.provider_identity(provider)
        cfg["name"] = "新名字"
        self.assertEqual(self.catalog.provider_identity(provider), key)
        cfg["api_key"] = "rotated"
        self.assertNotEqual(self.catalog.provider_identity(provider), key)
        cfg.update(type="gemini_tts", gemini_tts_model="gemini-2.5-pro-preview-tts")
        self.assertEqual(self.catalog.connection_request(provider, {})["model"], cfg["gemini_tts_model"])
        edge = NS(provider_config={"id": "free", "type": "edge_tts"})
        self.assertEqual(self.catalog.connection_request(edge, {})["protocol"], "edge_tts")

    async def test_ambiguous_preview_cannot_trigger_a_paid_request(self):
        self.http.request = AsyncMock()
        payload = {"custom_tts_model": MODEL, "tts_provider_id": "A", "voice_options": {}, "text": "你好"}
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
            self.assertEqual((await self.preview.api_preview_tts())[1], 400)
        self.http.request.assert_not_awaited()

    async def test_static_voice_settings_only_reach_the_speech_service(self):
        self._host()
        options = dict(speed=1.2, voice_id="Alice")
        hosted = self.catalog.connection_request(self.catalog.connected_provider("A"), options)
        self.assertEqual(hosted["voice_id"], "Alice")
        for model in (dict(MODEL, **options), hosted):
            self.http.request = AsyncMock(return_value=(200, MP3))
            await self.syn.render_audio(model, "你好")
            self.assertEqual(json.loads(self.http.request.await_args.kwargs["data"])["speed"], 1.2)

    def test_direct_and_hosted_pitch_follow_the_effective_model(self):
        host = self._host()
        for model, expected in (("cosyvoice-v3-flash", 12), ("qwen3-tts-flash", 0)):
            host.update(type="dashscope_tts", model=model)
            direct = dict(MODEL, protocol="dashscope", model=model)
            for service in ({"custom_tts_model": direct}, {"tts_provider_id": "A"}):
                cfg, _ = self.preview._preview_model(dict(service, voice_options={"pitch": 99}))
                prepared = self.syn._prepare_custom_tts_request(cfg, "你好")
                self.assertEqual(prepared.request.pitch, expected)

    async def test_hosted_preview_rechecks_service_after_reading_recording(self):
        self.http.request = AsyncMock(return_value=(200, MP3))
        payload = {"tts_provider_id": "A", "text": "好", "voice_options": {"sample_id": "a" * 32}}
        for change in ({"enable": False}, {"api_base": "https://different.invalid"}):
            cfg = self._host()
            cfg.update(type="mimo_tts_api", model="mimo-v2.5-tts")

            def read(*args, **kwargs):
                cfg.update(change)
                return {"mime": "audio/wav", "audio": base64.b64encode(WAV).decode()}

            with patch.object(self.library, "execute", read):
                message, status = await self.preview._preview_voice(payload)
            self.assertEqual(status, 400)
            self.assertIn("停用或变更", message)
        self.http.request.assert_not_called()

    async def test_direct_online_preview_checks_revision_before_resolving_the_saved_key(self):
        model = dict(MODEL, protocol="fish_audio", model="s1", api_key="", has_api_key=True)
        saved = dict(model, api_key="account-B")
        self.plans.get_active_custom_tts_model = lambda _: saved
        self.preview.settings = NS(
            revision=lambda: {"body": "B"}, resolve_saved_key=MagicMock(return_value=saved)
        )
        self.http.request = AsyncMock(return_value=(200, MP3))
        payload = dict(custom_tts_model=model, text="试听", voice_options={"voice_id": "private-A"})
        for revision in ("A", "", None):
            result = await self.preview._preview_voice(dict(payload, config_revision=revision))
            self.assertEqual(result, {"conflict": True})
        self.preview.settings.resolve_saved_key.assert_not_called()
        self.http.request.assert_not_called()

        for voice, guard in (("private-B", {"config_revision": "B"}), ("manual", {})):
            payload["voice_options"]["voice_id"] = voice
            result = await self.preview._preview_voice({**payload, **guard})
            self.assertTrue(result["audio_base64"])
            sent = self.http.request.await_args.kwargs
            self.assertEqual(sent["headers"]["Authorization"], "Bearer account-B")
            self.assertEqual(json.loads(sent["data"])["reference_id"], voice)
        self.assertEqual(self.http.request.await_count, 2)

    async def test_saved_preview_rechecks_connection_after_queue(self):
        self.http.request = AsyncMock(return_value=(200, MP3))
        self.preview.settings.revision = lambda: {"body": "current"}
        service = ("direct", "voice")
        for guard in ({}, {"config_revision": "current"}):
            self.plans.get_active_custom_tts_model = lambda _: dict(MODEL)
            payload = {"custom_tts_model": MODEL, "voice_options": {"voice_id": "A"}, "text": "好", **guard}
            async with self.syn.speech_slot(service=service):
                task = asyncio.create_task(self.preview._preview_voice(payload))
                await asyncio.wait_for(self._wait_until(lambda: len(self.syn._slots[service]) == 2), 1)
                self.plans.get_active_custom_tts_model = lambda _: dict(MODEL, api_key="replaced") if guard else None
            result = await task
            if guard:
                self.assertEqual(result, {"conflict": True})
            else:
                self.assertEqual(result[1], 400)
        self.http.request.assert_not_called()

    async def test_explicit_preview_uses_model_default_format(self):
        b64 = base64.b64encode(WAV).decode()
        for protocol, model, response in (
            ("deepseek", "", WAV),
            ("dashscope", "qwen3-tts-flash", json.dumps({"output": {"audio": {"data": b64}}}).encode()),
            ("gemini", "", b'{"candidates":[{"content":{"parts":[{"inlineData":{"data":"AQACAA=="}}]}}]}'),
        ):
            with self.subTest(protocol=protocol):
                payload = {"custom_tts_model": dict(MODEL, protocol=protocol, model=model), "voice_options": {}, "text": "你好"}
                self.http.request = AsyncMock(return_value=(200, response))
                with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
                    result = await self.preview.api_preview_tts()
                self.assertEqual(result["text_used"], "你好")
                self.assertTrue(result["audio_base64"])
                self.http.request.assert_awaited_once()

    async def test_minimax_catalog_distinguishes_reachable_from_available_voices(self):
        payload = {"custom_tts_model": dict(MODEL, protocol="minimax")}
        self.http.request = AsyncMock(return_value=(200, b'{"error":{"message":"secret"}}'))
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
            self._assert_reachable(await self.preview.api_catalog())
            self.http.request.return_value = (200, b'{"base_resp":{"status_code":0},"system_voice":[{"id":"v"}]}')
            result = await self.preview.api_catalog()
            self.assertTrue(result["ok"])
            self.assertEqual(result["scope"], "voices")
            self.assertTrue(result["detail"].startswith("连接成功，已获取目录。"))
        self.assertEqual(self.http.request.await_count, 2)
        for call in self.http.request.await_args_list:
            self.assertEqual(call.args[0], "https://example.invalid/v1/get_voice")
            self.assertEqual(json.loads(call.kwargs["data"]), {"voice_type": "all"})

    async def test_preview_uses_panel_text_without_chat_cleaning_or_inferred_examples(self):
        self.http.request = AsyncMock(return_value=(200, MP3))
        payload = {"custom_tts_model": MODEL, "voice_options": {"voice_id": "Alice", "speed": 1.3}}
        for text in ("你好", "你好 *微笑* **TTS**", "あ" * 300):
            result = await self.preview._preview_voice({**payload, "text": text})
            self.assertEqual(result["text_used"], text)
            sent = json.loads(self.http.request.await_args.kwargs["data"])
            self.assertEqual((sent["input"], sent["voice"], sent["speed"]), (text, "Alice", 1.3))
        self.http.request.reset_mock()
        for text in ("", "   ", "!!!", "あ" * 301):
            self.assertEqual((await self.preview._preview_voice({**payload, "text": text}))[1], 400)
        self.http.request.assert_not_called()

    async def test_preview_labels_the_format_actually_returned(self):
        self.http.request = AsyncMock(return_value=(200, WAV))
        result = await self.preview._preview_voice({"custom_tts_model": MODEL, "voice_options": {"format": "mp3"}, "text": "好"})
        self.assertEqual(result["mime"], "audio/wav")

    async def test_download_once_never_resynthesizes_or_forwards_key(self):
        for result in (network.HTTPStatusError(503), ConnectionError("download interrupted"), (200, MP3)):
            self.http.request = AsyncMock(side_effect=[
                (200, b'{"data":{"audio":"https://cdn.invalid/audio"}}'), result
            ])
            work = self.syn.render_audio(dict(MODEL, protocol="minimax"), "好")
            if isinstance(result, Exception):
                with self.assertRaises(type(result)):
                    await work
            else:
                data, _ = await work
                self.assertEqual(data, MP3)
            post, download = self.http.request.await_args_list
            self.assertTrue(post.kwargs["data"])
            self.assertIn("Authorization", post.kwargs["headers"])
            self.assertEqual(download.args[0], "https://cdn.invalid/audio")
            self.assertIsNone(download.kwargs["data"])
            self.assertEqual(set(download.kwargs["headers"]), {"User-Agent"})

    def _hold_connection(self, *, disconnect=False):
        """Run aiohttp's pool, request writer and response parser against an in-memory wire."""
        loop = asyncio.get_running_loop()
        started, release = asyncio.Event(), asyncio.Event()
        sent = bytearray()

        class Wire(asyncio.Transport):
            def __init__(self, protocol):
                super().__init__()
                self.protocol = protocol
                self.responded = False

            def write(self, data):
                sent.extend(data)
                if not self.responded:
                    self.responded = True
                    if disconnect:
                        loop.call_soon(self.protocol.connection_lost, None)
                    else:
                        loop.call_soon(
                            self.protocol.data_received,
                            b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\nConnection: close\r\n\r\n" % len(MP3) + MP3,
                        )

            def is_closing(self):
                return False

            def close(self):
                pass

            abort = close

        async def connect(*args, **kwargs):
            started.set()
            await release.wait()
            protocol = network.aiohttp.client_proto.ResponseHandler(loop=loop)
            protocol.connection_made(Wire(protocol))
            return protocol

        pool = network.aiohttp.TCPConnector(limit=1)
        with patch.object(network.aiohttp, "TCPConnector", return_value=pool):
            self.http.get_http_session()._trust_env = False
        self.enterContext(patch.object(pool, "_create_connection", connect))
        return started, release, pool, sent

    async def test_chat_rechecks_each_turn_after_connect_and_pool_wait(self):
        self.plans.config["tts_concurrency"] = 2
        self.plans.still_allowed = lambda event: event.allowed

        async def render(event, text):
            async with self.syn.speech_slot(event=event):
                return await self.syn.render_audio(MODEL, text)

        for blocked, stop_event in ((0, False), (1, False), (0, True), (1, True)):
            started, release, pool, sent = self._hold_connection()
            events = [NS(allowed=True), NS(allowed=True)]
            first = asyncio.create_task(render(events[0], "connecting"))
            await asyncio.wait_for(started.wait(), 1)
            second = asyncio.create_task(render(events[1], "queued"))
            await asyncio.wait_for(self._wait_until(lambda: pool._waiters), 1)
            self.assertFalse(sent)
            if stop_event:
                events[blocked].is_stopped = lambda: True
            else:
                events[blocked].allowed = False
            release.set()
            results = await asyncio.gather(first, second, return_exceptions=True)
            self.assertEqual(sent.count(b"POST "), 1)
            self.assertEqual(sent.count(b"Authorization: Bearer "), 1)
            self.assertNotIn((b"connecting", b"queued")[blocked], sent)
            self.assertRegex(str(results[blocked]), "权限已变更")
            self.assertEqual(results[1 - blocked], (MP3, "mp3"))
            self.assertFalse(pool._acquired)
            await self.http.get_http_session().close()

    async def test_disconnect_after_writing_headers_never_replays_post(self):
        _, release, _, sent = self._hold_connection(disconnect=True)
        release.set()
        with self.assertRaises(ConnectionError):
            await self.syn.render_audio(MODEL, "好")
        self.assertEqual(sent.count(b"POST "), 1)

    async def test_preview_service_replaced_during_connect(self):
        started, release, _, sent = self._hold_connection()
        cfg = self._host()
        work = asyncio.create_task(self.preview._preview_voice({"tts_provider_id": "A", "voice_options": {}, "text": "好"}))
        await asyncio.wait_for(started.wait(), 1)
        cfg["api_key"] = "changed"
        release.set()
        result = await work
        self.assertEqual(len(sent), 0)
        message, status = result
        self.assertEqual(status, 400)
        self.assertIn("停用或变更", message)

    async def test_connection_test_revoked_before_directory_or_ping(self):
        for protocol in ("openai", "minimax", "gpt_sovits"):
            started, release, _, sent = self._hold_connection()
            model = dict(MODEL, protocol=protocol)
            self.plans.get_active_custom_tts_model = lambda _: model
            request = NS(json=AsyncMock(return_value={"custom_tts_model": model}))
            with patch.object(preview, "web_request", request):
                work = asyncio.create_task(self.preview.api_catalog())
                await asyncio.wait_for(started.wait(), 1)
                self.plans.get_active_custom_tts_model = lambda _: None
                release.set()
                result = await work
            self.assertEqual(len(sent), 0)
            message, status = result
            self.assertEqual(status, 400)
            self.assertIn("停用或变更", message)
            await self.http.get_http_session().close()

    async def test_cloud_clone_sample_deleted_during_connect(self):
        started, release, _, sent = self._hold_connection()
        manager = self._cloning("openai")
        payload = {"source": "m:voice", "protocol": "openai", "language": "zh", "id": "old"}
        work = asyncio.create_task(manager._create_cloud_voice(payload))
        await asyncio.wait_for(started.wait(), 1)
        self.library.deletion_revision += 1
        release.set()
        result, = await asyncio.gather(work, return_exceptions=True)
        self.assertEqual(len(sent), 0)
        self.assertIsInstance(result, ValueError)
        self.assertIn("参考音频", str(result))
        manager._save_cloud_voice.assert_not_called()

    async def test_accepted_post_is_not_replayed_on_interrupted_body(self):
        calls = []

        async def chunks(size):
            yield MP3
            raise network.aiohttp.ClientPayloadError("secret")

        @asynccontextmanager
        async def request(method, url, **kwargs):
            calls.append(method)
            yield NS(status=200, content=NS(iter_chunked=chunks))

        self.http.get_http_session = lambda: NS(request=request)
        with self.assertRaises(ConnectionError) as error:
            await self.syn.synthesize_with_custom_tts(MODEL, "好")
        self.assertNotIn("secret", str(error.exception))
        self.assertEqual(calls, ["POST"])
        self.assertEqual(list(self.folder.iterdir()), [])

    async def test_cancel_or_timeout_during_connect_never_writes(self):
        started, release, pool, sent = self._hold_connection()
        task = asyncio.create_task(self.syn.render_audio(MODEL, "好"))
        await asyncio.wait_for(started.wait(), 1)
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertFalse(pool._acquired)
        request = self.http.request(MODEL["base_url"], headers={}, data=b"speech", timeout=0.01)
        with self.assertRaisesRegex(TimeoutError, "语音服务响应超时"):
            await asyncio.wait_for(request, 1)
        release.set()
        await asyncio.sleep(0)
        self.assertFalse(sent)
        self.assertFalse(pool._acquired)

    async def test_no_retry_even_on_transient_failure(self):
        for status in (401, 408, 429, 500, 502, 503, 504):
            with self.subTest(status=status):
                self.http.request = AsyncMock(side_effect=network.HTTPStatusError(status))
                with self.assertRaises(network.HTTPStatusError):
                    await self.syn.render_audio(MODEL, "好")
                self.http.request.assert_awaited_once()
        self.assertEqual(list(self.folder.iterdir()), [])

    async def test_chat_rechecks_permission_before_post_or_download(self):
        for allowed_requests in (0, 1):
            self.http.request = AsyncMock(return_value=(200, b'{"data":{"audio":"https://cdn.invalid/audio"}}'))
            self.plans.still_allowed = lambda _: True
            async with self.syn.speech_slot(event=NS()):
                self.plans.still_allowed = lambda _: self.http.request.await_count < allowed_requests
                with self.assertRaisesRegex(RuntimeError, "权限已变更"):
                    await self.syn.render_audio(dict(MODEL, protocol="minimax"), "好")
            self.assertEqual(self.http.request.await_count, allowed_requests)

    async def test_invalid_audio_is_never_delivered_or_retried(self):
        empty = b"RIFF\x30\0\0\0" + WAV[8:36] + b"LIST\x04\0\0\0INFOdata\0\0\0\0"
        with self.assertRaisesRegex(ValueError, "为空"):
            self.library.decode_clip(base64.b64encode(empty).decode())
        for data in (
            b"", b'{"error":"secret"}', b"<html>", b"Bad Gateway", b"    ", b"RIFF1234WAVE", empty,
            b"OggS" + bytes(128), b"fLaC\x80\x00\x00\x22" + bytes(34),
        ):
            self.http.request = AsyncMock(return_value=(200, data))
            with self.assertRaises(RuntimeError):
                await self.syn.synthesize_with_custom_tts(MODEL, "好")
            self.http.request.assert_awaited_once()
        for data in (b'{"error":"secret"}', b"Bad Gateway\n", b"\x80"):
            self.http.request = AsyncMock(return_value=(200, data))
            with self.assertRaisesRegex(RuntimeError, "有效音频"):
                await self.syn.synthesize_with_custom_tts(dict(MODEL, protocol="azure", format="pcm16"), "好")
        self.assertEqual(list(self.folder.iterdir()), [])

    async def test_pcm_rejects_error_text_across_utf8_boundaries_but_allows_silence(self):
        model = dict(MODEL, protocol="azure", format="pcm16")
        error = json.dumps({"error": {"message": "语音服务不可用" * 20}}, ensure_ascii=False).encode()
        for data in (error, b"<html>" + "错误".encode() * 80, '{"error":"\u200b"} '.encode()):
            self.http.request = AsyncMock(return_value=(200, data))
            with self.assertRaisesRegex(RuntimeError, "有效音频"):
                await self.syn.render_audio(model, "好")
            self.http.request.assert_awaited_once()
        for pcm in (bytes(2), bytes(512), b"{\x00\x01\x00"):
            self.http.request = AsyncMock(return_value=(200, pcm))
            audio, ext = await self.syn.render_audio(model, "好")
            self.assertEqual((audio[44:], ext), (pcm, "wav"))

    async def test_pcm_rejects_text_media_types_before_wrapping(self):
        model = dict(MODEL, protocol="azure", format="pcm16")
        headers = {"Content-Type": "application/problem+json; charset=utf-8"}

        @asynccontextmanager
        async def request(*args, **kwargs):
            yield NS(status=200, headers=headers)

        self.http.get_http_session = lambda: NS(request=request)
        with self.assertRaisesRegex(RuntimeError, "有效音频"):
            await self.syn.render_audio(model, "好")

    async def test_mp3_requires_complete_frame_after_metadata(self):
        id3 = b"ID3\x04" + bytes(6)
        for name in (b"Info", b"Xing"):
            # MPEG-2, 64 kbps, mono, 24 kHz. The metadata frame is 192 bytes.
            header = id3 + (b"\xff\xf3\x84\xc0" + bytes(9) + name).ljust(192, b"\0")
            for audio in (header, header + MP3[:-1]):
                self.http.request = AsyncMock(return_value=(200, audio))
                result = await self.preview._preview_voice({"custom_tts_model": MODEL, "voice_options": {}, "text": "好"})
                self.assertEqual(result[1], 502)
                with self.assertRaises(ValueError):
                    self.library.decode_clip(base64.b64encode(audio).decode())
            clip = header + MP3
            self.assertEqual(self.library.decode_clip(base64.b64encode(clip).decode()), (clip, "audio/mpeg"))

    async def test_m4a_requires_nonempty_media_data_and_audio_track(self):
        def box(kind, body):
            return (8 + len(body)).to_bytes(4, "big") + kind + body

        header = box(b"ftyp", b"M4A " + bytes(4))
        handler = box(b"hdlr", bytes(8) + b"soun")
        movie = box(b"moov", box(b"trak", box(b"mdia", handler)))
        samples = box(b"mdat", bytes(16))
        for data in (box(b"mdat", b"") + movie, samples, movie + samples[:-1], box(b"free", samples)):
            self.http.request = AsyncMock(return_value=(200, header + data))
            with self.assertRaisesRegex(RuntimeError, "有效音频"):
                await self.syn.render_audio(MODEL, "好")
        for audio in (header + movie + samples, header + samples + movie):
            self.http.request = AsyncMock(return_value=(200, audio))
            self.assertEqual(await self.syn.render_audio(MODEL, "好"), (audio, "m4a"))

    async def test_compressed_audio_requires_a_complete_frame_or_packet(self):
        for data, extension, cut in (
            (AAC, "aac", 8),
            (FLAC, "flac", 44),  # metadata followed by only the sync word
            (OPUS, "ogg", OPUS.rfind(b"OggS") + 29),
        ):
            with self.subTest(extension=extension):
                self.http.request = AsyncMock(return_value=(200, data))
                self.assertEqual(await self.syn.render_audio(MODEL, "好"), (data, extension))
                for n in range(len(data)):
                    self.assertEqual(speech.compressed_audio_format(data[:n]), "", (extension, n))
                self.http.request = AsyncMock(return_value=(200, data[:cut]))
                with self.assertRaisesRegex(RuntimeError, "有效音频"):
                    await self.syn.synthesize_with_custom_tts(MODEL, "好")
                self.http.request.assert_awaited_once()
                failure = await self.preview._preview_voice({"custom_tts_model": MODEL, "voice_options": {}, "text": "好"})
                self.assertEqual(failure[1], 502)
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_compressed_metadata_and_frame_boundaries(self):
        id3 = b"ID3\x04" + bytes(6)
        self.assertEqual(speech.compressed_audio_format(id3 + AAC), "aac")
        self.assertEqual(speech.compressed_audio_format(FLAC + FLAC[42:]), "flac")
        self.assertEqual(speech.compressed_audio_format(FLAC[:-1] + b"\0"), "")
        self.assertEqual(speech.compressed_audio_format(bytes.fromhex("fff05840013ffc0000")), "")
        self.assertEqual(speech.compressed_audio_format(bytes.fromhex("fff0584001bffd000000000000")), "")
        # A page containing only the samples discarded by Opus pre-skip is empty.
        page = OPUS.rfind(b"OggS")
        trimmed = OPUS[:page + 6] + (312).to_bytes(8, "little") + OPUS[page + 14:]
        self.assertEqual(speech.compressed_audio_format(trimmed), "")
        # A full Ogg page with only an unfinished packet still has no audio.
        unfinished = OPUS[:page + 26] + b"\x01\xff" + bytes(255)
        self.assertEqual(speech.compressed_audio_format(unfinished), "")
        continued = b"OggS\0\x05" + OPUS[page + 6 : page + 26] + b"\x01\x01\0"
        self.assertEqual(speech.compressed_audio_format(unfinished + continued), "ogg")

    async def test_fish_filter_for_chinese_forwards_cantonese_and_regional_codes(self):
        directory = cloning.VoiceDiscovery(http=self.http)
        directory._request_json = AsyncMock(return_value={"items": []})
        codes = ["zh", "zh-CN", "zh-TW", "zh-HK", "yue", "yue-HK"]
        await directory.discover(dict(MODEL, protocol="fish_audio"), {"language": ",".join(codes)})
        params = directory._request_json.await_args.kwargs["params"]
        self.assertEqual([value for key, value in params if key == "language"], codes)

    async def test_directory_languages_keep_all_fish_and_gemini_codes_without_reading_free_text(self):
        directory = cloning.VoiceDiscovery(http=self.http)
        codes = ["en-GB", "fr-FR", "es-ES", "de-DE", "zh-HK", " zh_hk ", None, {"id": "private"}]
        fish = {"_id": "a" * 32, "languages": codes, "tags": ["ko"], "title_language": "ja"}
        gemini = {"id": "one", "language_code": "ja-JP", "languageCodes": codes, "prompted": {"input": "private"}}
        expected = "en-GB, fr-FR, es-ES, de-DE, zh-HK"
        for protocol, query, response, languages in (
            ("fish_audio", {}, {"items": [fish]}, [expected]),
            ("fish_audio", {"query": fish["_id"]}, dict(fish, languages="zh"), ["zh"]),
            ("gemini", {}, {"voices": [gemini, {"id": "two", "region_code": "JP"}]}, ["ja-JP, " + expected, ""]),
        ):
            with self.subTest(protocol=protocol, query=query):
                directory._request_json = AsyncMock(return_value=response)
                result = await directory.discover(dict(MODEL, protocol=protocol), query)
                self.assertEqual([row["language"] for row in result["items"]], languages)
                self.assertNotIn("private", str(result))

    async def test_directory_languages_join_elevenlabs_labels_and_only_the_selected_models_verification(self):
        host = self._host()
        host.update(type="elevenlabs_tts_api", model="eleven_v3")
        manager = self._cloning("elevenlabs")
        req = {"source": "p:A", "host_revision": self.catalog.list_tts_providers()[0]["revision"]}
        codes = ["fr-FR", "it-IT", "de-DE", "es-ES", "ko-KR", "zh-HK"]
        verified = [
            {"model_id": "eleven_v3", "language": "zh", "locale": "zh-HK", "preview_url": "private"},
            {"model_id": "eleven_v3", "language": "ZH"},
            {"language": "ru"}, None,
            *({"model_id": "eleven_multilingual_v2", "language": code} for code in codes),
        ]
        voice = dict(voice_id="one", language="en", locale="en-GB", labels={"language": "ja"},
                     verified_languages=verified)
        manager.discovery._request_json = AsyncMock(return_value={"voices": [voice]})
        for scope, expected in (("account", "ja, zh, zh-HK"), ("shared", "en, en-GB, zh, zh-HK")):
            result = await manager._discover(dict(req, scope=scope))
            self.assertEqual(result["items"][0]["language"], expected)
            self.assertNotIn("private", str(result))
        manager.config["provider_models"] = [{"id": "A", "model": "eleven_multilingual_v2"}]
        voice.pop("labels")
        result = await manager._discover(dict(req, scope="account"))
        self.assertEqual(result["items"][0]["language"], ", ".join(codes))

    async def test_directory_languages_keep_minimax_origins_and_edge_locales_separate_from_descriptions(self):
        directory = cloning.VoiceDiscovery(http=self.http)
        groups = ("system_voice", "voice_cloning", "voice_generation")
        data = {kind: [{"voice_id": kind, "description": ["中文"]}] for kind in groups}
        directory._request_json = AsyncMock(return_value=data)
        result = await directory.discover(dict(MODEL, protocol="minimax"), {})
        self.assertEqual({row["voice"]: (row["voice_type"], row["language"]) for row in result["items"]},
                         {kind: (kind, "") for kind in groups})
        edge = [{"ShortName": "one", "Locale": "zh-HK"}, {"ShortName": "two", "Locale": {"id": "private"}}]
        with patch.dict(sys.modules, edge_tts=NS(list_voices=AsyncMock(return_value=edge))):
            result = await directory.discover({"protocol": "edge_tts"}, {})
        self.assertEqual({row["voice"]: row["language"] for row in result["items"]}, {"one": "zh-HK", "two": ""})
        self.assertNotIn("private", str(result))

    async def test_hosted_voice_search_authenticates_catalog_but_not_sample(self):
        host = self._host()
        manager = self._cloning("fish_audio")
        origin = "https://relay.example"
        vid = "a" * 32
        fish = origin + "/fishaudio/__tts_sample?url=https%3A%2F%2Fcdn.fish.audio%2Fdemo.mp3%3Fsig%3Da%252Bb"
        eleven = origin + "/elevenlabs/__tts_sample?url=https%3A%2F%2Fcdn.elevenlabs.io%2Fdemo.mp3"
        session = MagicMock()
        self.http.get_http_session = lambda: session
        session.request.return_value.__aenter__.return_value = NS(status=200)
        session.get.return_value.__aenter__.return_value = NS(status=200)
        for kind, base, query, path, sample in (
            ("fishaudio_tts_api", "/fishaudio/v1", {"query": "test"}, "/fishaudio/model", fish),
            ("fishaudio_tts_api", "/fishaudio/v1", {"query": vid}, "/fishaudio/model/" + vid, fish),
            ("fishaudio_tts_api", "/v1", {"query": vid}, "/model/" + vid, "https://cdn.fish.audio/demo.mp3"),
            ("elevenlabs_tts_api", "/elevenlabs/v1", {"scope": "shared"}, "/elevenlabs/v1/shared-voices", eleven),
            ("elevenlabs_tts_api", "/elevenlabs", {"scope": "account"}, "/elevenlabs/v2/voices", eleven),
        ):
            with self.subTest(path=path):
                session.reset_mock()
                host.update(type=kind, api_base=origin + base)
                cfg = manager._library_connection("p:A")
                if kind == "fishaudio_tts_api":
                    auth, key = "Authorization", "Bearer secret"
                    row = {"_id": vid, "samples": [{"audio": sample}]}
                    body = row if query["query"] == vid else {"items": [row]}
                else:
                    auth, key = "xi-api-key", "secret"
                    row = dict(voice_id=vid, preview_url=sample, public_owner_id="owner", language="en",
                               labels={"language": "ja", "gender": "female"})
                    body = {"voices": [row], "has_more": True, "next_page_token": "next"}
                self.http.read_aiohttp_bytes_limited = AsyncMock(side_effect=[json.dumps(body).encode(), MP3])
                result = await manager.discovery.discover(cfg, query)
                session.request.assert_called_once()
                call = session.request.call_args
                self.assertEqual(call.args, ("GET", origin + path))
                self.assertEqual(call.kwargs["headers"][auth], key)
                self.assertEqual(call.kwargs["proxy"], host["proxy"])
                self.assertFalse(call.kwargs["allow_redirects"])
                self.assertNotIn("secret", str(result))
                voice, = result["items"]
                if query.get("scope") == "account":
                    self.assertEqual((voice["language"], voice["gender"], result["next_page_token"]), ("ja", "女", "next"))
                    self.assertNotIn("can_add", voice)
                elif query.get("scope") == "shared":
                    self.assertEqual((voice["language"], voice["can_add"], result["next_page"]), ("en", True, 1))
                audio = await manager.discovery.fetch_preview_audio(cfg, voice["preview_url"])
                self.assertEqual(base64.b64decode(audio["audio"]), MP3)
                session.get.assert_called_once()
                call = session.get.call_args
                self.assertEqual(call.args, (sample,))
                self.assertEqual(call.kwargs["proxy"], host["proxy"])
                self.assertFalse(call.kwargs["allow_redirects"])
                self.assertNotIn("secret", str(call))

    async def test_hosted_voice_directories_without_samples_keep_the_relay_prefix(self):
        host = self._host()
        manager = self._cloning("minimax")
        relay = "https://relay.example"
        for kind, field, base, method, path, category in (
            ("minimax_tts_api", "api_base", "/mm/v1/t2a_v2", "POST", "/mm/v1/get_voice", "system_voice"),
            ("gemini_tts", "gemini_tts_api_base", "/gem/v1beta", "GET", "/gem/v1beta/voices", "voices"),
        ):
            with self.subTest(kind=kind):
                host.update(type=kind, **{field: relay + base})
                directory = {category: [{"voice_id": "Demo"}]}
                manager.discovery._request_json = AsyncMock(return_value=directory)
                result = await manager.discovery.discover(manager._library_connection("p:A"), {})
                self.assertEqual(manager.discovery._request_json.await_args.args, (method, relay + path))
                self.assertEqual(result["items"][0]["preview_url"], "")

    async def test_sample_rejects_foreign_host_even_after_relay_redirect(self):
        service = cloning.VoiceDiscovery(http=self.http)
        cfg = dict(MODEL, protocol="fish_audio", base_url="https://relay.example/fishaudio", proxy="http://proxy.invalid")
        session = MagicMock()
        self.http.get_http_session = lambda: session
        foreign = "https://relay.example.invalid/sample"
        session.get.return_value.__aenter__.return_value = NS(status=302, headers={"Location": foreign})
        relay = "https://relay.example/fishaudio/__tts_sample"
        for url in (foreign, "http://relay.example/sample", relay):
            with self.subTest(url=url), self.assertRaises(ValueError):
                await service.fetch_preview_audio(cfg, url)
        session.get.assert_called_once()
        self.assertEqual(session.get.call_args.args, (relay,))
        self.assertNotIn("secret", str(session.get.call_args))

    async def test_signed_relay_url_can_expand_but_only_on_configured_sample_route(self):
        service = cloning.VoiceDiscovery(http=self.http)
        cfg = dict(MODEL, protocol="fish_audio", base_url="https://relay.example/v1", proxy="http://proxy.invalid")
        session = MagicMock()
        self.http.get_http_session = lambda: session
        session.get.side_effect = asyncio.TimeoutError
        long_url = "https://relay.example/__tts_sample?url=" + "%252B" * 440
        with self.assertRaisesRegex(ValueError, "中转.*超时") as error:
            await service.fetch_preview_audio(cfg, long_url)
        self.assertNotIn("%252B", str(error.exception))
        for url in (long_url.replace("relay.example", "cdn.fish.audio"),
                    long_url.replace("__tts_sample", "other"), long_url + "x" * 8192):
            with self.assertRaisesRegex(ValueError, "链接无效"):
                await service.fetch_preview_audio(cfg, url)
        session.get.assert_called_once()

    async def test_preview_timeout_reports_current_destination_without_private_urls(self):
        service = cloning.VoiceDiscovery(http=self.http)
        cfg = dict(MODEL, protocol="fish_audio", base_url="https://private.example/v1", proxy="http://proxy.invalid")
        relay = "https://private.example/__tts_sample?url=secret"
        session = MagicMock()
        self.http.get_http_session = lambda: session
        for host, label in (
            ("platform.r2.fish.audio", "fish.audio"),
            ("private.r2.cloudflarestorage.com", "cloudflarestorage.com"),
            ("private.example", "API 同域"),
        ):
            with self.subTest(host=host):
                dest = "https://" + host + "/secret?signature=private"
                redir = MagicMock()
                redir.__aenter__.return_value = NS(status=302, headers={"Location": dest})
                session.get.side_effect = [redir, asyncio.TimeoutError]
                with self.assertRaisesRegex(ValueError, "超时") as error:
                    await service.fetch_preview_audio(cfg, relay)
                message = str(error.exception)
                self.assertIn(label, message)
                self.assertNotIn("private", message)
                self.assertNotIn("secret", message)
        cfg.update(base_url="https://[private.invalid]/v1", protocol="elevenlabs")
        session.get.side_effect = asyncio.TimeoutError
        with self.assertRaisesRegex(ValueError, "elevenlabs.io") as error:
            await service.fetch_preview_audio(cfg, "https://cdn.elevenlabs.io/secret")
        self.assertNotIn("private", str(error.exception))

    async def test_online_preview_validates_audio_even_with_media_content_type(self):
        service = cloning.VoiceDiscovery(http=self.http)
        cfg = {"protocol": "elevenlabs", "proxy": "http://127.0.0.1:8080"}
        url = "https://cdn.elevenlabs.io/sound"

        @asynccontextmanager
        async def get(*args, **kwargs):
            yield NS(status=200, headers={"Content-Type": "audio/mpeg"})

        self.http.get_http_session = lambda: NS(get=get)
        for data, mime in (
            (AAC, "audio/aac"), (FLAC, "audio/flac"), (OPUS, "audio/ogg"),
            (MP3, "audio/mpeg"), (WAV, "audio/wav"),
        ):
            self.http.read_aiohttp_bytes_limited = AsyncMock(return_value=data)
            result = await service.fetch_preview_audio(cfg, url)
            self.assertEqual(result["mime"], mime)
            self.assertEqual(base64.b64decode(result["audio"]), data)
        for data in (AAC[:8], FLAC[:44], OPUS[:-1], MP3[:-1], WAV[:44], b'{"error":"secret"}'):
            self.http.read_aiohttp_bytes_limited = AsyncMock(return_value=data)
            with self.assertRaisesRegex(ValueError, "有效音频"):
                await service.fetch_preview_audio(cfg, url)

    async def test_connection_without_catalog_sends_only_head_and_never_follows_redirects(self):
        calls = []

        @asynccontextmanager
        async def request(method, url, **kwargs):
            calls.append((method, url, kwargs["headers"], kwargs.get("data"), kwargs["allow_redirects"]))
            yield NS(status=status)

        self.http.get_http_session = lambda: NS(request=request)
        self.http.read_aiohttp_bytes_limited = AsyncMock()
        for status in (200, 302, 405):
            self._assert_reachable(await self._probe(protocol="gpt_sovits"))
        self.assertEqual(calls, [("HEAD", "https://example.invalid/", {}, None, False)] * 3)
        self.http.read_aiohttp_bytes_limited.assert_not_awaited()

    async def test_only_public_downloads_allow_redirects(self):
        calls = []

        @asynccontextmanager
        async def request(method, url, **kwargs):
            calls.append((method, kwargs["allow_redirects"]))
            yield NS(status=200) if kwargs["allow_redirects"] else NS(status=302, reason="secret")

        self.http.get_http_session = lambda: NS(request=request)
        self.http.read_aiohttp_bytes_limited = AsyncMock(return_value=MP3)
        with self.assertRaises(network.HTTPStatusError) as error:
            await self.syn.render_audio(MODEL, "好")
        self.assertEqual(error.exception.status, 302)
        self.assertNotIn("secret", str(error.exception))
        with self.assertRaises(network.HTTPStatusError):
            await self.http.request(MODEL["base_url"], headers={"Authorization": "secret"}, timeout=1)
        result = await self.http.request(MODEL["base_url"], headers={"User-Agent": "tts"}, timeout=1)
        self.assertEqual(result, (200, MP3))
        self.assertEqual(calls, [("POST", False), ("GET", False), ("GET", True)])
        self.http.read_aiohttp_bytes_limited.assert_awaited_once()

    async def test_bounded_transfer(self):
        async def chunks(size):
            yield b"123"
            yield b"4"

        response = NS(content=NS(iter_chunked=chunks))
        with self.assertRaisesRegex(RuntimeError, "超过上限"):
            await self.http.read_aiohttp_bytes_limited(response, 3)
        self.assertEqual(await self.http.read_aiohttp_bytes_limited(response, 4), b"1234")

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

        self.http.request = AsyncMock(return_value=(200, MP3))
        with patch.object(self.files, "write_temp_audio_sync", side_effect=slow):
            task = asyncio.create_task(self.syn.synthesize_with_custom_tts(MODEL, "好"))
            self.assertTrue(await asyncio.to_thread(started.wait, 1))
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            release.set()
            await asyncio.wait_for(self._wait_until(lambda: produced and not produced[0].exists()), 1)

    async def test_timers_free_context_and_clean_only_owned_files(self):
        self.http.request = AsyncMock(return_value=(200, OPUS))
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
        payload = {"custom_tts_model": dict(MODEL, protocol="unknown"), "voice_options": {}, "text": "好"}
        with patch.object(preview, "web_request", NS(json=AsyncMock(return_value=payload))):
            self.assertEqual((await self.preview.api_preview_tts())[1], 400)
            self.assertEqual((await self.preview.api_catalog())[1], 400)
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
                    await self.syn.render_audio(dict(MODEL, protocol=protocol), "好")
                self.assertNotIn("secret", str(error.exception))
                self.http.request.assert_awaited_once()

    async def test_temporary_reference_is_removed_on_provider_failure(self):
        clip = WAV
        key = self.library.execute({"action": "upload", "audio": base64.b64encode(clip).decode()})["id"]
        model = {"protocol": "gpt_sovits", "base_url": "http://127.0.0.1:9880", "sample_id": key}
        self.http.request = AsyncMock(side_effect=TimeoutError())
        with self.assertRaises(TimeoutError):
            await self.syn.render_audio(model, "好")
        path = Path(json.loads(self.http.request.await_args.kwargs["data"])["ref_audio_path"])
        self.assertFalse(path.exists())
        self.assertEqual(self.library.read_clip(key)[2], clip)

    def test_local_favorites_share_neither_audio_nor_provider_state(self):
        run = self.library.execute
        key = run({"action": "upload", "audio": base64.b64encode(WAV).decode()})["id"]
        mark = dict(action="favorite", favorite=True)
        online = dict(mark, source="m:one", voice="same", name="在线", preview_url="temporary")
        run(online)
        run(online)
        run(dict(mark, id=key))
        run(dict(action="preset", source="m:two", voice="same", name="另一服务"))
        run = speech.VoiceLibrary(files=self.files).execute
        other, clip, star = run({"action": "list"})["items"]
        self.assertFalse(other.get("favorite"))
        self.assertTrue(clip["favorite"])
        self.assertNotIn("audio", clip)
        self.assertEqual(star, dict(source="m:one", voice="same", name="在线", favorite=True))

        saved = run(dict(online, action="preset", name="自定义"))["items"]
        self.assertEqual(len(saved), 3)
        self.assertTrue(saved[0]["favorite"])
        self.assertEqual(saved[0]["name"], "自定义")
        unmarked = run(dict(online, favorite=False))["items"]
        self.assertEqual(unmarked[0]["id"], saved[0]["id"])
        self.assertFalse(unmarked[0].get("favorite"))
        run(dict(mark, id=key, favorite=False))
        self.assertEqual(self.library.read_clip(key)[2], WAV)
        run(dict(mark, id=key))
        run({"action": "delete", "id": key})
        with self.assertRaises(ValueError):
            run(dict(mark, id=key))
        with self.assertRaises(ValueError):
            run(dict(online, favorite="false"))
        with sqlite3.connect(self.folder / "voice_library.sqlite3") as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM bookmarks").fetchone()[0], 0)

    def test_recording_and_cloud_preset_remain_independent(self):
        run = self.library.execute
        key = run({"action": "upload", "audio": base64.b64encode(WAV).decode()})["id"]
        run({"action": "preset", "name": "同名", "source": "m:voice", "voice": "cloud"})
        cloud, clip = run({"action": "rename", "id": key, "name": "改名"})["items"]
        self.assertEqual((clip["name"], cloud["name"], cloud["voice"]), ("改名", "同名", "cloud"))
        self.assertEqual(run({"action": "delete", "id": key})["items"], [cloud])

    async def _library_index(self, req, **kwargs):
        # Audio tests stub Settings but still exercise real SQLite reads and writes.
        return await asyncio.to_thread(self.library.execute, req, **kwargs)

    async def test_explicit_clones_can_repeat_but_not_overlap_or_use_a_stale_configuration(self):
        key = self.library.execute({"action": "upload", "audio": base64.b64encode(WAV).decode()})["id"]
        self.plans.get_active_custom_tts_model = lambda _: dict(MODEL, protocol="elevenlabs")
        manager = cloning.VoiceManager(
            config={}, catalog=self.catalog, plans=self.plans, http=self.http, library=self.library,
            settings=NS(revision=lambda: "saved", library_index=self._library_index),
        )
        req = dict(action="clone", source="m:voice", protocol="elevenlabs", id=key, revision="saved")
        request = NS(json=AsyncMock(return_value=req))
        self.enterContext(patch.object(cloning, "web_request", request))
        self.enterContext(patch.object(cloning, "json_response", lambda r: r))
        self.enterContext(patch.object(cloning, "error_response", lambda msg, status_code: status_code))
        uploads = []

        async def create(*args, fields, **kwargs):
            uploads.append(fields)
            if len(uploads) == 1:
                self.assertEqual(await manager.api_library(), 409)
            return {"voice_id": f"cloud-{len(uploads)}"}

        manager._voice_api = create
        first = await manager.api_library()
        second = await manager.api_library()
        request.json.return_value = dict(req, name="降噪", remove_background_noise=True)
        third = await manager.api_library()
        self.assertEqual([r["voice"] for r in (first, second, third)], ["cloud-1", "cloud-2", "cloud-3"])
        self.assertNotIn("remove_background_noise", uploads[0])
        self.assertEqual(uploads[2]["remove_background_noise"], "true")
        request.json.return_value = dict(req, revision="old")
        self.assertEqual(await manager.api_library(), {"conflict": True})
        self.assertEqual(len(uploads), 3)
        items = speech.VoiceLibrary(files=self.files).execute({})["items"]
        self.assertEqual([r["voice"] for r in items], ["cloud-3", "cloud-2", "cloud-1", ""])
        self.assertEqual(items[0]["name"], "降噪")
        self.assertEqual(items[-1]["id"], key)
        self.assertNotIn(MODEL["api_key"], json.dumps(items))

    async def test_cloud_save_failure_returns_id_without_resubmitting(self):
        manager = self._cloning("elevenlabs", mock_save=False)
        manager._voice_api = AsyncMock(return_value={"voice_id": "already-created"})
        with patch.object(self.library, "execute", side_effect=sqlite3.OperationalError):
            result = await manager._create_cloud_voice({"source": "m:voice", "protocol": "elevenlabs", "id": "clip"})
        self.assertEqual(result, {"voice": "already-created", "unsaved": True})
        manager._voice_api.assert_awaited_once()

    def _cloning(self, protocol, *, mock_save=True):
        self.plans.get_active_custom_tts_model = lambda _: dict(MODEL, protocol=protocol)
        self.library.read_clip = lambda _: ("测试", "audio/wav", WAV)
        self.library.decode_clip = lambda _: (MP3, "audio/mpeg")
        manager = cloning.VoiceManager(
            config={}, catalog=self.catalog, plans=self.plans, http=self.http, library=self.library,
            settings=NS(library_index=self._library_index),
        )
        if mock_save:
            manager._save_cloud_voice = AsyncMock(return_value={"voice": "voice_ready"})
        return manager

    async def test_openai_clone_endpoints_include_audio(self):
        manager = self._cloning("openai")
        urls = []

        @asynccontextmanager
        async def request(method, url, **kwargs):
            self.assertEqual(method, "POST")
            self.assertFalse(kwargs["allow_redirects"])
            urls.append(url)
            yield NS(status=200)

        self.http.get_http_session = lambda: NS(request=request)
        self.http.read_aiohttp_bytes_limited = AsyncMock(side_effect=[b'{"id":"consent_1"}', b'{"id":"voice_ready"}'])
        await manager._create_cloud_voice({"source": "m:voice", "protocol": "openai", "language": "zh", "id": "clip"})
        self.assertEqual(urls, [
            "https://example.invalid/v1/audio/voice_consents",
            "https://example.invalid/v1/audio/voices",
        ])
        manager._save_cloud_voice.assert_awaited_once_with("m:voice", "测试", "voice_ready")

    async def test_clone_checks_service_and_sample_before_each_upload(self):
        payload = {"source": "m:voice", "protocol": "openai", "language": "zh", "id": "old"}
        for deleted in ("service", "sample"):
            manager = self._cloning("openai")

            async def consent(*args, **kwargs):
                if deleted == "service":
                    self.plans.get_active_custom_tts_model = lambda _: None
                else:
                    self.library.deletion_revision += 1
                return {"id": "consent_1"}

            manager._voice_api = AsyncMock(side_effect=consent)
            with self.assertRaisesRegex(ValueError, "语音服务|参考音频"):
                await manager._create_cloud_voice(payload)
            manager._voice_api.assert_awaited_once()
            manager._save_cloud_voice.assert_not_called()

    async def test_cloned_id_is_not_attached_to_replaced_service(self):
        manager = self._cloning("openai")

        async def create(*args, **kwargs):
            self.plans.get_active_custom_tts_model = lambda _: dict(MODEL, api_key="different")
            return {"id": "voice_ready"}

        manager._voice_api = create
        result = await manager._create_cloud_voice({"source": "m:voice", "protocol": "openai", "consent": "existing"})
        self.assertTrue(result["pending"])
        self.assertEqual(result["voice"], "voice_ready")
        manager._save_cloud_voice.assert_not_called()

    async def test_dashscope_saves_only_after_confirmed_ready(self):
        manager = self._cloning("dashscope")
        created = {"output": {"voice_id": "voice_ready"}}
        payload = {"source": "m:voice", "protocol": "dashscope", "id": "clip"}
        with patch.object(providers.dashscope.asyncio, "sleep", AsyncMock()):
            for polling in ([{"output": {"status": "DEPLOYING"}}] * 15, [TimeoutError()]):
                manager._voice_api = AsyncMock(side_effect=[created, *polling])
                result = await manager._create_cloud_voice(payload)
                self.assertEqual(result, {"voice": "voice_ready", "pending": True, "saved": False})
                manager._save_cloud_voice.assert_not_called()
            manager._voice_api = AsyncMock(side_effect=[created, {"output": {"status": "FAILED"}}])
            with self.assertRaisesRegex(ValueError, "未通过审核"):
                await manager._create_cloud_voice(payload)
            manager._save_cloud_voice.assert_not_called()
            manager._voice_api = AsyncMock(side_effect=[created, {"output": {"status": "OK"}}])
            await manager._create_cloud_voice(payload)
            manager._save_cloud_voice.assert_awaited_once_with("m:voice", "测试", "voice_ready")

    async def test_direct_search_rejects_stale_pages_before_sending_the_query(self):
        manager = self._cloning("fish_audio")
        manager.settings = NS(revision=lambda: {"body": "new"})
        manager.discovery._request_json = AsyncMock(return_value={"items": []})
        body = dict(action="discover", source="m:voice", query="原搜索词", page=2)
        self.enterContext(patch.object(cloning, "web_request", NS(json=AsyncMock(return_value=body))))
        self.enterContext(patch.object(cloning, "json_response", lambda result: result))
        self.assertEqual(await manager.api_library(), {"conflict": True})
        body["config_revision"] = "old"
        self.assertEqual(await manager.api_library(), {"conflict": True})
        manager.discovery._request_json.assert_not_called()

        body.update(config_revision="new", query="新搜索词", page=1)
        await manager.api_library()
        manager.discovery._request_json.assert_awaited_once()
        self.assertIn(("title", "新搜索词"), manager.discovery._request_json.await_args.kwargs["params"])

    async def test_host_disabled_before_pagination_invalidates_the_previous_page(self):
        host = self._host()
        host["type"] = "fishaudio_tts_api"
        manager = self._cloning("fish_audio")
        manager.discovery.discover = AsyncMock()
        revision = self.catalog.list_tts_providers()[0]["revision"]
        body = dict(action="discover", source="p:A", host_revision=revision, scope="self", page=2)
        self.enterContext(patch.object(cloning, "web_request", NS(json=AsyncMock(return_value=body))))
        self.enterContext(patch.object(cloning, "json_response", lambda result: result))
        host["enable"] = False
        self.assertEqual(await manager.api_library(), {"conflict": True})
        manager.discovery.discover.assert_not_called()

    async def test_search_rechecks_each_connection_on_success_error_and_timeout(self):
        request = NS(json=AsyncMock())
        self.enterContext(patch.object(cloning, "web_request", request))
        self.enterContext(patch.object(cloning, "json_response", lambda result: result))
        self.enterContext(patch.object(cloning, "error_response", lambda msg, status_code: (msg, status_code)))
        result = {"items": [{"voice": "private-A"}], "next_page": 2}
        changes = ("none", "key", "disabled", "config")
        for source in ("m:voice", "p:A"):
            for change, outcome in product(changes, ("success", "401", "timeout", "cancel")):
                with self.subTest(source=source, change=change, outcome=outcome):
                    host = self._host()
                    host["type"] = "fishaudio_tts_api"
                    manager = self._cloning("fish_audio")
                    model = dict(MODEL, protocol="fish_audio")
                    self.plans.get_active_custom_tts_model = lambda _: dict(model) if model else None
                    revision = {"body": "original"}
                    manager.settings = NS(revision=lambda: revision)
                    direct = source == "m:voice"
                    guard = ({"config_revision": revision["body"]} if direct else
                             {"host_revision": self.catalog.list_tts_providers()[0]["revision"]})
                    request.json.return_value = dict(action="discover", source=source, scope="self", page=2, **guard)

                    async def search(cfg, req):
                        if change == "key":
                            (model if direct else host)["api_key"] = "replacement"
                        elif change == "disabled":
                            if direct:
                                model.clear()
                            else:
                                host["enable"] = False
                        elif change == "config":
                            # Only direct connections share the plugin configuration revision.
                            revision["body"] = "other-service-updated"
                        if outcome == "401":
                            raise ValueError("鉴权失败（HTTP 401）")
                        if outcome == "timeout":
                            raise asyncio.TimeoutError
                        if outcome == "cancel":
                            raise asyncio.CancelledError
                        return result

                    manager.discovery.discover = AsyncMock(side_effect=search)
                    stale = change in ("key", "disabled") or (direct and change == "config")
                    if outcome == "cancel":
                        with self.assertRaises(asyncio.CancelledError):
                            await manager.api_library()
                    else:
                        expected = {
                            "success": result,
                            "401": ("鉴权失败（HTTP 401）", 400),
                            "timeout": ("在线请求超时，请检查网络连接或代理设置", 504),
                        }[outcome]
                        self.assertEqual(await manager.api_library(), {"conflict": True} if stale else expected)
                    manager.discovery.discover.assert_awaited_once()

    async def test_online_preset_requires_its_original_connection_but_manual_ids_do_not(self):
        cfg = self._host()
        manager = self._cloning("openai")
        manager.settings.revision = lambda: {"body": "current"}
        request = NS(json=AsyncMock())
        self.enterContext(patch.object(cloning, "web_request", request))
        self.enterContext(patch.object(cloning, "json_response", lambda result: result))
        write = self.enterContext(patch.object(self.library, "execute", return_value={"items": []}))
        manual = dict(action="preset", source="p:A", voice="private", name="本地预设")
        revision = self.catalog.list_tts_providers()[0]["revision"]
        cfg["api_key"] = "changed"
        for body in (manual, dict(manual, action="favorite", favorite=True)):
            request.json.return_value = dict(body, host_revision=revision)
            self.assertEqual(await manager.api_library(), {"target_changed": True})
            request.json.return_value = dict(body, source="m:voice", config_revision="old")
            self.assertEqual(await manager.api_library(), {"conflict": True})
        write.assert_not_called()
        for body in (manual, dict(manual, host_revision=self.catalog.list_tts_providers()[0]["revision"]),
                     dict(manual, source="m:voice", config_revision="current")):
            request.json.return_value = body
            self.assertEqual(await manager.api_library(), {"items": []})
        self.assertEqual(write.call_count, 3)

    async def test_shared_voice_distinguishes_a_changed_connection_from_a_local_save_failure(self):
        manager = self._cloning("elevenlabs", mock_save=False)
        model = dict(MODEL, protocol="elevenlabs")
        self.plans.get_active_custom_tts_model = lambda _: dict(model)
        body = dict(source="m:voice", voice="shared", public_owner_id="owner")

        async def add(*args, before_send, **kwargs):
            await before_send()
            model["api_key"] = "replacement"
            return "added"

        manager.discovery.add_elevenlabs_shared = add
        with patch.object(self.library, "execute", side_effect=OSError) as save:
            self.assertEqual(await manager._add_shared_voice(body), {"voice": "added", "target_changed": True})
            save.assert_not_called()
            self.assertEqual(await manager._add_shared_voice(body), {"voice": "added", "unsaved": True})
            save.assert_called_once()

    async def test_hosted_library_rejects_missing_or_changed_destination_before_read_or_upload(self):
        host = self._host()
        host.update(type="elevenlabs_tts_api", model="eleven_multilingual_v2")
        manager = self._cloning("elevenlabs")
        manager.settings = NS(revision=lambda: "same")
        manager._voice_api = AsyncMock(return_value={"voice_id": "new-voice"})
        manager.discovery.discover = AsyncMock()
        manager.discovery.add_elevenlabs_shared = AsyncMock()
        read = self.enterContext(patch.object(self.library, "read_clip", wraps=self.library.read_clip))
        request = NS(json=AsyncMock())
        self.enterContext(patch.object(cloning, "web_request", request))
        self.enterContext(patch.object(cloning, "json_response", lambda result: result))
        self.enterContext(patch.object(cloning, "error_response", lambda msg, status_code: (msg, status_code)))
        body = dict(source="p:A", id="clip", protocol="elevenlabs", revision="same", target_model=host["model"])

        for change in ({}, {"api_key": "changed"}, {"api_base": "https://new.invalid/v1"}):
            if change:
                body["host_revision"] = manager.catalog.list_tts_providers()[0]["revision"]
                host.update(change)
            request.json.return_value = dict(body, action="discover")
            self.assertEqual(await manager.api_library(), {"conflict": True})
            for action in ("read", "clone", "add_shared"):
                request.json.return_value = dict(body, action=action)
                message, code = await manager.api_library()
                self.assertEqual(code, 400)
                self.assertIn("刷新", message)
        read.assert_not_called()
        manager.discovery.discover.assert_not_called()
        manager._voice_api.assert_not_called()
        manager.discovery.add_elevenlabs_shared.assert_not_called()
        manager._save_cloud_voice.assert_not_called()

        body["host_revision"] = manager.catalog.list_tts_providers()[0]["revision"]
        request.json.return_value = dict(body, action="clone")
        await manager.api_library()
        read.assert_called_once_with("clip")
        manager._voice_api.assert_awaited_once()
        self.assertEqual(manager._voice_api.await_args.args[1], "voices/add")
        manager._save_cloud_voice.assert_awaited_once_with("p:A", "测试", "new-voice")

    async def test_hosted_library_rechecks_before_sending_an_external_write(self):
        for action in ("clone", "add_shared"):
            with self.subTest(action=action):
                started, release, _, sent = self._hold_connection()
                host = self._host()
                host.update(type="elevenlabs_tts_api", model="eleven_multilingual_v2")
                manager = self._cloning("elevenlabs")
                body = dict(source="p:A", protocol="elevenlabs", id="clip", voice="voice", public_owner_id="owner",
                            host_revision=manager.catalog.list_tts_providers()[0]["revision"])
                submit = manager._create_cloud_voice if action == "clone" else manager._add_shared_voice
                work = asyncio.create_task(submit(body))
                await asyncio.wait_for(started.wait(), 2)
                host["api_key"] = "changed"
                release.set()
                with self.assertRaisesRegex(ValueError, "变更"):
                    await work
                self.assertEqual(len(sent), 0)
                manager._save_cloud_voice.assert_not_called()
                await self.http.get_http_session().close()

    async def test_hosted_clone_follows_one_service_model_and_rejects_stale_targets(self):
        manager = self._cloning("dashscope")
        host = NS(provider_config={"type": "dashscope_tts", "id": "A", "model": "cosyvoice-v3-flash"})
        manager.catalog = speech.ProviderCatalog(context=NS(get_all_tts_providers=lambda: [host]))
        payload = {"source": "p:A", "protocol": "dashscope",
                   "host_revision": manager.catalog.list_tts_providers()[0]["revision"]}

        async def check_target(expected):
            manager._voice_api = AsyncMock(side_effect=[
                {"output": {"voice_id": "ready"}}, {"output": {"status": "OK"}},
            ])
            with patch.object(providers.dashscope.asyncio, "sleep", AsyncMock()):
                await manager._create_cloud_voice(dict(payload, target_model=expected))
            request = manager._voice_api.await_args_list[0].kwargs["body"]["input"]
            self.assertEqual(request["target_model"], expected)

        await check_target("cosyvoice-v3-flash")
        manager.config["provider_models"] = [{"id": "A", "model": "cosyvoice-v3-plus"}]
        manager._voice_api = AsyncMock()
        with self.assertRaisesRegex(ValueError, "模型已变更"):
            await manager._create_cloud_voice(dict(payload, target_model="cosyvoice-v3-flash"))
        manager._voice_api.assert_not_awaited()
        await check_target("cosyvoice-v3-plus")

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
        clip = WAV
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
        b64 = base64.b64encode(WAV).decode()
        replies = {
            "mimo": {"choices": [{"message": {"audio": {"data": b64}}}]},
            "minimax": {"data": {"audio": WAV.hex()}},
            "gemini": {"candidates": [{"content": {"parts": [{"inlineData": {"data": base64.b64encode(PCM).decode()}}]}}]},
            "volcengine": {"code": 0, "data": b64},
            "dashscope": {"output": {"audio": {"data": b64}}},
        }
        for protocol in providers.AUDIO_PROFILES:
            with self.subTest(protocol=protocol):
                fmt = "mp3" if protocol == "edge_tts" else "wav"
                cfg = dict(MODEL, protocol=protocol, voice_id="test", format=fmt)
                body = json.dumps(replies[protocol]).encode() if protocol in replies else WAV
                self.http.request = AsyncMock(return_value=(200, body))
                with patch.object(
                    speech.codec("edge_tts"), "synthesize_local", AsyncMock(return_value=(MP3, "mp3"))
                ):
                    data, extension = await self.syn.render_audio(cfg, "你好")
                self.assertEqual((data, extension), (MP3 if protocol == "edge_tts" else WAV, fmt))
                self.assertIn("." + extension, preview.AUDIO_MIME_MAP)
                self.assertEqual(self.http.request.await_count, int(protocol != "edge_tts"))
