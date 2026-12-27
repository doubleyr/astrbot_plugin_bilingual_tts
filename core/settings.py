"""Configuration validation, optimistic writes and rollback."""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import secrets
import sqlite3
from typing import Any

from astrbot.api import AstrBotConfig

from ..compat import (
    error_response,
    json_response,
    web_request,
)
from ..defaults import (
    ACCESS_KEYS,
    MAX_TEXT_FIELD_LEN,
    PLUGIN_VERSION,
    PREVIEW_SAMPLES,
    REQUIRED_PLAN_FIELDS,
    RULE_DEFAULTS,
    SAVE_FAILED,
    VALID_OUTPUT_MODES,
    VOICE_ADVANCED,
    _rule_values,
    _with_rule,
)
from ..providers import (
    AUDIO_PROFILES,
    EXTRA_SCHEMAS,
    audio_options,
    codec,
    effective_profile,
    sanitize_extra,
)
from .catalog import ProviderCatalog, saved_audio_options
from .cleaning import SpeechCleaner
from .files import AudioFiles
from .library import VoiceLibrary
from .migration import LEGACY_FREQUENCY, LEGACY_KEYS, is_legacy_plan
from .plans import VoicePlans, has_selected_tone
from .sessions import SessionDirectory
from .validation import (
    clamp_int,
    legacy_percent,
    normalize_custom_tts_models,
    normalize_proxy_url,
    normalize_user_id_list,
    snap_tendency,
    speech_probability,
    target_language,
)


def check_text(value, limit, required=False):
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        raise ValueError("名称、目标或 ID 为空或过长")
    return value


def targets(items):
    if not isinstance(items, list):
        raise ValueError("方案目标格式错误")
    return list(dict.fromkeys(check_text(v, 1024, True) for v in items))


