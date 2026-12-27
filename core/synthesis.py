"""Queue admission, request preparation and synthesis retries."""

from __future__ import annotations

import asyncio
import re
import time
import urllib.error
import urllib.request
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

from astrbot.api import logger

from ..compat import (
    aiohttp,
)
from ..defaults import (
    PLUGIN_DISPLAY_NAME,
    PLUGIN_VERSION,
    TTS_CONCURRENCY_LIMIT,
    TTS_PER_ATTEMPT_TIMEOUT_SEC,
    TTS_QUEUE_SEC,
    TTS_RETRY_BACKOFF_SEC,
    TTS_TIMEOUT_SEC,
    TTS_TRANSIENT_HTTP_CODES,
)
from ..providers import SpeechInput, audio_options, codec, effective_profile, endpoint, sanitize_extra
from ..providers.common import pcm16_to_wav_bytes
from .expression import resolve as resolve_expression
from .catalog import ProviderCatalog
from .errors import SpeechQueueFull
from .files import AudioFiles
from .http import Transport
from .library import VoiceLibrary
from .plans import VoicePlans
from .diagnostics import current_speech, step
from .validation import (
    clamp_int,
    normalize_proxy_url,
)


@dataclass(frozen=True, repr=False)
class DeferredSpeech:
    """Store synthesis inputs or a ready audio path on this event, never a coroutine or API key."""
    text: str
    emotion: str = ""
    speed: float | None = None
    audio_path: str = ""
    gkey: tuple[str, str] | str = ""
    style: str = ""
    intensity: float | None = None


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
        self._slots = {}

    @staticmethod
    def _check_audio_result(data: bytes):
        head = data[:128].removeprefix(b"\xef\xbb\xbf").lstrip().lower()
        if not data or head.startswith((b"{", b"[{", b"<!doctype", b"<html", b"<?xml", b"<error")):
            raise RuntimeError("语音服务未返回有效音频")

    @asynccontextmanager
    async def speech_slot(self, budget=TTS_TIMEOUT_SEC, event=None, *, queued=0.0, service=None):
        """One FIFO per connection. Waiting never spends the synthesis budget."""
        start = time.monotonic() - queued
        voice = self.plans.voice
        key = service or (("direct", voice["active_custom_tts_id"]) if voice.get("active_custom_tts_id")
                          else ("host", voice.get("tts_provider_id")))
        limit = clamp_int(self.plans.config.get("tts_concurrency"), TTS_CONCURRENCY_LIMIT, 1, 32)
        if key not in self._slots:
            self._slots[key] = [asyncio.Semaphore(limit), 0]
        slot = self._slots[key]
        if slot[1] >= limit + 64:
            step(event, "queue", "busy", start=start)
            raise SpeechQueueFull("排队已满")
        slot[1] += 1
        try:
            try:
                await asyncio.wait_for(slot[0].acquire(), TTS_QUEUE_SEC - queued)
            except asyncio.TimeoutError:
                step(event, "queue", "expired", start=start)
                raise SpeechQueueFull("排队超时") from None
            token = current_speech.set(event)
            try:
                step(event, "queue", "ready", start=start, service=key[1], limit=limit)
                if self.plans.closing or (event is not None and not self.plans.still_allowed(event)):
                    raise RuntimeError("语音权限已变更")
                yield budget
            finally:
                current_speech.reset(token)
                slot[0].release()
        finally:
            slot[1] -= 1
            if not slot[1]:
                self._slots.pop(key, None)

    def _prepare_custom_tts_request(
        self,
        model_cfg: dict[str, Any],
        text: str,
        emotion: str = "",
        speed_override: float | None = None,
    ) -> tuple[str, dict[str, str], bytes, str, str, str, SpeechInput, tuple[str, ...]]:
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
        final_url = encoded.url or url
        return (
            final_url,
            headers,
            encoded.payload,
            protocol,
            encoded.extension,
            encoded.wire_format,
            request,
            encoded.cleanup_paths,
        )

    def _cleanup_paths(self, paths: tuple[str, ...]):
        for p in paths:
            self.files.safe_remove_file_sync(p)

    @staticmethod
    def _wrap_pcm_if_needed(audio_bytes: bytes, wire_format: str) -> bytes:
        inner = wire_format.split("|")[-1]
        if inner.startswith("pcm:") and not (
            len(audio_bytes) > 12 and audio_bytes[:4] == b"RIFF" and audio_bytes[8:12] == b"WAVE"
        ):
            sr = int(inner.split(":", 1)[1])
            return pcm16_to_wav_bytes(audio_bytes, sr)
        return audio_bytes

    def _parse_custom_tts_response(
        self, protocol: str, raw_resp: bytes, wire_format: str
    ) -> tuple[bytes, str, bool]:
        """解析自定义 TTS 响应，返回 (audio_bytes, download_url, is_filtered)。"""
        return codec(protocol).decode(raw_resp, wire_format)

    def _synthesize_custom_tts_sync(
        self,
        model_cfg: dict[str, Any],
        text: str,
        emotion: str = "",
        speed_override: float | None = None,
        max_retries: int = 0,
        total_timeout: float = TTS_TIMEOUT_SEC,
    ) -> str:
        prepared = self._prepare_custom_tts_request(
            model_cfg, text, emotion, speed_override
        )
        url, headers, payload_bytes, protocol, out_ext, wire_format, _, cleanup_paths = prepared
        try:
            retry_limit = max(0, int(max_retries))
            deadline = time.monotonic() + max(5.0, float(total_timeout))
            proxy = normalize_proxy_url(model_cfg.get("proxy"))
            audio_bytes = b""

            # Keep the successful synthesis URL across retries within the same budget.
            dl_url = ""
            for attempt in range(retry_limit + 1):
                remaining = deadline - time.monotonic()
                if remaining < 1.5:
                    raise TimeoutError("自定义 TTS 合成超时")
                req_timeout = min(TTS_PER_ATTEMPT_TIMEOUT_SEC, remaining)
                try:
                    if not dl_url:
                        request_start = time.monotonic()
                        step(current_speech.get(), "request", "synthesize", attempt=attempt + 1)
                        req_obj = urllib.request.Request(url, data=payload_bytes, method="POST")
                        for header, value in headers.items():
                            req_obj.add_unredirected_header(header, value)
                        with self.http.open_urllib(req_obj, timeout=req_timeout, proxy=proxy) as resp:
                            raw_resp = self.http.read_urllib_bytes_limited(resp)
                            step(current_speech.get(), "request", "returned", start=request_start, http=resp.status)

                        audio_bytes, dl_url, is_filtered = self._parse_custom_tts_response(
                            protocol, raw_resp, wire_format
                        )
                        if is_filtered:
                            raise RuntimeError("语音服务请求被内容过滤拦截")
                    if dl_url:
                        request_start = time.monotonic()
                        step(current_speech.get(), "request", "download", attempt=attempt + 1)
                        dl_req = urllib.request.Request(
                            dl_url,
                            headers={"User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}"},
                        )
                        dl_timeout = min(TTS_PER_ATTEMPT_TIMEOUT_SEC, max(0.01, deadline - time.monotonic()))
                        with self.http.open_urllib(dl_req, timeout=dl_timeout, proxy=proxy) as dl_resp:
                            audio_bytes = self._wrap_pcm_if_needed(
                                self.http.read_urllib_bytes_limited(dl_resp), wire_format
                            )
                            step(current_speech.get(), "request", "returned", start=request_start, http=dl_resp.status)
                    break
                except urllib.error.HTTPError as exc:
                    step(current_speech.get(), "request", "failed", start=request_start, http=exc.code)
                    err_body = ""
                    try:
                        err_body = exc.read(1024).decode("utf-8", errors="replace")[:300]
                    except Exception:
                        pass

                    if (
                        exc.code in TTS_TRANSIENT_HTTP_CODES
                        and attempt < retry_limit
                        and (deadline - time.monotonic()) > (TTS_RETRY_BACKOFF_SEC * (attempt + 1)) + 2.5
                    ):
                        backoff = TTS_RETRY_BACKOFF_SEC * (attempt + 1)
                        logger.warning(
                            f"[{PLUGIN_DISPLAY_NAME}] TTS 遇到瞬时错误 HTTP {exc.code}，{backoff:.1f}s 后第 {attempt + 1} 次重试..."
                        )
                        step(current_speech.get(), "request", "retry", wait_ms=round(backoff * 1000))
                        time.sleep(backoff)
                        continue

                    raise RuntimeError(
                        f"自定义 TTS 接口返回 HTTP {exc.code}: {err_body or exc.reason}"
                    ) from exc
                except (urllib.error.URLError, TimeoutError, OSError) as exc:
                    if (
                        attempt < retry_limit
                        and (deadline - time.monotonic()) > (TTS_RETRY_BACKOFF_SEC * (attempt + 1)) + 2.5
                    ):
                        backoff = TTS_RETRY_BACKOFF_SEC * (attempt + 1)
                        logger.warning(
                            f"[{PLUGIN_DISPLAY_NAME}] TTS 网络异常 ({type(exc).__name__})，{backoff:.1f}s 后第 {attempt + 1} 次重试..."
                        )
                        step(current_speech.get(), "request", "retry", wait_ms=round(backoff * 1000))
                        time.sleep(backoff)
                        continue
                    if isinstance(exc, TimeoutError) or isinstance(getattr(exc, "reason", None), TimeoutError):
                        raise TimeoutError("自定义 TTS 合成超时") from exc
                    raise RuntimeError(f"自定义 TTS 网络请求失败: {exc}") from exc

            self._check_audio_result(audio_bytes)
            return self.files.write_temp_audio_sync(audio_bytes, out_ext)
        finally:
            if cleanup_paths:
                self._cleanup_paths(cleanup_paths)

    async def synthesize_with_custom_tts(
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
    ) -> str:
        event = current_speech.get()
        delivery = {}
        if role := model_cfg.get("_expression"):
            delivery = resolve_expression(model_cfg, role, emotion, speed_override, style, intensity)
            emotion, speed_override = delivery["emotion"], delivery["speed"]
            model_cfg = {**model_cfg, "emotion": emotion, "extra": delivery["extra"]}
        if delivery:
            step(event, "expression", "resolved", strength=delivery.get("strength", {}),
                 notes=delivery.get("notes", []))
        proto = str(model_cfg.get("protocol") or "fish_audio").lower()
        provider = codec(proto)
        if getattr(provider, "LOCAL_ASYNC", False):
            prepared = self._prepare_custom_tts_request(
                model_cfg, text, emotion, speed_override
            )
            _, _, _, _, _, _, req_input, _ = prepared
            step(event, "request", "synthesize", attempt=1)
            data, out_ext = await asyncio.wait_for(provider.synthesize_local(req_input), timeout=total_timeout)
            self._check_audio_result(data)
            if self.plans.closing:
                raise RuntimeError("插件已卸载")
            return await asyncio.to_thread(self.files.write_temp_audio_sync, data, out_ext)

        session = self.http.get_http_session()
        if session is None:
            return await asyncio.to_thread(
                self._synthesize_custom_tts_sync,
                model_cfg,
                text,
                emotion,
                speed_override,
                max_retries,
                total_timeout,
            )

        prepared = (
            await asyncio.to_thread(
                self._prepare_custom_tts_request,
                model_cfg,
                text,
                emotion,
                speed_override,
            )
            if model_cfg.get("sample_id")
            else self._prepare_custom_tts_request(model_cfg, text, emotion, speed_override)
        )
        _, _, _, _, out_ext, _, _, cleanup_paths = prepared
        try:
            proxy = normalize_proxy_url(model_cfg.get("proxy"))
            data = await self._request_audio(session, prepared, max_retries, total_timeout, proxy=proxy)
            if self.plans.closing:
                raise RuntimeError("插件已卸载")
            return await asyncio.to_thread(self.files.write_temp_audio_sync, data, out_ext)
        finally:
            if cleanup_paths:
                await asyncio.to_thread(self._cleanup_paths, cleanup_paths)

    async def _request_audio(self, session, prepared, max_retries, total_timeout, *, proxy: str = ""):
        url, headers, payload_bytes, protocol, out_ext, wire_format, _, _ = prepared
        retry_limit = max(0, int(max_retries))
        deadline = time.monotonic() + max(5.0, float(total_timeout))
        proxy_arg = proxy or None
        audio_bytes = b""

        # Keep the successful synthesis URL across retries within the same budget.
        dl_url = ""
        for attempt in range(retry_limit + 1):
            remaining = deadline - time.monotonic()
            if remaining < 1.5:
                raise TimeoutError("自定义 TTS 合成超时")
            req_timeout = aiohttp.ClientTimeout(total=min(TTS_PER_ATTEMPT_TIMEOUT_SEC, remaining))
            try:
                retry_backoff: float | None = None
                if not dl_url:
                    request_start = time.monotonic()
                    step(current_speech.get(), "request", "synthesize", attempt=attempt + 1)
                    async with session.post(
                        url,
                        data=payload_bytes,
                        headers=headers,
                        timeout=req_timeout,
                        allow_redirects=False,
                        proxy=proxy_arg,
                    ) as resp:
                        if resp.status >= 300:
                            step(current_speech.get(), "request", "failed", start=request_start, http=resp.status)
                        if 300 <= resp.status < 400:
                            raise RuntimeError("请填写最终的 TTS 接口地址")
                        if resp.status >= 400:
                            err_body = (await resp.content.read(1024)).decode("utf-8", errors="replace")[:300]
                            if (
                                resp.status in TTS_TRANSIENT_HTTP_CODES
                                and attempt < retry_limit
                                and (deadline - time.monotonic())
                                > (TTS_RETRY_BACKOFF_SEC * (attempt + 1)) + 2.5
                            ):
                                retry_backoff = TTS_RETRY_BACKOFF_SEC * (attempt + 1)
                                logger.warning(
                                    f"[{PLUGIN_DISPLAY_NAME}] TTS 遇到瞬时错误 HTTP {resp.status}，{retry_backoff:.1f}s 后第 {attempt + 1} 次重试..."
                                )
                            else:
                                raise RuntimeError(
                                    f"自定义 TTS 接口返回 HTTP {resp.status}: {err_body or resp.reason}"
                                )
                        else:
                            raw_resp = await self.http.read_aiohttp_bytes_limited(resp)
                            step(current_speech.get(), "request", "returned", start=request_start, http=resp.status)

                    if retry_backoff is not None:
                        step(current_speech.get(), "request", "retry", wait_ms=round(retry_backoff * 1000))
                        await asyncio.sleep(retry_backoff)
                        continue

                    audio_bytes, dl_url, is_filtered = self._parse_custom_tts_response(
                        protocol, raw_resp, wire_format
                    )
                    if is_filtered:
                        raise RuntimeError("语音服务请求被内容过滤拦截")
                if dl_url:
                    request_start = time.monotonic()
                    step(current_speech.get(), "request", "download", attempt=attempt + 1)
                    dl_timeout = aiohttp.ClientTimeout(
                        total=min(TTS_PER_ATTEMPT_TIMEOUT_SEC, max(0.01, deadline - time.monotonic()))
                    )
                    async with session.get(
                        dl_url,
                        headers={"User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}"},
                        timeout=dl_timeout,
                        proxy=proxy_arg,
                    ) as dl_resp:
                        if dl_resp.status >= 400:
                            step(current_speech.get(), "request", "failed", start=request_start, http=dl_resp.status)
                        if (dl_resp.status in TTS_TRANSIENT_HTTP_CODES
                                and attempt < retry_limit
                                and deadline - time.monotonic() > TTS_RETRY_BACKOFF_SEC * (attempt + 1) + 2.5):
                            retry_backoff = TTS_RETRY_BACKOFF_SEC * (attempt + 1)
                        elif dl_resp.status >= 400:
                            raise RuntimeError(f"音频下载失败 HTTP {dl_resp.status}")
                        else:
                            audio_bytes = self._wrap_pcm_if_needed(
                                await self.http.read_aiohttp_bytes_limited(dl_resp), wire_format
                            )
                            step(current_speech.get(), "request", "returned", start=request_start, http=dl_resp.status)
                    if retry_backoff is not None:
                        step(current_speech.get(), "request", "retry", wait_ms=round(retry_backoff * 1000))
                        await asyncio.sleep(retry_backoff)
                        continue
                break
            except (aiohttp.ClientError, asyncio.TimeoutError, TimeoutError, OSError) as exc:
                if (
                    attempt < retry_limit
                    and (deadline - time.monotonic()) > (TTS_RETRY_BACKOFF_SEC * (attempt + 1)) + 2.5
                ):
                    backoff = TTS_RETRY_BACKOFF_SEC * (attempt + 1)
                    logger.warning(
                        f"[{PLUGIN_DISPLAY_NAME}] TTS 网络异常 ({type(exc).__name__})，{backoff:.1f}s 后第 {attempt + 1} 次重试..."
                    )
                    step(current_speech.get(), "request", "retry", wait_ms=round(backoff * 1000))
                    await asyncio.sleep(backoff)
                    continue
                if isinstance(exc, (asyncio.TimeoutError, TimeoutError)):
                    raise TimeoutError("自定义 TTS 合成超时") from exc
                raise RuntimeError(f"自定义 TTS 网络请求失败: {exc}") from exc

        self._check_audio_result(audio_bytes)
        return audio_bytes

    async def provider_audio(
        self,
        provider,
        text,
        *,
        options=None,
        emotion="",
        speed=None,
        pitch=None,
        max_retries=0,
        total_timeout=TTS_TIMEOUT_SEC,
        preview=False,
        style="", intensity=None,
    ):
        opts = self.plans.voice if options is None else options
        model = self.catalog.connection_request(provider, opts)
        if options is None and opts.get("_expression"):
            model.update(_expression=opts["_expression"], emotion=opts.get("emotion", ""))
        if pitch is None:
            pitch = opts.get("pitch")
        if not emotion:
            emotion = opts.get("emotion", "")
        if effective_profile(model["protocol"], model.get("model", "")).get("pitch") and pitch is not None:
            model["preview_pitch"] = clamp_int(pitch, 0, -12, 12)
        try:
            return await self.synthesize_with_custom_tts(
                model,
                text,
                emotion=str(emotion or "")[:120],
                speed_override=speed,
                style=style, intensity=intensity,
                max_retries=max_retries,
                total_timeout=total_timeout,
            )
        except asyncio.TimeoutError:
            raise
        except Exception:
            if preview:
                # Only _preview_voice receives the original exception for classification.
                raise
            # 语音服务错误响应可能包含请求凭据，避免向页面或日志转发。
            raise RuntimeError("合成失败，请检查 API 连接、模型和音色 ID") from None
