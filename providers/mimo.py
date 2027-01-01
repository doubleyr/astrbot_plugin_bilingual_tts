"""Speech format and wire protocol for mimo."""

from __future__ import annotations

import base64
import re
from typing import Any

from .common import (
    Encoded,
    SpeechInput,
    encode_json,
    pcm16_to_wav_bytes,
    response_object,
)

BASE_URL = "https://api.xiaomimimo.com/v1"
PATH = "/chat/completions"
DISPLAY_NAME = "小米 MiMo TTS"

MIMO_CONTENT_FILTER_PATTERN = re.compile(
    r"considered high risk|content[_\s-]?filter|内容安全|安全审核|敏感内容|违规内容",
    re.IGNORECASE,
)


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    if "Authorization" in headers:
        headers["api-key"] = headers["Authorization"].removeprefix("Bearer ")
    model = req.model or "mimo-v2.5-tts"
    design = model == "mimo-v2.5-tts-voicedesign"
    messages: list[dict[str, str]] = []
    if design:
        messages.append({"role": "user", "content": req.voice or "自然、清晰的中文女声"})
    messages.append({"role": "assistant", "content": req.text})
    audio_cfg: dict[str, Any] = {"format": req.format}
    if req.sample:
        sample = req.sample()
        audio_cfg["voice"] = f"data:{sample['mime']};base64,{sample['audio']}"
    elif not design:
        audio_cfg["voice"] = req.voice or "mimo_default"
    body = {
        "model": model,
        "messages": messages,
        "audio": audio_cfg,
    }
    return encode_json(body, req.container_extension, req.format)


def decode(raw_resp: bytes, wire_format: str):
    data = response_object(raw_resp)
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
        return pcm16_to_wav_bytes(decoded, 24000), "", False
    return decoded, "", False
