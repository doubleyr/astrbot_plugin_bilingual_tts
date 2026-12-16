from __future__ import annotations

import asyncio
import base64
import fnmatch
import json
import math
import mimetypes
import os
import random
import re
import tempfile
import time
import traceback
import urllib.error
import urllib.request
import uuid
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
    from astrbot.api.web import error_response, json_response, request as web_request

    HAS_WEB_API = True
except ImportError:
    HAS_WEB_API = False

PLUGIN_NAME = "astrbot_plugin_bilingual_tts"
PLUGIN_DISPLAY_NAME = "更好的TTS"
PLUGIN_VERSION = "1.1.0"

VOICE_TAG_PATTERN = re.compile(r"<(?:voice|jp)>([\s\S]*?)</(?:voice|jp)>", re.IGNORECASE)
UNCLOSED_TAG_PATTERN = re.compile(r"<(?:voice|jp)>[\s\S]*$", re.IGNORECASE)
VOICE_MARKER_PATTERN = re.compile(r"\[voice\]", re.IGNORECASE)
MEANINGFUL_SPEECH_PATTERN = re.compile(r"[\w\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")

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

VALID_TRIGGER_MODES = ("smart", "probability")
VALID_OUTPUT_MODES = ("voice_then_text", "text_then_voice", "voice_only")

SMART_POST_CHECK_CHAR_LIMIT = 120
AUDIO_CACHE_EXTS = frozenset({".wav", ".mp3", ".ogg", ".silk", ".flac", ".aac", ".m4a"})
AFTER_SENT_DELETE_DELAY_SEC = 5.0
CACHE_DELETE_DELAY_SEC = 180.0
DEFERRED_CACHE_DELETE_DELAY_SEC = 600.0
STALE_CACHE_AGE_SEC = 600.0
SESSIONS_SAVE_DEBOUNCE_SEC = 10.0

TTS_CONCURRENCY_LIMIT = 4
TTS_TIMEOUT_SEC = 30.0
LLM_JUDGE_TIMEOUT_SEC = 12.0
PREVIEW_TRANSLATE_TIMEOUT_SEC = 15.0
MAX_PREVIEW_AUDIO_BYTES = 15 * 1024 * 1024
MAX_KNOWN_SESSIONS = 500
MAX_UMO_LIST_ITEMS = 500
MAX_TEXT_FIELD_LEN = 5000

PREVIEW_SAMPLES = {
    "日语": "こんにちは、音声テストです。",
    "英语": "Hello, this is a voice preview.",
    "韩语": "안녕하세요, 음성 테스트입니다.",
    "粤语": "你好呀，呢個係語音試聽測試。",
    "中文": "你好呀，这是一段语音试听测试。",
    "跟随正文": "你好呀，这是一段语音试听测试。",
}

DEFAULT_JUDGE_RULES = (
    "短句日常口语聊天说，用户明确要求发语音/朗读时说；"
    "长篇解释、代码、列表总结或用户拒绝时不发语音。"
)

