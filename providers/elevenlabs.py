"""Speech format and wire protocol for ElevenLabs TTS."""

from __future__ import annotations

import re
import urllib.parse
from typing import Any

from .common import Encoded, SpeechInput, encode_json, pcm16_to_wav_bytes, pop_bearer_key

BASE_URL = "https://api.elevenlabs.io/v1"
PATH = "/text-to-speech"
DISPLAY_NAME = "ElevenLabs"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = False
USES_V1_PREFIX = True

_MP3_FORMATS = {44100: "mp3_44100_128", 24000: "mp3_24000_48", 22050: "mp3_22050_32"}
_WAV_FORMATS = {24000: "wav_24000", 16000: "wav_16000", 22050: "wav_22050", 44100: "wav_44100"}
_PCM_FORMATS = {24000: "pcm_24000", 16000: "pcm_16000", 22050: "pcm_22050", 44100: "pcm_44100"}


def supports_sample(model: str) -> bool:
    return False


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    api_key = pop_bearer_key(headers)
    if api_key:
        headers["xi-api-key"] = api_key

    model = req.model or "eleven_multilingual_v2"
    low = model.lower()
    voice_id = req.voice or "JBFqnCBsd6RMkjVDRZzb"
    fmt = req.format if req.format in ("mp3", "wav", "opus", "pcm16") else "mp3"
    sr = req.sample_rate
    extra = req.extra or {}

    if fmt == "mp3":
        el_fmt = _MP3_FORMATS.get(sr, "mp3_44100_128")
        out_ext = "mp3"
        wire = ""
    elif fmt == "opus":
        el_fmt = "opus_48000_64"
        out_ext = "ogg"
        wire = ""
    elif fmt == "wav":
        el_fmt = _WAV_FORMATS.get(sr, "wav_24000")
        out_ext = "wav"
        wire = ""
    else:
        pcm_sr = sr if sr in _PCM_FORMATS else 24000
        el_fmt = _PCM_FORMATS[pcm_sr]
        out_ext = "wav"
        wire = f"pcm:{pcm_sr}"

    text = req.text
    if req.emotion and low.startswith(("eleven_v3", "eleven_v4")) and not text.lstrip().startswith("["):
        text = f"[{req.emotion}] {text}"

    body: dict[str, Any] = {
        "text": text,
        "model_id": model,
    }
    voice_settings: dict[str, Any] = {}
    # Eleven v4 / v4 Turbo reject voice_settings.speed; v2/v2.5/v3 accept 0.7..1.2.
    if not low.startswith("eleven_v4") and abs(req.speed - 1.0) > 1e-6:
        voice_settings["speed"] = round(max(0.7, min(1.2, req.speed)), 2)

    if "stability" in extra:
        stab = max(0.0, min(1.0, float(extra["stability"])))
        if low.startswith("eleven_v3"):
            # Official v3 accepts only discrete 0.0 (Creative), 0.5 (Natural), 1.0 (Robust).
            stab = min((0.0, 0.5, 1.0), key=lambda x: abs(x - stab))
        voice_settings["stability"] = round(stab, 2)
    if "similarity_boost" in extra:
        voice_settings["similarity_boost"] = round(max(0.0, min(1.0, float(extra["similarity_boost"]))), 2)
    if "style" in extra and not low.startswith(("eleven_v3", "eleven_v4", "eleven_flash")):
        voice_settings["style"] = round(max(0.0, min(1.0, float(extra["style"]))), 2)
    if "use_speaker_boost" in extra and not low.startswith("eleven_v3"):
        voice_settings["use_speaker_boost"] = bool(extra["use_speaker_boost"])
    if voice_settings:
        body["voice_settings"] = voice_settings

    if extra.get("language_code") and not low.startswith("eleven_multilingual_v2"):
        body["language_code"] = str(extra["language_code"]).strip()
    if "seed" in extra:
        body["seed"] = max(0, min(4294967295, int(extra["seed"])))
    if extra.get("apply_text_normalization") in ("auto", "on", "off"):
        body["apply_text_normalization"] = extra["apply_text_normalization"]
    if extra.get("previous_text"):
        body["previous_text"] = str(extra["previous_text"])[:500]
    if extra.get("next_text"):
        body["next_text"] = str(extra["next_text"])[:500]

    base = (req.base_url or BASE_URL).rstrip("/")
    if not base.endswith(PATH):
        base = base + ("" if base.endswith("/v1") else "/v1") + PATH
    url = f"{base}/{urllib.parse.quote(voice_id, safe='')}?output_format={el_fmt}"
    return encode_json(body, out_ext, wire, url=url)


def decode(raw_resp: bytes, wire_format: str):
    if wire_format.startswith("pcm:"):
        sr = int(wire_format.split(":", 1)[1])
        return pcm16_to_wav_bytes(raw_resp, sr), "", False
    return raw_resp, "", False


async def create_voice(post, cfg, req, name, sample, decode_clip):
    fields: dict[str, Any] = {"name": name, "files": sample}
    if req.get("remove_background_noise") is True:
        fields["remove_background_noise"] = "true"
    result = await post(cfg, "voices/add", fields=fields)
    if result.get("requires_verification"):
        raise ValueError("该声音在 ElevenLabs 需要额外声纹验证，请前往 ElevenLabs 控制台完成验证")
    voice_id = result.get("voice_id")
    if not isinstance(voice_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{4,120}", voice_id):
        raise ValueError("ElevenLabs 未返回有效音色 ID，请检查账号订阅（需 Starter 及以上）和音频要求")
    return voice_id
