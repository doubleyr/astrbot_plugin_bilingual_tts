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
    if pcm_bytes[:4] == b"RIFF" and pcm_bytes[8:12] == b"WAVE":
        return pcm_bytes
    bits_per_sample = 16
    byte_rate = sample_rate * channels * (bits_per_sample // 8)
    block_align = channels * (bits_per_sample // 8)
    data_size = len(pcm_bytes)
    # Do not disguise an HTTP 200 error page or JSON message as a valid WAV.
    head = pcm_bytes[:256].removeprefix(b"\xef\xbb\xbf").decode("utf-8", "surrogateescape")
    if data_size % block_align or all(c.isprintable() or c.isspace() for c in head):
        raise RuntimeError("语音服务未返回有效音频")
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


def wav_has_frames(data: bytes) -> bool:
    """Find a real sample after optional metadata. Streaming WAV may use 0xffffffff for size."""
    offset = 12
    alignment = 0
    # Bound work on malformed streams containing only empty metadata chunks.
    for _ in range(256):
        if offset + 8 > len(data):
            return False
        kind, size = struct.unpack_from("<4sI", data, offset)
        offset += 8
        if kind == b"data":
            return alignment > 0 and min(size, len(data) - offset) >= alignment
        if kind == b"fmt " and size >= 16 and offset + 16 <= len(data):
            alignment = struct.unpack_from("<H", data, offset + 12)[0]
        offset += size + size % 2
    return False


def compressed_audio_format(data: bytes) -> str:
    """Identify a compressed stream, skipping metadata-only files without decoding audio."""
    if data.startswith(b"OggS"):
        # Ogg Vorbis and Opus headers have zero playback position.
        last = data.rfind(b"OggS")
        if len(data) > last + 28 and struct.unpack_from("<q", data, last + 6)[0] > 0:
            return "ogg"
        return ""
    if data.startswith(b"fLaC"):
        offset = 4
        for _ in range(256):
            if offset + 4 > len(data):
                return ""
            block = data[offset]
            offset += 4 + int.from_bytes(data[offset + 1 : offset + 4], "big")
            if block & 0x80:
                return "flac" if data[offset : offset + 2] in (b"\xff\xf8", b"\xff\xf9") else ""
        return ""
    if data[4:8] == b"ftyp":
        return "m4a" if data.find(b"mdat", 8, len(data) - 4) >= 0 else ""
    offset = 0
    if data.startswith(b"ID3"):
        if any(n > 127 for n in data[6:10]):
            return ""
        offset = 10 + sum(n << shift for n, shift in zip(data[6:10], (21, 14, 7, 0)))
    if offset + 4 >= len(data):
        return ""
    a, b, c = data[offset : offset + 3]
    if a == 255 and b & 0xE6 == 0xE2 and b & 0x18 != 8 and c >> 4 not in (0, 15) and c & 12 != 12:
        return "mp3"
    if a == 255 and b & 0xF6 == 0xF0 and len(data) > offset + 7:
        return "aac"
    return ""
