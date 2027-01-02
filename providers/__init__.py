"""Only registry for speech codecs. Unknown saved protocols must be reviewed before use."""

from __future__ import annotations

import re

from . import (
    azure,
    dashscope,
    deepseek,
    edge_tts,
    elevenlabs,
    fish_audio,
    gemini,
    gpt_sovits,
    mimo,
    minimax,
    openai,
    stepfun,
    volcengine,
)
from .common import SpeechInput as SpeechInput

_CODECS = {
    "fish_audio": fish_audio,
    "minimax": minimax,
    "openai": openai,
    "mimo": mimo,
    "elevenlabs": elevenlabs,
    "volcengine": volcengine,
    "dashscope": dashscope,
    "gpt_sovits": gpt_sovits,
    "edge_tts": edge_tts,
    "azure": azure,
    "gemini": gemini,
    "stepfun": stepfun,
    "deepseek": deepseek,
}


# Explicit defaults for both direct services and inherited, unnamed models.
MODEL_DEFAULTS = {"fish_audio": fish_audio.DEFAULT_MODEL, "openai": openai.DEFAULT_MODEL}


def _output_formats(outputs):
    # For protocols with named wire formats the encoder already lists every valid rate.
    rates = {fmt: list(names) for fmt, names in outputs.items()}
    return dict(formats=list(outputs), rates=rates["mp3"], format_rates=rates)


# The first format and rate are the recommendations shown in the editor.
# Zero means the service chooses the rate and the wire field is omitted.
# Volume defaults to -20..20 dB. For linear gain controls, the panel can
# compare round(volume_scale * 10 ** (dB / 20)) to reuse equivalent previews.
AUDIO_PROFILES = {
    "minimax": dict(
        formats=["mp3", "wav", "flac"],
        rates=[32000, 16000, 22050, 24000, 44100],
        speed=True,
        speed_min=0.5,
        speed_max=2.0,
        volume=True,
        volume_scale=100,
        pitch=True,
        cloning="cloud",
    ),
    "fish_audio": dict(
        formats=["mp3", "wav", "opus"],
        rates=[0, 16000, 24000, 32000, 44100],
        format_rates={"opus": [0]},
        speed=True,
        speed_min=0.5,
        speed_max=2.0,
        volume=True,
        pitch=False,
        cloning="instant",
        transcript="required",
    ),
    "openai": dict(
        formats=["mp3", "wav", "opus", "flac"],
        rates=[0],
        speed=True,
        speed_min=0.25,
        speed_max=2.0,
        volume=False,
        pitch=False,
        cloning="cloud",
    ),
    "mimo": dict(
        formats=["wav", "mp3", "pcm16"],
        rates=[0],
        speed=False,
        volume=False,
        pitch=False,
        cloning="instant",
        sample_model="mimo-v2.5-tts-voiceclone",
    ),
    "elevenlabs": dict(
        **_output_formats(elevenlabs.OUTPUT_FORMATS),
        speed=True,
        speed_min=0.7,
        speed_max=1.2,
        volume=False,
        pitch=False,
        cloning="cloud",
    ),
    "volcengine": dict(
        formats=["mp3", "wav", "opus", "pcm16"],
        rates=[24000, 8000, 16000, 22050, 32000, 44100, 48000],
        speed=True,
        speed_min=0.5,
        speed_max=2.0,
        volume=True,
        volume_min=-6,
        volume_max=6,
        volume_scale=100,
        pitch=False,
        cloning="none",
    ),
    "dashscope": dict(
        formats=["mp3", "wav", "opus", "pcm16"],
        rates=[22050, 8000, 16000, 24000, 44100, 48000],
        format_rates={"opus": [24000, 8000, 16000, 48000]},
        speed=True,
        speed_min=0.5,
        speed_max=2.0,
        volume=True,
        volume_max=6,
        volume_scale=50,
        pitch=True,
        cloning="cloud",
    ),
    "gpt_sovits": dict(
        formats=["wav", "ogg", "aac"],
        rates=[0],
        speed=True,
        speed_min=0.5,
        speed_max=2.0,
        volume=False,
        pitch=False,
        no_api_key=True,
        cloning="instant",
        transcript="optional",
    ),
    "edge_tts": dict(
        formats=["mp3"],
        rates=[0],
        speed=True,
        speed_min=0.5,
        speed_max=2.0,
        volume=True,
        volume_max=6,
        volume_scale=100,
        pitch=True,
        no_api_key=True,
        cloning="none",
    ),
    "azure": dict(
        **_output_formats(azure.OUTPUT_FORMATS),
        speed=True,
        speed_min=0.5,
        speed_max=2.0,
        volume=True,
        pitch=True,
        cloning="none",
    ),
    "gemini": dict(
        formats=["wav"],
        rates=[0],
        speed=False,
        volume=False,
        pitch=False,
        cloning="none",
    ),
    "stepfun": dict(
        formats=["mp3", "wav", "flac", "opus", "pcm16"],
        rates=[24000, 8000, 16000, 22050, 48000],
        speed=True,
        speed_min=0.5,
        speed_max=2.0,
        volume=True,
        volume_max=6,
        volume_scale=100,
        pitch=False,
        cloning="cloud",
    ),
    "deepseek": dict(
        formats=["wav", "pcm16"],
        rates=[0],
        speed=False,
        volume=False,
        pitch=False,
        cloning="none",
    ),
}


