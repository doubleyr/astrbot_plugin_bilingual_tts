"""Configuration validation, optimistic writes and rollback."""

from __future__ import annotations

import asyncio
import hashlib
import json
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
    CONFIG_VERSION,
    MAX_TEXT_FIELD_LEN,
    PLUGIN_VERSION,
    PREVIEW_SAMPLES,
    RULE_DEFAULTS,
    SAVE_FAILED,
)
from ..providers import (
    AUDIO_OVERRIDES,
    AUDIO_PROFILES,
    EXTRA_SCHEMAS,
    audio_options,
    effective_profile,
    sanitize_extra,
    volume_bounds,
)
from .catalog import ProviderCatalog, connection_identity, hosted_model, saved_audio_options
from .cleaning import SpeechCleaner
from .files import AudioFiles
from .library import VoiceLibrary
from .plans import VoicePlans, has_selected_tone, sample_error
from .sessions import SessionDirectory
from .validation import (
    check_text,
    normalize_custom_tts_models,
    normalize_proxy_url,
    parse_globals,
    parse_plan,
    rule_fields,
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
        self._write_epoch = secrets.token_hex(16)
        self._access_version = 0
        self._cancelled_writes = set()

    def _export_routes(self):
        return {
            "voice_plans": self.config["voice_plans"],
            "voice_presets": self.config["voice_presets"],
            "voice_rules": [
                dict(id=r["id"], name=r["name"], **rule_fields(r)) for r in self.config["voice_rules"]
            ],
            "rule_template": RULE_DEFAULTS,
        }

    def _parse_services(self, raw):
        if not isinstance(raw, list) or len(raw) > 30:
            raise ValueError("语音服务列表无效或超过 30 项")
        resolved = []
        for item in raw:
            if not isinstance(item, dict):
                raise ValueError("语音服务格式无效")
            check_text(item.get("id"), 64, True)
            proxy = str(item.get("proxy") or "").strip()
            if proxy and not normalize_proxy_url(proxy):
                raise ValueError("代理地址格式无效，请以 http:// 或 https:// 开头")
            resolved.append(self.resolve_saved_key(item))
        models = normalize_custom_tts_models(resolved, preserve_unknown=True)
        if len(raw) != len(models) or any(r["id"] != m["id"] for r, m in zip(raw, models, strict=True)):
            raise ValueError("语音服务 ID 无效或重复")
        for model in models:
            if model["protocol"] not in AUDIO_PROFILES and self.plans.routes.models.get(model["id"]) != model:
                raise ValueError("语音服务协议不可用，请重新选择服务")
        return models

    async def _parse_routes(self, payload, models):
        by_id = {m["id"]: m for m in models}
        shared = {}
        selections = payload.get("provider_models")
        if not isinstance(selections, list):
            raise ValueError("语音服务模型格式无效")
        for row in selections:
            if not isinstance(row, dict):
                raise ValueError("语音服务模型格式无效")
            pid = check_text(row.get("id"), 200, True)
            if pid in shared:
                raise ValueError("语音服务模型重复")
            shared[pid] = check_text(row.get("model"), 120, True).strip()
        voices = payload.get("voice_presets")
        plans = payload.get("voice_plans")
        if not isinstance(voices, list) or not isinstance(plans, list):
            raise ValueError("请刷新设置页，重新载入方案和声音")
        library = self._parse_rules(payload.get("voice_rules"))
        active = {p["plan_id"]: p["preset_id"] for p in self.config["voice_plans"] if p["status"] == "enabled"}
        rows = {}
        activating = set()
        for incoming in plans:
            row = parse_plan(incoming)
            if row["rule_id"] not in library:
                row["rule_id"] = ""
            key = row["plan_id"]
            if key in rows:
                raise ValueError("方案标识重复，请刷新设置页")
            if row["status"] == "enabled" and row["preset_id"] != active.get(key):
                activating.add(row["preset_id"])
            rows[key] = row
        presets = self._parse_presets(voices, by_id, shared, activating)
        for key, row in rows.items():
            if row["preset_id"] not in presets:
                row["preset_id"] = ""
            if row["status"] == "enabled" and key not in active:
                self._check_activation(row, presets, by_id)
        await self._check_samples(presets, activating)
        return dict(
            provider_models=[dict(id=k, model=v) for k, v in shared.items()],
            voice_presets=list(presets.values()),
            voice_rules=list(library.values()),
            voice_plans=list(rows.values()),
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
        # Keep old disabled drafts on disk until the user replaces the condition.
        drafts = {r["id"]: r["custom_judge_rules"] for r in self.config["voice_rules"]
                  if r.get("enable_custom_judge") is False and r["custom_judge_rules"]}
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
            if rid in drafts and not fields["custom_judge_rules"]:
                fields.update(enable_custom_judge=False, custom_judge_rules=drafts[rid])
            library[rid] = dict(id=rid, name=label, **fields)
        return library

    def _parse_presets(self, voices, by_id, shared, activating):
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

            service = by_id.get(mid, {})
            protocol = service.get("protocol")
            model_name = service.get("model", "")
            if mid and protocol not in AUDIO_PROFILES:
                if previous.get("active_custom_tts_id") != mid:
                    raise ValueError(f"「{name}」的语音服务协议不可用，请重新选择服务")
                presets[ref] = dict(previous, name=name)
                continue
            # Hidden tuning belongs to this voice on the same service only.
            if provider:
                same_service = previous.get("tts_provider_id") == provider
                host = self.catalog.connected_provider(provider)
                protocol = self.catalog.provider_protocol(host) if host else None
                model_name = shared.get(provider, "")
                if not host and same_service and previous.get("extra"):
                    preset["extra"] = previous["extra"]
                if host and not model_name:
                    model_name = self.catalog.provider_model_name(host)
            else:
                same_service = (
                    mid and previous.get("active_custom_tts_id") == mid
                    and self.plans.routes.models.get(mid, {}).get("protocol") == protocol
                )
            profile = effective_profile(protocol, model_name) if protocol else None
            tone_error = ""
            if protocol == "gpt_sovits" and preset.get("use_default_tone"):
                tone_error = "GPT-SoVITS 没有默认音色，请填写服务端参考音频路径"
            if v.get("sample_id"):
                sample = check_text(v["sample_id"], 32, True)
                if sample in self.library.deleting_samples:
                    raise ValueError("参考音频正在删除，请重新选择")
                if vid or not (provider or mid):
                    raise ValueError(f"请为「{name}」重新选择参考音频或音色")
                if v.get("sample_text"):
                    preset["sample_text"] = check_text(v["sample_text"], 2000, True).strip()
                if protocol:
                    tone_error = sample_error(protocol, model_name, preset.get("sample_text"), service.get("base_url"))
                preset["sample_id"] = sample

            if tone_error:
                # Full saves include untouched voices from older versions and hosts
                # whose model changed outside this page. Keep them silent and intact.
                unchanged_host = provider and shared.get(provider, "") == hosted_model(self.config, provider, "")
                legacy_sovits = (
                    mid and protocol == "gpt_sovits"
                    and self.plans.routes.identities.get(mid) == connection_identity(service)
                )
                if ref in activating or v != previous or not (unchanged_host or legacy_sovits):
                    raise ValueError(tone_error)
                presets[ref] = dict(previous)
                continue

            self._apply_tuning(preset, v, protocol, model_name, profile, previous if same_service else {})
            presets[ref] = preset
        return presets

    @staticmethod
    def _apply_tuning(preset, v, protocol, model_name, profile, old):
        mid, provider, name = preset["active_custom_tts_id"], preset["tts_provider_id"], preset["name"]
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
            value = v.get(key, default)
            # A saved preference may exceed this service's effective range.
            # Only the unchanged value on the same service can retain it.
            if key == "volume" and profile and value != old.get(key):
                low, high = volume_bounds(profile)
            if type(value) not in (int, float) or not low <= value <= high:
                raise ValueError(f"声音「{name}」的{label}必须在 {low} 到 {high} 之间")
            preset[key] = round(value, digits)
        if "extra" in v:
            if not isinstance(v["extra"], dict):
                raise ValueError(f"声音「{name}」的高级协议参数格式错误")
            cleaned_extra = sanitize_extra(protocol, v["extra"]) if protocol else {}
            if cleaned_extra:
                preset["extra"] = cleaned_extra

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
            "config_version": CONFIG_VERSION,
            "enable": self.config["enable"],
            "tts_concurrency": self.config["tts_concurrency"],
            "custom_tts_models": models,
            "provider_models": self.config["provider_models"],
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

    def favorite_origin(self, source):
        if source.startswith("m:"):
            return self.plans.routes.identities.get(source[2:], "")
        if source.startswith("p:"):
            provider = self.catalog.connected_provider(source[2:])
            if provider is not None:
                return self.catalog.provider_identity(provider)
        return ""

    async def library_index(self, req, *, favorite_origin=""):
        """Project every local library snapshot onto the current connections."""
        origins = {}
        result = await asyncio.to_thread(
            self.library.execute, req, favorite_origin=favorite_origin, favorite_origins=origins
        )
        # Resolve only after disk I/O. Compare each saved origin on the server
        # and send the same revision that already guards discovery and preview.
        current = {}
        direct_revision = None
        for item in result.get("items", ()):
            if item.get("id") or not item.get("favorite"):
                continue
            source = item["source"]
            if source not in current:
                identity = self.favorite_origin(source)
                if source.startswith("m:"):
                    direct_revision = direct_revision or self.revision()["body"]
                    revision = direct_revision
                else:
                    revision = self.catalog.host_revision(identity) if identity else None
                current[source] = identity, revision
            identity, revision = current[source]
            if identity and identity == origins.get((source, item["voice"])):
                item["favorite_revision"] = revision
            else:
                item["favorite_stale"] = True
        return result

    async def api_get_config(self):
        # Check the live host locally before synthesis or saving a temporary tone.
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
            library = (await self.library_index({}))["items"]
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
                "audio_overrides": AUDIO_OVERRIDES,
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
        rule = rule_fields(raw)
        for key, label in (
            ("custom_judge_rules", "智能判断"),
            ("custom_clean_rules", "文本处理"),
            ("custom_prompt_template", "双语提示词"),
        ):
            if len(rule[key]) > MAX_TEXT_FIELD_LEN:
                raise ValueError(f"{label}长度不能超过 {MAX_TEXT_FIELD_LEN} 字符")
        error = self.cleaning.validate_custom_clean_rules(rule["custom_clean_rules"])
        if error:
            raise ValueError(error)
        return rule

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
            parsed = parse_globals(payload)
            models = self._parse_services(payload.get("custom_tts_models"))
            parsed["custom_tts_models"] = models
            if (expected.get("access") != current["access"]
                    or expected.get("access_version") != current["access_version"]):
                # A stale editor may change a voice or plan but never restore stale access settings.
                proposed = self._digest({k: parsed[k] for k in ACCESS_KEYS})
                if proposed != expected.get("access"):
                    return json_response(conflict)
                parsed.update(self._access_values())
            deletion = self.library.deletion_revision
            parsed.update(await self._parse_routes(payload, models))
            # A provider can change after the editor checked it, including while
            # waiting for sample validation. The guard is never stored in config.
            for voice in payload["voice_presets"]:
                if "host_revision" in voice and not self.catalog.matches_host_revision(
                    voice.get("tts_provider_id"), voice["host_revision"]
                ):
                    return json_response(conflict)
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
