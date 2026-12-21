"""Speech format and wire protocol for StepFun TTS."""

from __future__ import annotations

import json
from typing import Any

from .common import Encoded, SpeechInput, encode_json, pcm16_to_wav_bytes

BASE_URL = "https://api.stepfun.com/v1"
PATH = "/audio/speech"
DISPLAY_NAME = "阶跃星辰 StepFun TTS"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = False
USES_V1_PREFIX = True

_LEGACY_EMOTIONS = frozenset({"高兴", "生气", "悲伤", "惊讶", "恐惧", "厌恶", "平静"})
_LEGACY_ALIAS = {
    "happy": "高兴",
    "cheerful": "高兴",
    "excited": "高兴",
    "joyful": "高兴",
    "开心": "高兴",
    "兴奋": "高兴",
    "angry": "生气",
    "愤怒": "生气",
    "sad": "悲伤",
    "难过": "悲伤",
    "低落": "悲伤",
    "surprised": "惊讶",
    "吃惊": "惊讶",
    "fearful": "恐惧",
    "害怕": "恐惧",
    "紧张": "恐惧",
    "disgusted": "厌恶",
    "嫌弃": "厌恶",
    "calm": "平静",
    "neutral": "平静",
    "gentle": "平静",
    "温柔": "平静",
}


def supports_sample(model: str) -> bool:
    return False


def _uses_instruction(model: str) -> bool:
    low = (model or "").strip().lower()
    return low.startswith(("stepaudio-2.5", "stepaudio-3"))


def _map_legacy_emotion(emotion: str) -> str:
    raw = (emotion or "").strip()
    if not raw:
        return ""
    if raw in _LEGACY_EMOTIONS:
        return raw
    low = raw.lower()
    if low in _LEGACY_ALIAS:
        return _LEGACY_ALIAS[low]
    for token, mapped in _LEGACY_ALIAS.items():
        if token in low:
            return mapped
    return ""


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    model = req.model or "stepaudio-2.5-tts"
    fmt = req.format if req.format in ("mp3", "wav", "flac", "opus", "pcm16") else "mp3"
    sf_fmt = "pcm" if fmt == "pcm16" else fmt
    out_ext = "wav" if sf_fmt == "pcm" else ("ogg" if sf_fmt == "opus" else sf_fmt)
    extra = req.extra or {}

    body: dict[str, Any] = {
        "model": model,
        "input": req.text,
        "voice": req.voice or "cixingnansheng",
        "response_format": sf_fmt,
        "speed": round(max(0.5, min(2.0, req.speed)), 2),
        "volume": round(max(0.1, min(2.0, 10.0 ** (req.volume / 20.0))), 2),
    }
    if req.sample_rate:
        body["sample_rate"] = req.sample_rate

    if _uses_instruction(model):
        # Official StepFun docs warn voice_label causes errors on stepaudio-2.5/3; use instruction.
        if req.emotion:
            limit = 500 if "stepaudio-3" in model.lower() else 200
            body["instruction"] = req.emotion[:limit]
    else:
        # Official docs: voice_label.language / emotion / style are mutually exclusive (at most 1).
        mapped = _map_legacy_emotion(req.emotion)
        if mapped:
            body["voice_label"] = {"emotion": mapped}
        elif extra.get("voice_label_language"):
            body["voice_label"] = {"language": str(extra["voice_label_language"]).strip()}
        elif extra.get("voice_label_style"):
            body["voice_label"] = {"style": str(extra["voice_label_style"]).strip()}

    if extra.get("text_normalization") in ("standard", "enhanced"):
        body["text_normalization"] = extra["text_normalization"]
    if extra.get("pronunciation_map"):
        rules = [
            {"tone": line.strip()}
            for line in str(extra["pronunciation_map"]).splitlines()
            if "/" in line and line.strip()
        ]
        if rules:
            body["pronunciation_map"] = rules
    if "markdown_filter" in extra:
        body["markdown_filter"] = bool(extra["markdown_filter"])
    use_url = False
    if extra.get("timestamp") is True:
        # Official docs require return_url=true (or sse) whenever timestamp=true.
        body["timestamp"] = True
        body["return_url"] = True
        use_url = True

    wire = f"pcm:{req.sample_rate or 24000}" if sf_fmt == "pcm" else sf_fmt
    if use_url:
        wire = "url|" + wire
    return encode_json(body, out_ext, wire)


def decode(raw_resp: bytes, wire_format: str):
    if wire_format.startswith("url|"):
        inner_wire = wire_format.split("|", 1)[1]
        try:
            data = json.loads(raw_resp.decode("utf-8"))
        except Exception as exc:
            raise RuntimeError(f"阶跃星辰返回非 JSON 响应: {exc}") from exc
        dl_url = ((data.get("data") or {}).get("url") or "").strip()
        if dl_url.startswith(("http://", "https://")):
            return b"", dl_url, False
        raise RuntimeError("阶跃星辰未返回有效音频下载链接")
    if wire_format.startswith("pcm:"):
        sr = int(wire_format.split(":", 1)[1])
        return pcm16_to_wav_bytes(raw_resp, sr), "", False
    return raw_resp, "", False


async def create_voice(post, cfg, req, name, sample, decode_clip):
    model = cfg.get("model") or "stepaudio-2.5-tts"
    upload = await post(cfg, "files", fields={"purpose": "storage", "file": sample})
    file_id = upload.get("id")
    if not isinstance(file_id, str) or not file_id.strip():
        raise ValueError("阶跃星辰未返回有效文件 ID，请检查音频格式（MP3/WAV）与密钥权限")
    body: dict[str, Any] = {
        "file_id": file_id.strip(),
        "model": model,
    }
    transcript = str(req.get("sample_text") or "").strip()
    if transcript:
        body["text"] = transcript[:500]
    res = await post(cfg, "audio/voices", body=body)
    voice_id = res.get("id")
    if not isinstance(voice_id, str) or not voice_id.strip():
        raise ValueError("阶跃星辰未返回有效复刻音色 ID，请检查音频时长（推荐 5–10 秒）及模型支持情况")
    return voice_id.strip()
