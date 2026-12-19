from __future__ import annotations

import asyncio
import base64
import copy
import fnmatch
import hashlib
import json
import math
import mimetypes
import os
import random
import re
import struct
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.request
import uuid
from collections import OrderedDict
from contextlib import asynccontextmanager
from contextvars import ContextVar
from pathlib import Path
from typing import Any

from astrbot.api import AstrBotConfig, logger
from astrbot.api.event import AstrMessageEvent, MessageChain, filter
from astrbot.api.message_components import Plain, Record
from astrbot.api.provider import LLMResponse, ProviderRequest
from astrbot.api.star import Context, Star, register

try:
    from astrbot.api.agents import TextPart
except ImportError:
    try:
        from astrbot.core.agent.message import TextPart
    except ImportError:
        TextPart = None

try:
    from astrbot.api.agents import Message, MessageCompleted, PlainOutput
except ImportError:
    Message = MessageCompleted = PlainOutput = None

try:
    from astrbot.api.util import get_astrbot_data_path, get_astrbot_plugin_data_path
except ImportError:
    try:
        from astrbot.core.utils.astrbot_path import (
            get_astrbot_data_path,
            get_astrbot_plugin_data_path,
        )
    except ImportError:
        get_astrbot_data_path = None
        get_astrbot_plugin_data_path = None

try:
    import aiohttp
except ImportError:
    aiohttp = None

try:
    from astrbot.api.web import error_response, json_response, request as web_request

    HAS_WEB_API = True
except ImportError:
    HAS_WEB_API = False

PLUGIN_NAME = "astrbot_plugin_bilingual_tts"
PLUGIN_DISPLAY_NAME = "更好的TTS"
PLUGIN_VERSION = "1.3.0"

VOICE_TAG_PATTERN = re.compile(
    r"<(?:voice|jp)(?:\s+score\s*=\s*['\"]?([1-5])['\"]?)?[^>]*>([\s\S]*?)</(?:voice|jp)>",
    re.IGNORECASE,
)
UNCLOSED_TAG_PATTERN = re.compile(r"<(?:voice|jp)(?:\s+[^>]*)?>[\s\S]*$", re.IGNORECASE)
VOICE_MARKER_PATTERN = re.compile(r"\[voice\]", re.IGNORECASE)
MEANINGFUL_SPEECH_PATTERN = re.compile(r"[\w\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
INTENT_MUTE_PATTERN = re.compile(
    r"(?:别|不要|不用|先别|别再|别老|暂停|关掉|停掉)\s*(?:发|用|回|放)?\s*语音"
    r"|(?:不方便|没法|听不了|不能)\s*(?:听|放)?\s*语音"
    r"|打字(?:说|回|聊)|用文字(?:说|回)"
)
INTENT_SPEAK_PATTERN = re.compile(
    r"(?:用|发|回|来条|来一段|切换成?)\s*语音(?:说|回|念|读|聊聊)?"
    r"|(?:念|读)出来(?:听听)?|说出来听听|开口说话"
)

CODE_BLOCK_PATTERN = re.compile(r"```[\s\S]*?```")
INLINE_CODE_PATTERN = re.compile(r"`([^`]*)`")
MD_LINK_PATTERN = re.compile(r"\[([^\]]+)\]\((?:https?://|www\.)[^)]+\)")
URL_PATTERN = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)
MD_BOLD_PATTERN = re.compile(r"\*\*([^*\n]+?)\*\*")
STAR_ACTION_PATTERN = re.compile(r"(?<!\*)\*[^*\n]{1,40}\*(?!\*)")
MD_HEADING_QUOTE_PATTERN = re.compile(r"(?m)^\s*(?:#{1,6}\s+|>\s+|[-*+]\s+)")
MD_EMPHASIS_PATTERN = re.compile(r"[*_~]+")
WHITESPACE_PATTERN = re.compile(r"\s+")

SAME_LANG_LABEL = "跟随正文"
SAME_LANG_ALIASES = frozenset(
    {"跟随正文", "跟随正文（不翻译）", "不翻译", "原语言", "same", "none"}
)

VALID_OUTPUT_MODES = ("voice_then_text", "text_then_voice", "voice_only")

AUDIO_CACHE_EXTS = frozenset({".wav", ".mp3", ".ogg", ".silk", ".flac", ".aac", ".m4a"})
QUOTED_VOICE_TEXT_PATTERN = re.compile(r"\[(?:语音|CQ:record\b|record\b)", re.IGNORECASE)
AFTER_SENT_DELETE_DELAY_SEC = 5.0
CACHE_DELETE_DELAY_SEC = 180.0
DEFERRED_CACHE_DELETE_DELAY_SEC = 600.0
STALE_CACHE_AGE_SEC = 600.0
SESSIONS_SAVE_DEBOUNCE_SEC = 10.0

TTS_CONCURRENCY_LIMIT = 4
TTS_TIMEOUT_SEC = 15.0
TTS_VOICE_ONLY_TIMEOUT_SEC = 30.0
TTS_PER_ATTEMPT_TIMEOUT_SEC = 12.0
TTS_VOICE_ONLY_RETRY_COUNT = 2
TTS_RETRY_BACKOFF_SEC = 0.8
TTS_TRANSIENT_HTTP_CODES = frozenset({408, 429, 500, 502, 503, 504})

VALID_CUSTOM_PROTOCOLS = ("fish_audio", "openai", "minimax", "mimo")
VALID_CUSTOM_FORMATS = ("mp3", "wav", "opus", "flac", "pcm16")

AUDIO_LRU_CACHE_MAX_ITEMS = 32
AUDIO_LRU_CACHE_MAX_BYTES = 2 * 1024 * 1024
AUDIO_LRU_CACHE_MAX_TOTAL_BYTES = 16 * 1024 * 1024
AUDIO_LRU_CACHE_TTL_SEC = 1800.0
AUDIO_MIME_MAP = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".flac": "audio/flac",
    ".aac": "audio/aac",
    ".m4a": "audio/mp4",
}

MINIMAX_EMOTIONS = frozenset({"happy", "sad", "angry", "fearful", "disgusted", "surprised", "calm"})
MINIMAX_EMOTION_ALIAS = {
    "joyful": "happy",
    "cheerful": "happy",
    "excited": "happy",
    "playful": "happy",
    "开心": "happy",
    "高兴": "happy",
    "兴奋": "happy",
    "俏皮": "happy",
    "难过": "sad",
    "悲伤": "sad",
    "低落": "sad",
    "委屈": "sad",
    "生气": "angry",
    "愤怒": "angry",
    "不满": "angry",
    "害怕": "fearful",
    "紧张": "fearful",
    "恐惧": "fearful",
    "厌恶": "disgusted",
    "嫌弃": "disgusted",
    "惊讶": "surprised",
    "吃惊": "surprised",
    "平静": "calm",
    "温柔": "calm",
    "gentle": "calm",
    "soft": "calm",
    "neutral": "calm",
}
MIMO_CONTENT_FILTER_PATTERN = re.compile(
    r"considered high risk|content[_\s-]?filter|内容安全|安全审核|敏感内容|违规内容",
    re.IGNORECASE,
)

DANGEROUS_REGEX_PATTERNS = (
    (re.compile(r"\([^)]*(?<!\\)[+*](?!\?)[^)]*\)[+*]"), "嵌套量词", "如 (a+)+, (.+)+ 会导致指数级回溯"),
    (re.compile(r"\.\*\.\*|\.\+\.\+|\.\*\?\.\+|\.\+\?\.\*"), "连续通配符", "如 .*.*, .+.+ 会导致大量回溯"),
    (re.compile(r"\.\+(?!\?).*\.\+(?!\?)|\.\*(?!\?).*\.\*(?!\?)"), "多重贪婪匹配", "多个贪婪匹配可能导致性能问题"),
    (re.compile(r"\(\s*\)[+*]"), "空匹配循环", "空括号加量词会导致无限循环"),
    (re.compile(r"\(\([^)]*(?<!\\)[+*](?!\?)[^)]*\)[+*]\)"), "深层嵌套量词", "多层嵌套量词风险极高"),
    (
        re.compile(r"\([^)]*\|[^)]*(?<!\\)[+*](?!\?)[^)]*\)[+*]|\([^)]*(?<!\\)[+*](?!\?)[^)]*\|[^)]*\)[+*]"),
        "交替量词组合",
        "如 (a|b+)+ 可能导致回溯",
    ),
)
CRITICAL_DANGER_REGEX_NAMES = frozenset({"嵌套量词", "深层嵌套量词", "空匹配循环", "交替量词组合"})
REGEX_QUANTIFIER_PATTERN = re.compile(r"[+*?]|\{\d+,?\d*\}")
PREVIEW_TRANSLATE_TIMEOUT_SEC = 15.0
MAX_PREVIEW_AUDIO_BYTES = 15 * 1024 * 1024
MAX_KNOWN_SESSIONS = 500
MAX_UMO_LIST_ITEMS = 500
MAX_TEXT_FIELD_LEN = 5000
MAX_RHYTHM_SESSIONS = 500
TEMP_MUTE_DURATION_SEC = 600.0
TEMP_MUTE_TURNS = 5
VOICE_BOOST_DURATION_SEC = 300.0
VOICE_BOOST_TURNS = 3
VOICE_TRANSCRIPT_TTL_SEC = 1800.0
MAX_SESSION_TRANSCRIPTS = 10

PREVIEW_SAMPLES = {
    "日语": "こんにちは、音声テストです。",
    "英语": "Hello, this is a voice preview.",
    "韩语": "안녕하세요, 음성 테스트입니다.",
    "粤语": "你好呀，呢個係語音試聽測試。",
    "中文": "你好呀，这是一段语音试听测试。",
    "跟随正文": "你好呀，这是一段语音试听测试。",
}

VALID_TENDENCY_LEVELS = (0, 25, 50, 75, 100)

SPEAK_TENDENCY_TIERS = (
    (0, "应邀", "仅在明确要求语音时开口"),
    (25, "偶尔", "明显的情绪互动、安慰、撒娇或吐槽"),
    (50, "日常", "问候、闲聊和情绪互动"),
    (75, "主动", "包括简短问答和确认在内的大多数对话"),
    (100, "总是", "适合发声时尽量开口，长回答也配一句短台词"),
)

VOICE_RUBRIC = (
    "按本轮完整回复评估发声场景，取最符合的一档：1=信息说明或长回答，"
    "2=简短问答或确认，3=问候或日常闲聊，4=明显情绪、关心、安慰或吐槽，"
    "5=强烈情绪或撒娇。纯代码、纯链接等不适合朗读时只发文字。"
)


NON_CHAT_KEYWORDS = (
    "tts",
    "stt",
    "speech",
    "whisper",
    "fishaudio",
    "edge_tts",
    "azure_tts",
    "gpt_sovits",
    "embedding",
    "rerank",
    "decision",
)

DEFAULT_PROMPT_TEMPLATE = """
[语音轨道输出规则 - 系统自动附加]
1. 保持你原有的人设、语言和聊天风格正常输出正文；然后在回复最末尾换行附加 `<voice>...</voice>` 标签，里面用自然、贴合人设口癖的{lang}口语写出对应的语音台词（仅供语音合成朗读，聊天界面会自动隐藏此标签）。
2. `<voice>` 内只写纯口语台词，禁止星号/括号动作描写，不要生硬机翻。
3. 若正文是较长的查资料或列表总结，`<voice>` 内只需用 1~2 句简短的{lang}概括或收尾即可。
4. 绝不在 `<voice>` 标签外重复输出{lang}，也不要解释或提及此规则。
""".strip()

SMART_SELF_SPLIT_TEMPLATE = ("""
[智能语音输出规则 - 系统自动附加]
1. 保持你原有的人设、语言和聊天风格正常输出正文，不要解释或提及此规则。
2. """ + VOICE_RUBRIC + """{custom_rule_line}
3. 达到本轮门槛时，在回复最末尾换行附加 `<voice score="1~5">...</voice>` 标签，用自然、贴合人设口癖的{lang}口语写出语音台词（禁止星号/括号动作描写，不要在标签外重复{lang}，系统会自动隐藏标签并按阈值决定是否合成）。纯代码/纯链接/明确不适合朗读时无需附带标签。
""").strip()

SAME_LANG_SPLIT_PROMPT = """
[语音轨道输出规则 - 系统自动附加]
1. 保持你原有的人设、语言和聊天风格正常输出正文；然后在回复最末尾换行附加 `<voice>...</voice>` 标签，里面用与你正文相同的语言写出适合直接朗读的纯口语台词（自行筛选或浓缩重点，聊天界面会自动隐藏此标签）。
2. `<voice>` 内只写纯口语台词，禁止星号/括号动作描写、链接、代码或颜文字。
3. 绝不要解释或提及此规则。
""".strip()

SMART_SELF_SAME_LANG_PROMPT = ("""
[智能语音输出规则 - 系统自动附加]
1. 保持你原有的人设、语言和聊天风格正常输出正文，不要解释或提及此规则。
2. """ + VOICE_RUBRIC + """{custom_rule_line}
3. 达到本轮门槛时，在回复最末尾换行附加 `<voice score="1~5">...</voice>` 标签，用与你正文相同的语言写出适合直接朗读的纯口语台词（自行筛选或浓缩重点，禁止星号/括号动作描写、链接、代码或颜文字，系统会自动隐藏标签并按阈值决定是否合成）。纯代码/纯链接/明确不适合朗读时无需附带标签。
""").strip()

TOOL_CALLING_PROMPT_TEMPLATE = """
[语音工具调用规则 - 系统自动附加]
1. 遵守本轮发声指令。需要语音时调用 `send_voice_message`，否则直接回复文字，不要输出 `<voice>` 标签。
2. 判定规则：{decision_hint}
3. `text` 参数请填写自然口语化的{lang_hint}台词（禁止星号/括号动作描写、链接或代码）。{emotion_hint}
4. {reply_hint}
""".strip()


# v1.2 的顶层语音字段继续存放 default。复制时只取人格字段，不复制模型库、密钥和名单。
VOICE_FIELDS = (
    "tts_provider_id", "voice_language", "enable_smart_judge", "speak_tendency",
    "enable_custom_judge", "custom_judge_rules", "enable_advanced_tts",
    "single_round_tool", "active_custom_tts_id", "voice_id", "output_mode",
)
VOICE_ADVANCED = (
    "enable_text_clean", "custom_clean_rules", "skip_code_and_url", "skip_regex_rules",
    "max_voice_length", "group_cooldown", "custom_prompt_template",
)


RULE_DEFAULTS = {
    "enable_custom_judge": False, "custom_judge_rules": "",
    "enable_text_clean": True, "custom_clean_rules": "",
    "skip_code_and_url": True, "skip_regex_rules": "", "custom_prompt_template": "",
}


def _rule_values(settings):
    return {k: (settings["advanced"] if k in VOICE_ADVANCED else settings).get(k, default)
            for k, default in RULE_DEFAULTS.items()}


def _with_rule(settings, values):
    merged = {**settings, "advanced": dict(settings.get("advanced", {}))}
    for k in RULE_DEFAULTS:
        dest = merged["advanced"] if k in VOICE_ADVANCED else merged
        dest[k] = values[k]
    return merged


SOUND_FIELDS = ("tts_provider_id", "active_custom_tts_id", "voice_id")
PLAN_FIELDS = frozenset(VOICE_FIELDS).difference(SOUND_FIELDS) | {"advanced"}
REQUIRED_PLAN_FIELDS = PLAN_FIELDS - {"single_round_tool"}


