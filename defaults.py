"""Shared configuration schema, limits, and prompt templates."""

import re

PLUGIN_NAME = "astrbot_plugin_bilingual_tts"
PLUGIN_DISPLAY_NAME = "更好的TTS"
PLUGIN_VERSION = "1.7.1"
COSYVOICE_MODEL = "FunAudioLLM/CosyVoice2-0.5B"

MEANINGFUL_SPEECH_PATTERN = re.compile(r"[^\W_]")
# Keep quoted fences inside the quote. Leaving the block also ends an
# unclosed quoted fence, so it cannot swallow the actual reply below it.
CODE_PATTERN = re.compile(
    r"^(?P<quote>(?: {0,3}>)+[ \t]?)?(?:(?P<indent>(?: {4}|\t)[ \t]*)[^\n]*"
    r"| {0,3}(?P<fence>`{3,}(?!`)|~{3,}(?!~))[^\n]*\n[\s\S]*?"
    r"(?:(?P<closed>^(?(quote)(?: {0,3}>)+[ \t]?) {0,3}(?P=fence)[`~]*[ \t]*\r?$)"
    r"|(?(quote)^(?! {0,3}>)|\Z)|\Z))"
    r"|(?<!`)(?P<ticks>`+)(?!`)[\s\S]*?(?<!`)(?P=ticks)(?!`)",
    re.MULTILINE,
)
MD_LINK_PATTERN = re.compile(r"\[([^\[\]]+)\]\((?:https?://|www\.)[^)]+\)")
URL_PATTERN = re.compile(r"(?:https?://|www\.)[^\s，。！？；、<>「」“”]+", re.IGNORECASE)
MD_BOLD_PATTERN = re.compile(r"\*\*([^*\n]+?)\*\*")
STAR_ACTION_PATTERN = re.compile(r"(?<!\*)\*[^*\n]{1,40}\*(?!\*)")
MD_HEADING_QUOTE_PATTERN = re.compile(r"(?m)^\s*(?:#{1,6}\s+|>\s+|[-*+]\s+)")
MD_EMPHASIS_PATTERN = re.compile(r"[*_~]+")
WHITESPACE_PATTERN = re.compile(r"\s+")

SAME_LANG_LABEL = "跟随正文"
SAME_LANG_ALIASES = frozenset({"跟随正文", "跟随正文（不翻译）", "不翻译", "原语言", "same", "none"})

VALID_OUTPUT_MODES = ("text_then_voice", "voice_then_text", "text_async_voice", "voice_only")

AUDIO_CACHE_EXTS = frozenset({".wav", ".mp3", ".ogg", ".silk", ".flac", ".aac", ".m4a", ".opus"})
AFTER_SENT_DELETE_DELAY_SEC = 5.0
CACHE_DELETE_DELAY_SEC = 180.0
DEFERRED_CACHE_DELETE_DELAY_SEC = 600.0
STALE_CACHE_AGE_SEC = 600.0
SESSIONS_SAVE_DEBOUNCE_SEC = 10.0

TTS_CONCURRENCY_LIMIT = 4
TTS_QUEUE_SEC = 30.0
ACCESS_KEYS = ("enable",)
SAVE_FAILED = "保存失败，已恢复原设置。请检查配置目录权限和磁盘空间后重试。"
TTS_TIMEOUT_SEC = 15.0
VOICE_SEND_TIMEOUT_SEC = 15.0
PLATFORM_UPLOAD_SEND_TIMEOUT_SEC = 25.0
TTS_VOICE_ONLY_TIMEOUT_SEC = 30.0
TTS_PER_ATTEMPT_TIMEOUT_SEC = 12.0
TTS_VOICE_ONLY_RETRY_COUNT = 2
TTS_RETRY_BACKOFF_SEC = 0.8
TTS_TRANSIENT_HTTP_CODES = frozenset({408, 429, 500, 502, 503, 504})

VALID_CUSTOM_FORMATS = ("mp3", "wav", "opus", "flac", "pcm16", "ogg", "aac")

AUDIO_MIME_MAP = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".flac": "audio/flac",
    ".aac": "audio/aac",
    ".m4a": "audio/mp4",
}