# Sent to the panel together with AUDIO_PROFILES. Patterns use syntax
# common to Python and JavaScript, in first-match order.
AUDIO_OVERRIDES = [
    dict(protocol="openai", pattern=openai.REALTIME_PATTERN.pattern,
         values=dict(formats=["wav"], speed_max=1.5, realtime=True)),
    dict(protocol="fish_audio", pattern=r"^(s3|s2\.1)-pro-free$",
         values=dict(speed=False, volume=False)),
    dict(protocol="openai", pattern=openai.COSYVOICE_PATTERN.pattern,
         values=dict(cloning="instant", transcript="required")),
    dict(protocol="elevenlabs", pattern="^eleven_v4", values={"speed": False}),
    dict(protocol="dashscope", pattern=dashscope.QWEN_PATTERN.pattern, values=dict(
        formats=["wav"], rates=[0], format_rates={}, speed=False,
        volume=False, pitch=False, cloning="none", qwen_multimodal=True,
    )),
]


def effective_profile(protocol: str, model: str = "") -> dict:
    base = AUDIO_PROFILES.get(protocol, {})
    model = (model or "").strip() or MODEL_DEFAULTS.get(protocol, "")
    for rule in AUDIO_OVERRIDES:
        if rule["protocol"] == protocol and re.search(rule["pattern"], model, re.I):
            return {**base, **rule["values"]}
    return dict(base)


def volume_bounds(profile):
    return profile.get("volume_min", -20), profile.get("volume_max", 20)


def playback_volume(profile, value):
    """Limit the effective dB value without rewriting a saved preference."""
    if not profile.get("volume") or value is None:
        return 0.0
    low, high = volume_bounds(profile)
    return min(max(float(value), low), high)


def audio_options(profile, opts):
    fmt = opts.get("format") or profile["formats"][0]
    if fmt not in profile["formats"]:
        raise ValueError("当前语音服务不支持该音频格式")
    rates = profile.get("format_rates", {}).get(fmt, profile["rates"])
    rate = opts.get("sample_rate", rates[0])
    if type(rate) is not int or rate not in rates:
        raise ValueError("当前语音服务或音频格式不支持该采样率")
    return {"format": fmt, "sample_rate": rate}


def codec(protocol):
    try:
        return _CODECS[protocol]
    except KeyError:
        raise ValueError("不支持的语音协议，请重新选择连接") from None


def endpoint(base_url: str, protocol: str) -> str:
    provider = codec(protocol)
    url = (base_url or "").strip().rstrip("/") or provider.BASE_URL
    if not provider.PATH:
        return url
    if "://" not in url:
        url = "https://" + url
    if not url.lower().startswith(("http://", "https://")):
        raise ValueError("自定义 TTS 接口地址仅支持 http:// 或 https:// 协议")
    if url.endswith(provider.PATH):
        return url
    if protocol == "volcengine" and url.endswith("/api/v1/tts"):
        return url
    if protocol == "dashscope" and url.endswith(dashscope.QWEN_PATH):
        return url
    if protocol == "gemini" and ":generateContent" in url:
        return url
    if provider.PATH.startswith("/v1/"):
        return url.removesuffix("/v1") + provider.PATH
    if provider.PATH.startswith("/v1beta/"):
        return url.removesuffix("/v1beta") + provider.PATH
    # A custom base inherits the version prefix of the service's default base.
    if provider.BASE_URL.endswith("/v1") and not url.endswith("/v1"):
        url += "/v1"
    return url + provider.PATH


