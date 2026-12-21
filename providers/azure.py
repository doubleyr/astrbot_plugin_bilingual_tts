"""Speech format and wire protocol for Microsoft Azure AI Speech REST TTS."""

from __future__ import annotations

import re
from xml.sax.saxutils import escape, quoteattr

from .common import Encoded, SpeechInput, pcm16_to_wav_bytes, pop_bearer_key

BASE_URL = "https://eastus.tts.speech.microsoft.com"
PATH = "/cognitiveservices/v1"
DISPLAY_NAME = "微软 Azure AI Speech"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = True
USES_V1_PREFIX = False

_LOCALE_RE = re.compile(r"^([a-z]{2,3}-[A-Za-z0-9]{2,4})-")

_MP3_FORMATS = {
    24000: "audio-24khz-96kbitrate-mono-mp3",
    16000: "audio-16khz-64kbitrate-mono-mp3",
    48000: "audio-48khz-192kbitrate-mono-mp3",
}
_WAV_FORMATS = {
    24000: "riff-24khz-16bit-mono-pcm",
    16000: "riff-16khz-16bit-mono-pcm",
    22050: "riff-22050hz-16bit-mono-pcm",
    44100: "riff-44100hz-16bit-mono-pcm",
    48000: "riff-48khz-16bit-mono-pcm",
}
_OPUS_FORMATS = {
    24000: "ogg-24khz-16bit-mono-opus",
    16000: "ogg-16khz-16bit-mono-opus",
    48000: "ogg-48khz-16bit-mono-opus",
}
_PCM_FORMATS = {
    24000: "raw-24khz-16bit-mono-pcm",
    16000: "raw-16khz-16bit-mono-pcm",
    22050: "raw-22050hz-16bit-mono-pcm",
    44100: "raw-44100hz-16bit-mono-pcm",
    48000: "raw-48khz-16bit-mono-pcm",
}


def supports_sample(model: str) -> bool:
    return False


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    sub_key = pop_bearer_key(headers)
    if sub_key:
        headers["Ocp-Apim-Subscription-Key"] = sub_key
    headers["Content-Type"] = "application/ssml+xml"

    fmt = req.format if req.format in ("mp3", "wav", "opus", "pcm16") else "mp3"
    sr = req.sample_rate
    if fmt == "mp3":
        ms_fmt = _MP3_FORMATS.get(sr, _MP3_FORMATS[24000])
        out_ext, wire = "mp3", ""
    elif fmt == "wav":
        ms_fmt = _WAV_FORMATS.get(sr, _WAV_FORMATS[24000])
        out_ext, wire = "wav", ""
    elif fmt == "opus":
        ms_fmt = _OPUS_FORMATS.get(sr, _OPUS_FORMATS[24000])
        out_ext, wire = "ogg", ""
    else:
        pcm_sr = sr if sr in _PCM_FORMATS else 24000
        ms_fmt = _PCM_FORMATS[pcm_sr]
        out_ext, wire = "wav", f"pcm:{pcm_sr}"
    headers["X-Microsoft-OutputFormat"] = ms_fmt

    voice = req.voice or "zh-CN-XiaoxiaoNeural"
    m = _LOCALE_RE.match(voice)
    locale = m.group(1) if m else "zh-CN"
    extra = req.extra or {}

    rate_pct = max(-50, min(100, int(round((req.speed - 1.0) * 100))))
    vol_db = round(max(-20.0, min(20.0, req.volume)), 1)
    pitch_st = max(-12, min(12, int(req.pitch)))

    body_text = req.text if extra.get("raw_ssml") is True else escape(req.text)
    inner = (
        f"<prosody rate='{rate_pct:+d}%' volume='{vol_db:+.1f}dB' pitch='{pitch_st:+d}st'>"
        f"{body_text}"
        "</prosody>"
    )
    role = str(extra.get("role") or "").strip()
    style_deg = extra.get("styledegree")
    if req.emotion or role:
        attrs = []
        if req.emotion:
            attrs.append(f"style={quoteattr(req.emotion)}")
        if style_deg is not None and req.emotion:
            deg = round(max(0.01, min(2.0, float(style_deg))), 2)
            attrs.append(f"styledegree='{deg}'")
        if role:
            attrs.append(f"role={quoteattr(role)}")
        inner = f"<mstts:express-as {' '.join(attrs)}>{inner}</mstts:express-as>"

    ssml = (
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' "
        f"xmlns:mstts='http://www.w3.org/2001/mstts' xml:lang={quoteattr(locale)}>"
        f"<voice name={quoteattr(voice)}>{inner}</voice>"
        "</speak>"
    )
    return Encoded(ssml.encode("utf-8"), out_ext, wire)


def decode(raw_resp: bytes, wire_format: str):
    if wire_format.startswith("pcm:"):
        sr = int(wire_format.split(":", 1)[1])
        return pcm16_to_wav_bytes(raw_resp, sr), "", False
    return raw_resp, "", False
