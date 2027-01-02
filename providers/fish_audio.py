"""Speech format and wire protocol for fish_audio."""

from __future__ import annotations

from typing import Any

from .common import Encoded, SpeechInput, encode_json, raw_audio

BASE_URL = "https://api.fish.audio"
PATH = "/v1/tts"
DEFAULT_MODEL = "s3-pro-free"
DISPLAY_NAME = "Fish Audio 直连"


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    # The server bills an omitted header as S3 Pro. Always name the selected tier.
    headers["model"] = req.model or DEFAULT_MODEL
    body: dict[str, Any] = {
        "text": req.text,
        "format": req.format,
        "prosody": {"speed": req.speed, "volume": round(req.volume, 1)},
    }
    if req.sample_rate:
        body["sample_rate"] = req.sample_rate
    if req.sample:
        try:
            import msgpack
        except ImportError:
            raise ValueError("Fish Audio 即时克隆需要安装 msgpack 依赖") from None
        raw = req.sample(raw_audio=True)
        body["references"] = [{"audio": raw, "text": req.transcript}]
        headers["Content-Type"] = "application/msgpack"
        return Encoded(msgpack.packb(body, use_bin_type=True), req.format)
    if req.voice:
        body["reference_id"] = req.voice
    return encode_json(body, req.format)


decode = raw_audio