SPEAK_TENDENCY_TIERS = (
    (
        20,
        "极低意愿",
        "【说话倾向：极低】除非用户明确要求发语音/朗读，或处于极强情绪/关键互动瞬间，否则一律只发文字、不要附带语音。",
    ),
    (
        45,
        "偏低意愿",
        "【说话倾向：偏低】保持克制，仅在用户明确要求发语音，或非常有情绪起伏/撒娇/吐槽的简短互动时附带语音；常规问答、平淡闲聊和长回复不发语音。",
    ),
    (
        75,
        "适中意愿",
        "【说话倾向：适中】日常闲聊、问候、情绪表达和简短口语回复适合发语音，用户明确要求时发语音；长篇解释、代码、列表总结或用户拒绝时不发语音。",
    ),
    (
        99,
        "偏高意愿",
        "【说话倾向：偏高】你很乐意用语音交流，绝大多数自然对话、问答和互动都尽量附带语音；仅在回复为大段代码、长列表/表格、超长说明或用户拒绝语音时才不发语音。",
    ),
    (
        100,
        "极高意愿",
        "【说话倾向：极高】你非常积极地使用语音回复，只要回复里有任何适合口语念出的内容就附带语音；仅在整条回复都是纯代码、纯链接、长数据表格或用户明确拒绝语音时才不发语音。",
    ),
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

SMART_SELF_SPLIT_TEMPLATE = """
[智能语音输出规则 - 系统自动附加]
1. 保持你原有的人设、语言和聊天风格正常输出正文，不要解释或提及此规则。
2. 自主判断是否附带语音，判断规则：{judge_rules}
3. 当判定需要发语音时，在回复最末尾换行附加 `<voice>...</voice>` 标签，里面用自然、贴合人设口癖的{lang}口语写出语音台词（禁止星号/括号动作描写，不要在标签外重复{lang}）；判定不发语音时，只输出正文，不要附加 `<voice>` 标签。
""".strip()

SAME_LANG_SPLIT_PROMPT = """
[语音轨道输出规则 - 系统自动附加]
1. 保持你原有的人设、语言和聊天风格正常输出正文；然后在回复最末尾换行附加 `<voice>...</voice>` 标签，里面用与你正文相同的语言写出适合直接朗读的纯口语台词（自行筛选或浓缩重点，聊天界面会自动隐藏此标签）。
2. `<voice>` 内只写纯口语台词，禁止星号/括号动作描写、链接、代码或颜文字。
3. 绝不要解释或提及此规则。
""".strip()

SMART_SELF_SAME_LANG_PROMPT = """
[智能语音输出规则 - 系统自动附加]
1. 保持你原有的人设、语言和聊天风格正常输出正文，不要解释或提及此规则。
2. 自主判断是否附带语音，判断规则：{judge_rules}
3. 当判定需要发语音时，在回复最末尾换行附加 `<voice>...</voice>` 标签，里面用与你正文相同的语言写出适合直接朗读的纯口语台词（自行筛选或浓缩重点，禁止星号/括号动作描写、链接、代码或颜文字）；判定不发语音时，只输出正文，不要附加 `<voice>` 标签。
""".strip()

TOOL_CALLING_PROMPT_TEMPLATE = """
[语音工具调用规则 - 系统自动附加]
1. `send_voice_message` 是轻量级日常语音回复工具，不要因为它是工具调用就过度克制；只要符合下方说话倾向，优先直接调用它发送语音（不要在正文里输出 `<voice>` 标签）。
2. 判定规则：{decision_hint}
3. `text` 参数请填写自然口语化的{lang_hint}台词（禁止星号/括号动作描写、链接或代码）。{emotion_hint}
4. 调用工具后请继续正常输出简短的文字回复（不要重复工具参数或提及此规则）。
""".strip()


@register(
    PLUGIN_NAME,
    "Amadeus",
    "觉得大佐口音很难绷？一个可替代原版语音回复的简单 TTS 插件，支持独立语音语言、情绪语调与语速控制、智能判断等常用功能。",
    PLUGIN_VERSION,
)
class BetterTTSPlugin(Star):
    def __init__(self, context: Context, config: AstrBotConfig):
        super().__init__(context)
        self.config = config

        # 并发与状态管理
        self._tts_semaphore = asyncio.Semaphore(TTS_CONCURRENCY_LIMIT)
        self._sessions_save_lock = asyncio.Lock()
        self._group_last_voice_ts: dict[str, float] = {}
        self._bg_tasks: set[asyncio.Task[Any]] = set()
        self._pending_cleanup_tasks: dict[str, asyncio.Task[Any]] = {}
        self._known_sessions: dict[str, dict[str, Any]] = {}
        self._sessions_dirty = False
        self._last_sessions_save_ts = 0.0
        self._sessions_save_task: asyncio.Task[Any] | None = None

        # 编译缓存（避免高频消息重复编译正则与解析 UMO 列表）
        self._compiled_clean_rules_src: str | None = None
        self._compiled_clean_rules: tuple[tuple[re.Pattern[str] | None, str, str], ...] = ()
        self._compiled_umo_cache: dict[
            str,
            tuple[tuple[str, ...], frozenset[str], frozenset[str], tuple[str, ...]],
        ] = {}

        self._migrate_legacy_config()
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

    def _get_advanced(self) -> dict[str, Any]:
        adv = self.config.get("advanced")
        return adv if isinstance(adv, dict) else {}

    def _get_target_language(self) -> str:
        lang = str(self.config.get("voice_language", "") or "").strip()
        if not lang:
            return "日语"
        if lang.lower() in SAME_LANG_ALIASES or lang in SAME_LANG_ALIASES:
            return SAME_LANG_LABEL
        return lang

    def _is_split_language_mode(self) -> bool:
        lang = self._get_target_language()
        return bool(lang) and lang not in SAME_LANG_ALIASES

    def _get_enable_smart_judge(self) -> bool:
        if "enable_smart_judge" in self.config:
            return bool(self.config.get("enable_smart_judge", True))
        legacy_mode = str(self.config.get("trigger_mode", "smart") or "smart").strip()
        return legacy_mode != "probability"

    def _get_speak_tendency(self) -> int:
        if "speak_tendency" in self.config:
            return self._clamp_int(self.config.get("speak_tendency"), 50, 1, 100)
        if "trigger_probability" in self.config and not self._get_enable_smart_judge():
            try:
                prob = float(self.config.get("trigger_probability", 1.0))
                if math.isfinite(prob):
                    pct = int(round(prob * 100)) if prob <= 1.0 else int(round(prob))
                    return max(1, min(100, pct))
            except (TypeError, ValueError):
                pass
        return 50

    @staticmethod
    def _get_tendency_tier(tendency: int) -> tuple[str, str]:
        val = max(1, min(100, int(tendency)))
        for upper, label, rule in SPEAK_TENDENCY_TIERS:
            if val <= upper:
                return label, rule
        _, label, rule = SPEAK_TENDENCY_TIERS[-1]
        return label, rule

    def _get_enable_custom_judge(self) -> bool:
        return bool(self.config.get("enable_custom_judge", False))

    def _get_custom_judge_rules(self) -> str:
        return str(self.config.get("custom_judge_rules", "") or "").strip()

    def _get_effective_judge_rules(self) -> str:
        _, tier_rule = self._get_tendency_tier(self._get_speak_tendency())
        if self._get_enable_custom_judge():
            custom = self._get_custom_judge_rules()
            if custom:
                return f"优先遵循规则：{custom}；同时结合{tier_rule}"
        return tier_rule

    def _get_enable_advanced_tts(self) -> bool:
        if "enable_advanced_tts" in self.config:
            return bool(self.config.get("enable_advanced_tts", False))
        return bool(self.config.get("enable_tool_calling", False))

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
            if protocol not in ("fish_audio", "openai"):
                protocol = "fish_audio"
            name = str(item.get("name") or "").strip()[:80] or (
                "Fish Audio 直连" if protocol == "fish_audio" else "OpenAI 兼容直连"
            )
            base_url = str(item.get("base_url") or "").strip()[:500]
            api_key = str(item.get("api_key") or "").strip()[:500]
            model = str(item.get("model") or "").strip()[:120]
            voice_id = str(item.get("voice_id") or "").strip()[:200]
            fmt = str(item.get("format") or "mp3").strip().lower()
            if fmt not in ("mp3", "wav", "opus"):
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
                    "voice_id": voice_id,
                    "speed": speed,
                    "volume": volume,
                    "format": fmt,
                }
            )
            if len(out) >= 30:
                break
        return out

    def _get_custom_tts_models(self) -> list[dict[str, Any]]:
        return self._normalize_custom_tts_models(self.config.get("custom_tts_models", []))

    def _get_active_custom_tts_id(self) -> str:
        return str(self.config.get("active_custom_tts_id", "") or "").strip()

    def _get_active_custom_tts_model(self, override_id: str = "") -> dict[str, Any] | None:
        models = self._get_custom_tts_models()
        if not models:
            return None
        target_id = override_id.strip() or self._get_active_custom_tts_id()
        if target_id:
            for m in models:
                if m["id"] == target_id:
                    return m
        return models[0]

    def _get_output_mode(self) -> str:
        mode = str(self.config.get("output_mode", "voice_then_text") or "voice_then_text").strip()
        return mode if mode in VALID_OUTPUT_MODES else "voice_then_text"

    def _get_enable_text_clean(self) -> bool:
        adv = self._get_advanced()
        if "enable_text_clean" in adv:
            return bool(adv.get("enable_text_clean", True))
        return bool(self.config.get("enable_text_clean", True))

    def _get_custom_clean_rules(self) -> str:
        adv = self._get_advanced()
        if "custom_clean_rules" in adv:
            return str(adv.get("custom_clean_rules") or "").strip()
        return str(self.config.get("custom_clean_rules", "") or "").strip()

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
        adv = self._get_advanced()
        val = adv.get("auto_clean_cache", True)
        return True if val is None else bool(val)

    def _get_custom_prompt_template(self) -> str:
        adv = self._get_advanced()
        return str(adv.get("custom_prompt_template", "") or "").strip()

    def _export_normalized_config(self) -> dict[str, Any]:
        return {
            "enable": bool(self.config.get("enable", True)),
            "tts_provider_id": str(self.config.get("tts_provider_id", "") or "").strip(),
            "voice_language": self._get_target_language(),
            "enable_smart_judge": self._get_enable_smart_judge(),
            "speak_tendency": self._get_speak_tendency(),
            "enable_custom_judge": self._get_enable_custom_judge(),
            "custom_judge_rules": self._get_custom_judge_rules(),
            "enable_advanced_tts": self._get_enable_advanced_tts(),
            "active_custom_tts_id": self._get_active_custom_tts_id(),
            "custom_tts_models": self._get_custom_tts_models(),
            "output_mode": self._get_output_mode(),
            "enable_whitelist": self._get_enable_whitelist(),
            "whitelist_umos": self._get_whitelist_umos(),
            "enable_blacklist": self._get_enable_blacklist(),
            "blacklist_umos": self._get_blacklist_umos(),
            "advanced": {
                "enable_text_clean": self._get_enable_text_clean(),
                "custom_clean_rules": self._get_custom_clean_rules(),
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
        if not pid:
            return None
        return {"id": pid, "label": pid}

    def _list_tts_providers(self) -> list[dict[str, str]]:
        seen: set[str] = set()
        items: list[dict[str, str]] = []
        if hasattr(self.context, "get_all_tts_providers"):
            try:
                for p in self.context.get_all_tts_providers() or []:
                    entry = self._extract_provider_entry(p)
                    if entry and entry["id"] not in seen:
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
                "config": self._export_normalized_config(),
                "tts_providers": self._list_tts_providers(),
                "chat_providers": self._list_chat_providers(),
                "sessions": self._collect_all_sessions(),
                "native_tts_enabled": self._is_native_tts_enabled(),
            }
        )

    async def api_save_config(self):
        payload = await web_request.json(default=None)
        if not isinstance(payload, dict):
            return error_response("无效的配置数据格式", status_code=400)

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
                speak_tendency = max(1, min(100, int(round(float(raw_tendency)))))
            except (TypeError, ValueError):
                return error_response("说话倾向必须是 1 到 100 之间的有效数字", status_code=400)
        elif "trigger_probability" in payload:
            try:
                p_val = float(payload.get("trigger_probability", 1.0))
                if not math.isfinite(p_val):
                    raise ValueError
                pct = int(round(p_val * 100)) if p_val <= 1.0 else int(round(p_val))
                speak_tendency = max(1, min(100, pct))
            except (TypeError, ValueError):
                return error_response("说话倾向必须是 1 到 100 之间的有效数字", status_code=400)
        else:
            speak_tendency = 50

        enable_custom_judge = bool(payload.get("enable_custom_judge", False))
        custom_judge_rules = str(payload.get("custom_judge_rules", "") or "").strip()
        if len(custom_judge_rules) > MAX_TEXT_FIELD_LEN:
            return error_response(f"自定义判断规则长度不能超过 {MAX_TEXT_FIELD_LEN} 字符", status_code=400)
        if "enable_advanced_tts" in payload:
            enable_advanced_tts = bool(payload.get("enable_advanced_tts", False))
        else:
            enable_advanced_tts = bool(payload.get("enable_tool_calling", False))
        custom_tts_models = self._normalize_custom_tts_models(
            payload.get("custom_tts_models", self._get_custom_tts_models())
        )
        active_custom_tts_id = str(payload.get("active_custom_tts_id", "") or "").strip()[:64]
        if custom_tts_models and not any(m["id"] == active_custom_tts_id for m in custom_tts_models):
            active_custom_tts_id = custom_tts_models[0]["id"]

        output_mode = str(payload.get("output_mode", "voice_then_text") or "voice_then_text").strip()
        if output_mode not in VALID_OUTPUT_MODES:
            return error_response("不支持的消息输出方式", status_code=400)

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
            return error_response(f"自定义清洗规则长度不能超过 {MAX_TEXT_FIELD_LEN} 字符", status_code=400)

        raw_max_len = adv_in.get("max_voice_length", "")
        if raw_max_len in (None, ""):
            max_voice_length = 200
        else:
            try:
                max_voice_length = max(10, min(2000, int(raw_max_len)))
            except (TypeError, ValueError):
                return error_response("最大语音字数必须是整数", status_code=400)

        raw_cooldown = adv_in.get("group_cooldown", "")
        if raw_cooldown in (None, ""):
            group_cooldown = 0
        else:
            try:
                group_cooldown = max(0, min(3600, int(raw_cooldown)))
            except (TypeError, ValueError):
                return error_response("群聊冷却时间必须是整数", status_code=400)

        auto_clean_cache = bool(adv_in.get("auto_clean_cache", True))
        custom_prompt_template = str(adv_in.get("custom_prompt_template", "") or "").strip()
        if len(custom_prompt_template) > MAX_TEXT_FIELD_LEN:
            return error_response(f"自定义提示词模板长度不能超过 {MAX_TEXT_FIELD_LEN} 字符", status_code=400)

        self.config["enable"] = enable
        self.config["tts_provider_id"] = tts_provider_id
        self.config["voice_language"] = voice_language
        self.config["enable_smart_judge"] = enable_smart_judge
        self.config["speak_tendency"] = speak_tendency
        self.config["enable_custom_judge"] = enable_custom_judge
        self.config["custom_judge_rules"] = custom_judge_rules
        self.config["enable_advanced_tts"] = enable_advanced_tts
        self.config["active_custom_tts_id"] = active_custom_tts_id
        self.config["custom_tts_models"] = custom_tts_models
        self.config["output_mode"] = output_mode
        self.config["enable_whitelist"] = enable_whitelist
        self.config["whitelist_umos"] = whitelist_umos
        self.config["enable_blacklist"] = enable_blacklist
        self.config["blacklist_umos"] = blacklist_umos
        self.config["advanced"] = {
            "enable_text_clean": enable_text_clean,
            "custom_clean_rules": custom_clean_rules,
            "max_voice_length": max_voice_length,
            "group_cooldown": group_cooldown,
            "auto_clean_cache": auto_clean_cache,
            "custom_prompt_template": custom_prompt_template,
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
            "judge_provider_id",
            "enable_tool_calling",
        ):
            if legacy_key in self.config:
                try:
                    del self.config[legacy_key]
                except Exception:
                    pass

        self.config.save_config()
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
        if not url:
            url = "https://api.fish.audio" if protocol == "fish_audio" else "https://api.openai.com/v1"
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
        if url.endswith("/audio/speech"):
            return url
        if url.endswith("/v1"):
            return f"{url}/audio/speech"
        return f"{url}/v1/audio/speech"

    def _synthesize_custom_tts_sync(
        self,
        model_cfg: dict[str, Any],
        text: str,
        emotion: str = "",
        speed_override: float | None = None,
    ) -> str:
        protocol = str(model_cfg.get("protocol") or "fish_audio").lower()
        url = self._build_custom_tts_url(str(model_cfg.get("base_url") or ""), protocol)
        api_key = str(model_cfg.get("api_key") or "").strip()
        model_name = str(model_cfg.get("model") or "").strip()
        voice_id = str(model_cfg.get("voice_id") or "").strip()
        fmt = str(model_cfg.get("format") or "mp3").lower()
        if fmt not in ("mp3", "wav", "opus"):
            fmt = "mp3"

        speed = float(speed_override) if speed_override is not None else float(model_cfg.get("speed", 1.0))
        speed = round(max(0.25, min(2.0, speed)), 2)
        volume = float(model_cfg.get("volume", 0.0))

        headers: dict[str, str] = {
            "Content-Type": "application/json",
            "User-Agent": "AstrBot-BetterTTS/1.0",
        }
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        emo = str(emotion or "").strip().strip("()（）").strip()
        if protocol == "fish_audio":
            if model_name:
                headers["model"] = model_name
            final_text = f"({emo}) {text}" if emo and not text.lstrip().startswith("(") else text
            body: dict[str, Any] = {
                "text": final_text,
                "format": fmt,
                "prosody": {"speed": speed, "volume": volume},
            }
            if voice_id:
                body["reference_id"] = voice_id
        else:
            body = {
                "model": model_name or "tts-1",
                "input": text,
                "voice": voice_id or "alloy",
                "response_format": fmt,
                "speed": speed,
            }
            if emo:
                body["instructions"] = emo

        req_obj = urllib.request.Request(
            url,
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req_obj, timeout=TTS_TIMEOUT_SEC) as resp:
                audio_bytes = resp.read()
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read().decode("utf-8", errors="replace")[:300]
            except Exception:
                pass
            raise RuntimeError(f"自定义 TTS 接口返回 HTTP {exc.code}: {err_body or exc.reason}") from exc

        if not audio_bytes:
            raise RuntimeError("自定义 TTS 接口返回了空音频数据")

        temp_dir = self._get_temp_dir()
        temp_dir.mkdir(parents=True, exist_ok=True)
        out_path = temp_dir / f"btts_custom_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}.{fmt}"
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=temp_dir, prefix="btts_tmp_", suffix=f".{fmt}", delete=False
        ) as tf:
            tf.write(audio_bytes)
            tmp_path = tf.name
        os.replace(tmp_path, out_path)
        return str(out_path)

    async def _synthesize_with_custom_tts(
        self,
        model_cfg: dict[str, Any],
        text: str,
        emotion: str = "",
        speed_override: float | None = None,
    ) -> str:
        return await asyncio.to_thread(
            self._synthesize_custom_tts_sync, model_cfg, text, emotion, speed_override
        )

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
        payload = await web_request.json(default=None)
        if not isinstance(payload, dict):
            return error_response("无效的请求数据", status_code=400)

        raw_text = str(payload.get("text", "") or "").strip()[:500]
        target_lang = str(
            payload.get("voice_language", "") or self._get_target_language()
        ).strip()[:64]
        if target_lang.lower() in SAME_LANG_ALIASES or target_lang in SAME_LANG_ALIASES:
            target_lang = SAME_LANG_LABEL

        if not raw_text:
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

        if self._get_enable_text_clean() or self._get_custom_clean_rules():
            speech_text = self._clean_speech_text(speech_text)
        if not speech_text or not MEANINGFUL_SPEECH_PATTERN.search(speech_text):
            return error_response("清洗后没有可朗读的有效文本，请换一句试试", status_code=400)
        if len(speech_text) > 300:
            speech_text = speech_text[:300]

        use_advanced = bool(payload.get("enable_advanced_tts", self._get_enable_advanced_tts()))
        custom_id = str(payload.get("custom_tts_id", "") or "").strip()
        custom_model = self._get_active_custom_tts_model(custom_id) if use_advanced else None
        inline_custom = payload.get("custom_tts_model")
        if use_advanced and isinstance(inline_custom, dict):
            normalized = self._normalize_custom_tts_models([inline_custom])
            if normalized:
                custom_model = normalized[0]

        audio_path = None
        try:
            if use_advanced and custom_model:
                async with self._tts_semaphore:
                    audio_path = await asyncio.wait_for(
                        self._synthesize_with_custom_tts(custom_model, speech_text),
                        timeout=TTS_TIMEOUT_SEC,
                    )
            else:
                provider_id = str(payload.get("tts_provider_id", "") or "").strip()
                tts_provider = await self._resolve_tts_provider(
                    event=None, override_provider_id=provider_id
                )
                if not tts_provider:
                    msg = (
                        "请先添加自定义直连 TTS 模型，或在模型提供商中启用默认 TTS"
                        if use_advanced
                        else "未找到可用的 TTS 模型，请先在模型提供商中启用 TTS"
                    )
                    return error_response(msg, status_code=400)
                async with self._tts_semaphore:
                    audio_path = await asyncio.wait_for(
                        tts_provider.get_audio(speech_text),
                        timeout=TTS_TIMEOUT_SEC,
                    )
            if not audio_path:
                return error_response("TTS 模型未返回有效音频文件", status_code=500)
            audio_bytes, err = await asyncio.to_thread(self._read_preview_audio_sync, audio_path)
            if err or not audio_bytes:
                return error_response(err or "读取音频失败", status_code=500)
            mime, _ = mimetypes.guess_type(audio_path)
            if not mime:
                mime = "audio/wav"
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
        temp_dir = self._get_temp_dir()
        if not temp_dir.is_dir():
            return 0
        now = time.time()
        removed = 0
        try:
            for item in temp_dir.iterdir():
                if not item.is_file() or item.suffix.lower() not in AUDIO_CACHE_EXTS:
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

    async def _resolve_tts_provider(
        self, event: AstrMessageEvent | None, override_provider_id: str | None = None
    ):
        provider_id = (
            override_provider_id
            if override_provider_id is not None
            else str(self.config.get("tts_provider_id", "") or "").strip()
        )
        if provider_id and hasattr(self.context, "get_provider_by_id"):
            p = self.context.get_provider_by_id(provider_id)
            if p is not None:
                return p
            logger.warning(
                f"[{PLUGIN_DISPLAY_NAME}] 未找到指定的 TTS 供应商 ID: {provider_id}，将回退到默认供应商。"
            )

        provider = None
        umo = getattr(event, "unified_msg_origin", None) if event is not None else None
        if umo and hasattr(self.context, "get_using_tts_provider_async"):
            provider = await self.context.get_using_tts_provider_async(umo=umo)
        elif umo and hasattr(self.context, "get_using_tts_provider"):
            provider = self.context.get_using_tts_provider(umo=umo)
        if not provider and hasattr(self.context, "get_all_tts_providers"):
            providers = self.context.get_all_tts_providers()
            if providers:
                provider = providers[0]
        return provider

    def _get_compiled_clean_rules(
        self,
    ) -> tuple[tuple[re.Pattern[str] | None, str, str], ...]:
        raw_rules = self._get_custom_clean_rules()
        if raw_rules == self._compiled_clean_rules_src:
            return self._compiled_clean_rules

        compiled: list[tuple[re.Pattern[str] | None, str, str]] = []
        for line in raw_rules.splitlines():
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
            return group_id
        if ":GroupMessage:" in umo or ":group:" in umo.lower():
            return umo
        return ""

    def _prune_expired_cooldowns(self, now: float, cooldown: int):
        if len(self._group_last_voice_ts) < 256:
            return
        expired = [k for k, ts in self._group_last_voice_ts.items() if (now - ts) >= cooldown]
        for k in expired:
            self._group_last_voice_ts.pop(k, None)

    def _is_group_in_cooldown(self, event: AstrMessageEvent) -> bool:
        cooldown = self._get_group_cooldown()
        if cooldown <= 0:
            return False
        gkey = self._get_group_key(event)
        if not gkey:
            return False
        last_ts = self._group_last_voice_ts.get(gkey, 0.0)
        return (time.monotonic() - last_ts) < cooldown

    def _try_reserve_group_cooldown(
        self, event: AstrMessageEvent
    ) -> tuple[bool, str, float | None]:
        """原子预占群冷却时间槽，防止高并发群聊多条消息同时绕过冷却。"""
        cooldown = self._get_group_cooldown()
        if cooldown <= 0:
            return True, "", None
        gkey = self._get_group_key(event)
        if not gkey:
            return True, "", None
        now = time.monotonic()
        self._prune_expired_cooldowns(now, cooldown)
        prev_ts = self._group_last_voice_ts.get(gkey)
        if prev_ts is not None and (now - prev_ts) < cooldown:
            return False, gkey, prev_ts
        self._group_last_voice_ts[gkey] = now
        return True, gkey, prev_ts

    def _rollback_group_cooldown(self, gkey: str, prev_ts: float | None):
        if not gkey:
            return
        if prev_ts is None:
            self._group_last_voice_ts.pop(gkey, None)
        else:
            self._group_last_voice_ts[gkey] = prev_ts

    # ------------------------------------------------------------------
    # 智能判断模型与 Prompt 构造（含 Prompt 缓存保护）
    # ------------------------------------------------------------------

    def _build_split_prompt(self, lang: str, self_decide: bool) -> str:
        custom_tpl = self._get_custom_prompt_template()
        judge_rules = self._get_effective_judge_rules()
        if custom_tpl:
            try:
                base = custom_tpl.format(lang=lang)
            except Exception:
                base = DEFAULT_PROMPT_TEMPLATE.format(lang=lang)
            if self_decide:
                base += (
                    f"\n5. 自主判断规则：{judge_rules}"
                    " 仅在符合规则时附带 `<voice>` 标签，不符合时只输出正文，不要附带 `<voice>`。"
                )
            return base
        if self_decide:
            return SMART_SELF_SPLIT_TEMPLATE.format(lang=lang, judge_rules=judge_rules)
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
    def _extract_tags_from_text(raw_text: str) -> tuple[list[str], bool, bool, str]:
        if not raw_text:
            return [], False, False, ""
        lower = raw_text.lower()
        has_voice_tag = (
            "<voice>" in lower or "<jp>" in lower or bool(VOICE_TAG_PATTERN.search(raw_text))
        )
        has_marker = bool(VOICE_MARKER_PATTERN.search(raw_text))
        if not has_voice_tag and not has_marker:
            return [], False, False, raw_text

        segments: list[str] = []
        if has_voice_tag:
            for m in VOICE_TAG_PATTERN.findall(raw_text):
                s = m.strip()
                if s:
                    segments.append(s)

        cleaned = VOICE_TAG_PATTERN.sub("", raw_text)
        cleaned = UNCLOSED_TAG_PATTERN.sub("", cleaned)
        cleaned = VOICE_MARKER_PATTERN.sub("", cleaned).strip()
        return segments, has_voice_tag, has_marker, cleaned

    # ------------------------------------------------------------------
    # 核心事件钩子链
    # ------------------------------------------------------------------

    @staticmethod
    def _disable_voice_tool_in_request(req: ProviderRequest):
        func_tool = getattr(req, "func_tool", None)
        if func_tool is not None and hasattr(func_tool, "remove_tool"):
            try:
                func_tool.remove_tool("send_voice_message")
            except Exception:
                pass

    @filter.on_llm_request()
    async def inject_voice_prompt(self, event: AstrMessageEvent, req: ProviderRequest):
        self._record_session_from_event(event)

        if (
            not bool(self.config.get("enable", True))
            or not self._is_event_allowed(event)
            or self._is_group_in_cooldown(event)
        ):
            setattr(event, "_btts_trigger", False)
            self._disable_voice_tool_in_request(req)
            return

        user_msg = (getattr(event, "message_str", "") or getattr(req, "prompt", "") or "").strip()
        setattr(event, "_btts_user_msg", user_msg)

        enable_tool = self._get_enable_advanced_tts()
        enable_smart = self._get_enable_smart_judge()
        tendency = self._get_speak_tendency()
        split_mode = self._is_split_language_mode()
        lang = self._get_target_language()
        cooldown_active = self._get_group_cooldown() > 0

        if enable_tool:
            if not enable_smart:
                triggered = tendency >= 100 or (random.random() <= tendency / 100.0)
                if not triggered:
                    setattr(event, "_btts_trigger", False)
                    self._disable_voice_tool_in_request(req)
                    return
                decision_hint = "本轮已触发语音回复，请务必先调用 `send_voice_message` 发送一条语音。"
                is_dynamic = cooldown_active or tendency < 100
            else:
                decision_hint = f"请积极按规则判断是否发语音，符合条件就直接调用工具：{self._get_effective_judge_rules()}"
                is_dynamic = cooldown_active

            setattr(event, "_btts_trigger", "tool_calling")
            setattr(event, "_btts_smart_stage", "")
            lang_hint = f"自然{lang}" if split_mode else "与正文相同的"
            custom_model = self._get_active_custom_tts_model()
            if custom_model:
                proto = str(custom_model.get("protocol") or "fish_audio").lower()
                if proto == "fish_audio":
                    emotion_hint = (
                        "每次调用请务必结合台词语境主动填写 `emotion`（用简洁英文情绪/语气词，如 "
                        "happy、excited、gentle、shy、proud、sad、angry、surprised、whispering、sarcastic、calm，不要加括号），"
                        "并可按情绪微调 `speed`（如兴奋/吐槽 1.05~1.2，温柔/低落 0.85~0.95，常规 1.0）。"
                    )
                else:
                    emotion_hint = (
                        "每次调用请务必结合台词语境主动填写 `emotion`（简短语气/情感指令，如 "
                        "cheerful and playful、soft and gentle、proud and teasing、excited、sad），"
                        "并可按情绪微调 `speed`（0.85~1.2，常规 1.0）。"
                    )
            else:
                emotion_hint = "可按语境填写 `emotion` 与 `speed` 参数。"
            injected = TOOL_CALLING_PROMPT_TEMPLATE.format(
                lang_hint=lang_hint,
                decision_hint=decision_hint,
                emotion_hint=emotion_hint,
            )
            self._inject_prompt_to_request(req, injected, dynamic=is_dynamic)
            return

        # 未开启工具调用：移除 send_voice_message，走零延迟一轮标签输出
        self._disable_voice_tool_in_request(req)

        if enable_smart:
            setattr(event, "_btts_trigger", "self_smart")
            setattr(event, "_btts_smart_stage", "self")
            judge_rules = self._get_effective_judge_rules()
            injected = (
                self._build_split_prompt(lang, self_decide=True)
                if split_mode
                else SMART_SELF_SAME_LANG_PROMPT.format(judge_rules=judge_rules)
            )
            is_dynamic = cooldown_active
        else:
            triggered = tendency >= 100 or (random.random() <= tendency / 100.0)
            setattr(event, "_btts_trigger", triggered)
            setattr(event, "_btts_smart_stage", "")
            if not triggered:
                return
            injected = (
                self._build_split_prompt(lang, self_decide=False)
                if split_mode
                else SAME_LANG_SPLIT_PROMPT
            )
            is_dynamic = cooldown_active or tendency < 100

        self._inject_prompt_to_request(req, injected, dynamic=is_dynamic)

    @filter.on_llm_response(priority=10)
    async def strip_voice_tags_from_llm_response(
        self, event: AstrMessageEvent, resp: LLMResponse
    ):
        """在响应落盘进多轮历史前剥离 <voice> 标签，避免上下文污染与重复 Token 消耗。"""
        completion = getattr(resp, "completion_text", None)
        if not isinstance(completion, str) or not completion:
            return
        segments, found_tag, found_marker, cleaned = self._extract_tags_from_text(completion)
        if not found_tag and not found_marker:
            return

        setattr(
            event,
            "_btts_llm_extract",
            {
                "voice_segments": segments,
                "found_tag": found_tag,
                "found_marker": found_marker,
            },
        )
        # 仅在剥离后仍有有效正文时改写 completion_text，防止空响应触发上游异常
        if cleaned:
            try:
                resp.completion_text = cleaned
            except Exception:
                pass

    @filter.on_decorating_result(priority=10)
    async def handle_bilingual_tts(self, event: AstrMessageEvent):
        self._record_session_from_event(event)
        result = event.get_result()
        if not result or not result.chain:
            return

        enable = bool(self.config.get("enable", True))
        output_mode = self._get_output_mode()
        max_len = self._get_max_voice_length()

        stashed = getattr(event, "_btts_llm_extract", None)
        setattr(event, "_btts_llm_extract", None)

        voice_segments: list[str] = (
            list(stashed.get("voice_segments", [])) if isinstance(stashed, dict) else []
        )
        found_tag = bool(stashed.get("found_tag")) if isinstance(stashed, dict) else False
        found_marker = bool(stashed.get("found_marker")) if isinstance(stashed, dict) else False
        chain_modified = False

        plain_texts: list[str] = []
        new_chain = []

        for comp in result.chain:
            if isinstance(comp, Plain):
                raw_text = comp.text or ""
                segs, has_tag, has_marker, cleaned = self._extract_tags_from_text(raw_text)
                if has_tag or has_marker:
                    chain_modified = True
                    if has_tag:
                        found_tag = True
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

        if triggered == "tool_calling":
            # 工具调用模式下若模型已通过 send_voice_message 发送语音，不再重复合成；
            # 若处于仅发语音模式，剥离多余的纯文本节点避免同时发出文字。
            if getattr(event, "_btts_tool_sent", False):
                if output_mode == "voice_only":
                    non_plain = [c for c in new_chain if not isinstance(c, Plain)]
                    result.chain = non_plain
                elif chain_modified and new_chain:
                    result.chain = new_chain
                return
            # 若模型未调工具但仍附带了 <voice> 标签，则兜底消费标签。
            if not found_tag:
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            speech_text = " ".join(voice_segments).strip()
        elif triggered == "self_smart":
            if split_mode:
                if not found_tag:
                    if chain_modified and new_chain:
                        result.chain = new_chain
                    return
                speech_text = " ".join(voice_segments).strip()
            else:
                if found_tag:
                    speech_text = " ".join(voice_segments).strip()
                elif found_marker:
                    speech_text = reply_plain
                else:
                    return
        elif split_mode:
            if not found_tag:
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            speech_text = " ".join(voice_segments).strip()
        else:
            if triggered is not True:
                return
            speech_text = " ".join(voice_segments).strip() if found_tag else reply_plain

        if speech_text and (self._get_enable_text_clean() or self._get_custom_clean_rules()):
            speech_text = self._clean_speech_text(speech_text)

        audio_record = None
        audio_path = ""
        if (
            speech_text
            and MEANINGFUL_SPEECH_PATTERN.search(speech_text)
            and len(speech_text) <= max_len
        ):
            reserved, gkey, prev_ts = self._try_reserve_group_cooldown(event)
            if not reserved:
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            try:
                tts_provider = await self._resolve_tts_provider(event)
                if tts_provider:
                    logger.info(
                        f"[{PLUGIN_DISPLAY_NAME}] 正在合成语音 ({self._get_target_language()}): {speech_text}"
                    )
                    async with self._tts_semaphore:
                        audio_path = await asyncio.wait_for(
                            tts_provider.get_audio(speech_text),
                            timeout=TTS_TIMEOUT_SEC,
                        )
                    if audio_path:
                        audio_record = Record.fromFileSystem(audio_path)
                        self._schedule_cache_cleanup(audio_path, delay=CACHE_DELETE_DELAY_SEC)
                    else:
                        self._rollback_group_cooldown(gkey, prev_ts)
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] TTS 返回空音频路径。")
                else:
                    self._rollback_group_cooldown(gkey, prev_ts)
                    logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 未找到可用的 TTS 供应商。")
            except asyncio.TimeoutError:
                self._rollback_group_cooldown(gkey, prev_ts)
                logger.error(f"[{PLUGIN_DISPLAY_NAME}] TTS 合成超时（>{TTS_TIMEOUT_SEC:.0f}s）。")
            except Exception:
                self._rollback_group_cooldown(gkey, prev_ts)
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

        if new_chain:
            result.chain = new_chain

    @filter.after_message_sent()
    async def on_after_message_sent(self, event: AstrMessageEvent):
        deferred = list(getattr(event, "_btts_deferred_voices", []) or [])
        if deferred:
            setattr(event, "_btts_deferred_voices", [])
            for audio_record, audio_path in deferred:
                if audio_path and not await asyncio.to_thread(os.path.isfile, audio_path):
                    self._cancel_cache_cleanup(audio_path)
                    logger.warning(
                        f"[{PLUGIN_DISPLAY_NAME}] 后置语音缓存文件已不存在（可能因上游响应超时过久已被清理），已跳过发送: {audio_path}"
                    )
                    continue
                try:
                    await event.send(MessageChain([audio_record]))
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

    @filter.llm_tool(name="send_voice_message")
    async def send_voice_message_tool(
        self,
        event: AstrMessageEvent,
        text: str,
        language: str = "",
        emotion: str = "",
        speed: float = 1.0,
    ) -> str:
        """轻量级日常聊天语音发送工具，用于向当前会话发送一条口语语音消息。只要符合系统提示中的说话倾向或日常闲聊/情绪互动场景，就应积极直接调用，不必因为是工具调用而过度保守。

        Args:
            text(string): 要朗读的纯口语台词内容，不要包含星号动作描写、代码块或链接。
            language(string): 语音语言名称（可选，如 日语、英语、中文），留空则沿用插件配置。
            emotion(string): 当前台词对应的情绪/语调标签（强烈建议每次调用都结合台词语气填写，不要留空；如 happy、excited、gentle、shy、proud、sad、angry、surprised、whispering、sarcastic、calm）。
            speed(number): 语速倍率（默认 1.0，范围 0.25~2.0；可随情绪微调，如兴奋/吐槽 1.05~1.2，温柔/低落 0.85~0.95）。
        """
        if not bool(self.config.get("enable", True)) or not self._get_enable_advanced_tts():
            return "语音工具未启用，请直接输出文字回复。"
        if not self._is_event_allowed(event):
            return "当前会话未开放语音权限，请直接输出文字回复。"
        if getattr(event, "_btts_tool_sent", False):
            return (
                "本轮已发送过语音，请直接结束本轮回复，不要再输出文字。"
                if self._get_output_mode() == "voice_only"
                else "本轮已发送过语音，请直接输出简短的文字回复即可。"
            )

        speech_text = str(text or "").strip()
        if speech_text and (self._get_enable_text_clean() or self._get_custom_clean_rules()):
            speech_text = self._clean_speech_text(speech_text)

        max_len = self._get_max_voice_length()
        if not speech_text or not MEANINGFUL_SPEECH_PATTERN.search(speech_text):
            return "台词内容为空或无有效发音字符，已跳过语音发送。"
        if len(speech_text) > max_len:
            return f"台词长度 {len(speech_text)} 超过上限 {max_len}，请改用简短文字回复。"

        reserved, gkey, prev_ts = self._try_reserve_group_cooldown(event)
        if not reserved:
            return "群聊语音仍在冷却中，本轮请只发文字回复。"

        try:
            custom_model = self._get_active_custom_tts_model()
            lang_label = str(language or "").strip() or self._get_target_language()
            extra_info = []
            if emotion:
                extra_info.append(f"emotion={emotion}")
            speed_override = None
            try:
                sp = float(speed)
                if math.isfinite(sp) and abs(sp - 1.0) > 1e-3:
                    speed_override = max(0.25, min(2.0, sp))
                    extra_info.append(f"speed={speed_override}")
            except (TypeError, ValueError):
                pass
            extra_str = f" [{', '.join(extra_info)}]" if extra_info else ""

            if custom_model:
                logger.info(
                    f"[{PLUGIN_DISPLAY_NAME}] [高级TTS/{custom_model['name']}] 正在合成语音 ({lang_label}){extra_str}: {speech_text}"
                )
                async with self._tts_semaphore:
                    audio_path = await asyncio.wait_for(
                        self._synthesize_with_custom_tts(
                            custom_model,
                            speech_text,
                            emotion=str(emotion or "").strip(),
                            speed_override=speed_override,
                        ),
                        timeout=TTS_TIMEOUT_SEC,
                    )
            else:
                tts_provider = await self._resolve_tts_provider(event)
                if not tts_provider:
                    self._rollback_group_cooldown(gkey, prev_ts)
                    return "未配置自定义模型且未找到可用的默认 TTS 供应商，请只发文字回复。"
                logger.info(
                    f"[{PLUGIN_DISPLAY_NAME}] [高级TTS/回退默认] 正在合成语音 ({lang_label}){extra_str}: {speech_text}"
                )
                async with self._tts_semaphore:
                    audio_path = await asyncio.wait_for(
                        tts_provider.get_audio(speech_text),
                        timeout=TTS_TIMEOUT_SEC,
                    )
            if not audio_path:
                self._rollback_group_cooldown(gkey, prev_ts)
                return "TTS 合成返回空路径，请改用文字回复。"

            audio_record = Record.fromFileSystem(audio_path)
            output_mode = self._get_output_mode()
            if output_mode == "text_then_voice":
                # 工具调用后模型还需继续生成文字回复（遇到上游超时重试可能耗时数分钟），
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
            if output_mode == "voice_only":
                return "语音已发送。当前为「仅发语音」模式，请直接结束本轮回复，不要再输出多余文字。"
            return "语音已准备并安排发送，请继续输出简短的文字回复。"
        except asyncio.TimeoutError:
            self._rollback_group_cooldown(gkey, prev_ts)
            return "TTS 合成超时，请直接用文字回复。"
        except Exception:
            self._rollback_group_cooldown(gkey, prev_ts)
            logger.error(f"[{PLUGIN_DISPLAY_NAME}] [Tool] 合成失败:\n{traceback.format_exc()}")
            return "语音合成失败，请直接用文字回复。"

    # ------------------------------------------------------------------
    # 管理员快捷指令
    # ------------------------------------------------------------------

    @filter.permission_type(filter.PermissionType.ADMIN)
    @filter.command("btts")
    async def btts_command(self, event: AstrMessageEvent, action: str = "", value: str = ""):
        """管理「更好的TTS」插件：/btts [on|off|lang <语言>|smart <on|off>|tendency <1~100>|adv <on|off>|allow|ban]"""
        self._record_session_from_event(event)
        act = action.strip().lower()
        if not act:
            status = "开启" if self.config.get("enable", True) else "关闭"
            lang = self._get_target_language()
            smart_on = self._get_enable_smart_judge()
            tendency = self._get_speak_tendency()
            tier_label, _ = self._get_tendency_tier(tendency)
            adv_on = self._get_enable_advanced_tts()
            custom_m = self._get_active_custom_tts_model() if adv_on else None
            mode_text = (
                f"智能判断开启（说话倾向 {tendency} · {tier_label}）"
                if smart_on
                else f"纯概率触发（{tendency}%）"
            )
            pid = self.config.get("tts_provider_id", "") or "自动（默认/首个可用）"
            out_map = {
                "voice_then_text": "语音在前 + 文字",
                "text_then_voice": "文字在前 + 语音",
                "voice_only": "仅发语音",
            }
            out_text = out_map.get(self._get_output_mode(), "语音在前 + 文字")
            yield event.plain_result(
                f"【{PLUGIN_DISPLAY_NAME} v{PLUGIN_VERSION}】\n"
                f"状态：{status}（{out_text}）\n"
                f"触发策略：{mode_text}\n"
                f"高级 TTS：{'开启（' + (custom_m['name'] if custom_m else '回退默认') + ' + 工具调用）' if adv_on else '关闭'}\n"
                f"语音语言：{lang}\n"
                f"TTS 模型：{pid}\n"
                f"白名单：{'开启' if self._get_enable_whitelist() else '关闭'}（{len(self._get_whitelist_umos())}项） | "
                f"黑名单：{'开启' if self._get_enable_blacklist() else '关闭'}（{len(self._get_blacklist_umos())}项）\n"
                "用法：/btts on | off | lang <语言> | smart <on|off> | tendency <1~100> | adv <on|off> | allow | ban"
            )
            return

        if act in ("on", "enable", "开"):
            self.config["enable"] = True
            self.config.save_config()
            yield event.plain_result(f"已开启{PLUGIN_DISPLAY_NAME}。")
            return

        if act in ("off", "disable", "关"):
            self.config["enable"] = False
            self.config.save_config()
            yield event.plain_result(f"已关闭{PLUGIN_DISPLAY_NAME}。")
            return

        if act in ("lang", "language", "语言"):
            v = value.strip()
            if not v:
                yield event.plain_result("请指定语言，例如：/btts lang 日语 或 /btts lang 跟随正文")
                return
            if v.lower() in SAME_LANG_ALIASES or v in SAME_LANG_ALIASES:
                self.config["voice_language"] = SAME_LANG_LABEL
            else:
                self.config["voice_language"] = v[:64]
            self.config.save_config()
            yield event.plain_result(f"语音语言已切换为：{self._get_target_language()}")
            return

        if act in ("smart", "mode", "trigger", "智能", "模式", "方案"):
            v = value.strip().lower()
            if v in ("off", "false", "0", "prob", "probability", "关", "关闭", "概率"):
                self.config["enable_smart_judge"] = False
                self.config.save_config()
                yield event.plain_result(
                    f"已关闭智能判断，当前按纯概率触发（{self._get_speak_tendency()}%）。"
                )
                return
            if v in ("on", "true", "1", "smart", "decision", "ai", "开", "开启", "智能", "判断"):
                self.config["enable_smart_judge"] = True
                self.config.save_config()
                t = self._get_speak_tendency()
                tier_label, _ = self._get_tendency_tier(t)
                yield event.plain_result(f"已开启智能判断（当前说话倾向：{t} · {tier_label}）。")
                return
            yield event.plain_result(
                "请指定开关：/btts smart on（开启智能判断）或 /btts smart off（关闭，改走纯概率）"
            )
            return

        if act in ("tendency", "prob", "probability", "倾向", "概率"):
            try:
                raw = float(value.strip())
                if not math.isfinite(raw):
                    raise ValueError
                if 0.0 < raw <= 1.0 and "." in value.strip():
                    val = int(round(raw * 100))
                else:
                    val = int(round(raw))
                if not (1 <= val <= 100):
                    raise ValueError
            except Exception:
                yield event.plain_result("请输入 1 到 100 之间的整数，例如：/btts tendency 70")
                return
            self.config["speak_tendency"] = val
            self.config.save_config()
            if self._get_enable_smart_judge():
                tier_label, _ = self._get_tendency_tier(val)
                yield event.plain_result(f"说话倾向已更新为：{val}（智能判断：{tier_label}）")
            else:
                yield event.plain_result(f"说话倾向已更新为：{val}%（纯概率触发）")
            return

        if act in ("allow", "whitelist", "白名单"):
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
            return

        if act in ("adv", "advanced", "tool", "tools", "高级", "工具", "工具调用"):
            v = value.strip().lower()
            if v in ("on", "true", "1", "开", "开启"):
                self.config["enable_advanced_tts"] = True
                self.config.save_config()
                yield event.plain_result("已开启高级 TTS（自定义直连 + 自动工具调用）。")
                return
            if v in ("off", "false", "0", "关", "关闭"):
                self.config["enable_advanced_tts"] = False
                self.config.save_config()
                yield event.plain_result("已关闭高级 TTS，恢复一轮标签输出。")
                return
            yield event.plain_result("请指定开关：/btts adv on 或 /btts adv off")
            return

        if act in ("ban", "blacklist", "黑名单"):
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
            return

        yield event.plain_result(
            "未知参数。用法：/btts on | off | lang <语言> | smart <on|off> | tendency <1~100> | adv <on|off> | allow | ban"
        )
