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
        cloning = importlib.import_module("tts_cfg.core.cloning")
        validation = importlib.import_module("tts_cfg.core.validation")
        defaults = importlib.import_module("tts_cfg.defaults")
        commands = importlib.import_module("tts_cfg.core.commands")
    settings.json_response = lambda value: value
    settings.error_response = lambda message, status_code: {"error": message, "code": status_code}
    cloning.json_response, cloning.error_response = settings.json_response, settings.error_response
    return settings, cloning, validation, defaults, commands.Commands, commands.ConversationRhythm


module, cloning, validation, defaults, Commands, ConversationRhythm = load_modules()
validate_config = validation.validate_config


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
    settings = dict(
        voice_language="中文",
        enable_advanced_tts=True,
        enable_smart_judge=False,
        threshold=3,
        speak_probability=37,
        output_mode="text_then_voice",
        max_voice_length=100,
        group_cooldown=0,
    )
    return Config(
        config_version=4,
        enable=True,
        tts_concurrency=4,
        provider_models=[],
        voice_rules=[dict(id="standard", name="规则", **defaults.RULE_DEFAULTS)],
        voice_plans=[
            dict(
                plan_id="main",
                status="enabled",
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

    def add_unrelated_plan(self):
        self.config["voice_presets"].append(dict(self.config["voice_presets"][0], id="other", voice_id="c"))
        self.config["voice_rules"].append(dict(self.config["voice_rules"][0], id="other"))
        self.config["voice_plans"].append(dict(
            deepcopy(self.row), plan_id="c", name="丙方案", personas=["丙"], preset_id="other", rule_id="other"
        ))
        third = event(group="57")
        third.get_extra = {"_trace_persona_id": "丙"}.get
        return third

    def reload_plans(self):
        config = json.loads(json.dumps(self.config))
        validate_config(config)
        return module.VoicePlans(
            config=config, context=self.context, catalog=self.plans.catalog, sessions=self.sessions
        )

    def new_voice_for_first_plan(self, **changes):
        payload = self.payload()
        voice = dict(id="new", name="甲的声音", active_custom_tts_id="direct", tts_provider_id="", voice_id="b")
        voice.update(changes)
        payload["voice_presets"].append(voice)
        payload["voice_plans"][0]["preset_id"] = "new"
        return payload

    async def test_create_and_select_new_voice_only_changes_first_plan(self):
        first, second = self.share_voice_and_rule()
        payload = self.new_voice_for_first_plan(speed=0.85)
        async with self.plans.voice_scope(first), self.plans.voice_scope(second):
            self.assertEqual(self.plans.get_speak_probability(), 37)
            self.assertTrue((await self.save(payload))["saved"])
            self.assertFalse(self.plans.still_allowed(first))
            self.assertTrue(self.plans.still_allowed(second))
        reloaded = self.reload_plans()
        for persona, ref, tone, speed in (("甲", "new", "b", 0.85), ("乙", "one", "a", 1)):
            voice = reloaded._plan_voice(persona, event())
            self.assertEqual((voice["_preset_id"], voice["voice_id"], voice["speed"]), (ref, tone, speed))
            self.assertEqual(voice["speak_probability"], 37)
        self.assertEqual(len(self.config["voice_presets"]), 2)

    async def test_create_and_select_new_rule_only_changes_first_plan(self):
        self.row["settings"].update(voice_language="跟随正文")
        first, second = self.share_voice_and_rule()
        payload = self.payload()
        payload["voice_rules"].append(dict(
            defaults.RULE_DEFAULTS, id="new", name="新规则", custom_clean_rules="TTS => 语音"
        ))
        payload["voice_plans"][0]["rule_id"] = "new"
        async with self.plans.voice_scope(first), self.plans.voice_scope(second):
            self.assertEqual(self.plans.get_target_language(), defaults.SAME_LANG_LABEL)
            self.assertTrue((await self.save(payload))["saved"])
            self.assertFalse(self.plans.still_allowed(first))
            self.assertTrue(self.plans.still_allowed(second))
        reloaded = self.reload_plans()
        for persona, expected in (("甲", "TTS => 语音"), ("乙", "")):
            voice = reloaded._plan_voice(persona, event())
            self.assertEqual(voice["voice_language"], defaults.SAME_LANG_LABEL)
            self.assertEqual(voice["custom_clean_rules"], expected)
            self.assertEqual(voice["_preset_id"], "one")

    async def test_unrelated_save_preserves_live_rule_and_real_limit_change_revokes(self):
        first, second = self.share_voice_and_rule()
        async with self.plans.voice_scope(first), self.plans.voice_scope(second):
            before = deepcopy(self.plans.voice)
            payload = self.new_voice_for_first_plan(speed=0.95)
            payload["voice_rules"][0]["custom_clean_rules"] = "  "
            self.assertTrue((await self.save(payload))["saved"])
            self.assertEqual(self.plans._plan_voice("乙", second), before)
            self.assertFalse(self.plans.still_allowed(first))
            self.assertTrue(self.plans.still_allowed(second))
            payload = self.payload()
            payload["voice_plans"][1]["settings"]["group_cooldown"] = 5
            self.assertTrue((await self.save(payload))["saved"])
            self.assertFalse(self.plans.still_allowed(second))

    async def test_invalid_settings_rejected_without_writing(self):
        for key, values in {
            "group_cooldown": ["invalid", 0.5, -1, 3601],
            "max_voice_length": [False, 9, 2001],
            "speak_probability": [-1, 101, 8.7],
            "threshold": [0, 6, 25, 2.5, True],
            "enable_smart_judge": [1],
            "enable_advanced_tts": ["true"],
            "voice_language": [" ", "A" * 65],
            "output_mode": ["unknown"],
        }.items():
            for value in values:
                with self.subTest(key=key, value=value):
                    payload = self.payload()
                    payload["voice_plans"][0]["settings"][key] = value
                    self.assertEqual((await self.save(payload))["code"], 400)
        self.assertEqual(self.config.writes, 0)

    async def test_shared_voice_edit_updates_both_consumers_and_revokes_only_their_turns(self):
        first, second = self.share_voice_and_rule()
        third = self.add_unrelated_plan()
        self.config["voice_presets"][0]["speed"] = 1.3
        payload = self.payload()
        payload["voice_presets"][0].update(voice_id="changed", speed=0.85)
        async with self.plans.voice_scope(third), self.plans.voice_scope(first), self.plans.voice_scope(second):
            self.assertEqual(self.plans.get_active_custom_tts_model()["speed"], 1.3)
            self.assertTrue((await self.save(payload))["saved"])
            for turn in (first, second):
                self.assertFalse(self.plans.still_allowed(turn))
            self.assertTrue(self.plans.still_allowed(third))
        reloaded = self.reload_plans()
        self.assertEqual([v["id"] for v in self.config["voice_presets"]], ["one", "other"])
        self.assertEqual(self.config["voice_plans"], payload["voice_plans"])
        for persona, tone, speed in (("甲", "changed", 0.85), ("乙", "changed", 0.85), ("丙", "c", 1)):
            voice = reloaded._plan_voice(persona, event())
            self.assertEqual((voice["voice_id"], voice["speed"]), (tone, speed))

    async def test_changing_key_or_model_keeps_saved_voice_id_and_plan_when_reloaded(self):
        self.config["custom_tts_models"][0].update(protocol="elevenlabs", model="eleven_multilingual_v2")
        self.config["voice_presets"][0].update(voice_id="cloud-1", speed=1.1)
        self.plans.settings_changed()
        for change in (dict(api_key="new-secret"), dict(model="eleven_flash_v2_5")):
            payload = self.payload()
            payload["custom_tts_models"][0].update(change)
            result = await self.save(payload)
            self.assertTrue(result["saved"])
            self.assertNotIn("new-secret", json.dumps(result))
            self.assertNotIn("clone_targets", result)
            self.assertEqual(self.config["voice_plans"][0]["preset_id"], "one")
            voice = self.reload_plans()._plan_voice("p", event())
            self.assertEqual((voice["voice_id"], voice["speed"]), ("cloud-1", 1.1))
            self.assertTrue(voice["_enabled"])

    async def test_remote_sovits_only_accepts_a_server_path_and_local_can_use_recordings(self):
        sample = "d" * 32
        self.settings.library.sample_ids = MagicMock(return_value={sample})
        self.config["custom_tts_models"][0].update(
            protocol="gpt_sovits", model="api_v2", base_url="http://tts.internal:9880", api_key=""
        )
        for values in (dict(sample_id=sample), dict(use_default_tone=True)):
            payload = self.payload()
            payload["voice_presets"][0].update(voice_id="", **values)
            result = await self.save(payload)
            self.assertEqual(result["code"], 400)
            self.assertIn("服务端", str(result))
        payload = self.payload()
        payload["voice_presets"][0].update(voice_id="/srv/voices/voice.wav")
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.plans._plan_voice("p", event())["voice_id"], "/srv/voices/voice.wav")
        for address in ("http://127.0.0.1:9880", "http://localhost:9880", "http://[::1]:9880"):
            payload = self.payload()
            payload["custom_tts_models"][0]["base_url"] = address
            payload["voice_presets"][0].update(voice_id="", sample_id=sample)
            self.assertTrue((await self.save(payload))["saved"])
            self.assertEqual(self.plans._plan_voice("p", event())["sample_id"], sample)
        # Keeping the same service and preset IDs must not turn a valid local
        # recording into a newly accepted remote one.
        payload = self.payload()
        payload["custom_tts_models"][0]["base_url"] = "http://tts.internal:9880"
        self.assertEqual((await self.save(payload))["code"], 400)
        self.config["custom_tts_models"][0]["base_url"] = "http://localhost.invalid"
        self.plans.settings_changed()
        self.assertFalse(self.plans._plan_voice("p", event())["_enabled"])

    async def test_upgrade_keeps_unused_remote_sovits_recording_during_unrelated_saves(self):
        await self._check_legacy_sovits("http://tts.internal:9880", sample_id="a" * 32, sample_text="原文")

    async def test_upgrade_keeps_legacy_sovits_default_during_unrelated_saves(self):
        await self._check_legacy_sovits("http://localhost:9880", use_default_tone=True)

    async def _check_legacy_sovits(self, url, **selection):
        self.config["custom_tts_models"].append(dict(
            id="gpt", name="旧服务", protocol="gpt_sovits", model="api_v2", base_url=url, api_key="",
        ))
        legacy = dict(id="old", name="旧声音", tts_provider_id="", active_custom_tts_id="gpt",
                      voice_id="", speed=1.25, extra={"text_lang": "zh"}, **selection)
        self.config["voice_presets"].append(deepcopy(legacy))
        self.settings.library.sample_ids = MagicMock(return_value={"a" * 32})
        self.plans.settings_changed()
        validate_config(self.config)

        payload = self.payload()
        payload["tts_concurrency"] = 3
        result = await self.save(payload)
        self.assertTrue(result.get("saved"), result)
        self.assertEqual(self.config["tts_concurrency"], 3)
        payload = self.payload()
        payload["voice_presets"][0]["name"] = "另一个声音"
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.config["voice_presets"][0]["name"], "另一个声音")
        self.assertEqual(self.reload_plans().routes.presets["old"], legacy)

        for change in ("copy", "edit", "rebind"):
            with self.subTest(change=change):
                payload = self.payload()
                if change == "copy":
                    payload["voice_presets"].append(dict(legacy, id="new"))
                elif change == "edit":
                    payload["voice_presets"][1]["speed"] = 0.8
                else:
                    payload["voice_plans"][0]["preset_id"] = "old"
                self.assertEqual((await self.save(payload))["code"], 400)

        # Simulate upgrading with an already enabled plan. It must stay silent
        # and be possible to disable, but enabling it again requires a repair.
        self.config["voice_plans"][0]["preset_id"] = "old"
        self.plans.settings_changed()
        self.assertFalse(self.plans._plan_voice("p", event())["_enabled"])
        await self.edit_plan(status="disabled")
        self.assertTrue((await self.save(self.payload()))["saved"])
        payload = self.payload()
        payload["voice_plans"][0]["status"] = "enabled"
        self.assertEqual((await self.save(payload))["code"], 400)
        self.assertEqual(self.config["voice_presets"][1], legacy)
        self.settings.library.sample_ids.assert_not_called()

        voice = payload["voice_presets"][1]
        for key in selection:
            del voice[key]
        voice["voice_id"] = "/srv/ref.wav"
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.reload_plans()._plan_voice("p", event())["voice_id"], "/srv/ref.wav")

    async def test_shared_recording_edit_is_atomic_and_preserves_clip_service_and_credentials(self):
        first, second = self.share_voice_and_rule()
        sample = "b" * 32
        self.config["custom_tts_models"][0].update(protocol="fish_audio", model="s1")
        self.config["voice_presets"][0].update(
            voice_id="", sample_id=sample, sample_text="你好", speed=1.15,
        )
        self.settings.library.sample_ids = MagicMock(return_value={sample})
        self.assertTrue((await self.save(self.payload()))["saved"])
        before = deepcopy(self.config)
        stale = self.payload()
        payload = self.payload()
        payload["voice_presets"][0].update(speed=0.85, api_key="forged", emotion_tuning={"ignored": {}})
        payload["save_id"] = "shared-edit"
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
            self.assertFalse(self.plans.still_allowed(second))
        stale["voice_presets"][0].update(speed=1.5)
        self.assertTrue((await self.save(stale))["conflict"])
        self.assertEqual(self.config.writes, 2)
        self.assertEqual(self.config["voice_presets"], [dict(before["voice_presets"][0], speed=0.85)])
        self.assertEqual(self.config["custom_tts_models"], before["custom_tts_models"])
        self.assertEqual(self.config["voice_plans"], before["voice_plans"])

    async def test_new_voice_rechecks_missing_recording_before_binding(self):
        self.share_voice_and_rule()
        self.config["custom_tts_models"][0]["protocol"] = "fish_audio"
        self.config["voice_presets"][0].update(voice_id="", sample_id="a" * 32, sample_text="原文")
        self.settings.library.sample_ids = set
        before = deepcopy(self.config)
        payload = self.new_voice_for_first_plan(voice_id="", sample_id="a" * 32, sample_text="原文")
        self.assertEqual((await self.save(payload))["code"], 400)
        self.assertEqual(self.config, before)

    async def test_volume_limits_for_edits_and_saved_preferences(self):
        self.config["custom_tts_models"][0].update(protocol="volcengine", model="seed-tts-2.0")
        self.config["voice_presets"][0]["volume"] = -20
        first, second = self.share_voice_and_rule()
        for value in (-20, -6.1, 6.1, True):
            with self.subTest(value=value):
                payload = self.new_voice_for_first_plan(volume=value)
                self.assertEqual((await self.save(payload))["code"], 400)
        payload = self.payload()
        payload["voice_presets"][0]["speed"] = 1.2
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.config["voice_presets"][0]["volume"], -20)
        async with self.plans.voice_scope(first), self.plans.voice_scope(second):
            self.assertEqual(self.plans.get_active_custom_tts_model()["volume"], -6)
            for value in (-6.1, 6.1):
                payload = self.payload()
                payload["voice_presets"][0]["volume"] = value
                self.assertEqual((await self.save(payload))["code"], 400)
            for value in (-6, 6):
                payload = self.payload()
                payload["voice_presets"][0]["volume"] = value
                self.assertTrue((await self.save(payload))["saved"])
                self.assertEqual(self.config["voice_presets"][0]["volume"], value)
                for turn in (first, second):
                    self.assertEqual(self.plans.still_allowed(turn), value == -6)

    async def test_openai_realtime_switch_preserves_speech_preferences(self):
        self.config["custom_tts_models"][0].update(protocol="openai", model="gpt-4o-mini-tts")
        self.config["voice_presets"][0].update(format="mp3", sample_rate=0, speed=1.8, voice_id="ash")
        first, second = self.share_voice_and_rule()
        for turn, model, fmt in ((first, "gpt-realtime-2.1-mini", "wav"), (second, "gpt-4o-mini-tts", "mp3")):
            request = self.payload()
            request["custom_tts_models"][0]["model"] = model
            self.assertTrue((await self.save(request))["saved"])
            voice = self.config["voice_presets"][0]
            self.assertEqual((voice["voice_id"], voice["format"], voice["speed"]), ("ash", "mp3", 1.8))
            async with self.plans.voice_scope(turn):
                self.assertEqual(self.plans.get_active_custom_tts_model()["format"], fmt)
            if fmt == "wav":
                self.assertEqual((await self.save(self.new_voice_for_first_plan(format="mp3")))["code"], 400)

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
            self.assertEqual((active["format"], active["sample_rate"], active["volume"]), ("wav", 0, 0))
        payload = self.payload()
        payload["voice_presets"][0]["sample_rate"] = 16000
        self.assertEqual((await self.save(payload))["code"], 400)
        payload = self.new_voice_for_first_plan(format="opus", sample_rate=24000)
        self.assertEqual((await self.save(payload))["code"], 400)
        request = self.payload()
        request["voice_presets"][0]["voice_id"] = "new"
        self.assertTrue((await self.save(request))["saved"])
        self.assertEqual(self.config["voice_presets"], [dict(original, voice_id="new")])
        restore = self.payload()
        restore["custom_tts_models"][0]["model"] = "cosyvoice-v3-flash"
        self.assertTrue((await self.save(restore))["saved"])
        reloaded = self.reload_plans()
        for persona in ("甲", "乙"):
            voice = reloaded._plan_voice(persona, event())
            self.assertEqual((voice["format"], voice["sample_rate"], voice["voice_id"]), ("opus", 24000, "new"))
            self.assertEqual((voice["speed"], voice["volume"], voice["pitch"]), (1.6, 6, 3))
        self.assertEqual(self.config["voice_presets"][0]["volume"], 7)

    async def test_shared_voice_edit_keeps_host_preferences_only_on_same_service(self):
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
        for changes in ({"sample_rate": 16000}, {"tts_provider_id": "other"}, {"id": "new"}):
            request = self.payload()
            request["voice_presets"][0].update(changes)
            result = await self.save(request)
            self.assertEqual(result.get("code"), 400, changes)
        request = self.payload()
        request["voice_presets"][0]["voice_id"] = "new"
        receipt = await self.save(request)
        self.assertTrue(receipt["saved"])
        self.assertEqual(await self.save(request), receipt)
        self.assertEqual(self.config.writes, 2)
        self.assertEqual(self.config["voice_presets"], [dict(original, voice_id="new")])
        self.assertEqual(self.plans._plan_voice("甲", event())["format"], "wav")
        cfg["model"] = "cosyvoice-v3-flash"
        reloaded = self.reload_plans()
        for persona in ("甲", "乙"):
            voice = reloaded._plan_voice(persona, event())
            self.assertEqual((voice["format"], voice["sample_rate"], voice["speed"], voice["voice_id"]),
                             ("opus", 24000, 1.6, "new"))

    def test_first_hit_intersection_and_group_scope(self):
        scoped = dict(
            self.row,
            name="指定群",
            plan_id="scoped",
            personas=["p"],
            sessions=["main:GroupMessage:55"],
            users=["@main/17"],
            preset_id="",
            all_sessions=False,
        )
        self.config["voice_plans"] = [dict(self.row, plan_id="empty", all_sessions=False), scoped, self.row]
        selected = self.plans._plan_voice("p", event())
        self.assertIn("指定群", selected["_source"])
        self.assertFalse(selected["_enabled"])
        for pid, e in (
            ("q", event()),
            ("p", event(group="56")),
            ("p", event(sender="18")),
            ("p", event(instance="other")),
            ("p", event(sender="")),
        ):
            self.assertEqual(self.plans._plan_voice(pid, e)["_plan_id"], "main")

    async def test_manual_qq_and_scoped_ids(self):
        self.row.update(users=["17", "@a%2Fb/18"], all_sessions=False)
        for e, expected in (
            (event(), True),
            (event(platform="discord"), False),
            (event(instance="a/b", sender="18", platform="discord"), True),
            (event(instance="a/b", sender="19"), False),
            (event(sender="@a%2Fb/18"), False),
        ):
            self.assertEqual(self.plans._plan_voice("p", e)["_enabled"], expected)
        await self.edit_plan(sessions=["main:GroupMessage:55"])
        self.assertTrue(self.plans._plan_voice("p", event(platform="discord"))["_enabled"])

    async def test_panel_changes_accept_new_turn_only(self):
        e = event()
        async with self.plans.voice_scope(e):
            await self.edit_plan(settings=dict(self.row["settings"], voice_language="英语"))
            self.assertEqual(self.plans.get_target_language(), "中文")
            self.assertFalse(self.plans.still_allowed(e))
            async with self.plans.voice_scope(event()):
                self.assertEqual(self.plans.get_target_language(), "英语")
            self.assertEqual(self.plans.get_target_language(), "中文")
        self.assertEqual(self.plans.voice, {})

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
        self.assertFalse(self.settings.save_detached_presets([]))
        self.assertEqual(self.config, before)
        self.assertEqual(self.row["settings"]["voice_language"], "中文")
        self.config.writable = True
        await self.edit_plan(settings=dict(self.row["settings"], voice_language="法语"))
        self.assertEqual(self.plans._plan_voice("p", event())["voice_language"], "法语")

    async def test_shared_rule_validated_and_stored_once_for_twenty_plans(self):
        payload = self.payload()
        payload["voice_rules"][0]["custom_clean_rules"] = "test => 测试"
        payload["voice_plans"] = [dict(payload["voice_plans"][0], plan_id=str(i)) for i in range(20)]
        cleaner = self.settings.cleaning
        with patch.object(
            cleaner, "validate_custom_clean_rules", wraps=cleaner.validate_custom_clean_rules
        ) as validate:
            self.assertTrue((await self.save(payload))["saved"])
            self.assertEqual(validate.call_count, 1)
        validate_config(self.config)
        self.assertEqual(len(self.config["voice_rules"]), 1)
        self.assertEqual(json.dumps(self.config, ensure_ascii=False).count("test => 测试"), 1)
        for row in self.config["voice_plans"]:
            self.assertEqual(row["rule_id"], "standard")
            self.assertEqual(row["settings"].keys(), defaults.PLAN_FIELDS)
            self.assertEqual(row["settings"]["speak_probability"], 37)
            self.assertEqual(row["settings"]["threshold"], 3)
        self.assertEqual(self.plans._plan_voice("p", event())["custom_clean_rules"], "test => 测试")

    async def test_shared_rule_is_resolved_on_reload_and_invalidates_both_consumers(self):
        first, second = self.share_voice_and_rule()
        third = self.add_unrelated_plan()
        async with self.plans.voice_scope(first), self.plans.voice_scope(second), self.plans.voice_scope(third):
            payload = self.payload()
            payload["voice_rules"][0]["name"] = "新名称"
            self.assertTrue((await self.save(payload))["saved"])
            self.assertTrue(all(self.plans.still_allowed(turn) for turn in (first, second, third)))
            payload = self.payload()
            payload["voice_rules"][0]["custom_clean_rules"] = "TTS => 语音"
            self.assertTrue((await self.save(payload))["saved"])
            self.assertFalse(any(self.plans.still_allowed(turn) for turn in (first, second)))
            self.assertTrue(self.plans.still_allowed(third))
        reloaded = self.reload_plans()
        self.assertEqual([r["id"] for r in self.config["voice_rules"]], ["standard", "other"])
        self.assertEqual(self.config["voice_plans"], payload["voice_plans"])
        for persona in ("甲", "乙"):
            self.assertEqual(reloaded._plan_voice(persona, event())["custom_clean_rules"], "TTS => 语音")
        self.assertEqual(reloaded._plan_voice("丙", event())["custom_clean_rules"], "")

    def test_regex_risk_blocks_nested_repetition_but_allows_warnings(self):
        validate = self.settings.cleaning.validate_custom_clean_rules
        for pattern in ("(a+)+", "((a+)+)", "(a|b+)+", "( )*"):
            self.assertIn("回溯风险", validate(f"/{pattern}/"))
        self.assertIsNone(validate(r"/.*foo.*/"))

    async def test_unreferenced_rule_still_requires_validation(self):
        payload = self.payload()
        payload["voice_rules"].append(
            dict(payload["voice_rules"][0], id="free", custom_clean_rules=r"/(a)/ => \2")
        )
        self.assertEqual((await self.save(payload))["code"], 400)
        self.assertEqual(self.config.writes, 0)

    async def test_new_install_defaults_do_not_recreate_a_deleted_rule(self):
        schema = json.loads((Path(__file__).resolve().parents[1] / "_conf_schema.json").read_text())
        self.config.clear()
        self.config.update({k: v["default"] for k, v in schema.items()})
        self.assertEqual(len(self.config), 8)
        validate_config(self.config)
        self.assertEqual(self.config["voice_rules"], [
            dict(id="default", name="默认规则", **defaults.RULE_DEFAULTS),
        ])
        self.assertEqual(self.config.writes, 0)
        self.assertFalse(self.plans._plan_voice("p", event())["_enabled"])
        payload = self.payload()
        payload["voice_rules"] = []
        self.assertTrue((await self.save(payload))["saved"])
        validate_config(self.config)
        self.assertEqual(self.payload()["voice_rules"], [])
        self.assertEqual(self.config.writes, 1)

    async def test_text_first_default_preserves_saved_independent_delivery(self):
        self.row["settings"]["output_mode"] = "text_async_voice"
        await self.edit_plan(name="改名")
        plans = self.reload_plans()
        self.assertEqual(plans.get_output_mode(), "text_then_voice")
        async with plans.voice_scope(event()):
            self.assertEqual(plans.get_output_mode(), "text_async_voice")

    async def test_old_switches_never_filter_text_or_reactivate_a_disabled_judge(self):
        original = self.config["voice_rules"][0]
        original.update(enable_custom_judge=False, custom_judge_rules="旧草稿",
                        enable_text_clean=True, skip_code_and_url=True, custom_clean_rules="TTS => 语音")
        validate_config(self.config)
        payload = self.payload()
        rule, = payload["voice_rules"]
        self.assertEqual(rule, dict(defaults.RULE_DEFAULTS, id="standard", name="规则", custom_clean_rules="TTS => 语音"))
        async with self.plans.voice_scope(event()):
            self.assertEqual(self.plans.get_custom_judge_rules(), "")
            line = "**TTS**  *笑* `go` https://example.org；"
            self.assertEqual(self.settings.cleaning.prepare_speech(line), line.replace("TTS", "语音"))
        rule["name"] = "改名"
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.config["voice_rules"][0]["custom_judge_rules"], "旧草稿")
        self.assertEqual(self.reload_plans()._plan_voice("p", event())["custom_judge_rules"], "")
        for value in ("问候打 4 分", "   "):
            payload = self.payload()
            payload["voice_rules"][0].update(custom_judge_rules=value, custom_clean_rules=value,
                                             custom_prompt_template=value)
            self.assertTrue((await self.save(payload))["saved"])
            reloaded = self.reload_plans()._plan_voice("p", event())
            for field in defaults.RULE_DEFAULTS:
                self.assertEqual(reloaded[field], value.strip())
            self.assertEqual(reloaded["output_mode"], "text_then_voice")

    def test_incompatible_files_rejected_without_guessing_or_modifying_values(self):
        validate_config(self.config)
        for key, fields in (
            ("voice_plans", dict(enabled=True, muted=True)),
            ("voice_plans", dict(status="on")),
            ("voice_plans", dict(all_sessions=1)),
            ("voice_plans", dict(personas=[""])),
            ("voice_plans", dict(sessions={"id": "not a list"})),
            ("voice_plans", dict(users=["bad id"])),
            ("voice_plans", dict(settings={"speak_tendency": 50})),
            ("voice_rules", dict(skip_regex_rules="old")),
            ("voice_presets", dict(emotion_tuning={"tone": {}})),
            ("voice_presets", dict(model_id="old")),
            ("custom_tts_models", dict(speed=0.5)),
        ):
            with self.subTest(key=key, fields=fields):
                cfg = fixture()
                cfg[key][0].update(fields)
                before = deepcopy(cfg)
                with self.assertRaisesRegex(ValueError, "重新"):
                    validate_config(cfg)
                self.assertEqual(cfg, before)
                self.assertEqual(cfg.writes, 0)
        for values in (dict(config_version=3), dict(config_version=5), dict(config_version=4.0),
                       dict(enable=1), dict(tts_concurrency=0), dict(tts_concurrency=True)):
            with self.assertRaises(ValueError):
                validate_config(dict(self.config, **values))

    def test_voice_controls_cannot_change_endpoint_credentials_or_model(self):
        service = dict(id="direct", protocol="dashscope", model="cosyvoice-v3-flash",
                       base_url="https://example.invalid", api_key="saved", proxy="https://proxy.invalid")
        untrusted = {key: "overridden" for key in (*service, "model_id", "host_revision")}
        voice = dict(untrusted, voice_id="a", speed=1.3, pitch=99, format="opus", sample_rate=24000)
        before = deepcopy(service)
        self.assertEqual(validation.apply_voice(service, voice), dict(
            before, voice_id="a", speed=1.3, pitch=99, format="opus", sample_rate=24000,
        ))
        self.assertEqual(service, before)

    async def test_voice_and_service_own_distinct_parameters(self):
        payload = self.payload()
        payload["custom_tts_models"][0].update(voice_id="alt", speed=1.4, volume=18, format="wav")
        payload["voice_presets"][0].update(model_id="override", emotion="sad", speed=1.2)
        self.assertTrue((await self.save(payload))["saved"])
        validate_config(self.config)
        service, = self.config["custom_tts_models"]
        self.assertFalse({"voice_id", "speed", "volume", "format"} & service.keys())
        voice, = self.config["voice_presets"]
        self.assertNotIn("emotion", voice)
        self.assertNotIn("model_id", voice)
        async with self.plans.voice_scope(event()):
            request = self.plans.get_active_custom_tts_model()
            self.assertEqual((request["model"], request["voice_id"], request["speed"]), ("tts-1", "a", 1.2))

    async def test_unknown_protocol_never_routes_to_another_service(self):
        model = self.config["custom_tts_models"][0]
        model.update(protocol="unavailable")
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
        self.assertEqual((await self.save(self.new_voice_for_first_plan(speed=0.85)))["code"], 400)
        self.assertEqual(self.config.writes, 1)

    async def test_unavailable_host_keeps_tuning(self):
        self.context.get_all_tts_providers = list
        voice = self.config["voice_presets"][0]
        voice.update(active_custom_tts_id="", tts_provider_id="offline", extra={"role": "Girl"})
        payload = self.payload()
        payload["voice_plans"][0]["name"] = "其他修改"
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.config["voice_presets"][0]["extra"], {"role": "Girl"})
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
                         ("opus", 24000, 1.6, 6))
        self.assertEqual(self.config["voice_presets"][0]["volume"], 7)
        payload = self.payload()
        payload["voice_presets"][0]["volume"] = 8
        self.assertEqual((await self.save(payload))["code"], 400)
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

    async def test_reopened_online_favorites_require_the_original_connection(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        files = NS(get_plugin_data_dir=lambda: folder)
        direct = self.config["custom_tts_models"][0]
        direct.update(protocol="fish_audio", model="s1", api_key="direct-key-A")
        host = NS(provider_config=dict(
            type="fishaudio_tts_api", id="host", model="s1", api_base="https://fish.invalid", api_key="host-key-A",
        ))
        self.context.get_all_tts_providers = lambda: [host]
        catalog = self.settings.catalog
        self.settings.library = module.VoiceLibrary(files=files)
        manager = cloning.VoiceManager(
            config=self.config, catalog=catalog, plans=self.plans, settings=self.settings,
            library=self.settings.library, http=None,
        )
        request = NS(json=AsyncMock())
        self.enterContext(patch.object(cloning, "web_request", request))
        hidden = {"direct-key-", "host-key-"}
        expected = []

        def check_index(response, field):
            hidden.update((self.plans.routes.identities["direct"], catalog.provider_identity(host)))
            exported = json.dumps(response)
            for value in hidden:
                self.assertNotIn(value, exported)
            self.assertCountEqual([row for row in response[field] if row.get("favorite")], expected)

        async def library(**body):
            request.json.return_value = body
            check_index(await manager.api_library(), "items")

        async def mark(source, guard, revision):
            star = dict(source=source, voice="private", name="私有", favorite=True)
            expected.append(dict(star, favorite_revision=revision))
            await library(action="favorite", **star, **{guard: revision})
            return expected[-1]

        async def check_reads():
            check_index(await self.settings.api_get_config(), "library")
            await library(action="list")

        direct_star = await mark("m:direct", "config_revision", self.settings.revision()["body"])
        hosted_star = await mark("p:host", "host_revision", catalog.list_tts_providers()[0]["revision"])
        self.settings.library = manager.library = module.VoiceLibrary(files=files)
        await check_reads()

        # An unrelated setting changes the direct preview guard, not the saved connection.
        self.config["tts_concurrency"] += 1
        direct_star["favorite_revision"] = self.settings.revision()["body"]
        await library(action="preset", source="m:direct", voice="manual", name="本地预设")
        await check_reads()
        for star, config, key in (
            (direct_star, direct, "direct-key-B"), (hosted_star, host.provider_config, "host-key-B"),
        ):
            config["api_key"] = key
            self.plans.settings_changed()
            del star["favorite_revision"]
            star["favorite_stale"] = True
            await check_reads()

        # Replacing the direct star must not revalidate the same ID on the host.
        expected.remove(direct_star)
        await library(action="favorite", source="m:direct", voice="private", favorite=False)
        await mark("m:direct", "config_revision", self.settings.revision()["body"])
        await check_reads()

    async def test_temporary_hosted_tone_is_checked_at_write_but_the_guard_is_not_persisted(self):
        cfg = dict(type="fishaudio_tts_api", id="host", model="s1", api_key="first")
        self.context.get_all_tts_providers = lambda: [NS(provider_config=cfg)]
        payload = self.payload()
        revision = self.settings.catalog.list_tts_providers()[0]["revision"]
        payload["voice_presets"].append(dict(
            id="new", name="新声音", tts_provider_id="host", voice_id="private-A", host_revision=revision
        ))

        async def rotate_during_validation(*args):
            cfg["api_key"] = "second"

        with patch.object(self.settings, "_check_samples", rotate_during_validation):
            self.assertTrue((await self.save(payload))["conflict"])
        self.assertEqual(self.config.writes, 0)
        self.assertEqual(len(self.config["voice_presets"]), 1)
        cfg["api_key"] = "first"
        self.assertTrue((await self.save(payload))["saved"])
        self.assertNotIn("host_revision", self.config["voice_presets"][-1])
        cfg["api_key"] = "second"
        renamed = self.payload()
        renamed["voice_presets"][-1]["name"] = "已保存的声音"
        self.assertTrue((await self.save(renamed))["saved"])
        self.assertEqual(self.config["voice_presets"][-1]["voice_id"], "private-A")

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
            cancel = MagicMock()
            e._btts_reply.voice.on_revoke = cancel
        with patch.object(self.plans, "_select", wraps=self.plans._select) as select:
            self.assertTrue(self.settings.set_enabled(False))
            self.assertTrue(self.settings.set_enabled(True))
            select.assert_not_called()
        cancel.assert_called_once_with()
        async with self.plans.voice_scope(e):
            self.assertFalse(self.plans.voice_enabled())
            self.assertFalse(self.plans.still_allowed(e))
        async with self.plans.voice_scope(event()):
            self.assertTrue(self.plans.voice_enabled())

    async def test_switching_smart_tier_preserves_exact_probability(self):
        for smart in (True, False):
            payload = self.payload()
            payload["voice_plans"][0]["settings"].update(
                enable_smart_judge=smart, threshold=1, enable_advanced_tts=False, voice_language="跟随正文"
            )
            self.assertTrue((await self.save(payload))["saved"])
        async with self.plans.voice_scope(event()):
            self.assertEqual(self.plans.get_speak_probability(), 37)
            self.assertEqual(self.plans.get_speak_tendency(), 1)
            self.assertFalse(self.plans.get_enable_smart_judge())
            self.assertFalse(self.plans.get_enable_advanced_tts())
            self.assertEqual(self.plans.get_target_language(), "跟随正文")

    async def status_after_group_voice(self, *, interval=0, **changes):
        payload = self.payload()
        settings = payload["voice_plans"][0]["settings"]
        settings.update(changes)
        settings["group_cooldown"] = interval
        self.assertTrue((await self.save(payload))["saved"])
        rhythm = ConversationRhythm(plans=self.plans, sessions=self.sessions)
        sender = event(sender="18")
        async with self.plans.voice_scope(sender):
            self.assertTrue(rhythm.try_start_synthesis(sender))
        commands = Commands(config=self.config, plans=self.plans, settings=self.settings,
                            sessions=MagicMock(), rhythm=rhythm)
        e = event()
        e.plain_result = str
        result, = [msg async for msg in commands.btts_status(e)]
        return result

    async def test_status_matches_plan_output_and_smart_tiers(self):
        for mode, label in (
            ("text_then_voice", "文字在前"),
            ("voice_then_text", "语音在前"),
            ("text_async_voice", "独立发送"),
            ("voice_only", "仅发语音"),
        ):
            for tendency, (tier, scene) in defaults.SPEAK_TENDENCY_TIERS.items():
                with self.subTest(mode=mode, tendency=tendency):
                    status = await self.status_after_group_voice(
                        output_mode=mode, enable_smart_judge=True, threshold=tendency
                    )
                    self.assertIn(f"方案输出：{label}", status)
                    self.assertIn(f"发声策略：智能判断 · {tier}（{scene}）", status)
                    self.assertIn("群聊合成间隔：不限", status)

    async def test_status_explains_probability_and_active_group_interval(self):
        for probability, meaning in (
            (0, "只发文字，不合成"),
            (37, "抽中才尝试合成"),
            (100, "有可用台词就尝试合成"),
        ):
            with self.subTest(probability=probability):
                status = await self.status_after_group_voice(
                    enable_smart_judge=False, speak_probability=probability, interval=60
                )
                self.assertIn(f"发声策略：按概率 · {probability}%（先生成正文和台词，不评分。{meaning}）", status)
                self.assertIn("群聊合成间隔：60 秒（本群暂缓发声）", status)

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
        await self.edit_plan(status="disabled")
        self.assertIn("未匹配方案", await invoke(commands.btts_status))
        self.assertIn("全局语音：开启", await invoke(commands.btts_status))

    async def test_draft_never_intercepts_existing_plan_and_requires_valid_activation(self):
        payload = self.payload()
        draft = dict(payload["voice_plans"][0], plan_id="new", name="新方案", status="draft")
        payload["voice_plans"].insert(0, draft)
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.plans._plan_voice("p", event())["_plan_id"], "main")
        for change in (dict(status="bad"), dict(status=None), dict(preset_id=""), dict(rule_id=""),
                       dict(all_sessions=False), dict(plan_id="main")):
            attempt = self.payload()
            attempt["voice_plans"][0].update(dict(status="enabled"), **change)
            self.assertEqual((await self.save(attempt))["code"], 400)
        for change in (dict(voice_id=""), dict(active_custom_tts_id="absent"),
                       dict(active_custom_tts_id="", tts_provider_id="offline")):
            attempt = self.payload()
            attempt["voice_plans"][0].update(status="enabled")
            attempt["voice_presets"][0].update(change)
            self.assertEqual((await self.save(attempt))["code"], 400)
        stale = self.payload()
        del stale["config_version"]
        self.assertIn("刷新", (await self.save(stale))["error"])
        self.assertEqual(self.config.writes, 1)
        await self.edit_plan(status="enabled")
        self.assertEqual(self.plans._plan_voice("p", event())["_plan_id"], "new")
        await self.edit_plan(preset_id="")
        self.assertFalse(self.plans._plan_voice("p", event())["_enabled"])

    async def test_duplicate_ids_rejected_on_load_and_save(self):
        for key in ("voice_presets", "voice_plans", "voice_rules", "custom_tts_models"):
            with self.subTest(key=key):
                payload = self.payload()
                payload[key].append(deepcopy(payload[key][0]))
                self.assertEqual((await self.save(payload))["code"], 400)
                cfg = fixture()
                cfg[key].append(deepcopy(cfg[key][0]))
                with self.assertRaises(ValueError):
                    validate_config(cfg)
        self.assertEqual(self.config.writes, 0)

    async def test_host_model_change_does_not_block_unrelated_saves_or_allow_stale_clips(self):
        host = dict(type="openai_tts_api", id="host", model=defaults.COSYVOICE_MODEL)
        self.context.get_all_tts_providers = lambda: [NS(provider_config=host)]
        sample = "b" * 32
        self.settings.library.sample_ids = MagicMock(return_value={sample})
        payload = self.payload()
        payload["voice_presets"].append(dict(
            id="clip", name="托管录音", tts_provider_id="host", active_custom_tts_id="",
            voice_id="", sample_id=sample, sample_text="晚安",
        ))
        self.assertTrue((await self.save(payload))["saved"])
        original = deepcopy(self.config["voice_presets"][1])
        self.settings.library.sample_ids.reset_mock()
        host["model"] = "tts-1"

        # Even an unused recording used to block turning off the direct plan.
        await self.edit_plan(status="disabled")
        self.assertEqual(self.config["voice_plans"][0]["status"], "disabled")
        self.assertEqual(self.config["voice_presets"][1], original)
        await self.edit_plan(status="enabled")
        self.settings.library.sample_ids.assert_not_called()
        for change in ("bind", "new", "replace", "edit"):
            with self.subTest(change=change):
                payload = self.payload()
                voice = payload["voice_presets"][1]
                if change == "bind":
                    payload["voice_plans"][0]["preset_id"] = "clip"
                elif change == "new":
                    payload["voice_presets"].append(dict(voice, id="new", name="新声音"))
                elif change == "replace":
                    voice["sample_id"] = "a" * 32
                else:
                    voice["sample_text"] = "新原文"
                self.assertIn("云端音色", (await self.save(payload))["error"])

        host["model"] = defaults.COSYVOICE_MODEL
        await self.edit_plan(preset_id="clip")
        self.assertTrue(self.plans._plan_voice("default", event())["_enabled"])
        host["model"] = "tts-1"
        self.assertFalse(self.plans._plan_voice("default", event())["_enabled"])
        await self.edit_plan(status="disabled")
        payload = self.payload()
        payload["voice_plans"][0]["status"] = "enabled"
        self.assertIn("云端音色", (await self.save(payload))["error"])
        self.assertEqual(self.config["voice_presets"][1], original)
        host["model"] = defaults.COSYVOICE_MODEL
        self.assertTrue((await self.save(payload))["saved"])
        self.assertEqual(self.plans._plan_voice("default", event())["sample_id"], sample)

    async def test_activation_and_new_bindings_share_one_library_read(self):
        self.config["custom_tts_models"][0]["protocol"] = "fish_audio"
        self.row.update(status="draft")
        ids = ["a" * 32, "b" * 32]
        self.settings.library.sample_ids = MagicMock(return_value=set(ids))
        payload = self.payload()
        first = payload["voice_presets"][0]
        first.update(voice_id="", sample_id=ids[0], sample_text="原文")
        payload["voice_presets"].append(dict(first, id="two", sample_id=ids[1]))
        payload["voice_plans"][0].update(status="enabled")
        self.assertTrue((await self.save(payload))["saved"])
        self.settings.library.sample_ids.assert_called_once_with()

    async def test_activation_rechecks_missing_recording_even_on_existing_voice(self):
        self.config["custom_tts_models"][0]["protocol"] = "fish_audio"
        self.config["voice_presets"][0].update(voice_id="", sample_id="a" * 32, sample_text="原文")
        self.row.update(status="draft")
        self.settings.library.sample_ids = set
        self.assertTrue((await self.save(self.payload()))["saved"])
        attempt = self.payload()
        attempt["voice_plans"][0].update(status="enabled")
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
            await self.edit_plan(status="disabled")
            await self.edit_plan(status="enabled")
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
        self.settings.library.execute = lambda _, **kwargs: {"items": []}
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
        await self.edit_plan(status="disabled")
        await self.edit_plan(status="enabled")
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
