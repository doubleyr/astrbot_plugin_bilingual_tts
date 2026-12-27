"""Pure protocol codecs. No host, credential store, file or network access."""

from __future__ import annotations

import json
import struct
from typing import Any, Callable, NamedTuple


class SpeechInput(NamedTuple):
    text: str
    model: str
    voice: str
    format: str
    speed: float
    volume: float
    emotion: str
    pitch: int
    transcript: str
    sample: Callable[..., Any] | None
    sample_rate: int = 0
    base_url: str = ""
    extra: dict[str, Any] | None = None


class Encoded(NamedTuple):
    payload: bytes
    extension: str
    wire_format: str = ""
    url: str = ""
    cleanup_paths: tuple[str, ...] = ()


def encode_json(body, extension, wire_format="", *, url="", cleanup_paths=()):
    return Encoded(
        json.dumps(body, ensure_ascii=False).encode("utf-8"),
        extension,
        wire_format,
        url,
        cleanup_paths,
    )


def response_object(raw: bytes | str) -> dict[str, Any]:
    """Parse a service response without exposing any response text on failure."""
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        raise ValueError("语音服务未返回有效的 JSON 数据") from None
    if not isinstance(data, dict):
        raise ValueError("语音服务响应格式错误")
    return data


def raw_audio(data, wire_format):
    return data, "", False


def pop_bearer_key(headers: dict[str, str]) -> str:
    auth = headers.pop("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:].strip()
    return auth.strip()


def pcm16_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1) -> bytes:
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
