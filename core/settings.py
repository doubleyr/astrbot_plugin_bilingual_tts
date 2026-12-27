"""Configuration validation, optimistic writes and rollback."""

from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import math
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
    PLAN_FIELDS,
    PLUGIN_VERSION,
    PREVIEW_SAMPLES,
    REQUIRED_PLAN_FIELDS,
    RULE_DEFAULTS,
    SAME_LANG_ALIASES,
    SAME_LANG_LABEL,
    SAVE_FAILED,
    VALID_OUTPUT_MODES,
    VOICE_ADVANCED,
    _rule_values,
    _with_rule,
)
from ..providers import AUDIO_PROFILES, EXTRA_SCHEMAS, audio_options, codec, effective_profile, sanitize_extra
from .catalog import ProviderCatalog
from .cleaning import SpeechCleaner
from .files import AudioFiles
from .library import VoiceLibrary
from . import expression
from .plans import VoicePlans
from .sessions import SessionDirectory
from .validation import (
    clamp_int,
    normalize_custom_tts_models,
    normalize_proxy_url,
    normalize_user_id_list,
    snap_tendency,
    voice_fields,
)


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

    def _profiles(self):
        rows = self.config.get("persona_voices", [])
        return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []

    def _export_routes(self):
        # 首次保存后以实际规则库为准，允许用户彻底清空列表。
        rules = list(self.config.get("voice_rules") or [])
        if self.config.get("persona_config_version") != 3:
            rules.insert(0, dict(id="default", name="默认规则", **RULE_DEFAULTS))
        plans = []
        for row in self.config.get("voice_plans") or []:
            plan = dict(row)
            try:
                plan["expression"] = expression.for_plan(row, self.config.get("expression_presets"))
            except ValueError:
                plan["expression"] = None
            plan.pop("expression_preset_id", None)
            plans.append(plan)
        return dict(
            voice_plans=plans,
            voice_presets=self.config.get("voice_presets") or [],
            voice_rules=rules,
            rule_template=RULE_DEFAULTS,
        )

    async def _parse_routes(self, payload, parsed):
        def check_text(value, limit, required=False):
            if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
                raise ValueError("名称、目标或 ID 为空或过长")
            return value

        def targets(items):
            if not isinstance(items, list):
                raise ValueError("方案目标格式错误")
            return list(dict.fromkeys(check_text(v, 1024, True) for v in items))

        models = parsed["custom_tts_models"]
        raw_models = payload.get("custom_tts_models")
        by_id = {m["id"]: m for m in models}
        if (
            not isinstance(raw_models, list)
            or len(raw_models) != len(models)
            or any(raw.get("id") != m["id"] for raw, m in zip(raw_models, models))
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
        if any("expression" in row and row["expression"] is not None
               for row in self.config.get("voice_plans") or []) and payload.get("expression_version") != 2:
            raise ValueError("请刷新设置页，以保留情绪演绎参数")
        raw_rules = payload.get("voice_rules")
        if not isinstance(raw_rules, list):
            raise ValueError("语音规则格式错误")
        library = {}
        rules = []
        for raw in raw_rules:
            if not isinstance(raw, dict):
                raise ValueError("语音规则格式错误")
            rid = check_text(raw.get("id"), 64, True)
            label = check_text(raw.get("name"), 255, True).strip()
            if rid in library or any(type(raw.get(k)) is not type(v) for k, v in RULE_DEFAULTS.items()):
                raise ValueError(f"规则「{label}」标识重复或内容不完整")
            # 未被方案引用的规则也必须经过相同的文本、正则校验。
            try:
                normal = self.parse_config(_with_rule({"custom_tts_models": []}, raw))
            except ValueError as exc:
                raise ValueError(f"规则「{label}」{exc}") from exc
            library[rid] = _rule_values(normal)
            rules.append(dict(id=rid, name=label, **library[rid]))
        sample_ids = None
        presets, rows, ids = [], [], set()
        for v in voices:
            if not isinstance(v, dict):
                raise ValueError("声音格式无效")
            ref = check_text(v.get("id"), 64, True)
            name = check_text(v.get("name"), 255, True).strip()
            mid = check_text(v.get("active_custom_tts_id", ""), 64)
            provider = check_text(v.get("tts_provider_id", ""), 200)
            vid = check_text(v.get("voice_id", ""), 200)
            if ref in ids or (mid and provider) or (vid and not (mid or provider)):
                raise ValueError(f"请检查声音「{name}」的语音服务和音色 ID")
            if mid and mid not in by_id:
                # The service was removed. Keep the sound without rebinding it.
                mid = vid = ""
                v = {}
            ids.add(ref)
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
            if v.get("sample_id"):
                sample = check_text(v["sample_id"], 32, True)
                if sample in self.library.deleting_samples:
                    raise ValueError("参考音频正在删除，请重新选择")
                # 迁移后样本文件暂缺时仍可保存其它设置，不允许新绑定无效样本。
                existing = any(
                    isinstance(old, dict) and old.get("id") == ref and old.get("sample_id") == sample
                    for old in self.config.get("voice_presets") or []
                )
                if not existing and sample_ids is None:
                    try:
                        # Never wait on SQLite in the event loop. The caller rechecks both revisions.
                        sample_ids = await asyncio.to_thread(self.library.sample_ids)
                    except (sqlite3.Error, OSError):
                        raise ValueError("请检查音色库是否可用") from None
                if (not existing and sample not in sample_ids) or vid or not (provider or mid):
                    raise ValueError(f"请为「{name}」重新选择参考音频或音色")
                proto_for_sample = by_id[mid]["protocol"] if mid else ""
                model_for_sample = by_id[mid]["model"] if mid else ""
                if provider:
                    host = self.catalog.connected_provider(provider)
                    if host:
                        proto_for_sample = self.catalog.provider_protocol(host)
                    model_for_sample = shared.get(provider) or v.get("model_id", "")
                adapter = codec(proto_for_sample) if proto_for_sample else None
                sample_profile = effective_profile(proto_for_sample, model_for_sample) if proto_for_sample else {}
                if adapter and not adapter.supports_sample(model_for_sample):
                    if sample_profile.get("cloning") == "cloud":
                        raise ValueError("该语音服务需要先创建云端音色")
                    raise ValueError("该语音服务或模型不支持克隆参考音频")
                if v.get("sample_text"):
                    preset["sample_text"] = check_text(v["sample_text"], 2000, True).strip()
                if adapter and adapter.NEEDS_TRANSCRIPT and not preset.get("sample_text"):
                    raise ValueError("需要参考音频原文")
                preset["sample_id"] = sample
            tuning = expression.emotion_tuning(v.get("emotion_tuning", {}))
            if tuning:
                preset["emotion_tuning"] = tuning
            if v.get("emotion"):
                preset["emotion"] = check_text(v["emotion"], 120).strip()
            if "pitch" in v:
                if type(v["pitch"]) is not int or not -12 <= v["pitch"] <= 12:
                    raise ValueError("音调应为 -12 至 12 的整数")
                preset["pitch"] = v["pitch"]
            # 多个旧声音的模型不一致时，保留原值直至用户明确统一。
            if provider and provider not in shared and v.get("model_id"):
                preset["model_id"] = check_text(v.get("model_id", ""), 120).strip()
            if mid or provider:
                legacy = by_id.get(mid, {})
                protocol = legacy.get("protocol")
                model_name = legacy.get("model", "")
                if provider:
                    host = self.catalog.connected_provider(provider)
                    if host:
                        protocol = self.catalog.provider_protocol(host)
                    model_name = shared.get(provider) or v.get("model_id", "")
                profile = effective_profile(protocol, model_name) if protocol else None
                if profile:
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
            presets.append(preset)
        for row in plans:
            if not isinstance(row, dict):
                raise ValueError("方案格式无效")
            name = check_text(row.get("name"), 255, True).strip()
            ps, ss = targets(row.get("personas")), targets(row.get("sessions"))
            if any(type(row.get(k)) is not bool for k in ("enabled", "muted", "all_sessions")):
                raise ValueError(f"方案「{name}」开关格式错误")
            mode = row.get("target_mode", "and")
            if mode not in ("or", "and"):
                raise ValueError("目标匹配方式无效")
            mode = "and"
            ref = check_text(row.get("preset_id"), 64)
            if ref not in ids:
                ref = ""
            delivery = expression.for_plan(row, self.config.get("expression_presets"))
            data = row.get("settings")
            if (
                not isinstance(data, dict)
                or not REQUIRED_PLAN_FIELDS.issubset(data)
                or not isinstance(data.get("advanced"), dict)
                or not set(VOICE_ADVANCED).issubset(data["advanced"])
            ):
                raise ValueError(f"「{name}」的方案配置不完整")
            fields = {k: data[k] for k in REQUIRED_PLAN_FIELDS}
            if "speak_probability" in data:
                fields["speak_probability"] = data["speak_probability"]
            rid = check_text(row.get("rule_id"), 64)
            if rid not in library:
                rid = ""
            # 空规则 ID 仅重置展开字段，不绑定规则，运行时不发声。
            fields = _with_rule(fields, library[rid] if rid else RULE_DEFAULTS)
            try:
                normal = self.parse_config({**fields, "custom_tts_models": []})
            except ValueError as exc:
                raise ValueError(f"「{name}」{exc}") from exc
            settings = voice_fields(normal)
            rows.append(
                dict(
                    name=name,
                    enabled=row["enabled"],
                    muted=row["muted"],
                    personas=ps,
                    sessions=ss,
                    target_mode=mode,
                    users=normalize_user_id_list(row.get("users", [])),
                    all_sessions=row["all_sessions"],
                    preset_id=ref,
                    expression=delivery,
                    rule_id=rid,
                    settings={k: settings[k] for k in PLAN_FIELDS},
                )
            )
        # 只在保存方案时完成迁移。未被引用的旧模型保留原参数，直到首次用于声音。
        used = {v["active_custom_tts_id"] for v in presets}
        for model in models:
            if model["id"] in used:
                for key in ("voice_id", "speed", "volume"):
                    model.pop(key, None)
        return dict(
            voice_plans=rows,
            voice_presets=presets,
            voice_rules=rules,
            persona_config_version=3,
            provider_models=[dict(id=k, model=v) for k, v in shared.items()],
            persona_voices=[],
        )

    def resolve_saved_key(self, model):
        """An existing key may only be reused on the same saved endpoint and protocol."""
        if not isinstance(model, dict) or not model.get("has_api_key") or model.get("api_key"):
            return model
        saved = self.plans.get_active_custom_tts_model(str(model.get("id") or ""))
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
        # Hash live state, including changes made by chat commands, without adding a counter to user config.
        return {
            "body": self._digest({k: v for k, v in self.config.items() if k not in ACCESS_KEYS}),
            "access": self._digest(self._access_values()),
        }

    def _persist(self, previous):
        try:
            self.config.save_config()
        except Exception:
            self.config.clear()
            self.config.update(previous)
            self.plans.invalidate_runtime_caches()
            return False
        self.plans.invalidate_runtime_caches(previous)
        self._last_write = None
        return True

    def command_update(self, target, **changes):
        previous = copy.deepcopy(dict(self.config))
        target.update(changes)
        return self._persist(previous)

    async def api_get_config(self):
        personas = await self.plans.persona_ids()
        unavailable = False
        try:
            library = (await asyncio.to_thread(self.library.execute, {}))["items"]
        except (OSError, sqlite3.Error):
            library = []
            unavailable = True
        return json_response(
            {
                "version": PLUGIN_VERSION,
                "revision": self.revision(),
                "library_unavailable": unavailable,
                "library": library,
                "personas": personas,
                "routing": self._export_routes(),
                "expression_catalog": expression.CATALOG,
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

    def parse_config(self, payload):
        enable = bool(payload.get("enable", True))
        tts_provider_id = str(payload.get("tts_provider_id", "") or "").strip()[:200]

        voice_language = str(payload.get("voice_language", "日语") or "日语").strip()[:64]
        if voice_language.lower() in SAME_LANG_ALIASES or voice_language in SAME_LANG_ALIASES:
            voice_language = SAME_LANG_LABEL

        if "enable_smart_judge" in payload:
            enable_smart_judge = bool(payload.get("enable_smart_judge", True))
        else:
            legacy_mode = str(payload.get("trigger_mode", "smart") or "smart").strip()
            enable_smart_judge = legacy_mode != "probability"

        if "speak_tendency" in payload:
            raw_tendency = payload.get("speak_tendency", 50)
            try:
                fval = float(raw_tendency)
                if not math.isfinite(fval):
                    raise ValueError
                speak_tendency = snap_tendency(fval, 50)
            except (TypeError, ValueError):
                raise ValueError("说话倾向必须是 0 / 25 / 50 / 75 / 100 之一")
        elif "trigger_probability" in payload:
            try:
                p_val = float(payload.get("trigger_probability", 1.0))
                if not math.isfinite(p_val):
                    raise ValueError
                pct = int(round(p_val * 100)) if p_val <= 1.0 else int(round(p_val))
                speak_tendency = max(1, min(100, pct))
            except (TypeError, ValueError):
                raise ValueError("说话倾向必须是 1 到 100 之间的有效数字")
        else:
            speak_tendency = 50

        if "speak_probability" in payload and payload.get("speak_probability") not in (None, ""):
            try:
                p_fval = float(payload.get("speak_probability"))
                if not math.isfinite(p_fval):
                    raise ValueError
                speak_probability = max(0, min(100, int(round(p_fval))))
            except (TypeError, ValueError):
                raise ValueError("触发概率必须是 0 到 100 之间的整数")
        else:
            speak_probability = speak_tendency

        enable_custom_judge = bool(payload.get("enable_custom_judge", False))
        custom_judge_rules = str(payload.get("custom_judge_rules", "") or "").strip()
        if len(custom_judge_rules) > MAX_TEXT_FIELD_LEN:
            raise ValueError(f"自定义判断规则长度不能超过 {MAX_TEXT_FIELD_LEN} 字符")
        if "enable_advanced_tts" in payload:
            enable_advanced_tts = bool(payload.get("enable_advanced_tts", False))
        else:
            enable_advanced_tts = bool(payload.get("enable_tool_calling", True))
        if "custom_tts_models" in payload and isinstance(payload["custom_tts_models"], list):
            for item in payload["custom_tts_models"]:
                if isinstance(item, dict):
                    raw_proxy = str(item.get("proxy") or "").strip()
                    if raw_proxy and not normalize_proxy_url(raw_proxy):
                        raise ValueError("代理地址格式无效，请以 http:// 或 https:// 开头")
        custom_tts_models = normalize_custom_tts_models(
            payload["custom_tts_models"]
            if "custom_tts_models" in payload
            else self.plans.get_custom_tts_models()
        )
        active_custom_tts_id = str(payload.get("active_custom_tts_id", "") or "").strip()[:64]

        output_mode = str(payload.get("output_mode", "text_then_voice") or "text_then_voice").strip()
        if output_mode not in VALID_OUTPUT_MODES:
            raise ValueError("不支持的消息输出方式")

        adv_in = payload.get("advanced")
        if not isinstance(adv_in, dict):
            adv_in = {}

        # 兼容前端新结构（advanced 内）与旧版顶层传入
        if "enable_text_clean" in adv_in:
            enable_text_clean = bool(adv_in.get("enable_text_clean", True))
        else:
            enable_text_clean = bool(payload.get("enable_text_clean", True))

        if "custom_clean_rules" in adv_in:
            custom_clean_rules = str(adv_in.get("custom_clean_rules", "") or "").strip()
        else:
            custom_clean_rules = str(payload.get("custom_clean_rules", "") or "").strip()
        if len(custom_clean_rules) > MAX_TEXT_FIELD_LEN:
            raise ValueError(f"自定义清洗规则长度不能超过 {MAX_TEXT_FIELD_LEN} 字符")
        clean_err = self.cleaning.validate_custom_clean_rules(custom_clean_rules)
        if clean_err:
            raise ValueError(clean_err)

        raw_max_len = adv_in.get("max_voice_length", "")
        if raw_max_len in (None, ""):
            max_voice_length = 200
        else:
            try:
                max_voice_length = max(10, min(2000, int(raw_max_len)))
            except (TypeError, ValueError):
                raise ValueError("最大语音字数必须是整数")

        raw_cooldown = adv_in.get("group_cooldown", "")
        if raw_cooldown in (None, ""):
            group_cooldown = 0
        else:
            try:
                group_cooldown = max(0, min(3600, int(raw_cooldown)))
            except (TypeError, ValueError):
                raise ValueError("群聊冷却时间必须是整数")

        skip_code_and_url = bool(adv_in.get("skip_code_and_url", True))
        skip_regex_rules = str(adv_in.get("skip_regex_rules", "") or "").strip()
        if len(skip_regex_rules) > MAX_TEXT_FIELD_LEN:
            raise ValueError(f"智能跳过正则规则长度不能超过 {MAX_TEXT_FIELD_LEN} 字符")
        skip_err = self.cleaning.validate_skip_regex_rules(skip_regex_rules)
        if skip_err:
            raise ValueError(skip_err)

        custom_prompt_template = str(adv_in.get("custom_prompt_template", "") or "").strip()
        if len(custom_prompt_template) > MAX_TEXT_FIELD_LEN:
            raise ValueError(f"自定义提示词模板长度不能超过 {MAX_TEXT_FIELD_LEN} 字符")

        parsed = {
            "default_voice_enabled": payload.get("default_voice_enabled", True) is True,
            "voice_id": str(payload.get("voice_id") or "").strip()[:200],
        }
        parsed["enable"] = enable
        parsed["tts_concurrency"] = clamp_int(payload.get("tts_concurrency", self.config.get("tts_concurrency")), 4, 1, 32)
        parsed["tts_provider_id"] = tts_provider_id
        parsed["voice_language"] = voice_language
        parsed["enable_smart_judge"] = enable_smart_judge
        parsed["speak_tendency"] = speak_tendency
        parsed["speak_probability"] = speak_probability
        parsed["enable_custom_judge"] = enable_custom_judge
        parsed["custom_judge_rules"] = custom_judge_rules
        parsed["enable_advanced_tts"] = enable_advanced_tts
        parsed["single_round_tool"] = True
        parsed["active_custom_tts_id"] = active_custom_tts_id
        parsed["custom_tts_models"] = custom_tts_models
        parsed["output_mode"] = output_mode
        parsed["advanced"] = {
            "enable_text_clean": enable_text_clean,
            "custom_clean_rules": custom_clean_rules,
            "skip_code_and_url": skip_code_and_url,
            "skip_regex_rules": skip_regex_rules,
            "max_voice_length": max_voice_length,
            "group_cooldown": group_cooldown,
            "custom_prompt_template": custom_prompt_template,
        }

        return parsed

    async def api_save_config(self):
        payload = await web_request.json(default=None)
        if not isinstance(payload, dict):
            return error_response("无效的配置数据格式", status_code=400)

        try:
            expected = payload.get("revision")
            current = self.revision()
            token = self._digest(payload)
            if self._last_write == (token, current):
                return self._save_result()
            conflict = {"saved": False, "conflict": True}
            if not isinstance(expected, dict) or expected.get("body") != current["body"]:
                return json_response(conflict)
            raw_models = payload.get("custom_tts_models")
            if not isinstance(raw_models, list) or len(raw_models) > 30:
                raise ValueError("语音服务列表无效或超过 30 项")
            parsed = self.parse_config(
                {**payload, "custom_tts_models": [self.resolve_saved_key(m) for m in raw_models]}
            )
            if expected.get("access") != current["access"]:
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
                or self.library.deletion_revision != deletion
                or self.revision() != current
            ):
                return json_response(conflict)
        except (ValueError, TypeError, OverflowError) as exc:
            return error_response(str(exc), status_code=400)

        previous = dict(self.config)
        self.config.update(parsed)
        for legacy_key in (
            "audition_presets",
            "session_overrides",
            "custom_language",
            "dual_output",
            "voice_first",
            "decision_provider_id",
            "enable_text_clean",
            "custom_clean_rules",
            "max_voice_length",
            "custom_prompt_template",
            "trigger_mode",
            "trigger_probability",
            "judge_provider_id",
            "enable_tool_calling",
        ):
            if legacy_key in self.config:
                try:
                    del self.config[legacy_key]
                except Exception:
                    pass

        if not self._persist(previous):
            return error_response(SAVE_FAILED, status_code=500)
        self._last_write = (token, self.revision())
        return self._save_result()

    def _save_result(self):
        return json_response(
            {
                "saved": True,
                "revision": self.revision(),
                "access": self._access_values(),
                "native_tts_enabled": self.catalog.is_native_tts_enabled(),
            }
        )
