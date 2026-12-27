"""Connection probes and non-chat previews."""

from __future__ import annotations

import asyncio
import base64
import json
import re
import time
from typing import Any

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
from ..providers import (
    audio_options,
    effective_profile,
    endpoint,
    minimax,
)
from ..providers.common import response_object
from .catalog import ProviderCatalog, connection_identity
from .cleaning import SpeechCleaner
from .errors import SpeechQueueFull, preview_error
from .http import HTTPStatusError, Transport
from .plans import VoicePlans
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

    async def _ping_minimax_async(self, model_cfg: dict[str, Any], check_service) -> dict[str, Any]:
        url, headers, payload = minimax.ping_params(model_cfg)
        _, raw = await self.http.request(
            url, headers=headers, data=payload, timeout=10,
            proxy=normalize_proxy_url(model_cfg.get("proxy")), before_send=check_service,
        )
        return minimax.ping_result(response_object(raw))

    async def _discover_models(self, cfg, check_service):
        """只查询提供兼容模型目录的协议。目录成功不代表具备合成权限。"""
        proto = cfg.get("protocol")
        if proto not in ("openai", "mimo", "stepfun", "elevenlabs", "gemini"):
            return []
        address = endpoint(cfg["base_url"], proto)
        headers = {"Accept": "application/json"}
        key = cfg.get("api_key")
        if proto == "elevenlabs":
            url = address.removesuffix("/text-to-speech") + "/models"
            if key:
                headers["xi-api-key"] = key
        elif proto == "gemini":
            url = address.split(":generateContent")[0]
            if not url.endswith("/models"):
                url = url.rstrip("/") + "/v1beta/models"
            if key:
                headers["x-goog-api-key"] = key
        else:
            url = address.rsplit("/", 2)[0] + "/models"
            if key:
                headers["Authorization"] = "Bearer " + key
                if proto == "mimo":
                    headers["api-key"] = key
        try:
            _, raw = await self.http.request(
                url, headers=headers, timeout=5, proxy=normalize_proxy_url(cfg.get("proxy")),
                max_bytes=2 * 1024 * 1024, before_send=check_service,
            )
        except HTTPStatusError:
            return []  # A synthesis endpoint may not provide a model directory.
        data = json.loads(raw)
        rows = data.get("data", data.get("models")) if isinstance(data, dict) else data
        if not isinstance(rows, list):
            return []
        ids = {}
        for row in rows:
            if isinstance(row, dict):
                name = row.get("id") or row.get("model_id") or row.get("name")
            else:
                name = row
            if isinstance(name, str):
                name = name.strip().removeprefix("models/")
                if 0 < len(name) <= 120 and name != key:
                    if proto == "gemini" and "tts" not in name.lower():
                        continue
                    ids[name] = None
        return sorted(
            ids, key=lambda n: (not re.search(r"tts|speech|voice|cosy|audio|eleven", n, re.I), n.lower())
        )[:500]

    async def api_ping_custom_tts(self):
        try:
            return await asyncio.wait_for(self._test_connection(), timeout=TTS_QUEUE_SEC + 19)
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
        t0 = time.monotonic()
        try:
            try:
                models = await asyncio.wait_for(self._discover_models(model_cfg, check_service), timeout=5)
            except _ServiceChanged:
                raise
            except Exception:
                models = []
            await check_service()
            if models:
                return json_response(
                    {"ok": True, "models": models, "latency_ms": int((time.monotonic() - t0) * 1000)}
                )
            if model_cfg.get("protocol") == "minimax":
                if not model_cfg.get("api_key"):
                    return error_response("MiniMax 需要填写 API Key", status_code=400)
                info = await asyncio.wait_for(
                    self._ping_minimax_async(model_cfg, check_service),
                    timeout=12.0,
                )
                latency_ms = int((time.monotonic() - t0) * 1000)
                return json_response({"ok": True, "latency_ms": latency_ms, **info})

            async with self.synthesis.speech_slot(13.0, service=service) as remaining:
                audio, _ = await asyncio.wait_for(
                    self.synthesis.render_audio(
                        model_cfg, "你好", total_timeout=min(12.0, remaining), check_service=check_service
                    ),
                    timeout=remaining,
                )
            latency_ms = int((time.monotonic() - t0) * 1000)
            return json_response(
                {"ok": True, "latency_ms": latency_ms, "detail": f"已返回 {len(audio) / 1024:.1f} KB 音频"}
            )
        except SpeechQueueFull:
            return error_response("语音服务繁忙，请稍后再试", status_code=503)
        except asyncio.TimeoutError:
            return error_response("连通测试超时（>12s），请检查接口地址、代理或网络", status_code=504)
        except _ServiceChanged as exc:
            return error_response(str(exc), status_code=400)
        except (ValueError, RuntimeError) as exc:
            return error_response(preview_error(exc).replace("试听", "连接测试"), status_code=400)
        except Exception as exc:
            if model_cfg.get("proxy") or re.search(r"proxy|tunnel connection failed", str(exc), re.I):
                return error_response("连接测试失败，请检查代理地址、端口、接口地址及密钥", status_code=500)
            return error_response("连接测试失败，请检查地址、密钥及模型 ID", status_code=500)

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
