"""Connection probes and non-chat previews."""

from __future__ import annotations

import asyncio
import base64
import json
import math
import re
import time
from typing import Any

from astrbot.api import logger
from astrbot.api.star import Context

from ..compat import (
    error_response,
    json_response,
    web_request,
)
from ..defaults import (
    AUDIO_MIME_MAP,
    MEANINGFUL_SPEECH_PATTERN,
    PLUGIN_DISPLAY_NAME,
    PREVIEW_SAMPLES,
    PREVIEW_TRANSLATE_TIMEOUT_SEC,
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
    sanitize_extra,
)
from ..providers.common import response_object
from . import expression
from .catalog import ProviderCatalog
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


class Preview:
    def __init__(
        self,
        *,
        context: Context,
        catalog: ProviderCatalog,
        cleaning: SpeechCleaner,
        http: Transport,
        plans: VoicePlans,
        settings: Settings,
        synthesis: Synthesizer,
    ):
        self.context = context
        self.catalog = catalog
        self.cleaning = cleaning
        self.http = http
        self.plans = plans
        self.settings = settings
        self.synthesis = synthesis

    async def _translate_for_preview(self, text: str, target_lang: str) -> str:
        if not hasattr(self.context, "llm_generate"):
            return text
        chat_id = ""
        if hasattr(self.context, "get_current_chat_provider_id"):
            try:
                chat_id = str(await self.context.get_current_chat_provider_id(umo="") or "").strip()
            except Exception:
                chat_id = ""
        if not chat_id:
            chats = self.catalog.list_chat_providers()
            if chats:
                chat_id = chats[0]["id"]
        if not chat_id:
            return text

        prompt = (
            f"请把下面这句话转换成自然、口语化的{target_lang}台词，"
            f"只输出转换后的台词本身，不要任何解释、引号或动作描写：\n{text}"
        )
        try:
            resp = await asyncio.wait_for(
                self.context.llm_generate(chat_provider_id=chat_id, prompt=prompt),
                timeout=PREVIEW_TRANSLATE_TIMEOUT_SEC,
            )
            out = str(getattr(resp, "completion_text", "") or "").strip()
            return out if out else text
        except asyncio.TimeoutError:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 试听转换语言超时")
            return text
        except Exception as e:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 试听转换语言失败 ({type(e).__name__})")
            return text

    async def _ping_minimax_async(self, model_cfg: dict[str, Any]) -> dict[str, Any]:
        url, headers, payload = minimax.ping_params(model_cfg)
        _, raw = await self.http.request(
            url, headers=headers, data=payload, timeout=10,
            proxy=normalize_proxy_url(model_cfg.get("proxy")),
        )
        return minimax.ping_result(response_object(raw))

    async def _discover_models(self, cfg):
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
                max_bytes=2 * 1024 * 1024,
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
            except ValueError:
                return error_response("请检查 AstrBot 语音服务地址", status_code=400)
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

        t0 = time.monotonic()
        try:
            try:
                models = await asyncio.wait_for(self._discover_models(model_cfg), timeout=5)
            except Exception:
                models = []
            if models:
                return json_response(
                    {"ok": True, "models": models, "latency_ms": int((time.monotonic() - t0) * 1000)}
                )
            if model_cfg.get("protocol") == "minimax":
                if not model_cfg.get("api_key"):
                    return error_response("MiniMax 需要填写 API Key", status_code=400)
                info = await asyncio.wait_for(
                    self._ping_minimax_async(model_cfg),
                    timeout=12.0,
                )
                latency_ms = int((time.monotonic() - t0) * 1000)
                return json_response({"ok": True, "latency_ms": latency_ms, **info})

            service = ("host", hosted) if hosted else ("direct", model_cfg["id"])
            async with self.synthesis.speech_slot(13.0, service=service) as remaining:
                audio, _ = await asyncio.wait_for(
                    self.synthesis.render_audio(model_cfg, "你好", total_timeout=min(12.0, remaining)),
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
        except (ValueError, HTTPStatusError) as exc:
            return error_response(preview_error(exc).replace("试听", "连接测试"), status_code=400)
        except Exception as exc:
            if model_cfg.get("proxy") or re.search(r"proxy|tunnel connection failed", str(exc), re.I):
                return error_response("连接测试失败，请检查代理地址、端口、接口地址及密钥", status_code=500)
            return error_response("连接测试失败，请检查地址、密钥及模型 ID", status_code=500)

    async def api_preview_tts(self):
        try:
            return await asyncio.wait_for(self._preview_request(), timeout=TTS_QUEUE_SEC + 35)
        except asyncio.TimeoutError:
            return error_response("试听超时，请稍后重试", status_code=504)

    async def _preview_request(self):
        payload = await web_request.json(default=None)
        if not isinstance(payload, dict):
            return error_response("无效的请求数据", status_code=400)

        if "expression_test" in payload:
            return await self._expression_test(payload)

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

    async def _expression_test(self, payload):
        """Look up saved voices server-side or resolve an unsaved studio draft. Dry runs never translate, synthesize or load clips."""
        try:
            role = expression.validate(payload["expression_test"])
            raw_draft = payload.get("voice_draft")
            if isinstance(raw_draft, dict):
                voice = raw_draft
                is_draft = True
            else:
                voice = next((v for v in self.settings.config.get("voice_presets") or []
                              if v.get("id") == payload.get("voice_ref")), None)
                is_draft = False
            if not voice or voice.get("tone_missing") or not (
                str(voice.get("voice_id") or "").strip()
                or voice.get("sample_id")
                or voice.get("use_default_tone")
            ):
                raise ValueError("请先选择音色" if is_draft else "请先保存声音并选择音色")
            cid = str(voice.get("active_custom_tts_id") or "").strip()
            inline_model = payload.get("custom_tts_model") if is_draft else None
            if cid or isinstance(inline_model, dict):
                # Use the same connection snapshot and saved-key checks as ordinary preview.
                # A new model, proxy or key may still be waiting for config/save.
                if isinstance(inline_model, dict):
                    if cid and inline_model.get("id") != cid:
                        raise ValueError("声音与语音服务不匹配，请重新选择服务")
                    resolved = self.settings.resolve_saved_key(inline_model)
                    normalized = normalize_custom_tts_models([resolved])
                    base_model = normalized[0] if normalized else None
                else:
                    base_model = self.plans.get_active_custom_tts_model(cid)
                if not base_model:
                    raise ValueError("请先选择或保存语音服务")
                service = ("direct", base_model["id"])
                if is_draft:
                    clean_voice = {
                        "voice_id": str(voice.get("voice_id") or "").strip()[:200],
                        "sample_id": str(voice.get("sample_id") or "").strip()[:120],
                        "sample_text": str(voice.get("sample_text") or "").strip()[:2000],
                        "emotion": str(voice.get("emotion") or "").strip()[:120],
                    }
                    prof = effective_profile(base_model["protocol"], base_model.get("model", ""))
                    if prof.get("speed") and voice.get("speed") not in (None, ""):
                        try:
                            spd = float(voice["speed"])
                            if math.isfinite(spd):
                                clean_voice["speed"] = max(prof.get("speed_min", 0.25), min(prof.get("speed_max", 2.0), spd))
                        except (TypeError, ValueError):
                            pass
                    if prof.get("volume") and voice.get("volume") not in (None, ""):
                        try:
                            vol = float(voice["volume"])
                            if math.isfinite(vol):
                                clean_voice["volume"] = max(-20.0, min(20.0, vol))
                        except (TypeError, ValueError):
                            pass
                    if prof.get("pitch"):
                        clean_voice["pitch"] = clamp_int(voice.get("pitch"), 0, -12, 12)
                    clean_voice.update(
                        audio_options(base_model["protocol"], voice, base_model.get("model", ""))
                    )
                    if isinstance(voice.get("extra"), dict):
                        clean_voice["extra"] = sanitize_extra(base_model["protocol"], voice["extra"])
                    model = self.plans.apply_voice(base_model, clean_voice)
                else:
                    model = self.plans.apply_voice(base_model, voice)
            else:
                provider_id = str(voice.get("tts_provider_id") or "").strip()
                provider = self.catalog.connected_provider(provider_id)
                if not provider:
                    raise ValueError("语音服务未连接")
                opts = dict(voice)
                if not (is_draft and opts.get("model_id")):
                    for row in self.settings.config.get("provider_models") or []:
                        if row["id"] == provider_id:
                            opts["model_id"] = row["model"]
                            break
                service = ("host", provider_id)
                model = self.synthesis.provider_model(provider, options=opts)
            if not is_draft and voice.get("emotion_tuning"):
                role["_tuning"] = expression.emotion_tuning(voice["emotion_tuning"])
            model.update(_expression=role, preview_pitch=clamp_int(voice.get("pitch"), 0, -12, 12))
            result = expression.resolve(model, role)
            # Never return service config, keys, reference data or advanced options.
            result.pop("extra")
            if payload.get("play") is not True:
                profile = effective_profile(model["protocol"], model.get("model", ""))
                result["can_speed"] = bool(profile.get("speed"))
                result["locked"] = bool(model.get("emotion"))
                strength = {"ssml": "styledegree", "scale": "emotion_scale"}.get(result["kind"])
                result["locked_strength"] = strength in (model.get("extra") or {})
                return json_response({"delivery": result})
        except (TypeError, ValueError, KeyError) as exc:
            return error_response(str(exc), status_code=400)
        raw = payload.get("text")
        if not isinstance(raw, str) or not raw.strip() or len(raw) > 300:
            return error_response("请输入 1–300 字的目标语言台词", status_code=400)
        token = self.plans.turn_voice.set(self.settings.parse_config({"custom_tts_models": []}))
        try:
            return await self._preview_voice(
                {"voice_language": SAME_LANG_LABEL, "text": raw, "enable_advanced_tts": True},
                prepared=model, service=service,
            )
        finally:
            self.plans.turn_voice.reset(token)

    async def _preview_voice(self, payload, *, prepared=None, service=None):
        use_advanced = bool(payload.get("enable_advanced_tts", self.plans.get_enable_advanced_tts()))
        provider_id = str(payload.get("tts_provider_id", "") or "").strip()
        if prepared is None:
            try:
                model, service = self._preview_model(payload, use_advanced, provider_id)
            except ValueError as exc:
                return error_response(str(exc), status_code=400)
        else:
            model = prepared
        raw_text = str(payload.get("text", "") or "").strip()[:500]
        target_lang = str(payload.get("voice_language", "") or self.plans.get_target_language()).strip()[
            :64
        ]
        if target_lang.lower() in SAME_LANG_ALIASES or target_lang in SAME_LANG_ALIASES:
            target_lang = SAME_LANG_LABEL

        if raw_text and raw_text == PREVIEW_SAMPLES.get(target_lang):
            # 内置台词已经使用目标语言，不需要额外调用翻译模型。
            speech_text = raw_text
        elif not raw_text:
            if target_lang in PREVIEW_SAMPLES:
                speech_text = PREVIEW_SAMPLES[target_lang]
            else:
                speech_text = await self._translate_for_preview(
                    "你好呀，这是一段语音试听测试。", target_lang
                )
        elif target_lang not in (SAME_LANG_LABEL, "中文"):
            speech_text = await self._translate_for_preview(raw_text, target_lang)
        else:
            speech_text = raw_text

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
                        model, speech_text, emotion=str(payload.get("emotion") or "")[:120], total_timeout=remaining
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
        except Exception as exc:
            return error_response(preview_error(exc, bool(model.get("sample_id"))), status_code=502)

    def _preview_model(self, payload, use_advanced, provider_id):
        """Resolve the selected connection before any optional translation."""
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
