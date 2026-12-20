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
        # AstrBot 4.30.5。只识别已核对的适配器，不根据用户填写的名称猜测。
        cfg = getattr(provider, "provider_config", None)
        kind = cfg.get("type") if isinstance(cfg, dict) else None
        return {
            "fishaudio_tts_api": "fish_audio",
            "minimax_tts_api": "minimax",
            "mimo_tts_api": "mimo",
            "openai_tts_api": "openai",
        }.get(kind, "")

    @staticmethod
    def _provider_default_voice(provider: Any, proto: str) -> str:
        """读取 AstrBot 后台 TTS 供应商已配置的音色，留空时作为默认音色回退。"""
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
        for item in candidates:
            val = str(item or "").strip()
            if val:
                return val[:200]
        return ""

    def connected_provider(self, provider_id):
        """只接受已启用、协议受支持的 TTS 连接，禁止回退到第一个供应商。"""
        if not provider_id:
            return None
        try:
            for provider in self.context.get_all_tts_providers() or []:
                entry = self._extract_provider_entry(provider)
                if entry and entry["protocol"] and entry["id"] == provider_id:
                    return provider
        except Exception:
            logger.warning("读取 AstrBot 语音连接失败")
        return None

    def connection_request(self, provider, opts):
        # 仅后端读取连接凭据。页面不能覆盖请求地址、协议、密钥或请求头。
        proto = self.provider_protocol(provider)
        if not proto:
            raise ValueError("请选择支持的语音供应商")
        cfg = provider.provider_config
        base = str(cfg.get("api_base") or getattr(provider, "api_base", "") or "").strip()
        if not base and proto == "openai":
            base = str(getattr(getattr(provider, "client", None), "base_url", "") or "")
        if not base.startswith(("http://", "https://")):
            raise ValueError("请在 AstrBot 检查语音供应商的 API 地址")
        defaults = {
            "fish_audio": "s1",
            "minimax": "speech-2.8-hd",
            "openai": "gpt-4o-mini-tts",
            "mimo": "mimo-v2.5-tts",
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
            api_key=str(cfg.get("api_key") or "").strip(),
            model=model,
            format="wav" if proto == "mimo" else "mp3",
            voice_id=voice_id,
            sample_id=opts.get("sample_id"),
            sample_text=opts.get("sample_text"),
            speed=opts.get("speed") if opts.get("speed") is not None else 1.0,
            volume=opts.get("volume") if opts.get("volume") is not None else 0.0,
        )