@register(
    PLUGIN_NAME,
    "Amadeus",
    "支持双语回复、智能发声和多音色管理，可按人格或会话设置语音方案。",
    PLUGIN_VERSION,
)
class BetterTTSPlugin(Star):
    def __init__(self, context: Context, config: AstrBotConfig):
        super().__init__(context)
        self.config = config
        self._turn_voice = ContextVar("btts_turn_voice", default=None)

        # 并发与状态管理
        self._tts_semaphore = asyncio.Semaphore(TTS_CONCURRENCY_LIMIT)
        self._http_session: Any = None
        self._audio_lru_lock = threading.Lock()
        self._audio_lru_cache: OrderedDict[str, tuple[float, str, bytes]] = OrderedDict()
        self._audio_lru_total_bytes: int = 0
        self._sessions_save_lock = asyncio.Lock()
        self._group_last_voice_ts: dict[str, float] = {}
        self._bg_tasks: set[asyncio.Task[Any]] = set()
        self._pending_cleanup_tasks: dict[str, asyncio.Task[Any]] = {}
        self._known_sessions: dict[str, dict[str, Any]] = {}
        self._sessions_dirty = False
        self._last_sessions_save_ts = 0.0
        self._sessions_save_task: asyncio.Task[Any] | None = None

        # 会话节奏状态机与近期语音台词缓存（供引用语音还原上下文）
        self._session_rhythm: dict[str, dict[str, Any]] = {}
        self._voice_transcripts: dict[str, list[tuple[float, str]]] = {}

        # 编译缓存（避免高频消息重复编译正则与解析 UMO 列表）
        self._compiled_clean_rules_src: str | None = None
        self._compiled_clean_rules: tuple[tuple[re.Pattern[str] | None, str, str], ...] = ()
        self._compiled_skip_rules_src: str | None = None
        self._compiled_skip_rules: tuple[tuple[re.Pattern[str] | None, str], ...] = ()
        self._compiled_umo_cache: dict[
            str,
            tuple[tuple[str, ...], frozenset[str], frozenset[str], tuple[str, ...]],
        ] = {}

        self._migrate_legacy_config()
        # v1.2 有模型但未记录选择时曾使用第一个模型，保留其原有行为。
        if not config.get("persona_config_version"):
            models = self._get_custom_tts_models()
            if models and not self._get_active_custom_tts_id():
                config["custom_tts_models"] = models
                config["active_custom_tts_id"] = models[0]["id"]
        self._load_known_sessions()
        self._warn_if_native_tts_enabled()
        self._register_web_routes()

    # ------------------------------------------------------------------
    # 生命周期与路径规范
    # ------------------------------------------------------------------

    def _get_plugin_data_dir(self) -> Path:
        if callable(get_astrbot_plugin_data_path):
            try:
                return Path(get_astrbot_plugin_data_path()) / PLUGIN_NAME
            except Exception:
                pass
        if callable(get_astrbot_data_path):
            try:
                return Path(get_astrbot_data_path()) / "plugin_data" / PLUGIN_NAME
            except Exception:
                pass
        return Path("data/plugin_data") / PLUGIN_NAME

    def _get_temp_dir(self) -> Path:
        if callable(get_astrbot_data_path):
            try:
                return Path(get_astrbot_data_path()) / "temp"
            except Exception:
                pass
        return Path("data/temp")

    def _get_plugin_temp_dir(self) -> Path:
        return self._get_temp_dir() / "btts"

    def _get_sessions_file(self) -> Path:
        return self._get_plugin_data_dir() / "known_sessions.json"

    @filter.on_astrbot_loaded()
    async def on_astrbot_loaded(self):
        """AstrBot 启动完成后异步清理陈旧临时音频，避免阻塞插件初始化。"""
        if not self._get_auto_clean_cache():
            return
        self._spawn_bg_task(self._cleanup_stale_audio_cache_async())

    async def terminate(self):
        """插件卸载或热重载时回收全部后台任务、落盘脏会话并清理挂起临时音频。"""
        pending_paths = list(self._pending_cleanup_tasks.keys())
        tasks_to_cancel: list[asyncio.Task[Any]] = list(self._bg_tasks)
        tasks_to_cancel.extend(self._pending_cleanup_tasks.values())
        if self._sessions_save_task and not self._sessions_save_task.done():
            tasks_to_cancel.append(self._sessions_save_task)

        for task in tasks_to_cancel:
            if not task.done():
                task.cancel()
        if tasks_to_cancel:
            await asyncio.gather(*tasks_to_cancel, return_exceptions=True)

        self._bg_tasks.clear()
        self._pending_cleanup_tasks.clear()
        self._sessions_save_task = None

        if self._sessions_dirty:
            await self._flush_known_sessions_async()

        if self._get_auto_clean_cache() and pending_paths:
            await asyncio.to_thread(self._remove_audio_files_sync, pending_paths)

        if self._http_session is not None:
            try:
                if not getattr(self._http_session, "closed", True):
                    await self._http_session.close()
            except Exception:
                pass
            self._http_session = None

        with self._audio_lru_lock:
            self._audio_lru_cache.clear()
            self._audio_lru_total_bytes = 0

    def _spawn_bg_task(self, coro: Any) -> asyncio.Task[Any] | None:
        try:
            task = asyncio.create_task(coro)
            self._bg_tasks.add(task)
            task.add_done_callback(self._bg_tasks.discard)
            return task
        except RuntimeError:
            return None

    # ------------------------------------------------------------------
    # 旧配置自动迁移与严格 Schema 对齐
    # ------------------------------------------------------------------

    def _migrate_legacy_config(self):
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
                "voice_only"
                if not dual
                else ("voice_then_text" if voice_first else "text_then_voice")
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
            adv["custom_prompt_template"] = str(
                self.config.get("custom_prompt_template") or ""
            ).strip()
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
                "max_voice_length": self._clamp_int(adv.get("max_voice_length"), 200, 10, 2000),
                "group_cooldown": self._clamp_int(adv.get("group_cooldown"), 0, 0, 3600),
                "skip_code_and_url": (
                    True if adv.get("skip_code_and_url") is None else bool(adv.get("skip_code_and_url"))
                ),
                "skip_regex_rules": str(adv.get("skip_regex_rules", "") or "").strip(),
                "auto_clean_cache": (
                    True if adv.get("auto_clean_cache") is None else bool(adv.get("auto_clean_cache"))
                ),
                "custom_prompt_template": str(
                    adv.get("custom_prompt_template", "") or ""
                ).strip(),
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
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 迁移旧配置保存失败: {e}")

    @staticmethod
    def _clamp_int(raw: Any, default: int, lo: int, hi: int) -> int:
        if raw in (None, ""):
            return default
        try:
            val = int(raw)
        except (TypeError, ValueError):
            return default
        return max(lo, min(hi, val))

    # ------------------------------------------------------------------
    # 会话记录持久化（有界 LRU + 异步原子写盘）
    # ------------------------------------------------------------------

    def _load_known_sessions(self):
        try:
            fp = self._get_sessions_file()
            if fp.is_file():
                data = json.loads(fp.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    loaded: dict[str, dict[str, Any]] = {}
                    for k, v in data.items():
                        if isinstance(v, dict) and str(k).strip():
                            umo = str(k).strip()
                            loaded[umo] = {
                                "umo": umo,
                                "name": str(v.get("name") or umo),
                                "group_id": str(v.get("group_id") or ""),
                "platform": str(v.get("platform") or "未知"),
                                "chat_type": str(v.get("chat_type") or "会话"),
                                "group_id": str(v.get("group_id") or ""),
                                "last_seen": float(v.get("last_seen") or 0.0),
                            }
                    self._known_sessions = loaded
                    self._evict_excess_sessions()
        except Exception:
            self._known_sessions = {}

    def _evict_excess_sessions(self):
        if len(self._known_sessions) <= MAX_KNOWN_SESSIONS:
            return
        ordered = sorted(
            self._known_sessions.items(),
            key=lambda kv: float(kv[1].get("last_seen") or 0.0),
            reverse=True,
        )
        self._known_sessions = dict(ordered[:MAX_KNOWN_SESSIONS])

    @staticmethod
    def _write_json_atomic(fp: Path, payload: dict[str, Any]):
        fp.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = fp.with_suffix(".json.tmp")
        tmp_path.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        os.replace(tmp_path, fp)

    async def _flush_known_sessions_async(self):
        async with self._sessions_save_lock:
            if not self._sessions_dirty:
                return
            snapshot = {k: dict(v) for k, v in self._known_sessions.items()}
            fp = self._get_sessions_file()
            try:
                await asyncio.to_thread(self._write_json_atomic, fp, snapshot)
                self._sessions_dirty = False
                self._last_sessions_save_ts = time.monotonic()
            except Exception as e:
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 持久化会话记录失败: {e}")

    async def _debounced_save_sessions(self, delay: float):
        try:
            if delay > 0:
                await asyncio.sleep(delay)
            await self._flush_known_sessions_async()
        except asyncio.CancelledError:
            pass

    def _schedule_sessions_save(self, immediate: bool = False):
        if not self._sessions_dirty:
            return
        now = time.monotonic()
        elapsed = now - self._last_sessions_save_ts
        delay = 0.0 if (immediate or elapsed >= SESSIONS_SAVE_DEBOUNCE_SEC) else (
            SESSIONS_SAVE_DEBOUNCE_SEC - elapsed
        )
        if self._sessions_save_task and not self._sessions_save_task.done():
            if not immediate:
                return
            self._sessions_save_task.cancel()
        try:
            self._sessions_save_task = asyncio.create_task(self._debounced_save_sessions(delay))
        except RuntimeError:
            pass

    @staticmethod
    def _parse_umo_info(umo: str) -> tuple[str, str, str]:
        parts = umo.split(":")
        platform = parts[0] if len(parts) >= 1 and parts[0] else "未知"
        msg_type = parts[1] if len(parts) >= 2 else ""
        sid = parts[2] if len(parts) >= 3 else umo
        msg_lower = msg_type.lower()
        if "group" in msg_lower:
            chat_type = "群聊"
        elif "friend" in msg_lower or "private" in msg_lower:
            chat_type = "私聊"
        else:
            chat_type = "会话"
        return platform, chat_type, sid

    def _extract_event_identity(
        self, event: AstrMessageEvent
    ) -> tuple[str, str, str, str]:
        """提取事件身份，兼容开启 unique_session 隔离对话后的复合 session_id。"""
        umo = str(getattr(event, "unified_msg_origin", "") or "").strip()
        group_id = ""
        sender_id = ""
        try:
            if hasattr(event, "get_group_id"):
                group_id = str(event.get_group_id() or "").strip()
        except Exception:
            pass
        if not group_id:
            msg_obj = getattr(event, "message_obj", None)
            if msg_obj is not None:
                group_id = str(getattr(msg_obj, "group_id", "") or "").strip()

        try:
            if hasattr(event, "get_sender_id"):
                sender_id = str(event.get_sender_id() or "").strip()
        except Exception:
            pass

        canonical_group_umo = ""
        if group_id and umo:
            parts = umo.split(":")
            if len(parts) >= 3:
                canonical_group_umo = f"{parts[0]}:{parts[1]}:{group_id}"

        return umo, group_id, sender_id, canonical_group_umo

    def _record_session_from_event(self, event: AstrMessageEvent):
        umo, group_id, _, _ = self._extract_event_identity(event)
        if not umo:
            return
        platform, chat_type, sid = self._parse_umo_info(umo)
        if group_id:
            chat_type = "群聊"
        name = ""
        try:
            msg_obj = getattr(event, "message_obj", None)
            if chat_type == "群聊" and msg_obj is not None:
                name = str(
                    getattr(msg_obj, "group_name", "")
                    or group_id
                    or getattr(msg_obj, "group_id", "")
                    or ""
                ).strip()
            if not name and hasattr(event, "get_sender_name"):
                name = str(event.get_sender_name() or "").strip()
        except Exception:
            pass
        if not name:
            name = group_id or sid

        now_wall = time.time()
        prev = self._known_sessions.get(umo)
        if (
            prev is None
            or prev.get("name") != name
            or prev.get("platform") != platform
            or prev.get("chat_type") != chat_type
            or prev.get("group_id") != group_id
        ):
            self._known_sessions[umo] = {
                "umo": umo,
                "name": name,
                "platform": platform,
                "chat_type": chat_type,
                "group_id": group_id,
                "last_seen": now_wall,
            }
            self._evict_excess_sessions()
            self._sessions_dirty = True
            self._schedule_sessions_save(immediate=prev is None)
        else:
            prev["last_seen"] = now_wall

    # ------------------------------------------------------------------
    # Web API 注册与原生 TTS 冲突提醒
    # ------------------------------------------------------------------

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
                f"/{PLUGIN_NAME}/sessions",
                self.api_get_sessions,
                ["GET"],
                "List recorded sessions",
            )
        except Exception:
            logger.warning(
                f"[{PLUGIN_DISPLAY_NAME}] 注册左侧栏配置页面 Web API 失败:\n{traceback.format_exc()}"
            )

    def _is_native_tts_enabled(self) -> bool:
        try:
            global_cfg = self.context.get_config()
            return bool(
                isinstance(global_cfg, dict)
                and global_cfg.get("provider_tts_settings", {}).get("enable")
            )
        except Exception:
            return False

    def _warn_if_native_tts_enabled(self):
        if self._is_native_tts_enabled():
            logger.warning(
                f"[{PLUGIN_DISPLAY_NAME}] 检测到 AstrBot 原版语音回复总开关仍处于开启状态！"
                "请前往「配置 -> AI -> 语音回复」将其关闭，否则会重复发送两条语音。"
            )

    # ------------------------------------------------------------------
    # 配置读取与规范化
    # ------------------------------------------------------------------

    @property
    def _voice(self):
        current = self._turn_voice.get()
        return self.config if current is None else current

    async def _persona_ids(self):
        """设置页仅返回 ID，不传人格提示词、示例对话等内容。"""
        manager = getattr(self.context, "persona_manager", None)
        try:
            rows = await manager.get_all_personas()
        except Exception:
            rows = getattr(manager, "personas", None)
            if not rows:
                return None
        ids = [getattr(row, "persona_id", None) for row in rows]
        return list(dict.fromkeys(["default", *(x for x in ids if isinstance(x, str) and x)]))

    async def _selected_persona(self, event):
        # 4.30.5 原生 Agent 先 apply_persona，随后才触发 on_llm_request。
        get_extra = getattr(event, "get_extra", None)
        pid = get_extra("_trace_persona_id") if callable(get_extra) else None
        manager = getattr(self.context, "persona_manager", None)
        if pid and callable(getattr(manager, "get_persona_v3_by_id", None)):
            # 宿主在映射指向已删除的人格时仍可能留下旧 ID。
            if manager.get_persona_v3_by_id(pid) is None:
                return "default"
        if not pid:
            # 指令、部分运行器和旧版宿主可能没有追踪字段。
            resolve = getattr(manager, "resolve_selected_persona", None)
            try:
                if callable(resolve):
                    pid, persona, _ = await resolve(
                        umo=event.unified_msg_origin, platform_name=event.get_platform_name()
                    )
                    if not persona:
                        pid = None
                elif manager and hasattr(manager, "get_default_persona_v3"):
                    persona = await manager.get_default_persona_v3(umo=event.unified_msg_origin)
                    pid = (persona or {}).get("name")
            except Exception as exc:
                logger.debug(f"[{PLUGIN_DISPLAY_NAME}] 人格解析失败 ({type(exc).__name__})")
        return pid if isinstance(pid, str) and pid and pid != "[%None]" else "default"

    @staticmethod
    def _voice_fields(config):
        settings = {k: config[k] for k in VOICE_FIELDS if k in config}
        advanced = config.get("advanced")
        if not isinstance(advanced, dict):
            advanced = {}
        settings["advanced"] = {k: advanced[k] for k in VOICE_ADVANCED if k in advanced}
        return settings

    def _profiles(self):
        rows = self.config.get("persona_voices", [])
        return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []

    def _export_routes(self):
        # 首次保存后以实际规则库为准，允许用户彻底清空列表。
        rules = list(self.config.get("voice_rules") or [])
        if self.config.get("persona_config_version") != 3:
            rules.insert(0, dict(id="default", name="默认规则", **RULE_DEFAULTS))
        return dict(voice_plans=self.config.get("voice_plans") or [],
                    voice_presets=self.config.get("voice_presets") or [],
                    voice_rules=rules, rule_template=RULE_DEFAULTS)

    def _parse_routes(self, payload, parsed):
        def check_text(value, limit, required=False):
            if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
                raise ValueError("名称、目标或 ID 为空或过长")
            return value

        def targets(items):
            if not isinstance(items, list):
                raise ValueError("方案目标格式错误")
            return list(dict.fromkeys(check_text(v, 1024, True) for v in items))

        models = parsed["custom_tts_models"]
        raw_models = payload.get("custom_tts_models")
        by_id = {m["id"]: m for m in models}
        if (not isinstance(raw_models, list) or len(raw_models) != len(models)
                or any(raw.get("id") != m["id"] for raw, m in zip(raw_models, models))):
            raise ValueError("模型 ID 无效、重复或超过 30 个模型")
        shared = {}
        selections = payload.get("provider_models", self.config.get("provider_models", []))
        if not isinstance(selections, list):
            raise ValueError("供应商模型格式无效")
        for row in selections:
            if not isinstance(row, dict):
                raise ValueError("供应商模型格式无效")
            pid = check_text(row.get("id"), 200, True)
            shared[pid] = check_text(row.get("model"), 120, True).strip()
        voices = payload.get("voice_presets")
        plans = payload.get("voice_plans")
        if not isinstance(voices, list) or not isinstance(plans, list):
            raise ValueError("请刷新设置页，重新载入方案和声音")
        raw_rules = payload.get("voice_rules")
        if not isinstance(raw_rules, list):
            raise ValueError("语音规则格式错误")
        library = {}
        rules = []
        for raw in raw_rules:
            if not isinstance(raw, dict):
                raise ValueError("语音规则格式错误")
            rid = check_text(raw.get("id"), 64, True)
            label = check_text(raw.get("name"), 255, True).strip()
            if rid in library or any(type(raw.get(k)) is not type(v) for k, v in RULE_DEFAULTS.items()):
                raise ValueError(f"规则「{label}」标识重复或内容不完整")
            # 未被方案引用的规则也必须经过相同的文本、正则校验。
            try:
                normal = self._parse_config(_with_rule({"custom_tts_models": []}, raw))
            except ValueError as exc:
                raise ValueError(f"规则「{label}」{exc}") from exc
            library[rid] = _rule_values(normal)
            rules.append(dict(id=rid, name=label, **library[rid]))
        presets, rows, ids = [], [], set()
        for v in voices:
            if not isinstance(v, dict):
                raise ValueError("声音格式无效")
            ref = check_text(v.get("id"), 64, True)
            name = check_text(v.get("name"), 255, True).strip()
            mid = check_text(v.get("active_custom_tts_id", ""), 64)
            provider = check_text(v.get("tts_provider_id", ""), 200)
            vid = check_text(v.get("voice_id", ""), 200)
            if ref in ids or (mid and provider) or (vid and not (mid or provider)):
                raise ValueError(f"请检查声音「{name}」的模型和 ID")
            if mid and mid not in by_id:
                raise ValueError(f"声音「{name}」的模型已失效，请重新选择")
            ids.add(ref)
            preset = dict(id=ref, name=name, active_custom_tts_id=mid,
                          tts_provider_id=provider, voice_id=vid.strip())
            if v.get("emotion"):
                preset["emotion"] = check_text(v["emotion"], 120).strip()
            if "pitch" in v:
                if type(v["pitch"]) is not int or not -12 <= v["pitch"] <= 12:
                    raise ValueError("音调应为 -12 至 12 的整数")
                preset["pitch"] = v["pitch"]
            # 多个旧声音的模型不一致时，保留原值直至用户明确统一。
            if provider and provider not in shared and v.get("model_id"):
                preset["model_id"] = check_text(v.get("model_id", ""), 120).strip()
            if mid or provider:
                # beta.2 的空音色继承模型。新版显式留空表示使用接口默认值。
                legacy = by_id.get(mid, {})
                if "speed" not in v and "volume" not in v and not preset["voice_id"]:
                    preset["voice_id"] = legacy.get("voice_id", "")
                for key, label, low, high, default, digits in (
                    ("speed", "语速", 0.25, 2, 1, 2),
                    ("volume", "音量", -20, 20, 0, 1),
                ):
                    if not mid and key not in v:
                        continue
                    value = v.get(key, legacy.get(key, default))
                    if type(value) not in (int, float) or not low <= value <= high:
                        raise ValueError(f"声音「{name}」的{label}必须在 {low} 到 {high} 之间")
                    preset[key] = round(value, digits)
            presets.append(preset)
        for row in plans:
            if not isinstance(row, dict):
                raise ValueError("方案格式无效")
            name = check_text(row.get("name"), 255, True).strip()
            ps, ss = targets(row.get("personas")), targets(row.get("sessions"))
            if any(type(row.get(k)) is not bool for k in ("enabled", "muted", "all_sessions")):
                raise ValueError(f"方案「{name}」开关格式错误")
            ref = check_text(row.get("preset_id"), 64)
            if ref and ref not in ids:
                raise ValueError(f"请为「{name}」重新选择声音")
            data = row.get("settings")
            if (not isinstance(data, dict) or not REQUIRED_PLAN_FIELDS.issubset(data)
                    or not isinstance(data.get("advanced"), dict)
                    or not set(VOICE_ADVANCED).issubset(data["advanced"])):
                raise ValueError(f"「{name}」的方案配置不完整")
            fields = {k: data[k] for k in REQUIRED_PLAN_FIELDS}
            rid = check_text(row.get("rule_id"), 64)
            if rid and rid not in library:
                raise ValueError(f"请为「{name}」重新选择语音规则")
            # 空规则 ID 仅重置展开字段，不绑定规则，运行时不发声。
            fields = _with_rule(fields, library[rid] if rid else RULE_DEFAULTS)
            try:
                normal = self._parse_config({**fields, "custom_tts_models": []})
            except ValueError as exc:
                raise ValueError(f"「{name}」{exc}") from exc
            settings = self._voice_fields(normal)
            rows.append(dict(name=name, enabled=row["enabled"], muted=row["muted"],
                             personas=ps, sessions=ss, all_sessions=row["all_sessions"],
                             preset_id=ref, rule_id=rid,
                             settings={k: settings[k] for k in PLAN_FIELDS}))
        # 只在保存方案时完成迁移。未被引用的旧模型保留原参数，直到首次用于声音。
        used = {v["active_custom_tts_id"] for v in presets}
        for model in models:
            if model["id"] in used:
                for key in ("voice_id", "speed", "volume"):
                    model.pop(key, None)
        return dict(voice_plans=rows, voice_presets=presets, voice_rules=rules, persona_config_version=3,
                    provider_models=[dict(id=k, model=v) for k, v in shared.items()],
                    persona_voices=[])

    def _match_plan(self, pid, event):
        umo, _, _, group = self._extract_event_identity(event)
        for row in self.config.get("voice_plans") or []:
            if not isinstance(row, dict) or row.get("enabled") is not True:
                continue
            sessions = row.get("sessions") or []
            if (row.get("all_sessions") is True or pid in (row.get("personas") or [])
                    or (umo and umo in sessions) or (group and group in sessions)):
                return row
        return None

    def _plan_voice(self, pid, event):
        row = self._match_plan(pid, event)
        off = {"_persona_id": pid, "_source": "未匹配方案", "_enabled": False}
        if not row:
            return off
        name = str(row.get("name", ""))
        if row.get("muted"):
            return {**off, "_source": name + " · 仅发文字", "_muted": True}
        if not row.get("preset_id") or not row.get("rule_id"):
            return {**off, "_source": name + " · 待配置"}
        preset = next((v for v in self.config.get("voice_presets") or []
                       if isinstance(v, dict) and v.get("id") == row["preset_id"]), None)
        settings = row.get("settings")
        if (not preset or not set(SOUND_FIELDS).issubset(preset)
                or not isinstance(settings, dict) or not REQUIRED_PLAN_FIELDS.issubset(settings)):
            return {**off, "_source": name + " · 配置失效"}
        result = self._voice_fields(settings)
        result.update({key: preset.get(key, "") for key in SOUND_FIELDS})
        # 旧声音没有独立的语速和音量，仍由旧模型提供。
        result.update({key: preset[key] for key in ("speed", "volume", "emotion", "pitch") if key in preset})
        provider_id = preset.get("tts_provider_id")
        if not preset.get("active_custom_tts_id"):
            provider = self._connected_provider(provider_id)
            if provider is None:
                return {**off, "_source": name + " · 供应商待选择"}
            result["_protocol"] = self._provider_protocol(provider)
            result["model_id"] = next((r["model"] for r in self.config.get("provider_models") or []
                                       if isinstance(r, dict) and r.get("id") == provider_id and r.get("model")),
                                      preset.get("model_id", ""))
        result.update(_persona_id=pid, _enabled=True, _plan=True, _source=name)
        return result

    def _uses_direct_model(self):
        # 方案的声音选择独立于工具开关。旧版普通模式只走 AstrBot。
        return bool(self._get_active_custom_tts_id() and (
            self._voice.get("_plan") or self._get_enable_advanced_tts()
        ))

    async def _resolve_voice(self, event):
        pid = await self._selected_persona(event)
        return self._plan_voice(pid, event)

    @asynccontextmanager
    async def _voice_scope(self, event):
        # 同一事件跨请求、工具和消息装饰阶段复用快照。不同并发任务独立，退出必还原。
        settings = getattr(event, "_btts_voice_snapshot", None)
        if settings is None:
            settings = await self._resolve_voice(event)
            event._btts_voice_snapshot = settings
        token = self._turn_voice.set(settings)
        try:
            yield
        finally:
            self._turn_voice.reset(token)

    def _voice_enabled(self):
        return bool(self.config.get("enable", True)) and self._voice.get("_enabled", True)

    def _get_advanced(self) -> dict[str, Any]:
        adv = self._voice.get("advanced")
        return adv if isinstance(adv, dict) else {}

    def _invalidate_runtime_caches(self):
        self._compiled_umo_cache.clear()

    def _get_target_language(self) -> str:
        lang = str(self._voice.get("voice_language", "") or "").strip()
        if not lang:
            return "日语"
        if lang.lower() in SAME_LANG_ALIASES or lang in SAME_LANG_ALIASES:
            return SAME_LANG_LABEL
        return lang

    def _is_split_language_mode(self) -> bool:
        lang = self._get_target_language()
        return bool(lang) and lang not in SAME_LANG_ALIASES

    def _get_enable_smart_judge(self) -> bool:
        if "enable_smart_judge" in self._voice:
            return bool(self._voice.get("enable_smart_judge", True))
        legacy_mode = str(self._voice.get("trigger_mode", "smart") or "smart").strip()
        return legacy_mode != "probability"

    @staticmethod
    def _snap_tendency(raw: Any, default: int = 50) -> int:
        if raw in (None, ""):
            return default
        try:
            val = float(raw)
            if not math.isfinite(val):
                return default
        except (TypeError, ValueError):
            return default
        clamped = max(0.0, min(100.0, val))
        snapped = int(round(clamped / 25.0)) * 25
        return snapped if snapped in VALID_TENDENCY_LEVELS else default

    def _get_speak_tendency(self) -> int:
        if "speak_tendency" in self._voice:
            return self._snap_tendency(self._voice.get("speak_tendency"), 50)
        if "trigger_probability" in self._voice and not self._get_enable_smart_judge():
            try:
                prob = float(self._voice.get("trigger_probability", 1.0))
                if math.isfinite(prob):
                    pct = prob * 100.0 if prob <= 1.0 else prob
                    return self._snap_tendency(pct, 50)
            except (TypeError, ValueError):
                pass
        return 50

    @staticmethod
    def _get_tendency_tier(tendency: int) -> tuple[str, str]:
        val = BetterTTSPlugin._snap_tendency(tendency, 50)
        for level, label, rule in SPEAK_TENDENCY_TIERS:
            if val <= level:
                return label, rule
        _, label, rule = SPEAK_TENDENCY_TIERS[-1]
        return label, rule

    def _get_enable_custom_judge(self) -> bool:
        return bool(self._voice.get("enable_custom_judge", False))

    def _get_custom_judge_rules(self) -> str:
        return str(self._voice.get("custom_judge_rules", "") or "").strip()

    def _get_enable_advanced_tts(self) -> bool:
        if "enable_advanced_tts" in self._voice:
            return bool(self._voice.get("enable_advanced_tts", False))
        return bool(self._voice.get("enable_tool_calling", True))

    @staticmethod
    def _normalize_custom_tts_models(raw: Any) -> list[dict[str, Any]]:
        if not isinstance(raw, list):
            return []
        out: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for item in raw:
            if not isinstance(item, dict):
                continue
            mid = str(item.get("id") or "").strip()[:64] or uuid.uuid4().hex[:10]
            if mid in seen_ids:
                mid = uuid.uuid4().hex[:10]
            seen_ids.add(mid)
            protocol = str(item.get("protocol") or "fish_audio").strip().lower()
            if protocol == "nimo":
                protocol = "mimo"
            if protocol not in VALID_CUSTOM_PROTOCOLS:
                protocol = "fish_audio"
            default_names = {
                "fish_audio": "Fish Audio 直连",
                "openai": "OpenAI 兼容直连",
                "minimax": "MiniMax T2A v2",
                "mimo": "小米 MiMo TTS",
            }
            name = str(item.get("name") or "").strip()[:80] or default_names.get(protocol, "自定义 TTS")
            base_url = str(item.get("base_url") or "").strip()[:500]
            api_key = str(item.get("api_key") or "").strip()[:500]
            model = str(item.get("model") or "").strip()[:120]
            voice_id = str(item.get("voice_id") or "").strip()[:200]
            fmt = str(item.get("format") or "mp3").strip().lower()
            if fmt not in VALID_CUSTOM_FORMATS:
                fmt = "mp3"
            try:
                speed = float(item.get("speed", 1.0))
                if not math.isfinite(speed):
                    speed = 1.0
            except (TypeError, ValueError):
                speed = 1.0
            speed = round(max(0.25, min(2.0, speed)), 2)
            try:
                volume = float(item.get("volume", 0.0))
                if not math.isfinite(volume):
                    volume = 0.0
            except (TypeError, ValueError):
                volume = 0.0
            volume = round(max(-20.0, min(20.0, volume)), 1)
            out.append(
                {
                    "id": mid,
                    "name": name,
                    "protocol": protocol,
                    "base_url": base_url,
                    "api_key": api_key,
                    "model": model,
                    "format": fmt,
                    # 仅旧数据和临时合成请求携带这三个字段。
                    **({"voice_id": voice_id} if "voice_id" in item else {}),
                    **({"speed": speed} if "speed" in item else {}),
                    **({"volume": volume} if "volume" in item else {}),
                }
            )
            if len(out) >= 30:
                break
        return out

    def _get_custom_tts_models(self) -> list[dict[str, Any]]:
        return self._normalize_custom_tts_models(self.config.get("custom_tts_models", []))

    def _get_active_custom_tts_id(self) -> str:
        return str(self._voice.get("active_custom_tts_id", "") or "").strip()

    def _get_active_custom_tts_model(self, override_id: str = "") -> dict[str, Any] | None:
        target_id = override_id.strip() or self._get_active_custom_tts_id()
        if not target_id:
            return None
        m = next((m for m in self._get_custom_tts_models() if m["id"] == target_id), None)
        if not m:
            return None
        if not override_id:
            voice = self._voice
            voice_id = str(voice.get("voice_id") or "").strip()
            if voice_id or (voice.get("_plan") and "speed" in voice):
                m["voice_id"] = voice_id
            if voice.get("_plan"):
                m.update({key: voice[key] for key in ("speed", "volume", "emotion") if key in voice})
                if m["protocol"] == "minimax":
                    m["preview_pitch"] = voice.get("pitch", 0)
        return m

    def _get_output_mode(self) -> str:
        mode = str(self._voice.get("output_mode", "voice_then_text") or "voice_then_text").strip()
        return mode if mode in VALID_OUTPUT_MODES else "voice_then_text"

    def _get_enable_text_clean(self) -> bool:
        adv = self._get_advanced()
        if "enable_text_clean" in adv:
            return bool(adv.get("enable_text_clean", True))
        return bool(self._voice.get("enable_text_clean", True))

    def _get_custom_clean_rules(self) -> str:
        adv = self._get_advanced()
        if "custom_clean_rules" in adv:
            return str(adv.get("custom_clean_rules") or "").strip()
        return str(self._voice.get("custom_clean_rules", "") or "").strip()

    def _get_skip_code_and_url(self) -> bool:
        adv = self._get_advanced()
        val = adv.get("skip_code_and_url", True)
        return True if val is None else bool(val)

    def _get_skip_regex_rules(self) -> str:
        adv = self._get_advanced()
        return str(adv.get("skip_regex_rules", "") or "").strip()

    @staticmethod
    def _normalize_umo_list(raw: Any) -> list[str]:
        if not isinstance(raw, list):
            return []
        seen: set[str] = set()
        out: list[str] = []
        for item in raw:
            s = str(item or "").strip()
            if s and s not in seen:
                seen.add(s)
                out.append(s)
                if len(out) >= MAX_UMO_LIST_ITEMS:
                    break
        return out

    def _get_enable_whitelist(self) -> bool:
        return bool(self.config.get("enable_whitelist", False))

    def _get_whitelist_umos(self) -> list[str]:
        return self._normalize_umo_list(self.config.get("whitelist_umos", []))

    def _get_enable_blacklist(self) -> bool:
        return bool(self.config.get("enable_blacklist", False))

    def _get_blacklist_umos(self) -> list[str]:
        return self._normalize_umo_list(self.config.get("blacklist_umos", []))

    def _get_max_voice_length(self) -> int:
        adv = self._get_advanced()
        return self._clamp_int(adv.get("max_voice_length"), 200, 10, 2000)

    def _get_group_cooldown(self) -> int:
        adv = self._get_advanced()
        return self._clamp_int(adv.get("group_cooldown"), 0, 0, 3600)

    def _get_auto_clean_cache(self) -> bool:
        adv = self.config.get("advanced") or {}
        val = adv.get("auto_clean_cache", True)
        return True if val is None else bool(val)

    def _get_custom_prompt_template(self) -> str:
        adv = self._get_advanced()
        return str(adv.get("custom_prompt_template", "") or "").strip()

    def _export_normalized_config(self) -> dict[str, Any]:
        return {
            "enable": bool(self.config.get("enable", True)),
            "default_voice_enabled": bool(self.config.get("default_voice_enabled", True)),
            "voice_id": str(self.config.get("voice_id") or ""),
            "persona_voices": self._profiles(),
            "tts_provider_id": str(self.config.get("tts_provider_id", "") or "").strip(),
            "voice_language": self._get_target_language(),
            "enable_smart_judge": self._get_enable_smart_judge(),
            "speak_tendency": self._get_speak_tendency(),
            "enable_custom_judge": self._get_enable_custom_judge(),
            "custom_judge_rules": self._get_custom_judge_rules(),
            "enable_advanced_tts": self._get_enable_advanced_tts(),
            "single_round_tool": True,  # 兼容 v3 配置，运行时不再使用开关
            "active_custom_tts_id": self._get_active_custom_tts_id(),
            "custom_tts_models": self._get_custom_tts_models(),
            "provider_models": self.config.get("provider_models") or [],
            "output_mode": self._get_output_mode(),
            "enable_whitelist": self._get_enable_whitelist(),
            "whitelist_umos": self._get_whitelist_umos(),
            "enable_blacklist": self._get_enable_blacklist(),
            "blacklist_umos": self._get_blacklist_umos(),
            "advanced": {
                "enable_text_clean": self._get_enable_text_clean(),
                "custom_clean_rules": self._get_custom_clean_rules(),
                "skip_code_and_url": self._get_skip_code_and_url(),
                "skip_regex_rules": self._get_skip_regex_rules(),
                "max_voice_length": self._get_max_voice_length(),
                "group_cooldown": self._get_group_cooldown(),
                "auto_clean_cache": self._get_auto_clean_cache(),
                "custom_prompt_template": self._get_custom_prompt_template(),
            },
        }

    # ------------------------------------------------------------------
    # 黑白名单匹配（预编译 O(1) 缓存 + 兼容 unique_session 隔离对话）
    # ------------------------------------------------------------------

    def _get_compiled_umo_matcher(
        self, cache_key: str, raw_list: list[str]
    ) -> tuple[frozenset[str], frozenset[str], tuple[str, ...]]:
        raw_tuple = tuple(raw_list)
        cached = self._compiled_umo_cache.get(cache_key)
        if cached is not None and cached[0] == raw_tuple:
            return cached[1], cached[2], cached[3]

        exact_umos: set[str] = set()
        pure_ids: set[str] = set()
        wildcards: list[str] = []
        for pat in raw_tuple:
            if "*" in pat or "?" in pat:
                wildcards.append(pat)
            elif ":" not in pat:
                pure_ids.add(pat)
            else:
                exact_umos.add(pat)

        result = (raw_tuple, frozenset(exact_umos), frozenset(pure_ids), tuple(wildcards))
        self._compiled_umo_cache[cache_key] = result
        return result[1], result[2], result[3]

    @staticmethod
    def _matches_compiled_umo(
        umo: str,
        group_id: str,
        sender_id: str,
        canonical_group_umo: str,
        exact_umos: frozenset[str],
        pure_ids: frozenset[str],
        wildcards: tuple[str, ...],
    ) -> bool:
        if umo and umo in exact_umos:
            return True
        if canonical_group_umo and canonical_group_umo in exact_umos:
            return True

        if pure_ids:
            if group_id and group_id in pure_ids:
                return True
            if sender_id and not group_id and sender_id in pure_ids:
                return True
            if umo:
                tail = umo.rsplit(":", 1)[-1]
                if tail in pure_ids:
                    return True

        for pat in wildcards:
            if umo and fnmatch.fnmatch(umo, pat):
                return True
            if canonical_group_umo and fnmatch.fnmatch(canonical_group_umo, pat):
                return True
        return False

    def _is_event_allowed(self, event: AstrMessageEvent) -> bool:
        umo, group_id, sender_id, canonical_group_umo = self._extract_event_identity(event)
        if self._get_enable_blacklist():
            exact, pure, wild = self._get_compiled_umo_matcher(
                "blacklist", self._get_blacklist_umos()
            )
            if self._matches_compiled_umo(
                umo, group_id, sender_id, canonical_group_umo, exact, pure, wild
            ):
                return False
        if self._get_enable_whitelist():
            exact, pure, wild = self._get_compiled_umo_matcher(
                "whitelist", self._get_whitelist_umos()
            )
            if not self._matches_compiled_umo(
                umo, group_id, sender_id, canonical_group_umo, exact, pure, wild
            ):
                return False
        return True

    # ------------------------------------------------------------------
    # 模型提供商检索（严格过滤非对话模型）
    # ------------------------------------------------------------------

    @staticmethod
    def _extract_provider_id_and_type(provider: Any) -> tuple[str, str, str]:
        if isinstance(provider, dict):
            pid = str(provider.get("id", "") or "").strip()
            model = str(provider.get("model", "") or provider.get("type", "") or "").strip()
            ptype = str(provider.get("provider_type", "") or provider.get("type", "") or "").lower()
            return pid, model, ptype

        pid = ""
        model = ""
        ptype = ""
        try:
            if hasattr(provider, "meta") and callable(provider.meta):
                meta = provider.meta()
                pid = str(getattr(meta, "id", "") or "").strip()
                model = str(getattr(meta, "model", "") or getattr(meta, "type", "") or "").strip()
                ptype = str(
                    getattr(meta, "provider_type", "") or getattr(meta, "type", "") or ""
                ).lower()
        except Exception:
            pass
        cfg = getattr(provider, "provider_config", None)
        if isinstance(cfg, dict):
            if not pid:
                pid = str(cfg.get("id", "") or "").strip()
            if not model:
                model = str(cfg.get("model", "") or cfg.get("type", "") or "").strip()
            if not ptype:
                ptype = str(cfg.get("provider_type", "") or cfg.get("type", "") or "").lower()
        if not pid:
            pid = str(getattr(provider, "id", "") or "").strip()
        return pid, model, ptype

    def _extract_provider_entry(self, provider: Any) -> dict[str, str] | None:
        pid, _, _ = self._extract_provider_id_and_type(provider)
        protocol = self._provider_protocol(provider)
        if not pid:
            return None
        default_voice = self._provider_default_voice(provider, protocol) if protocol else ""
        return {"id": pid, "label": pid, "protocol": protocol, "default_voice": default_voice}

    def _list_tts_providers(self) -> list[dict[str, str]]:
        seen: set[str] = set()
        items: list[dict[str, str]] = []
        if hasattr(self.context, "get_all_tts_providers"):
            try:
                for p in self.context.get_all_tts_providers() or []:
                    entry = self._extract_provider_entry(p)
                    if entry and entry["protocol"] and entry["id"] not in seen:
                        seen.add(entry["id"])
                        items.append(entry)
            except Exception:
                pass
        return items

    def _collect_non_chat_provider_ids(self) -> set[str]:
        non_chat_ids: set[str] = set()
        for getter_name in (
            "get_all_tts_providers",
            "get_all_stt_providers",
            "get_all_embedding_providers",
            "get_all_rerank_providers",
            "get_all_decision_providers",
        ):
            getter = getattr(self.context, getter_name, None)
            if callable(getter):
                try:
                    for p in getter() or []:
                        pid, _, _ = self._extract_provider_id_and_type(p)
                        if pid:
                            non_chat_ids.add(pid)
                except Exception:
                    pass
        return non_chat_ids

    def _is_chat_provider(self, provider: Any, non_chat_ids: set[str]) -> bool:
        pid, model, ptype = self._extract_provider_id_and_type(provider)
        if not pid or pid in non_chat_ids:
            return False
        combined = f"{pid} {model} {ptype}".lower()
        if any(kw in ptype for kw in NON_CHAT_KEYWORDS):
            return False
        if any(kw in model.lower() for kw in ("stt", "tts", "whisper", "embedding", "rerank")):
            return False
        if (
            ptype
            and ("chat" not in ptype)
            and any(
                kw in combined
                for kw in ("fishaudio", "edge_tts", "azure_tts", "gpt_sovits", "_stt", "_tts")
            )
        ):
            return False
        return True

    def _list_chat_providers(self) -> list[dict[str, str]]:
        non_chat_ids = self._collect_non_chat_provider_ids()
        seen: set[str] = set()
        items: list[dict[str, str]] = []
        candidates: list[Any] = []

        if hasattr(self.context, "get_all_providers"):
            try:
                candidates.extend(self.context.get_all_providers() or [])
            except Exception:
                pass

        pm = getattr(self.context, "provider_manager", None)
        if pm is not None:
            for attr in ("provider_insts", "providers"):
                val = getattr(pm, attr, None)
                if isinstance(val, list):
                    candidates.extend(val)
                elif isinstance(val, dict):
                    candidates.extend(val.values())

        try:
            global_cfg = self.context.get_config()
            if isinstance(global_cfg, dict):
                for p in global_cfg.get("provider", []) or []:
                    if isinstance(p, dict) and p.get("enable", True):
                        candidates.append(p)
        except Exception:
            pass

        for p in candidates:
            if not self._is_chat_provider(p, non_chat_ids):
                continue
            entry = self._extract_provider_entry(p)
            if entry and entry["id"] not in seen:
                seen.add(entry["id"])
                items.append(entry)
        return items

    def _collect_all_sessions(self) -> list[dict[str, str]]:
        merged: dict[str, dict[str, str]] = {
            k: {
                "umo": str(v.get("umo") or k),
                "name": str(v.get("name") or k),
                "group_id": str(v.get("group_id") or ""),
                "platform": str(v.get("platform") or "未知"),
                "chat_type": str(v.get("chat_type") or "会话"),
            }
            for k, v in self._known_sessions.items()
        }

        conv_mgr = getattr(self.context, "conversation_manager", None) or getattr(
            self.context, "conversations", None
        )
        if conv_mgr is not None:
            for attr in ("session_conversations", "conversations", "umo_to_cid"):
                val = getattr(conv_mgr, attr, None)
                if isinstance(val, dict):
                    for k in val.keys():
                        umo = str(k or "").strip()
                        if ":" in umo and umo not in merged:
                            platform, chat_type, sid = self._parse_umo_info(umo)
                            merged[umo] = {
                                "umo": umo,
                                "name": sid,
                                "platform": platform,
                                "chat_type": chat_type,
                            }

        return sorted(merged.values(), key=lambda x: (x.get("chat_type", ""), x.get("name", "")))

    # ------------------------------------------------------------------
    # 插件独立设置页 Web API（严格输入校验）
    # ------------------------------------------------------------------

    async def api_get_sessions(self):
        return json_response({"sessions": self._collect_all_sessions()})

    async def api_get_config(self):
        return json_response(
            {
                "version": PLUGIN_VERSION,
                "personas": await self._persona_ids(),
                "routing": self._export_routes(),
                "preview_samples": PREVIEW_SAMPLES,
                "config": self._export_normalized_config(),
                "tts_providers": self._list_tts_providers(),
                "sessions": self._collect_all_sessions(),
                "native_tts_enabled": self._is_native_tts_enabled(),
            }
        )

    def _parse_config(self, payload):
        enable = bool(payload.get("enable", True))
        tts_provider_id = str(payload.get("tts_provider_id", "") or "").strip()[:200]

        voice_language = str(payload.get("voice_language", "日语") or "日语").strip()[:64]
        if voice_language.lower() in SAME_LANG_ALIASES or voice_language in SAME_LANG_ALIASES:
            voice_language = SAME_LANG_LABEL

        if "enable_smart_judge" in payload:
            enable_smart_judge = bool(payload.get("enable_smart_judge", True))
        else:
            legacy_mode = str(payload.get("trigger_mode", "smart") or "smart").strip()
            enable_smart_judge = legacy_mode != "probability"

        if "speak_tendency" in payload:
            raw_tendency = payload.get("speak_tendency", 50)
            try:
                fval = float(raw_tendency)
                if not math.isfinite(fval):
                    raise ValueError
                speak_tendency = self._snap_tendency(fval, 50)
            except (TypeError, ValueError):
                raise ValueError("说话倾向必须是 0 / 25 / 50 / 75 / 100 之一")
        elif "trigger_probability" in payload:
            try:
                p_val = float(payload.get("trigger_probability", 1.0))
                if not math.isfinite(p_val):
                    raise ValueError
                pct = int(round(p_val * 100)) if p_val <= 1.0 else int(round(p_val))
                speak_tendency = max(1, min(100, pct))
            except (TypeError, ValueError):
                raise ValueError("说话倾向必须是 1 到 100 之间的有效数字")
        else:
            speak_tendency = 50

        enable_custom_judge = bool(payload.get("enable_custom_judge", False))
        custom_judge_rules = str(payload.get("custom_judge_rules", "") or "").strip()
        if len(custom_judge_rules) > MAX_TEXT_FIELD_LEN:
            raise ValueError(f"自定义判断规则长度不能超过 {MAX_TEXT_FIELD_LEN} 字符")
        if "enable_advanced_tts" in payload:
            enable_advanced_tts = bool(payload.get("enable_advanced_tts", False))
        else:
            enable_advanced_tts = bool(payload.get("enable_tool_calling", True))
        custom_tts_models = self._normalize_custom_tts_models(
            payload["custom_tts_models"] if "custom_tts_models" in payload else self._get_custom_tts_models()
        )
        active_custom_tts_id = str(payload.get("active_custom_tts_id", "") or "").strip()[:64]


        output_mode = str(payload.get("output_mode", "voice_then_text") or "voice_then_text").strip()
        if output_mode not in VALID_OUTPUT_MODES:
            raise ValueError("不支持的消息输出方式")

        enable_whitelist = bool(payload.get("enable_whitelist", False))
        whitelist_umos = self._normalize_umo_list(payload.get("whitelist_umos", []))
        enable_blacklist = bool(payload.get("enable_blacklist", False))
        blacklist_umos = self._normalize_umo_list(payload.get("blacklist_umos", []))

        adv_in = payload.get("advanced")
        if not isinstance(adv_in, dict):
            adv_in = {}

        # 兼容前端新结构（advanced 内）与旧版顶层传入
        if "enable_text_clean" in adv_in:
            enable_text_clean = bool(adv_in.get("enable_text_clean", True))
        else:
            enable_text_clean = bool(payload.get("enable_text_clean", True))

        if "custom_clean_rules" in adv_in:
            custom_clean_rules = str(adv_in.get("custom_clean_rules", "") or "").strip()
        else:
            custom_clean_rules = str(payload.get("custom_clean_rules", "") or "").strip()
        if len(custom_clean_rules) > MAX_TEXT_FIELD_LEN:
            raise ValueError(f"自定义清洗规则长度不能超过 {MAX_TEXT_FIELD_LEN} 字符")
        clean_err = self._validate_custom_clean_rules(custom_clean_rules)
        if clean_err:
            raise ValueError(clean_err)

        raw_max_len = adv_in.get("max_voice_length", "")
        if raw_max_len in (None, ""):
            max_voice_length = 200
        else:
            try:
                max_voice_length = max(10, min(2000, int(raw_max_len)))
            except (TypeError, ValueError):
                raise ValueError("最大语音字数必须是整数")

        raw_cooldown = adv_in.get("group_cooldown", "")
        if raw_cooldown in (None, ""):
            group_cooldown = 0
        else:
            try:
                group_cooldown = max(0, min(3600, int(raw_cooldown)))
            except (TypeError, ValueError):
                raise ValueError("群聊冷却时间必须是整数")

        skip_code_and_url = bool(adv_in.get("skip_code_and_url", True))
        skip_regex_rules = str(adv_in.get("skip_regex_rules", "") or "").strip()
        if len(skip_regex_rules) > MAX_TEXT_FIELD_LEN:
            raise ValueError(f"智能跳过正则规则长度不能超过 {MAX_TEXT_FIELD_LEN} 字符")
        skip_err = self._validate_skip_regex_rules(skip_regex_rules)
        if skip_err:
            raise ValueError(skip_err)

        auto_clean_cache = bool(adv_in.get("auto_clean_cache", True))
        custom_prompt_template = str(adv_in.get("custom_prompt_template", "") or "").strip()
        if len(custom_prompt_template) > MAX_TEXT_FIELD_LEN:
            raise ValueError(f"自定义提示词模板长度不能超过 {MAX_TEXT_FIELD_LEN} 字符")

        parsed = {
            "default_voice_enabled": payload.get("default_voice_enabled", True) is True,
            "voice_id": str(payload.get("voice_id") or "").strip()[:200],
        }
        parsed["enable"] = enable
        parsed["tts_provider_id"] = tts_provider_id
        parsed["voice_language"] = voice_language
        parsed["enable_smart_judge"] = enable_smart_judge
        parsed["speak_tendency"] = speak_tendency
        parsed["enable_custom_judge"] = enable_custom_judge
        parsed["custom_judge_rules"] = custom_judge_rules
        parsed["enable_advanced_tts"] = enable_advanced_tts
        parsed["single_round_tool"] = True
        parsed["active_custom_tts_id"] = active_custom_tts_id
        parsed["custom_tts_models"] = custom_tts_models
        parsed["output_mode"] = output_mode
        parsed["enable_whitelist"] = enable_whitelist
        parsed["whitelist_umos"] = whitelist_umos
        parsed["enable_blacklist"] = enable_blacklist
        parsed["blacklist_umos"] = blacklist_umos
        parsed["advanced"] = {
            "enable_text_clean": enable_text_clean,
            "custom_clean_rules": custom_clean_rules,
            "skip_code_and_url": skip_code_and_url,
            "skip_regex_rules": skip_regex_rules,
            "max_voice_length": max_voice_length,
            "group_cooldown": group_cooldown,
            "auto_clean_cache": auto_clean_cache,
            "custom_prompt_template": custom_prompt_template,
        }

        return parsed

    async def api_save_config(self):
        payload = await web_request.json(default=None)
        if not isinstance(payload, dict):
            return error_response("无效的配置数据格式", status_code=400)

        try:
            parsed = self._parse_config(payload)
            if payload.get("persona_config_version") != 3:
                raise ValueError("请刷新设置页后再保存")
            parsed.update(self._parse_routes(payload, parsed))
        except (ValueError, TypeError, OverflowError) as exc:
            return error_response(str(exc), status_code=400)

        previous = dict(self.config)
        self.config.update(parsed)
        for legacy_key in (
            "session_overrides",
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
            "judge_provider_id",
            "enable_tool_calling",
        ):
            if legacy_key in self.config:
                try:
                    del self.config[legacy_key]
                except Exception:
                    pass

        self._invalidate_runtime_caches()
        try:
            self.config.save_config()
        except Exception:
            self.config.clear()
            self.config.update(previous)
            self._invalidate_runtime_caches()
            return error_response("保存失败，已恢复内存中的原配置", status_code=500)
        return json_response(
            {
                "saved": True,
                "config": self._export_normalized_config(),
                "native_tts_enabled": self._is_native_tts_enabled(),
            }
        )

    async def _translate_for_preview(self, text: str, target_lang: str) -> str:
        if not hasattr(self.context, "llm_generate"):
            return text
        chat_id = ""
        if hasattr(self.context, "get_current_chat_provider_id"):
            try:
                chat_id = str(
                    await self.context.get_current_chat_provider_id(umo="") or ""
                ).strip()
            except Exception:
                chat_id = ""
        if not chat_id:
            chats = self._list_chat_providers()
            if chats:
                chat_id = chats[0]["id"]
        if not chat_id:
            return text

        prompt = (
            f"请把下面这句话转换成自然、口语化的{target_lang}台词，"
            f"只输出转换后的台词本身，不要任何解释、引号或动作描写：\n{text}"
        )
        try:
            resp = await asyncio.wait_for(
                self.context.llm_generate(chat_provider_id=chat_id, prompt=prompt),
                timeout=PREVIEW_TRANSLATE_TIMEOUT_SEC,
            )
            out = str(getattr(resp, "completion_text", "") or "").strip()
            return out if out else text
        except asyncio.TimeoutError:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 试听转换语言超时 ({chat_id})")
            return text
        except Exception as e:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 试听转换语言失败 ({chat_id}): {e}")
            return text

    @staticmethod
    def _build_custom_tts_url(base_url: str, protocol: str) -> str:
        url = (base_url or "").strip().rstrip("/")
        if protocol == "nimo":
            protocol = "mimo"
        default_bases = {
            "fish_audio": "https://api.fish.audio",
            "openai": "https://api.openai.com/v1",
            "minimax": "https://api.minimaxi.com/v1",
            "mimo": "https://api.xiaomimimo.com/v1",
        }
        if not url:
            url = default_bases.get(protocol, "https://api.openai.com/v1")
        elif "://" not in url:
            url = f"https://{url}"
        if not url.lower().startswith(("http://", "https://")):
            raise ValueError("自定义 TTS 接口地址仅支持 http:// 或 https:// 协议")

        if protocol == "fish_audio":
            if url.endswith("/v1/tts"):
                return url
            if url.endswith("/v1"):
                return f"{url}/tts"
            return f"{url}/v1/tts"
        if protocol == "minimax":
            if url.endswith("/t2a_v2"):
                return url
            if url.endswith("/v1"):
                return f"{url}/t2a_v2"
            return f"{url}/v1/t2a_v2"
        if protocol == "mimo":
            if url.endswith("/chat/completions"):
                return url
            if url.endswith("/v1"):
                return f"{url}/chat/completions"
            return f"{url}/v1/chat/completions"
        if url.endswith("/audio/speech"):
            return url
        if url.endswith("/v1"):
            return f"{url}/audio/speech"
        return f"{url}/v1/audio/speech"

    @staticmethod
    def _map_minimax_emotion(emotion: str) -> str:
        emo = str(emotion or "").strip().lower()
        if not emo:
            return ""
        if emo in MINIMAX_EMOTIONS:
            return emo
        if emo in MINIMAX_EMOTION_ALIAS:
            return MINIMAX_EMOTION_ALIAS[emo]
        for token, mapped in MINIMAX_EMOTION_ALIAS.items():
            if token in emo:
                return mapped
        return ""

    @staticmethod
    def _pcm16_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1) -> bytes:
        bits_per_sample = 16
        byte_rate = sample_rate * channels * (bits_per_sample // 8)
        block_align = channels * (bits_per_sample // 8)
        data_size = len(pcm_bytes)
        header = struct.pack(
            "<4sI4s4sIHHIIHH4sI",
            b"RIFF",
            36 + data_size,
            b"WAVE",
            b"fmt ",
            16,
            1,
            channels,
            sample_rate,
            byte_rate,
            block_align,
            bits_per_sample,
            b"data",
            data_size,
        )
        return header + pcm_bytes

    @staticmethod
    def _make_audio_cache_key(
        protocol: str,
        url: str,
        model_name: str,
        voice_id: str,
        speed: float,
        volume: float,
        fmt: str,
        emotion: str,
        text: str,
    ) -> str:
        raw = json.dumps(
            [protocol, url, model_name, voice_id, speed, volume, fmt, emotion, text],
            ensure_ascii=False,
        )
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def _get_cached_audio_bytes(self, cache_key: str) -> tuple[str, bytes] | None:
        now = time.monotonic()
        with self._audio_lru_lock:
            entry = self._audio_lru_cache.get(cache_key)
            if not entry:
                return None
            ts, ext, data = entry
            if now - ts > AUDIO_LRU_CACHE_TTL_SEC:
                self._audio_lru_cache.pop(cache_key, None)
                self._audio_lru_total_bytes = max(0, self._audio_lru_total_bytes - len(data))
                return None
            self._audio_lru_cache.move_to_end(cache_key)
            return ext, data

    def _put_cached_audio_bytes(self, cache_key: str, ext: str, data: bytes) -> None:
        data_len = len(data)
        if not data or data_len > AUDIO_LRU_CACHE_MAX_BYTES:
            return
        now = time.monotonic()
        with self._audio_lru_lock:
            prev = self._audio_lru_cache.pop(cache_key, None)
            if prev is not None:
                self._audio_lru_total_bytes = max(0, self._audio_lru_total_bytes - len(prev[2]))
            self._audio_lru_cache[cache_key] = (now, ext, data)
            self._audio_lru_total_bytes += data_len
            self._audio_lru_cache.move_to_end(cache_key)
            while (
                len(self._audio_lru_cache) > AUDIO_LRU_CACHE_MAX_ITEMS
                or self._audio_lru_total_bytes > AUDIO_LRU_CACHE_MAX_TOTAL_BYTES
            ):
                _, evicted = self._audio_lru_cache.popitem(last=False)
                self._audio_lru_total_bytes = max(0, self._audio_lru_total_bytes - len(evicted[2]))

    def _write_temp_audio_sync(self, audio_bytes: bytes, ext: str) -> str:
        temp_dir = self._get_plugin_temp_dir()
        temp_dir.mkdir(parents=True, exist_ok=True)
        out_path = temp_dir / f"btts_custom_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}.{ext}"
        tmp_path = ""
        try:
            with tempfile.NamedTemporaryFile(
                mode="wb", dir=temp_dir, prefix="btts_tmp_", suffix=f".{ext}", delete=False
            ) as tf:
                tmp_path = tf.name
                tf.write(audio_bytes)
            os.replace(tmp_path, out_path)
            return str(out_path)
        except Exception:
            if tmp_path:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
            raise

    def _get_http_session(self):
        if aiohttp is None:
            return None
        if self._http_session is None or getattr(self._http_session, "closed", True):
            connector = aiohttp.TCPConnector(limit=16, ttl_dns_cache=300)
            self._http_session = aiohttp.ClientSession(connector=connector)
        return self._http_session

    @staticmethod
    def _read_urllib_bytes_limited(resp: Any, max_bytes: int = MAX_PREVIEW_AUDIO_BYTES) -> bytes:
        data = resp.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise RuntimeError(f"自定义 TTS 返回响应超过上限（>{max_bytes // (1024 * 1024)}MB），已拦截")
        return data

    @staticmethod
    async def _read_aiohttp_bytes_limited(resp: Any, max_bytes: int = MAX_PREVIEW_AUDIO_BYTES) -> bytes:
        buf = bytearray()
        async for chunk in resp.content.iter_chunked(65536):
            buf.extend(chunk)
            if len(buf) > max_bytes:
                raise RuntimeError(f"自定义 TTS 返回响应超过上限（>{max_bytes // (1024 * 1024)}MB），已拦截")
        return bytes(buf)

    def _prepare_custom_tts_request(
        self,
        model_cfg: dict[str, Any],
        text: str,
        emotion: str = "",
        speed_override: float | None = None,
    ) -> tuple[str, dict[str, str], bytes, str, str, str, str]:
        protocol = str(model_cfg.get("protocol") or "fish_audio").lower()
        if protocol == "nimo":
            protocol = "mimo"
        url = self._build_custom_tts_url(str(model_cfg.get("base_url") or ""), protocol)
        api_key = str(model_cfg.get("api_key") or "").strip()
        model_name = str(model_cfg.get("model") or "").strip()
        voice_id = str(model_cfg.get("voice_id") or "").strip()
        fmt = str(model_cfg.get("format") or "mp3").lower()
        if fmt not in VALID_CUSTOM_FORMATS:
            fmt = "mp3"

        speed = float(speed_override) if speed_override is not None else float(model_cfg.get("speed", 1.0))
        speed = round(max(0.25, min(2.0, speed)), 2)
        volume = float(model_cfg.get("volume", 0.0))
        emo = str(emotion or model_cfg.get("emotion") or "").strip().strip("()（）").strip()

        cache_key = self._make_audio_cache_key(
            protocol, url, model_name, voice_id, speed, volume, fmt, emo, text
        )

        # 同一地址的不同账号可能使用相同的私有音色 ID。缓存仅在进程内使用。
        account = json.dumps([model_cfg.get("id"), api_key], ensure_ascii=False)
        cache_key += ":" + hashlib.sha256(account.encode("utf-8")).hexdigest()
        if protocol == "minimax" and model_cfg.get("preview_pitch"):
            cache_key += f":pitch:{model_cfg['preview_pitch']}"

        headers: dict[str, str] = {
            "Content-Type": "application/json",
            "User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}",
        }
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
            if protocol == "mimo":
                headers["api-key"] = api_key

        out_ext = fmt
        mimo_fmt = ""
        if protocol == "fish_audio":
            if fmt not in ("mp3", "wav", "opus"):
                fmt = "mp3"
                out_ext = "mp3"
            if model_name:
                headers["model"] = model_name
            final_text = f"({emo}) {text}" if emo and not text.lstrip().startswith("(") else text
            body: dict[str, Any] = {
                "text": final_text,
                "format": fmt,
                "prosody": {"speed": speed, "volume": round(max(-20.0, min(20.0, volume)), 1)},
            }
            if voice_id:
                body["reference_id"] = voice_id
        elif protocol == "minimax":
            mm_fmt = fmt if fmt in ("mp3", "wav", "flac") else "mp3"
            out_ext = mm_fmt
            mm_speed = round(max(0.5, min(2.0, speed)), 2)
            # 物理分贝换算：dB (-20..20) -> 线性倍率 (0.1..10.0)
            mm_vol = round(max(0.1, min(10.0, 10.0 ** (volume / 20.0))), 2)
            voice_setting: dict[str, Any] = {
                "voice_id": voice_id or "female-shaonv",
                "speed": mm_speed,
                "vol": mm_vol,
                "pitch": model_cfg.get("preview_pitch", 0),
            }
            mm_emo = self._map_minimax_emotion(emo)
            if mm_emo:
                voice_setting["emotion"] = mm_emo
            audio_setting: dict[str, Any] = {
                "format": mm_fmt,
                "sample_rate": 32000,
                "channel": 1,
            }
            if mm_fmt == "mp3":
                audio_setting["bitrate"] = 128000
            body = {
                "model": model_name or "speech-2.8-hd",
                "text": text,
                "stream": False,
                "voice_setting": voice_setting,
                "audio_setting": audio_setting,
                "language_boost": "auto",
                "output_format": "hex",
            }
        elif protocol == "mimo":
            mimo_fmt = fmt if fmt in ("mp3", "wav", "pcm16") else "wav"
            out_ext = "wav" if mimo_fmt == "pcm16" else mimo_fmt
            mimo_model = model_name or "mimo-v2.5-tts"
            speed_hint = ""
            if speed >= 1.15:
                speed_hint = "语速偏快"
            elif speed >= 1.05:
                speed_hint = "语速稍快"
            elif speed <= 0.85:
                speed_hint = "语速偏慢"
            elif speed <= 0.95:
                speed_hint = "语速稍慢"

            messages: list[dict[str, str]] = []
            if mimo_model == "mimo-v2.5-tts-voicedesign":
                prompt_parts = [p for p in (voice_id, emo, speed_hint) if p]
                design_prompt = "；".join(prompt_parts) if prompt_parts else "自然、清晰的中文女声"
                messages.append({"role": "user", "content": design_prompt})
            else:
                style_parts = [p for p in (emo, speed_hint) if p]
                if style_parts:
                    messages.append({"role": "user", "content": "；".join(style_parts)})
            messages.append({"role": "assistant", "content": text})
            audio_cfg: dict[str, Any] = {"format": mimo_fmt}
            if mimo_model != "mimo-v2.5-tts-voicedesign":
                audio_cfg["voice"] = voice_id or "mimo_default"
            body = {
                "model": mimo_model,
                "messages": messages,
                "audio": audio_cfg,
            }
        else:
            if fmt not in ("mp3", "wav", "opus", "flac"):
                fmt = "mp3"
                out_ext = "mp3"
            body = {
                "model": model_name or "tts-1",
                "input": text,
                "voice": voice_id or "alloy",
                "response_format": fmt,
                "speed": speed,
            }
            if emo and not body["model"].startswith("tts-1"):
                body["instructions"] = emo

        payload_bytes = json.dumps(body, ensure_ascii=False).encode("utf-8")
        return url, headers, payload_bytes, protocol, out_ext, mimo_fmt, cache_key

    def _parse_custom_tts_response(
        self, protocol: str, raw_resp: bytes, mimo_fmt: str
    ) -> tuple[bytes, str, bool]:
        """解析自定义 TTS 响应，返回 (audio_bytes, download_url, is_mimo_filtered)。"""
        if protocol == "minimax":
            try:
                data = json.loads(raw_resp.decode("utf-8"))
            except Exception as exc:
                raise RuntimeError(f"MiniMax 返回非 JSON 响应: {exc}") from exc
            base_resp = data.get("base_resp") or {}
            mm_code = base_resp.get("status_code")
            if mm_code not in (None, 0):
                raise RuntimeError(
                    f"MiniMax 错误 {mm_code}: {base_resp.get('status_msg', '')}"
                )
            audio_field = (data.get("data") or {}).get("audio") or ""
            if isinstance(audio_field, str) and audio_field.startswith(("http://", "https://")):
                return b"", audio_field, False
            if isinstance(audio_field, str) and audio_field:
                return bytes.fromhex(audio_field), "", False
            raise RuntimeError("MiniMax 未返回有效音频数据")

        if protocol == "mimo":
            try:
                data = json.loads(raw_resp.decode("utf-8"))
            except Exception as exc:
                raise RuntimeError(f"MiMo 返回非 JSON 响应: {exc}") from exc
            choices = data.get("choices")
            choice = (
                choices[0]
                if isinstance(choices, list) and choices and isinstance(choices[0], dict)
                else {}
            )
            msg_obj = choice.get("message") or {}
            msg_content = str(msg_obj.get("content") or "")
            is_filtered = (
                choice.get("finish_reason") == "content_filter"
                or bool(MIMO_CONTENT_FILTER_PATTERN.search(msg_content))
            )
            if is_filtered:
                return b"", "", True
            b64_audio = (msg_obj.get("audio") or {}).get("data") or ""
            if not b64_audio:
                raise RuntimeError("MiMo 返回中未找到音频数据")
            decoded = base64.b64decode(b64_audio)
            if mimo_fmt == "pcm16":
                return self._pcm16_to_wav_bytes(decoded, 24000), "", False
            return decoded, "", False

        return raw_resp, "", False

    def _synthesize_custom_tts_sync(
        self,
        model_cfg: dict[str, Any],
        text: str,
        emotion: str = "",
        speed_override: float | None = None,
        bypass_cache: bool = False,
        max_retries: int = 0,
        total_timeout: float = TTS_TIMEOUT_SEC,
    ) -> str:
        url, headers, payload_bytes, protocol, out_ext, mimo_fmt, cache_key = (
            self._prepare_custom_tts_request(model_cfg, text, emotion, speed_override)
        )
        if not bypass_cache:
            cached = self._get_cached_audio_bytes(cache_key)
            if cached is not None:
                cached_ext, cached_bytes = cached
                return self._write_temp_audio_sync(cached_bytes, cached_ext)

        retry_limit = max(0, int(max_retries))
        deadline = time.monotonic() + max(5.0, float(total_timeout))
        audio_bytes = b""

        for attempt in range(retry_limit + 1):
            remaining = deadline - time.monotonic()
            if remaining < 1.5:
                raise TimeoutError("自定义 TTS 合成超时")
            req_timeout = min(TTS_PER_ATTEMPT_TIMEOUT_SEC, remaining)
            req_obj = urllib.request.Request(url, data=payload_bytes, method="POST")
            for header, value in headers.items():
                req_obj.add_unredirected_header(header, value)
            try:
                with urllib.request.urlopen(req_obj, timeout=req_timeout) as resp:
                    raw_resp = self._read_urllib_bytes_limited(resp)

                audio_bytes, dl_url, is_filtered = self._parse_custom_tts_response(
                    protocol, raw_resp, mimo_fmt
                )
                if is_filtered:
                    if (
                        attempt < retry_limit
                        and (deadline - time.monotonic()) > TTS_RETRY_BACKOFF_SEC + 2.5
                    ):
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] MiMo 触发内容过滤，尝试重试...")
                        time.sleep(TTS_RETRY_BACKOFF_SEC)
                        continue
                    raise RuntimeError("MiMo 请求被内容过滤拦截")
                if dl_url:
                    dl_req = urllib.request.Request(
                        dl_url,
                        headers={"User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}"},
                    )
                    dl_timeout = min(TTS_PER_ATTEMPT_TIMEOUT_SEC, max(2.0, deadline - time.monotonic()))
                    with urllib.request.urlopen(dl_req, timeout=dl_timeout) as dl_resp:
                        audio_bytes = self._read_urllib_bytes_limited(dl_resp)
                break
            except urllib.error.HTTPError as exc:
                err_body = ""
                try:
                    err_body = exc.read(1024).decode("utf-8", errors="replace")[:300]
                except Exception:
                    pass

                if (
                    exc.code in TTS_TRANSIENT_HTTP_CODES
                    and attempt < retry_limit
                    and (deadline - time.monotonic()) > (TTS_RETRY_BACKOFF_SEC * (attempt + 1)) + 2.5
                ):
                    backoff = TTS_RETRY_BACKOFF_SEC * (attempt + 1)
                    logger.warning(
                        f"[{PLUGIN_DISPLAY_NAME}] TTS 遇到瞬时错误 HTTP {exc.code}，{backoff:.1f}s 后第 {attempt + 1} 次重试..."
                    )
                    time.sleep(backoff)
                    continue

                raise RuntimeError(
                    f"自定义 TTS 接口返回 HTTP {exc.code}: {err_body or exc.reason}"
                ) from exc
            except (urllib.error.URLError, TimeoutError, OSError) as exc:
                if (
                    attempt < retry_limit
                    and (deadline - time.monotonic()) > (TTS_RETRY_BACKOFF_SEC * (attempt + 1)) + 2.5
                ):
                    backoff = TTS_RETRY_BACKOFF_SEC * (attempt + 1)
                    logger.warning(
                        f"[{PLUGIN_DISPLAY_NAME}] TTS 网络异常 ({exc})，{backoff:.1f}s 后第 {attempt + 1} 次重试..."
                    )
                    time.sleep(backoff)
                    continue
                raise RuntimeError(f"自定义 TTS 网络请求失败: {exc}") from exc

        if not audio_bytes:
            raise RuntimeError("自定义 TTS 接口返回了空音频数据")

        self._put_cached_audio_bytes(cache_key, out_ext, audio_bytes)
        return self._write_temp_audio_sync(audio_bytes, out_ext)

    async def _synthesize_with_custom_tts(
        self,
        model_cfg: dict[str, Any],
        text: str,
        emotion: str = "",
        speed_override: float | None = None,
        bypass_cache: bool = False,
        max_retries: int = 0,
        total_timeout: float = TTS_TIMEOUT_SEC,
    ) -> str:
        session = self._get_http_session()
        if session is None:
            return await asyncio.to_thread(
                self._synthesize_custom_tts_sync,
                model_cfg,
                text,
                emotion,
                speed_override,
                bypass_cache,
                max_retries,
                total_timeout,
            )

        url, headers, payload_bytes, protocol, out_ext, mimo_fmt, cache_key = (
            self._prepare_custom_tts_request(model_cfg, text, emotion, speed_override)
        )
        if not bypass_cache:
            cached = self._get_cached_audio_bytes(cache_key)
            if cached is not None:
                cached_ext, cached_bytes = cached
                return await asyncio.to_thread(self._write_temp_audio_sync, cached_bytes, cached_ext)

        retry_limit = max(0, int(max_retries))
        deadline = time.monotonic() + max(5.0, float(total_timeout))
        audio_bytes = b""

        for attempt in range(retry_limit + 1):
            remaining = deadline - time.monotonic()
            if remaining < 1.5:
                raise TimeoutError("自定义 TTS 合成超时")
            req_timeout = aiohttp.ClientTimeout(total=min(TTS_PER_ATTEMPT_TIMEOUT_SEC, remaining))
            try:
                async with session.post(
                    url, data=payload_bytes, headers=headers, timeout=req_timeout, allow_redirects=False
                ) as resp:
                    if 300 <= resp.status < 400:
                        raise RuntimeError("请填写最终的 TTS 接口地址")
                    if resp.status >= 400:
                        err_body = (await resp.content.read(1024)).decode("utf-8", errors="replace")[:300]
                        if (
                            resp.status in TTS_TRANSIENT_HTTP_CODES
                            and attempt < retry_limit
                            and (deadline - time.monotonic()) > (TTS_RETRY_BACKOFF_SEC * (attempt + 1)) + 2.5
                        ):
                            backoff = TTS_RETRY_BACKOFF_SEC * (attempt + 1)
                            logger.warning(
                                f"[{PLUGIN_DISPLAY_NAME}] TTS 遇到瞬时错误 HTTP {resp.status}，{backoff:.1f}s 后第 {attempt + 1} 次重试..."
                            )
                            await asyncio.sleep(backoff)
                            continue
                        raise RuntimeError(
                            f"自定义 TTS 接口返回 HTTP {resp.status}: {err_body or resp.reason}"
                        )
                    raw_resp = await self._read_aiohttp_bytes_limited(resp)

                audio_bytes, dl_url, is_filtered = self._parse_custom_tts_response(
                    protocol, raw_resp, mimo_fmt
                )
                if is_filtered:
                    if (
                        attempt < retry_limit
                        and (deadline - time.monotonic()) > TTS_RETRY_BACKOFF_SEC + 2.5
                    ):
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] MiMo 触发内容过滤，尝试重试...")
                        await asyncio.sleep(TTS_RETRY_BACKOFF_SEC)
                        continue
                    raise RuntimeError("MiMo 请求被内容过滤拦截")
                if dl_url:
                    dl_timeout = aiohttp.ClientTimeout(
                        total=min(TTS_PER_ATTEMPT_TIMEOUT_SEC, max(2.0, deadline - time.monotonic()))
                    )
                    async with session.get(
                        dl_url,
                        headers={"User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}"},
                        timeout=dl_timeout,
                    ) as dl_resp:
                        if dl_resp.status >= 400:
                            raise RuntimeError(f"MiniMax 音频下载失败 HTTP {dl_resp.status}")
                        audio_bytes = await self._read_aiohttp_bytes_limited(dl_resp)
                break
            except (aiohttp.ClientError, asyncio.TimeoutError, TimeoutError, OSError) as exc:
                if (
                    attempt < retry_limit
                    and (deadline - time.monotonic()) > (TTS_RETRY_BACKOFF_SEC * (attempt + 1)) + 2.5
                ):
                    backoff = TTS_RETRY_BACKOFF_SEC * (attempt + 1)
                    logger.warning(
                        f"[{PLUGIN_DISPLAY_NAME}] TTS 网络异常 ({exc})，{backoff:.1f}s 后第 {attempt + 1} 次重试..."
                    )
                    await asyncio.sleep(backoff)
                    continue
                raise RuntimeError(f"自定义 TTS 网络请求失败: {exc}") from exc

        if not audio_bytes:
            raise RuntimeError("自定义 TTS 接口返回了空音频数据")

        self._put_cached_audio_bytes(cache_key, out_ext, audio_bytes)
        return await asyncio.to_thread(self._write_temp_audio_sync, audio_bytes, out_ext)

    def _build_minimax_ping_params(self, model_cfg: dict[str, Any]) -> tuple[str, dict[str, str], bytes]:
        base = str(model_cfg.get("base_url") or "https://api.minimaxi.com/v1").strip().rstrip("/")
        if "://" not in base:
            base = f"https://{base}"
        if not base.lower().startswith(("http://", "https://")):
            raise ValueError("MiniMax 接口地址仅支持 http:// 或 https://")
        if base.endswith("/t2a_v2"):
            probe_url = base[: -len("/t2a_v2")] + "/get_voice"
        elif base.endswith("/v1"):
            probe_url = f"{base}/get_voice"
        else:
            probe_url = f"{base}/v1/get_voice"
        api_key = str(model_cfg.get("api_key") or "").strip()
        if not api_key:
            raise ValueError("MiniMax 需要填写 API Key")
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}",
        }
        payload = json.dumps({"voice_type": "all"}).encode("utf-8")
        return probe_url, headers, payload

    @staticmethod
    def _parse_minimax_ping_data(data: dict[str, Any]) -> dict[str, Any]:
        base_resp = data.get("base_resp") or {}
        if base_resp.get("status_code") not in (None, 0):
            raise RuntimeError(
                f"MiniMax 错误 {base_resp.get('status_code')}: {base_resp.get('status_msg', '')}"
            )
        sys_cnt = len(data.get("system_voice") or [])
        clone_cnt = len(data.get("voice_cloning") or [])
        return {"detail": f"可用音色：系统 {sys_cnt} 个 / 克隆 {clone_cnt} 个"}

    def _ping_minimax_sync(self, model_cfg: dict[str, Any]) -> dict[str, Any]:
        probe_url, headers, payload = self._build_minimax_ping_params(model_cfg)
        req_obj = urllib.request.Request(probe_url, data=payload, method="POST")
        for header, value in headers.items():
            req_obj.add_unredirected_header(header, value)
        try:
            with urllib.request.urlopen(req_obj, timeout=10.0) as resp:
                data = json.loads(self._read_urllib_bytes_limited(resp).decode("utf-8"))
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read(1024).decode("utf-8", errors="replace")[:300]
            except Exception:
                pass
            raise RuntimeError(f"MiniMax HTTP {exc.code}: {err_body or exc.reason}") from exc
        return self._parse_minimax_ping_data(data)

    async def _ping_minimax_async(self, model_cfg: dict[str, Any]) -> dict[str, Any]:
        session = self._get_http_session()
        if session is None:
            return await asyncio.to_thread(self._ping_minimax_sync, model_cfg)
        probe_url, headers, payload = self._build_minimax_ping_params(model_cfg)
        timeout = aiohttp.ClientTimeout(total=10.0)
        async with session.post(probe_url, data=payload, headers=headers, timeout=timeout, allow_redirects=False) as resp:
            if resp.status >= 400:
                err_body = (await resp.content.read(1024)).decode("utf-8", errors="replace")[:300]
                raise RuntimeError(f"MiniMax HTTP {resp.status}: {err_body or resp.reason}")
            raw = await self._read_aiohttp_bytes_limited(resp)
            data = json.loads(raw.decode("utf-8"))
        return self._parse_minimax_ping_data(data)

    async def _discover_models(self, cfg):
        """只查询提供兼容模型目录的协议。目录成功不代表具备合成权限。"""
        session = self._get_http_session()
        if session is None:
            return []
        endpoint = self._build_custom_tts_url(cfg["base_url"], cfg["protocol"])
        parts = 2 if cfg["protocol"] in ("openai", "mimo") else 1
        url = endpoint.rsplit("/", parts)[0] + "/models"
        headers = {"Accept": "application/json"}
        key = cfg.get("api_key")
        if key:
            headers["Authorization"] = "Bearer " + key
            if cfg["protocol"] == "mimo":
                headers["api-key"] = key
        async with session.get(url, headers=headers, allow_redirects=False,
                               timeout=aiohttp.ClientTimeout(total=5)) as resp:
            if resp.status != 200:
                return []
            raw = await self._read_aiohttp_bytes_limited(resp, 2 * 1024 * 1024)
        data = json.loads(raw)
        rows = data.get("data", data.get("models")) if isinstance(data, dict) else data
        if not isinstance(rows, list):
            return []
        ids = {}
        for row in rows:
            name = row.get("id") if isinstance(row, dict) else row
            if isinstance(name, str) and 0 < len(name.strip()) <= 120 and name != key:
                ids[name.strip()] = None
        return sorted(ids, key=lambda n: (not re.search(r"tts|speech|voice|cosy|audio", n, re.I), n.lower()))[:500]

    async def api_ping_custom_tts(self):
        try:
            return await asyncio.wait_for(self._test_connection(), timeout=19)
        except asyncio.TimeoutError:
            return error_response("连接测试超时，请稍后重试", status_code=504)

    async def _test_connection(self):
        payload = await web_request.json(default=None)
        if not isinstance(payload, dict):
            return error_response("无效的请求数据", status_code=400)
        hosted = payload.get("tts_provider_id")
        if hosted:
            provider = self._connected_provider(hosted)
            if provider is None:
                return error_response("供应商不可用", status_code=400)
            try:
                model_cfg = self._connection_request(provider, {"model_id": payload.get("model_id")})
            except ValueError:
                return error_response("请检查 AstrBot 供应商地址", status_code=400)
        else:
            normalized = self._normalize_custom_tts_models([payload.get("custom_tts_model")])
            if not normalized:
                return error_response("缺少连接参数", status_code=400)
            model_cfg = normalized[0]
        if not model_cfg.get("base_url"):
            return error_response("请先填写 API 地址", status_code=400)

        t0 = time.monotonic()
        audio_path = ""
        try:
            try:
                models = await asyncio.wait_for(self._discover_models(model_cfg), timeout=5)
            except Exception:
                models = []
            if models:
                return json_response({"ok": True, "models": models,
                                      "latency_ms": int((time.monotonic() - t0) * 1000)})
            if model_cfg.get("protocol") == "minimax":
                info = await asyncio.wait_for(
                    self._ping_minimax_async(model_cfg),
                    timeout=12.0,
                )
                latency_ms = int((time.monotonic() - t0) * 1000)
                return json_response({"ok": True, "latency_ms": latency_ms, **info})

            async with self._tts_semaphore:
                audio_path = await asyncio.wait_for(
                    self._synthesize_with_custom_tts(
                        model_cfg,
                        "你好",
                        bypass_cache=True,
                        max_retries=0,
                        total_timeout=12.0,
                    ),
                    timeout=13.0,
                )
            latency_ms = int((time.monotonic() - t0) * 1000)
            size_kb = round(Path(audio_path).stat().st_size / 1024, 1) if audio_path and os.path.isfile(audio_path) else 0
            return json_response({"ok": True, "latency_ms": latency_ms, "detail": f"已返回 {size_kb} KB 音频"})
        except asyncio.TimeoutError:
            return error_response("连通测试超时（>12s），请检查接口地址或网络", status_code=504)
        except Exception as e:
            return error_response("连接测试失败，请检查地址、密钥及模型 ID", status_code=500)
        finally:
            if audio_path:
                await asyncio.to_thread(self._safe_remove_file_sync, audio_path)

    @staticmethod
    def _read_preview_audio_sync(audio_path: str) -> tuple[bytes | None, str | None]:
        p = Path(audio_path)
        if not p.is_file():
            return None, "TTS 模型未返回有效音频文件"
        size = p.stat().st_size
        if size <= 0:
            return None, "TTS 返回了空音频文件"
        if size > MAX_PREVIEW_AUDIO_BYTES:
            return None, "生成的试听音频过大，已拦截"
        return p.read_bytes(), None

    async def api_preview_tts(self):
        try:
            return await asyncio.wait_for(self._preview_request(), timeout=35)
        except asyncio.TimeoutError:
            return error_response("试听超时，请稍后重试", status_code=504)

    async def _preview_request(self):
        payload = await web_request.json(default=None)
        if not isinstance(payload, dict):
            return error_response("无效的请求数据", status_code=400)

        # 试听使用独立参数，兼容旧版请求中附带的清洗规则。
        adv = payload.get("advanced")
        if not isinstance(adv, dict):
            return await self._preview_voice(payload)
        try:
            parsed = self._parse_config({"advanced": adv, "custom_tts_models": []})
        except (TypeError, ValueError, OverflowError) as exc:
            return error_response(str(exc), status_code=400)
        token = self._turn_voice.set(parsed)
        try:
            return await self._preview_voice(payload)
        finally:
            self._turn_voice.reset(token)

    async def _preview_voice(self, payload):
        use_advanced = bool(payload.get("enable_advanced_tts", self._get_enable_advanced_tts()))
        provider_id = str(payload.get("tts_provider_id", "") or "").strip()
        if not use_advanced and not self._connected_provider(provider_id):
            return error_response("请先选择可用的语音供应商", status_code=400)
        raw_text = str(payload.get("text", "") or "").strip()[:500]
        target_lang = str(
            payload.get("voice_language", "") or self._get_target_language()
        ).strip()[:64]
        if target_lang.lower() in SAME_LANG_ALIASES or target_lang in SAME_LANG_ALIASES:
            target_lang = SAME_LANG_LABEL

        if raw_text and raw_text == PREVIEW_SAMPLES.get(target_lang):
            # 内置台词已经使用目标语言，不需要额外调用翻译模型。
            speech_text = raw_text
        elif not raw_text:
            if target_lang in PREVIEW_SAMPLES:
                speech_text = PREVIEW_SAMPLES[target_lang]
            else:
                speech_text = await self._translate_for_preview(
                    "你好呀，这是一段语音试听测试。", target_lang
                )
        elif target_lang not in (SAME_LANG_LABEL, "中文"):
            speech_text = await self._translate_for_preview(raw_text, target_lang)
        else:
            speech_text = raw_text

        if self._get_enable_text_clean():
            speech_text = self._clean_speech_text(speech_text)
        if not speech_text or not MEANINGFUL_SPEECH_PATTERN.search(speech_text):
            return error_response("清洗后没有可朗读的有效文本，请换一句试试", status_code=400)
        if len(speech_text) > 300:
            speech_text = speech_text[:300]

        custom_id = str(payload.get("custom_tts_id", "") or "").strip()
        custom_model = self._get_active_custom_tts_model(custom_id) if use_advanced else None
        inline_custom = payload.get("custom_tts_model")
        if use_advanced and isinstance(inline_custom, dict):
            normalized = self._normalize_custom_tts_models([inline_custom])
            if normalized:
                custom_model = normalized[0]
                if custom_model["protocol"] == "minimax":
                    custom_model["preview_pitch"] = self._clamp_int(payload.get("pitch"), 0, -12, 12)

        if use_advanced and custom_id and not custom_model:
            return error_response("请重新选择自定义模型", status_code=400)
        audio_path = None
        try:
            if use_advanced and custom_model:
                async with self._tts_semaphore:
                    audio_path = await asyncio.wait_for(
                        self._synthesize_with_custom_tts(
                            custom_model, speech_text, emotion=str(payload.get("emotion") or "")[:120]
                        ),
                        timeout=TTS_TIMEOUT_SEC,
                    )
            else:
                tts_provider = self._connected_provider(provider_id)
                if not tts_provider:
                    return error_response("未找到可用的语音模型，请检查声音设置", status_code=400)
                options = payload.get("voice_options")
                async with self._tts_semaphore:
                    audio_path = await asyncio.wait_for(
                        self._provider_audio(tts_provider, speech_text,
                                             options=options if isinstance(options, dict) else {},
                                             emotion=payload.get("emotion"), pitch=payload.get("pitch")),
                        timeout=TTS_TIMEOUT_SEC,
                    )
            if not audio_path:
                return error_response("TTS 模型未返回有效音频文件", status_code=500)
            audio_bytes, err = await asyncio.to_thread(self._read_preview_audio_sync, audio_path)
            if err or not audio_bytes:
                return error_response(err or "读取音频失败", status_code=500)
            ext = Path(audio_path).suffix.lower()
            mime = AUDIO_MIME_MAP.get(ext) or mimetypes.guess_type(audio_path)[0] or "audio/wav"
            return json_response(
                {
                    "mime": mime,
                    "audio_base64": base64.b64encode(audio_bytes).decode("ascii"),
                    "text_used": speech_text,
                }
            )
        except asyncio.TimeoutError:
            return error_response("试听合成超时，请检查 TTS 供应商连接", status_code=504)
        except Exception as e:
            logger.error(f"[{PLUGIN_DISPLAY_NAME}] 试听合成失败:\n{traceback.format_exc()}")
            return error_response(f"试听合成失败：{e}", status_code=500)
        finally:
            if audio_path:
                await asyncio.to_thread(self._safe_remove_file_sync, audio_path)

    # ------------------------------------------------------------------
    # 安全临时音频缓存清理（路径校验 + 同路径去重 + 异步卸载）
    # ------------------------------------------------------------------

    def _is_safe_temp_audio_path(self, path_str: str) -> bool:
        if not path_str:
            return False
        try:
            p = Path(path_str).resolve()
            if p.suffix.lower() not in AUDIO_CACHE_EXTS:
                return False
            allowed_roots = (
                self._get_temp_dir().resolve(),
                Path(tempfile.gettempdir()).resolve(),
            )
            return any(root in p.parents for root in allowed_roots)
        except Exception:
            return False

    def _safe_remove_file_sync(self, path_str: str):
        if not self._is_safe_temp_audio_path(path_str):
            return
        try:
            p = Path(path_str)
            if p.is_file():
                p.unlink()
        except Exception:
            pass

    def _remove_audio_files_sync(self, paths: list[str]):
        for p in paths:
            self._safe_remove_file_sync(p)

    def _cleanup_stale_audio_cache_sync(self) -> int:
        now = time.time()
        removed = 0
        targets = (
            (self._get_plugin_temp_dir(), False),
            (self._get_temp_dir(), True),
        )
        for directory, prefix_only in targets:
            if not directory.is_dir():
                continue
            try:
                for item in directory.iterdir():
                    if not item.is_file() or item.suffix.lower() not in AUDIO_CACHE_EXTS:
                        continue
                    if prefix_only and not item.name.startswith("btts_"):
                        continue
                    try:
                        if (now - item.stat().st_mtime) > STALE_CACHE_AGE_SEC:
                            item.unlink()
                            removed += 1
                    except Exception:
                        pass
            except Exception:
                pass
        return removed

    async def _cleanup_stale_audio_cache_async(self):
        removed = await asyncio.to_thread(self._cleanup_stale_audio_cache_sync)
        if removed:
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 启动清理了 {removed} 个陈旧 TTS 音频缓存。")

    async def _delayed_remove_file(self, path_str: str, delay: float):
        try:
            await asyncio.sleep(delay)
            await asyncio.to_thread(self._safe_remove_file_sync, path_str)
        except asyncio.CancelledError:
            pass
        except Exception:
            pass
        finally:
            current = asyncio.current_task()
            if self._pending_cleanup_tasks.get(path_str) is current:
                self._pending_cleanup_tasks.pop(path_str, None)

    def _schedule_cache_cleanup(self, path_str: str, delay: float = CACHE_DELETE_DELAY_SEC):
        if not path_str or not self._get_auto_clean_cache():
            return
        if not self._is_safe_temp_audio_path(path_str):
            return
        # 若同一路径已有更晚的兜底任务，取消旧任务避免重复挂起
        prev_task = self._pending_cleanup_tasks.get(path_str)
        if prev_task and not prev_task.done():
            prev_task.cancel()
        try:
            task = asyncio.create_task(self._delayed_remove_file(path_str, delay=delay))
            self._pending_cleanup_tasks[path_str] = task
        except RuntimeError:
            pass

    def _cancel_cache_cleanup(self, path_str: str):
        if not path_str:
            return
        prev_task = self._pending_cleanup_tasks.pop(path_str, None)
        if prev_task and not prev_task.done():
            prev_task.cancel()

    # ------------------------------------------------------------------
    # TTS 供应商解析与预编译文本清洗
    # ------------------------------------------------------------------

    @staticmethod
    def _provider_protocol(provider) -> str:
        # AstrBot 4.30.5。只识别已核对的适配器，不根据用户填写的名称猜测。
        cfg = getattr(provider, "provider_config", None)
        kind = cfg.get("type") if isinstance(cfg, dict) else None
        return {
            "fishaudio_tts_api": "fish_audio", "minimax_tts_api": "minimax",
            "mimo_tts_api": "mimo", "openai_tts_api": "openai",
        }.get(kind, "")

    @staticmethod
    def _provider_default_voice(provider: Any, proto: str) -> str:
        """读取 AstrBot 后台 TTS 供应商已配置的音色，留空时作为默认音色回退。"""
        cfg = getattr(provider, "provider_config", None)
        if not isinstance(cfg, dict):
            cfg = {}
        candidates: list[Any] = []
        if proto == "fish_audio":
            candidates.extend([
                cfg.get("fishaudio-tts-reference-id"),
                getattr(provider, "reference_id", ""),
                cfg.get("reference_id"),
                cfg.get("voice_id"),
            ])
        elif proto == "minimax":
            vs = getattr(provider, "voice_setting", None)
            if isinstance(vs, dict):
                candidates.append(vs.get("voice_id"))
            for key in ("minimax-tts-voice-setting", "voice_setting"):
                raw_vs = cfg.get(key)
                if isinstance(raw_vs, dict):
                    candidates.append(raw_vs.get("voice_id"))
                elif isinstance(raw_vs, str) and raw_vs.strip():
                    try:
                        parsed = json.loads(raw_vs)
                        if isinstance(parsed, dict):
                            candidates.append(parsed.get("voice_id"))
                    except Exception:
                        pass
            candidates.extend([
                cfg.get("minimax-tts-voice-id"),
                cfg.get("voice_id"),
                getattr(provider, "voice_id", ""),
                cfg.get("voice"),
            ])
        elif proto == "mimo":
            candidates.extend([
                cfg.get("mimo-tts-voice"),
                cfg.get("voice"),
                cfg.get("voice_id"),
                getattr(provider, "voice", ""),
                getattr(provider, "voice_id", ""),
            ])
        elif proto == "openai":
            candidates.extend([
                cfg.get("openai-tts-voice"),
                cfg.get("voice"),
                getattr(provider, "voice", ""),
                cfg.get("voice_id"),
            ])
        for item in candidates:
            val = str(item or "").strip()
            if val:
                return val[:200]
        return ""

    def _connected_provider(self, provider_id):
        """只接受已启用、协议受支持的 TTS 连接，禁止回退到第一个供应商。"""
        if not provider_id:
            return None
        try:
            for provider in self.context.get_all_tts_providers() or []:
                entry = self._extract_provider_entry(provider)
                if entry and entry["protocol"] and entry["id"] == provider_id:
                    return provider
        except Exception:
            logger.warning("读取 AstrBot 语音连接失败")
        return None

    def _connection_request(self, provider, opts):
        # 仅后端读取连接凭据。页面不能覆盖请求地址、协议、密钥或请求头。
        proto = self._provider_protocol(provider)
        if not proto:
            raise ValueError("请选择支持的语音供应商")
        cfg = provider.provider_config
        base = str(cfg.get("api_base") or getattr(provider, "api_base", "") or "").strip()
        if not base and proto == "openai":
            base = str(getattr(getattr(provider, "client", None), "base_url", "") or "")
        if not base.startswith(("http://", "https://")):
            raise ValueError("请在 AstrBot 检查语音供应商的 API 地址")
        defaults = {"fish_audio": "s1", "minimax": "speech-2.8-hd",
                    "openai": "gpt-4o-mini-tts", "mimo": "mimo-v2.5-tts"}
        model = str(opts.get("model_id") or "").strip()[:120] or defaults[proto]
        pid, _, _ = self._extract_provider_id_and_type(provider)
        voice_id = str(opts.get("voice_id") or "").strip()[:200]
        if not voice_id:
            voice_id = self._provider_default_voice(provider, proto)
        return dict(id="host:" + pid, protocol=proto, base_url=base, api_key=str(cfg.get("api_key") or "").strip(),
                    model=model, format="wav" if proto == "mimo" else "mp3",
                    voice_id=voice_id,
                    speed=opts.get("speed") if opts.get("speed") is not None else 1.0,
                    volume=opts.get("volume") if opts.get("volume") is not None else 0.0)

    async def _provider_audio(self, provider, text, *, options=None, emotion="", speed=None,
                              pitch=None, max_retries=0, total_timeout=TTS_TIMEOUT_SEC):
        opts = self._voice if options is None else options
        model = self._connection_request(provider, opts)
        if pitch is None:
            pitch = opts.get("pitch")
        if not emotion:
            emotion = opts.get("emotion", "")
        if model["protocol"] == "minimax" and pitch is not None:
            model["preview_pitch"] = self._clamp_int(pitch, 0, -12, 12)
        try:
            return await self._synthesize_with_custom_tts(
                model, text, emotion=str(emotion or "")[:120], speed_override=speed,
                max_retries=max_retries, total_timeout=total_timeout,
            )
        except asyncio.TimeoutError:
            raise
        except Exception:
            # 供应商错误响应可能包含请求凭据，避免向页面或日志转发。
            raise RuntimeError("合成失败，请检查 API 连接、模型和音色 ID") from None

    @staticmethod
    def _detect_dangerous_regex(pat: str) -> tuple[bool, list[tuple[str, str]]]:
        if not pat:
            return False, []
        warnings: list[tuple[str, str]] = []
        for check_re, name, desc in DANGEROUS_REGEX_PATTERNS:
            if check_re.search(pat):
                warnings.append((name, desc))
        if len(pat) > 500:
            warnings.append(("过长正则", f"长度 {len(pat)} 字符，可能影响匹配性能"))
        q_count = len(REGEX_QUANTIFIER_PATTERN.findall(pat))
        if q_count > 10:
            warnings.append(("过多量词", f"包含 {q_count} 个量词，可能引发回溯开销"))
        has_critical = any(name in CRITICAL_DANGER_REGEX_NAMES for name, _ in warnings)
        return has_critical, warnings

    @classmethod
    def _validate_custom_clean_rules(cls, raw_rules: str) -> str | None:
        if not raw_rules:
            return None
        for idx, raw_line in enumerate(raw_rules.splitlines(), 1):
            rule = raw_line.strip()
            if not rule or rule.startswith("#"):
                continue
            pat = rule.split("=>", 1)[0].strip() if "=>" in rule else rule
            if not pat:
                continue
            has_critical, warnings = cls._detect_dangerous_regex(pat)
            if has_critical:
                names = "、".join(w[0] for w in warnings if w[0] in CRITICAL_DANGER_REGEX_NAMES)
                return f"自定义清洗规则第 {idx} 行存在回溯风险（{names}），可能导致卡顿，已拦截"
        return None

    @classmethod
    def _validate_skip_regex_rules(cls, raw_rules: str) -> str | None:
        if not raw_rules:
            return None
        for idx, raw_line in enumerate(raw_rules.splitlines(), 1):
            rule = raw_line.strip()
            if not rule or rule.startswith("#"):
                continue
            has_critical, warnings = cls._detect_dangerous_regex(rule)
            if has_critical:
                names = "、".join(w[0] for w in warnings if w[0] in CRITICAL_DANGER_REGEX_NAMES)
                return f"智能跳过正则第 {idx} 行存在回溯风险（{names}），可能导致卡顿，已拦截"
        return None

    def _get_compiled_clean_rules(
        self,
    ) -> tuple[tuple[re.Pattern[str] | None, str, str], ...]:
        raw_rules = self._get_custom_clean_rules()
        if raw_rules == self._compiled_clean_rules_src:
            return self._compiled_clean_rules

        compiled: list[tuple[re.Pattern[str] | None, str, str]] = []
        for idx, line in enumerate(raw_rules.splitlines(), 1):
            rule = line.strip()
            if not rule or rule.startswith("#"):
                continue
            if "=>" in rule:
                pat, repl = rule.split("=>", 1)
                pat = pat.strip()
                repl = repl.strip()
            else:
                pat, repl = rule, ""
            if not pat:
                continue
            has_critical, warnings = self._detect_dangerous_regex(pat)
            if has_critical:
                names = "、".join(w[0] for w in warnings if w[0] in CRITICAL_DANGER_REGEX_NAMES)
                logger.warning(
                    f"[{PLUGIN_DISPLAY_NAME}] 自定义清洗规则第 {idx} 行命中危险正则 ({names})，已降级为普通文本匹配以避免 ReDoS。"
                )
                compiled.append((None, pat, repl))
                continue
            if warnings:
                logger.warning(
                    f"[{PLUGIN_DISPLAY_NAME}] 自定义清洗规则第 {idx} 行存在潜在性能风险: "
                    + "; ".join(f"{n}({d})" for n, d in warnings)
                )
            try:
                compiled.append((re.compile(pat), pat, repl))
            except re.error:
                compiled.append((None, pat, repl))

        self._compiled_clean_rules_src = raw_rules
        self._compiled_clean_rules = tuple(compiled)
        return self._compiled_clean_rules

    def _clean_speech_text(self, text: str) -> str:
        if not text:
            return ""
        cleaned = text

        for regex, raw_pat, repl in self._get_compiled_clean_rules():
            if regex is not None:
                cleaned = regex.sub(repl, cleaned)
            else:
                cleaned = cleaned.replace(raw_pat, repl)

        if self._get_enable_text_clean():
            cleaned = CODE_BLOCK_PATTERN.sub(" ", cleaned)
            cleaned = MD_LINK_PATTERN.sub(r"\1", cleaned)
            cleaned = URL_PATTERN.sub(" ", cleaned)
            cleaned = INLINE_CODE_PATTERN.sub(r"\1", cleaned)
            cleaned = MD_BOLD_PATTERN.sub(r"\1", cleaned)
            cleaned = STAR_ACTION_PATTERN.sub(" ", cleaned)
            cleaned = MD_HEADING_QUOTE_PATTERN.sub("", cleaned)
            cleaned = MD_EMPHASIS_PATTERN.sub("", cleaned)

        return WHITESPACE_PATTERN.sub(" ", cleaned).strip()

    # ------------------------------------------------------------------
    # 群聊冷却（隔离对话兼容 + 并发原子占位 + 失败回滚）
    # ------------------------------------------------------------------

    def _get_group_key(self, event: AstrMessageEvent) -> str:
        umo, group_id, _, _ = self._extract_event_identity(event)
        if group_id:
            return self._get_rhythm_key(event)
        if ":GroupMessage:" in umo or ":group:" in umo.lower():
            return umo
        return ""

    def _prune_expired_cooldowns(self, now: float):
        if len(self._group_last_voice_ts) < 256:
            return
        expired = [k for k, ts in self._group_last_voice_ts.items() if (now - ts) >= 3600]
        for k in expired:
            self._group_last_voice_ts.pop(k, None)

    def _is_group_in_cooldown(self, event: AstrMessageEvent) -> bool:
        cooldown = self._get_group_cooldown()
        if cooldown <= 0:
            return False
        gkey = self._get_group_key(event)
        if not gkey:
            return False
        last_ts = self._group_last_voice_ts.get(gkey)
        return last_ts is not None and (time.monotonic() - last_ts) < cooldown

    def _try_reserve_group_cooldown(
        self, event: AstrMessageEvent
    ) -> tuple[bool, str, tuple[float, float | None] | None]:
        """原子预占群冷却时间槽，防止高并发群聊多条消息同时绕过冷却。"""
        cooldown = self._get_group_cooldown()
        if cooldown <= 0:
            return True, "", None
        gkey = self._get_group_key(event)
        if not gkey:
            return True, "", None
        now = time.monotonic()
        self._prune_expired_cooldowns(now)
        prev_ts = self._group_last_voice_ts.get(gkey)
        if prev_ts is not None and (now - prev_ts) < cooldown:
            return False, gkey, None
        self._group_last_voice_ts[gkey] = now
        return True, gkey, (now, prev_ts)

    def _rollback_group_cooldown(self, gkey: str, reservation: tuple[float, float | None] | None):
        if not gkey or reservation is None:
            return
        reserved_at, prev_ts = reservation
        # 旧请求超时期间，另一条消息可能已成功预占下一次冷却。
        if self._group_last_voice_ts.get(gkey) != reserved_at:
            return
        if prev_ts is None:
            self._group_last_voice_ts.pop(gkey, None)
        else:
            self._group_last_voice_ts[gkey] = prev_ts

    # ------------------------------------------------------------------
    # 智能判断状态机、防社死跳过、语音台词缓存与 Prompt 构造
    # ------------------------------------------------------------------

    def _get_rhythm_key(self, event: AstrMessageEvent) -> str:
        umo, group_id, _, canonical_group_umo = self._extract_event_identity(event)
        return canonical_group_umo or group_id or umo

    def _get_rhythm_state(self, rkey: str) -> dict[str, Any]:
        if not rkey:
            return {
                "consecutive_voice": 0,
                "consecutive_text": 0,
                "mute_until": 0.0,
                "mute_turns": 0,
                "boost_until": 0.0,
                "boost_turns": 0,
                "last_updated": time.monotonic(),
            }
        state = self._session_rhythm.get(rkey)
        if state is None:
            if len(self._session_rhythm) >= MAX_RHYTHM_SESSIONS:
                oldest = min(
                    self._session_rhythm.items(),
                    key=lambda kv: float(kv[1].get("last_updated") or 0.0),
                )[0]
                self._session_rhythm.pop(oldest, None)
            state = {
                "consecutive_voice": 0,
                "consecutive_text": 0,
                "mute_until": 0.0,
                "mute_turns": 0,
                "boost_until": 0.0,
                "boost_turns": 0,
                "last_updated": time.monotonic(),
            }
            self._session_rhythm[rkey] = state
        return state

    @staticmethod
    def _detect_voice_intent(user_msg: str) -> str:
        if not user_msg:
            return ""
        if INTENT_MUTE_PATTERN.search(user_msg):
            return "mute"
        if INTENT_SPEAK_PATTERN.search(user_msg):
            return "speak"
        return ""

    @staticmethod
    def _is_incoming_voice_event(event: AstrMessageEvent) -> bool:
        if getattr(event, "is_voice", False):
            return True
        msg_obj = getattr(event, "message_obj", None)
        chain = getattr(msg_obj, "message", None) if msg_obj is not None else None
        if isinstance(chain, (list, tuple)):
            for comp in chain:
                if isinstance(comp, Record):
                    return True
                ctype = str(getattr(comp, "type", "") or type(comp).__name__).lower()
                if ctype == "record":
                    return True
        return False

    @staticmethod
    def _extract_quoted_voice_flag(event: AstrMessageEvent) -> bool:
        msg_obj = getattr(event, "message_obj", None)
        chain = getattr(msg_obj, "message", None) if msg_obj is not None else None
        if not isinstance(chain, (list, tuple)):
            return False
        self_id = ""
        try:
            if hasattr(event, "get_self_id") and callable(event.get_self_id):
                self_id = str(event.get_self_id() or "").strip()
        except Exception:
            pass
        if not self_id and msg_obj is not None:
            self_id = str(getattr(msg_obj, "self_id", "") or "").strip()

        for comp in chain:
            ctype = str(getattr(comp, "type", "") or type(comp).__name__).lower()
            if ctype != "reply":
                continue
            reply_sender = str(
                getattr(comp, "sender_id", "")
                or getattr(comp, "user_id", "")
                or getattr(comp, "qq", "")
                or ""
            ).strip()
            if self_id and reply_sender and reply_sender != self_id:
                continue
            sub_chain = getattr(comp, "chain", None)
            if isinstance(sub_chain, (list, tuple)) and sub_chain:
                has_record = False
                has_text = False
                for sc in sub_chain:
                    sctype = str(getattr(sc, "type", "") or type(sc).__name__).lower()
                    if sctype == "record" or isinstance(sc, Record):
                        has_record = True
                    elif sctype == "plain" or isinstance(sc, Plain):
                        if str(getattr(sc, "text", "") or "").strip():
                            has_text = True
                if has_record and not has_text:
                    return True
            else:
                if getattr(comp, "is_record", False):
                    return True
                qtext = str(getattr(comp, "message_str", "") or getattr(comp, "text", "") or "").strip()
                if qtext and QUOTED_VOICE_TEXT_PATTERN.search(qtext):
                    return True
        return False

    def _record_voice_transcript(self, event: AstrMessageEvent, speech_text: str):
        rkey = self._get_rhythm_key(event)
        text = (speech_text or "").strip()
        if not rkey or not text:
            return
        now = time.monotonic()
        buf = self._voice_transcripts.setdefault(rkey, [])
        buf = [(ts, t) for ts, t in buf if (now - ts) <= VOICE_TRANSCRIPT_TTL_SEC]
        buf.append((now, text))
        if len(buf) > MAX_SESSION_TRANSCRIPTS:
            buf = buf[-MAX_SESSION_TRANSCRIPTS:]
        self._voice_transcripts[rkey] = buf

    def _get_latest_voice_transcript(self, event: AstrMessageEvent) -> str:
        rkey = self._get_rhythm_key(event)
        if not rkey:
            return ""
        buf = self._voice_transcripts.get(rkey)
        if not buf:
            return ""
        now = time.monotonic()
        valid = [(ts, t) for ts, t in buf if (now - ts) <= VOICE_TRANSCRIPT_TTL_SEC]
        self._voice_transcripts[rkey] = valid
        return valid[-1][1] if valid else ""

    @staticmethod
    def _base_threshold_from_tendency(tendency: int) -> int:
        val = BetterTTSPlugin._snap_tendency(tendency, 50)
        if val >= 100:
            return 1
        if val >= 75:
            return 2
        if val >= 50:
            return 3
        return 4

    def _compute_effective_threshold(
        self,
        tendency: int,
        state: dict[str, Any],
        is_voice_in: bool,
        force_speak: bool,
    ) -> tuple[int, list[str]]:
        if force_speak:
            return 1, ["用户明确要求发语音"]
        if tendency >= 100:
            return 1, ["总是"]
        base = threshold = self._base_threshold_from_tendency(tendency)
        reasons: list[str] = []
        now = time.monotonic()

        if is_voice_in:
            threshold -= 1
            reasons.append("对方发来语音")

        boost_active = int(state.get("boost_turns") or 0) > 0 and now < float(state.get("boost_until") or 0.0)
        if boost_active:
            threshold -= 1
            reasons.append("语音活跃加分期")
        else:
            consec_v = int(state.get("consecutive_voice") or 0)
            if consec_v >= 2:
                threshold += 2
                reasons.append("连续语音收敛")
            elif consec_v == 1:
                threshold += 1
                reasons.append("刚发过语音收敛")

        if int(state.get("consecutive_text") or 0) >= 3:
            threshold -= 1
            reasons.append("连续纯文字冒泡")

        # 收敛与加分不能把中间档推到相隔多档的行为。
        return max(base - 1, min(base + 1, threshold)), reasons

    def _update_rhythm_after_turn(
        self, event: AstrMessageEvent, spoke_voice: bool, force_speak: bool = False
    ):
        rkey = self._get_rhythm_key(event)
        if not rkey:
            return
        state = self._get_rhythm_state(rkey)
        now = time.monotonic()
        state["last_updated"] = now

        if force_speak:
            state["mute_until"] = 0.0
            state["mute_turns"] = 0
            state["boost_until"] = now + VOICE_BOOST_DURATION_SEC
            state["boost_turns"] = VOICE_BOOST_TURNS if self._get_speak_tendency() else 0
            state["consecutive_voice"] = 0
            state["consecutive_text"] = 0
            return

        if int(state.get("boost_turns") or 0) > 0:
            state["boost_turns"] = max(0, int(state["boost_turns"]) - 1)
            if state["boost_turns"] == 0 or now >= float(state.get("boost_until") or 0.0):
                state["boost_until"] = 0.0
                state["boost_turns"] = 0

        if spoke_voice:
            state["consecutive_voice"] = int(state.get("consecutive_voice") or 0) + 1
            state["consecutive_text"] = 0
        else:
            state["consecutive_voice"] = 0
            state["consecutive_text"] = int(state.get("consecutive_text") or 0) + 1

    def _get_compiled_skip_rules(self) -> tuple[tuple[re.Pattern[str] | None, str], ...]:
        raw_rules = self._get_skip_regex_rules()
        if raw_rules == self._compiled_skip_rules_src:
            return self._compiled_skip_rules
        compiled: list[tuple[re.Pattern[str] | None, str]] = []
        for idx, line in enumerate(raw_rules.splitlines(), 1):
            rule = line.strip()
            if not rule or rule.startswith("#"):
                continue
            has_critical, warnings = self._detect_dangerous_regex(rule)
            if has_critical:
                names = "、".join(w[0] for w in warnings if w[0] in CRITICAL_DANGER_REGEX_NAMES)
                logger.warning(
                    f"[{PLUGIN_DISPLAY_NAME}] 智能跳过正则第 {idx} 行命中危险正则 ({names})，已降级为普通子串匹配以避免 ReDoS。"
                )
                compiled.append((None, rule))
                continue
            if warnings:
                logger.warning(
                    f"[{PLUGIN_DISPLAY_NAME}] 智能跳过正则第 {idx} 行存在潜在性能风险: "
                    + "; ".join(f"{n}({d})" for n, d in warnings)
                )
            try:
                compiled.append((re.compile(rule), rule))
            except re.error:
                compiled.append((None, rule))
        self._compiled_skip_rules_src = raw_rules
        self._compiled_skip_rules = tuple(compiled)
        return self._compiled_skip_rules

    def _check_skip_before_tts(
        self, raw_speech_text: str, reply_plain: str, from_tag: bool
    ) -> str | None:
        """在清洗与合成前检查是否应整条跳过语音（防代码块、纯链接或命中跳过正则）。"""
        target = raw_speech_text if from_tag else (reply_plain or raw_speech_text)
        if not target:
            return "台词为空"
        if self._get_skip_code_and_url():
            if CODE_BLOCK_PATTERN.search(target):
                return "包含代码块"
            if URL_PATTERN.search(target):
                return "包含网址链接"
        for regex, raw_pat in self._get_compiled_skip_rules():
            if regex is not None:
                if regex.search(target) or (reply_plain and regex.search(reply_plain)):
                    return f"命中跳过正则 ({raw_pat})"
            elif raw_pat in target or (reply_plain and raw_pat in reply_plain):
                return f"命中跳过关键词 ({raw_pat})"
        return None

    def _build_split_prompt(self, lang: str, self_decide: bool) -> str:
        custom_tpl = self._get_custom_prompt_template()
        custom_rule = (
            self._get_custom_judge_rules() if self._get_enable_custom_judge() else ""
        )
        custom_rule_line = f" 附加自定义规则：{custom_rule}" if custom_rule else ""
        if custom_tpl:
            try:
                base = custom_tpl.format(lang=lang)
            except Exception:
                base = DEFAULT_PROMPT_TEMPLATE.format(lang=lang)
            if self_decide:
                base += (
                    f"\n5. {VOICE_RUBRIC}达到本轮门槛时"
                    '附带 `<voice score="1~5">...</voice>` 标签。'
                    + custom_rule_line
                )
            return base
        if self_decide:
            return SMART_SELF_SPLIT_TEMPLATE.format(
                lang=lang, custom_rule_line=custom_rule_line
            )
        return DEFAULT_PROMPT_TEMPLATE.format(lang=lang)

    @staticmethod
    def _inject_prompt_to_request(req: ProviderRequest, injected: str, dynamic: bool):
        """按 AstrBot 官方缓存规范注入提示词：
        - 每轮动态变化的内容走 extra_user_content_parts + mark_as_temp()，保护服务端 KV 缓存且不污染历史；
        - 长期稳定的规则追加至 system_prompt，保持前缀字节级稳定。
        """
        if dynamic and TextPart is not None:
            extra_parts = getattr(req, "extra_user_content_parts", None)
            if isinstance(extra_parts, list):
                part = TextPart(text=injected)
                if hasattr(part, "mark_as_temp") and callable(part.mark_as_temp):
                    marked = part.mark_as_temp()
                    if marked is not None:
                        part = marked
                extra_parts.append(part)
                return

        if req.system_prompt:
            req.system_prompt = f"{req.system_prompt}\n\n{injected}"
        else:
            req.system_prompt = injected

    @staticmethod
    def _extract_tags_from_text(raw_text: str) -> tuple[list[str], bool, bool, str, int]:
        if not raw_text:
            return [], False, False, "", 3
        lower = raw_text.lower()
        has_voice_tag = (
            "<voice" in lower or "<jp" in lower or bool(VOICE_TAG_PATTERN.search(raw_text))
        )
        has_marker = bool(VOICE_MARKER_PATTERN.search(raw_text))
        if not has_voice_tag and not has_marker:
            return [], False, False, raw_text, 3

        segments: list[str] = []
        scores: list[int] = []
        if has_voice_tag:
            for score_str, body in VOICE_TAG_PATTERN.findall(raw_text):
                s = body.strip()
                if s:
                    segments.append(s)
                    if score_str and score_str.isdigit():
                        scores.append(max(1, min(5, int(score_str))))

        max_score = max(scores) if scores else 3
        cleaned = VOICE_TAG_PATTERN.sub("", raw_text)
        cleaned = UNCLOSED_TAG_PATTERN.sub("", cleaned)
        cleaned = VOICE_MARKER_PATTERN.sub("", cleaned).strip()
        return segments, has_voice_tag, has_marker, cleaned, max_score

    # ------------------------------------------------------------------
    # 核心事件钩子链
    # ------------------------------------------------------------------

    @staticmethod
    def _disable_voice_tool_in_request(req: ProviderRequest):
        func_tool = getattr(req, "func_tool", None)
        if func_tool is not None and hasattr(func_tool, "remove_tool"):
            try:
                local = copy.copy(func_tool)
                if isinstance(getattr(func_tool, "tools", None), list):
                    local.tools = list(func_tool.tools)
                local.remove_tool("send_voice_message")
                req.func_tool = local
            except Exception:
                pass

    @staticmethod
    def _require_single_round_fields(req: ProviderRequest):
        """只替换当前请求的语音工具副本。工具集、工具和参数都可能跨请求共享。"""
        tool_set = getattr(req, "func_tool", None)
        tools = getattr(tool_set, "tools", None)
        if not isinstance(tools, list):
            return
        for index, tool in enumerate(tools):
            if getattr(tool, "name", None) != "send_voice_message":
                continue
            # v4.30.5 的装饰器只生成 properties，Python 默认值不决定必填项。
            params = copy.deepcopy(tool.parameters)
            props = params["properties"]
            props["reply_text"]["description"] = (
                "必填。直接发给用户的完整正文，使用正常聊天语言，不含语音标签。"
                "仅在还需要其他工具时填写空字符串。"
            )
            props["text"]["description"] = (
                "必填。只朗读这一句简短自然的台词，表达语气即可，无需逐句翻译正文。"
                "不要包含动作描写、代码或链接。"
            )
            params["required"] = list(
                dict.fromkeys(["reply_text", "text", *params.get("required", [])])
            )
            local_tool = copy.copy(tool)
            local_tool.parameters = params
            local_tool.description = (
                "按语音指令决定是否发声。每轮最多调用一次，同时提交完整正文 reply_text "
                "和短语音台词 text。多人或多项内容合并回复，不拆成多次调用。"
            )
            local_set = copy.copy(tool_set)
            local_set.tools = list(tools)
            local_set.tools[index] = local_tool
            req.func_tool = local_set
            return

    def _inject_static_tool_prompt(
        self,
        req: ProviderRequest,
        *,
        enable_smart: bool,
        split_mode: bool,
        lang: str,
    ) -> None:
        """正常、临时禁发和重入使用同一份静态工具定义与系统提示。"""
        try:
            self._require_single_round_fields(req)
        except (AttributeError, KeyError, TypeError, copy.Error) as exc:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 无法设置单轮必填项，保留原工具 ({type(exc).__name__})")
        reply_hint = (
            "本轮最多调用一次语音工具。只需语音工具时，在同一次调用中提交两个非空字段："
            "reply_text 是给用户的完整正文，使用正常聊天语言，不含语音标签；"
            "text 是一句简短的口语台词，表达情绪即可。多人、多项内容都写进正文，语音只说一句。"
            "不要另写过场白。若还需其他工具，reply_text 填空字符串，按工具结果继续回复。"
        )
        if split_mode and lang == "日语":
            reply_hint += (
                ' 参数示例（中文聊天时）：{"reply_text":"今天辛苦啦，快去休息吧！",'
                '"text":"お疲れさま！","language":"日语","speed":1.0}。'
            )
        if enable_smart:
            custom_rule = (
                f" 附加规则：{self._get_custom_judge_rules()}"
                if self._get_enable_custom_judge() and self._get_custom_judge_rules()
                else ""
            )
            decision_hint = (
                f"{VOICE_RUBRIC}遵守末尾的语音状态、节奏或指令。{custom_rule}"
            )
        else:
            decision_hint = "严格遵守末尾 [语音状态] / [语音指令] 提示决定本轮是否调用工具。"

        lang_hint = f"自然{lang}" if split_mode else "与正文相同的"
        custom_model = self._get_active_custom_tts_model()
        proto = custom_model.get("protocol") if custom_model else self._voice.get("_protocol")
        if proto:
            if proto == "fish_audio":
                emotion_hint = (
                    "每次调用请务必结合台词语境主动填写 `emotion`（用简洁英文情绪/语气词，如 "
                    "happy、excited、gentle、shy、proud、sad、angry、surprised、whispering、sarcastic、calm，不要加括号），"
                    "并可按情绪微调 `speed`（如兴奋/吐槽 1.05~1.15，温柔/低落 0.85~0.95，常规 1.0）。"
                )
            elif proto == "minimax":
                emotion_hint = (
                    "每次调用请务必结合台词语境填写 `emotion`（仅限 7 种枚举：happy、sad、angry、fearful、disgusted、surprised、calm），"
                    "并可按情绪微调 `speed`（0.85~1.15，常规 1.0）。"
                )
            else:
                emotion_hint = (
                    "每次调用请务必结合台词语境主动填写 `emotion`（用简短自然的听觉化语气描述，侧重音高、停顿、气声与节奏而非抽象标签，"
                    "如「轻快带笑意、尾音微微上扬」「压低声音、语速放慢带点气声」「略带傲娇吐槽、前半句偏快」），"
                    "并可按情绪微调 `speed`（0.85~1.15，常规 1.0）。"
                )
        else:
            emotion_hint = "可按语境填写 `emotion` 与 `speed` 参数。"

        if self._voice.get("emotion"):
            emotion_hint = "已固定语气，emotion 留空，可按语境微调 speed（0.85~1.15）。"
        static_prompt = TOOL_CALLING_PROMPT_TEMPLATE.format(
            lang_hint=lang_hint,
            decision_hint=decision_hint,
            emotion_hint=emotion_hint,
            reply_hint=reply_hint,
        )
        self._inject_prompt_to_request(req, static_prompt, dynamic=False)

    def _suppress_voice_turn(
        self,
        event: AstrMessageEvent,
        req: ProviderRequest,
        reason: str,
        *,
        enable_tool: bool,
        enable_smart: bool,
        split_mode: bool,
        lang: str,
    ) -> None:
        """抑制本轮发声：
        - 工具模式下保持 tools 定义与静态 system_prompt 恒定不变（避免打穿服务端 KV-Cache），
          改由末尾临时块提示模型不调工具，并在 send_voice_message 入口用 Python 硬门卫兜底拦截；
        - 默认标签模式下照常移除工具且零注入。
        """
        setattr(event, "_btts_trigger", False)
        setattr(event, "_btts_tool_blocked_reason", reason)
        if not enable_tool:
            self._disable_voice_tool_in_request(req)
            return

        self._inject_static_tool_prompt(
            req,
            enable_smart=enable_smart,
            split_mode=split_mode,
            lang=lang,
        )
        self._inject_prompt_to_request(
            req,
            f"[语音状态] 本轮禁止发语音（{reason}），请直接输出纯文本回复，不要调用 `send_voice_message`。",
            dynamic=True,
        )

    @filter.on_llm_request()
    async def inject_voice_prompt(self, event: AstrMessageEvent, req: ProviderRequest):
        async with self._voice_scope(event):
            return await self._inject_voice_prompt_scoped(event, req)

    async def _inject_voice_prompt_scoped(self, event, req):
        self._record_session_from_event(event)

        # 工具调用重入保护：本轮已通过工具发送过语音，保持静态 system_prompt 不破坏 KV-Cache，
        # 且绝不覆写 _btts_trigger、不再复查冷却或重抽概率。
        if getattr(event, "_btts_tool_sent", False):
            if self._get_enable_advanced_tts():
                self._inject_static_tool_prompt(
                    req,
                    enable_smart=self._get_enable_smart_judge(),
                    split_mode=self._is_split_language_mode(),
                    lang=self._get_target_language(),
                )
                done_hint = (
                    "[语音状态] 本轮语音已发送。当前为「仅发语音」模式，请直接结束本轮回复，不要再次调用 `send_voice_message`，也不要输出多余文字。"
                    if self._get_output_mode() == "voice_only"
                    else "[语音状态] 本轮语音已发送，请直接输出简短的文字回复，不要再次调用 `send_voice_message`。"
                )
                self._inject_prompt_to_request(req, done_hint, dynamic=True)
            return

        # 引用语音还原：若用户引用了近期发出的语音条且未带文字，把原台词以临时上下文喂回
        if self._extract_quoted_voice_flag(event):
            last_transcript = self._get_latest_voice_transcript(event)
            if last_transcript:
                self._inject_prompt_to_request(
                    req,
                    f"[引用语音上下文] 用户正在回复你刚才发送的语音消息，原台词为：「{last_transcript}」",
                    dynamic=True,
                )

        if not self._voice_enabled() or not self._is_event_allowed(event):
            setattr(event, "_btts_trigger", False)
            setattr(event, "_btts_tool_blocked_reason", "当前会话未启用语音")
            self._disable_voice_tool_in_request(req)
            return

        enable_tool = self._get_enable_advanced_tts()
        enable_smart = self._get_enable_smart_judge()
        tendency = self._get_speak_tendency()
        split_mode = self._is_split_language_mode()
        lang = self._get_target_language()
        cooldown_active = self._get_group_cooldown() > 0

        user_msg = (getattr(event, "message_str", "") or getattr(req, "prompt", "") or "").strip()
        setattr(event, "_btts_user_msg", user_msg)

        rkey = self._get_rhythm_key(event)
        state = self._get_rhythm_state(rkey)
        now = time.monotonic()
        intent = self._detect_voice_intent(user_msg)
        force_speak = False
        setattr(event, "_btts_force_speak", False)

        if intent == "mute":
            state["mute_until"] = now + TEMP_MUTE_DURATION_SEC
            state["mute_turns"] = TEMP_MUTE_TURNS
            state["boost_until"] = 0.0
            state["boost_turns"] = 0
            state["last_updated"] = now
            self._suppress_voice_turn(
                event,
                req,
                "临时静音中",
                enable_tool=enable_tool,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
            )
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 检测到静音意图，会话 {rkey} 已进入临时静音。")
            return
        if intent == "speak":
            state["mute_until"] = 0.0
            state["mute_turns"] = 0
            force_speak = True
            setattr(event, "_btts_force_speak", True)
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 检测到开口意图，已解除临时静音，仍受群冷却限制。")

        is_muted = int(state.get("mute_turns") or 0) > 0 and now < float(state.get("mute_until") or 0.0)
        if is_muted:
            if not getattr(event, "_btts_mute_decremented", False):
                state["mute_turns"] = max(0, int(state["mute_turns"]) - 1)
                if state["mute_turns"] == 0:
                    state["mute_until"] = 0.0
                setattr(event, "_btts_mute_decremented", True)
            self._suppress_voice_turn(
                event,
                req,
                "临时静音中",
                enable_tool=enable_tool,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
            )
            return

        # 冷却期仍要处理临时静音、解除及轮次计数，但不放行语音。
        if self._is_group_in_cooldown(event):
            self._suppress_voice_turn(
                event,
                req,
                "群聊语音冷却中",
                enable_tool=enable_tool,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
            )
            return

        is_voice_in = self._is_incoming_voice_event(event)
        if tendency <= 0 and not force_speak:
            self._suppress_voice_turn(
                event,
                req,
                "应邀模式仅在明确要求语音时发声",
                enable_tool=enable_tool,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
            )
            return

        if enable_smart:
            threshold, reasons = self._compute_effective_threshold(
                tendency, state, is_voice_in=is_voice_in, force_speak=force_speak
            )
            setattr(event, "_btts_threshold", threshold)
            label, effect = self._get_tendency_tier(tendency)
            reason = "、".join(reasons) or "常规节奏"
            rhythm = f"[语音节奏] {label}（{effect}）。{reason}，本轮门槛 {threshold}/5，低于门槛只发文字。"

        if enable_tool:
            if not enable_smart:
                triggered = force_speak or tendency >= 100 or (tendency > 0 and random.random() < tendency / 100.0)
                if not triggered:
                    self._update_rhythm_after_turn(event, spoke_voice=False)
                    self._suppress_voice_turn(
                        event,
                        req,
                        "本轮为纯文本轮次",
                        enable_tool=True,
                        enable_smart=False,
                        split_mode=split_mode,
                        lang=lang,
                    )
                    return

            setattr(event, "_btts_trigger", "tool_calling")
            setattr(event, "_btts_tool_blocked_reason", "")
            self._inject_static_tool_prompt(
                req,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
            )
            if enable_smart:
                rhythm_line = (
                    "[语音指令] 用户明确要求发语音，本轮请务必调用 `send_voice_message` 发送语音。"
                    if force_speak
                    else rhythm + "达到门槛就调用 `send_voice_message`。"
                )
            else:
                rhythm_line = "[语音指令] 本轮已触发语音回复，请务必先调用 `send_voice_message` 发送一条语音。"
            rhythm_line += (
                " 如决定发声且无需其他工具，只调用一次，同时填好 reply_text（完整正文）"
                "和 text（一句短台词），两项都不能为空。"
            )
            self._inject_prompt_to_request(req, rhythm_line, dynamic=True)
            return

        # 未开启工具调用：移除 send_voice_message，走零延迟一轮标签输出
        self._disable_voice_tool_in_request(req)

        if enable_smart:
            setattr(event, "_btts_trigger", "self_smart")
            custom_rule = (
                self._get_custom_judge_rules() if self._get_enable_custom_judge() else ""
            )
            custom_rule_line = f" 附加自定义规则：{custom_rule}" if custom_rule else ""
            injected = (
                self._build_split_prompt(lang, self_decide=True)
                if split_mode
                else SMART_SELF_SAME_LANG_PROMPT.format(custom_rule_line=custom_rule_line)
            )
            self._inject_prompt_to_request(req, injected, dynamic=cooldown_active)
            if force_speak:
                self._inject_prompt_to_request(
                    req,
                    '[语音指令] 用户明确要求发语音，本轮请在末尾附带 `<voice score="5">...</voice>` 口语台词。',
                    dynamic=True,
                )
            else:
                self._inject_prompt_to_request(req, rhythm, dynamic=True)
        else:
            triggered = force_speak or tendency >= 100 or (tendency > 0 and random.random() < tendency / 100.0)
            setattr(event, "_btts_trigger", triggered)
            if not triggered:
                self._update_rhythm_after_turn(event, spoke_voice=False)
                return
            injected = (
                self._build_split_prompt(lang, self_decide=False)
                if split_mode
                else SAME_LANG_SPLIT_PROMPT
            )
            is_dynamic = cooldown_active or tendency < 100 or force_speak
            self._inject_prompt_to_request(req, injected, dynamic=is_dynamic)

    @filter.on_llm_response(priority=10)
    async def strip_voice_tags_from_llm_response(
        self, event: AstrMessageEvent, resp: LLMResponse
    ):
        """在响应落盘进多轮历史前剥离 <voice> 标签，避免上下文污染与重复 Token 消耗。"""
        completion = getattr(resp, "completion_text", None)
        if not isinstance(completion, str) or not completion:
            return
        segments, found_tag, found_marker, cleaned, voice_score = self._extract_tags_from_text(completion)
        if not found_tag and not found_marker:
            return

        setattr(
            event,
            "_btts_llm_extract",
            {
                "voice_segments": segments,
                "found_tag": found_tag,
                "found_marker": found_marker,
                "voice_score": voice_score,
            },
        )
        # 仅有完整台词时，历史保留可读文本。发声成功时避免再把它作为正文发送。
        if not cleaned and segments:
            cleaned = " ".join(segments)
            event._btts_llm_extract["fallback_text"] = cleaned
        if cleaned:
            try:
                resp.completion_text = cleaned
            except Exception:
                pass

    @filter.on_decorating_result(priority=10)
    async def handle_bilingual_tts(self, event: AstrMessageEvent):
        async with self._voice_scope(event):
            return await self._handle_bilingual_tts_scoped(event)

    async def _handle_bilingual_tts_scoped(self, event):
        self._record_session_from_event(event)
        result = event.get_result()
        if not result or not result.chain:
            return

        enable = self._voice_enabled()
        output_mode = self._get_output_mode()
        max_len = self._get_max_voice_length()

        stashed = getattr(event, "_btts_llm_extract", None)
        setattr(event, "_btts_llm_extract", None)

        voice_segments: list[str] = (
            list(stashed.get("voice_segments", [])) if isinstance(stashed, dict) else []
        )
        found_tag = bool(stashed.get("found_tag")) if isinstance(stashed, dict) else False
        found_marker = bool(stashed.get("found_marker")) if isinstance(stashed, dict) else False
        voice_score = int(stashed.get("voice_score", 3)) if isinstance(stashed, dict) else 3
        chain_modified = False

        plain_texts: list[str] = []
        new_chain = []

        for comp in result.chain:
            if isinstance(comp, Plain):
                raw_text = comp.text or ""
                segs, has_tag, has_marker, cleaned, seg_score = self._extract_tags_from_text(raw_text)
                if has_tag or has_marker:
                    chain_modified = True
                    if has_tag:
                        found_tag = True
                        voice_score = max(voice_score, seg_score) if stashed else seg_score
                        for s in segs:
                            if s not in voice_segments:
                                voice_segments.append(s)
                    if has_marker:
                        found_marker = True
                    if cleaned:
                        plain_texts.append(cleaned)
                        new_chain.append(Plain(cleaned))
                else:
                    if raw_text.strip():
                        plain_texts.append(raw_text.strip())
                    new_chain.append(comp)
            else:
                new_chain.append(comp)

        # 先为禁发、跳过或合成失败准备无标签的文字兜底。
        # 正常合成继续沿用原来的纯语音路径，其他插件补充的正文照常保留。
        if isinstance(stashed, dict) and stashed.get("fallback_text") and len(new_chain) == 1:
            if isinstance(new_chain[0], Plain) and new_chain[0].text.strip() == stashed["fallback_text"]:
                new_chain = []
                plain_texts = []
        if chain_modified and not new_chain and voice_segments:
            result.chain = [Plain(" ".join(voice_segments))]

        if not enable or not self._is_event_allowed(event):
            if chain_modified and new_chain:
                result.chain = new_chain
            return

        triggered = getattr(event, "_btts_trigger", None)
        if triggered is False or triggered is None:
            if chain_modified and new_chain:
                result.chain = new_chain
            return

        reply_plain = " ".join(plain_texts).strip()
        split_mode = self._is_split_language_mode()
        force_speak = bool(getattr(event, "_btts_force_speak", False))
        threshold = int(getattr(event, "_btts_threshold", 3) or 3)

        if triggered == "tool_calling":
            if getattr(event, "_btts_tool_sent", False):
                self._update_rhythm_after_turn(event, spoke_voice=True, force_speak=force_speak)
                if output_mode == "voice_only":
                    non_plain = [c for c in new_chain if not isinstance(c, Plain)]
                    result.chain = non_plain
                elif chain_modified and new_chain:
                    result.chain = new_chain
                return
            if not found_tag:
                self._update_rhythm_after_turn(event, spoke_voice=False)
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            speech_text = " ".join(voice_segments).strip()
        elif triggered == "self_smart":
            if found_tag:
                if not force_speak and voice_score < threshold:
                    logger.info(
                        f"[{PLUGIN_DISPLAY_NAME}] 语音打分 {voice_score} 低于本轮阈值 {threshold}，已跳过语音。"
                    )
                    self._update_rhythm_after_turn(event, spoke_voice=False)
                    if chain_modified and new_chain:
                        result.chain = new_chain
                    return
                speech_text = " ".join(voice_segments).strip()
            elif not split_mode and (found_marker or force_speak):
                speech_text = reply_plain
            else:
                self._update_rhythm_after_turn(event, spoke_voice=False)
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
        elif split_mode:
            if not found_tag:
                self._update_rhythm_after_turn(event, spoke_voice=False)
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            speech_text = " ".join(voice_segments).strip()
        else:
            if triggered is not True:
                return
            speech_text = " ".join(voice_segments).strip() if found_tag else reply_plain

        skip_reason = self._check_skip_before_tts(
            speech_text, reply_plain, from_tag=(found_tag and bool(speech_text))
        )
        if skip_reason:
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 触发防社死跳过（{skip_reason}），仅发文字。")
            self._update_rhythm_after_turn(event, spoke_voice=False)
            if chain_modified and new_chain:
                result.chain = new_chain
            return

        if speech_text and self._get_enable_text_clean():
            speech_text = self._clean_speech_text(speech_text)

        meaningful_cnt = len(MEANINGFUL_SPEECH_PATTERN.findall(speech_text)) if speech_text else 0
        audio_record = None
        audio_path = ""
        if (
            speech_text
            and meaningful_cnt >= 2
            and len(speech_text) <= max_len
        ):
            reserved, gkey, reservation = self._try_reserve_group_cooldown(event)
            if not reserved:
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            try:
                custom_model = (
                    self._get_active_custom_tts_model()
                    if self._uses_direct_model()
                    else None
                )
                is_voice_only = output_mode == "voice_only"
                synth_timeout = TTS_VOICE_ONLY_TIMEOUT_SEC if is_voice_only else TTS_TIMEOUT_SEC
                synth_retries = TTS_VOICE_ONLY_RETRY_COUNT if is_voice_only else 0
                if custom_model:
                    logger.info(
                        f"[{PLUGIN_DISPLAY_NAME}] 正在使用自定义模型合成语音 ({custom_model.get('name', 'custom')} / {self._get_target_language()})，{len(speech_text)} 字符"
                    )
                    async with self._tts_semaphore:
                        audio_path = await asyncio.wait_for(
                            self._synthesize_with_custom_tts(
                                custom_model,
                                speech_text,
                                max_retries=synth_retries,
                                total_timeout=synth_timeout,
                            ),
                            timeout=synth_timeout,
                        )
                    if audio_path:
                        audio_record = Record.fromFileSystem(audio_path)
                        self._schedule_cache_cleanup(audio_path, delay=CACHE_DELETE_DELAY_SEC)
                    else:
                        self._rollback_group_cooldown(gkey, reservation)
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 自定义 TTS 返回空音频路径。")
                else:
                    tts_provider = self._connected_provider(self._voice.get("tts_provider_id"))
                    if tts_provider:
                        logger.info(
                            f"[{PLUGIN_DISPLAY_NAME}] 正在合成语音 ({self._get_target_language()})，{len(speech_text)} 字符"
                        )
                        async with self._tts_semaphore:
                            audio_path = await asyncio.wait_for(
                                self._provider_audio(tts_provider, speech_text, max_retries=synth_retries,
                                                     total_timeout=synth_timeout),
                                timeout=synth_timeout,
                            )
                        if audio_path:
                            audio_record = Record.fromFileSystem(audio_path)
                            self._schedule_cache_cleanup(audio_path, delay=CACHE_DELETE_DELAY_SEC)
                        else:
                            self._rollback_group_cooldown(gkey, reservation)
                            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] TTS 返回空音频路径。")
                    else:
                        self._rollback_group_cooldown(gkey, reservation)
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 未找到可用的 TTS 供应商。")
            except asyncio.CancelledError:
                self._rollback_group_cooldown(gkey, reservation)
                raise
            except asyncio.TimeoutError:
                self._rollback_group_cooldown(gkey, reservation)
                logger.error(f"[{PLUGIN_DISPLAY_NAME}] TTS 合成超时（>{synth_timeout:.0f}s）。")
            except Exception:
                self._rollback_group_cooldown(gkey, reservation)
                logger.error(f"[{PLUGIN_DISPLAY_NAME}] TTS 合成失败:\n{traceback.format_exc()}")
        elif speech_text and len(speech_text) > max_len:
            logger.info(
                f"[{PLUGIN_DISPLAY_NAME}] 语音文本长度 {len(speech_text)} 超过上限 {max_len}，已跳过合成。"
            )

        if audio_record:
            # 将语音与文字拆分为独立消息发送，保持主 result.chain 为纯文本/图片，
            # 避免 AstrBot ResultDecorateStage 因含 Record 跳过 Reply 引用与 At 装饰。
            if output_mode == "voice_then_text":
                if new_chain:
                    try:
                        await event.send(MessageChain([audio_record]))
                        if audio_path:
                            self._schedule_cache_cleanup(
                                audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC
                            )
                    except Exception:
                        logger.warning(
                            f"[{PLUGIN_DISPLAY_NAME}] 独立发送前置语音失败，回退至同链发送:\n{traceback.format_exc()}"
                        )
                        new_chain.insert(0, audio_record)
                        if audio_path:
                            paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
                            paths.append(audio_path)
                            setattr(event, "_btts_cleanup_paths", paths)
                else:
                    new_chain = [audio_record]
                    if audio_path:
                        paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
                        paths.append(audio_path)
                        setattr(event, "_btts_cleanup_paths", paths)
            elif output_mode == "text_then_voice":
                if new_chain:
                    deferred = list(getattr(event, "_btts_deferred_voices", []) or [])
                    deferred.append((audio_record, audio_path))
                    setattr(event, "_btts_deferred_voices", deferred)
                    if audio_path:
                        self._schedule_cache_cleanup(
                            audio_path, delay=DEFERRED_CACHE_DELETE_DELAY_SEC
                        )
                else:
                    new_chain = [audio_record]
                    if audio_path:
                        paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
                        paths.append(audio_path)
                        setattr(event, "_btts_cleanup_paths", paths)
            else:
                non_plain = [c for c in new_chain if not isinstance(c, Plain)]
                new_chain = [audio_record, *non_plain]
                if audio_path:
                    paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
                    paths.append(audio_path)
                    setattr(event, "_btts_cleanup_paths", paths)

        if audio_record:
            self._update_rhythm_after_turn(event, spoke_voice=True, force_speak=force_speak)
            if output_mode == "text_then_voice" and getattr(event, "_btts_deferred_voices", None):
                event._btts_deferred_transcript = speech_text
            else:
                self._record_voice_transcript(event, speech_text)
        else:
            self._update_rhythm_after_turn(event, spoke_voice=False)

        if new_chain:
            result.chain = new_chain

    @filter.after_message_sent()
    async def on_after_message_sent(self, event: AstrMessageEvent):
        deferred = list(getattr(event, "_btts_deferred_voices", []) or [])
        if deferred:
            setattr(event, "_btts_deferred_voices", [])
            transcript = getattr(event, "_btts_deferred_transcript", "")
            event._btts_deferred_transcript = ""
            for audio_record, audio_path in deferred:
                if audio_path and not await asyncio.to_thread(os.path.isfile, audio_path):
                    self._cancel_cache_cleanup(audio_path)
                    logger.warning(
                        f"[{PLUGIN_DISPLAY_NAME}] 后置语音缓存文件已不存在（可能因上游响应超时过久已被清理），已跳过发送: {audio_path}"
                    )
                    continue
                try:
                    await event.send(MessageChain([audio_record]))
                    if transcript:
                        self._record_voice_transcript(event, transcript)
                except Exception:
                    logger.error(
                        f"[{PLUGIN_DISPLAY_NAME}] 发送后置语音失败:\n{traceback.format_exc()}"
                    )
                finally:
                    if audio_path:
                        self._schedule_cache_cleanup(
                            audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC
                        )

        paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
        if not paths:
            return
        setattr(event, "_btts_cleanup_paths", [])
        for audio_path in paths:
            self._schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)

    # v4.30.5 原生运行器在执行工具前把本次 assistant 工具决策写入
    # run_context.messages。仅持有本事件的引用，不按群共享，也不改写工具定义。
    if hasattr(filter, "on_agent_begin") and hasattr(filter, "on_agent_done"):

        @filter.on_agent_begin()
        async def begin_voice_turn(self, event: AstrMessageEvent, run_context):
            async with self._voice_scope(event):
                return await self._begin_voice_turn_scoped(event, run_context)

        async def _begin_voice_turn_scoped(self, event, run_context):
            if (
                getattr(event, "_btts_trigger", None) != "tool_calling"
                or MessageCompleted is None
                or TextPart is None
            ):
                return
            ctx = getattr(run_context, "context", None)
            turn = getattr(ctx, "_output_turn", None)
            request = getattr(turn, "input", None)
            if (
                getattr(request, "event", None) is event
                and getattr(request, "streaming", None) is False
                and getattr(ctx, "send_to_user", False)
                and callable(getattr(turn, "emit", None))
                and hasattr(run_context, "run_end_reason")
                and isinstance(getattr(run_context, "messages", None), list)
            ):
                event._btts_run = run_context

        @filter.on_agent_done(priority=10)
        async def finish_voice_turn(self, event: AstrMessageEvent, run_context, response):
            if getattr(event, "_btts_run", None) is not run_context:
                return
            event._btts_run = None
            pending = getattr(event, "_btts_pending_reply", None)
            event._btts_pending_reply = None
            if pending is None:
                return
            turn, output, history, spoke = pending
            if (
                response is not None
                or run_context.run_end_reason != "completed"
                or turn.cancellation_requested
                or event.is_stopped()
            ):
                # 取消后不让其他阶段误发本轮暂存的语音；文件已有兜底清理。
                if response is None:
                    event._btts_deferred_voices = []
                    event._btts_deferred_transcript = ""
                return

            # 此时运行器已补齐 tool 消息，历史仍未提交。通过原生消息事件走
            # ResultDecorateStage 和 RespondStage，保留引用、@ 以及后置语音。
            if output is not None:
                try:
                    turn.emit(output)
                except Exception:
                    # 仅限非流式。若运行器不再接受事件，交给后续流水线处理。
                    from astrbot.api.event import ResultContentType
                    result = event.plain_result(output.content[0].text)
                    event.set_result(result.set_result_content_type(ResultContentType.LLM_RESULT))
                    logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 单轮正文已回退到事件结果。")
                run_context.messages.append(history)
            else:
                # 仅语音成功时无正文，不会触发正文装饰钩子。
                self._update_rhythm_after_turn(
                    event, spoke_voice=True,
                    force_speak=bool(getattr(event, "_btts_force_speak", False)),
                )
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 单轮完成 voice={int(spoke)} text={int(output is not None)}")

    def _prepare_single_round(self, event, reply_text):
        """仅在原生运行器的本次决策是独立语音工具时允许结束循环。"""
        run = getattr(event, "_btts_run", None)

        def fallback(reason):
            # 在工具执行时核对运行器保留的定义。只记状态，不能据此推断供应商收到的请求。
            required = "unknown"
            for tool in getattr(getattr(run, "tools", None), "tools", ()) or ():
                if getattr(tool, "name", None) == "send_voice_message":
                    params = getattr(tool, "parameters", None)
                    if isinstance(params, dict):
                        required = int("reply_text" in (params.get("required") or ()))
                    break
            has_reply = int(isinstance(reply_text, str) and bool(reply_text.strip()))
            logger.info(
                f"[{PLUGIN_DISPLAY_NAME}] 单轮回退：{reason} "
                f"required={required} reply_present={has_reply}"
            )
            return None

        if run is None:
            return fallback("未取得非流式原生会话")
        turn = getattr(run.context, "_output_turn", None)
        if (
            turn is None
            or turn.cancellation_requested
            or event.is_stopped()
            or getattr(event.get_result(), "chain", None)
        ):
            return fallback("会话状态变化或已有回复")
        messages = run.messages
        if len(messages) < 2 or getattr(messages[-2], "role", None) != "user":
            return fallback("本轮非独立调用")
        decision = messages[-1]
        calls = getattr(decision, "tool_calls", None)
        if getattr(decision, "role", None) != "assistant" or not calls:
            return fallback("无法确认工具列表")
        if len(calls) != 1:
            return fallback(f"同轮多次调用 count={len(calls)}")
        call = calls[0]
        fn = call.get("function") if isinstance(call, dict) else getattr(call, "function", None)
        name = fn.get("name") if isinstance(fn, dict) else getattr(fn, "name", None)
        if name != "send_voice_message":
            return fallback("工具名称不匹配")
        # 前置正文可能已经发送或等待宿主合并，不能再发布另一份。
        content = getattr(decision, "content", None)
        if content and (
            isinstance(content, str)
            or any(getattr(part, "type", None) != "think" for part in content)
        ):
            return fallback("模型已有前置输出")
        if not isinstance(reply_text, str) or len(reply_text) > MAX_TEXT_FIELD_LEN:
            return fallback("正文格式或长度不符")
        if not reply_text.strip():
            return fallback("reply_text 未提供或为空")
        cleaned = self._extract_tags_from_text(reply_text.strip())[3].strip()
        if not cleaned or re.search(r"</?(?:voice|jp)\b", cleaned, re.I):
            return fallback("缺少有效正文")
        output = MessageCompleted(
            message_id=uuid.uuid4().hex, content=(PlainOutput(text=cleaned),)
        )
        history = Message(role="assistant", content=[TextPart(text=cleaned)])
        return turn, output, history

    @staticmethod
    def _tool_speed(base, factor):
        try:
            factor = float(factor)
        except (ValueError, TypeError, OverflowError):
            return None
        if not math.isfinite(factor) or factor == 1.0:
            return None
        return float(base) * max(0.85, min(1.15, factor))

    @filter.llm_tool(name="send_voice_message")
    async def send_voice_message_tool(
        self,
        event: AstrMessageEvent,
        text: str,
        language: str = "",
        emotion: str = "",
        speed: float = 1.0,
        reply_text: str = "",
    ) -> str | None:
        """遵守本轮发声指令，向当前会话发送一条口语语音，同时填写完整正文。

        Args:
            text(string): 要朗读的纯口语台词内容，不要包含星号动作描写、代码块或链接。
            language(string): 语音语言名称（可选，如 日语、英语、中文），留空则沿用插件配置。
            emotion(string): 当前台词对应的情绪/语调标签（已指定固定情绪时留空，否则按语境填写；如 happy、excited、gentle、shy、proud、sad、angry、surprised、whispering、sarcastic、calm）。
            speed(number): 相对所选声音的语速倍率（默认 1.0，范围 0.85~1.15）。
            reply_text(string): 完整文字回复，不含语音标签；还需其他工具时填空字符串。
        """
        # 在首次 await 前占用本事件，避免并行工具调用同时通过已发送检查。
        if getattr(event, "_btts_tool_running", False):
            return "本轮正在处理语音，请勿重复调用。"
        event._btts_tool_running = True
        try:
            async with self._voice_scope(event):
                return await self._send_voice_message_tool_scoped(event, text, language, emotion, speed, reply_text)
        finally:
            event._btts_tool_running = False

    async def _send_voice_message_tool_scoped(self, event, text, language, emotion, speed, reply_text):
        if not self._voice_enabled() or not self._get_enable_advanced_tts():
            return "语音工具未启用，请直接输出文字回复。"
        if not self._is_event_allowed(event):
            return "当前会话未开放语音权限，请直接输出文字回复。"
        blocked_reason = str(getattr(event, "_btts_tool_blocked_reason", "") or "")
        if blocked_reason or getattr(event, "_btts_trigger", None) is False:
            reason_tip = f"（{blocked_reason}）" if blocked_reason else ""
            return f"本轮禁止发送语音{reason_tip}，未调用语音合成，请直接输出纯文本回复。"
        if getattr(event, "_btts_tool_sent", False):
            return (
                "本轮已发送过语音，请直接结束本轮回复，不要再输出文字。"
                if self._get_output_mode() == "voice_only"
                else "本轮已发送过语音，请直接输出简短的文字回复即可。"
            )

        if getattr(event, "_btts_pending_reply", None) is not None:
            return "本轮已有回复，请勿重复调用。"
        try:
            plan = self._prepare_single_round(event, reply_text)
        except Exception as exc:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 单轮能力检查失败，沿用原流程 ({type(exc).__name__})")
            plan = None

        def finish(result: str, *, spoke: bool = False) -> str | None:
            if plan is None or getattr(event.get_result(), "chain", None):
                return result
            turn, output, history = plan
            if spoke and output_mode == "voice_only":
                output = history = None
            event._btts_pending_reply = (turn, output, history, spoke)
            # 执行器看到 None 时会检查事件结果，切勿在此提前 set_result。
            return None

        output_mode = self._get_output_mode()
        speech_text = str(text or "").strip()
        skip_reason = self._check_skip_before_tts(speech_text, speech_text, from_tag=True)
        if skip_reason:
            return finish(f"台词命中跳过规则（{skip_reason}），请直接输出文字回复。")
        if speech_text and self._get_enable_text_clean():
            speech_text = self._clean_speech_text(speech_text)

        max_len = self._get_max_voice_length()
        if not speech_text or len(MEANINGFUL_SPEECH_PATTERN.findall(speech_text)) < 2:
            return finish("台词内容为空或有效字符过少，已跳过语音发送。")
        if len(speech_text) > max_len:
            return finish(f"台词长度 {len(speech_text)} 超过上限 {max_len}，请改用简短文字回复。")

        reserved, gkey, reservation = self._try_reserve_group_cooldown(event)
        if not reserved:
            return finish("群聊语音仍在冷却中，本轮请只发文字回复。")

        try:
            custom_model = self._get_active_custom_tts_model()
            emotion = self._voice.get("emotion") or emotion
            base_speed = (custom_model or self._voice).get("speed") or 1.0
            speed_override = self._tool_speed(base_speed, speed)
            path_label = "单轮" if plan is not None else "常规"

            is_voice_only = output_mode == "voice_only"
            synth_timeout = TTS_VOICE_ONLY_TIMEOUT_SEC if is_voice_only else TTS_TIMEOUT_SEC
            synth_retries = TTS_VOICE_ONLY_RETRY_COUNT if is_voice_only else 0

            if custom_model:
                logger.info(
                    f"[{PLUGIN_DISPLAY_NAME}] [语音工具/{custom_model['name']}] 正在合成语音 ({path_label}，{len(speech_text)} 字符)"
                )
                async with self._tts_semaphore:
                    audio_path = await asyncio.wait_for(
                        self._synthesize_with_custom_tts(
                            custom_model,
                            speech_text,
                            emotion=str(emotion or "").strip(),
                            speed_override=speed_override,
                            max_retries=synth_retries,
                            total_timeout=synth_timeout,
                        ),
                        timeout=synth_timeout,
                    )
            else:
                tts_provider = self._connected_provider(self._voice.get("tts_provider_id"))
                if not tts_provider:
                    self._rollback_group_cooldown(gkey, reservation)
                    return finish("未找到可用的语音模型，请只发文字回复。")
                logger.info(
                    f"[{PLUGIN_DISPLAY_NAME}] [语音工具/共享连接] 正在合成语音 ({path_label}，{len(speech_text)} 字符)"
                )
                async with self._tts_semaphore:
                    audio_path = await asyncio.wait_for(
                        self._provider_audio(tts_provider, speech_text, emotion=emotion, speed=speed_override,
                                             max_retries=synth_retries, total_timeout=synth_timeout),
                        timeout=synth_timeout,
                    )
            if not audio_path:
                self._rollback_group_cooldown(gkey, reservation)
                return finish("TTS 合成返回空路径，请改用文字回复。")

            audio_record = Record.fromFileSystem(audio_path)
            if output_mode == "text_then_voice":
                # 正文由宿主统一发送，常规模式还可能等待模型二轮返回。
                # 延长后置语音兜底保留窗口，待 on_after_message_sent 发完后再转为 5s 清理。
                self._schedule_cache_cleanup(audio_path, delay=DEFERRED_CACHE_DELETE_DELAY_SEC)
                deferred = list(getattr(event, "_btts_deferred_voices", []) or [])
                deferred.append((audio_record, audio_path))
                setattr(event, "_btts_deferred_voices", deferred)
            else:
                self._schedule_cache_cleanup(audio_path, delay=CACHE_DELETE_DELAY_SEC)
                await event.send(MessageChain([audio_record]))
                self._schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)

            setattr(event, "_btts_tool_sent", True)
            if output_mode == "text_then_voice":
                event._btts_deferred_transcript = speech_text
            else:
                self._record_voice_transcript(event, speech_text)
            if output_mode == "voice_only":
                return finish("语音已发送。当前为「仅发语音」模式，请直接结束本轮回复，不要再输出多余文字。", spoke=True)
            return finish("语音已准备并安排发送，请继续输出简短的文字回复。", spoke=True)
        except asyncio.CancelledError:
            self._rollback_group_cooldown(gkey, reservation)
            raise
        except asyncio.TimeoutError:
            self._rollback_group_cooldown(gkey, reservation)
            return finish("TTS 合成超时，请直接用文字回复。")
        except Exception:
            self._rollback_group_cooldown(gkey, reservation)
            logger.error(f"[{PLUGIN_DISPLAY_NAME}] [Tool] 合成失败:\n{traceback.format_exc()}")
            return finish("语音合成失败，请直接用文字回复。")

    # ------------------------------------------------------------------
    # 管理员快捷指令组（独立拆分，便于在 AstrBot 插件行为面板完整展示）
    # ------------------------------------------------------------------

    @filter.command_group("btts")
    def btts(self):
        """「更好的TTS」语音插件管理指令组"""
        pass

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("status")
    async def btts_status(self, event: AstrMessageEvent):
        """查看当前语音插件状态、说话倾向与会话节奏"""
        async with self._voice_scope(event):
            result = await self._btts_status_scoped(event)
        yield result

    async def _btts_status_scoped(self, event):
        self._record_session_from_event(event)
        status = "开启" if self._voice_enabled() else "关闭"
        if not self._is_event_allowed(event):
            status = "会话被黑白名单限制"
        if self._voice.get("_muted"):
            return event.plain_result(
                f"【{PLUGIN_DISPLAY_NAME} v{PLUGIN_VERSION}】\n"
                f"人格：{self._voice['_persona_id']}（{self._voice['_source']}）\n"
                "此方案仅发文字，不再继续匹配其他方案。"
            )
        lang = self._get_target_language()
        smart_on = self._get_enable_smart_judge()
        tendency = self._get_speak_tendency()
        tier_label, _ = self._get_tendency_tier(tendency)
        adv_on = self._get_enable_advanced_tts()
        custom_m = self._get_active_custom_tts_model() if self._uses_direct_model() else None
        mode_text = (
            f"智能判断开启（{tendency} · {tier_label}）"
            if smart_on
            else (f"纯概率触发（{tendency}%）" if tendency > 0 else "纯概率触发（0% · 应邀）")
        )
        pid = self._voice.get("tts_provider_id", "") or "未选择供应商"
        if self._uses_direct_model():
            pid = custom_m["name"] if custom_m else "自定义模型已失效"
        out_map = {
            "voice_then_text": "语音在前 + 文字",
            "text_then_voice": "文字在前 + 语音",
            "voice_only": "仅发语音",
        }
        out_text = out_map.get(self._get_output_mode(), "语音在前 + 文字")
        rkey = self._get_rhythm_key(event)
        rstate = self._session_rhythm.get(rkey, {})
        now_m = time.monotonic()
        rhythm_tags = []
        if int(rstate.get("mute_turns") or 0) > 0 and now_m < float(rstate.get("mute_until") or 0.0):
            rhythm_tags.append(f"临时静音中(余{rstate['mute_turns']}轮)")
        if smart_on and 0 < tendency < 100 and int(rstate.get("boost_turns") or 0) > 0 and now_m < float(rstate.get("boost_until") or 0.0):
            rhythm_tags.append(f"活跃加分中(余{rstate['boost_turns']}轮)")
        rhythm_str = " | ".join(rhythm_tags) if rhythm_tags else "常规"
        return event.plain_result(
            f"【{PLUGIN_DISPLAY_NAME} v{PLUGIN_VERSION}】\n"
            f"人格：{self._voice['_persona_id']}（{self._voice['_source']}）\n"
            f"状态：{status}（{out_text}）\n"
            f"触发策略：{mode_text}\n"
            f"会话节奏：{rhythm_str}\n"
            f"语音模式：{'工具调用' if adv_on else '简单模式'}\n"
            f"语音语言：{lang}\n"
            f"TTS 模型：{pid}\n"
            f"白名单：{'开启' if self._get_enable_whitelist() else '关闭'}（{len(self._get_whitelist_umos())}项） | "
            f"黑名单：{'开启' if self._get_enable_blacklist() else '关闭'}（{len(self._get_blacklist_umos())}项）"
        )

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("on")
    async def btts_on(self, event: AstrMessageEvent):
        """开启语音回复"""
        self._record_session_from_event(event)
        self.config["enable"] = True
        self.config.save_config()
        yield event.plain_result(f"已开启{PLUGIN_DISPLAY_NAME}。")

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("off")
    async def btts_off(self, event: AstrMessageEvent):
        """关闭语音回复"""
        self._record_session_from_event(event)
        self.config["enable"] = False
        self.config.save_config()
        yield event.plain_result(f"已关闭{PLUGIN_DISPLAY_NAME}。")

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("say")
    async def btts_say(self, event: AstrMessageEvent, text: str = ""):
        """绕过对话模型直接合成一条测试语音：/btts say <台词>"""
        async with self._voice_scope(event):
            result, path = await self._btts_say_scoped(event, text)
        yield result
        if path:
            self._schedule_cache_cleanup(path, delay=AFTER_SENT_DELETE_DELAY_SEC)

    async def _btts_say_scoped(self, event, text):
        self._record_session_from_event(event)
        if not self._voice_enabled() or not self._is_event_allowed(event):
            return event.plain_result("插件、当前方案或会话已关闭语音。"), None
        speech_text = str(text or "").strip()
        if not speech_text:
            return event.plain_result("请提供测试台词，例如：/btts say 你好呀，这是一条测试语音"), None
        try:
            custom_model = self._get_active_custom_tts_model() if self._uses_direct_model() else None
            if custom_model:
                async with self._tts_semaphore:
                    audio_path = await asyncio.wait_for(
                        self._synthesize_with_custom_tts(custom_model, speech_text),
                        timeout=TTS_TIMEOUT_SEC,
                    )
            else:
                tts_provider = self._connected_provider(self._voice.get("tts_provider_id"))
                if not tts_provider:
                    return event.plain_result("未找到可用的 TTS 供应商，请在后台或声音设置中配置。"), None
                async with self._tts_semaphore:
                    audio_path = await asyncio.wait_for(
                        self._provider_audio(tts_provider, speech_text),
                        timeout=TTS_TIMEOUT_SEC,
                    )
            if not audio_path:
                return event.plain_result("TTS 合成返回空音频路径。"), None
            self._schedule_cache_cleanup(audio_path, delay=CACHE_DELETE_DELAY_SEC)
            return event.chain_result([Record.fromFileSystem(audio_path)]), audio_path
        except Exception as e:
            return event.plain_result(f"测试语音合成失败：{e}"), None

    async def _command_voice(self, event):
        row = self._match_plan(await self._selected_persona(event), event)
        if row and isinstance(row.get("settings"), dict):
            return f"方案「{row['name']}」", row["settings"]
        return None

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("lang")
    async def btts_lang(self, event: AstrMessageEvent, language: str = ""):
        """切换当前方案语音语言：/btts lang <语言|跟随正文>"""
        self._record_session_from_event(event)
        dest = await self._command_voice(event)
        if dest is None:
            yield event.plain_result("当前会话没有匹配的方案，请先在设置页添加。")
            return
        label, settings = dest
        v = str(language or "").strip()
        if not v:
            yield event.plain_result("请指定语言，例如：/btts lang 日语 或 /btts lang 跟随正文")
            return
        if v.lower() in SAME_LANG_ALIASES or v in SAME_LANG_ALIASES:
            settings["voice_language"] = SAME_LANG_LABEL
        else:
            settings["voice_language"] = v[:64]
        self.config.save_config()
        yield event.plain_result(f"{label}语音语言已切换为：{settings['voice_language']}")

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("smart")
    async def btts_smart(self, event: AstrMessageEvent, switch: str = ""):
        """开关智能判断模式：/btts smart <on|off>"""
        self._record_session_from_event(event)
        dest = await self._command_voice(event)
        if dest is None:
            yield event.plain_result("当前会话没有匹配的方案，请先在设置页添加。")
            return
        label, settings = dest
        v = str(switch or "").strip().lower()
        if v in ("off", "false", "0", "prob", "probability", "关", "关闭", "概率"):
            settings["enable_smart_judge"] = False
            self.config.save_config()
            yield event.plain_result(
                f"{label}已关闭智能判断，当前按纯概率触发（{settings.get('speak_tendency', 50)}%）。"
            )
            return
        if v in ("on", "true", "1", "smart", "decision", "ai", "开", "开启", "智能", "判断"):
            settings["enable_smart_judge"] = True
            self.config.save_config()
            t = settings.get('speak_tendency', 50)
            tier_label, _ = self._get_tendency_tier(t)
            yield event.plain_result(f"{label}已开启智能判断（当前说话倾向：{t} · {tier_label}）。")
            return
        yield event.plain_result(
            "请指定开关：/btts smart on（开启智能判断）或 /btts smart off（关闭，改走纯概率）"
        )

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("tendency")
    async def btts_tendency(self, event: AstrMessageEvent, level: str = ""):
        """设置当前方案说话倾向档位（0/25/50/75/100）：/btts tendency <档位>"""
        self._record_session_from_event(event)
        dest = await self._command_voice(event)
        if dest is None:
            yield event.plain_result("当前会话没有匹配的方案，请先在设置页添加。")
            return
        label, settings = dest
        try:
            raw = float(str(level or "").strip())
            if not math.isfinite(raw):
                raise ValueError
            if 0.0 < raw <= 1.0 and "." in str(level):
                raw *= 100.0
            val = self._snap_tendency(raw, -1)
            if val not in VALID_TENDENCY_LEVELS:
                raise ValueError
        except Exception:
            yield event.plain_result("请输入固定档位 0 / 25 / 50 / 75 / 100，例如：/btts tendency 50")
            return
        settings["speak_tendency"] = val
        self.config.save_config()
        if settings.get("enable_smart_judge", True):
            tier_label, _ = self._get_tendency_tier(val)
            yield event.plain_result(f"{label}说话倾向已更新为：{val}（智能判断：{tier_label}）")
        else:
            yield event.plain_result(f"{label}说话倾向已更新为：{val}%（纯概率触发）")

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("adv")
    async def btts_adv(self, event: AstrMessageEvent, switch: str = ""):
        """工具调用与简单模式切换：/btts adv <on|off>"""
        self._record_session_from_event(event)
        dest = await self._command_voice(event)
        if dest is None:
            yield event.plain_result("当前会话没有匹配的方案，请先在设置页添加。")
            return
        label, settings = dest
        v = str(switch or "").strip().lower()
        if v in ("on", "true", "1", "开", "开启"):
            settings["enable_advanced_tts"] = True
            self.config.save_config()
            yield event.plain_result(f"{label}已切换到工具调用模式。")
            return
        if v in ("off", "false", "0", "关", "关闭"):
            settings["enable_advanced_tts"] = False
            self.config.save_config()
            yield event.plain_result(f"{label}已切换到简单模式。")
            return
        yield event.plain_result("请指定开关：/btts adv on 或 /btts adv off")

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("allow")
    async def btts_allow(self, event: AstrMessageEvent):
        """将当前会话加入语音白名单并开启白名单"""
        self._record_session_from_event(event)
        umo, group_id, _, canonical_group_umo = self._extract_event_identity(event)
        target_umo = canonical_group_umo or umo
        if not target_umo:
            yield event.plain_result("无法获取当前会话 UMO。")
            return
        wl = self._get_whitelist_umos()
        if target_umo not in wl:
            wl.append(target_umo)
        bl = [x for x in self._get_blacklist_umos() if x not in (target_umo, umo, group_id)]
        self.config["enable_whitelist"] = True
        self.config["whitelist_umos"] = wl
        self.config["blacklist_umos"] = bl
        self.config.save_config()
        yield event.plain_result(f"已将当前会话加入白名单并开启白名单：{target_umo}")

    @filter.permission_type(filter.PermissionType.ADMIN)
    @btts.command("ban")
    async def btts_ban(self, event: AstrMessageEvent):
        """将当前会话加入语音黑名单并开启黑名单"""
        self._record_session_from_event(event)
        umo, _, _, canonical_group_umo = self._extract_event_identity(event)
        target_umo = canonical_group_umo or umo
        if not target_umo:
            yield event.plain_result("无法获取当前会话 UMO。")
            return
        bl = self._get_blacklist_umos()
        if target_umo not in bl:
            bl.append(target_umo)
        self.config["enable_blacklist"] = True
        self.config["blacklist_umos"] = bl
        self.config.save_config()
        yield event.plain_result(f"已将当前会话加入黑名单并开启黑名单：{target_umo}")
