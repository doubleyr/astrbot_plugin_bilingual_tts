"""Shared configuration schema, limits, and prompt templates."""

import re

PLUGIN_NAME = "astrbot_plugin_bilingual_tts"
PLUGIN_DISPLAY_NAME = "更好的TTS"
PLUGIN_VERSION = "2.0.0"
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
SPEAK_TENDENCY_TIERS = {
    5: ("极少", "强烈情绪或撒娇"),
    4: ("偶尔", "明显情绪、关心、安慰、撒娇或吐槽"),
    3: ("日常", "问候、闲聊和情绪互动"),
    2: ("主动", "包括简短问答和确认在内的大多数对话"),
    1: ("频繁", "包括信息说明和长回答在内的各类场景"),
}

VOICE_RUBRIC = (
    "按完整回复选一档。1=信息说明或长回答，2=简短问答或确认，3=问候或日常闲聊，"
    "4=明显情绪、关心、安慰或吐槽，5=强烈情绪或撒娇。"
)

# The short instruction also describes the tool field. Longer guidance goes
# only in the system prompt so providers do not receive two identical copies.
COMPANION_SCRIPT = (
    "台词说一两句重点即可。",
    "正文会显示，保留原意、称呼和否定，无需逐句翻译。",
)

VOICE_ONLY_SCRIPT = (
    "台词须独立、完整回答问题。",
    "用户只听语音，保留结论、条件、否定和数字原文，不要只给摘要。",
)

SIMPLE_PROMPT_TEMPLATE = """
[语音轨道输出规则]
先等其他工具完成，用原有语言和人设写完整正文。本轮要求提交台词时，必须在最终答复的正文末尾另起一行附一次隐藏标签 {tag}
[语音指令] 除非插件另有本轮语音状态限制，必须同时提交完整正文和台词。由插件决定是否发声。
""".strip()

TOOL_CALLING_PROMPT_TEMPLATE = """
[语音工具调用规则]
先等其他工具完成。每轮最终答复必须调用一次 `send_voice_message`，简短问候或确认也不要直接用文字结束。
插件的本轮语音状态限制优先。工具清单未提供该工具时只回复正文，不模拟调用。
[语音指令] 调用时必须同时提交完整正文和台词，由插件决定是否发声。
正文用原有聊天语言，只填 `reply_text`。台词只填 `text`。{score}不写过场白或语音标签。
""".strip()


CONFIG_VERSION = 4
PLAN_STATUSES = ("draft", "enabled", "disabled")
PLAN_FIELDS = frozenset({
    "voice_language", "enable_smart_judge", "threshold", "speak_probability",
    "enable_advanced_tts", "output_mode", "max_voice_length", "group_cooldown",
})
SOUND_FIELDS = ("tts_provider_id", "active_custom_tts_id", "voice_id")
TUNING_FIELDS = ("format", "sample_rate", "speed", "volume", "pitch", "sample_id", "sample_text", "extra")
RULE_DEFAULTS = {
    "enable_custom_judge": False,
    "custom_judge_rules": "",
    "enable_text_clean": True,
    "custom_clean_rules": "",
    "skip_code_and_url": True,
    "custom_prompt_template": "",
}
