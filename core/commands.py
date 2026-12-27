"""Administrator commands. Registration remains in main.py."""

from __future__ import annotations

import asyncio
import math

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
)
from .catalog import ProviderCatalog
from .errors import preview_error
from .files import AudioFiles
from .outbound import rejected
from .plans import VoicePlans
from .platforms import (
    build_voice_record,
    check_delivery_allowed,
    has_ffmpeg,
    has_silk_encoder,
    inspect_event_platform,
    needs_ffmpeg,
    needs_silk,
    send_record,
)
from .rhythm import ConversationRhythm
from .sessions import SessionDirectory
from .settings import Settings
from .synthesis import Synthesizer
from .turn import reply_state
from .validation import snap_tendency, speech_probability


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
        """查看当前语音插件状态、说话倾向与群冷却"""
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
        mode_text = (
            f"智能判断开启（{tendency} · {tier_label}）"
            if smart_on
            else (f"按概率触发（{prob}%）" if prob > 0 else "按概率触发（0% · 应邀）")
        )
        pid = self.plans.voice.get("tts_provider_id", "") or "未选择语音服务"
        if self.plans.uses_direct_model():
            model = self.plans.get_active_custom_tts_model()
            pid = model["name"] if model else "自定义模型已失效"
        out_map = {
            "voice_then_text": "语音在前 + 文字",
            "text_async_voice": "正文不等语音",
            "text_then_voice": "文字在前 + 语音",
            "voice_only": "仅发语音",
        }
        output_mode = self.plans.get_output_mode()
        out_text = out_map.get(output_mode, "文字在前 + 语音")
        cooldown = "冷却中" if self.rhythm.is_group_in_cooldown(event) else "未冷却"
        platform_lines = "\n".join(self._platform_status_lines(event, output_mode))
        return event.plain_result(
            f"【{PLUGIN_DISPLAY_NAME} v{PLUGIN_VERSION}】\n"
            f"{platform_lines}\n"
            f"人格：{self.plans.voice['_persona_id']}（{self.plans.voice['_source']}）\n"
            f"状态：{status}（{out_text}）\n"
            f"发声策略：{mode_text}\n"
            f"群聊冷却：{cooldown}\n"
            f"{self.rhythm.delivery_summary()}\n"
            f"语音模式：{'工具模式' if adv_on else '简单模式'}\n"
            f"语音语言：{lang}\n"
            f"语音服务：{pid}"
        )

    def _toggle(self, event, enable):
        self.sessions.record_session_from_event(event)
        if not self.settings.command_update(self.config, enable=enable):
            return event.plain_result(SAVE_FAILED)
        return event.plain_result(f"已{'开启' if enable else '关闭'}{PLUGIN_DISPLAY_NAME}。")

    async def btts_on(self, event: AstrMessageEvent):
        yield self._toggle(event, True)

    async def btts_off(self, event: AstrMessageEvent):
        yield self._toggle(event, False)

    async def btts_say(self, event: AstrMessageEvent, text: str = ""):
        """绕过对话模型直接合成一条测试语音：/btts say <台词>"""
        async with self.plans.voice_scope(event):
            result, path = await self._btts_say_scoped(event, text)
        if path:
            caps = inspect_event_platform(event)
            if needs_silk(caps.platform) or caps.platform == "line":
                try:
                    receipt = await asyncio.wait_for(
                        send_record(event, result.chain[0], self.files), caps.send_timeout_sec
                    )
                    if rejected(receipt):
                        raise RuntimeError("平台拒收")
                except Exception as exc:
                    if isinstance(exc, asyncio.TimeoutError) or reply_state(event).send_unknown:
                        yield event.plain_result("发送结果未知，请勿重复发送。")
                        return
                    yield event.plain_result("语音发送失败，请检查平台转码与上传日志。")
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
            async with self.synthesis.speech_slot(TTS_TIMEOUT_SEC, event) as remaining:
                if self.plans.uses_direct_model():
                    model = self.plans.get_active_custom_tts_model()
                else:
                    provider = self.catalog.connected_provider(self.plans.voice.get("tts_provider_id"))
                    model = self.synthesis.provider_model(provider) if provider else None
                if not model:
                    return event.plain_result("未找到可用的语音服务，请在后台或声音设置中配置。"), None
                audio_path = await asyncio.wait_for(
                    self.synthesis.synthesize_with_custom_tts(model, speech_text), timeout=remaining
                )
            if not audio_path:
                return event.plain_result("TTS 合成返回空音频路径。"), None
            self.files.schedule_cache_cleanup(audio_path, delay=CACHE_DELETE_DELAY_SEC)
            if not self.plans.still_allowed(event, exact=True):
                return event.plain_result("语音权限已变更，本次不发送。"), None
            return event.chain_result([build_voice_record(audio_path, speech_text)]), audio_path
        except Exception as e:
            return event.plain_result(f"测试语音合成失败。{preview_error(e).replace('试听', '合成')}"), None

    async def _edit_plan(self, event, edit, value):
        self.sessions.record_session_from_event(event)
        row = self.plans.match_plan(await self.plans.selected_persona(event), event)
        if not row or not isinstance(row.get("settings"), dict):
            return event.plain_result("当前会话没有匹配的方案，请先在设置页添加。")
        settings = row["settings"]
        try:
            changes, note = edit(settings, str(value).strip())
        except ValueError as exc:
            return event.plain_result(str(exc))
        if not self.settings.command_update(settings, **changes):
            return event.plain_result(SAVE_FAILED)
        return event.plain_result(f"方案「{row['name']}」{note}")

    async def btts_lang(self, event: AstrMessageEvent, language: str = ""):
        yield await self._edit_plan(event, _language, language)

    async def btts_smart(self, event: AstrMessageEvent, switch: str = ""):
        yield await self._edit_plan(event, _smart, switch)

    async def btts_tendency(self, event: AstrMessageEvent, level: str = ""):
        yield await self._edit_plan(event, _frequency, level)

    async def btts_adv(self, event: AstrMessageEvent, switch: str = ""):
        yield await self._edit_plan(event, _advanced, switch)


