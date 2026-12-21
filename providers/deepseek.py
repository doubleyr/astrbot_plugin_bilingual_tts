"""Speech format and wire protocol for DeepSeek TTS."""

from __future__ import annotations

from .common import Encoded, SpeechInput, encode_json, pcm16_to_wav_bytes

BASE_URL = "https://api.deepseek.com/v1"
PATH = "/tools/tts"
DISPLAY_NAME = "DeepSeek TTS"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = False
USES_V1_PREFIX = True

_MAX_BILLABLE_CHARS = 10_000
_MAX_BODY_BYTES = 65_536


def supports_sample(model: str) -> bool:
    return False


def _billable_length(text: str) -> int:
    total = 0
    for ch in text:
        cp = ord(ch)
        if (
            0x4E00 <= cp <= 0x9FFF
            or 0x3400 <= cp <= 0x4DBF
            or 0xF900 <= cp <= 0xFAFF
            or 0x20000 <= cp <= 0x2FA1F
        ):
            total += 2
        else:
            total += 1
    return total


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    if not req.text.strip():
        raise ValueError("DeepSeek TTS 文本不能为空")
    if _billable_length(req.text) > _MAX_BILLABLE_CHARS:
        raise ValueError("DeepSeek TTS 单次文本超过 10000 字符限制")
    ds_fmt = "pcm" if req.format == "pcm16" else "wav"
    extra = req.extra or {}
    filter_md = bool(extra["filter_markdown"]) if "filter_markdown" in extra else True
    body = {
        "text": req.text,
        "voice_id": req.voice or "stella",
        "format": ds_fmt,
        "filter_markdown": filter_md,
    }
    encoded = encode_json(body, "wav", "pcm:24000" if ds_fmt == "pcm" else "wav")
    if len(encoded.payload) > _MAX_BODY_BYTES:
        raise ValueError("DeepSeek TTS 请求体超过 64 KiB 限制")
    return encoded


def decode(raw_resp: bytes, wire_format: str):
    if wire_format.startswith("pcm:"):
        if not raw_resp:
            raise RuntimeError("DeepSeek TTS 未返回有效音频数据")
        return pcm16_to_wav_bytes(raw_resp, 24000), "", False
    if len(raw_resp) <= 12 or raw_resp[:4] != b"RIFF" or raw_resp[8:12] != b"WAVE":
        raise RuntimeError("DeepSeek TTS 未返回完整 WAV 音频")
    return raw_resp, "", False
