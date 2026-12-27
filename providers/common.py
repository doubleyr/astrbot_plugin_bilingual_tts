"""Pure protocol codecs. No host, credential store, file or network access."""

from __future__ import annotations

import codecs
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


def _looks_like_text(data: bytes) -> bool:
    # A partial UTF-8 character at the end of the probe isn't binary evidence.
    try:
        head, _ = codecs.utf_8_decode(data[:256], "strict", len(data) <= 256)
    except UnicodeDecodeError:
        return False
    head = head.removeprefix("\ufeff")
    if head.lstrip().startswith(("{", "[", "<")):
        # JSON and HTML may contain invisible Unicode formatting characters.
        return all(c >= " " or c in "\n\r\t" for c in head)
    return all(c.isprintable() or c.isspace() for c in head)


def pcm16_to_wav_bytes(pcm_bytes: bytes, sample_rate: int = 24000, channels: int = 1) -> bytes:
    if pcm_bytes[:4] == b"RIFF" and pcm_bytes[8:12] == b"WAVE":
        return pcm_bytes
    bits_per_sample = 16
    byte_rate = sample_rate * channels * (bits_per_sample // 8)
    block_align = channels * (bits_per_sample // 8)
    data_size = len(pcm_bytes)
    # Do not disguise an HTTP 200 error page or JSON message as a valid WAV.
    if data_size % block_align or _looks_like_text(pcm_bytes):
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


def _mp3_has_frame(data: bytes, offset: int) -> bool:
    # Xing/Info and VBRI are seek tables packaged as Layer III frames.
    # A short recording may have just one actual frame after that header.
    for _ in range(2):
        if offset + 4 > len(data):
            return False
        sync, flags, params, mode = data[offset : offset + 4]
        version, bitrate, rate = (flags >> 3) & 3, params >> 4, (params >> 2) & 3
        if sync != 255 or flags & 0xE6 != 0xE2 or version == 1 or bitrate in (0, 15) or rate == 3:
            return False
        mpeg1 = version == 3
        kbps = (
            (0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320)
            if mpeg1 else (0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160)
        )[bitrate]
        hz = (44100, 48000, 32000)[rate] // (1 if mpeg1 else 2 if version == 2 else 4)
        size = (144000 if mpeg1 else 72000) * kbps // hz + ((params >> 1) & 1)
        if offset + size > len(data):
            return False
        mono = mode >> 6 == 3
        side_info = (17 if mono else 32) if mpeg1 else (9 if mono else 17)
        tag = offset + 4 + side_info
        markers = (tag,) if flags & 1 else (tag, tag + 2)
        seek_table = any(data[i : i + 4] in (b"Info", b"Xing") for i in markers)
        if not seek_table and data[offset + 36 : offset + 40] != b"VBRI":
            return True
        offset += size
    return False


def _mp4_boxes(data, start, end, path=()):
    """Visit boxes directly beneath a fixed container path, respecting parent boundaries."""
    for _ in range(256):
        if start + 8 > end:
            return
        size, kind = struct.unpack_from(">I4s", data, start)
        header = 8
        if size == 1:
            if start + 16 > end:
                return
            size = struct.unpack_from(">Q", data, start + 8)[0]
            header = 16
        elif size == 0:
            size = end - start
        if size < header or start + size > end:
            return
        if not path:
            yield kind, start + header, start + size
        elif kind == path[0]:
            yield from _mp4_boxes(data, start + header, start + size, path[1:])
        start += size


def _m4a_has_audio(data: bytes) -> bool:
    # An empty mdat can be followed by an entire metadata movie (moov).
    # Check both the actual payload bounds and an audio track handler.
    payload = audio = False
    for kind, start, end in _mp4_boxes(data, 0, len(data)):
        if kind == b"mdat" and end > start:
            payload = True
        if kind == b"moov":
            audio = any(
                tag == b"hdlr" and i + 12 <= j and data[i + 8 : i + 12] == b"soun"
                for tag, i, j in _mp4_boxes(data, start, end, (b"trak", b"mdia"))
            )
        if payload and audio:
            return True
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
        return "m4a" if _m4a_has_audio(data) else ""
    offset = 0
    if data.startswith(b"ID3"):
        if any(n > 127 for n in data[6:10]):
            return ""
        offset = 10 + sum(n << shift for n, shift in zip(data[6:10], (21, 14, 7, 0)))
    if offset + 4 >= len(data):
        return ""
    if _mp3_has_frame(data, offset):
        return "mp3"
    a, b = data[offset : offset + 2]
    if a == 255 and b & 0xF6 == 0xF0 and len(data) > offset + 7:
        return "aac"
    return ""
