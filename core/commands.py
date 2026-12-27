"""Administrator commands. Registration remains in main.py."""

from __future__ import annotations

import math

from astrbot.api import AstrBotConfig
from astrbot.api.event import AstrMessageEvent

from ..defaults import (
    PLUGIN_DISPLAY_NAME,
    PLUGIN_VERSION,
    SAME_LANG_ALIASES,
    SAME_LANG_LABEL,
    SAVE_FAILED,
)
from .plans import VoicePlans
from .platforms import (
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
from .validation import snap_tendency, speech_probability


class Commands:
    def __init__(
        self,
        *,
        config: AstrBotConfig,
        plans: VoicePlans,
        rhythm: ConversationRhythm,
        sessions: SessionDirectory,
        settings: Settings,
    ):
        self.config = config
        self.plans = plans
        self.rhythm = rhythm
        self.sessions = sessions
        self.settings = settings

    async def btts_status(self, event: AstrMessageEvent):
        """查看当前语音插件状态、说话倾向与群冷却"""
        async with self.plans.voice_scope(event):
            result = await self._btts_status_scoped(event)
        yield result

    @staticmethod
    def _platform_status_lines(event: AstrMessageEvent) -> list[str]:
        ok, reason, caps = check_delivery_allowed(event)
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
            else f"按概率触发（{prob}%）"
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
        platform_lines = "\n".join(self._platform_status_lines(event))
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
