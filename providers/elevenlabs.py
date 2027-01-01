"""Speech format and wire protocol for ElevenLabs TTS."""

from __future__ import annotations

import re
import urllib.parse
from typing import Any

from .common import Encoded, SpeechInput, encode_json, pop_bearer_key, raw_audio

BASE_URL = "https://api.elevenlabs.io/v1"
PATH = "/text-to-speech"
DISPLAY_NAME = "ElevenLabs"
USES_V1_PREFIX = True

OUTPUT_FORMATS = {
    "mp3": {44100: "mp3_44100_128", 24000: "mp3_24000_48", 22050: "mp3_22050_32"},
    "wav": {24000: "wav_24000", 16000: "wav_16000", 22050: "wav_22050", 44100: "wav_44100"},
    "opus": {0: "opus_48000_64"},
    "pcm16": {24000: "pcm_24000", 16000: "pcm_16000", 22050: "pcm_22050", 44100: "pcm_44100"},
}


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    api_key = pop_bearer_key(headers)
    if api_key:
        headers["xi-api-key"] = api_key

    model = req.model or "eleven_multilingual_v2"
    low = model.lower()
    voice_id = req.voice or "JBFqnCBsd6RMkjVDRZzb"
    el_fmt = OUTPUT_FORMATS[req.format][req.sample_rate]
    wire = f"pcm:{req.sample_rate}" if req.format == "pcm16" else ""
    extra = req.extra or {}

    body: dict[str, Any] = {
        "text": req.text,
        "model_id": model,
    }
    voice_settings: dict[str, Any] = {}
    if req.speed != 1.0:
        voice_settings["speed"] = req.speed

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
    return encode_json(body, req.container_extension, wire, url=url)


decode = raw_audio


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
