"""Queue admission, request preparation and single-shot speech synthesis."""

from __future__ import annotations

import asyncio
import re
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

from ..defaults import (
    MAX_PREVIEW_AUDIO_BYTES,
    PLUGIN_VERSION,
    TTS_CONCURRENCY_LIMIT,
    TTS_QUEUE_SEC,
    TTS_TIMEOUT_SEC,
)
from ..providers import (
    MODEL_DEFAULTS,
    SpeechInput,
    audio_options,
    codec,
    effective_profile,
    endpoint,
    playback_volume,
    sanitize_extra,
)
from ..providers.common import (
    Encoded,
    compressed_audio_format,
    wav_has_frames,
    wrap_pcm,
)
from .catalog import ProviderCatalog
from .diagnostics import current_speech, step
from .errors import SpeechQueueError
from .files import AudioFiles
from .http import HTTPStatusError, SendCheck, Transport
from .library import VoiceLibrary
from .plans import VoicePlans
from .turn import voice_allowed
from .validation import clamp_int, normalize_proxy_url


@dataclass(eq=False, repr=False)
class DeferredSpeech:
    """Audio requested for a reply, optionally held for its body receipt."""
    text: str
    after_body: bool = False
    audio_path: str = ""
    expires_at: float = 0


@dataclass(frozen=True, repr=False)
class PreparedSpeech:
    protocol: str
    request: SpeechInput
    encoded: Encoded
    headers: dict[str, str]
    proxy: str


