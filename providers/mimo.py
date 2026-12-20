"""Speech format and wire protocol for mimo."""

from __future__ import annotations

import base64
import json
import re
import struct
from typing import Any

from .common import Encoded, SpeechInput, encode_json

BASE_URL = "https://api.xiaomimimo.com/v1"
PATH = "/chat/completions"
DISPLAY_NAME = "小米 MiMo TTS"
SAMPLE_MODEL = "mimo-v2.5-tts-voiceclone"
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = False


def supports_sample(model: str) -> bool:
    return True


MIMO_CONTENT_FILTER_PATTERN = re.compile(
    r"considered high risk|content[_\s-]?filter|内容安全|安全审核|敏感内容|违规内容",
    re.IGNORECASE,
)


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


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    if "Authorization" in headers:
        headers["api-key"] = headers["Authorization"].removeprefix("Bearer ")
    text = req.text
    speed = req.speed
    emo = req.emotion
    voice_id = req.voice
    model_name = req.model
    fmt = req.format
    out_ext = fmt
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
    if req.sample:
        sample = req.sample()
        audio_cfg["voice"] = f"data:{sample['mime']};base64,{sample['audio']}"
    elif mimo_model != "mimo-v2.5-tts-voicedesign":
        audio_cfg["voice"] = voice_id or "mimo_default"
    body = {
        "model": mimo_model,
        "messages": messages,
        "audio": audio_cfg,
    }
    return encode_json(body, out_ext, mimo_fmt)


def decode(raw_resp: bytes, wire_format: str):
    try:
        data = json.loads(raw_resp.decode("utf-8"))
    except Exception as exc:
        raise RuntimeError(f"MiMo 返回非 JSON 响应: {exc}") from exc
    choices = data.get("choices")
    choice = choices[0] if isinstance(choices, list) and choices and isinstance(choices[0], dict) else {}
    msg_obj = choice.get("message") or {}
    msg_content = str(msg_obj.get("content") or "")
    is_filtered = choice.get("finish_reason") == "content_filter" or bool(
        MIMO_CONTENT_FILTER_PATTERN.search(msg_content)
    )
    if is_filtered:
        return b"", "", True
    b64_audio = (msg_obj.get("audio") or {}).get("data") or ""
    if not b64_audio:
        raise RuntimeError("MiMo 返回中未找到音频数据")
    decoded = base64.b64decode(b64_audio)
    if wire_format == "pcm16":
        return _pcm16_to_wav_bytes(decoded, 24000), "", False
    return decoded, "", False
