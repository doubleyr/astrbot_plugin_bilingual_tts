"""Administrator commands. Registration remains in main.py."""

from __future__ import annotations

import asyncio
import math
import time

from astrbot.api import AstrBotConfig
from astrbot.api.event import AstrMessageEvent

from ..defaults import (
    AFTER_SENT_DELETE_DELAY_SEC,
    CACHE_DELETE_DELAY_SEC,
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
from .platforms import (
    send_record,
    build_voice_record,
    check_delivery_allowed,
    has_ffmpeg,
    has_silk_encoder,
    inspect_event_platform,
    needs_ffmpeg,
    needs_silk,
)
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

    @staticmethod
    def _platform_status_lines(event: AstrMessageEvent, output_mode: str) -> list[str]:
        ok, reason, caps = check_delivery_allowed(event, output_mode)
        scene_labels = {
            "qq_group": "群聊",
            "qq_c2c": "私聊",
            "qq_guild": "频道",
            "qq_guild_dm": "频道私信",
            "passive_xml": "被动回复",
            "active": "主动发送",
            "webhook": "Webhook",
            "fixed_webhook": "固定推送地址",
        }
        scene_note = f"（{scene_labels[caps.scene]}）" if caps.scene in scene_labels else ""
        lines = [f"平台：{caps.label}{scene_note}"]
        if not ok:
            lines.append(f"平台提示：{reason}")
        else:
            if needs_silk(caps.platform) and not has_silk_encoder():
                lines.append("环境提示：缺少 silk-python (pysilk)，QQ 官方机器人语音转码可能失败。")
            if needs_ffmpeg(caps.platform) and not has_ffmpeg():
                lines.append("环境提示：未检测到 ffmpeg，当前平台音频转码可能失败。")
        return lines

    async def _btts_status_scoped(self, event):
        self.sessions.record_session_from_event(event)
        status = "开启" if self.plans.voice_enabled() else "关闭"
        if not self.plans.voice.get("_enabled"):
            caps = inspect_event_platform(event)
            return event.plain_result(
                f"【{PLUGIN_DISPLAY_NAME} v{PLUGIN_VERSION}】\n"
                f"平台：{caps.label}\n"
                f"人格：{self.plans.voice['_persona_id']}（{self.plans.voice['_source']}）\n"
                "当前只发文字。\n"
                f"{self.rhythm.delivery_summary()}"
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
            else (f"按概率触发（{prob}%）" if prob > 0 else "按概率触发（0% · 应邀）")
        )
        pid = self.plans.voice.get("tts_provider_id", "") or "未选择语音服务"
        if self.plans.uses_direct_model():
            pid = custom_m["name"] if custom_m else "自定义模型已失效"
        out_map = {
            "voice_then_text": "语音在前 + 文字",
            "text_async_voice": "正文不等语音",
            "text_then_voice": "文字在前 + 语音",
            "voice_only": "仅发语音",
        }
        output_mode = self.plans.get_output_mode()
        out_text = out_map.get(output_mode, "文字在前 + 语音")
        rkey = self.rhythm.get_rhythm_key(event)
        rstate = self.rhythm.session_rhythm.get(rkey, {})
        now_m = time.monotonic()
        rhythm_tags = []
        if (
            smart_on
            and 0 < tendency < 100
            and int(rstate.get("boost_turns") or 0) > 0
            and now_m < float(rstate.get("boost_until") or 0.0)
        ):
            rhythm_tags.append(f"活跃加分中(余{rstate['boost_turns']}轮)")
        if self.rhythm.is_group_in_cooldown(event):
            rhythm_tags.append("群聊冷却中")
        rhythm_str = " | ".join(rhythm_tags) if rhythm_tags else "常规"
        platform_lines = "\n".join(self._platform_status_lines(event, output_mode))
        return event.plain_result(
            f"【{PLUGIN_DISPLAY_NAME} v{PLUGIN_VERSION}】\n"
            f"{platform_lines}\n"
            f"人格：{self.plans.voice['_persona_id']}（{self.plans.voice['_source']}）\n"
            f"状态：{status}（{out_text}）\n"
            f"发声策略：{mode_text}\n"
            f"会话节奏：{rhythm_str}\n"
            f"{self.rhythm.delivery_summary()}\n"
            f"语音模式：{'工具模式' if adv_on else '简单模式'}\n"
            f"语音语言：{lang}\n"
            f"语音服务：{pid}"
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
        if path:
            caps = inspect_event_platform(event)
            if needs_silk(caps.platform) or caps.platform == "line":
                try:
                    await asyncio.wait_for(send_record(event, result.chain[0], self.files), caps.send_timeout_sec)
                except asyncio.TimeoutError:
                    yield event.plain_result("发送超时，结果未知，请勿重复发送。")
                except Exception:
                    self.files.schedule_cache_cleanup(path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                    yield event.plain_result("语音发送失败，请检查平台转码与上传日志。")
                else:
                    self.files.schedule_cache_cleanup(path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                return
        yield result
        if path:
            self.files.schedule_cache_cleanup(path, delay=AFTER_SENT_DELETE_DELAY_SEC)

    async def _btts_say_scoped(self, event, text):
        self.sessions.record_session_from_event(event)
        if not self.plans.voice_enabled() or not self.plans.still_allowed(event):
            return event.plain_result("插件、当前方案或会话已关闭语音。"), None
        platform_ok, platform_reason, _ = check_delivery_allowed(event, "voice_only")
        if not platform_ok:
            return event.plain_result(f"当前会话暂不支持发送语音：{platform_reason}。"), None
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
                    return event.plain_result("未找到可用的语音服务，请在后台或声音设置中配置。"), None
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
            return event.chain_result([build_voice_record(audio_path, speech_text)]), audio_path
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
            yield event.plain_result(f"{label}已关闭智能判断，当前按概率触发（{prob_val}%）。")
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
            "用法：/btts smart on（智能判断）或 /btts smart off（按概率触发）"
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
            yield event.plain_result(f"{label}触发概率已更新为：{val}%（按概率触发）")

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
            yield event.plain_result(f"{label}已切换到工具模式。")
            return
        if v in ("off", "false", "0", "关", "关闭"):
            if not self.settings.command_update(settings, enable_advanced_tts=False):
                yield event.plain_result(SAVE_FAILED)
                return
            yield event.plain_result(f"{label}已切换到简单模式。")
            return
        yield event.plain_result("请指定开关：/btts adv on 或 /btts adv off")
