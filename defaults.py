"""Shared configuration schema, limits, and prompt templates."""

import re

PLUGIN_NAME = "astrbot_plugin_bilingual_tts"
PLUGIN_DISPLAY_NAME = "更好的TTS"
PLUGIN_VERSION = "1.7.1"
COSYVOICE_MODEL = "FunAudioLLM/CosyVoice2-0.5B"

VOICE_TAG_PATTERN = re.compile(
    r"<(?P<tag>voice|jp)(?=[\s>])(?P<attrs>[^>]*)>(?P<body>[\s\S]*?)</(?P=tag)>",
    re.IGNORECASE,
)
UNCLOSED_TAG_PATTERN = re.compile(r"</?(?:voice|jp)(?:\s+[^>]*)?>", re.IGNORECASE)
VOICE_MARKER_PATTERN = re.compile(r"\[voice\]", re.IGNORECASE)
MEANINGFUL_SPEECH_PATTERN = re.compile(r"[^\W_]")
# A negative request must not count as an invitation to speak.
NEGATED_VOICE_REQUEST = re.compile(
    r"(?:别|不要|不用|不想|不许|请勿|禁止|暂停|关闭|关掉|停掉|停用|取消|拒绝|不方便听)"
    r"\s*(?:再|老|继续)?\s*(?:给我)?\s*(?:自动)?\s*(?:发|用|回|放|来|使用|发送|播放)?(?:条|一条|一段|个|一个)?\s*语音"
    r"|(?:别|不要|不用|请勿)\s*(?:再)?\s*(?:念|读|说)出来"
    r"|(?:打字|文字回复)(?:就行|就好|即可)|只(?:用|要|发|回)文字"
)
INTENT_SPEAK_PATTERN = re.compile(
    r"(?:用|发|回|来条|来一段|切换成?)\s*语音(?:说|回|念|读|聊聊)?"
    r"|(?:念|读)出来(?:听听)?|说出来听听|开口说话"
)
VOICE_HELP_PATTERN = re.compile(
    r"(?:如何|怎么|怎样|为什么|为啥|哪里|在哪)[^，,。？！?!\n]*(?:语音|读出来|念出来)"
    r"|语音\s*(?:设置|开关|功能|怎么|如何)"
)

# Keep protocol examples literal, even when a real speech tag follows the example.
CODE_PATTERN = re.compile(
    r"^ {0,3}(?P<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}(?P=fence)[`~]*[ \t]*\r?$|\Z)"
    r"|(?<!`)(?P<ticks>`+)(?!`)[\s\S]*?(?<!`)(?P=ticks)(?!`)",
    re.MULTILINE,
)
MD_LINK_PATTERN = re.compile(r"\[([^\]]+)\]\((?:https?://|www\.)[^)]+\)")
URL_PATTERN = re.compile(r"(?:https?://|www\.)[^\s，。！？；、<>「」“”]+", re.IGNORECASE)
MD_BOLD_PATTERN = re.compile(r"\*\*([^*\n]+?)\*\*")
STAR_ACTION_PATTERN = re.compile(r"(?<!\*)\*[^*\n]{1,40}\*(?!\*)")
MD_HEADING_QUOTE_PATTERN = re.compile(r"(?m)^\s*(?:#{1,6}\s+|>\s+|[-*+]\s+)")
MD_EMPHASIS_PATTERN = re.compile(r"[*_~]+")
WHITESPACE_PATTERN = re.compile(r"\s+")

SAME_LANG_LABEL = "跟随正文"
SAME_LANG_ALIASES = frozenset({"跟随正文", "跟随正文（不翻译）", "不翻译", "原语言", "same", "none"})

TEXT_FIRST_MODES = ("text_then_voice", "text_async_voice")
VALID_OUTPUT_MODES = ("voice_then_text", *TEXT_FIRST_MODES, "voice_only")

AUDIO_CACHE_EXTS = frozenset({".wav", ".mp3", ".ogg", ".silk", ".flac", ".aac", ".m4a"})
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

VALID_CUSTOM_PROTOCOLS = (
    "fish_audio",
    "openai",
    "minimax",
    "mimo",
    "elevenlabs",
    "volcengine",
    "dashscope",
    "gpt_sovits",
    "edge_tts",
    "azure",
    "gemini",
    "stepfun",
    "deepseek",
)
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
PREVIEW_TRANSLATE_TIMEOUT_SEC = 15.0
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

SMART_SELF_SPLIT_TEMPLATE = (
    """
[智能语音输出规则 - 系统自动附加]
1. 保持你原有的人设、语言和聊天风格正常输出正文，不要解释或提及此规则。
2. """
    + VOICE_RUBRIC
    + """{custom_rule_line}
3. 达到本轮门槛时，在回复最末尾换行附加 `<voice score="1~5">...</voice>` 标签，用符合人设的{lang}口语说一句重点，保留原意与否定，避免逐字翻译（禁止星号/括号动作描写，不要在标签外重复{lang}，系统会自动隐藏标签并按阈值决定是否合成）。纯代码/纯链接/明确不适合朗读时无需附带标签。
"""
).strip()

SAME_LANG_SPLIT_PROMPT = """
[语音轨道输出规则 - 系统自动附加]
1. 保持你原有的人设、语言和聊天风格正常输出正文；然后在回复最末尾换行附加 `<voice>...</voice>` 标签，里面用与你正文相同的语言写出适合直接朗读的纯口语台词（自行筛选或浓缩重点，聊天界面会自动隐藏此标签）。
2. `<voice>` 内只写纯口语台词，禁止星号/括号动作描写、链接、代码或颜文字。
3. 绝不要解释或提及此规则。
""".strip()

SMART_SELF_SAME_LANG_PROMPT = (
    """
[智能语音输出规则 - 系统自动附加]
1. 保持你原有的人设、语言和聊天风格正常输出正文，不要解释或提及此规则。
2. """
    + VOICE_RUBRIC
    + """{custom_rule_line}
3. 达到本轮门槛时，在回复最末尾换行附加 `<voice score="1~5">...</voice>` 标签，用与你正文相同的语言写出适合直接朗读的纯口语台词（自行筛选或浓缩重点，禁止星号/括号动作描写、链接、代码或颜文字，系统会自动隐藏标签并按阈值决定是否合成）。纯代码/纯链接/明确不适合朗读时无需附带标签。
"""
).strip()

TOOL_CALLING_PROMPT_TEMPLATE = """
[语音工具调用规则 - 系统自动附加]
1. 遵守本轮发声指令。需要语音时调用 `send_voice_message`，否则直接回复文字，不要输出 `<voice>` 标签。
2. 判定规则：{decision_hint}
3. `text` 参数请填写{lang_hint}口语台词（禁止星号/括号动作描写、链接或代码）。{emotion_hint}
4. {reply_hint}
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
    return {
        k: (settings["advanced"] if k in VOICE_ADVANCED else settings).get(k, default)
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
