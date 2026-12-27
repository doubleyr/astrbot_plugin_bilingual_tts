"""Match a target, freeze turn settings and recheck live permissions."""

from __future__ import annotations

from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any
from weakref import WeakSet

from astrbot.api import AstrBotConfig, logger
from astrbot.api.event import AstrMessageEvent
from astrbot.api.star import Context

from ..defaults import (
    PLUGIN_DISPLAY_NAME,
    REQUIRED_PLAN_FIELDS,
    SAME_LANG_ALIASES,
    SOUND_FIELDS,
    SPEAK_TENDENCY_TIERS,
    VALID_OUTPUT_MODES,
)
from ..providers import AUDIO_PROFILES, effective_profile
from .catalog import ProviderCatalog, connection_identity, hosted_model, saved_audio_options
from .platforms import extract_platform_name
from .sessions import SessionDirectory, event_text, scoped_sender
from .turn import reply_state
from .validation import (
    clamp_int,
    normalize_custom_tts_models,
    snap_tendency,
    speech_probability,
    target_language,
    voice_fields,
)


@dataclass(eq=False, repr=False)
class VoiceSnapshot:
    """The event holds the chosen voice, not a connection or its credentials."""

    settings: dict
    recipient: tuple
    revoked: bool = False


def has_selected_tone(preset):
    """A blank voice ID alone never authorizes a service's default voice."""
    return not preset.get("tone_missing") and sum((
        bool(str(preset.get("voice_id") or "").strip()),
        bool(preset.get("sample_id")),
        preset.get("use_default_tone") is True,
    )) == 1


