"""Offline settings, route selection and live authorization through the plugin's public writes."""

import asyncio
import importlib
import json
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, MagicMock, patch


def load_modules():
    root = Path(__file__).resolve().parents[1]
    package = NS(
        __path__=[str(root)], __spec__=importlib.machinery.ModuleSpec("tts_cfg", None, is_package=True)
    )
    modules = {"tts_cfg": package}
    for name in (
        "astrbot",
        "astrbot.api",
        "astrbot.api.star",
        "astrbot.api.event",
        "astrbot.api.message_components",
        "tts_cfg.compat",
    ):
        modules[name] = MagicMock()
    with patch.dict(sys.modules, modules):
        settings = importlib.import_module("tts_cfg.core.settings")
        migration = importlib.import_module("tts_cfg.core.migration")
        defaults = importlib.import_module("tts_cfg.defaults")
        commands = importlib.import_module("tts_cfg.core.commands")
    settings.json_response = lambda value: value
    settings.error_response = lambda message, status_code: {"error": message, "code": status_code}
    return settings, migration.LegacyMigration, defaults, commands.Commands, commands.ConversationRhythm


module, LegacyMigration, defaults, Commands, ConversationRhythm = load_modules()


class Config(dict):
    writes = 0
    writable = True

    def save_config(self):
        if not self.writable:
            raise OSError
        self.writes += 1


def event(instance="main", group="55", sender="17", platform="aiocqhttp"):
    return NS(
        unified_msg_origin=f"{instance}:GroupMessage:{group}_{sender}",
        get_sender_id=lambda: sender,
        get_self_id=lambda: "bot",
        get_group_id=lambda: group,
        get_platform_name=lambda: platform,
    )


def fixture():
    settings = defaults._with_rule(
        dict(
            voice_language="中文",
            enable_advanced_tts=True,
            enable_smart_judge=False,
            speak_tendency=37,
            output_mode="text_then_voice",
            advanced=dict(max_voice_length=100, group_cooldown=0),
        ),
        defaults.RULE_DEFAULTS,
    )
    return Config(
        enable=True,
        persona_config_version=3,
        expression_presets=[],
        voice_rules=[dict(id="standard", name="规则", **defaults.RULE_DEFAULTS)],
        voice_plans=[
            dict(
                enabled=True,
                all_sessions=True,
                personas=[],
                sessions=[],
                users=[],
                name="通用",
                preset_id="one",
                rule_id="standard",
                settings=settings,
            )
        ],
        voice_presets=[
            dict(name="声音", id="one", tts_provider_id="", active_custom_tts_id="direct", voice_id="a")
        ],
        custom_tts_models=[
            dict(
                id="direct",
                name="服务",
                protocol="openai",
                model="tts-1",
                base_url="https://example.invalid",
                api_key="saved value",
            )
        ],
    )


class PlanTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.config = config = fixture()
        self.row = config["voice_plans"][0]
        self.context = context = NS()
        self.sessions = module.SessionDirectory(context=context, files=None)
        catalog = module.ProviderCatalog(context=context)
        self.plans = module.VoicePlans(
            config=config, context=context, catalog=catalog, sessions=self.sessions
        )
        self.settings = module.Settings(
            config=config,
            catalog=catalog,
            sessions=self.sessions,
            files=None,
            plans=self.plans,
            cleaning=module.SpeechCleaner(plans=self.plans),
            library=NS(deletion_revision=0, deleting_samples=set()),
        )

    def payload(self):
        return deepcopy(
            dict(
                **self.settings._export_normalized_config(),
                **self.settings._export_routes(),
                revision=self.settings.revision(),
                persona_config_version=3,
                plan_version=3,
            )
        )

    async def save(self, payload):
        with patch.object(module, "web_request", NS(json=AsyncMock(return_value=payload))):
            return await self.settings.api_save_config()

    async def edit_plan(self, **changes):
        payload = self.payload()
        payload["voice_plans"][0].update(changes)
        self.assertTrue((await self.save(payload))["saved"])

    def share_voice_and_rule(self):
        self.row.update(plan_id="a", name="甲方案", personas=["甲"])
        self.config["voice_plans"].append(dict(deepcopy(self.row), plan_id="b", name="乙方案", personas=["乙"]))
        first, second = event(), event(group="56")
        for turn, persona in ((first, "甲"), (second, "乙")):
            turn.get_extra = {"_trace_persona_id": persona}.get
        return first, second

    def copy_voice_for_first_plan(self, **changes):
        payload = self.payload()
        source = payload["voice_presets"][0]
        if source["tts_provider_id"]:
            changes.setdefault("copy_from_id", source["id"])
        payload["voice_presets"].append(dict(source, id="copy", name="甲的声音", **changes))
        payload["voice_plans"][0]["preset_id"] = "copy"
        return payload

    async def test_first_local_voice_edit_preserves_unrelated_turn_and_legacy_probability(self):
        first, second = self.share_voice_and_rule()
        payload = self.copy_voice_for_first_plan(speed=0.85)
        async with self.plans.voice_scope(first), self.plans.voice_scope(second):
            self.assertEqual(self.plans.get_speak_probability(), 37)
            self.assertTrue((await self.save(payload))["saved"])
            self.assertFalse(self.plans.still_allowed(first))
            self.assertTrue(self.plans.still_allowed(second))
        async with self.plans.voice_scope(second):
            self.assertEqual(self.plans.get_speak_probability(), 37)
            self.assertEqual(self.plans.get_active_custom_tts_model().get("speed", 1), 1)
        self.assertEqual(self.plans._plan_voice("甲", event())["speed"], 0.85)
        self.assertEqual([p["preset_id"] for p in self.config["voice_plans"]], ["copy", "one"])

    async def test_local_rule_edit_keeps_shared_voice_and_other_live_turn_intact(self):
        self.row["settings"].update(voice_language="same", single_round_tool=False)
        first, second = self.share_voice_and_rule()
        payload = self.payload()
        payload["voice_rules"].append(dict(payload["voice_rules"][0], id="local", custom_clean_rules="TTS => 语音"))
        payload["voice_plans"][0]["rule_id"] = "local"
        async with self.plans.voice_scope(first), self.plans.voice_scope(second):
            self.assertEqual(self.plans.get_target_language(), defaults.SAME_LANG_LABEL)
            self.assertTrue((await self.save(payload))["saved"])
            self.assertFalse(self.plans.still_allowed(first))
            self.assertTrue(self.plans.still_allowed(second))
        for persona, expected in (("甲", "TTS => 语音"), ("乙", "")):
            voice = self.plans._plan_voice(persona, event())
            self.assertEqual(voice["voice_language"], defaults.SAME_LANG_LABEL)
            self.assertEqual(voice["advanced"]["custom_clean_rules"], expected)
            self.assertEqual(voice["_preset_id"], "one")

    async def test_normalizing_effective_limits_and_rules_never_revokes_an_unedited_plan(self):
        settings = self.row["settings"]
        settings["custom_judge_rules"] = "  "
        settings["advanced"].update(max_voice_length="100", group_cooldown="0",
                                    skip_code_and_url=None, custom_clean_rules=" ")
        first, second = self.share_voice_and_rule()
        async with self.plans.voice_scope(first), self.plans.voice_scope(second):
            before = deepcopy(self.plans.voice)
            self.assertEqual(self.plans.get_max_voice_length(), 100)
            self.assertEqual(self.plans.get_group_cooldown(), 0)
            self.assertTrue(self.plans.get_skip_code_and_url())
            self.assertEqual(self.plans.get_custom_clean_rules(), "")
            self.assertEqual(self.plans.get_custom_judge_rules(), "")
            self.assertEqual(self.config.writes, 0)
            self.assertIsNone(settings["advanced"]["skip_code_and_url"])
            self.assertTrue((await self.save(self.copy_voice_for_first_plan(speed=0.95)))["saved"])
            self.assertEqual(self.config.writes, 1)
            self.assertEqual(self.plans._plan_voice("乙", second), before)
            self.assertFalse(self.plans.still_allowed(first))
            self.assertTrue(self.plans.still_allowed(second))

            # A genuine change must still revoke the same live turn.
            payload = self.payload()
            payload["voice_plans"][1]["settings"]["advanced"]["group_cooldown"] = 5
            self.assertTrue((await self.save(payload))["saved"])
            self.assertFalse(self.plans.still_allowed(second))

    async def test_invalid_new_limits_fail_without_rewriting_current_settings(self):
        for key in ("group_cooldown", "max_voice_length"):
            for container in ("root", "plan"):
                payload = self.payload()
                settings = payload if container == "root" else payload["voice_plans"][0]["settings"]
                settings["advanced"][key] = "invalid"
                result = await self.save(payload)
                self.assertEqual(result["code"], 400)
                self.assertIn("必须是整数", result["error"])
        self.assertEqual(self.config.writes, 0)

    def test_legacy_rule_precedence_and_limit_defaults_match_the_panel(self):
        self.config.update(
            enable_text_clean=False, custom_clean_rules="  a => b  ", max_voice_length="9",
            custom_prompt_template="  语气  ", advanced={"custom_clean_rules": "", "group_cooldown": "bad"},
        )
        LegacyMigration(config=self.config).migrate_legacy_config()
        expected = dict(enable_text_clean=False, custom_clean_rules="a => b", max_voice_length=10,
                        group_cooldown=0, custom_prompt_template="语气", skip_regex_rules="", skip_code_and_url=True)
        self.assertEqual(self.config["advanced"], expected)
        self.assertEqual(self.payload()["advanced"], expected)
        self.assertEqual(self.plans.get_custom_clean_rules(), "a => b")
        self.assertFalse(self.plans.get_enable_text_clean())
        self.assertEqual(self.config.writes, 1)

    async def test_shared_edit_revokes_every_affected_turn(self):
        first, second = self.share_voice_and_rule()
        # A legacy preset can inherit a non-default speed from the connection.
        # Explicitly restoring normal speed changes both turns, even on first save.
        self.config["custom_tts_models"][0]["speed"] = 1.3
        payload = self.payload()
        payload["voice_presets"][0]["speed"] = 1
        async with self.plans.voice_scope(first), self.plans.voice_scope(second):
            self.assertEqual(self.plans.get_active_custom_tts_model()["speed"], 1.3)
            self.assertTrue((await self.save(payload))["saved"])
            for turn in (first, second):
                self.assertFalse(self.plans.still_allowed(turn))
        for persona in ("甲", "乙"):
            self.assertEqual(self.plans._plan_voice(persona, event())["speed"], 1)
        self.assertEqual(len(self.config["voice_presets"]), 1)

    async def test_local_recording_copy_is_atomic_and_reuses_clip_service_and_credentials(self):
        first, second = self.share_voice_and_rule()
        sample = "b" * 32
        self.config["custom_tts_models"][0].update(protocol="fish_audio", model="s1")
        self.config["voice_presets"][0].update(
            voice_id="", sample_id=sample, sample_text="你好", speed=1.15, emotion_tuning={"old": {}},
        )
        self.settings.library.sample_ids = MagicMock(return_value={sample})
        self.assertTrue((await self.save(self.payload()))["saved"])
        before = deepcopy(self.config)
        stale = self.payload()
        payload = self.copy_voice_for_first_plan(speed=0.85)
        payload["voice_presets"][1].update(api_key="forged", emotion_tuning={"legacy": {}})
        payload["save_id"] = "copy-a"
        self.assertNotIn("saved value", json.dumps(payload))
        async with self.plans.voice_scope(first), self.plans.voice_scope(second):
            self.config.writable = False
            self.assertEqual((await self.save(payload))["code"], 500)
            self.assertEqual(self.config, before)
            self.assertTrue(self.plans.still_allowed(first))
            self.assertTrue(self.plans.still_allowed(second))
            self.config.writable = True
            receipt = await self.save(payload)
            self.assertTrue(receipt["saved"])
            self.assertEqual(await self.save(payload), receipt)
            self.assertFalse(self.plans.still_allowed(first))
            self.assertTrue(self.plans.still_allowed(second))
        stale["voice_presets"][0].update(speed=1.5)
        self.assertTrue((await self.save(stale))["conflict"])
        self.assertEqual(self.config.writes, 2)
        original, copy = self.config["voice_presets"]
        self.assertEqual(original, before["voice_presets"][0])
        self.assertEqual(self.config["custom_tts_models"], before["custom_tts_models"])
        self.assertEqual(self.config["voice_plans"][1], before["voice_plans"][1])
        self.assertEqual(self.config["voice_plans"][0], dict(before["voice_plans"][0], preset_id="copy"))
        self.assertEqual((copy["sample_id"], copy["sample_text"], copy["active_custom_tts_id"]),
                         (sample, "你好", "direct"))
        self.assertEqual(copy["speed"], 0.85)
        for key in ("api_key", "emotion_tuning", "copy_from_id"):
            self.assertNotIn(key, copy)

    async def test_local_copy_rechecks_missing_recording_before_rebinding(self):
        self.share_voice_and_rule()
        self.config["custom_tts_models"][0]["protocol"] = "fish_audio"
        self.config["voice_presets"][0].update(voice_id="", sample_id="a" * 32, sample_text="原文")
        self.settings.library.sample_ids = set
        before = deepcopy(self.config)
        self.assertEqual((await self.save(self.copy_voice_for_first_plan(speed=0.85)))["code"], 400)
        self.assertEqual(self.config, before)

    async def test_direct_model_switch_adapts_playback_and_preserves_saved_tuning(self):
        self.config["custom_tts_models"][0].update(protocol="dashscope", model="cosyvoice-v3-flash")
        self.config["voice_presets"][0].update(
            format="opus", sample_rate=24000, speed=1.6, volume=7, pitch=3, extra={"bit_rate": 96},
        )
        first, _ = self.share_voice_and_rule()
        self.assertTrue((await self.save(self.payload()))["saved"])
        original = deepcopy(self.config["voice_presets"][0])
        request = self.payload()
        request["custom_tts_models"][0]["model"] = "qwen3-tts-flash"
        self.assertTrue((await self.save(request))["saved"])
        self.assertEqual(self.config["voice_presets"], [original])
        async with self.plans.voice_scope(first):
            active = self.plans.get_active_custom_tts_model()
            self.assertEqual((active["format"], active["sample_rate"]), ("wav", 0))
        for changes in (dict(sample_rate=16000), dict(copy_from_id="missing")):
            payload = self.copy_voice_for_first_plan(**{"copy_from_id": "one", **changes})
            self.assertEqual((await self.save(payload))["code"], 400)
        request = self.copy_voice_for_first_plan(copy_from_id="one", voice_id="new")
        self.assertTrue((await self.save(request))["saved"])
        self.assertEqual(self.config["voice_presets"], [
            original, dict(original, id="copy", name="甲的声音", voice_id="new"),
        ])
        restore = self.payload()
        restore["custom_tts_models"][0]["model"] = "cosyvoice-v3-flash"
        self.assertTrue((await self.save(restore))["saved"])
        for persona, vid in (("甲", "new"), ("乙", "a")):
            voice = self.plans._plan_voice(persona, event())
            self.assertEqual((voice["format"], voice["sample_rate"], voice["voice_id"]), ("opus", 24000, vid))
            self.assertEqual((voice["speed"], voice["volume"], voice["pitch"]), (1.6, 7, 3))

    async def test_local_copy_keeps_host_preferences_only_when_inherited_unchanged(self):
        self.share_voice_and_rule()
        cfg = dict(type="dashscope_tts", id="host", model="cosyvoice-v3-flash")
        hosts = [NS(provider_config=cfg), NS(provider_config=dict(cfg, id="other"))]
        self.context.get_all_tts_providers = lambda: hosts
        self.config["voice_presets"][0].update(
            active_custom_tts_id="", tts_provider_id="host", format="opus", sample_rate=24000,
            speed=1.6, volume=7, pitch=3,
        )
        self.assertTrue((await self.save(self.payload()))["saved"])
        original = deepcopy(self.config["voice_presets"][0])
        cfg["model"] = "qwen3-tts-flash"
        for changes in (
            {"sample_rate": 16000},
            {"tts_provider_id": "other"},
            {"copy_from_id": "missing", "format": "wav", "sample_rate": 0},
        ):
            result = await self.save(self.copy_voice_for_first_plan(**changes))
            self.assertEqual(result.get("code"), 400, changes)
        self.context.get_all_tts_providers = list
        self.assertEqual((await self.save(self.copy_voice_for_first_plan(voice_id="new")))["code"], 400)
        self.context.get_all_tts_providers = lambda: hosts
        request = self.copy_voice_for_first_plan(voice_id="new")
        receipt = await self.save(request)
        self.assertTrue(receipt["saved"])
        self.assertEqual(await self.save(request), receipt)
        # The creation hint cannot be reused to overwrite an existing preset.
        self.assertEqual((await self.save(dict(request, revision=receipt["revision"])))["code"], 400)
        self.assertEqual(self.config.writes, 2)
        self.assertEqual(self.config["voice_presets"], [
            original, dict(original, id="copy", name="甲的声音", voice_id="new"),
        ])
        self.assertEqual(self.plans._plan_voice("甲", event())["format"], "wav")
        cfg["model"] = "cosyvoice-v3-flash"
        for persona, vid in (("甲", "new"), ("乙", "a")):
            voice = self.plans._plan_voice(persona, event())
            self.assertEqual((voice["format"], voice["sample_rate"], voice["speed"], voice["voice_id"]),
                             ("opus", 24000, 1.6, vid))

    def test_first_hit_intersection_and_group_scope(self):
        scoped = dict(
            self.row,
            personas=["p"],
            sessions=["main:GroupMessage:55"],
            users=["@main/17"],
            preset_id="",
            all_sessions=False,
        )
        self.config["voice_plans"] = [dict(self.row, all_sessions=False), scoped, self.row]
        self.assertIs(self.plans.match_plan("p", event()), scoped)
        self.assertFalse(self.plans._plan_voice("p", event())["_enabled"])
        for pid, e in (
            ("q", event()),
            ("p", event(group="56")),
            ("p", event(sender="18")),
            ("p", event(instance="other")),
            ("p", event(sender="")),
        ):
            self.assertIs(self.plans.match_plan(pid, e), self.row)

    async def test_legacy_and_scoped_ids(self):
        self.row.update(users=["17", "@a%2Fb/18"], all_sessions=False)
        for e, expected in (
            (event(), True),
            (event(platform="discord"), False),
            (event(instance="a/b", sender="18", platform="discord"), True),
            (event(instance="a/b", sender="19"), False),
            (event(sender="@a%2Fb/18"), False),
        ):
            self.assertEqual(self.plans.match_plan("p", e) is self.row, expected)
        await self.edit_plan(sessions=["main:GroupMessage:55"])
        self.assertIs(self.plans.match_plan("p", event(platform="discord")), self.config["voice_plans"][0])

    async def test_panel_changes_accept_new_turn_only(self):
        e = event()
        async with self.plans.voice_scope(e):
            await self.edit_plan(settings=dict(self.row["settings"], voice_language="英语"))
            self.assertEqual(self.plans.get_target_language(), "中文")
            self.assertFalse(self.plans.still_allowed(e))
            async with self.plans.voice_scope(event()):
                self.assertEqual(self.plans.get_target_language(), "英语")
            self.assertEqual(self.plans.get_target_language(), "中文")
        self.assertIs(self.plans.voice, self.config)

    async def test_recipient_must_not_change(self):
        for key, value in (
            ("get_self_id", lambda: "other"),
            ("get_sender_id", lambda: "other"),
            ("unified_msg_origin", "other:GroupMessage:55_17"),
        ):
            e = event()
            async with self.plans.voice_scope(e):
                self.assertTrue(self.plans.still_allowed(e))
                setattr(e, key, value)
                self.assertFalse(self.plans.still_allowed(e))

    async def test_host_availability_is_live(self):
        self.config["voice_presets"][0].update(active_custom_tts_id="", tts_provider_id="host")
        providers = [NS(provider_config={"type": "openai_tts_api", "id": "host"})]
        self.context.get_all_tts_providers = lambda: providers
        e = event()
        async with self.plans.voice_scope(e):
            self.assertTrue(self.plans.still_allowed(e))
            providers.clear()
            self.assertFalse(self.plans.still_allowed(e))

    async def test_edit_while_waiting_and_replay_of_saved_request(self):
        e = event()
        async with self.plans.voice_scope(e):
            payload = self.payload()
            self.assertNotIn("saved value", json.dumps(payload))
            self.assertEqual(self.plans.get_active_custom_tts_model()["api_key"], "saved value")
            payload["voice_presets"][0]["voice_id"] = "b"
            self.assertTrue((await self.save(payload))["saved"])
            self.assertTrue((await self.save(payload))["saved"])
            self.assertEqual(self.config.writes, 1)
            self.assertEqual(self.plans.get_active_custom_tts_model()["voice_id"], "a")
            self.assertFalse(self.plans.still_allowed(e))
        async with self.plans.voice_scope(event()):
            self.assertEqual(self.plans.get_active_custom_tts_model()["voice_id"], "b")
            self.assertEqual(self.plans.get_active_custom_tts_model()["api_key"], "saved value")

    async def test_secrets_do_not_follow_a_changed_endpoint(self):
        for change in (dict(base_url="https://other.invalid"), dict(protocol="mimo"), dict(id="other")):
            payload = self.payload()
            payload["custom_tts_models"][0].update(change)
            self.assertEqual((await self.save(payload))["code"], 400)
        self.assertEqual(self.config.writes, 0)

    async def test_saved_secret_cannot_follow_a_changed_cleartext_proxy(self):
        self.config["custom_tts_models"][0]["base_url"] = "http://example.invalid"
        payload = self.payload()
        payload["custom_tts_models"][0]["proxy"] = "http://other.invalid"
        self.assertEqual((await self.save(payload))["code"], 400)
        self.assertEqual(self.config.writes, 0)

    async def test_off_command_does_not_get_undone_by_stale_page(self):
        payload = self.payload()
        self.assertTrue(self.settings.set_enabled(False))
        payload["voice_plans"][0]["name"] = "重命名"
        self.assertTrue((await self.save(payload))["saved"])
        self.assertFalse(self.config["enable"])
        self.assertEqual(self.config["voice_plans"][0]["name"], "重命名")
        await self.edit_plan(settings=dict(self.row["settings"], speak_probability=0))
        self.assertTrue((await self.save(payload))["conflict"])

    async def test_failed_writes_leave_no_dangling_edits(self):
        before = deepcopy(self.config)
        payload = self.payload()
        payload["voice_presets"][0]["voice_id"] = "b"
        self.config.writable = False
        self.assertEqual((await self.save(payload))["code"], 500)
        self.assertFalse(self.settings.set_enabled(False))
        self.assertEqual(self.config, before)
        self.assertEqual(self.row["settings"]["voice_language"], "中文")
        self.config.writable = True
        await self.edit_plan(settings=dict(self.row["settings"], voice_language="法语"))
        self.assertEqual(self.plans._plan_voice("p", event())["voice_language"], "法语")

    async def test_shared_rule_validated_once_and_expanded_per_plan(self):
        payload = self.payload()
        payload["voice_rules"][0]["custom_clean_rules"] = "test => 测试"
        payload["voice_plans"] = [dict(payload["voice_plans"][0], plan_id=str(i)) for i in range(20)]
        cleaner = self.settings.cleaning
        with patch.object(
            cleaner, "validate_custom_clean_rules", wraps=cleaner.validate_custom_clean_rules
        ) as validate:
            self.assertTrue((await self.save(payload))["saved"])
            self.assertEqual(validate.call_count, 2)  # One root and one rule, independent of plan count.
        schema = json.loads((Path(__file__).resolve().parents[1] / "_conf_schema.json").read_text())
        self.assertEqual(set(self.config), set(schema))
        self.assertEqual(list(self.config["advanced"]), list(schema["advanced"]["items"]))
        for row in self.config["voice_plans"]:
            settings = row["settings"]
            self.assertEqual(set(settings), defaults.PLAN_FIELDS)
            self.assertEqual(settings["advanced"]["custom_clean_rules"], "test => 测试")
            self.assertEqual(settings["speak_probability"], 37)
            self.assertEqual(settings["speak_tendency"], 25)

    async def test_unreferenced_rule_still_requires_validation(self):
        payload = self.payload()
        payload["voice_rules"].append(
            dict(payload["voice_rules"][0], id="free", custom_clean_rules=r"(a) => \2")
        )
        self.assertEqual((await self.save(payload))["code"], 400)
        self.assertEqual(self.config.writes, 0)

    def test_legacy_probabilities_and_service_migration(self):
        for value, probability in ((0, 0), (0.37, 37), (76, 76), (1, 100)):
            config = Config(
                trigger_mode="probability",
                trigger_probability=value,
                custom_tts_models=[dict(id="first", protocol="nimo")],
            )
            migration = LegacyMigration(config=config)
            migration.migrate_legacy_config()
            migration.migrate_legacy_config()
            self.assertEqual(config["speak_probability"], probability)
            self.assertIn(config["speak_tendency"], defaults.VALID_TENDENCY_LEVELS)
            self.assertFalse(config["enable_smart_judge"])
            self.assertEqual(config["active_custom_tts_id"], "first")
            self.assertEqual(config["custom_tts_models"][0]["protocol"], "mimo")
            self.assertEqual(config.writes, 1)

    def test_v12_probability_inherits_exact_tendency_only_if_missing(self):
        schema = json.loads((Path(__file__).resolve().parents[1] / "_conf_schema.json").read_text())
        for tendency in (0, 1, 25, 37, 100):
            config = Config(enable_smart_judge=False, speak_tendency=tendency,
                            speak_probability=schema["speak_probability"]["default"])
            migration = LegacyMigration(config=config)
            migration.migrate_legacy_config()
            migration.migrate_legacy_config()
            self.assertEqual(config["speak_probability"], tendency)
            self.assertFalse(config.get("voice_plans"))
            self.assertEqual(config.writes, 1)
        config = Config(enable_smart_judge=False, speak_tendency=0, speak_probability=50)
        LegacyMigration(config=config).migrate_legacy_config()
        self.assertEqual(config["speak_probability"], 50)
        self.assertEqual(config.writes, 0)

    async def test_unknown_protocol_never_routes_to_another_service(self):
        model = self.config["custom_tts_models"][0]
        model.update(protocol="unavailable", other={"preserve": "value"})
        voice = self.config["voice_presets"][0]
        voice["extra"] = {"preserve": 1}
        self.assertFalse(self.plans._plan_voice("p", event())["_enabled"])
        self.assertIsNone(self.plans.get_active_custom_tts_model("direct"))
        self.assertEqual(module.normalize_custom_tts_models([model]), [])
        payload = self.payload()
        self.assertNotIn("saved value", json.dumps(payload))
        self.assertEqual(payload["custom_tts_models"][0]["protocol"], "unavailable")
        payload["voice_plans"][0]["name"] = "其他修改"
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.config["custom_tts_models"][0], model)
        self.assertEqual(self.config["voice_presets"][0], voice)
        self.assertEqual((await self.save(self.copy_voice_for_first_plan(speed=0.85)))["code"], 400)
        self.assertEqual(self.config.writes, 1)

    async def test_unavailable_host_keeps_tuning(self):
        self.context.get_all_tts_providers = list
        voice = self.config["voice_presets"][0]
        voice.update(active_custom_tts_id="", tts_provider_id="offline", extra={"styledegree": 0.8})
        payload = self.payload()
        payload["voice_plans"][0]["name"] = "其他修改"
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.config["voice_presets"][0]["extra"], {"styledegree": 0.8})
        self.assertFalse(self.plans._plan_voice("p", event())["_enabled"])

    async def test_host_model_change_adapts_playback_without_rewriting_preferences(self):
        cfg = dict(type="dashscope_tts", id="host", model="cosyvoice-v3-flash")
        self.context.get_all_tts_providers = lambda: [NS(provider_config=cfg)]
        voices = self.config["voice_presets"]
        voices.append(dict(voices[0], id="direct_voice"))
        voices[0].update(active_custom_tts_id="", tts_provider_id="host", voice_id="", use_default_tone=True,
                         format="opus", sample_rate=24000, speed=1.6, volume=7, pitch=3)
        self.assertTrue((await self.save(self.payload()))["saved"])
        original = deepcopy(self.config["voice_presets"])
        cfg["model"] = "qwen3-tts-flash"
        live = self.plans._plan_voice("default", event())
        self.assertEqual((live["format"], live["sample_rate"]), ("wav", 0))
        payload = self.payload()
        self.assertEqual(payload["voice_presets"][0]["format"], "opus")
        payload["voice_presets"][0]["sample_rate"] = 16000
        self.assertEqual((await self.save(payload))["code"], 400)
        payload = self.payload()
        payload["voice_plans"][0]["name"] = "改名"
        result = await self.save(payload)
        self.assertTrue(result["saved"])
        self.assertEqual(self.config["voice_presets"], original)
        self.assertEqual(result["tts_providers"][0]["model"], cfg["model"])
        self.assertEqual(result["hosted_audio"], [
            dict(id="one", tts_provider_id="host", format="opus", sample_rate=24000)
        ])
        cfg["model"] = "cosyvoice-v3-flash"
        live = self.plans._plan_voice("default", event())
        self.assertEqual((live["format"], live["sample_rate"], live["speed"], live["volume"]),
                         ("opus", 24000, 1.6, 7))
        payload = self.payload()
        payload["provider_models"] = [dict(id="host", model="qwen3-tts-flash")]
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.config["voice_presets"], original)
        self.assertEqual(self.plans._plan_voice("default", event())["format"], "wav")

    async def test_host_preview_revision_changes_without_exposing_secrets(self):
        cfg = dict(type="dashscope_tts", id="host", model="qwen3-tts-flash", api_key="secret")
        host = NS(provider_config=cfg)
        self.context.get_all_tts_providers = lambda: [host]
        with patch.object(module, "web_request", NS(query={"providers_only": "1"})):
            result = await self.settings.api_get_config()
        self.assertEqual(set(result), {"tts_providers"})
        self.assertNotIn("secret", json.dumps(result))
        opts = dict(host_revision=result["tts_providers"][0]["revision"], speed=1.6, volume=7)
        actual = self.settings.catalog.connection_request(host, opts)
        self.assertEqual((actual["format"], actual["sample_rate"], actual["speed"], actual["volume"]),
                         ("wav", 0, 1.0, 0))
        cfg["api_key"] = "rotated"
        with self.assertRaisesRegex(ValueError, "已变更"):
            self.settings.catalog.connection_request(host, opts)

    async def test_host_switch_keeps_partial_legacy_preferences(self):
        cfg = dict(type="dashscope_tts", id="host", model="qwen3-tts-flash")
        self.context.get_all_tts_providers = lambda: [NS(provider_config=cfg)]
        voice = self.config["voice_presets"][0]
        voice.update(active_custom_tts_id="", tts_provider_id="host", format="opus")
        self.config["voice_presets"].append(dict(voice, id="two", sample_rate=24000))
        del self.config["voice_presets"][1]["format"]
        self.config["voice_presets"].append(dict(voice, id="three"))
        del self.config["voice_presets"][2]["format"]
        original = deepcopy(self.config["voice_presets"])
        self.assertTrue((await self.save(self.payload()))["saved"])
        self.assertEqual(self.config["voice_presets"], original)
        self.assertEqual(self.plans._plan_voice("default", event())["sample_rate"], 0)

    async def test_disable_only_keeps_even_invalid_settings_and_checks_revision(self):
        self.config["voice_presets"][0].update(format="invalid")
        before = deepcopy(self.config)
        payload = dict(enable=False, disable_only=True, revision=self.settings.revision(), save_id="off")
        self.assertEqual((await self.save(dict(payload, enable=True)))["code"], 400)
        self.assertEqual((await self.save(dict(payload, voice_plans=[])))["code"], 400)
        self.assertTrue((await self.save(payload))["saved"])
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.config.writes, 1)
        self.assertEqual(self.config, dict(before, enable=False))
        self.assertTrue((await self.save(dict(payload, save_id="stale")))["conflict"])

    async def test_reenabled_plugin_does_not_reuse_old_turn(self):
        e = event()
        async with self.plans.voice_scope(e):
            self.assertTrue(self.plans.still_allowed(e))
        self.assertTrue(self.settings.set_enabled(False))
        self.assertTrue(self.settings.set_enabled(True))
        async with self.plans.voice_scope(e):
            self.assertFalse(self.plans.voice_enabled())
            self.assertFalse(self.plans.still_allowed(e))
        async with self.plans.voice_scope(event()):
            self.assertTrue(self.plans.voice_enabled())

    async def test_switching_smart_tier_preserves_legacy_probability(self):
        for smart in (True, False):
            payload = self.payload()
            payload["voice_plans"][0]["settings"].update(
                enable_smart_judge=smart, speak_tendency=100, enable_advanced_tts=False, voice_language="SAME"
            )
            self.assertTrue((await self.save(payload))["saved"])
        async with self.plans.voice_scope(event()):
            self.assertEqual(self.plans.get_speak_probability(), 37)
            self.assertEqual(self.plans.get_speak_tendency(), 100)
            self.assertFalse(self.plans.get_enable_smart_judge())
            self.assertFalse(self.plans.get_enable_advanced_tts())
            self.assertEqual(self.plans.get_target_language(), "跟随正文")

    async def status_after_group_voice(self, *, interval=0, **changes):
        payload = self.payload()
        settings = payload["voice_plans"][0]["settings"]
        settings.update(changes)
        settings["advanced"]["group_cooldown"] = interval
        self.assertTrue((await self.save(payload))["saved"])
        rhythm = ConversationRhythm(plans=self.plans, sessions=self.sessions)
        speech = MagicMock()
        key = rhythm.reserve_group(event(sender="18"), speech)
        rhythm.finish_group(key, speech, sent=True)
        commands = Commands(config=self.config, plans=self.plans, settings=self.settings,
                            sessions=MagicMock(), rhythm=rhythm)
        e = event()
        e.plain_result = str
        result, = [msg async for msg in commands.btts_status(e)]
        return result

    async def test_status_matches_plan_output_and_smart_tiers(self):
        for mode, label in (
            ("text_then_voice", "文字优先"),
            ("voice_then_text", "语音优先"),
            ("text_async_voice", "独立发送"),
            ("voice_only", "仅发语音"),
        ):
            for tendency, tier, scene in defaults.SPEAK_TENDENCY_TIERS:
                with self.subTest(mode=mode, tendency=tendency):
                    status = await self.status_after_group_voice(
                        output_mode=mode, enable_smart_judge=True, speak_tendency=tendency
                    )
                    self.assertIn(f"方案输出：{label}", status)
                    self.assertIn(f"发声策略：智能判断 · {tier}（{scene}）", status)
                    self.assertIn("群聊发声间隔：不限", status)

    async def test_status_explains_probability_and_active_group_interval(self):
        for probability, meaning in (
            (0, "只发文字"),
            (37, "抽中后仍需可用台词"),
            (100, "每轮尝试，仍需可用台词"),
        ):
            with self.subTest(probability=probability):
                status = await self.status_after_group_voice(
                    enable_smart_judge=False, speak_probability=probability, interval=60
                )
                self.assertIn(f"发声策略：按概率 · {probability}%（{meaning}）", status)
                self.assertIn("群聊发声间隔：60 秒（本群暂缓发声）", status)

    async def test_only_global_switch_can_be_changed_from_chat(self):
        commands = Commands(config=self.config, plans=self.plans, settings=self.settings,
                            sessions=MagicMock(), rhythm=MagicMock())
        self.assertEqual({k for k in dir(commands) if k.startswith("btts_")}, {"btts_status", "btts_global"})

        async def invoke(command, *args):
            e = event()
            e.plain_result = str
            result, = [msg async for msg in command(e, *args)]
            return result

        before = deepcopy(self.config)
        self.assertIn("当前方案：通用", await invoke(commands.btts_status))
        self.assertIn("用法", await invoke(commands.btts_global, "other"))
        self.assertEqual(self.config.writes, 0)
        self.assertIn("所有人格和会话", await invoke(commands.btts_global, "off"))
        self.assertEqual(self.config, dict(before, enable=False))
        self.assertIn("全局语音：关闭", await invoke(commands.btts_status))
        await invoke(commands.btts_global, "on")
        self.assertEqual(self.config, before)
        self.assertEqual(self.config.writes, 2)
        await self.edit_plan(enabled=False)
        self.assertIn("未匹配方案", await invoke(commands.btts_status))
        self.assertIn("全局语音：开启", await invoke(commands.btts_status))

    async def test_retired_values_stay_local_and_follow_their_original_rows(self):
        self.row.update(expression={"mode": "rich", "prompt": "never expose"}, expression_preset_id="old")
        self.config["voice_presets"][0].update(emotion_tuning={"happy": {"speed": 1.5}}, speed=1.1)
        self.config["expression_presets"] = [{"id": "old"}]
        before = deepcopy(self.config)
        payload = self.payload()
        for word in ("expression", "emotion_tuning", "never expose"):
            self.assertNotIn(word, json.dumps(payload))
        old = payload["voice_plans"][0]
        old["name"] = "改名"
        payload["voice_plans"].insert(0, dict(old, plan_id="copy", enabled=False, draft=True))
        payload["voice_presets"][0]["emotion_tuning"] = {"bad": True}
        self.assertTrue((await self.save(payload))["saved"])
        self.assertTrue((await self.save(self.payload()))["saved"])
        clone, original = self.config["voice_plans"]
        for key in ("expression", "expression_preset_id"):
            self.assertNotIn(key, clone)
            self.assertEqual(original[key], self.row[key])
        self.assertEqual(self.config["expression_presets"], before["expression_presets"])
        self.assertEqual(self.config["voice_presets"][0]["emotion_tuning"],
                         before["voice_presets"][0]["emotion_tuning"])
        async with self.plans.voice_scope(event()):
            self.assertNotIn("_expression", self.plans.voice)
            model = self.plans.get_active_custom_tts_model()
            self.assertNotIn("emotion_tuning", model)
            self.assertEqual(model["speed"], 1.1)

    async def test_draft_never_intercepts_existing_plan_and_requires_valid_activation(self):
        payload = self.payload()
        draft = dict(payload["voice_plans"][0], plan_id="new", name="新方案", draft=True, enabled=False)
        payload["voice_plans"].insert(0, draft)
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.plans.match_plan("p", event())["name"], "通用")
        for change in (dict(draft=True), dict(draft="false"), dict(preset_id=""), dict(rule_id=""),
                       dict(all_sessions=False), dict(plan_id="legacy-0")):
            attempt = self.payload()
            attempt["voice_plans"][0].update(dict(draft=False, enabled=True), **change)
            self.assertEqual((await self.save(attempt))["code"], 400)
        for change in (dict(voice_id=""), dict(active_custom_tts_id="absent"),
                       dict(active_custom_tts_id="", tts_provider_id="offline")):
            attempt = self.payload()
            attempt["voice_plans"][0].update(draft=False, enabled=True)
            attempt["voice_presets"][0].update(change)
            self.assertEqual((await self.save(attempt))["code"], 400)
        stale = self.payload()
        del stale["plan_version"]
        self.assertIn("刷新", (await self.save(stale))["error"])
        self.assertEqual(self.config.writes, 1)
        await self.edit_plan(draft=False, enabled=True)
        self.assertEqual(self.plans.match_plan("p", event())["name"], "新方案")
        await self.edit_plan(preset_id="")
        self.assertFalse(self.plans._plan_voice("p", event())["_enabled"])

    def test_draft_is_inert_even_if_enabled_in_a_hand_edited_file(self):
        self.config["voice_plans"].insert(0, dict(self.row, draft=True, name="新方案"))
        self.assertIs(self.plans.match_plan("p", event()), self.row)

    async def test_imported_duplicate_ids_do_not_merge_or_swap_legacy_settings(self):
        self.row.update(plan_id="legacy-1", expression={"hint": "one"})
        self.config["voice_plans"].append(dict(self.row, expression={"hint": "two"}))
        payload = self.payload()
        self.assertEqual(len({row["plan_id"] for row in payload["voice_plans"]}), 2)
        payload["voice_plans"].reverse()
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual([r["expression"]["hint"] for r in self.config["voice_plans"]], ["two", "one"])

    async def test_activation_and_new_bindings_share_one_library_read(self):
        self.config["custom_tts_models"][0]["protocol"] = "fish_audio"
        self.row.update(draft=True, enabled=False)
        ids = ["a" * 32, "b" * 32]
        self.settings.library.sample_ids = MagicMock(return_value=set(ids))
        payload = self.payload()
        first = payload["voice_presets"][0]
        first.update(voice_id="", sample_id=ids[0], sample_text="原文")
        payload["voice_presets"].append(dict(first, id="two", sample_id=ids[1]))
        payload["voice_plans"][0].update(enabled=True, draft=False)
        self.assertTrue((await self.save(payload))["saved"])
        self.settings.library.sample_ids.assert_called_once_with()

    async def test_activation_rechecks_missing_recording_even_on_existing_voice(self):
        self.config["custom_tts_models"][0]["protocol"] = "fish_audio"
        self.config["voice_presets"][0].update(voice_id="", sample_id="a" * 32, sample_text="原文")
        self.row.update(draft=True, enabled=False)
        self.settings.library.sample_ids = set
        self.assertTrue((await self.save(self.payload()))["saved"])
        attempt = self.payload()
        attempt["voice_plans"][0].update(draft=False, enabled=True)
        self.assertIn("参考音频", (await self.save(attempt))["error"])
        self.settings.library.sample_ids = lambda: {"a" * 32}
        self.assertTrue((await self.save(attempt))["saved"])

    async def test_two_concurrent_hooks_freeze_only_first_resolution(self):
        ready = asyncio.Event()
        resume = asyncio.Event()
        e = event()

        async def delayed(_):
            ready.set()
            await resume.wait()
            return "late"

        async def resolve():
            async with self.plans.voice_scope(e):
                return self.plans.voice["_persona_id"]

        with patch.object(self.plans, "selected_persona", delayed):
            slow = asyncio.create_task(resolve())
            await ready.wait()
        self.assertEqual(await resolve(), "default")
        resume.set()
        self.assertEqual(await slow, "default")

    async def test_reference_deletion_during_save_does_not_leave_stale_binding(self):
        library = self.settings.library
        sample_id = "b" * 32

        def ids_while_deleting():
            library.deletion_revision += 1
            return {sample_id}

        library.sample_ids = ids_while_deleting
        self.config["custom_tts_models"][0]["protocol"] = "fish_audio"
        payload = self.payload()
        payload["voice_presets"][0].update(voice_id="", sample_id=sample_id, sample_text="参考音频")
        self.assertTrue((await self.save(payload))["conflict"])
        self.assertEqual(self.config.writes, 0)
        self.assertNotIn("sample_id", self.config["voice_presets"][0])

    async def test_missing_group_metadata_does_not_replace_group_name(self):
        e = event()
        e.message_obj = NS(group=NS(group_name="朋友"))
        e.get_sender_name = lambda: "小明"
        with patch.object(self.sessions, "_schedule_sessions_save"):
            self.sessions.record_session_from_event(e)
            e.message_obj = None
            self.sessions.record_session_from_event(e)
        self.assertEqual(self.sessions.collect_all_sessions()[0]["name"], "朋友")
        self.assertEqual(self.sessions.collect_known_users()[0]["name"], "小明")

    async def test_bounded_sessions_coalesce_disk_writes_and_flush_on_close(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "known.json"
            directory = self.sessions
            directory.files = NS(get_sessions_file=lambda: path)
            path.write_text(json.dumps({
                "old": {"last_seen": "bad"}, "new": {"name": "ok"},
                "_muted": [["bot", "main:GroupMessage:55", "17"]],
            }))
            directory.load_known_sessions()
            self.assertEqual(len(directory.collect_all_sessions()), 2)
            self.assertTrue(self.plans._plan_voice("p", event())["_enabled"])
            for i in range(600):
                directory.record_session_from_event(event(group=str(i), sender=str(i)))
            await asyncio.wait_for(directory.sessions_save_task, 2)
            self.assertEqual(len(json.loads(path.read_text())), 500)
            directory.record_session_from_event(event(group="101", sender="101"))
            directory.record_session_from_event(event(group="600", sender="600"))
            self.assertEqual(len(directory.collect_known_users()), 200)
            self.assertEqual(directory.collect_known_users()[1]["user_id"], "101")
            await asyncio.sleep(0)
            self.assertFalse(directory.sessions_save_task.done())
            await asyncio.wait_for(directory.close(), 2)
            persisted = json.loads(path.read_text())
            self.assertNotIn("_muted", persisted)
            self.assertIn("main:GroupMessage:600_600", persisted)
            self.assertNotIn("main:GroupMessage:100_100", persisted)

    async def test_old_text_plan_keeps_its_scope_and_cannot_fall_through(self):
        first = dict(self.row, muted=True, all_sessions=False, users=["17", "@main/18"])
        self.config["voice_plans"] = [first, dict(self.row, muted=False)]
        voices = deepcopy(self.config["voice_presets"])
        old_page = self.payload()
        migration = LegacyMigration(config=self.config)
        migration.migrate_legacy_config()
        migration.migrate_legacy_config()
        self.assertEqual(self.config.writes, 1)
        self.assertEqual(self.config["voice_presets"], voices)
        self.assertEqual(self.config["voice_plans"], [
            dict(self.row, all_sessions=False, users=["17", "@main/18"], preset_id=""), self.row,
        ])
        self.assertTrue((await self.save(old_page))["conflict"])
        old_page["revision"] = self.settings.revision()
        self.assertIn("刷新", (await self.save(old_page))["error"])
        self.assertTrue((await self.save(self.payload()))["saved"])
        for e in (event(), event(platform="discord"), event(sender="18")):
            self.assertFalse(self.plans._plan_voice("p", e)["_enabled"])
        for e in (event(sender="19"), event(instance="other", sender="18")):
            self.assertTrue(self.plans._plan_voice("p", e)["_enabled"])

    def test_failed_migration_write_still_keeps_old_text_plan_unconfigured(self):
        self.config.writable = False
        self.row["muted"] = True
        LegacyMigration(config=self.config).migrate_legacy_config()
        self.assertEqual(self.row["preset_id"], "")
        self.assertFalse(self.plans._plan_voice("p", event())["_enabled"])

    async def test_reload_cannot_adopt_a_previous_instances_grant(self):
        e = event()
        async with self.plans.voice_scope(e):
            self.assertTrue(self.plans.still_allowed(e))
        replacement = fixture()
        replacement["voice_plans"] = []
        replacement["custom_tts_models"][0]["base_url"] = "https://changed.invalid"
        new = module.VoicePlans(
            config=replacement, context=self.context, catalog=self.plans.catalog, sessions=self.sessions
        )
        # Both registration orders occur on reload. A foreign event remains
        # blocked even while the original instance is still alive.
        for terminated in (False, True):
            if terminated:
                self.plans.close()
                self.assertTrue(e._btts_reply.voice.revoked)
            async with new.voice_scope(e):
                self.assertFalse(new.voice_enabled())
                self.assertFalse(new.still_allowed(e))
            self.assertEqual(self.plans.still_allowed(e), not terminated)

    async def test_removing_a_voice_revokes_pending_work_even_if_restored(self):
        e = event()
        async with self.plans.voice_scope(e):
            self.assertTrue(self.plans.still_allowed(e))
            for ref in ("", "one"):
                payload = self.payload()
                payload["voice_plans"][0]["preset_id"] = ref
                self.assertTrue((await self.save(payload))["saved"])
                self.assertFalse(self.plans.still_allowed(e))
                self.assertEqual(self.plans._plan_voice("p", event())["_enabled"], bool(ref))

    async def test_recheck_only_settings_affecting_this_reply(self):
        self.assertTrue((await self.save(self.payload()))["saved"])
        e = event()
        async with self.plans.voice_scope(e):
            payload = self.payload()
            payload["voice_plans"][0]["name"] = "方案改名"
            payload["custom_tts_models"][0]["name"] = "服务改名"
            payload["custom_tts_models"].append(dict(id="other", name="other", protocol="edge_tts"))
            self.assertTrue((await self.save(payload))["saved"])
            self.assertTrue(self.plans.still_allowed(e))
            payload = self.payload()
            payload["custom_tts_models"][0].update(base_url="https://changed.invalid", api_key="new")
            self.config.writable = False
            self.assertEqual((await self.save(payload))["code"], 500)
            self.assertTrue(self.plans.still_allowed(e))
            self.config.writable = True
            self.assertTrue((await self.save(payload))["saved"])
            self.assertFalse(self.plans.still_allowed(e))

    async def test_pause_then_resume_cannot_revive_a_pending_plan(self):
        e = event()
        async with self.plans.voice_scope(e):
            await self.edit_plan(enabled=False)
            await self.edit_plan(enabled=True)
            self.assertFalse(self.plans.still_allowed(e))
        async with self.plans.voice_scope(event()):
            self.assertTrue(self.plans.voice_enabled())

    async def test_hosted_service_address_must_still_match(self):
        self.config["voice_presets"][0].update(active_custom_tts_id="", tts_provider_id="host")
        cfg = dict(type="openai_tts_api", id="host", api_base="https://old.invalid/v1", model="tts-1")
        self.context.get_all_tts_providers = lambda: [NS(provider_config=cfg)]
        e = event()
        async with self.plans.voice_scope(e):
            self.assertEqual(self.plans.voice["model_id"], "tts-1")
            self.assertTrue(self.plans.still_allowed(e))
            cfg["api_base"] = "https://new.invalid/v1"
            self.assertFalse(self.plans.still_allowed(e))

    async def test_lost_save_is_identified_until_another_write(self):
        payload = dict(self.payload(), enable=False, save_id="tab1-A")
        self.assertTrue((await self.save(payload))["saved"])
        self.settings.library.execute = lambda _: {"items": []}
        self.context.get_all_tts_providers = list
        live = await self.settings.api_get_config()
        self.assertEqual(live["last_save_id"], "tab1-A")
        self.assertFalse(live["config"]["enable"])
        self.assertTrue(self.settings.set_enabled(True))
        self.assertFalse((await self.settings.api_get_config())["last_save_id"])

    async def test_cancel_rejects_in_transit_and_mid_validation_writes(self):
        payload = dict(self.payload(), enable=False, save_id="late")
        cancel = dict(revision=payload["revision"], cancel_save_id="late")
        parse = self.settings._parse_routes

        async def interrupted(*args):
            result = await parse(*args)
            self.assertEqual((await self.save(cancel))["cancelled"], "late")
            return result

        with patch.object(self.settings, "_parse_routes", interrupted):
            self.assertTrue((await self.save(payload))["conflict"])
        self.assertEqual((await self.save(cancel))["cancelled"], "late")
        self.assertTrue((await self.save(payload))["conflict"])
        self.assertTrue(self.config["enable"])
        self.assertEqual(self.config.writes, 0)
        self.assertTrue((await self.save(dict(payload, save_id="another")))["saved"])
        self.assertTrue((await self.save(cancel))["conflict"])

    async def test_cancel_after_commit_recovers_the_exact_receipt(self):
        payload = dict(self.payload(), enable=False, save_id="received")
        result = await self.save(payload)
        self.assertTrue(result["saved"])
        cancel = dict(revision=payload["revision"], cancel_save_id="received")
        self.assertEqual(await self.save(cancel), result)
        self.assertEqual(self.config.writes, 1)

    async def test_late_enable_after_switch_round_trip_cannot_override_latest_off(self):
        self.assertTrue(self.settings.set_enabled(False))
        payload = self.payload()
        late = dict(payload, enable=True, save_id="late")
        parse = self.settings._parse_routes

        async def interrupted(*args):
            result = await parse(*args)
            self.assertTrue(self.settings.set_enabled(True))
            self.assertTrue(self.settings.set_enabled(False))
            return result

        with patch.object(self.settings, "_parse_routes", interrupted):
            self.assertTrue((await self.save(late))["conflict"])
        self.assertTrue((await self.save(late))["conflict"])
        self.assertFalse(self.config["enable"])
        payload["voice_plans"][0]["name"] = "另一个编辑"
        self.assertTrue((await self.save(payload))["saved"])
        self.assertFalse(self.config["enable"])

    async def test_stale_writes_cannot_follow_a_body_round_trip(self):
        stale = self.payload()
        await self.edit_plan(enabled=False)
        await self.edit_plan(enabled=True)
        self.assertTrue((await self.save(stale))["conflict"])

    async def test_cancellation_after_access_change_fences_only_the_inflight_body(self):
        late = dict(self.payload(), save_id="late")
        late["voice_plans"][0]["name"] = "迟到"
        self.assertTrue(self.settings.set_enabled(False))
        cancel = dict(revision=late["revision"], cancel_save_id=late["save_id"])
        self.assertTrue((await self.save(cancel))["conflict"])
        self.assertTrue((await self.save(late))["conflict"])
        self.assertNotEqual(self.config["voice_plans"][0]["name"], "迟到")
        self.assertTrue((await self.save(dict(late, save_id="new")))["saved"])
        self.assertFalse(self.config["enable"])
