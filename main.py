"""AstrBot registration, dependency composition and lifecycle."""

from __future__ import annotations

import asyncio
from typing import Any

from astrbot.api import AstrBotConfig, logger
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.provider import LLMResponse, ProviderRequest
from astrbot.api.star import Context, Star, register

from .compat import (
    HAS_WEB_API,
)
from .core.cache import AudioCache
from .core.catalog import ProviderCatalog
from .core.cleaning import SpeechCleaner
from .core.cloning import VoiceManager
from .core.commands import Commands
from .core.delivery import ReplyDelivery
from .core.files import AudioFiles
from .core.http import Transport
from .core.library import VoiceLibrary
from .core.migration import LegacyMigration
from .core.outbound import protect_text_stream
from .core.plans import VoicePlans
from .core.platforms import check_delivery_allowed
from .core.preview import Preview
from .core.prompts import PromptBuilder
from .core.rhythm import ConversationRhythm
from .core.sessions import SessionDirectory
from .core.settings import Settings
from .core.synthesis import Synthesizer
from .core.tools import SpeechTool
from .defaults import (
    PLUGIN_DISPLAY_NAME,
    PLUGIN_NAME,
    PLUGIN_VERSION,
)


@register(
    PLUGIN_NAME,
    "Amadeus",
    "单轮双语直出、智能发声、情绪演绎、音频克隆与多音色管理；支持多平台按人格、会话或发言人分方案发声，内置 13 种 TTS 协议。",
    PLUGIN_VERSION,
)
class BetterTTSPlugin(Star):
    def __init__(self, context: Context, config: AstrBotConfig):
        super().__init__(context)
        self.config = config
        self._bg_tasks: set[asyncio.Task[Any]] = set()
        self.files = AudioFiles(config=self.config)
        self.cache = AudioCache()
        self.catalog = ProviderCatalog(context=self.context)
        self.http = Transport()
        self.migration = LegacyMigration(config=self.config)
        self.sessions = SessionDirectory(context=self.context, files=self.files)
        self.library = VoiceLibrary(files=self.files)
        self.plans = VoicePlans(
            config=self.config, context=self.context, catalog=self.catalog, sessions=self.sessions
        )
        self.cleaning = SpeechCleaner(plans=self.plans)
        self.synthesis = Synthesizer(
            cache=self.cache,
            catalog=self.catalog,
            files=self.files,
            http=self.http,
            library=self.library,
            plans=self.plans,
        )
        self.rhythm = ConversationRhythm(plans=self.plans, sessions=self.sessions)
        self.settings = Settings(
            config=self.config,
            catalog=self.catalog,
            cleaning=self.cleaning,
            files=self.files,
            library=self.library,
            plans=self.plans,
            sessions=self.sessions,
        )
        self.prompts = PromptBuilder(plans=self.plans, rhythm=self.rhythm, sessions=self.sessions)
        self.cloning = VoiceManager(
            config=self.config,
            cache=self.cache,
            catalog=self.catalog,
            http=self.http,
            library=self.library,
            plans=self.plans,
            settings=self.settings,
        )
        self.preview = Preview(
            context=self.context,
            catalog=self.catalog,
            cleaning=self.cleaning,
            files=self.files,
            http=self.http,
            plans=self.plans,
            settings=self.settings,
            synthesis=self.synthesis,
        )
        self.commands = Commands(
            config=self.config,
            catalog=self.catalog,
            files=self.files,
            plans=self.plans,
            rhythm=self.rhythm,
            sessions=self.sessions,
            settings=self.settings,
            synthesis=self.synthesis,
        )
        self.delivery = ReplyDelivery(
            catalog=self.catalog,
            cleaning=self.cleaning,
            files=self.files,
            plans=self.plans,
            prompts=self.prompts,
            rhythm=self.rhythm,
            sessions=self.sessions,
            synthesis=self.synthesis,
        )
        self.tools = SpeechTool(
            catalog=self.catalog,
            cleaning=self.cleaning,
            files=self.files,
            plans=self.plans,
            prompts=self.prompts,
            rhythm=self.rhythm,
            synthesis=self.synthesis,
        )
        self.settings.diagnostics = self.delivery.diagnostics
        self.migration.migrate_legacy_config()
        # v1.2 有模型但未记录选择时曾使用第一个模型，保留其原有行为。
        if not config.get("persona_config_version"):
            models = self.plans.get_custom_tts_models()
            if models and not self.plans.get_active_custom_tts_id():
                config["custom_tts_models"] = models
                config["active_custom_tts_id"] = models[0]["id"]
        self.sessions.load_known_sessions()
        self.catalog.warn_if_native_tts_enabled()
        self._register_web_routes()

    @filter.on_astrbot_loaded()
    async def on_astrbot_loaded(self):
        """AstrBot 启动完成后异步清理陈旧临时音频，避免阻塞插件初始化。"""
        self._spawn_bg_task(self.files.cleanup_stale_audio_cache_async())

    async def terminate(self):
        """插件卸载或热重载时回收全部后台任务、落盘脏会话并清理挂起临时音频。"""
        # Close admission first. An old instance must not speak after a reload.
        self.plans.closing = True
        self.library.closing = True
        await self.delivery.queue.close()
        await self.synthesis.shared.close()
        tasks = list(self._bg_tasks)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._bg_tasks.clear()
        try:
            await self.sessions.close()
            await self.files.close()
        finally:
            self.rhythm.clear()
            self.cache.clear()
            await self.http.close()
            await asyncio.to_thread(self.library.close_sample_reader)

    def _spawn_bg_task(self, coro: Any) -> asyncio.Task[Any] | None:
        try:
            task = asyncio.create_task(coro)
            self._bg_tasks.add(task)
            task.add_done_callback(self._bg_tasks.discard)
            return task
        except RuntimeError:
            return None

    async def api_library(self):
        return await self.cloning.api_library()

    def _register_web_routes(self):
        if not HAS_WEB_API or not hasattr(self.context, "register_web_api"):
            return
        try:
            self.context.register_web_api(
                f"/{PLUGIN_NAME}/config",
                self.api_get_config,
                ["GET"],
                "Get BetterTTS configuration",
            )
            self.context.register_web_api(
                f"/{PLUGIN_NAME}/config/save",
                self.api_save_config,
                ["POST"],
                "Save BetterTTS configuration",
            )
            self.context.register_web_api(
                f"/{PLUGIN_NAME}/tts/preview",
                self.api_preview_tts,
                ["POST"],
                "Preview TTS audio",
            )
            self.context.register_web_api(
                f"/{PLUGIN_NAME}/tts/ping",
                self.api_ping_custom_tts,
                ["POST"],
                "Test custom TTS connectivity",
            )
            self.context.register_web_api(
                f"/{PLUGIN_NAME}/library", self.api_library, ["POST"], "Manage voice presets and audio"
            )
            self.context.register_web_api(
                f"/{PLUGIN_NAME}/sessions",
                self.api_get_sessions,
                ["GET"],
                "List recorded sessions",
            )
        except Exception:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 注册左侧栏配置页面 Web API 失败。")

    async def api_get_sessions(self):
        return await self.sessions.api_get_sessions()

    async def api_get_config(self):
        return await self.settings.api_get_config()

    async def api_save_config(self):
        return await self.settings.api_save_config()

    async def api_ping_custom_tts(self):
        return await self.preview.api_ping_custom_tts()

    async def api_preview_tts(self):
        return await self.preview.api_preview_tts()

    if hasattr(filter, "on_waiting_llm_request"):
        @filter.on_waiting_llm_request()
        async def protect_output_order(self, event: AstrMessageEvent):
            # Before the runtime freezes streaming. Do not freeze the persona snapshot here.
            if not self.config.get("enable", True) or self.plans.closing:
                return
            voice = await self.plans._resolve_voice(event)
            if not voice.get("_enabled"):
                if voice.get("_muted"):
                    protect_text_stream(event)
                return
            token = self.plans.turn_voice.set(voice)
            try:
                # The tool schema stays available even on a temporary ban. Only
                # the tool arguments may contain the answer, after a preamble.
                if self.plans.get_enable_advanced_tts():
                    event.set_extra("enable_streaming", False)
                    return
                active_rate = (
                    self.plans.get_speak_tendency()
                    if self.plans.get_enable_smart_judge()
                    else self.plans.get_speak_probability()
                )
                user_msg = (getattr(event, "message_str", "") or "").strip()
                if (
                    not check_delivery_allowed(event, self.plans.get_output_mode())[0]
                    or self.rhythm.is_group_in_cooldown(event)
                    or (active_rate <= 0 and self.rhythm.detect_voice_intent(user_msg) != "speak")
                ):
                    protect_text_stream(event)
                    return
                event.set_extra("enable_streaming", False)
            finally:
                self.plans.turn_voice.reset(token)

    @filter.on_llm_request()
    async def inject_voice_prompt(self, event: AstrMessageEvent, req: ProviderRequest):
        if not self.config.get("enable", True) or self.plans.closing:
            self.sessions.record_session_from_event(event)
            self.prompts.block_voice_request(event, req, "disabled")
            return
        async with self.plans.voice_scope(event):
            return await self.prompts.inject_voice_prompt_scoped(event, req)

    @filter.on_llm_response(priority=10)
    async def strip_voice_tags_from_llm_response(self, event: AstrMessageEvent, resp: LLMResponse):
        """在响应落盘进多轮历史前剥离 <voice> 标签，避免上下文污染与重复 Token 消耗。"""
        return await self.delivery.strip_voice_tags_from_llm_response(event, resp)

    @filter.on_decorating_result(priority=10)
    async def handle_bilingual_tts(self, event: AstrMessageEvent):
        return await self.delivery.handle_bilingual_tts(event)

    @filter.after_message_sent()
    async def on_after_message_sent(self, event: AstrMessageEvent):
        return await self.delivery.on_after_message_sent(event)

    # v4.30.5 原生运行器在执行工具前把本次 assistant 工具决策写入
    # run_context.messages。仅持有本事件的引用，不按群共享，也不改写工具定义。
    if hasattr(filter, "on_agent_begin") and hasattr(filter, "on_agent_done"):

        @filter.on_agent_begin()
        async def begin_voice_turn(self, event: AstrMessageEvent, run_context):
            return await self.tools.begin_voice_turn(event, run_context)

        if hasattr(filter, "on_using_llm_tool"):
            @filter.on_using_llm_tool()
            async def remember_pending_notice(self, event: AstrMessageEvent, tool, tool_args):
                state = getattr(event, "_btts_turn", None)
                if state is not None and tool.name == "send_voice_message":
                    state.remember_notice(event.get_result())

        @filter.on_agent_done(priority=10)
        async def finish_voice_turn(self, event: AstrMessageEvent, run_context, response):
            return await self.tools.finish_voice_turn(event, run_context, response, self.delivery)

    @filter.llm_tool(name="send_voice_message")
    async def send_voice_message_tool(
        self,
        event: AstrMessageEvent,
        text: str,
        language: str = "",
        emotion: str = "",
        speed: float = 1.0,
        reply_text: str = "",
        style: str = "",
        intensity: float | None = None,
        score: float | None = None,
    ) -> str | None:
        """遵守本轮发声指令，向当前会话发送一条口语语音，同时填写完整正文。

        Args:
            text(string): 要朗读的纯口语台词内容，不要包含星号动作描写、代码块或链接。
            language(string): 语音语言名称（可选，如 日语、英语、中文），留空则沿用插件配置。
            emotion(string): 当前台词对应的情绪/语调标签（已指定固定情绪时留空，否则按语境填写；如 happy、excited、gentle、shy、proud、sad、angry、surprised、whispering、sarcastic、calm）。
            speed(number): 相对所选声音的语速倍率（默认 1.0，按本轮允许范围调整）。
            style(string): 可选演绎风格。
            score(number): 智能判断时提交本轮发声评分，整数 1 至 5。
            intensity(number): 可选情绪强度，0 到 1。
            reply_text(string): 完整文字回复，不含语音标签；还需其他工具时填空字符串。
        """
        if not self.config.get("enable", True) or self.plans.closing:
            if getattr(event, "_btts_turn", None) is None:
                return "语音工具未启用。"
        # 在首次 await 前占用本事件，避免并行工具调用同时通过已发送检查。
        if getattr(event, "_btts_tool_running", False):
            return "本轮正在处理语音，请勿重复调用。"
        event._btts_tool_running = True
        try:
            async with self.plans.voice_scope(event):
                return await self.tools.send_voice_message_tool_scoped(
                    event, text, language, emotion, speed, reply_text, style, intensity, score
                )
        finally:
            event._btts_tool_running = False

    @filter.command_group("btts")
    def btts(self):
        """「更好的TTS」语音插件管理指令组"""
        pass

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("status")
    async def btts_status(self, event: AstrMessageEvent):
        """查看当前人格、命中的语音方案与运行状态"""
        async for result in self.commands.btts_status(event):
            yield result

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("on")
    async def btts_on(self, event: AstrMessageEvent):
        """开启语音回复"""
        async for result in self.commands.btts_on(event):
            yield result

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("off")
    async def btts_off(self, event: AstrMessageEvent):
        """关闭语音回复"""
        async for result in self.commands.btts_off(event):
            yield result

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("say")
    async def btts_say(self, event: AstrMessageEvent, text: str = ""):
        """绕过对话模型直接合成一条测试语音：/btts say <台词>"""
        async for result in self.commands.btts_say(event, text):
            yield result

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("lang")
    async def btts_lang(self, event: AstrMessageEvent, language: str = ""):
        """切换当前方案语音语言：/btts lang <语言|跟随正文>"""
        async for result in self.commands.btts_lang(event, language):
            yield result

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("smart")
    async def btts_smart(self, event: AstrMessageEvent, switch: str = ""):
        """切换智能判断 / 按概率触发：/btts smart <on|off>"""
        async for result in self.commands.btts_smart(event, switch):
            yield result

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("tendency")
    async def btts_tendency(self, event: AstrMessageEvent, level: str = ""):
        """调整当前方案发声频率（智能判断填 0/25/50/75/100，按概率填 0–100）：/btts tendency <数值>"""
        async for result in self.commands.btts_tendency(event, level):
            yield result

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("adv")
    async def btts_adv(self, event: AstrMessageEvent, switch: str = ""):
        """切换工具模式 / 简单模式：/btts adv <on|off>"""
        async for result in self.commands.btts_adv(event, switch):
            yield result
