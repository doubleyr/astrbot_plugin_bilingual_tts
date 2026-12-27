"""Map AstrBot providers to plugin connections."""

from __future__ import annotations

import json
from typing import Any

from astrbot.api import logger
from astrbot.api.star import Context

from ..defaults import (
    NON_CHAT_KEYWORDS,
    PLUGIN_DISPLAY_NAME,
)
from ..providers import audio_options


class ProviderCatalog:
    def __init__(self, *, context: Context):
        self.context = context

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
    def _extract_provider_id_and_type(provider: Any) -> tuple[str, str, str]:
        if isinstance(provider, dict):
            pid = str(provider.get("id", "") or "").strip()
            model = str(provider.get("model", "") or provider.get("type", "") or "").strip()
            ptype = str(provider.get("provider_type", "") or provider.get("type", "") or "").lower()
            return pid, model, ptype

        pid = ""
        model = ""
        ptype = ""
        try:
            if hasattr(provider, "meta") and callable(provider.meta):
                meta = provider.meta()
                pid = str(getattr(meta, "id", "") or "").strip()
                model = str(getattr(meta, "model", "") or getattr(meta, "type", "") or "").strip()
                ptype = str(getattr(meta, "provider_type", "") or getattr(meta, "type", "") or "").lower()
        except Exception:
            pass
        cfg = getattr(provider, "provider_config", None)
        if isinstance(cfg, dict):
            if not pid:
                pid = str(cfg.get("id", "") or "").strip()
            if not model:
                model = str(cfg.get("model", "") or cfg.get("type", "") or "").strip()
            if not ptype:
                ptype = str(cfg.get("provider_type", "") or cfg.get("type", "") or "").lower()
        if not pid:
            pid = str(getattr(provider, "id", "") or "").strip()
        return pid, model, ptype

    def _extract_provider_entry(self, provider: Any) -> dict[str, str] | None:
        pid, _, _ = self._extract_provider_id_and_type(provider)
        protocol = self.provider_protocol(provider)
        if not pid:
            return None
        default_voice = self._provider_default_voice(provider, protocol) if protocol else ""
        return {"id": pid, "label": pid, "protocol": protocol, "default_voice": default_voice}

    def list_tts_providers(self) -> list[dict[str, str]]:
        seen: set[str] = set()
        items: list[dict[str, str]] = []
        if hasattr(self.context, "get_all_tts_providers"):
            try:
                for p in self.context.get_all_tts_providers() or []:
                    entry = self._extract_provider_entry(p)
                    if entry and entry["protocol"] and entry["id"] not in seen:
                        seen.add(entry["id"])
                        items.append(entry)
            except Exception:
                pass
        return items

    def _collect_non_chat_provider_ids(self) -> set[str]:
        non_chat_ids: set[str] = set()
        for getter_name in (
            "get_all_tts_providers",
            "get_all_stt_providers",
            "get_all_embedding_providers",
            "get_all_rerank_providers",
            "get_all_decision_providers",
        ):
            getter = getattr(self.context, getter_name, None)
            if callable(getter):
                try:
                    for p in getter() or []:
                        pid, _, _ = self._extract_provider_id_and_type(p)
                        if pid:
                            non_chat_ids.add(pid)
                except Exception:
                    pass
        return non_chat_ids

    def _is_chat_provider(self, provider: Any, non_chat_ids: set[str]) -> bool:
        pid, model, ptype = self._extract_provider_id_and_type(provider)
        if not pid or pid in non_chat_ids:
            return False
        combined = f"{pid} {model} {ptype}".lower()
        if any(kw in ptype for kw in NON_CHAT_KEYWORDS):
            return False
        if any(kw in model.lower() for kw in ("stt", "tts", "whisper", "embedding", "rerank")):
            return False
        if (
            ptype
            and ("chat" not in ptype)
            and any(
                kw in combined
                for kw in ("fishaudio", "edge_tts", "azure_tts", "gpt_sovits", "_stt", "_tts")
            )
        ):
            return False
        return True

    def list_chat_providers(self) -> list[dict[str, str]]:
        non_chat_ids = self._collect_non_chat_provider_ids()
        seen: set[str] = set()
        items: list[dict[str, str]] = []
        candidates: list[Any] = []

        if hasattr(self.context, "get_all_providers"):
            try:
                candidates.extend(self.context.get_all_providers() or [])
            except Exception:
                pass

        pm = getattr(self.context, "provider_manager", None)
        if pm is not None:
            for attr in ("provider_insts", "providers"):
                val = getattr(pm, attr, None)
                if isinstance(val, list):
                    candidates.extend(val)
                elif isinstance(val, dict):
                    candidates.extend(val.values())

        try:
            global_cfg = self.context.get_config()
            if isinstance(global_cfg, dict):
                for p in global_cfg.get("provider", []) or []:
                    if isinstance(p, dict) and p.get("enable", True):
                        candidates.append(p)
        except Exception:
            pass

        for p in candidates:
            if not self._is_chat_provider(p, non_chat_ids):
                continue
            entry = self._extract_provider_entry(p)
            if entry and entry["id"] not in seen:
                seen.add(entry["id"])
                items.append(entry)
        return items

    @staticmethod
    def provider_protocol(provider) -> str:
        # 只识别已核对的 AstrBot TTS 适配器，不根据用户填写的名称猜测。
        cfg = getattr(provider, "provider_config", None)
        if not isinstance(cfg, dict):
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
        if not provider_id:
            return None
        try:
            for provider in self.context.get_all_tts_providers() or []:
                # A live permission check needs neither voice metadata nor its JSON settings.
                pid, _, _ = self._extract_provider_id_and_type(provider)
                if pid == provider_id and self.provider_protocol(provider):
                    return provider
        except Exception:
            logger.warning("读取 AstrBot 语音连接失败")
        return None

    def connection_request(self, provider, opts):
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

        if proto != "edge_tts" and not base.startswith(("http://", "https://")):
            raise ValueError("请在 AstrBot 检查语音服务的 API 地址")
        defaults = {
            "fish_audio": "s1",
            "minimax": "speech-2.8-hd",
            "openai": "gpt-4o-mini-tts",
            "mimo": "mimo-v2.5-tts",
            "elevenlabs": "eleven_multilingual_v2",
            "volcengine": "seed-tts-2.0",
            "dashscope": str(cfg.get("model") or "cosyvoice-v3-flash").strip(),
            "edge_tts": "edge-tts",
            "azure": "azure-neural",
            "gemini": str(cfg.get("gemini_tts_model") or "gemini-2.5-flash-preview-tts").strip(),
            "stepfun": str(cfg.get("model") or "stepaudio-2.5-tts").strip(),
            "deepseek": "deepseek-tts",
        }
        model = str(opts.get("model_id") or "").strip()[:120] or defaults[proto]
        pid, _, _ = self._extract_provider_id_and_type(provider)
        voice_id = str(opts.get("voice_id") or "").strip()[:200]
        if not voice_id:
            voice_id = self._provider_default_voice(provider, proto)
        return dict(
            id="host:" + pid,
            protocol=proto,
            base_url=base,
            api_key=api_key,
            model=model,
            **audio_options(proto, opts, model),
            voice_id=voice_id,
            sample_id=opts.get("sample_id"),
            sample_text=opts.get("sample_text"),
            speed=opts.get("speed") if opts.get("speed") is not None else 1.0,
            volume=opts.get("volume") if opts.get("volume") is not None else 0.0,
            extra=opts.get("extra") if isinstance(opts.get("extra"), dict) else {},
        )
