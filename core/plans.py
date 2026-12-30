"""Match a target, freeze turn settings and recheck live permissions."""

from __future__ import annotations

from collections.abc import Callable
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
    RULE_DEFAULTS,
    SAME_LANG_LABEL,
    SOUND_FIELDS,
    SPEAK_TENDENCY_TIERS,
    TUNING_FIELDS,
)
from ..providers import AUDIO_PROFILES, codec, effective_profile, playback_volume
from .catalog import ProviderCatalog, connection_identity, hosted_model, saved_audio_options
from .platforms import extract_platform_name
from .sessions import SessionDirectory, event_text, scoped_sender
from .turn import reply_state
from .validation import apply_voice, normalize_custom_tts_models


@dataclass(eq=False, repr=False)
class VoiceSnapshot:
    """The event holds the chosen voice, not a connection or its credentials."""

    settings: dict
    recipient: tuple
    revoked: bool = False
    on_revoke: Callable[[], None] | None = None

    def revoke(self):
        self.revoked = True
        cancel, self.on_revoke = self.on_revoke, None
        if cancel:
            cancel()


def has_selected_tone(preset):
    """A blank voice ID alone never authorizes a service's default voice."""
    return not preset.get("tone_missing") and sum((
        bool(str(preset.get("voice_id") or "").strip()),
        bool(preset.get("sample_id")),
        preset.get("use_default_tone") is True,
    )) == 1


def sample_error(protocol, model, transcript, base_url=""):
    """Check a recording against the host's current model, which can change between saves."""
    adapter = codec(protocol)
    if protocol == "gpt_sovits" and not adapter.is_local_url(base_url):
        return "远程 GPT-SoVITS 不能选用本机录音，请填写服务端参考音频路径"
    if not adapter.supports_sample(model):
        if effective_profile(protocol, model).get("cloning") == "cloud":
            return "该语音服务需要先创建云端音色"
        return "该语音服务或模型不支持克隆参考音频"
    if adapter.NEEDS_TRANSCRIPT and not transcript:
        return "需要参考音频原文"
    return ""


