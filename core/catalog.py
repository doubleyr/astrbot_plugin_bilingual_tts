"""Map AstrBot providers to plugin connections."""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from typing import Any

from astrbot.api import logger
from astrbot.api.star import Context

from ..defaults import PLUGIN_DISPLAY_NAME
from ..providers import audio_options, dashscope, effective_profile
from .validation import normalize_proxy_url

_DEFAULT_MODELS = {
    "fish_audio": "s3-pro",
    "minimax": "speech-2.8-hd",
    "openai": "gpt-4o-mini-tts",
    "mimo": "mimo-v2.5-tts",
    "elevenlabs": "eleven_multilingual_v2",
    "volcengine": "seed-tts-2.0",
    "dashscope": "cosyvoice-v3-flash",
    "edge_tts": "edge-tts",
    "azure": "azure-neural",
    "gemini": "gemini-3.8-flash-tts",
    "stepfun": "stepaudio-3-tts",
    "deepseek": "deepseek-tts",
}


def connection_identity(service):
    """Compare effective settings without retaining credentials or display names on a turn."""
    if not service:
        return ""
    fields = ("id", "protocol", "base_url", "api_key", "proxy", "model", "voice_id")
    raw = json.dumps([service.get(key) for key in fields])
    return hashlib.sha256(raw.encode()).hexdigest()


def clone_identity(service):
    """Identify the account and endpoint, independent of display name and default voice."""
    return connection_identity({
        "id": service.get("id"),
        "protocol": service["protocol"],
        "base_url": (service.get("base_url") or "").strip().rstrip("/"),
        "api_key": (service.get("api_key") or "").strip(),
    })


_CLONE_SECRET = secrets.token_bytes(32)


def clone_tag(identity):
    """Only a process-local comparison token may cross the settings API."""
    return hmac.digest(_CLONE_SECRET, identity.encode(), "sha256").hex() if identity else None


def hosted_model(config, host, default):
    """All voices on a hosted service use the same selected or inherited model."""
    return next(
        (
            row["model"]
            for row in config.get("provider_models") or ()
            if isinstance(row, dict) and row.get("id") == host and row.get("model")
        ),
        default,
    )


def saved_audio_options(protocol, opts, model):
    """Adapt a saved voice after a model change, never a newly supplied format."""
    try:
        return audio_options(protocol, opts, model)
    except ValueError:
        if protocol != "dashscope":
            raise
        # CosyVoice and Qwen multimodal have disjoint sample-rate profiles.
        # Reset only a combination supported by the other profile.
        other = "" if dashscope.is_qwen_multimodal(model) else "qwen3-tts-flash"
        audio_options(protocol, opts, other)
        return audio_options(protocol, {}, model)


