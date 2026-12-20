"""Match a target, freeze turn settings and recheck live permissions."""

from __future__ import annotations

import fnmatch
import math
from contextlib import asynccontextmanager
from contextvars import ContextVar
from typing import Any

from astrbot.api import AstrBotConfig, logger
from astrbot.api.event import AstrMessageEvent
from astrbot.api.star import Context

from ..defaults import (
    PLUGIN_DISPLAY_NAME,
    REQUIRED_PLAN_FIELDS,
    SAME_LANG_ALIASES,
    SAME_LANG_LABEL,
    SOUND_FIELDS,
    SPEAK_TENDENCY_TIERS,
    VALID_OUTPUT_MODES,
)
from .catalog import ProviderCatalog
from .sessions import SessionDirectory
from .validation import (
    clamp_int,
    normalize_custom_tts_models,
    normalize_qq_id_list,
    normalize_umo_list,
    snap_tendency,
    voice_fields,
)


class VoicePlans:
    def __init__(
        self,
        *,
        config: AstrBotConfig,
        context: Context,
        catalog: ProviderCatalog,
        sessions: SessionDirectory,
    ):
        self.config = config
        self.closing = False
        self.context = context
        self.catalog = catalog
        self.sessions = sessions
        self.turn_voice = ContextVar("btts_turn_voice", default=None)
        self._compiled_umo_cache: dict[
            str,
            tuple[tuple[str, ...], frozenset[str], frozenset[str], tuple[str, ...]],
        ] = {}

    @property
    def voice(self):
        current = self.turn_voice.get()
        return self.config if current is None else current

    async def persona_ids(self):
        """设置页仅返回 ID，不传人格提示词、示例对话等内容。"""
        manager = getattr(self.context, "persona_manager", None)
        try:
            rows = await manager.get_all_personas()
        except Exception:
            rows = getattr(manager, "personas", None)
            if not rows:
                return None
        ids = [getattr(row, "persona_id", None) for row in rows]
        return list(dict.fromkeys(["default", *(x for x in ids if isinstance(x, str) and x)]))

    async def selected_persona(self, event):
        # 4.30.5 原生 Agent 先 apply_persona，随后才触发 on_llm_request。
        get_extra = getattr(event, "get_extra", None)
        pid = get_extra("_trace_persona_id") if callable(get_extra) else None
        manager = getattr(self.context, "persona_manager", None)
        if pid and callable(getattr(manager, "get_persona_v3_by_id", None)):
            # 宿主在映射指向已删除的人格时仍可能留下旧 ID。
            if manager.get_persona_v3_by_id(pid) is None:
                return "default"
        if not pid:
            # 指令、部分运行器和旧版宿主可能没有追踪字段。
            resolve = getattr(manager, "resolve_selected_persona", None)
            try:
                if callable(resolve):
                    pid, persona, _ = await resolve(
                        umo=event.unified_msg_origin, platform_name=event.get_platform_name()
                    )
                    if not persona:
                        pid = None
                elif manager and hasattr(manager, "get_default_persona_v3"):
                    persona = await manager.get_default_persona_v3(umo=event.unified_msg_origin)
                    pid = (persona or {}).get("name")
            except Exception as exc:
                logger.debug(f"[{PLUGIN_DISPLAY_NAME}] 人格解析失败 ({type(exc).__name__})")
        return pid if isinstance(pid, str) and pid and pid != "[%None]" else "default"

    def match_plan(self, pid, event):
        umo, _, _, group = self.sessions.extract_event_identity(event)
        for row in self.config.get("voice_plans") or []:
            if not isinstance(row, dict) or row.get("enabled") is not True:
                continue
            sessions = row.get("sessions") or []
            if (
                row.get("all_sessions") is True
                or pid in (row.get("personas") or [])
                or (umo and umo in sessions)
                or (group and group in sessions)
            ):
                return row
        return None

    def _plan_voice(self, pid, event):
        row = self.match_plan(pid, event)
        off = {"_persona_id": pid, "_source": "未匹配方案", "_enabled": False}
        if not row:
            return off
        name = str(row.get("name", ""))
        if row.get("muted"):
            return {**off, "_source": name + " · 仅发文字", "_muted": True}
        if not row.get("preset_id") or not row.get("rule_id"):
            return {**off, "_source": name + " · 待配置"}
        preset = next(
            (
                v
                for v in self.config.get("voice_presets") or []
                if isinstance(v, dict) and v.get("id") == row["preset_id"]
            ),
            None,
        )
        settings = row.get("settings")
        if (
            not preset
            or not set(SOUND_FIELDS).issubset(preset)
            or not isinstance(settings, dict)
            or not REQUIRED_PLAN_FIELDS.issubset(settings)
        ):
            return {**off, "_source": name + " · 配置失效"}
        if not any(
            isinstance(v, dict) and v.get("id") == row["rule_id"]
            for v in self.config.get("voice_rules") or []
        ):
            return {**off, "_source": name + " · 规则待选择"}
        if preset.get("active_custom_tts_id") and not any(
            isinstance(v, dict) and v.get("id") == preset["active_custom_tts_id"]
            for v in self.config.get("custom_tts_models") or []
        ):
            return {**off, "_source": name + " · 供应商待选择"}
        if preset.get("tone_missing"):
            return {**off, "_source": name + " · 音色待选择"}
        result = voice_fields(settings)
        result.update({key: preset.get(key, "") for key in SOUND_FIELDS})
        # 旧声音没有独立的语速和音量，仍由旧模型提供。
        result.update(
            {
                key: preset[key]
                for key in ("speed", "volume", "emotion", "pitch", "sample_id", "sample_text")
                if key in preset
            }
        )
        provider_id = preset.get("tts_provider_id")
        if not preset.get("active_custom_tts_id"):
            provider = self.catalog.connected_provider(provider_id)
            if provider is None:
                return {**off, "_source": name + " · 供应商待选择"}
            result["_protocol"] = self.catalog.provider_protocol(provider)
            result["model_id"] = next(
                (
                    r["model"]
                    for r in self.config.get("provider_models") or []
                    if isinstance(r, dict) and r.get("id") == provider_id and r.get("model")
                ),
                preset.get("model_id", ""),
            )
        result.update(_persona_id=pid, _enabled=True, _plan=True, _source=name)
        return result

    def uses_direct_model(self):
        # 方案的声音选择独立于工具开关。旧版普通模式只走 AstrBot。
        return bool(
            self.get_active_custom_tts_id() and (self.voice.get("_plan") or self.get_enable_advanced_tts())
        )

    def still_allowed(self, event):
        if not self.config.get("enable", True) or not self.is_event_allowed(event):
            return False
        original = getattr(event, "_btts_voice_snapshot", None)
        if not original or not original.get("_plan"):
            return True
        current = self._plan_voice(original["_persona_id"], event)
        return bool(
            current.get("_enabled")
            and all(
                current.get(k) == original.get(k)
                for k in (
                    "sample_id",
                    "voice_id",
                    "active_custom_tts_id",
                    "tts_provider_id",
                    "voice_language",
                    "output_mode",
                )
            )
        )

    async def _resolve_voice(self, event):
        pid = await self.selected_persona(event)
        return self._plan_voice(pid, event)

    @asynccontextmanager
    async def voice_scope(self, event):
        # 同一事件跨请求、工具和消息装饰阶段复用快照。不同并发任务独立，退出必还原。
        settings = getattr(event, "_btts_voice_snapshot", None)
        if settings is None:
            settings = await self._resolve_voice(event)
            event._btts_voice_snapshot = settings
        token = self.turn_voice.set(settings)
        try:
            yield
        finally:
            self.turn_voice.reset(token)

    def voice_enabled(self):
        return (
            not self.closing and bool(self.config.get("enable", True)) and self.voice.get("_enabled", True)
        )

    def _get_advanced(self) -> dict[str, Any]:
        adv = self.voice.get("advanced")
        return adv if isinstance(adv, dict) else {}

    def invalidate_runtime_caches(self):
        self._compiled_umo_cache.clear()

    def get_target_language(self) -> str:
        lang = str(self.voice.get("voice_language", "") or "").strip()
        if not lang:
            return "日语"
        if lang.lower() in SAME_LANG_ALIASES or lang in SAME_LANG_ALIASES:
            return SAME_LANG_LABEL
        return lang

    def is_split_language_mode(self) -> bool:
        lang = self.get_target_language()
        return bool(lang) and lang not in SAME_LANG_ALIASES

    def get_enable_smart_judge(self) -> bool:
        if "enable_smart_judge" in self.voice:
            return bool(self.voice.get("enable_smart_judge", True))
        legacy_mode = str(self.voice.get("trigger_mode", "smart") or "smart").strip()
        return legacy_mode != "probability"

    def get_speak_tendency(self) -> int:
        if "speak_tendency" in self.voice:
            return snap_tendency(self.voice.get("speak_tendency"), 50)
        return 50

    def get_speak_probability(self) -> int:
        raw = self.voice.get("speak_probability")
        if raw not in (None, ""):
            return clamp_int(raw, 50, 0, 100)
        if "trigger_probability" in self.voice:
            try:
                prob = float(self.voice.get("trigger_probability", 1.0))
                if math.isfinite(prob):
                    pct = int(round(prob * 100.0)) if prob <= 1.0 else int(round(prob))
                    return max(0, min(100, pct))
            except (TypeError, ValueError):
                pass
        if "speak_tendency" in self.voice:
            return clamp_int(self.voice.get("speak_tendency"), 50, 0, 100)
        return 50

    @staticmethod
    def get_tendency_tier(tendency: int) -> tuple[str, str]:
        val = snap_tendency(tendency, 50)
        for level, label, rule in SPEAK_TENDENCY_TIERS:
            if val <= level:
                return label, rule
        _, label, rule = SPEAK_TENDENCY_TIERS[-1]
        return label, rule

    def get_enable_custom_judge(self) -> bool:
        return bool(self.voice.get("enable_custom_judge", False))

    def get_custom_judge_rules(self) -> str:
        return str(self.voice.get("custom_judge_rules", "") or "").strip()

    def get_enable_advanced_tts(self) -> bool:
        if "enable_advanced_tts" in self.voice:
            return bool(self.voice.get("enable_advanced_tts", False))
        return bool(self.voice.get("enable_tool_calling", True))

    def get_custom_tts_models(self) -> list[dict[str, Any]]:
        return normalize_custom_tts_models(self.config.get("custom_tts_models", []))

    def get_active_custom_tts_id(self) -> str:
        return str(self.voice.get("active_custom_tts_id", "") or "").strip()

    def get_active_custom_tts_model(self, override_id: str = "") -> dict[str, Any] | None:
        target_id = override_id.strip() or self.get_active_custom_tts_id()
        if not target_id:
            return None
        m = next((m for m in self.get_custom_tts_models() if m["id"] == target_id), None)
        if not m:
            return None
        if not override_id:
            voice = self.voice
            voice_id = str(voice.get("voice_id") or "").strip()
            if voice_id or (voice.get("_plan") and "speed" in voice):
                m["voice_id"] = voice_id
            if voice.get("_plan"):
                m.update(
                    {
                        key: voice[key]
                        for key in ("speed", "volume", "emotion", "sample_id", "sample_text")
                        if key in voice
                    }
                )
                if m["protocol"] == "minimax":
                    m["preview_pitch"] = voice.get("pitch", 0)
        return m

    def get_output_mode(self) -> str:
        mode = str(self.voice.get("output_mode", "voice_then_text") or "voice_then_text").strip()
        return mode if mode in VALID_OUTPUT_MODES else "voice_then_text"

    def get_enable_text_clean(self) -> bool:
        adv = self._get_advanced()
        if "enable_text_clean" in adv:
            return bool(adv.get("enable_text_clean", True))
        return bool(self.voice.get("enable_text_clean", True))

    def get_custom_clean_rules(self) -> str:
        adv = self._get_advanced()
        if "custom_clean_rules" in adv:
            return str(adv.get("custom_clean_rules") or "").strip()
        return str(self.voice.get("custom_clean_rules", "") or "").strip()

    def get_skip_code_and_url(self) -> bool:
        adv = self._get_advanced()
        val = adv.get("skip_code_and_url", True)
        return True if val is None else bool(val)

    def get_skip_regex_rules(self) -> str:
        adv = self._get_advanced()
        return str(adv.get("skip_regex_rules", "") or "").strip()

    def get_enable_whitelist(self) -> bool:
        return bool(self.config.get("enable_whitelist", False))

    def get_whitelist_users(self) -> list[str]:
        return normalize_qq_id_list(self.config.get("whitelist_users", []))

    def get_enable_blacklist(self) -> bool:
        return bool(self.config.get("enable_blacklist", False))

    def get_blacklist_users(self) -> list[str]:
        return normalize_qq_id_list(self.config.get("blacklist_users", []))

    def get_max_voice_length(self) -> int:
        adv = self._get_advanced()
        return clamp_int(adv.get("max_voice_length"), 200, 10, 2000)

    def get_group_cooldown(self) -> int:
        adv = self._get_advanced()
        return clamp_int(adv.get("group_cooldown"), 0, 0, 3600)

    def get_custom_prompt_template(self) -> str:
        adv = self._get_advanced()
        return str(adv.get("custom_prompt_template", "") or "").strip()

    def _get_compiled_umo_matcher(
        self, cache_key: str, raw_list: list[str]
    ) -> tuple[frozenset[str], frozenset[str], tuple[str, ...]]:
        raw_tuple = tuple(raw_list)
        cached = self._compiled_umo_cache.get(cache_key)
        if cached is not None and cached[0] == raw_tuple:
            return cached[1], cached[2], cached[3]

        exact_umos: set[str] = set()
        pure_ids: set[str] = set()
        wildcards: list[str] = []
        for pat in raw_tuple:
            if "*" in pat or "?" in pat:
                wildcards.append(pat)
            elif ":" not in pat:
                pure_ids.add(pat)
            else:
                exact_umos.add(pat)

        result = (raw_tuple, frozenset(exact_umos), frozenset(pure_ids), tuple(wildcards))
        self._compiled_umo_cache[cache_key] = result
        return result[1], result[2], result[3]

    @staticmethod
    def _matches_compiled_umo(
        umo: str,
        group_id: str,
        sender_id: str,
        canonical_group_umo: str,
        exact_umos: frozenset[str],
        pure_ids: frozenset[str],
        wildcards: tuple[str, ...],
    ) -> bool:
        if umo and umo in exact_umos:
            return True
        if canonical_group_umo and canonical_group_umo in exact_umos:
            return True

        if pure_ids:
            if group_id and group_id in pure_ids:
                return True
            if sender_id and not group_id and sender_id in pure_ids:
                return True
            if umo:
                tail = umo.rsplit(":", 1)[-1]
                if tail in pure_ids:
                    return True

        for pat in wildcards:
            if umo and fnmatch.fnmatch(umo, pat):
                return True
            if canonical_group_umo and fnmatch.fnmatch(canonical_group_umo, pat):
                return True
        return False

    def is_event_allowed(self, event: AstrMessageEvent) -> bool:
        if self.closing:
            return False
        umo, group, sender_id, canonical = self.sessions.extract_event_identity(event)
        uid = str(sender_id or "").strip()
        if self.get_enable_blacklist():
            users = self.get_blacklist_users()
            if uid and uid in users:
                return False
            if self.config.get("blacklist_umos") and not self.config.get("user_lists_reviewed"):
                patterns = normalize_umo_list(self.config.get("blacklist_umos"))
                if self._matches_compiled_umo(
                    umo, group, uid, canonical, *self._get_compiled_umo_matcher("legacy_black", patterns)
                ):
                    return False
        if self.get_enable_whitelist():
            wl = set(self.get_whitelist_users())
            if not uid or uid not in wl:
                return False
        return True