class _Routes:
    """Only built after settings change. Keep target priority, never index a chat decision."""

    def __init__(self, config):
        models = normalize_custom_tts_models(config.get("custom_tts_models"), preserve_unknown=True)
        self.models = {m["id"]: m for m in models}
        # A direct preset always overrides the connection's legacy voice ID.
        self.identities = {m["id"]: connection_identity(dict(m, voice_id=None)) for m in models}
        self.presets = {}
        for preset in config.get("voice_presets") or ():
            if isinstance(preset, dict) and isinstance(preset.get("id"), str):
                self.presets.setdefault(preset["id"], preset)
        self.rules = {
            rule["id"] for rule in config.get("voice_rules") or ()
            if isinstance(rule, dict) and isinstance(rule.get("id"), str)
        }
        self.targets = []
        for row in config.get("voice_plans") or ():
            if not isinstance(row, dict) or row.get("enabled") is not True or row.get("draft", False) is not False:
                continue
            groups = [row.get(k, []) for k in ("personas", "sessions", "users")]
            if not all(isinstance(items, list) and all(isinstance(x, str) for x in items)
                       for items in groups):
                continue
            personas, sessions, users = map(frozenset, groups)
            if row.get("all_sessions") is True:
                sessions = frozenset()
            elif not (personas or sessions or users):
                continue
            self.targets.append((row, personas, sessions, users))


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
        self._live: WeakSet[VoiceSnapshot] = WeakSet()
        self._routes = None
        self.context = context
        self.catalog = catalog
        self.sessions = sessions
        self.turn_voice = ContextVar("btts_turn_voice", default=None)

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

    @property
    def routes(self):
        if self._routes is None:
            self._routes = _Routes(self.config)
        return self._routes

    def match_plan(self, pid, event: AstrMessageEvent):
        """Each selected category must match. Stop at the first hit, even if incomplete."""
        return self._match(pid, self._recipient(event))

    def _match(self, pid, recipient):
        _, (umo, _, sender, group), platform = recipient
        target = None
        for row, personas, sessions, users in self.routes.targets:
            if personas and pid not in personas:
                continue
            if sessions and not ((umo and umo in sessions) or (group and group in sessions)):
                continue
            if users:
                if target is None:
                    target = scoped_sender(umo, sender)
                    legacy = sender and not (sender.startswith("@") and "/" in sender)
                    old_qq = sender.isdigit() and platform == "aiocqhttp"
                scoped_match = target and target in users
                # An unscoped legacy ID can stop at an incomplete plan, but cannot
                # authorize speech on an unrelated platform.
                legacy_match = legacy and sender in users and (sessions or old_qq or not row.get("preset_id"))
                if not (scoped_match or legacy_match):
                    continue
            return row
        return None

    def _plan_voice(self, pid, event):
        return self._select(pid, self._recipient(event))

    def _select(self, pid, recipient):
        off = {"_persona_id": pid, "_source": "未匹配方案", "_enabled": False}
        row = self._match(pid, recipient)
        if not row:
            return off
        name = str(row.get("name", ""))
        if not row.get("preset_id") or not row.get("rule_id"):
            return {**off, "_source": name + " · 待配置"}
        if not isinstance(row["preset_id"], str) or not isinstance(row["rule_id"], str):
            return {**off, "_source": name + " · 配置失效"}
        preset = self.routes.presets.get(row["preset_id"])
        settings = row.get("settings")
        if (
            not preset
            or not set(SOUND_FIELDS).issubset(preset)
            or not isinstance(settings, dict)
            or not REQUIRED_PLAN_FIELDS.issubset(settings)
        ):
            return {**off, "_source": name + " · 配置失效"}
        if row["rule_id"] not in self.routes.rules:
            return {**off, "_source": name + " · 规则待选择"}
        direct, host = preset.get("active_custom_tts_id"), preset.get("tts_provider_id")
        service = self._available_model(direct) if direct else None
        if bool(direct) == bool(host) or (direct and not service):
            return {**off, "_source": name + " · 语音服务待选择"}
        if not has_selected_tone(preset):
            return {**off, "_source": name + " · 音色待选择"}
        result = voice_fields(settings)
        result.update({key: preset.get(key, "") for key in SOUND_FIELDS})
        result["_preset_id"] = row["preset_id"]
        result.update(
            {
                key: preset[key]
                for key in ("format", "sample_rate", "speed", "volume", "emotion", "pitch", "sample_id", "sample_text", "extra")
                if key in preset
            }
        )
        try:
            if service:
                result["_connection"] = self.routes.identities[direct]
                protocol, model = service["protocol"], service.get("model", "")
            else:
                provider = self.catalog.connected_provider(host)
                if provider is None:
                    return {**off, "_source": name + " · 语音服务待选择"}
                protocol = result["_protocol"] = self.catalog.provider_protocol(provider)
                result["_connection"] = self.catalog.provider_identity(provider)
                model = hosted_model(self.config, host, preset, self.catalog.provider_model_name(provider))
                result["model_id"] = model
            # Canonicalize omitted defaults when choosing the voice, before
            # freezing it. Materializing them on first save is not a change.
            result.update(saved_audio_options(protocol, result, model))
            profile = effective_profile(protocol, model)
            for key, default in (("speed", 1), ("volume", 0)):
                if profile.get(key):
                    result.setdefault(key, (service or {}).get(key, default))
            if profile.get("pitch"):
                result.setdefault("pitch", 0)
        except ValueError:
            return {**off, "_source": name + " · 音频格式待检查"}
        result.update(_persona_id=pid, _enabled=True, _plan=True, _source=name)
        return result

    def uses_direct_model(self):
        # 方案的声音选择独立于工具开关。旧版普通模式只走 AstrBot。
        return bool(
            self.get_active_custom_tts_id() and (self.voice.get("_plan") or self.get_enable_advanced_tts())
        )

    def _recipient(self, event):
        return event_text(event, "get_self_id"), self.sessions.extract_event_identity(event), extract_platform_name(event)

    def close(self):
        self.closing = True
        for snapshot in self._live:
            snapshot.revoked = True
        self._live.clear()

    def still_allowed(self, event):
        """Local changes revoke affected grants on save. AstrBot can change independently."""
        if self.closing or not self.config.get("enable", True):
            return False
        snapshot = reply_state(event).voice
        if not snapshot or snapshot.revoked or snapshot not in self._live:
            return False
        if snapshot.recipient != self._recipient(event):
            return False
        if direct := snapshot.settings.get("active_custom_tts_id"):
            if self.routes.identities.get(direct) != snapshot.settings["_connection"]:
                snapshot.revoked = True
                return False
        if host := snapshot.settings.get("tts_provider_id"):
            provider = self.catalog.connected_provider(host)
            if not provider or self.catalog.provider_identity(provider) != snapshot.settings["_connection"]:
                snapshot.revoked = True
                return False
        return True

    async def _resolve_voice(self, event):
        pid = await self.selected_persona(event)
        return self._plan_voice(pid, event)

    @asynccontextmanager
    async def voice_scope(self, event):
        # 同一事件跨请求、工具和消息装饰阶段复用快照。不同并发任务独立，退出必还原。
        state = reply_state(event)
        if state.voice is None:
            recipient = self._recipient(event)
            resolved = self._select(await self.selected_persona(event), recipient)
            # Another hook may have resolved this event while persona selection was waiting.
            if state.voice is None:
                state.voice = VoiceSnapshot(resolved, recipient)
                if resolved.get("_enabled") and not self.closing:
                    self._live.add(state.voice)
        settings = state.voice.settings
        # The host may hand an in-flight event to a different plugin instance.
        if state.voice.revoked or (settings.get("_enabled") and state.voice not in self._live):
            settings = {"_enabled": False, "_persona_id": settings["_persona_id"], "_source": "语音设置已变更"}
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

    def settings_changed(self):
        """Recheck only live turns, once per successful write. A revoked turn stays revoked."""
        self._routes = None
        for snapshot in self._live:
            if snapshot.revoked:
                continue
            before = snapshot.settings
            current = self._select(before["_persona_id"], snapshot.recipient)
            current["_source"] = before["_source"]  # A label is never an access decision.
            if not self.config.get("enable", True) or current != before:
                snapshot.revoked = True

    def get_target_language(self) -> str:
        return target_language(self.voice.get("voice_language"))

    def is_split_language_mode(self) -> bool:
        lang = self.get_target_language()
        return bool(lang) and lang not in SAME_LANG_ALIASES

    def get_enable_smart_judge(self) -> bool:
        if "enable_smart_judge" in self.voice:
            return bool(self.voice.get("enable_smart_judge", True))
        legacy_mode = str(self.voice.get("trigger_mode", "smart") or "smart").strip()
        return legacy_mode != "probability"

    def get_speak_tendency(self) -> int:
        return snap_tendency(self.voice.get("speak_tendency"))

    def get_speak_probability(self) -> int:
        return speech_probability(self.voice)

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
        # Callers strip secrets or apply preview controls. Never expose the stored row.
        return [dict(m) for m in self.routes.models.values()]

    def get_active_custom_tts_id(self) -> str:
        return str(self.voice.get("active_custom_tts_id", "") or "").strip()

    def _available_model(self, target_id):
        model = self.routes.models.get(target_id) if isinstance(target_id, str) else None
        return model if model and model["protocol"] in AUDIO_PROFILES else None

    def get_active_custom_tts_model(self, override_id: str = "") -> dict[str, Any] | None:
        target_id = override_id.strip() or self.get_active_custom_tts_id()
        if not target_id:
            return None
        stored = self._available_model(target_id)
        if not stored:
            return None
        if not override_id and self.voice.get("_plan"):
            return self.apply_voice(stored, self.voice)
        model = dict(stored)
        if not override_id:
            voice_id = str(self.voice.get("voice_id") or "").strip()
            if voice_id:
                model["voice_id"] = voice_id
        return model

    @staticmethod
    def apply_voice(model, voice):
        """Overlay a saved voice on a service for both plan delivery and audition."""
        model = dict(model)
        model.pop("format", None)
        for key in ("voice_id", "format", "sample_rate", "speed", "volume", "emotion",
                    "sample_id", "sample_text", "extra"):
            if key in voice:
                model[key] = voice[key]
        if effective_profile(model["protocol"], model.get("model", "")).get("pitch"):
            model["preview_pitch"] = voice.get("pitch", 0)
        return model

    def get_output_mode(self) -> str:
        mode = str(self.voice.get("output_mode", "text_then_voice") or "text_then_voice").strip()
        return mode if mode in VALID_OUTPUT_MODES else "text_then_voice"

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

    def get_max_voice_length(self) -> int:
        adv = self._get_advanced()
        return clamp_int(adv.get("max_voice_length"), 200, 10, 2000)

    def get_group_cooldown(self) -> int:
        adv = self._get_advanced()
        return clamp_int(adv.get("group_cooldown"), 0, 0, 3600)

    def get_custom_prompt_template(self) -> str:
        adv = self._get_advanced()
        return str(adv.get("custom_prompt_template", "") or "").strip()
