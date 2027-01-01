"""Connection probes and non-chat previews."""

from __future__ import annotations

import asyncio
import base64
import re
import time

from ..compat import (
    error_response,
    json_response,
    web_request,
)
from ..defaults import (
    AUDIO_MIME_MAP,
    MEANINGFUL_SPEECH_PATTERN,
    TTS_QUEUE_SEC,
    TTS_TIMEOUT_SEC,
)
from ..providers import audio_options, effective_profile
from .catalog import ProviderCatalog, connection_identity
from .errors import SpeechQueueError, preview_error
from .http import PROXY_AUTH_FAILED, HTTPStatusError, ServiceConnectionError, Transport
from .plans import VoicePlans
from .probe import catalog_error, catalog_result, probe_request, reachable
from .settings import Settings
from .synthesis import Synthesizer
from .validation import (
    apply_voice,
    normalize_custom_tts_models,
    normalize_proxy_url,
)


class _ServiceChanged(ValueError):
    pass


class Preview:
    def __init__(
        self,
        *,
        catalog: ProviderCatalog,
        http: Transport,
        plans: VoicePlans,
        settings: Settings,
        synthesis: Synthesizer,
    ):
        self.catalog = catalog
        self.http = http
        self.plans = plans
        self.settings = settings
        self.synthesis = synthesis

    def _service_guard(self, service):
        """A draft can differ from disk. Cancel if the saved connection changes while waiting."""
        kind, key = service

        def identity():
            if kind == "host":
                return self.catalog.provider_identity(self.catalog.connected_provider(key))
            return connection_identity(self.plans.get_active_custom_tts_model(key))

        original = identity()

        async def check():
            if (kind == "host" and not original) or identity() != original:
                raise _ServiceChanged("语音服务已停用或变更，请重新选择服务")

        return check

    def _direct_service(self, raw):
        if not isinstance(raw, dict):
            raise ValueError("缺少连接参数")
        proxy = str(raw.get("proxy") or "").strip()
        if proxy and not normalize_proxy_url(proxy):
            raise ValueError("代理地址格式无效，请以 http:// 或 https:// 开头")
        models = normalize_custom_tts_models([self.settings.resolve_saved_key(raw)])
        if not models:
            raise ValueError("请重新选择语音服务")
        return models[0]

    async def api_catalog(self):
        try:
            return await asyncio.wait_for(self._test_connection(), timeout=TTS_QUEUE_SEC + 12)
        except asyncio.TimeoutError:
            return error_response("连接测试超时，请稍后重试", status_code=504)

    async def _test_connection(self):
        payload = await web_request.json(default=None)
        if not isinstance(payload, dict):
            return error_response("无效的请求数据", status_code=400)
        hosted = payload.get("tts_provider_id")
        if hosted:
            provider = self.catalog.connected_provider(hosted)
            if provider is None:
                return error_response("语音服务不可用", status_code=400)
            try:
                model_cfg = self.catalog.connection_request(provider, {"model_id": payload.get("model_id")})
            except ValueError as exc:
                return error_response(str(exc), status_code=400)
        else:
            try:
                model_cfg = self._direct_service(payload.get("custom_tts_model"))
            except ValueError as exc:
                return error_response(str(exc), status_code=400)
        if not model_cfg.get("base_url") and model_cfg.get("protocol") != "edge_tts":
            return error_response("请先填写 API 地址", status_code=400)

        service = ("host", hosted) if hosted else ("direct", model_cfg["id"])
        check_service = self._service_guard(service)
        try:
            request = probe_request(model_cfg)
        except ValueError:
            return error_response("请检查语音服务地址和协议", status_code=400)

        timeout = 10 if model_cfg["protocol"] == "minimax" else 5
        try:
            # Bound provider traffic using the same per-service queue as an
            # audition, with the same revocation checks and no synthesis path.
            async with self.synthesis.speech_slot(timeout, service=service) as remaining:
                await check_service()
                start = time.monotonic()
                try:
                    status, raw = await asyncio.wait_for(
                        self.http.request(
                            request.url, headers=request.headers, data=request.data,
                            head_only=bool(request.no_catalog), timeout=remaining, max_bytes=2 * 1024 * 1024,
                            proxy=normalize_proxy_url(model_cfg.get("proxy")), before_send=check_service,
                        ),
                        timeout=remaining,
                    )
                except HTTPStatusError as exc:
                    status, raw = exc.status, b""
                await check_service()
                latency_ms = int((time.monotonic() - start) * 1000)
        except SpeechQueueError:
            return error_response("语音服务繁忙，请稍后再试", status_code=503)
        except asyncio.TimeoutError:
            return error_response("请求超时，请检查地址和网络。", status_code=504)
        except ServiceConnectionError as exc:
            return error_response(str(exc), status_code=502)
        except _ServiceChanged as exc:
            return error_response(str(exc), status_code=400)
        except Exception as exc:
            if model_cfg.get("proxy") or re.search(r"proxy|tunnel connection failed", str(exc), re.I):
                return error_response("请检查代理、地址和网络。", status_code=500)
            return error_response("请检查网络和服务地址。", status_code=500)

        # A 407 comes from the proxy, before the target service is reached.
        if status == 407:
            return error_response(PROXY_AUTH_FAILED, status_code=502)
        if request.no_catalog:
            result = reachable(request.no_catalog)
        elif not 200 <= status < 300:
            result = catalog_error(status, model_cfg["protocol"])
        else:
            try:
                result = catalog_result(model_cfg, raw)
            except ValueError as exc:
                result = reachable(str(exc))
        return json_response({**result, "latency_ms": latency_ms})

    async def api_preview_tts(self):
        try:
            return await asyncio.wait_for(self._preview_request(), timeout=TTS_QUEUE_SEC + TTS_TIMEOUT_SEC + 5)
        except asyncio.TimeoutError:
            return error_response("试听超时，请稍后重试", status_code=504)

    async def _preview_request(self):
        payload = await web_request.json(default=None)
        if not isinstance(payload, dict):
            return error_response("无效的请求数据", status_code=400)

        return await self._preview_voice(payload)

    async def _preview_voice(self, payload):
        # The panel chooses an example or the exact line to audition.
        speech_text = payload.get("text")
        if not isinstance(speech_text, str) or not MEANINGFUL_SPEECH_PATTERN.search(speech_text):
            return error_response("请填写有效的试听台词", status_code=400)
        speech_text = speech_text.strip()
        if len(speech_text) > 300:
            return error_response("每段试听台词不能超过 300 字", status_code=400)
        try:
            model, service = self._preview_model(payload)
        except _ServiceChanged:
            return json_response({"conflict": True})
        except (ValueError, TypeError) as exc:
            return error_response(str(exc), status_code=400)
        check_service = self._service_guard(service)
        try:
            async with self.synthesis.speech_slot(TTS_TIMEOUT_SEC, service=service) as remaining:
                audio, extension = await asyncio.wait_for(
                    self.synthesis.render_audio(
                        model, speech_text,
                        total_timeout=remaining, check_service=check_service,
                    ),
                    timeout=remaining,
                )
            return json_response({
                "mime": AUDIO_MIME_MAP.get("." + extension.lower(), "audio/wav"),
                "audio_base64": base64.b64encode(audio).decode("ascii"),
                "text_used": speech_text,
            })
        except SpeechQueueError:
            return error_response("语音服务繁忙，请稍后再试", status_code=503)
        except asyncio.TimeoutError:
            return error_response("试听合成超时，请检查语音服务", status_code=504)
        except _ServiceChanged as exc:
            if "config_revision" in payload:
                return json_response({"conflict": True})
            return error_response(str(exc), status_code=400)
        except Exception as exc:
            return error_response(preview_error(exc, bool(model.get("sample_id"))), status_code=502)

    def _preview_model(self, payload):
        """Accept one service and fixed voice options, never a chat plan."""
        options = payload.get("voice_options")
        direct = payload.get("custom_tts_model")
        hosted = payload.get("tts_provider_id")
        if (not isinstance(options, dict)
                or set(payload) - {"text", "voice_options", "custom_tts_model", "tts_provider_id", "config_revision"}
                or (hosted is not None and "config_revision" in payload)
                or (direct is not None) == (hosted is not None)):
            raise ValueError("试听参数有误，请刷新设置页")
        if hosted is not None:
            provider = self.catalog.connected_provider(hosted)
            if not provider:
                raise ValueError("请先选择可用的语音服务")
            return self.catalog.connection_request(provider, options), ("host", hosted)

        # A temporary online ID was selected under the page's saved configuration.
        # Check before resolving a masked key, even if the endpoint is unchanged.
        if "config_revision" in payload and payload["config_revision"] != self.settings.revision()["body"]:
            raise _ServiceChanged("语音服务已变更，请重新选择音色")
        model = self._direct_service(direct)
        audio = audio_options(effective_profile(model["protocol"], model["model"]), options)
        model = apply_voice(model, {**options, **audio})
        return model, ("direct", model["id"])