class Synthesizer:
    def __init__(
        self,
        *,
        catalog: ProviderCatalog,
        files: AudioFiles,
        http: Transport,
        library: VoiceLibrary,
        plans: VoicePlans,
    ):
        self.catalog = catalog
        self.files = files
        self.http = http
        self.library = library
        self.plans = plans
        self._slots: dict[tuple, list[asyncio.Future]] = {}
        self._closed = False

    def close(self):
        """Release queued callers without cancelling AstrBot's own chat tasks."""
        self._closed = True
        for line in self._slots.values():
            for ticket in line:
                if not ticket.done():
                    ticket.set_result(0)

    def _check_open(self):
        if self._closed or self.plans.closing:
            raise RuntimeError("插件已卸载")

    @staticmethod
    def _check_audio_result(data: bytes) -> str:
        if len(data) > MAX_PREVIEW_AUDIO_BYTES:
            raise RuntimeError("语音服务返回音频超过上限")
        if data.startswith(b"RIFF") and data[8:12] == b"WAVE":
            if not wav_has_frames(data):
                raise RuntimeError("语音服务返回了空音频")
            return "wav"
        fmt = compressed_audio_format(data)
        if not fmt:
            raise RuntimeError("语音服务未返回有效音频")
        return fmt

    def _admit(self, line):
        # Running tickets stay at the front until their owners exit. A changed
        # limit applies on the next arrival/departure, even under continuous load.
        limit = clamp_int(self.plans.config.get("tts_concurrency"), TTS_CONCURRENCY_LIMIT, 1, 32)
        for ticket in line[:limit]:
            if not ticket.done():
                ticket.set_result(limit)
        return limit

    @asynccontextmanager
    async def speech_slot(self, budget=TTS_TIMEOUT_SEC, event=None, *, queued=0.0, service=None):
        """One FIFO per connection. Waiting never spends the synthesis budget."""
        self._check_open()
        start = time.monotonic() - queued

        def queue_error(status):
            step(event, "queue", status, start=start)
            return SpeechQueueError(status)

        if queued >= TTS_QUEUE_SEC:
            raise queue_error("expired")
        if service is None:
            voice = self.plans.voice
            direct = voice.get("active_custom_tts_id")
            service = ("direct", direct) if direct else ("host", voice.get("tts_provider_id"))
        line = self._slots.setdefault(service, [])
        ticket = asyncio.get_running_loop().create_future()
        line.append(ticket)
        try:
            limit = self._admit(line)
            if len(line) > limit + 64:
                raise queue_error("busy")
            if not ticket.done():
                try:
                    limit = await asyncio.wait_for(ticket, TTS_QUEUE_SEC - queued)
                except asyncio.TimeoutError:
                    raise queue_error("expired") from None
            self._check_open()
            if event is not None and not voice_allowed(event, self.plans):
                raise RuntimeError("语音权限已变更")
            step(event, "queue", "ready", start=start, service=service[1], limit=limit)
            token = current_speech.set(event)
            try:
                yield budget
            finally:
                current_speech.reset(token)
        finally:
            line.remove(ticket)
            if not line:
                self._slots.pop(service, None)
            elif not self._closed:
                self._admit(line)

    def _prepare_custom_tts_request(
        self,
        model_cfg: dict[str, Any],
        text: str,
    ) -> PreparedSpeech:
        protocol = str(model_cfg.get("protocol") or "fish_audio").lower()
        url = endpoint(str(model_cfg.get("base_url") or ""), protocol)
        api_key = str(model_cfg.get("api_key") or "").strip()
        model_name = str(model_cfg.get("model") or "").strip() or MODEL_DEFAULTS.get(protocol, "")
        voice_id = str(model_cfg.get("voice_id") or "").strip()
        profile = effective_profile(protocol, model_name)
        audio = audio_options(profile, model_cfg)
        fmt, sample_rate = audio["format"], audio["sample_rate"]
        raw_speed = model_cfg.get("speed")
        speed = float(raw_speed) if raw_speed is not None else 1.0
        speed_min = float(profile.get("speed_min", 0.25))
        speed_max = float(profile.get("speed_max", 2.0))
        speed = round(max(speed_min, min(speed_max, speed)), 2) if profile.get("speed") else 1.0
        volume = playback_volume(profile, model_cfg.get("volume"))

        provider = codec(protocol)
        pitch = clamp_int(model_cfg.get("pitch"), 0, -12, 12) if profile.get("pitch") else 0
        sample_id = model_cfg.get("sample_id")
        if sample_id:
            if (
                profile["cloning"] != "instant"
                or not isinstance(sample_id, str)
                or not re.fullmatch("[0-9a-f]{32}", sample_id)
            ):
                raise ValueError("请重新选择参考音频或使用已创建的音色")
            transcript = str(model_cfg.get("sample_text") or "").strip()
            model_name = profile.get("sample_model", model_name)
            if profile.get("transcript") == "required" and not 1 <= len(transcript) <= 2000:
                raise ValueError("需要填写参考音频原文")
            voice_id = ""
        extra = sanitize_extra(protocol, model_cfg.get("extra"))
        service_proxy = normalize_proxy_url(model_cfg.get("proxy"))
        if protocol == "edge_tts" and service_proxy and not extra.get("proxy"):
            extra = {**extra, "proxy": service_proxy}
        headers: dict[str, str] = {
            "Content-Type": "application/json",
            "User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}",
        }
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        def read_sample(*, raw_audio=False):
            return self.library.execute({"action": "read", "id": sample_id}, raw_audio=raw_audio)

        request = SpeechInput(
            text,
            model_name,
            voice_id,
            fmt,
            speed,
            volume,
            pitch,
            transcript if sample_id else "",
            read_sample if sample_id else None,
            sample_rate,
            url,
            extra or None,
        )
        step(current_speech.get(), "parameters", "resolved", protocol=protocol, model=model_name,
             voice=voice_id or sample_id, speed=speed)
        encoded = provider.encode(request, headers)
        return PreparedSpeech(protocol, request, encoded, headers, service_proxy)

    def _cleanup_paths(self, paths: tuple[str, ...]):
        for p in paths:
            self.files.safe_remove_file_sync(p)

    async def _file_job(self, work, *args, paths):
        """A worker may finish after the host's deadline. Dispose of unclaimed files."""
        def discard(done):
            if not done.cancelled() and done.exception() is None:
                self._cleanup_paths(paths(done.result()))

        task = asyncio.create_task(asyncio.to_thread(work, *args))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            task.add_done_callback(discard)
            raise

    async def synthesize_with_custom_tts(self, model_cfg, text, **kwargs) -> str:
        """Only platform delivery needs a file. Previews consume render_audio directly."""
        data, extension = await self.render_audio(model_cfg, text, **kwargs)
        return await self._file_job(self.files.write_temp_audio_sync, data, extension, paths=lambda path: (path,))

    async def render_audio(
        self,
        model_cfg: dict[str, Any],
        text: str,
        *,
        total_timeout: float = TTS_TIMEOUT_SEC,
        check_service: SendCheck | None = None,
    ) -> tuple[bytes, str]:
        self._check_open()
        event = current_speech.get()
        sample_id = model_cfg.get("sample_id")
        revision = self.library.deletion_revision if sample_id else 0

        async def check():
            nonlocal revision
            if sample_id:
                revision = await self.library.ensure_available(sample_id, revision)
            if check_service:
                await check_service()
            self._check_open()
            if event is not None and not voice_allowed(event, self.plans):
                raise RuntimeError("语音权限已变更")

        if sample_id:
            prepared = await self._file_job(
                self._prepare_custom_tts_request, model_cfg, text, paths=lambda result: result.encoded.cleanup_paths,
            )
        else:
            prepared = self._prepare_custom_tts_request(model_cfg, text)
        try:
            provider = codec(prepared.protocol)
            if getattr(provider, "LOCAL_ASYNC", False):
                async def run_local():
                    await check()
                    step(event, "request", "synthesize")
                    return await provider.synthesize_local(prepared.request)

                data, extension = await asyncio.wait_for(run_local(), total_timeout)
            else:
                data = await self._request_audio(prepared, provider, total_timeout, check)
                extension = prepared.encoded.extension
            if len(data) > 256 * 1024:
                actual = await asyncio.to_thread(self._check_audio_result, data)
            else:
                actual = self._check_audio_result(data)
            self._check_open()
            # Some relays ignore the requested format. Keep the .opus alias for Ogg Opus.
            return data, "opus" if actual == "ogg" and extension == "opus" else actual
        finally:
            if prepared.encoded.cleanup_paths:
                await asyncio.to_thread(self._cleanup_paths, prepared.encoded.cleanup_paths)

    async def _request_audio(self, prepared: PreparedSpeech, provider, total_timeout, check: SendCheck):
        """Submit once. Some providers return an audio URL instead of bytes."""
        deadline = time.monotonic() + total_timeout
        event = current_speech.get()

        async def request(stage, url, headers, payload, *, pcm):
            await check()
            start = time.monotonic()
            timeout = deadline - start
            if timeout <= 0:
                raise TimeoutError("自定义 TTS 合成超时")
            step(event, "request", stage)
            try:
                status, raw = await self.http.request(
                    url, headers=headers, data=payload, timeout=timeout, proxy=prepared.proxy,
                    expect_pcm=pcm, before_send=check,
                )
            except (HTTPStatusError, OSError) as exc:
                step(event, "request", "failed", start=start, http=getattr(exc, "status", None),
                     error=type(exc).__name__)
                raise
            step(event, "request", "returned", start=start, http=status)
            return raw

        encoded = prepared.encoded
        wire = encoded.wire_format
        if encoded.url.startswith(("ws://", "wss://")):
            async def before_send():
                await check()
                step(event, "request", "synthesize")

            async def exchange(ws):
                return await provider.realtime_audio(ws, prepared.request, encoded, before_send)

            start = time.monotonic()
            try:
                audio = await self.http.websocket(
                    encoded.url, headers=prepared.headers, proxy=prepared.proxy, timeout=total_timeout,
                    before_send=check, exchange=exchange,
                )
            except (HTTPStatusError, OSError, RuntimeError, ValueError) as exc:
                step(event, "request", "failed", start=start, http=getattr(exc, "status", None),
                     error=type(exc).__name__)
                raise
            step(event, "request", "returned", start=start, http=101)
            return audio
        # DashScope wraps PCM in JSON. For URL mode only the GET carries audio.
        raw = await request(
            "synthesize", encoded.url or prepared.request.endpoint, prepared.headers, encoded.payload,
            pcm=wire.startswith("pcm:") and prepared.protocol != "dashscope",
        )
        if not raw:
            raise RuntimeError("语音服务返回了空音频")
        if len(raw) > 256 * 1024:
            audio, download_url, filtered = await asyncio.to_thread(provider.decode, raw, wire)
        else:
            audio, download_url, filtered = provider.decode(raw, wire)
        if filtered:
            raise RuntimeError("语音服务请求被内容过滤拦截")
        if not download_url:
            return audio
        download_format = wire.split("|")[-1]
        raw = await request(
            "download", download_url, {"User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}"}, None,
            pcm=download_format.startswith("pcm:"),
        )
        return wrap_pcm(raw, download_format)

    async def provider_audio(
        self, provider, text, *, total_timeout=TTS_TIMEOUT_SEC,
    ):
        return await self.synthesize_with_custom_tts(
            self.catalog.connection_request(provider, self.plans.voice), text,
            total_timeout=total_timeout,
        )
