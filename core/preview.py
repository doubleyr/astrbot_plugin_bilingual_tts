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
    PREVIEW_SAMPLES,
    SAME_LANG_ALIASES,
    SAME_LANG_LABEL,
    TTS_QUEUE_SEC,
    TTS_TIMEOUT_SEC,
)
from ..providers import audio_options, effective_profile
from .catalog import ProviderCatalog, connection_identity
from .cleaning import SpeechCleaner
from .errors import SpeechQueueFull, preview_error
from .http import HTTPStatusError, Transport
from .plans import VoicePlans
from .probe import catalog_request, catalog_result, preview_required
from .settings import Settings
from .synthesis import Synthesizer
from .validation import (
    clamp_int,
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
        cleaning: SpeechCleaner,
        http: Transport,
        plans: VoicePlans,
        settings: Settings,
        synthesis: Synthesizer,
    ):
        self.catalog = catalog
        self.cleaning = cleaning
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

    async def api_ping_custom_tts(self):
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
            raw_model = payload.get("custom_tts_model")
            if isinstance(raw_model, dict):
                raw_proxy = str(raw_model.get("proxy") or "").strip()
                if raw_proxy and not normalize_proxy_url(raw_proxy):
                    return error_response("代理地址格式无效，请以 http:// 或 https:// 开头", status_code=400)
            try:
                model = self.settings.resolve_saved_key(raw_model)
            except ValueError as exc:
                return error_response(str(exc), status_code=400)
            normalized = normalize_custom_tts_models([model])
            if not normalized:
                return error_response("缺少连接参数", status_code=400)
            model_cfg = normalized[0]
        if not model_cfg.get("base_url") and model_cfg.get("protocol") != "edge_tts":
            return error_response("请先填写 API 地址", status_code=400)

        service = ("host", hosted) if hosted else ("direct", model_cfg["id"])
        check_service = self._service_guard(service)
        try:
            request = catalog_request(model_cfg)
        except ValueError:
            if model_cfg["protocol"] == "minimax" and not model_cfg.get("api_key"):
                return error_response("MiniMax 需要填写 API Key", status_code=400)
            return error_response("请检查语音服务地址和协议", status_code=400)
        if request is None:
            return json_response(preview_required("当前配置不支持单独查询目录，未发送请求"))

        url, headers, data = request
        timeout = 10 if model_cfg["protocol"] == "minimax" else 5
        try:
            # Bound provider traffic using the same per-service queue as an
            # audition, with the same revocation checks and no synthesis path.
            async with self.synthesis.speech_slot(timeout, service=service) as remaining:
                await check_service()
                start = time.monotonic()
                _, raw = await asyncio.wait_for(
                    self.http.request(
                        url, headers=headers, data=data, timeout=remaining, max_bytes=2 * 1024 * 1024,
                        proxy=normalize_proxy_url(model_cfg.get("proxy")), before_send=check_service,
                    ),
                    timeout=remaining,
                )
                await check_service()
                latency_ms = int((time.monotonic() - start) * 1000)
        except SpeechQueueFull:
            return error_response("语音服务繁忙，请稍后再试", status_code=503)
        except asyncio.TimeoutError:
            return error_response("目录查询超时，请检查接口地址、代理或网络", status_code=504)
        except _ServiceChanged as exc:
            return error_response(str(exc), status_code=400)
        except HTTPStatusError as exc:
            if exc.status in (404, 405, 501):
                return json_response(preview_required(f"目录接口不可用（HTTP {exc.status}），请检查地址"))
            if exc.status in (401, 403):
                if model_cfg["protocol"] == "edge_tts":
                    return error_response("Edge TTS 音色目录访问受限，请检查网络和代理", status_code=400)
                return error_response("目录鉴权失败或访问受限，请检查密钥和目录权限", status_code=400)
            if 300 <= exc.status < 400 or exc.status == 429:
                return error_response(preview_error(exc), status_code=400)
            return error_response(f"目录查询失败（HTTP {exc.status}），请检查地址和协议或稍后重试", status_code=400)
        except Exception as exc:
            if model_cfg.get("proxy") or re.search(r"proxy|tunnel connection failed", str(exc), re.I):
                return error_response("目录查询失败，请检查代理、接口地址及网络", status_code=500)
            return error_response("目录查询失败，请检查网络、接口地址及协议", status_code=500)

        try:
            result = catalog_result(model_cfg, raw)
        except ValueError as exc:
            return error_response(str(exc), status_code=400)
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

        if "expression_test" in payload:
            return error_response("此试听方式已停用，请刷新设置页", status_code=400)

        # 试听使用独立参数，兼容旧版请求中附带的清洗规则。
        adv = payload.get("advanced")
        if not isinstance(adv, dict):
            return await self._preview_voice(payload)
        try:
            parsed = self.settings.parse_config({"advanced": adv, "custom_tts_models": []})
        except (TypeError, ValueError, OverflowError) as exc:
            return error_response(str(exc), status_code=400)
        token = self.plans.turn_voice.set(parsed)
        try:
            return await self._preview_voice(payload)
        finally:
            self.plans.turn_voice.reset(token)

    async def _preview_voice(self, payload):
        use_advanced = bool(payload.get("enable_advanced_tts", self.plans.get_enable_advanced_tts()))
        provider_id = str(payload.get("tts_provider_id", "") or "").strip()
        try:
            model, service = self._preview_model(payload, use_advanced, provider_id)
        except ValueError as exc:
            return error_response(str(exc), status_code=400)
        if "emotion" in payload:
            model["emotion"] = str(payload["emotion"] or "")[:120]
        check_service = self._service_guard(service)
        speech_text = str(payload.get("text") or "").strip()[:500]
        if not speech_text:
            language = str(payload.get("voice_language") or self.plans.get_target_language()).strip()[:64]
            if language.lower() in SAME_LANG_ALIASES:
                language = SAME_LANG_LABEL
            speech_text = PREVIEW_SAMPLES.get(language)
            if not speech_text:
                return error_response("当前语言暂无示例，请填写试听台词", status_code=400)

        if self.plans.get_enable_text_clean():
            speech_text = self.cleaning.clean_speech_text(speech_text)
        if not speech_text or not MEANINGFUL_SPEECH_PATTERN.search(speech_text):
            return error_response("清洗后没有可朗读的有效文本，请换一句试试", status_code=400)
        if len(speech_text) > 300:
            speech_text = speech_text[:300]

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
        except SpeechQueueFull:
            return error_response("语音服务繁忙，请稍后再试", status_code=503)
        except asyncio.TimeoutError:
            return error_response("试听合成超时，请检查语音服务", status_code=504)
        except _ServiceChanged as exc:
            return error_response(str(exc), status_code=400)
        except Exception as exc:
            return error_response(preview_error(exc, bool(model.get("sample_id"))), status_code=502)

    def _preview_model(self, payload, use_advanced, provider_id):
        """Resolve a saved connection or an unsaved voice draft."""
        if use_advanced:
            inline = payload.get("custom_tts_model")
            if isinstance(inline, dict):
                raw = self.settings.resolve_saved_key(inline)
                normalized = normalize_custom_tts_models([raw])
                if not normalized:
                    raise ValueError("请重新选择自定义模型")
                model = normalized[0]
                proto, name = model["protocol"], model.get("model", "")
                model.update(audio_options(proto, raw, name))
                model["sample_id"] = raw.get("sample_id")
                model["sample_text"] = raw.get("sample_text")
                if isinstance(raw.get("extra"), dict):
                    model["extra"] = raw["extra"]
                if effective_profile(proto, name).get("pitch"):
                    model["preview_pitch"] = clamp_int(payload.get("pitch"), 0, -12, 12)
                return model, ("direct", model["id"])
            custom_id = str(payload.get("custom_tts_id") or "").strip()
            model = self.plans.get_active_custom_tts_model(custom_id)
            if model:
                return model, ("direct", model["id"])
            if custom_id:
                raise ValueError("请重新选择自定义模型")

        provider = self.catalog.connected_provider(provider_id)
        if not provider:
            raise ValueError("请先选择可用的语音服务")
        options = payload.get("voice_options")
        model = self.synthesis.provider_model(
            provider, options=options if isinstance(options, dict) else {}, pitch=payload.get("pitch")
        )
        return model, ("host", provider_id)