class Settings:
    def __init__(
        self,
        *,
        config: AstrBotConfig,
        catalog: ProviderCatalog,
        cleaning: SpeechCleaner,
        files: AudioFiles,
        library: VoiceLibrary,
        plans: VoicePlans,
        sessions: SessionDirectory,
    ):
        self.config = config
        self.catalog = catalog
        self.cleaning = cleaning
        self.files = files
        self.library = library
        self.plans = plans
        self.sessions = sessions
        self._last_write = None
        self._write_epoch = secrets.token_hex(16)
        self._access_version = 0
        self._cancelled_writes = set()

    def _profiles(self):
        rows = self.config.get("persona_voices", [])
        return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []

    def _saved_plans(self):
        # Legacy rows have no ID. Give them a stable one until the first panel save,
        # without rewriting the config just because an administrator opened it.
        saved = {}
        for index, row in enumerate(self.config.get("voice_plans") or []):
            key = row.get("plan_id")
            if not isinstance(key, str) or not key.strip() or key in saved:
                # Preserve both rows if an imported file includes duplicate IDs.
                key = f"legacy-{index}"
                while key in saved:
                    key += "-"
            saved[key] = row
        return saved

    def _export_routes(self):
        # 首次保存后以实际规则库为准，允许用户彻底清空列表。
        rules = list(self.config.get("voice_rules") or [])
        if self.config.get("persona_config_version") != 3 and not any(
            isinstance(rule, dict) and rule.get("id") == "default" for rule in rules
        ):
            rules.insert(0, dict(id="default", name="默认规则", **RULE_DEFAULTS))
        plans = []
        for plan_id, row in self._saved_plans().items():
            plan = dict(row, plan_id=plan_id, draft=row.get("draft", False))
            plan.pop("expression", None)
            plan.pop("expression_preset_id", None)
            if isinstance(row.get("settings"), dict):
                # Older probability plans stored arbitrary percentages in speak_tendency.
                plan["settings"] = dict(row["settings"], speak_probability=speech_probability(row["settings"]))
            plans.append(plan)
        return dict(
            voice_plans=plans,
            voice_presets=[
                {k: v for k, v in preset.items() if k != "emotion_tuning"}
                for preset in self.config.get("voice_presets") or []
            ],
            voice_rules=rules,
            rule_template=RULE_DEFAULTS,
        )

    async def _parse_routes(self, payload, parsed):
        models = parsed["custom_tts_models"]
        raw_models = payload.get("custom_tts_models")
        by_id = {m["id"]: m for m in models}
        if (
            not isinstance(raw_models, list)
            or len(raw_models) != len(models)
            or any(raw.get("id") != m["id"] for raw, m in zip(raw_models, models, strict=True))
        ):
            raise ValueError("语音服务 ID 无效、重复或超过 30 项")
        shared = {}
        selections = payload.get("provider_models", self.config.get("provider_models", []))
        if not isinstance(selections, list):
            raise ValueError("语音服务模型格式无效")
        for row in selections:
            if not isinstance(row, dict):
                raise ValueError("语音服务模型格式无效")
            pid = check_text(row.get("id"), 200, True)
            shared[pid] = check_text(row.get("model"), 120, True).strip()
        voices = payload.get("voice_presets")
        plans = payload.get("voice_plans")
        if not isinstance(voices, list) or not isinstance(plans, list):
            raise ValueError("请刷新设置页，重新载入方案和声音")
        if payload.get("plan_version") != 3 or any(is_legacy_plan(row) for row in plans):
            raise ValueError("方案格式已更新，请刷新设置页后重新保存")
        library = self._parse_rules(payload.get("voice_rules"))
        presets = self._parse_presets(voices, by_id, shared)
        saved_plans = self._saved_plans()
        rows = {}
        activating = set()
        for incoming in plans:
            row = self._parse_plan(incoming, library, presets)
            key = row["plan_id"]
            if key in rows:
                raise ValueError("方案标识重复，请刷新设置页")
            old = saved_plans.get(key, {})
            # Retired values remain local to their original row, even after reorder/rename.
            for field in ("expression", "expression_preset_id"):
                if field in old:
                    row[field] = old[field]
            if row["enabled"] and (old.get("enabled") is not True or old.get("draft")):
                self._check_activation(row, presets, by_id)
                activating.add(row["preset_id"])
            rows[key] = row
        await self._check_samples(presets, activating)
        # 只在保存方案时完成迁移。未被引用的旧模型保留原参数，直到首次用于声音。
        used = {v["active_custom_tts_id"] for v in presets.values()}
        for i, model in enumerate(models):
            mid = model["id"]
            if model["protocol"] not in AUDIO_PROFILES:
                # Preserve unrecognized provider data across unrelated saves. Never retarget it.
                original = next((m for m in self.config.get("custom_tts_models") or ()
                                 if isinstance(m, dict) and m.get("id") == mid), None)
                saved = self.plans.routes.models.get(mid, {})
                if not original or any(saved.get(k) != v for k, v in model.items()):
                    raise ValueError("语音服务协议不可用，请重新选择服务")
                models[i] = original
            elif mid in used:
                for key in ("voice_id", "speed", "volume"):
                    model.pop(key, None)
        return dict(
            voice_plans=list(rows.values()),
            voice_presets=list(presets.values()),
            voice_rules=list(library.values()),
            persona_config_version=3,
            provider_models=[dict(id=k, model=v) for k, v in shared.items()],
            persona_voices=[],
        )

    def _check_activation(self, row, presets, models):
        # Already active plans can lose a service. Keep their position and text fallback.
        name = row["name"]
        if not (row["all_sessions"] or row["personas"] or row["sessions"] or row["users"]):
            raise ValueError(f"请先为「{name}」选择目标")
        if not row["rule_id"] or not row["preset_id"]:
            raise ValueError(f"请先为「{name}」选择声音和规则")
        voice = presets[row["preset_id"]]
        direct = models.get(voice["active_custom_tts_id"])
        host = voice["tts_provider_id"]
        if not ((direct and direct["protocol"] in AUDIO_PROFILES)
                or (host and self.catalog.connected_provider(host))):
            raise ValueError(f"请先为「{name}」选择可用的语音服务")
        if not has_selected_tone(voice):
            raise ValueError(f"请先为「{name}」选择音色")

    async def _check_samples(self, presets, activating):
        # One library read per save, only for new bindings and newly enabled plans.
        # A missing old recording must not prevent saving unrelated settings.
        saved = self.plans.routes.presets
        required = [
            voice for ref, voice in presets.items() if voice.get("sample_id") and
            (ref in activating or saved.get(ref, {}).get("sample_id") != voice["sample_id"])
        ]
        if not required:
            return
        try:
            samples = await asyncio.to_thread(self.library.sample_ids)
        except (sqlite3.Error, OSError):
            raise ValueError("请检查音色库是否可用") from None
        for voice in required:
            if voice["sample_id"] not in samples:
                raise ValueError(f"请为「{voice['name']}」重新选择参考音频")

    def _parse_rules(self, raw_rules):
        if not isinstance(raw_rules, list):
            raise ValueError("语音规则格式错误")
        library = {}
        for raw in raw_rules:
            if not isinstance(raw, dict):
                raise ValueError("语音规则格式错误")
            rid = check_text(raw.get("id"), 64, True)
            label = check_text(raw.get("name"), 255, True).strip()
            if rid in library or any(type(raw.get(k)) is not type(v) for k, v in RULE_DEFAULTS.items()):
                raise ValueError(f"规则「{label}」标识重复或内容不完整")
            # 未被方案引用的规则也必须经过相同的文本、正则校验。
            try:
                fields = self._validate_rule(raw)
            except ValueError as exc:
                raise ValueError(f"规则「{label}」{exc}") from exc
            library[rid] = dict(id=rid, name=label, **fields)
        return library

    def _parse_presets(self, voices, by_id, shared):
        presets = {}
        for v in voices:
            if not isinstance(v, dict):
                raise ValueError("声音格式无效")
            ref = check_text(v.get("id"), 64, True)
            name = check_text(v.get("name"), 255, True).strip()
            mid = check_text(v.get("active_custom_tts_id", ""), 64)
            provider = check_text(v.get("tts_provider_id", ""), 200)
            vid = check_text(v.get("voice_id", ""), 200)
            if ref in presets or (mid and provider) or (vid and not (mid or provider)):
                raise ValueError(f"请检查声音「{name}」的语音服务和音色 ID")
            previous = self.plans.routes.presets.get(ref, {})
            # Only inherit hidden tuning from an existing voice on the same
            # service. The client still supplies its own tone, clip and IDs.
            source = check_text(v["copy_from_id"], 64, True) if "copy_from_id" in v else None
            tuning = self.plans.routes.presets.get(source, {}) if source else previous
            if provider:
                same_service = tuning.get("tts_provider_id") == provider
            else:
                protocol = by_id.get(mid, {}).get("protocol")
                same_service = (
                    protocol in AUDIO_PROFILES
                    and tuning.get("active_custom_tts_id") == mid
                    and self.plans.routes.models.get(mid, {}).get("protocol") == protocol
                )
            if source and (previous or not same_service):
                raise ValueError("只能从同一语音服务的已有声音另存")
            if mid and mid not in by_id:
                # The service was removed. Keep the sound without rebinding it.
                mid = vid = ""
                v = {}
            preset = dict(
                id=ref, name=name, active_custom_tts_id=mid, tts_provider_id=provider, voice_id=vid.strip()
            )
            if (mid or provider) and not vid.strip() and not v.get("sample_id") and not v.get("tone_missing"):
                if v.get("use_default_tone") is True:
                    preset["use_default_tone"] = True
            if v.get("tone_missing") is True:
                if vid or v.get("sample_id"):
                    raise ValueError("请检查待选音色的声音")
                preset["tone_missing"] = True

            legacy = by_id.get(mid, {})
            protocol = legacy.get("protocol")
            model_name = legacy.get("model", "")
            if mid and protocol not in AUDIO_PROFILES:
                if previous.get("active_custom_tts_id") != mid:
                    raise ValueError(f"「{name}」的语音服务协议不可用，请重新选择服务")
                presets[ref] = dict(previous, name=name)
                continue
            if provider:
                host = self.catalog.connected_provider(provider)
                protocol = self.catalog.provider_protocol(host) if host else None
                model_name = shared.get(provider) or check_text(v.get("model_id") or "", 120).strip()
                if source and protocol not in AUDIO_PROFILES:
                    raise ValueError("请先恢复原声音的托管服务")
                if not host and previous.get("tts_provider_id") == provider and previous.get("extra"):
                    preset["extra"] = previous["extra"]
                # 多个旧声音的模型不一致时，保留原值直至用户明确统一。
                if provider not in shared and model_name:
                    preset["model_id"] = model_name
                if host and not model_name:
                    model_name = self.catalog.provider_model_name(host)
            profile = effective_profile(protocol, model_name) if protocol else None
            if v.get("sample_id"):
                sample = check_text(v["sample_id"], 32, True)
                if sample in self.library.deleting_samples:
                    raise ValueError("参考音频正在删除，请重新选择")
                if vid or not (provider or mid):
                    raise ValueError(f"请为「{name}」重新选择参考音频或音色")
                adapter = codec(protocol) if protocol else None
                if adapter and not adapter.supports_sample(model_name):
                    if profile and profile.get("cloning") == "cloud":
                        raise ValueError("该语音服务需要先创建云端音色")
                    raise ValueError("该语音服务或模型不支持克隆参考音频")
                if v.get("sample_text"):
                    preset["sample_text"] = check_text(v["sample_text"], 2000, True).strip()
                if adapter and adapter.NEEDS_TRANSCRIPT and not preset.get("sample_text"):
                    raise ValueError("需要参考音频原文")
                preset["sample_id"] = sample

            if "emotion_tuning" in previous:
                preset["emotion_tuning"] = previous["emotion_tuning"]
            self._apply_tuning(preset, v, legacy, protocol, model_name, profile, tuning if same_service else {})
            presets[ref] = preset
        return presets

    @staticmethod
    def _apply_tuning(preset, v, legacy, protocol, model_name, profile, old):
        mid, provider, name = preset["active_custom_tts_id"], preset["tts_provider_id"], preset["name"]
        if v.get("emotion"):
            preset["emotion"] = check_text(v["emotion"], 120).strip()
        if "pitch" in v:
            if type(v["pitch"]) is not int or not -12 <= v["pitch"] <= 12:
                raise ValueError("音调应为 -12 至 12 的整数")
            preset["pitch"] = v["pitch"]
        if not (mid or provider):
            return
        if profile:
            # A temporary model switch must not overwrite the preferred
            # format on an unrelated save. Validate it, adapt only at playback.
            unchanged = old and (provider or "format" in old or "sample_rate" in old) and all(
                v.get(k) == old.get(k) and type(v.get(k)) is type(old.get(k))
                for k in ("format", "sample_rate")
            )
            if unchanged:
                saved_audio_options(protocol, old, model_name)
                preset.update({k: old[k] for k in ("format", "sample_rate") if k in old})
            else:
                preset.update(audio_options(protocol, v, model_name))
        elif provider:
            # Preserve settings for a temporarily offline host without guessing its protocol.
            if "format" in v:
                preset["format"] = check_text(v["format"], 10, True)
            if type(v.get("sample_rate")) is int:
                preset["sample_rate"] = v["sample_rate"]
        for key, label, low, high, default, digits in (
            ("speed", "语速", 0.25, 2, 1, 2),
            ("volume", "音量", -20, 20, 0, 1),
        ):
            if profile and not profile.get(key):
                if key in old:
                    preset[key] = old[key]
                continue
            if not mid and key not in v:
                continue
            value = v.get(key, legacy.get(key, default))
            if type(value) not in (int, float) or not low <= value <= high:
                raise ValueError(f"声音「{name}」的{label}必须在 {low} 到 {high} 之间")
            preset[key] = round(value, digits)
        if "extra" in v:
            if not isinstance(v["extra"], dict):
                raise ValueError(f"声音「{name}」的高级协议参数格式错误")
            cleaned_extra = sanitize_extra(protocol, v["extra"]) if protocol else {}
            if cleaned_extra:
                preset["extra"] = cleaned_extra

    def _parse_plan(self, row, library, presets):
        if not isinstance(row, dict):
            raise ValueError("方案格式无效")
        name = check_text(row.get("name"), 255, True).strip()
        ps, ss = targets(row.get("personas")), targets(row.get("sessions"))
        if any(type(row.get(k)) is not bool for k in ("enabled", "all_sessions", "draft")):
            raise ValueError(f"方案「{name}」开关格式错误")
        if row["draft"] and row["enabled"]:
            raise ValueError(f"草稿「{name}」不能同时启用")
        mode = row.get("target_mode", "and")
        if mode not in ("or", "and"):
            raise ValueError("目标匹配方式无效")
        ref = check_text(row.get("preset_id"), 64)
        if ref not in presets:
            ref = ""
        data = row.get("settings")
        if (
            not isinstance(data, dict)
            or not REQUIRED_PLAN_FIELDS.issubset(data)
            or not isinstance(data.get("advanced"), dict)
            or not set(VOICE_ADVANCED).issubset(data["advanced"])
        ):
            raise ValueError(f"「{name}」的方案配置不完整")
        rid = check_text(row.get("rule_id"), 64)
        if rid not in library:
            rid = ""
        try:
            # Only expand validated shared rules. An empty reference never binds a rule.
            settings = self._plan_fields(data, library.get(rid, RULE_DEFAULTS))
        except ValueError as exc:
            raise ValueError(f"「{name}」{exc}") from exc
        return dict(
            name=name,
            enabled=row["enabled"],
            personas=ps,
            sessions=ss,
            target_mode="and",
            users=normalize_user_id_list(row.get("users", [])),
            all_sessions=row["all_sessions"],
            preset_id=ref,
            plan_id=check_text(row.get("plan_id"), 64, True),
            draft=row["draft"],
            rule_id=rid,
            settings=settings,
        )

    def resolve_saved_key(self, model):
        """An existing key may only be reused on the same saved endpoint and protocol."""
        if not isinstance(model, dict) or not model.get("has_api_key") or model.get("api_key"):
            return model
        saved = self.plans.routes.models.get(str(model.get("id") or ""))
        cleartext_proxy_changed = bool(saved) and (
            str(saved.get("base_url") or "").lower().startswith("http://")
            and normalize_proxy_url(saved.get("proxy")) != normalize_proxy_url(model.get("proxy"))
        )
        if (
            not saved
            or not model.get("id")
            or not saved.get("api_key")
            or any(saved[k] != model.get(k) for k in ("base_url", "protocol"))
            or cleartext_proxy_changed
        ):
            raise ValueError("语音服务已更改，请重新填写密钥或明确清除原密钥")
        return {**model, "api_key": saved["api_key"]}

    def _export_normalized_config(self) -> dict[str, Any]:
        models = self.plans.get_custom_tts_models()
        for model in models:
            model["has_api_key"] = bool(model.pop("api_key", ""))
        return {
            "enable": bool(self.config.get("enable", True)),
            "tts_concurrency": clamp_int(self.config.get("tts_concurrency"), 4, 1, 32),
            "default_voice_enabled": bool(self.config.get("default_voice_enabled", True)),
            "voice_id": str(self.config.get("voice_id") or ""),
            "persona_voices": self._profiles(),
            "tts_provider_id": str(self.config.get("tts_provider_id", "") or "").strip(),
            "voice_language": self.plans.get_target_language(),
            "enable_smart_judge": self.plans.get_enable_smart_judge(),
            "speak_tendency": self.plans.get_speak_tendency(),
            "speak_probability": self.plans.get_speak_probability(),
            "enable_custom_judge": self.plans.get_enable_custom_judge(),
            "custom_judge_rules": self.plans.get_custom_judge_rules(),
            "enable_advanced_tts": self.plans.get_enable_advanced_tts(),
            "single_round_tool": True,  # 兼容 v3 配置，运行时不再使用开关
            "active_custom_tts_id": self.plans.get_active_custom_tts_id(),
            "custom_tts_models": models,
            "provider_models": self.config.get("provider_models") or [],
            "output_mode": self.plans.get_output_mode(),
            "advanced": {
                "enable_text_clean": self.plans.get_enable_text_clean(),
                "custom_clean_rules": self.plans.get_custom_clean_rules(),
                "skip_code_and_url": self.plans.get_skip_code_and_url(),
                "skip_regex_rules": self.plans.get_skip_regex_rules(),
                "max_voice_length": self.plans.get_max_voice_length(),
                "group_cooldown": self.plans.get_group_cooldown(),
                "custom_prompt_template": self.plans.get_custom_prompt_template(),
            },
        }

    @staticmethod
    def _digest(value):
        raw = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(raw.encode()).hexdigest()

    def _access_values(self):
        return {"enable": bool(self.config.get("enable", True))}

    def revision(self):
        # A switch can change twice while a save is in flight. Keep a separate
        # generation so stale forms can still merge unrelated edits safely.
        body = {k: v for k, v in self.config.items() if k not in ACCESS_KEYS}
        return {
            "body": self._digest((self._write_epoch, body)),
            "access": self._digest(self._access_values()),
            "access_version": self._access_version,
        }

    def _persist(self, previous):
        try:
            self.config.save_config()
        except Exception:
            self.config.clear()
            self.config.update(previous)
            return False
        if bool(previous.get("enable", True)) != self._access_values()["enable"]:
            self._access_version += 1
        if {k: v for k, v in previous.items() if k not in ACCESS_KEYS} != {
            k: v for k, v in self.config.items() if k not in ACCESS_KEYS
        }:
            self._write_epoch = secrets.token_hex(16)
            self._cancelled_writes.clear()
        self.plans.settings_changed()
        self._last_write = None
        return True

    def set_enabled(self, enabled: bool):
        """The chat command and the panel's emergency switch share this write."""
        if self.plans.closing or type(enabled) is not bool:
            return False
        if self.config.get("enable", True) is enabled:
            return True
        previous = dict(self.config)
        self.config["enable"] = enabled
        return self._persist(previous)

    def save_detached_presets(self, presets):
        if self.plans.closing:
            return False
        previous = dict(self.config)
        self.config["voice_presets"] = presets
        return self._persist(previous)

    async def api_get_config(self):
        # One lightweight local check per hosted audition, including cache hits.
        # Direct calls during host startup have no web request context.
        try:
            query = getattr(web_request, "query", None)
        except RuntimeError:
            query = None
        if query and query.get("providers_only") == "1":
            return json_response({"tts_providers": self.catalog.list_tts_providers()})
        personas = await self.plans.persona_ids()
        unavailable = False
        try:
            library = (await asyncio.to_thread(self.library.execute, {}))["items"]
        except (OSError, sqlite3.Error):
            library = []
            unavailable = True
        revision = self.revision()
        last = self._last_write
        return json_response(
            {
                "version": PLUGIN_VERSION,
                "revision": revision,
                "last_save_id": last[2] if last and last[1] == revision else "",
                "library_unavailable": unavailable,
                "library": library,
                "personas": personas,
                "routing": self._export_routes(),
                "audio_profiles": AUDIO_PROFILES,
                "extra_schemas": EXTRA_SCHEMAS,
                "preview_samples": PREVIEW_SAMPLES,
                "config": self._export_normalized_config(),
                "tts_providers": self.catalog.list_tts_providers(),
                "sessions": self.sessions.collect_all_sessions(),
                "users": self.sessions.collect_known_users(),
                "native_tts_enabled": self.catalog.is_native_tts_enabled(),
            }
        )

    def _validate_rule(self, raw):
        rule = {}
        labels = {
            "custom_judge_rules": "自定义判断规则",
            "custom_clean_rules": "自定义清洗规则",
            "skip_regex_rules": "智能跳过正则规则",
            "custom_prompt_template": "自定义提示词模板",
        }
        for key, default in RULE_DEFAULTS.items():
            value = raw.get(key, default)
            if isinstance(default, bool):
                rule[key] = bool(value)
                continue
            text = str(value or "").strip()
            if len(text) > MAX_TEXT_FIELD_LEN:
                raise ValueError(f"{labels[key]}长度不能超过 {MAX_TEXT_FIELD_LEN} 字符")
            rule[key] = text
        error = self.cleaning.validate_custom_clean_rules(rule["custom_clean_rules"])
        if not error:
            error = self.cleaning.validate_skip_regex_rules(rule["skip_regex_rules"])
        if error:
            raise ValueError(error)
        return rule

    @staticmethod
    def _plan_fields(payload, rule):
        """Plan settings never contain service credentials, saved IDs or global switches."""
        language = target_language(payload.get("voice_language"))[:64]
        mode = str(payload.get("output_mode") or "text_then_voice").strip()
        if mode not in VALID_OUTPUT_MODES:
            raise ValueError("不支持的消息输出方式")

        smart = str(payload.get("trigger_mode") or "smart").strip() != "probability"
        try:
            raw = float(payload.get("speak_tendency", 50))
            if not math.isfinite(raw):
                raise ValueError
            tendency = snap_tendency(raw)
        except (TypeError, ValueError, OverflowError):
            raise ValueError("请重新选择智能判断的发声场景") from None
        try:
            if payload.get("speak_probability") not in (None, ""):
                probability = round(float(payload["speak_probability"]))
            elif "trigger_probability" in payload:
                probability = legacy_percent(payload["trigger_probability"])
                if "speak_tendency" not in payload:
                    tendency = snap_tendency(probability)
            else:
                probability = round(raw)
        except (TypeError, ValueError, OverflowError):
            raise ValueError("触发概率必须是 0 到 100 之间的整数") from None

        adv = payload.get("advanced")
        adv = adv if isinstance(adv, dict) else {}

        def number(key, default, lo, hi, label):
            value = adv.get(key)
            if value in (None, ""):
                return default
            try:
                return max(lo, min(hi, int(value)))
            except (TypeError, ValueError, OverflowError):
                raise ValueError(f"{label}必须是整数") from None

        fields = _with_rule({
            "voice_language": language,
            "enable_smart_judge": bool(payload.get("enable_smart_judge", smart)),
            "speak_tendency": tendency,
            "speak_probability": max(0, min(100, probability)),
            "enable_advanced_tts": bool(payload.get("enable_advanced_tts", payload.get("enable_tool_calling", True))),
            "single_round_tool": True,
            "output_mode": mode,
            "advanced": {
                "max_voice_length": number("max_voice_length", 200, 10, 2000, "最大语音字数"),
                "group_cooldown": number("group_cooldown", 0, 0, 3600, "群聊发声间隔"),
            },
        }, rule)
        # AstrBot rewrites the file on reload even if only the field order differs.
        fields["advanced"] = {key: fields["advanced"][key] for key in VOICE_ADVANCED}
        return fields

    def parse_config(self, payload):
        advanced = payload.get("advanced")
        advanced = dict(advanced) if isinstance(advanced, dict) else {}
        for key in ("enable_text_clean", "custom_clean_rules"):
            if key in payload:
                advanced.setdefault(key, payload[key])
        rule = self._validate_rule(_rule_values({**payload, "advanced": advanced}))

        if "custom_tts_models" in payload:
            raw_models = payload["custom_tts_models"]
            if not isinstance(raw_models, list):
                raise ValueError("语音服务列表无效")
            for item in raw_models:
                if not isinstance(item, dict):
                    raise ValueError("语音服务格式无效")
                proxy = str(item.get("proxy") or "").strip()
                if proxy and not normalize_proxy_url(proxy):
                    raise ValueError("代理地址格式无效，请以 http:// 或 https:// 开头")
            models = normalize_custom_tts_models(raw_models, preserve_unknown=True)
        else:
            models = self.plans.get_custom_tts_models()
        return {
            **self._plan_fields(payload, rule),
            "enable": bool(payload.get("enable", True)),
            "tts_concurrency": clamp_int(payload.get("tts_concurrency", self.config.get("tts_concurrency")), 4, 1, 32),
            "default_voice_enabled": payload.get("default_voice_enabled", True) is True,
            "voice_id": str(payload.get("voice_id") or "").strip()[:200],
            "tts_provider_id": str(payload.get("tts_provider_id") or "").strip()[:200],
            "active_custom_tts_id": str(payload.get("active_custom_tts_id") or "").strip()[:64],
            "custom_tts_models": models,
        }

    def _cancel_write(self, save_id, expected, current):
        # A timed-out bridge request can be in transit or awaiting SQLite.
        # Resolve the receipt and cancel atomically, before reporting no change.
        if not isinstance(save_id, str) or not 0 < len(save_id) <= 64:
            raise ValueError("无效的保存标识")
        if self._last_write and self._last_write[1:] == (current, save_id):
            return self._save_result(current)
        if expected.get("body") == current["body"]:
            self._cancelled_writes.add(save_id)
            if len(self._cancelled_writes) > 1024:
                # Invalidate old requests before dropping any cancellation.
                self._write_epoch = secrets.token_hex(16)
                self._cancelled_writes.clear()
                current = self.revision()
        if current != expected:
            return json_response({"saved": False, "conflict": True})
        return json_response({"saved": False, "cancelled": save_id})

    async def api_save_config(self):
        payload = await web_request.json(default=None)
        if not isinstance(payload, dict):
            return error_response("无效的配置数据格式", status_code=400)

        try:
            expected = payload.get("revision")
            current = self.revision()
            conflict = {"saved": False, "conflict": True}
            if not isinstance(expected, dict) or self.plans.closing:
                return json_response(conflict)
            if "cancel_save_id" in payload:
                return self._cancel_write(payload["cancel_save_id"], expected, current)
            save_id = payload.get("save_id", "")
            if not isinstance(save_id, str) or len(save_id) > 64:
                raise ValueError("无效的保存标识")
            token = self._digest(payload)
            if self._last_write and self._last_write[:2] == (token, current):
                return self._save_result(current)
            if expected.get("body") != current["body"] or save_id in self._cancelled_writes:
                return json_response(conflict)
            if payload.get("disable_only") is True:
                if payload.get("enable") is not False or payload.keys() - {"revision", "disable_only", "enable", "save_id"}:
                    raise ValueError("仅停用请求包含其他设置")
                if current != expected:
                    return json_response(conflict)
                if not self.set_enabled(False):
                    return error_response(SAVE_FAILED, status_code=500)
                return self._record_write(token, save_id)
            raw_models = payload.get("custom_tts_models")
            if not isinstance(raw_models, list) or len(raw_models) > 30:
                raise ValueError("语音服务列表无效或超过 30 项")
            parsed = self.parse_config(
                {**payload, "custom_tts_models": [self.resolve_saved_key(m) for m in raw_models]}
            )
            if (expected.get("access") != current["access"]
                    or expected.get("access_version") != current["access_version"]):
                # A stale editor may change a voice or plan but never restore stale access settings.
                proposed = self._digest({k: parsed[k] for k in ACCESS_KEYS})
                if proposed != expected.get("access"):
                    return json_response(conflict)
                parsed.update(self._access_values())
            if payload.get("persona_config_version") != 3:
                raise ValueError("请刷新设置页后再保存")
            deletion = self.library.deletion_revision
            parsed.update(await self._parse_routes(payload, parsed))
            if (
                self.plans.closing
                or save_id in self._cancelled_writes
                or self.library.deletion_revision != deletion
                or self.revision() != current
            ):
                return json_response(conflict)
        except (ValueError, TypeError, OverflowError) as exc:
            return error_response(str(exc), status_code=400)

        previous = dict(self.config)
        self.config.update(parsed)
        self.config.update(LEGACY_FREQUENCY)
        for key in (*LEGACY_KEYS, "audition_presets", "session_overrides"):
            self.config.pop(key, None)
        if not self._persist(previous):
            return error_response(SAVE_FAILED, status_code=500)
        return self._record_write(token, save_id)

    def _record_write(self, token, save_id):
        revision = self.revision()
        self._last_write = (token, revision, save_id)
        return self._save_result(revision)

    def _save_result(self, revision):
        return json_response(
            {
                "saved": True,
                "revision": revision,
                "access": self._access_values(),
                "tts_providers": self.catalog.list_tts_providers(),
                "hosted_audio": [
                    {k: v[k] for k in ("id", "tts_provider_id", "format", "sample_rate")}
                    for v in self.config.get("voice_presets") or ()
                    if isinstance(v, dict) and v.get("tts_provider_id") and "id" in v
                    and "format" in v and "sample_rate" in v
                ],
                "native_tts_enabled": self.catalog.is_native_tts_enabled(),
            }
        )
