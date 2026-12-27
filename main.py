"""AstrBot registration, dependency composition and lifecycle."""

from __future__ import annotations

import asyncio
import time

from astrbot.api import AstrBotConfig, logger
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.provider import LLMResponse, ProviderRequest
from astrbot.api.star import Context, Star, register

from .compat import (
    HAS_WEB_API,
    json_response,
    web_request,
)
from .core.catalog import ProviderCatalog
from .core.cleaning import SpeechCleaner
from .core.cloning import VoiceManager
from .core.commands import Commands
from .core.delivery import ReplyDelivery
from .core.diagnostics import model_done
from .core.files import AudioFiles
from .core.http import Transport
from .core.library import VoiceLibrary
from .core.migration import LegacyMigration
from .core.plans import VoicePlans
from .core.preview import Preview
from .core.prompts import PromptBuilder
from .core.rhythm import ConversationRhythm
from .core.sessions import SessionDirectory
from .core.settings import Settings
from .core.synthesis import Synthesizer
from .core.tools import SpeechTool
from .core.turn import reply_state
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
        self._cleanup: asyncio.Task | None = None
        LegacyMigration(config=config).migrate_legacy_config()
        self.files = AudioFiles(config=self.config)
        self.catalog = ProviderCatalog(context=self.context)
        self.http = Transport()
        self.sessions = SessionDirectory(context=self.context, files=self.files)
        self.library = VoiceLibrary(files=self.files)
        self.plans = VoicePlans(
            config=self.config, context=self.context, catalog=self.catalog, sessions=self.sessions
        )
        self.cleaning = SpeechCleaner(plans=self.plans)
        self.synthesis = Synthesizer(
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
            rhythm=self.rhythm,
            sessions=self.sessions,
            synthesis=self.synthesis,
        )
        self.tools = SpeechTool(self.delivery)
        self.sessions.load_known_sessions()
        self.catalog.warn_if_native_tts_enabled()
        self._register_web_routes()

    @filter.on_astrbot_loaded()
    async def on_astrbot_loaded(self):
        """AstrBot 启动完成后异步清理陈旧临时音频，避免阻塞插件初始化。"""
        if not self.plans.closing and self._cleanup is None:
            self._cleanup = asyncio.create_task(self.files.cleanup_stale_audio_cache_async())

    async def terminate(self):
        """插件卸载或热重载时回收全部后台任务、落盘脏会话并清理挂起临时音频。"""
        # Close admission first. An old instance must not speak after a reload.
        self.plans.closing = True
        self.library.closing = True
        self.synthesis.close()
        # AstrBot 4.30.5 retains registered handlers after unload. Leave routes
        # alone if another instance has already replaced this one.
        registered = getattr(self.context, "registered_web_apis", None)
        if isinstance(registered, list):
            owned = {id(callback) for callback in self._web_handlers}
            registered[:] = [
                route for route in registered
                if not (isinstance(route, (tuple, list)) and len(route) >= 2 and id(route[1]) in owned)
            ]
        self._web_handlers.clear()
        await self.delivery.queue.close()
        if self._cleanup:
            await asyncio.gather(self._cleanup, return_exceptions=True)
            self._cleanup = None
        self.rhythm.clear()
        results = await asyncio.gather(
            self.sessions.close(), self.files.close(), self.http.close(),
            asyncio.to_thread(self.library.close_sample_reader), return_exceptions=True,
        )
        for result in results:
            if isinstance(result, BaseException):
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 卸载时有资源未能正常关闭 ({type(result).__name__})")

    def _register_web_routes(self):
        self._web_handlers = []
        if not HAS_WEB_API or not hasattr(self.context, "register_web_api"):
            return
        routes = (
            ("diagnostics", self.api_diagnostics, ["GET", "POST"], "Voice diagnostics"),
            ("config", self.settings.api_get_config, ["GET"], "Get configuration"),
            ("config/save", self.settings.api_save_config, ["POST"], "Save configuration"),
            ("tts/preview", self.preview.api_preview_tts, ["POST"], "Preview audio"),
            ("tts/ping", self.preview.api_ping_custom_tts, ["POST"], "Test connectivity"),
            ("library", self.cloning.api_library, ["POST"], "Manage voices"),
            ("sessions", self.sessions.api_get_sessions, ["GET"], "List sessions"),
        )
        for path, handler, methods, description in routes:
            try:
                self.context.register_web_api(f"/{PLUGIN_NAME}/{path}", handler, methods, description)
                self._web_handlers.append(handler)
            except Exception as exc:
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 注册设置页接口 {path} 失败 ({type(exc).__name__})")

    async def api_diagnostics(self):
        logs = self.rhythm.logs
        if web_request.method == "POST":
            payload = await web_request.json(default=None)
            if isinstance(payload, dict):
                if payload.get("clear") is True:
                    logs.clear()
                if type(payload.get("debug")) is bool:
                    logs.debug = payload["debug"]
        return json_response(self.delivery.diagnostics())

    if hasattr(filter, "on_waiting_llm_request"):
        @filter.on_waiting_llm_request()
        async def protect_output_order(self, event: AstrMessageEvent):
            # Before the runtime freezes streaming. Do not freeze the persona snapshot here.
            if not self.config.get("enable", True) or self.plans.closing:
                return
            voice = await self.plans._resolve_voice(event)
            if voice.get("_enabled") or voice.get("_muted"):
                event.set_extra("enable_streaming", False)

    @filter.on_llm_request()
    async def inject_voice_prompt(self, event: AstrMessageEvent, req: ProviderRequest):
        state = reply_state(event)
        state.deciding = time.monotonic()
        try:
            if not self.config.get("enable", True) or self.plans.closing:
                self.sessions.record_session_from_event(event)
                self.rhythm.logs.begin(event, self.plans)
                self.prompts.block_voice_request(event, req, "disabled")
                return
            async with self.plans.voice_scope(event):
                self.rhythm.logs.begin(event, self.plans)
                return await self.prompts.inject_voice_prompt_scoped(event, req)
        finally:
            state.model_start = time.monotonic()

    @filter.on_llm_response(priority=10)
    async def strip_voice_tags_from_llm_response(self, event: AstrMessageEvent, resp: LLMResponse):
        """在响应落盘进多轮历史前剥离 <voice> 标签，避免上下文污染与重复 Token 消耗。"""
        model_done(event)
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
                self.tools.before_tool(event, tool)

        @filter.on_agent_done(priority=10)
        async def finish_voice_turn(self, event: AstrMessageEvent, run_context, response):
            return await self.tools.finish_voice_turn(event, run_context, response)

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
        voice_intent: str = "normal",
    ) -> str | None:
        """遵守本轮发声指令，向当前会话发送一条口语语音，同时填写完整正文。

        Args:
            text(string): 要朗读的纯口语台词内容，不要包含星号动作描写、代码块或链接。
            language(string): 语音语言名称（可选，如 日语、英语、中文），留空则沿用插件配置。
            emotion(string): 当前台词对应的情绪/语调标签（已指定固定情绪时留空，否则按语境填写；如 happy、excited、gentle、shy、proud、sad、angry、surprised、whispering、sarcastic、calm）。
            speed(number): 相对所选声音的语速倍率（默认 1.0，按本轮允许范围调整）。
            style(string): 可选演绎风格。
            voice_intent(string): 用户本轮明确要求语音填 request，拒绝语音填 refuse，其余填 normal。
            score(number): 智能判断时提交本轮发声评分，整数 1 至 5。
            intensity(number): 可选情绪强度，0 到 1。
            reply_text(string): 完整文字回复，不含语音标签；还需其他工具时填空字符串。
        """
        if not self.config.get("enable", True) or self.plans.closing:
            if reply_state(event).native is None:
                return "语音工具未启用。"
        # 在首次 await 前占用本事件，避免并行工具调用同时通过已发送检查。
        state = reply_state(event)
        if state.tool_running:
            return "本轮正在处理语音，请勿重复调用。"
        state.tool_running = True
        try:
            async with self.plans.voice_scope(event):
                return await self.tools.send_voice_message_tool_scoped(
                    event, text, language, emotion, speed, reply_text, style, intensity, score, voice_intent
                )
        finally:
            state.tool_running = False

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