class ProviderCatalog:
    def __init__(self, *, context: Context):
        self.context = context
        self._preview_secret = secrets.token_bytes(32)

    def is_native_tts_enabled(self) -> bool:
        try:
            global_cfg = self.context.get_config()
            return bool(
                isinstance(global_cfg, dict) and global_cfg.get("provider_tts_settings", {}).get("enable")
            )
        except Exception:
            return False

    def warn_if_native_tts_enabled(self):
        if self.is_native_tts_enabled():
            logger.warning(
                f"[{PLUGIN_DISPLAY_NAME}] 检测到 AstrBot 原版语音回复总开关仍处于开启状态！"
                "请前往「配置 -> AI -> 语音回复」将其关闭，否则会重复发送两条语音。"
            )

    @staticmethod
    def _provider_id(provider):
        cfg = getattr(provider, "provider_config", None)
        if isinstance(cfg, dict) and cfg.get("id"):
            return str(cfg["id"]).strip()
        try:
            return str(provider.meta().id or "").strip()
        except Exception:
            return str(getattr(provider, "id", "") or "").strip()

    def _tts_providers(self):
        seen: set[str] = set()
        try:
            for provider in self.context.get_all_tts_providers() or []:
                protocol = self.provider_protocol(provider)
                pid = self._provider_id(provider)
                if protocol and pid and pid not in seen:
                    seen.add(pid)
                    yield pid, protocol, provider
        except Exception:
            logger.warning("读取 AstrBot 语音连接失败")

    def list_tts_providers(self) -> list[dict[str, str]]:
        return [
            {
                "id": pid,
                "label": pid,
                "protocol": protocol,
                "default_voice": self._provider_default_voice(provider, protocol),
                "model": self.provider_model_name(provider),
                "revision": self._preview_revision(connection := self._connection(provider)),
                "clone_target": clone_tag(clone_identity(connection)),
            }
            for pid, protocol, provider in self._tts_providers()
        ]

    def _preview_revision(self, service):
        # Let the page distinguish cached takes after a host credential or
        # endpoint change without disclosing either value or a reusable digest.
        return hmac.digest(self._preview_secret, connection_identity(service).encode(), "sha256").hex()

    @staticmethod
    def provider_protocol(provider) -> str:
        # 只识别已核对的 AstrBot TTS 适配器，不根据用户填写的名称猜测。
        cfg = getattr(provider, "provider_config", None)
        if not isinstance(cfg, dict) or cfg.get("enable") is False:
            return ""
        kind = cfg.get("type")
        if kind == "azure_tts":
            key = str(cfg.get("azure_tts_subscription_key") or "").strip().lower()
            if key.startswith("other["):
                return ""
        return {
            "fishaudio_tts_api": "fish_audio",
            "minimax_tts_api": "minimax",
            "mimo_tts_api": "mimo",
            "openai_tts_api": "openai",
            "elevenlabs_tts_api": "elevenlabs",
            "volcengine_tts": "volcengine",
            "dashscope_tts": "dashscope",
            "edge_tts": "edge_tts",
            "azure_tts": "azure",
            "gemini_tts": "gemini",
            "stepfun_tts_api": "stepfun",
            "deepseek_tts_api": "deepseek",
        }.get(kind, "")

    @staticmethod
    def _provider_default_voice(provider: Any, proto: str) -> str:
        """读取用户选择「使用默认音色」时对应的 AstrBot 后台音色。"""
        cfg = getattr(provider, "provider_config", None)
        if not isinstance(cfg, dict):
            cfg = {}
        candidates: list[Any] = []
        if proto == "fish_audio":
            candidates.extend(
                [
                    cfg.get("fishaudio-tts-reference-id"),
                    getattr(provider, "reference_id", ""),
                    cfg.get("reference_id"),
                    cfg.get("voice_id"),
                ]
            )
        elif proto == "minimax":
            vs = getattr(provider, "voice_setting", None)
            if isinstance(vs, dict):
                candidates.append(vs.get("voice_id"))
            for key in ("minimax-tts-voice-setting", "voice_setting"):
                raw_vs = cfg.get(key)
                if isinstance(raw_vs, dict):
                    candidates.append(raw_vs.get("voice_id"))
                elif isinstance(raw_vs, str) and raw_vs.strip():
                    try:
                        parsed = json.loads(raw_vs)
                        if isinstance(parsed, dict):
                            candidates.append(parsed.get("voice_id"))
                    except Exception:
                        pass
            candidates.extend(
                [
                    cfg.get("minimax-tts-voice-id"),
                    cfg.get("voice_id"),
                    getattr(provider, "voice_id", ""),
                    cfg.get("voice"),
                ]
            )
        elif proto == "mimo":
            candidates.extend(
                [
                    cfg.get("mimo-tts-voice"),
                    cfg.get("voice"),
                    cfg.get("voice_id"),
                    getattr(provider, "voice", ""),
                    getattr(provider, "voice_id", ""),
                ]
            )
        elif proto == "openai":
            candidates.extend(
                [
                    cfg.get("openai-tts-voice"),
                    cfg.get("voice"),
                    getattr(provider, "voice", ""),
                    cfg.get("voice_id"),
                ]
            )
        elif proto == "elevenlabs":
            candidates.extend([cfg.get("elevenlabs-tts-voice-id"), getattr(provider, "voice_id", "")])
        elif proto == "volcengine":
            candidates.extend([cfg.get("volcengine_voice_type"), getattr(provider, "voice_type", "")])
        elif proto == "dashscope":
            candidates.extend([cfg.get("dashscope_tts_voice"), getattr(provider, "voice", "")])
        elif proto == "edge_tts":
            candidates.extend([cfg.get("edge-tts-voice"), getattr(provider, "voice", "")])
        elif proto == "azure":
            candidates.extend([cfg.get("azure_tts_voice")])
        elif proto == "gemini":
            candidates.extend([cfg.get("gemini_tts_voice_name"), getattr(provider, "voice_name", "")])
        elif proto == "stepfun":
            candidates.extend([cfg.get("stepfun-tts-voice"), getattr(provider, "voice", "")])
        elif proto == "deepseek":
            candidates.extend([cfg.get("deepseek-tts-voice"), getattr(provider, "voice_id", "")])
        for item in candidates:
            val = str(item or "").strip()
            if val:
                return val[:200]
        return ""

    def connected_provider(self, provider_id):
        """只接受已启用、协议受支持的 TTS 连接，禁止回退到第一个语音服务。"""
        return next((p for pid, _, p in self._tts_providers() if pid == provider_id), None)

    def provider_model_name(self, provider):
        protocol = self.provider_protocol(provider)
        if not protocol:
            return ""
        cfg = provider.provider_config
        key = "gemini_tts_model" if protocol == "gemini" else "model"
        return str(cfg.get(key) or "").strip()[:120] or _DEFAULT_MODELS[protocol]

    def provider_identity(self, provider):
        return connection_identity(self._connection(provider)) if self.provider_protocol(provider) else ""

    def _connection(self, provider):
        # 仅后端读取连接凭据。页面不能覆盖请求地址、协议、密钥或请求头。
        proto = self.provider_protocol(provider)
        if not proto:
            raise ValueError("请选择支持的语音服务")
        cfg = provider.provider_config
        base = str(cfg.get("api_base") or getattr(provider, "api_base", "") or "").strip()
        api_key = str(cfg.get("api_key") or "").strip()
        if proto == "openai" and not base:
            base = str(getattr(getattr(provider, "client", None), "base_url", "") or "")
        elif proto == "elevenlabs" and not base:
            base = "https://api.elevenlabs.io/v1"
        elif proto == "volcengine":
            if not base:
                base = "https://openspeech.bytedance.com/api/v1/tts"
            appid = str(cfg.get("appid") or "").strip()
            cluster = str(cfg.get("volcengine_cluster") or "").strip()
            if appid and api_key and ":" not in api_key and "|" not in api_key:
                api_key = f"{appid}:{api_key}:{cluster}" if cluster else f"{appid}:{api_key}"
        elif proto == "dashscope":
            if not base:
                base = "https://dashscope.aliyuncs.com"
        elif proto == "edge_tts":
            base = "https://speech.platform.bing.com"
        elif proto == "azure":
            region = str(cfg.get("azure_tts_region") or "eastus").strip()
            base = f"https://{region}.tts.speech.microsoft.com"
            api_key = str(cfg.get("azure_tts_subscription_key") or "").strip()
        elif proto == "gemini":
            base = str(cfg.get("gemini_tts_api_base") or "https://generativelanguage.googleapis.com").strip()
            api_key = str(cfg.get("gemini_tts_api_key") or api_key).strip()
        elif proto == "stepfun" and not base:
            base = "https://api.stepfun.com/v1"
        elif proto == "deepseek" and not base:
            base = "https://api.deepseek.com/v1"

        return dict(
            id="host:" + self._provider_id(provider),
            protocol=proto,
            base_url=base.rstrip("/"),
            api_key=api_key,
            proxy=str(cfg.get("proxy") or "").strip(),
            model=self.provider_model_name(provider),
            voice_id=self._provider_default_voice(provider, proto),
        )

    def connection_request(self, provider, opts):
        service = self._connection(provider)
        if "host_revision" in opts and opts["host_revision"] != self._preview_revision(service):
            raise ValueError("托管服务已变更，请重新试听")
        if not service["base_url"].startswith(("http://", "https://")):
            raise ValueError("请在 AstrBot 检查语音服务的 API 地址")
        if service["proxy"] and normalize_proxy_url(service["proxy"]) != service["proxy"]:
            raise ValueError("请在 AstrBot 检查语音服务的代理地址，需要 HTTP 或 HTTPS 代理")
        service["model"] = str(opts.get("model_id") or "").strip()[:120] or service["model"]
        service["voice_id"] = str(opts.get("voice_id") or "").strip()[:200] or service["voice_id"]
        profile = effective_profile(service["protocol"], service["model"])
        return dict(
            **service,
            **audio_options(service["protocol"], opts, service["model"]),
            sample_id=opts.get("sample_id"),
            sample_text=opts.get("sample_text"),
            speed=opts["speed"] if profile.get("speed") and opts.get("speed") is not None else 1.0,
            volume=opts["volume"] if profile.get("volume") and opts.get("volume") is not None else 0.0,
            extra=opts.get("extra") if isinstance(opts.get("extra"), dict) else {},
        )
