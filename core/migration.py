"""One-time upgrade of legacy settings."""

from __future__ import annotations

from typing import Any

from astrbot.api import AstrBotConfig, logger

from ..defaults import (
    PLUGIN_DISPLAY_NAME,
)
from .validation import (
    clamp_int,
)


class LegacyMigration:
    def __init__(self, *, config: AstrBotConfig):
        self.config = config

    def migrate_legacy_config(self):
        """将旧版顶层残留键无损迁移至当前 _conf_schema.json 规范位置。"""
        changed = False
        adv_raw = self.config.get("advanced")
        adv: dict[str, Any] = dict(adv_raw) if isinstance(adv_raw, dict) else {}

        legacy_custom = str(self.config.get("custom_language", "") or "").strip()
        if legacy_custom and not str(self.config.get("voice_language", "") or "").strip():
            self.config["voice_language"] = legacy_custom
            changed = True

        if "output_mode" not in self.config and (
            "dual_output" in self.config or "voice_first" in self.config
        ):
            dual = bool(self.config.get("dual_output", True))
            voice_first = bool(self.config.get("voice_first", True))
            self.config["output_mode"] = (
                "voice_only" if not dual else ("voice_then_text" if voice_first else "text_then_voice")
            )
            changed = True

        # 迁移 v2.4.1 误写入顶层的 enable_text_clean / custom_clean_rules
        if "enable_text_clean" in self.config:
            if "enable_text_clean" not in adv:
                adv["enable_text_clean"] = bool(self.config.get("enable_text_clean", True))
            changed = True
        if "custom_clean_rules" in self.config:
            legacy_rules = str(self.config.get("custom_clean_rules") or "").strip()
            if legacy_rules and not str(adv.get("custom_clean_rules") or "").strip():
                adv["custom_clean_rules"] = legacy_rules
            changed = True
        if "max_voice_length" in self.config and "max_voice_length" not in adv:
            adv["max_voice_length"] = self.config.get("max_voice_length", 200)
            changed = True
        if "custom_prompt_template" in self.config and "custom_prompt_template" not in adv:
            adv["custom_prompt_template"] = str(self.config.get("custom_prompt_template") or "").strip()
            changed = True

        # 迁移旧版 trigger_mode / trigger_probability -> enable_smart_judge / speak_tendency
        if "trigger_mode" in self.config:
            if "enable_smart_judge" not in self.config:
                legacy_mode = str(self.config.get("trigger_mode", "smart") or "smart").strip()
                self.config["enable_smart_judge"] = legacy_mode != "probability"
            changed = True
        if "enable_tool_calling" in self.config:
            if "enable_advanced_tts" not in self.config:
                self.config["enable_advanced_tts"] = bool(self.config.get("enable_tool_calling", False))
            changed = True
        if "trigger_probability" in self.config:
            if "speak_tendency" not in self.config:
                legacy_mode = str(self.config.get("trigger_mode", "smart") or "smart").strip()
                if legacy_mode == "probability":
                    try:
                        p_val = float(self.config.get("trigger_probability", 1.0))
                        pct = int(round(p_val * 100)) if p_val <= 1.0 else int(round(p_val))
                        self.config["speak_tendency"] = max(1, min(100, pct))
                    except (TypeError, ValueError):
                        self.config["speak_tendency"] = 50
                else:
                    self.config["speak_tendency"] = 50
            changed = True

        if changed:
            self.config["advanced"] = {
                "enable_text_clean": bool(adv.get("enable_text_clean", True)),
                "custom_clean_rules": str(adv.get("custom_clean_rules", "") or "").strip(),
                "max_voice_length": clamp_int(adv.get("max_voice_length"), 200, 10, 2000),
                "group_cooldown": clamp_int(adv.get("group_cooldown"), 0, 0, 3600),
                "skip_code_and_url": (
                    True if adv.get("skip_code_and_url") is None else bool(adv.get("skip_code_and_url"))
                ),
                "skip_regex_rules": str(adv.get("skip_regex_rules", "") or "").strip(),
                "auto_clean_cache": (
                    True if adv.get("auto_clean_cache") is None else bool(adv.get("auto_clean_cache"))
                ),
                "custom_prompt_template": str(adv.get("custom_prompt_template", "") or "").strip(),
            }
            for legacy_key in (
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
                "enable_tool_calling",
            ):
                if legacy_key in self.config:
                    try:
                        del self.config[legacy_key]
                    except Exception:
                        pass
            try:
                self.config.save_config()
            except Exception as e:
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 迁移旧配置保存失败 ({type(e).__name__})")
