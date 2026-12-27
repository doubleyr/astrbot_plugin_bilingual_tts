"""Queue admission, request preparation and synthesis retries."""

from __future__ import annotations

import asyncio
import re
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

from astrbot.api import logger

from ..defaults import (
    MAX_PREVIEW_AUDIO_BYTES,
    PLUGIN_DISPLAY_NAME,
    PLUGIN_VERSION,
    TTS_CONCURRENCY_LIMIT,
    TTS_PER_ATTEMPT_TIMEOUT_SEC,
    TTS_QUEUE_SEC,
    TTS_RETRY_BACKOFF_SEC,
    TTS_TIMEOUT_SEC,
    TTS_TRANSIENT_HTTP_CODES,
)
from ..providers import (
    SpeechInput,
    audio_options,
    codec,
    effective_profile,
    endpoint,
    sanitize_extra,
)
from ..providers.common import (
    Encoded,
    compressed_audio_format,
    pcm16_to_wav_bytes,
    wav_has_frames,
)
from .catalog import ProviderCatalog
from .diagnostics import current_speech, step
from .errors import SpeechQueueFull
from .expression import resolve as resolve_expression
from .files import AudioFiles
from .http import ConnectionNotEstablished, HTTPStatusError, SendCheck, Transport
from .library import VoiceLibrary
from .plans import VoicePlans
from .turn import voice_allowed
from .validation import clamp_int, normalize_proxy_url


