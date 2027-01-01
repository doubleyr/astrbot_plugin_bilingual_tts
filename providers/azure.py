"""Speech format and wire protocol for Microsoft Azure AI Speech REST TTS."""

from __future__ import annotations

import re
from xml.sax.saxutils import escape, quoteattr

from .common import Encoded, SpeechInput, pop_bearer_key, raw_audio

BASE_URL = "https://eastus.tts.speech.microsoft.com"
PATH = "/cognitiveservices/v1"
DISPLAY_NAME = "微软 Azure AI Speech"
USES_V1_PREFIX = False

_LOCALE_RE = re.compile(r"^([a-z]{2,3}-[A-Za-z0-9]{2,4})-")

OUTPUT_FORMATS = {
    "mp3": {
        24000: "audio-24khz-96kbitrate-mono-mp3",
        16000: "audio-16khz-64kbitrate-mono-mp3",
        48000: "audio-48khz-192kbitrate-mono-mp3",
    },
    "wav": {
        24000: "riff-24khz-16bit-mono-pcm",
        16000: "riff-16khz-16bit-mono-pcm",
        22050: "riff-22050hz-16bit-mono-pcm",
        44100: "riff-44100hz-16bit-mono-pcm",
        48000: "riff-48khz-16bit-mono-pcm",
    },
    "opus": {
        24000: "ogg-24khz-16bit-mono-opus",
        16000: "ogg-16khz-16bit-mono-opus",
        48000: "ogg-48khz-16bit-mono-opus",
    },
    "pcm16": {
        24000: "raw-24khz-16bit-mono-pcm",
        16000: "raw-16khz-16bit-mono-pcm",
        22050: "raw-22050hz-16bit-mono-pcm",
        44100: "raw-44100hz-16bit-mono-pcm",
        48000: "raw-48khz-16bit-mono-pcm",
    },
}


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    sub_key = pop_bearer_key(headers)
    if sub_key:
        headers["Ocp-Apim-Subscription-Key"] = sub_key
    headers["Content-Type"] = "application/ssml+xml"

    headers["X-Microsoft-OutputFormat"] = OUTPUT_FORMATS[req.format][req.sample_rate]
    wire = f"pcm:{req.sample_rate}" if req.format == "pcm16" else ""

    voice = req.voice or "zh-CN-XiaoxiaoNeural"
    m = _LOCALE_RE.match(voice)
    locale = m.group(1) if m else "zh-CN"
    extra = req.extra or {}

    body_text = req.text if extra.get("raw_ssml") is True else escape(req.text)
    inner = (
        f"<prosody rate='{req.speed_percent:+d}%' volume='{req.volume:+.1f}dB' pitch='{req.pitch:+d}st'>"
        f"{body_text}"
        "</prosody>"
    )
    role = str(extra.get("role") or "").strip()
    if role:
        inner = f"<mstts:express-as role={quoteattr(role)}>{inner}</mstts:express-as>"

    ssml = (
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' "
        f"xmlns:mstts='http://www.w3.org/2001/mstts' xml:lang={quoteattr(locale)}>"
        f"<voice name={quoteattr(voice)}>{inner}</voice>"
        "</speak>"
    )
    return Encoded(ssml.encode("utf-8"), req.container_extension, wire)


decode = raw_audio