EXTRA_SCHEMAS: dict[str, list[dict]] = {
    "elevenlabs": [
        dict(key="stability", label="稳定性 (stability)", type="float", min=0.0, max=1.0, step=0.05, placeholder="默认", hint="0–1，v3 自动对齐到 0 / 0.5 / 1"),
        dict(key="similarity_boost", label="相似度增强 (similarity_boost)", type="float", min=0.0, max=1.0, step=0.05, placeholder="默认", hint="0–1，越高越贴近原声"),
        dict(key="style", label="风格夸张度 (style)", type="float", min=0.0, max=1.0, step=0.05, placeholder="默认", hint="仅 v2 支持", only_models=["eleven_multilingual_v2"]),
        dict(key="use_speaker_boost", label="声纹增强 (use_speaker_boost)", type="bool", hint="v3 不支持", exclude_prefixes=["eleven_v3"]),
        dict(key="language_code", label="语言代码 (language_code)", type="text", max_len=16, placeholder="如 zh / ja / en", hint="ISO 639-1，v2 不支持", exclude_prefixes=["eleven_multilingual_v2"]),
        dict(key="seed", label="随机种子 (seed)", type="int", min=0, max=4294967295, placeholder="随机"),
        dict(key="apply_text_normalization", label="文本规范化", type="select", options=[["", "默认"], ["auto", "auto（自动）"], ["on", "on（开启）"], ["off", "off（关闭）"]]),
        dict(key="previous_text", label="前文上下文 (previous_text)", type="text", max_len=500, placeholder="可选，用于提升跨句连贯性", full=True),
        dict(key="next_text", label="后文上下文 (next_text)", type="text", max_len=500, placeholder="可选，用于提升跨句连贯性", full=True),
    ],
    "volcengine": [
        dict(key="emotion_scale", label="情绪强度 (emotion_scale)", type="float", min=1.0, max=5.0, step=0.1, placeholder="默认 4.0", hint="仅 1.0 / 情绪音色生效", only_prefixes=["seed-tts-1.0", "volc.seedicl"]),
        dict(key="explicit_language", label="显式语种 (explicit_language)", type="select", options=[["", "自动"], ["zh-cn", "中文 (zh-cn)"], ["en", "英文 (en)"], ["ja", "日语 (ja)"], ["crosslingual", "跨语种 (crosslingual)"]]),
        dict(key="disable_markdown_filter", label="关闭 Markdown 过滤", type="bool"),
        dict(key="silence_duration", label="句尾静音时长 (ms)", type="int", min=0, max=30000, placeholder="0"),
        dict(key="enable_subtitle", label="启用字幕时间戳", type="bool"),
        dict(key="context_texts", label="语境上下文 (context_texts)", type="textarea", max_len=1000, placeholder="每行一条上下文/语气指令", hint="仅 2.0 模型支持", exclude_prefixes=["seed-tts-1.0", "volc.seedicl"]),
    ],
    "dashscope": [
        dict(key="language_hints", label="语言提示 (language_hints / language_type)", type="text", max_len=64, placeholder="CosyVoice 填 zh,en；Qwen3 填 Chinese/Japanese/Auto"),
        dict(key="enable_ssml", label="启用 SSML", type="bool", non_qwen3=True),
        dict(key="bit_rate", label="Opus 码率 (kbps)", type="int", min=6, max=510, placeholder="默认", hint="仅 Opus 格式生效", only_format="opus", non_qwen3=True),
        dict(key="seed", label="随机种子 (seed)", type="int", min=0, max=65535, placeholder="随机", non_qwen3=True),
        dict(key="enable_markdown_filter", label="Markdown 过滤", type="bool", non_qwen3=True),
        dict(key="enable_llm_tn", label="大模型文本正则化 (enable_llm_tn)", type="bool", non_qwen3=True),
        dict(key="hot_fix", label="多音字 / 替换热词 (hot_fix)", type="textarea", max_len=1500, placeholder="每行一条：词/pin1 yin1（注音）或 原词=替换词（替换），也可直接填 JSON", non_qwen3=True),
    ],
    "gpt_sovits": [
        dict(key="text_lang", label="目标文本语种 (text_lang)", type="select", options=[["", "auto（默认自动）"], ["zh", "zh"], ["en", "en"], ["ja", "ja"], ["ko", "ko"], ["yue", "yue"], ["all_zh", "all_zh"], ["all_ja", "all_ja"], ["all_yue", "all_yue"], ["all_ko", "all_ko"], ["auto_yue", "auto_yue"]]),
        dict(key="prompt_lang", label="参考文本语种 (prompt_lang)", type="select", options=[["", "auto（默认自动）"], ["zh", "zh"], ["en", "en"], ["ja", "ja"], ["ko", "ko"], ["yue", "yue"], ["all_zh", "all_zh"], ["all_ja", "all_ja"], ["all_yue", "all_yue"], ["all_ko", "all_ko"], ["auto_yue", "auto_yue"]]),
        dict(key="aux_ref_audio_paths", label="辅助参考音频路径 (aux_ref_audio_paths)", type="textarea", max_len=1500, placeholder="每行一个服务端音频路径，用于融合多段参考音色"),
        dict(key="top_k", label="top_k", type="int", min=1, max=100, placeholder="15"),
        dict(key="top_p", label="top_p", type="float", min=0.05, max=1.0, step=0.05, placeholder="1.0"),
        dict(key="temperature", label="temperature", type="float", min=0.05, max=2.0, step=0.05, placeholder="1.0"),
        dict(key="text_split_method", label="文本切分方式", type="select", options=[["", "默认 (cut5)"], ["cut0", "cut0（不切）"], ["cut1", "cut1（四句一切）"], ["cut2", "cut2（50字一切）"], ["cut3", "cut3（中文句号切）"], ["cut4", "cut4（英文句号切）"], ["cut5", "cut5（标点切）"]]),
        dict(key="batch_size", label="批大小 (batch_size)", type="int", min=1, max=64, placeholder="1"),
        dict(key="fragment_interval", label="分段停顿 (s)", type="float", min=0.01, max=2.0, step=0.05, placeholder="0.3"),
        dict(key="seed", label="随机种子 (seed)", type="int", min=-1, max=2147483647, placeholder="-1"),
        dict(key="repetition_penalty", label="重复惩罚 (repetition_penalty)", type="float", min=1.0, max=2.0, step=0.05, placeholder="1.35"),
        dict(key="sample_steps", label="采样步数 (sample_steps)", type="int", min=4, max=128, placeholder="v3/v4 默认 32"),
        dict(key="super_sampling", label="音频超分 (super_sampling)", type="bool", hint="仅 v3/v4 模型生效"),
        dict(key="parallel_infer", label="并行推理 (parallel_infer)", type="bool"),
    ],
    "edge_tts": [
        dict(key="proxy", label="代理地址 (proxy)", type="text", max_len=256, placeholder="如 http://127.0.0.1:7890（留空沿用服务代理或系统代理）"),
    ],
    "azure": [
        dict(key="role", label="角色扮演 (role)", type="select", options=[["", "默认"], ["Girl", "Girl（女孩）"], ["Boy", "Boy（男孩）"], ["YoungAdultFemale", "YoungAdultFemale（青年女性）"], ["YoungAdultMale", "YoungAdultMale（青年男性）"], ["OlderAdultFemale", "OlderAdultFemale（中年女性）"], ["OlderAdultMale", "OlderAdultMale（中年男性）"], ["SeniorFemale", "SeniorFemale（老年女性）"], ["SeniorMale", "SeniorMale（老年男性）"]]),
        dict(key="raw_ssml", label="允许内层自定义 SSML 标签", type="bool", hint="开启后文本中的 <break>/<phoneme> 不再转义"),
    ],
    "gemini": [
        dict(key="language_code", label="语言代码 (languageCode)", type="text", max_len=32, placeholder="BCP-47，如 zh-CN / ja-JP / en-US"),
        dict(key="multi_speakers", label="双人对话配置 (multiSpeakerVoiceConfig)", type="textarea", max_len=500, placeholder="恰好两行「说话人:音色名」，例如：\n小明:Kore\n小红:Puck", hint="填满 2 位说话人时自动切换为双人对话模式"),
    ],
    "stepfun": [
        dict(key="text_normalization", label="文本归一化", type="select", options=[["", "默认 (standard)"], ["standard", "standard（标准）"], ["enhanced", "enhanced（增强）"]]),
        dict(key="pronunciation_map", label="多音字注音映射 (pronunciation_map)", type="textarea", max_len=1500, placeholder="每行一条「词/读音」，如：\n绯闻/fei1闻\n扁舟/偏舟"),
        dict(key="markdown_filter", label="Markdown 过滤", type="bool"),
        dict(key="timestamp", label="词级时间戳 (timestamp)", type="bool", hint="开启后自动附带 return_url=true 下载音频"),
        dict(key="voice_label_language", label="方言/语种标签 (voice_label.language)", type="select", options=[["", "默认"], ["粤语", "粤语"], ["四川话", "四川话"], ["日语", "日语"]], hint="仅 step-tts-2/mini 支持，与情绪/风格互斥", exclude_prefixes=["stepaudio-"]),
        dict(key="voice_label_style", label="风格标签 (voice_label.style)", type="text", max_len=64, placeholder="如 温柔 / 叙事", hint="仅 step-tts-2/mini 支持，与情绪/语种互斥", exclude_prefixes=["stepaudio-"]),
    ],
    "deepseek": [
        dict(key="filter_markdown", label="Markdown 过滤 (filter_markdown)", type="bool", hint="官方默认开启"),
    ],
}


