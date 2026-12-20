"""Administrator commands. Registration remains in main.py."""

from __future__ import annotations

import asyncio
import math
import re
import time

from astrbot.api import AstrBotConfig
from astrbot.api.event import AstrMessageEvent
from astrbot.api.message_components import Record

from ..defaults import (
    AFTER_SENT_DELETE_DELAY_SEC,
    CACHE_DELETE_DELAY_SEC,
    MAX_UMO_LIST_ITEMS,
    PLUGIN_DISPLAY_NAME,
    PLUGIN_VERSION,
    SAME_LANG_ALIASES,
    SAME_LANG_LABEL,
    SAVE_FAILED,
    TTS_TIMEOUT_SEC,
    VALID_TENDENCY_LEVELS,
)
from .catalog import ProviderCatalog
from .errors import preview_error
from .files import AudioFiles
from .plans import VoicePlans
from .rhythm import ConversationRhythm
from .sessions import SessionDirectory
from .settings import Settings
from .synthesis import Synthesizer
from .validation import (
    snap_tendency,
)


class Commands:
    def __init__(
        self,
        *,
        config: AstrBotConfig,
        catalog: ProviderCatalog,
        files: AudioFiles,
        plans: VoicePlans,
        rhythm: ConversationRhythm,
        sessions: SessionDirectory,
        settings: Settings,
        synthesis: Synthesizer,
    ):
        self.config = config
        self.catalog = catalog
        self.files = files
        self.plans = plans
        self.rhythm = rhythm
        self.sessions = sessions
        self.settings = settings
        self.synthesis = synthesis

    async def btts_status(self, event: AstrMessageEvent):
        """查看当前语音插件状态、说话倾向与会话节奏"""
        async with self.plans.voice_scope(event):
            result = await self._btts_status_scoped(event)
        yield result

    async def _btts_status_scoped(self, event):
        self.sessions.record_session_from_event(event)
        status = "开启" if self.plans.voice_enabled() else "关闭"
        if not self.plans.is_event_allowed(event):
            status = "会话被黑白名单限制"
        if self.plans.voice.get("_muted"):
            return event.plain_result(
                f"【{PLUGIN_DISPLAY_NAME} v{PLUGIN_VERSION}】\n"
                f"人格：{self.plans.voice['_persona_id']}（{self.plans.voice['_source']}）\n"
                "此方案仅发文字，不再继续匹配其他方案。"
            )
        lang = self.plans.get_target_language()
        smart_on = self.plans.get_enable_smart_judge()
        tendency = self.plans.get_speak_tendency()
        prob = self.plans.get_speak_probability()
        tier_label, _ = self.plans.get_tendency_tier(tendency)
        adv_on = self.plans.get_enable_advanced_tts()
        custom_m = self.plans.get_active_custom_tts_model() if self.plans.uses_direct_model() else None
        mode_text = (
            f"智能判断开启（{tendency} · {tier_label}）"
            if smart_on
            else (f"纯概率触发（{prob}%）" if prob > 0 else "纯概率触发（0% · 应邀）")
        )
        pid = self.plans.voice.get("tts_provider_id", "") or "未选择供应商"
        if self.plans.uses_direct_model():
            pid = custom_m["name"] if custom_m else "自定义模型已失效"
        out_map = {
            "voice_then_text": "语音在前 + 文字",
            "text_then_voice": "文字在前 + 语音",
            "voice_only": "仅发语音",
        }
        out_text = out_map.get(self.plans.get_output_mode(), "语音在前 + 文字")
        rkey = self.rhythm.get_rhythm_key(event)
        rstate = self.rhythm.session_rhythm.get(rkey, {})
        now_m = time.monotonic()
        rhythm_tags = []
        if int(rstate.get("mute_turns") or 0) > 0 and now_m < float(rstate.get("mute_until") or 0.0):
            rhythm_tags.append(f"临时静音中(余{rstate['mute_turns']}轮)")
        if (
            smart_on
            and 0 < tendency < 100
            and int(rstate.get("boost_turns") or 0) > 0
            and now_m < float(rstate.get("boost_until") or 0.0)
        ):
            rhythm_tags.append(f"活跃加分中(余{rstate['boost_turns']}轮)")
        if self.rhythm.is_group_in_cooldown(event):
            rhythm_tags.append("群聊冷却中")
        if any(self.settings.legacy_lists().values()):
            rhythm_tags.append("旧会话名单待确认，请打开插件设置")
        rhythm_str = " | ".join(rhythm_tags) if rhythm_tags else "常规"
        return event.plain_result(
            f"【{PLUGIN_DISPLAY_NAME} v{PLUGIN_VERSION}】\n"
            f"人格：{self.plans.voice['_persona_id']}（{self.plans.voice['_source']}）\n"
            f"状态：{status}（{out_text}）\n"
            f"触发策略：{mode_text}\n"
            f"会话节奏：{rhythm_str}\n"
            f"语音模式：{'工具调用' if adv_on else '简单模式'}\n"
            f"语音语言：{lang}\n"
            f"TTS 模型：{pid}\n"
            f"用户白名单：{'开启' if self.plans.get_enable_whitelist() else '关闭'}（{len(self.plans.get_whitelist_users())}人） | "
            f"用户黑名单：{'开启' if self.plans.get_enable_blacklist() else '关闭'}（{len(self.plans.get_blacklist_users())}人）"
        )

    async def btts_on(self, event: AstrMessageEvent):
        """开启语音回复"""
        self.sessions.record_session_from_event(event)
        if not self.settings.command_update(self.config, enable=True):
            yield event.plain_result(SAVE_FAILED)
            return
        yield event.plain_result(f"已开启{PLUGIN_DISPLAY_NAME}。")

    async def btts_off(self, event: AstrMessageEvent):
        """关闭语音回复"""
        self.sessions.record_session_from_event(event)
        if not self.settings.command_update(self.config, enable=False):
            yield event.plain_result(SAVE_FAILED)
            return
        yield event.plain_result(f"已关闭{PLUGIN_DISPLAY_NAME}。")

    async def btts_say(self, event: AstrMessageEvent, text: str = ""):
        """绕过对话模型直接合成一条测试语音：/btts say <台词>"""
        async with self.plans.voice_scope(event):
            result, path = await self._btts_say_scoped(event, text)
        yield result
        if path:
            self.files.schedule_cache_cleanup(path, delay=AFTER_SENT_DELETE_DELAY_SEC)

    async def _btts_say_scoped(self, event, text):
        self.sessions.record_session_from_event(event)
        if not self.plans.voice_enabled() or not self.plans.is_event_allowed(event):
            return event.plain_result("插件、当前方案或会话已关闭语音。"), None
        speech_text = str(text or "").strip()
        if not speech_text:
            return event.plain_result("请提供测试台词，例如：/btts say 你好呀，这是一条测试语音"), None
        try:
            custom_model = (
                self.plans.get_active_custom_tts_model() if self.plans.uses_direct_model() else None
            )
            if custom_model:
                async with self.synthesis.speech_slot(TTS_TIMEOUT_SEC, event) as remaining:
                    audio_path = await asyncio.wait_for(
                        self.synthesis.synthesize_with_custom_tts(custom_model, speech_text),
                        timeout=remaining,
                    )
            else:
                tts_provider = self.catalog.connected_provider(self.plans.voice.get("tts_provider_id"))
                if not tts_provider:
                    return event.plain_result("未找到可用的 TTS 供应商，请在后台或声音设置中配置。"), None
                async with self.synthesis.speech_slot(TTS_TIMEOUT_SEC, event) as remaining:
                    audio_path = await asyncio.wait_for(
                        self.synthesis.provider_audio(tts_provider, speech_text),
                        timeout=remaining,
                    )
            if not audio_path:
                return event.plain_result("TTS 合成返回空音频路径。"), None
            self.files.schedule_cache_cleanup(audio_path, delay=CACHE_DELETE_DELAY_SEC)
            if not self.plans.still_allowed(event):
                return event.plain_result("语音权限已变更，本次不发送。"), None
            return event.chain_result([Record.fromFileSystem(audio_path)]), audio_path
        except Exception as e:
            return event.plain_result(f"测试语音合成失败。{preview_error(e).replace('试听', '合成')}"), None

    async def _command_voice(self, event):
        row = self.plans.match_plan(await self.plans.selected_persona(event), event)
        if row and isinstance(row.get("settings"), dict):
            return f"方案「{row['name']}」", row["settings"]
        return None

    async def btts_lang(self, event: AstrMessageEvent, language: str = ""):
        """切换当前方案语音语言：/btts lang <语言|跟随正文>"""
        self.sessions.record_session_from_event(event)
        dest = await self._command_voice(event)
        if dest is None:
            yield event.plain_result("当前会话没有匹配的方案，请先在设置页添加。")
            return
        label, settings = dest
        v = str(language or "").strip()
        if not v:
            yield event.plain_result("请指定语言，例如：/btts lang 日语 或 /btts lang 跟随正文")
            return
        lang = SAME_LANG_LABEL if v.lower() in SAME_LANG_ALIASES or v in SAME_LANG_ALIASES else v[:64]
        if not self.settings.command_update(settings, voice_language=lang):
            yield event.plain_result(SAVE_FAILED)
            return
        yield event.plain_result(f"{label}语音语言已切换为：{settings['voice_language']}")

    async def btts_smart(self, event: AstrMessageEvent, switch: str = ""):
        """开关智能判断模式：/btts smart <on|off>"""
        self.sessions.record_session_from_event(event)
        dest = await self._command_voice(event)
        if dest is None:
            yield event.plain_result("当前会话没有匹配的方案，请先在设置页添加。")
            return
        label, settings = dest
        v = str(switch or "").strip().lower()
        if v in ("off", "false", "0", "prob", "probability", "关", "关闭", "概率"):
            if not self.settings.command_update(settings, enable_smart_judge=False):
                yield event.plain_result(SAVE_FAILED)
                return
            prob_val = settings.get("speak_probability", settings.get("speak_tendency", 50))
            yield event.plain_result(f"{label}已关闭智能判断，当前按纯概率触发（{prob_val}%）。")
            return
        if v in ("on", "true", "1", "smart", "decision", "ai", "开", "开启", "智能", "判断"):
            if not self.settings.command_update(settings, enable_smart_judge=True):
                yield event.plain_result(SAVE_FAILED)
                return
            t = settings.get("speak_tendency", 50)
            tier_label, _ = self.plans.get_tendency_tier(t)
            yield event.plain_result(f"{label}已开启智能判断（当前说话倾向：{t} · {tier_label}）。")
            return
        yield event.plain_result(
            "请指定开关：/btts smart on（开启智能判断）或 /btts smart off（关闭，改走纯概率）"
        )

    async def btts_tendency(self, event: AstrMessageEvent, level: str = ""):
        """设置当前方案说话倾向档位（0/25/50/75/100）：/btts tendency <档位>"""
        self.sessions.record_session_from_event(event)
        dest = await self._command_voice(event)
        if dest is None:
            yield event.plain_result("当前会话没有匹配的方案，请先在设置页添加。")
            return
        label, settings = dest
        smart_mode = settings.get("enable_smart_judge", True)
        try:
            raw = float(str(level or "").strip())
            if not math.isfinite(raw):
                raise ValueError
            if 0.0 < raw <= 1.0 and "." in str(level):
                raw *= 100.0
            if smart_mode:
                val = snap_tendency(raw, -1)
                if val not in VALID_TENDENCY_LEVELS:
                    raise ValueError
            else:
                val = int(round(raw))
                if not 0 <= val <= 100:
                    raise ValueError
        except Exception:
            if smart_mode:
                yield event.plain_result(
                    "智能判断模式下请输入固定档位 0 / 25 / 50 / 75 / 100，例如：/btts tendency 50"
                )
            else:
                yield event.plain_result("按概率模式下请输入 0 到 100 的整数，例如：/btts tendency 35")
            return
        if smart_mode:
            if not self.settings.command_update(settings, speak_tendency=val):
                yield event.plain_result(SAVE_FAILED)
                return
            tier_label, _ = self.plans.get_tendency_tier(val)
            yield event.plain_result(f"{label}说话倾向已更新为：{val}（智能判断：{tier_label}）")
        else:
            if not self.settings.command_update(settings, speak_probability=val):
                yield event.plain_result(SAVE_FAILED)
                return
            yield event.plain_result(f"{label}触发概率已更新为：{val}%（纯概率触发）")

    async def btts_adv(self, event: AstrMessageEvent, switch: str = ""):
        """工具调用与简单模式切换：/btts adv <on|off>"""
        self.sessions.record_session_from_event(event)
        dest = await self._command_voice(event)
        if dest is None:
            yield event.plain_result("当前会话没有匹配的方案，请先在设置页添加。")
            return
        label, settings = dest
        v = str(switch or "").strip().lower()
        if v in ("on", "true", "1", "开", "开启"):
            if not self.settings.command_update(settings, enable_advanced_tts=True):
                yield event.plain_result(SAVE_FAILED)
                return
            yield event.plain_result(f"{label}已切换到工具调用模式。")
            return
        if v in ("off", "false", "0", "关", "关闭"):
            if not self.settings.command_update(settings, enable_advanced_tts=False):
                yield event.plain_result(SAVE_FAILED)
                return
            yield event.plain_result(f"{label}已切换到简单模式。")
            return
        yield event.plain_result("请指定开关：/btts adv on 或 /btts adv off")

    async def btts_allow(self, event: AstrMessageEvent, qq_id: str = ""):
        """将指定用户 QQ 号加入语音白名单并开启白名单"""
        self.sessions.record_session_from_event(event)
        uid = str(qq_id or "").strip()
        if not uid:
            yield event.plain_result("请指定用户 QQ 号，例如：/btts allow 123456789")
            return
        if not re.fullmatch(r"\d{1,20}", uid):
            yield event.plain_result("QQ 号必须为纯数字，例如：/btts allow 123456789")
            return
        wl = self.plans.get_whitelist_users()
        if uid not in wl:
            if len(wl) >= MAX_UMO_LIST_ITEMS:
                yield event.plain_result("名单已有 500 人，请先在设置页移除不再需要的用户。")
                return
            wl.append(uid)
        bl = [x for x in self.plans.get_blacklist_users() if x != uid]
        if not self.settings.command_update(
            self.config, enable_whitelist=True, whitelist_users=wl, blacklist_users=bl
        ):
            yield event.plain_result(SAVE_FAILED)
            return
        yield event.plain_result(f"已将用户 {uid} 加入白名单并开启白名单。")

    async def btts_ban(self, event: AstrMessageEvent, qq_id: str = ""):
        """将指定用户 QQ 号加入语音黑名单并开启黑名单"""
        self.sessions.record_session_from_event(event)
        uid = str(qq_id or "").strip()
        if not uid:
            yield event.plain_result("请指定用户 QQ 号，例如：/btts ban 123456789")
            return
        if not re.fullmatch(r"\d{1,20}", uid):
            yield event.plain_result("QQ 号必须为纯数字，例如：/btts ban 123456789")
            return
        bl = self.plans.get_blacklist_users()
        if uid not in bl:
            if len(bl) >= MAX_UMO_LIST_ITEMS:
                yield event.plain_result("名单已有 500 人，请先在设置页移除不再需要的用户。")
                return
            bl.append(uid)
        if not self.settings.command_update(self.config, enable_blacklist=True, blacklist_users=bl):
            yield event.plain_result(SAVE_FAILED)
            return
        yield event.plain_result(f"已将用户 {uid} 加入黑名单并开启黑名单。")