_ON = {"on", "true", "1", "开", "开启"}
_OFF = {"off", "false", "0", "关", "关闭"}


def _language(settings, value):
    if not value:
        raise ValueError("请指定语言，例如：/btts lang 日语 或 /btts lang 跟随正文")
    language = SAME_LANG_LABEL if value.lower() in SAME_LANG_ALIASES else value[:64]
    return {"voice_language": language}, f"语音语言已切换为：{language}"


def _smart(settings, value):
    switch = value.lower()
    if switch in _OFF or switch in ("prob", "probability", "概率"):
        prob = speech_probability(settings)
        return {"enable_smart_judge": False}, f"已关闭智能判断，当前按概率触发（{prob}%）。"
    if switch in _ON or switch in ("smart", "decision", "ai", "智能", "判断"):
        tier = snap_tendency(settings.get("speak_tendency"))
        label, _ = VoicePlans.get_tendency_tier(tier)
        return {"enable_smart_judge": True}, f"已开启智能判断（当前说话倾向：{tier} · {label}）。"
    raise ValueError("用法：/btts smart on（智能判断）或 /btts smart off（按概率触发）")


def _frequency(settings, value):
    smart = settings.get("enable_smart_judge", True)
    try:
        raw = float(value)
        if not math.isfinite(raw) or not 0 <= raw <= 100:
            raise ValueError
        if 0 < raw <= 1 and "." in value:
            raw *= 100
    except ValueError:
        if smart:
            raise ValueError("智能判断模式下请输入固定档位 0 / 25 / 50 / 75 / 100，例如：/btts tendency 50") from None
        raise ValueError("按概率模式下请输入 0 到 100 的整数，例如：/btts tendency 35") from None
    if smart:
        tier = snap_tendency(raw)
        label, _ = VoicePlans.get_tendency_tier(tier)
        # Keep the old probability when a legacy plan used a single shared field.
        changes = {"speak_tendency": tier, "speak_probability": speech_probability(settings)}
        return changes, f"说话倾向已更新为：{tier}（智能判断：{label}）"
    probability = round(raw)
    return {"speak_probability": probability}, f"触发概率已更新为：{probability}%（按概率触发）"


def _advanced(settings, value):
    if value.lower() in _ON:
        return {"enable_advanced_tts": True}, "已切换到工具模式。"
    if value.lower() in _OFF:
        return {"enable_advanced_tts": False}, "已切换到简单模式。"
    raise ValueError("请指定开关：/btts adv on 或 /btts adv off")