def sanitize_extra(protocol: str, raw: object) -> dict:
    """Validate and normalize protocol-specific extra parameters. Drops empty/default entries."""
    schema = EXTRA_SCHEMAS.get(protocol)
    if not schema or not isinstance(raw, dict):
        return {}
    clean: dict = {}
    for spec in schema:
        key = spec["key"]
        if key not in raw:
            continue
        val = raw[key]
        if val is None or val == "":
            continue
        kind = spec["type"]
        if kind == "bool":
            if isinstance(val, bool):
                clean[key] = val
            elif isinstance(val, str) and val.lower() in ("true", "false"):
                clean[key] = val.lower() == "true"
            else:
                raise ValueError(f"参数「{spec['label']}」格式无效")
        elif kind == "int":
            if isinstance(val, bool):
                raise ValueError(f"参数「{spec['label']}」必须是整数")
            try:
                num = int(val)
            except (TypeError, ValueError):
                raise ValueError(f"参数「{spec['label']}」必须是整数") from None
            lo, hi = spec.get("min"), spec.get("max")
            if (lo is not None and num < lo) or (hi is not None and num > hi):
                raise ValueError(f"参数「{spec['label']}」必须在 {lo} 到 {hi} 之间")
            clean[key] = num
        elif kind == "float":
            if isinstance(val, bool):
                raise ValueError(f"参数「{spec['label']}」必须是数字")
            try:
                num = float(val)
            except (TypeError, ValueError):
                raise ValueError(f"参数「{spec['label']}」必须是数字") from None
            lo, hi = spec.get("min"), spec.get("max")
            if num != num or (lo is not None and num < lo) or (hi is not None and num > hi):
                raise ValueError(f"参数「{spec['label']}」必须在 {lo} 到 {hi} 之间")
            clean[key] = round(num, 4)
        elif kind == "select":
            allowed = {opt[0] for opt in spec.get("options", ())}
            s = str(val).strip()
            if s and s not in allowed:
                raise ValueError(f"参数「{spec['label']}」选项无效")
            if s:
                clean[key] = s
        else:
            if not isinstance(val, str):
                raise ValueError(f"参数「{spec['label']}」必须是文本")
            s = val.strip()
            limit = spec.get("max_len", 500)
            if len(s) > limit:
                raise ValueError(f"参数「{spec['label']}」不能超过 {limit} 字符")
            if s:
                clean[key] = s
    return clean
