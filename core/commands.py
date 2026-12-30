"""Administrator commands. Registration remains in main.py."""

from __future__ import annotations

from astrbot.api import AstrBotConfig
from astrbot.api.event import AstrMessageEvent

from ..defaults import (
    PLUGIN_DISPLAY_NAME,
    PLUGIN_VERSION,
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
        """查看语音状态、发声策略和群聊合成间隔"""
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
        status = "开启" if self.config.get("enable", True) else "关闭"
        header = (
            f"【{PLUGIN_DISPLAY_NAME} v{PLUGIN_VERSION}】\n"
            f"全局语音：{status}（所有人格和会话）\n"
            f"当前人格：{self.plans.voice['_persona_id']}\n"
            f"当前方案：{self.plans.voice['_source']}"
        )
        if not self.plans.voice.get("_enabled"):
            caps = inspect_event_platform(event)
            return event.plain_result(
                f"{header}\n平台：{caps.label}\n"
                "当前只发文字。\n"
                f"{self.rhythm.delivery_summary()}"
            )
        lang = self.plans.get_target_language()
        if self.plans.get_enable_smart_judge():
            tier, scene = self.plans.get_tendency_tier(self.plans.get_speak_tendency())
            mode_text = f"智能判断 · {tier}（{scene}）"
        else:
            prob = self.plans.get_speak_probability()
            hint = {0: "只发文字，不合成", 100: "有可用台词就尝试合成"}.get(prob, "抽中才尝试合成")
            mode_text = f"按概率 · {prob}%（先生成正文和台词，不评分。{hint}）"
        adv_on = self.plans.get_enable_advanced_tts()
        pid = self.plans.voice.get("tts_provider_id", "") or "未选择语音服务"
        if self.plans.uses_direct_model():
            model = self.plans.get_active_custom_tts_model()
            pid = model["name"] if model else "自定义模型已失效"
        out_text = {
            "text_then_voice": "文字在前（等语音合成后，先发文字，再发语音）",
            "voice_then_text": "语音在前（等语音合成后，先发语音，再发文字）",
            "text_async_voice": "独立发送（文字和语音互不等待，谁先准备好就先发谁）",
            "voice_only": "仅发语音（失败时自动回退到文字）",
        }[self.plans.get_output_mode()]
        seconds = self.plans.get_group_cooldown()
        interval = f"{seconds} 秒" if seconds else "不限"
        if seconds and self.rhythm.is_group_in_cooldown(event):
            interval += "（本群暂缓发声）"
        platform_lines = "\n".join(self._platform_status_lines(event))
        return event.plain_result(
            f"{header}\n{platform_lines}\n"
            f"方案输出：{out_text}\n"
            f"发声策略：{mode_text}\n"
            f"群聊合成间隔：{interval}\n"
            f"{self.rhythm.delivery_summary()}\n"
            f"语音模式：{'工具模式' if adv_on else '简单模式'}\n"
            f"语音语言：{lang}\n"
            f"语音服务：{pid}"
        )

    async def btts_global(self, event: AstrMessageEvent, switch: str = ""):
        """Only the global switch is writable from chat."""
        choice = switch.strip().lower()
        if choice not in ("on", "off"):
            yield event.plain_result("用法为 /btts global on 或 /btts global off，影响所有人格和会话。")
            return
        self.sessions.record_session_from_event(event)
        enabled = choice == "on"
        if not self.settings.set_enabled(enabled):
            yield event.plain_result(SAVE_FAILED)
            return
        yield event.plain_result(f"已{'开启' if enabled else '关闭'}全局语音回复，影响所有人格和会话。")
