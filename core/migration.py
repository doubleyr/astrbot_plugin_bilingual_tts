"""One-time upgrade of legacy settings."""

from __future__ import annotations

from astrbot.api import AstrBotConfig, logger

from ..defaults import PLUGIN_DISPLAY_NAME
from ..providers import AUDIO_PROFILES
from .validation import (
    clamp_int,
    normalize_custom_tts_models,
    snap_tendency,
    speech_probability,
)

LEGACY_KEYS = (
    "custom_language", "dual_output", "voice_first", "decision_provider_id",
    "enable_text_clean", "custom_clean_rules", "max_voice_length", "custom_prompt_template",
    "trigger_mode", "trigger_probability", "judge_provider_id", "enable_tool_calling",
)


class LegacyMigration:
    def __init__(self, *, config: AstrBotConfig):
        self.config = config

    def migrate_legacy_config(self):
        """Keep the original voice selection and support the pre-plan configuration."""
        config = self.config
        # v1.2 selected the first connection implicitly. Never apply this to a newer, empty selection.
        if not config.get("persona_config_version") and not str(config.get("active_custom_tts_id") or "").strip():
            source = config.get("custom_tts_models")
            models = normalize_custom_tts_models(source, preserve_unknown=True)
            if models:
                raw = (m for m in source if isinstance(m, dict))
                for i, (saved, model) in enumerate(zip(raw, models, strict=False)):
                    if model["protocol"] not in AUDIO_PROFILES:
                        models[i] = dict(saved, id=model["id"])
                config["custom_tts_models"] = models
                config["active_custom_tts_id"] = models[0]["id"]
        if not any(k in config for k in LEGACY_KEYS):
            return

        language = str(config.get("custom_language") or "").strip()
        if language and not str(config.get("voice_language") or "").strip():
            config["voice_language"] = language
        if "dual_output" in config or "voice_first" in config:
            mode = "voice_then_text" if config.get("voice_first", True) else "text_then_voice"
            config.setdefault("output_mode", mode if config.get("dual_output", True) else "voice_only")
        if "trigger_mode" in config:
            config.setdefault("enable_smart_judge", str(config["trigger_mode"]).strip() != "probability")
        if "enable_tool_calling" in config:
            config.setdefault("enable_advanced_tts", bool(config["enable_tool_calling"]))
        if "trigger_probability" in config:
            # 0% still means invitation only. Do not round a probability to a smart tier.
            probability = speech_probability(config)
            config["speak_probability"] = probability
            fallback = 50 if config.get("enable_smart_judge", True) else probability
            config["speak_tendency"] = snap_tendency(config.get("speak_tendency", fallback))

        adv = config.get("advanced")
        adv = adv if isinstance(adv, dict) else {}
        config["advanced"] = {
            "enable_text_clean": bool(adv.get("enable_text_clean", config.get("enable_text_clean", True))),
            "custom_clean_rules": str(adv.get("custom_clean_rules") or config.get("custom_clean_rules") or "").strip(),
            "skip_code_and_url": True if adv.get("skip_code_and_url") is None else bool(adv["skip_code_and_url"]),
            "skip_regex_rules": str(adv.get("skip_regex_rules") or "").strip(),
            "max_voice_length": clamp_int(adv.get("max_voice_length", config.get("max_voice_length")), 200, 10, 2000),
            "group_cooldown": clamp_int(adv.get("group_cooldown"), 0, 0, 3600),
            "custom_prompt_template": str(adv.get("custom_prompt_template", config.get("custom_prompt_template")) or "").strip(),
        }
        for key in LEGACY_KEYS:
            config.pop(key, None)
        try:
            config.save_config()
        except Exception as exc:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 迁移旧配置保存失败 ({type(exc).__name__})")