class _Routes:
    """Only built after settings change. Keep target priority, never index a chat decision."""

    def __init__(self, config):
        models = normalize_custom_tts_models(config.get("custom_tts_models"), preserve_unknown=True)
        self.models = {m["id"]: m for m in models}
        self.identities = {mid: connection_identity(model) for mid, model in self.models.items()}
        self.presets = {preset["id"]: preset for preset in config["voice_presets"]}
        self.rules = {rule["id"]: {key: rule[key] for key in RULE_DEFAULTS}
                      for rule in config["voice_rules"]}
        self.targets = []
        for row in config["voice_plans"]:
            if row["status"] != "enabled":
                continue
            personas, sessions, users = (frozenset(row[k]) for k in ("personas", "sessions", "users"))
            if row["all_sessions"]:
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
        return self.turn_voice.get() or {}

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
                # Manually entered numbers mean OneBot. Other unscoped IDs require
                # an explicit session, and cannot impersonate a scoped ID.
                bare = (sender and not (sender.startswith("@") and "/" in sender)
                        and (sessions or (sender.isdigit() and platform == "aiocqhttp")))
                if not ((target and target in users) or (bare and sender in users)):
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
        name = row["name"]
        preset = self.routes.presets.get(row["preset_id"])
        if not preset or not row["rule_id"]:
            return {**off, "_source": name + " · 待配置"}
        if row["rule_id"] not in self.routes.rules:
            return {**off, "_source": name + " · 规则待选择"}
        direct, host = preset.get("active_custom_tts_id"), preset.get("tts_provider_id")
        service = self._available_model(direct) if direct else None
        if bool(direct) == bool(host) or (direct and not service):
            return {**off, "_source": name + " · 语音服务待选择"}
        if not has_selected_tone(preset):
            return {**off, "_source": name + " · 音色待选择"}
        # Copy only effective values into this turn. Shared edits revoke all
        # affected grants; renaming a library entry does not.
        result = {**row["settings"], **self.routes.rules[row["rule_id"]], "_preset_id": row["preset_id"]}
        result.update({key: preset[key] for key in (*SOUND_FIELDS, *TUNING_FIELDS) if key in preset})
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
                model = hosted_model(self.config, host, self.catalog.provider_model_name(provider))
                result["model_id"] = model
            if preset.get("sample_id") and sample_error(
                protocol, model, preset.get("sample_text"), (service or {}).get("base_url")
            ):
                return {**off, "_source": name + " · 参考音频不可用"}
            if protocol == "gpt_sovits" and preset.get("use_default_tone"):
                return {**off, "_source": name + " · 缺少参考音频"}
            # Canonicalize omitted defaults when choosing the voice, before
            # freezing it. Materializing them on first save is not a change.
            result.update(saved_audio_options(protocol, result, model))
            profile = effective_profile(protocol, model)
            if profile.get("speed"):
                result.setdefault("speed", 1)
            result["volume"] = playback_volume(profile, result.get("volume"))
            if profile.get("pitch"):
                result.setdefault("pitch", 0)
        except ValueError:
            return {**off, "_source": name + " · 音频格式待检查"}
        # A fallback plan with identical settings cannot take over an earlier grant.
        result.update(_persona_id=pid, _enabled=True, _plan_id=row["plan_id"], _source=name)
        return result

    def uses_direct_model(self):
        return bool(self.get_active_custom_tts_id())

    def _recipient(self, event):
        return event_text(event, "get_self_id"), self.sessions.extract_event_identity(event), extract_platform_name(event)

    def close(self):
        self.closing = True
        for snapshot in self._live:
            snapshot.revoke()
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
                snapshot.revoke()
                return False
        if host := snapshot.settings.get("tts_provider_id"):
            provider = self.catalog.connected_provider(host)
            if not provider or self.catalog.provider_identity(provider) != snapshot.settings["_connection"]:
                snapshot.revoke()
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
        return not self.closing and self.config["enable"] and self.voice.get("_enabled", False)

    def settings_changed(self):
        """Recheck only live turns, once per successful write. A revoked turn stays revoked."""
        self._routes = None
        for snapshot in self._live:
            if snapshot.revoked:
                continue
            before = snapshot.settings
            current = self._select(before["_persona_id"], snapshot.recipient)
            current["_source"] = before["_source"]  # A label is never an access decision.
            if not self.config["enable"] or current != before:
                snapshot.revoke()

    def get_target_language(self) -> str:
        return self.voice["voice_language"]

    def is_split_language_mode(self) -> bool:
        return self.get_target_language() != SAME_LANG_LABEL

    def get_enable_smart_judge(self) -> bool:
        # A blocked tool call can still arrive without a plan.
        return self.voice.get("enable_smart_judge", True)

    def get_speak_tendency(self) -> int:
        return self.voice["threshold"]

    def get_speak_probability(self) -> int:
        return self.voice["speak_probability"]

    @staticmethod
    def get_tendency_tier(threshold: int) -> tuple[str, str]:
        return SPEAK_TENDENCY_TIERS[threshold]

    def get_enable_custom_judge(self) -> bool:
        return self.voice["enable_custom_judge"]

    def get_custom_judge_rules(self) -> str:
        return self.voice["custom_judge_rules"]

    def get_enable_advanced_tts(self) -> bool:
        return self.voice.get("enable_advanced_tts", True)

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
        return dict(stored) if override_id else apply_voice(stored, self.voice)

    def get_output_mode(self) -> str:
        return self.voice.get("output_mode", "text_then_voice")

    def get_enable_text_clean(self) -> bool:
        return self.voice["enable_text_clean"]

    def get_custom_clean_rules(self) -> str:
        return self.voice["custom_clean_rules"]

    def get_skip_code_and_url(self) -> bool:
        return self.voice["skip_code_and_url"]

    def get_max_voice_length(self) -> int:
        return self.voice["max_voice_length"]

    def get_group_cooldown(self) -> int:
        return self.voice["group_cooldown"]

    def get_custom_prompt_template(self) -> str:
        return self.voice["custom_prompt_template"]