@dataclass(eq=False, repr=False)
class DeferredSpeech:
    """One attempt owns its group slot from synthesis through body confirmation."""
    text: str
    emotion: str = ""
    speed: float | None = None
    audio_path: str = ""
    gkey: tuple[str, str] | str = ""
    expires_at: float = 0
    style: str = ""
    intensity: float | None = None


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
        if queued >= TTS_QUEUE_SEC:
            step(event, "queue", "expired", start=start)
            raise SpeechQueueFull("排队超时")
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
                step(event, "queue", "busy", start=start)
                raise SpeechQueueFull("排队已满")
            if not ticket.done():
                try:
                    limit = await asyncio.wait_for(ticket, TTS_QUEUE_SEC - queued)
                except asyncio.TimeoutError:
                    step(event, "queue", "expired", start=start)
                    raise SpeechQueueFull("排队超时") from None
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
        emotion: str = "",
        speed_override: float | None = None,
    ) -> PreparedSpeech:
        protocol = str(model_cfg.get("protocol") or "fish_audio").lower()
        if protocol == "nimo":
            protocol = "mimo"
        url = endpoint(str(model_cfg.get("base_url") or ""), protocol)
        api_key = str(model_cfg.get("api_key") or "").strip()
        model_name = str(model_cfg.get("model") or "").strip()
        voice_id = str(model_cfg.get("voice_id") or "").strip()
        profile = effective_profile(protocol, model_name)
        audio = audio_options(protocol, model_cfg, model_name)
        fmt, sample_rate = audio["format"], audio["sample_rate"]
        raw_speed = model_cfg.get("speed")
        speed = (
            float(speed_override)
            if speed_override is not None
            else (float(raw_speed) if raw_speed is not None else 1.0)
        )
        speed_min = float(profile.get("speed_min", 0.25))
        speed_max = float(profile.get("speed_max", 2.0))
        speed = round(max(speed_min, min(speed_max, speed)), 2) if profile.get("speed") else 1.0
        raw_volume = model_cfg.get("volume")
        volume = float(raw_volume) if (profile.get("volume") and raw_volume is not None) else 0.0
        emo = (
            str(emotion or model_cfg.get("emotion") or "").strip().strip("()（）").strip()
            if profile.get("emotion", True)
            else ""
        )

        provider = codec(protocol)
        pitch = clamp_int(model_cfg.get("preview_pitch"), 0, -12, 12) if profile.get("pitch") else 0
        sample_id = model_cfg.get("sample_id")
        if sample_id:
            if (
                not provider.supports_sample(model_name)
                or not isinstance(sample_id, str)
                or not re.fullmatch("[0-9a-f]{32}", sample_id)
            ):
                raise ValueError("请重新选择参考音频或使用已创建的音色")
            transcript = str(model_cfg.get("sample_text") or "").strip()
            model_name = provider.SAMPLE_MODEL or model_name
            if provider.NEEDS_TRANSCRIPT and not 1 <= len(transcript) <= 2000:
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
            emo,
            pitch,
            transcript if sample_id else "",
            read_sample if sample_id else None,
            sample_rate,
            url,
            extra or None,
        )
        step(current_speech.get(), "parameters", "resolved", protocol=protocol, model=model_name,
             voice=voice_id or sample_id, emotion=emo[:120], speed=speed)
        encoded = provider.encode(request, headers)
        return PreparedSpeech(protocol, request, encoded, headers, service_proxy)

    def _cleanup_paths(self, paths: tuple[str, ...]):
        for p in paths:
            self.files.safe_remove_file_sync(p)

    @staticmethod
    def _wrap_pcm_if_needed(audio_bytes: bytes, wire_format: str) -> bytes:
        inner = wire_format.split("|")[-1]
        if inner.startswith("pcm:"):
            sr = int(inner.split(":", 1)[1])
            return pcm16_to_wav_bytes(audio_bytes, sr)
        return audio_bytes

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

    async def synthesize_with_custom_tts(self, model_cfg, text, *args, **kwargs) -> str:
        """Only platform delivery needs a file. Previews consume render_audio directly."""
        data, extension = await self.render_audio(model_cfg, text, *args, **kwargs)
        return await self._file_job(self.files.write_temp_audio_sync, data, extension, paths=lambda path: (path,))

    async def render_audio(
        self,
        model_cfg: dict[str, Any],
        text: str,
        emotion: str = "",
        speed_override: float | None = None,
        max_retries: int = 0,
        total_timeout: float = TTS_TIMEOUT_SEC,
        *,
        style: str = "",
        intensity: float | None = None,
        check_service: SendCheck | None = None,
    ) -> tuple[bytes, str]:
        self._check_open()
        event = current_speech.get()
        if role := model_cfg.get("_expression"):
            delivery = resolve_expression(model_cfg, role, emotion, speed_override, style, intensity)
            emotion, speed_override = delivery["emotion"], delivery["speed"]
            model_cfg = {**model_cfg, "emotion": emotion, "extra": delivery["extra"]}
            step(event, "expression", "resolved", strength=delivery.get("strength", {}),
                 notes=delivery.get("notes", []))

        args = model_cfg, text, emotion, speed_override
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
                self._prepare_custom_tts_request, *args, paths=lambda result: result.encoded.cleanup_paths,
            )
        else:
            prepared = self._prepare_custom_tts_request(*args)
        try:
            provider = codec(prepared.protocol)
            if getattr(provider, "LOCAL_ASYNC", False):
                async def run_local():
                    await check()
                    step(event, "request", "synthesize", attempt=1)
                    return await provider.synthesize_local(prepared.request)

                data, extension = await asyncio.wait_for(run_local(), total_timeout)
            else:
                data = await self._request_audio(prepared, provider, max_retries, total_timeout, check)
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

    async def _request_audio(self, prepared: PreparedSpeech, provider, max_retries, total_timeout, check: SendCheck):
        """Spend a single retry budget. Once billed, only retry the download."""
        deadline = time.monotonic() + total_timeout
        event = current_speech.get()
        url = prepared.encoded.url or prepared.request.base_url
        headers, payload = prepared.headers, prepared.encoded.payload
        wire = prepared.encoded.wire_format
        # DashScope wraps even PCM in JSON. StepFun URL mode returns JSON
        # first and only the subsequent GET carries raw audio.
        expect_pcm = wire.startswith("pcm:") and prepared.protocol != "dashscope"
        retries = 0
        download = False
        while True:
            await check()
            start = time.monotonic()
            timeout = min(TTS_PER_ATTEMPT_TIMEOUT_SEC, deadline - start)
            if timeout <= 0:
                raise TimeoutError("自定义 TTS 合成超时")
            step(event, "request", "download" if download else "synthesize", attempt=retries + 1)
            try:
                status, raw = await self.http.request(
                    url, headers=headers, data=payload, timeout=timeout, proxy=prepared.proxy,
                    expect_pcm=expect_pcm, before_send=check,
                )
            except (HTTPStatusError, OSError) as exc:
                status = getattr(exc, "status", None)
                step(event, "request", "failed", start=start, http=status, error=type(exc).__name__)
                backoff = TTS_RETRY_BACKOFF_SEC * (retries + 1)
                # A disconnected/timed-out POST can already be billable even
                # before we see headers. Only the download is safe to replay.
                retryable = (
                    status in TTS_TRANSIENT_HTTP_CODES if status is not None
                    else download or isinstance(exc, ConnectionNotEstablished)
                )
                if (
                    retries >= max_retries
                    or not retryable
                    or deadline - time.monotonic() <= backoff + 2.5
                ):
                    raise
                retries += 1
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 语音服务暂时不可用，{backoff:.1f}s 后第 {retries} 次重试")
                step(event, "request", "retry", wait_ms=round(backoff * 1000))
                await asyncio.sleep(backoff)
                continue

            step(event, "request", "returned", start=start, http=status)
            if download:
                return self._wrap_pcm_if_needed(raw, wire)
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
            download = True
            expect_pcm = wire.split("|")[-1].startswith("pcm:")
            url, payload = download_url, None
            headers = {"User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}"}

    def provider_model(self, provider, *, options=None, pitch=None):
        """Apply identical voice parameters to chat and studio requests."""
        opts = self.plans.voice if options is None else options
        model = self.catalog.connection_request(provider, opts)
        if options is None and opts.get("_expression"):
            model["_expression"] = opts["_expression"]
        model["emotion"] = str(opts.get("emotion") or "")[:120]
        pitch = opts.get("pitch") if pitch is None else pitch
        if pitch is not None and effective_profile(model["protocol"], model.get("model", "")).get("pitch"):
            model["preview_pitch"] = clamp_int(pitch, 0, -12, 12)
        return model

    async def provider_audio(
        self, provider, text, *, options=None, emotion="", speed=None, pitch=None,
        max_retries=0, total_timeout=TTS_TIMEOUT_SEC, style="", intensity=None,
    ):
        model = self.provider_model(provider, options=options, pitch=pitch)
        return await self.synthesize_with_custom_tts(
            model, text, emotion=str(emotion or model["emotion"])[:120],
            speed_override=speed, style=style, intensity=intensity,
            max_retries=max_retries, total_timeout=total_timeout,
        )
