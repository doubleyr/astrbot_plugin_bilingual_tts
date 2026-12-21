"""Speech format and wire protocol for fish_audio."""

from __future__ import annotations

from typing import Any

from .common import Encoded, SpeechInput, encode_json, raw_audio

BASE_URL = "https://api.fish.audio"
PATH = "/v1/tts"
DISPLAY_NAME = "Fish Audio 直连"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = True
SUPPORTS_PITCH = False


def supports_sample(model: str) -> bool:
    return True


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    text = req.text
    transcript = req.transcript
    volume = req.volume
    speed = req.speed
    emo = req.emotion
    voice_id = req.voice
    model_name = req.model
    fmt = req.format
    out_ext = fmt
    if fmt not in ("mp3", "wav", "opus"):
        fmt = "mp3"
        out_ext = "mp3"
    if model_name:
        headers["model"] = model_name
    final_text = f"({emo}) {text}" if emo and not text.lstrip().startswith("(") else text
    body: dict[str, Any] = {
        "text": final_text,
        "format": fmt,
        "prosody": {"speed": speed, "volume": round(max(-20.0, min(20.0, volume)), 1)},
    }
    if req.sample_rate:
        body["sample_rate"] = req.sample_rate
    if req.sample:
        try:
            import msgpack
        except ImportError:
            raise ValueError("Fish Audio 即时克隆需要安装 msgpack 依赖") from None
        raw = req.sample(raw_audio=True)
        body["references"] = [{"audio": raw, "text": transcript}]
        headers["Content-Type"] = "application/msgpack"
        return Encoded(msgpack.packb(body, use_bin_type=True), out_ext)
    if voice_id:
        body["reference_id"] = voice_id
    return encode_json(body, out_ext)


decode = raw_audio
