"""Speech format and wire protocol for openai."""

from __future__ import annotations

import re

from ..defaults import COSYVOICE_MODEL
from .common import Encoded, SpeechInput, encode_json, raw_audio

BASE_URL = "https://api.openai.com/v1"
PATH = "/audio/speech"
DISPLAY_NAME = "OpenAI 兼容直连"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = True
SUPPORTS_PITCH = False


def supports_sample(model: str) -> bool:
    return model == COSYVOICE_MODEL


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    cosy = req.model == COSYVOICE_MODEL
    text = req.text
    transcript = req.transcript
    speed = req.speed
    emo = req.emotion
    voice_id = req.voice
    model_name = req.model
    fmt = req.format
    out_ext = fmt
    if fmt not in ("mp3", "wav", "opus", "flac"):
        fmt = "mp3"
        out_ext = "mp3"
    body = {
        "model": model_name or "tts-1",
        "input": text,
        "voice": {"id": voice_id} if voice_id.startswith("voice_") else voice_id or "alloy",
        "response_format": fmt,
        "speed": speed,
    }
    if cosy:
        if req.sample:
            sample = req.sample()
            body.pop("voice")
            body["references"] = [
                {"audio": f"data:{sample['mime']};base64,{sample['audio']}", "text": transcript}
            ]
        elif not voice_id:
            body.pop("voice")
        if emo:
            body["input"] = emo + "<|endofprompt|>" + text
    elif emo and not body["model"].startswith("tts-1"):
        body["instructions"] = emo
    return encode_json(body, out_ext)


decode = raw_audio


async def create_voice(post, cfg, req, name, sample, decode_clip):
    consent = str(req.get("consent") or "").strip()
    if not consent:
        language = req.get("language")
        if language not in ("zh", "en"):
            raise ValueError("请选择声明录音的语言")
        recording = decode_clip(req.get("recording"))
        if recording[0] == sample[0]:
            raise ValueError("请分别提供声明录音和参考音频")
        info = await post(
            cfg,
            "audio/voice_consents",
            fields={"name": name, "language": language, "recording": recording},
        )
        consent = info.get("id")
    if not isinstance(consent, str) or not re.fullmatch(r"[A-Za-z0-9_-]{4,200}", consent):
        raise ValueError("需要有效的 OpenAI 声明录音 ID")
    result = await post(cfg, "audio/voices", fields={"name": name, "audio_sample": sample, "consent": consent})
    voice = result.get("id")
    if not isinstance(voice, str) or not re.fullmatch(r"voice_[a-zA-Z0-9_-]{1,194}", voice):
        raise ValueError("未收到有效的自定义音色 ID，请先检查 OpenAI 后台")
    return voice