DANGEROUS_REGEX_PATTERNS = (
    (re.compile(r"\([^)]*(?<!\\)[+*](?!\?)[^)]*\)[+*]"), "嵌套量词", "如 (a+)+, (.+)+ 会导致指数级回溯"),
    (re.compile(r"\.\*\.\*|\.\+\.\+|\.\*\?\.\+|\.\+\?\.\*"), "连续通配符", "如 .*.*, .+.+ 会导致大量回溯"),
    (
        re.compile(r"\.\+(?!\?).*\.\+(?!\?)|\.\*(?!\?).*\.\*(?!\?)"),
        "多重贪婪匹配",
        "多个贪婪匹配可能导致性能问题",
    ),
    (re.compile(r"\(\s*\)[+*]"), "空匹配循环", "空括号加量词会导致无限循环"),
    (re.compile(r"\(\([^)]*(?<!\\)[+*](?!\?)[^)]*\)[+*]\)"), "深层嵌套量词", "多层嵌套量词风险极高"),
    (
        re.compile(
            r"\([^)]*\|[^)]*(?<!\\)[+*](?!\?)[^)]*\)[+*]|\([^)]*(?<!\\)[+*](?!\?)[^)]*\|[^)]*\)[+*]"
        ),
        "交替量词组合",
        "如 (a|b+)+ 可能导致回溯",
    ),
)
CRITICAL_DANGER_REGEX_NAMES = frozenset({"嵌套量词", "深层嵌套量词", "空匹配循环", "交替量词组合"})
REGEX_QUANTIFIER_PATTERN = re.compile(r"[+*?]|\{\d+,?\d*\}")
MAX_PREVIEW_AUDIO_BYTES = 15 * 1024 * 1024
MAX_KNOWN_SESSIONS = 500
MAX_UMO_LIST_ITEMS = 500
MAX_TEXT_FIELD_LEN = 5000
MAX_RHYTHM_SESSIONS = 500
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

# Ordered from the strictest tier to the most permissive one.
SPEAK_TENDENCY_TIERS = (
    (0, "极少", "强烈情绪或撒娇"),
    (25, "偶尔", "明显情绪、关心、安慰、撒娇或吐槽"),
    (50, "日常", "问候、闲聊和情绪互动"),
    (75, "主动", "包括简短问答和确认在内的大多数对话"),
    (100, "频繁", "包括信息说明和长回答在内的各类场景"),
)

VALID_TENDENCY_LEVELS = tuple(tier[0] for tier in SPEAK_TENDENCY_TIERS)

VOICE_RUBRIC = (
    "按完整回复选一档。1=信息说明或长回答，2=简短问答或确认，3=问候或日常闲聊，"
    "4=明显情绪、关心、安慰或吐槽，5=强烈情绪或撒娇。纯代码或纯链接只发文字。"
)

# The short instruction also describes the tool field. Longer guidance goes
# only in the system prompt so providers do not receive two identical copies.
COMPANION_SCRIPT = (
    "台词说一两句重点即可。",
    "正文会显示，保留原意、称呼和否定，无需逐句翻译。",
)

VOICE_ONLY_SCRIPT = (
    "台词须独立、完整回答问题。",
    "用户只听语音，保留结论、条件、否定和数字原文，不要只给摘要。"
    "需要链接、代码、表格、多步说明或无法在限字内说完整时，只发完整文字。"
)

SIMPLE_PROMPT_TEMPLATE = """
[语音轨道输出规则]
用原有语言和人设写完整正文。仅当本轮允许且适合发声时，在末尾另起一行附一次隐藏标签 {tag}
""".strip()

TOOL_CALLING_PROMPT_TEMPLATE = """
[语音工具调用规则]
仅当本轮允许且适合发声时调用一次 `send_voice_message`，否则只回文字。先等其他工具完成。
不写过场白或语音标签。用原有聊天语言把完整答复合并到 `reply_text`，台词只填 `text`。{score}
""".strip()


# v1.2 的顶层语音字段继续存放 default。复制时只取人格字段，不复制模型库、密钥和名单。
VOICE_FIELDS = (
    "tts_provider_id",
    "voice_language",
    "enable_smart_judge",
    "speak_tendency",
    "speak_probability",
    "enable_custom_judge",
    "custom_judge_rules",
    "enable_advanced_tts",
    "single_round_tool",
    "active_custom_tts_id",
    "voice_id",
    "output_mode",
)
VOICE_ADVANCED = (
    "enable_text_clean",
    "custom_clean_rules",
    "skip_code_and_url",
    "skip_regex_rules",
    "max_voice_length",
    "group_cooldown",
    "custom_prompt_template",
)


RULE_DEFAULTS = {
    "enable_custom_judge": False,
    "custom_judge_rules": "",
    "enable_text_clean": True,
    "custom_clean_rules": "",
    "skip_code_and_url": True,
    "skip_regex_rules": "",
    "custom_prompt_template": "",
}


def _rule_values(settings):
    advanced = settings.get("advanced")
    advanced = dict(advanced) if isinstance(advanced, dict) else {}
    # Earlier top-level cleanup fields are fallbacks only.
    for key in ("enable_text_clean", "custom_clean_rules"):
        if key in settings:
            advanced.setdefault(key, settings[key])
    return {
        k: (advanced if k in VOICE_ADVANCED else settings).get(k, default)
        for k, default in RULE_DEFAULTS.items()
    }


def _with_rule(settings, values):
    merged = {**settings, "advanced": dict(settings.get("advanced", {}))}
    for k in RULE_DEFAULTS:
        dest = merged["advanced"] if k in VOICE_ADVANCED else merged
        dest[k] = values[k]
    return merged


SOUND_FIELDS = ("tts_provider_id", "active_custom_tts_id", "voice_id")
PLAN_FIELDS = frozenset(VOICE_FIELDS).difference(SOUND_FIELDS) | {"advanced"}
REQUIRED_PLAN_FIELDS = PLAN_FIELDS - {"single_round_tool", "speak_probability"}
