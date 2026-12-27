"""Speech format and wire protocol for StepFun TTS."""

from __future__ import annotations

from typing import Any

from .common import (
    Encoded,
    SpeechInput,
    encode_json,
    pcm16_to_wav_bytes,
    response_object,
)

BASE_URL = "https://api.stepfun.com/v1"
PATH = "/audio/speech"
DISPLAY_NAME = "阶跃星辰 StepFun TTS"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = False
USES_V1_PREFIX = True


def supports_sample(model: str) -> bool:
    return False


def uses_instruction(model: str) -> bool:
    low = (model or "").strip().lower()
    return low.startswith(("stepaudio-2.5", "stepaudio-3"))


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    model = req.model or "stepaudio-3-tts"
    fmt = req.format if req.format in ("mp3", "wav", "flac", "opus", "pcm16") else "mp3"
    sf_fmt = "pcm" if fmt == "pcm16" else fmt
    out_ext = "wav" if sf_fmt == "pcm" else ("ogg" if sf_fmt == "opus" else sf_fmt)
    extra = req.extra or {}

    body: dict[str, Any] = {
        "model": model,
        "input": req.text,
        "voice": req.voice or "cixingnansheng",
        "response_format": sf_fmt,
        "speed": round(max(0.5, min(2.0, req.speed)), 2),
        "volume": round(max(0.1, min(2.0, 10.0 ** (req.volume / 20.0))), 2),
    }
    if req.sample_rate:
        body["sample_rate"] = req.sample_rate

    # Newer models do not accept voice_label.
    if not uses_instruction(model):
        if extra.get("voice_label_language"):
            body["voice_label"] = {"language": str(extra["voice_label_language"]).strip()}
        elif extra.get("voice_label_style"):
            body["voice_label"] = {"style": str(extra["voice_label_style"]).strip()}

    if extra.get("text_normalization") in ("standard", "enhanced"):
        body["text_normalization"] = extra["text_normalization"]
    if extra.get("pronunciation_map"):
        rules = [
            {"tone": line.strip()}
            for line in str(extra["pronunciation_map"]).splitlines()
            if "/" in line and line.strip()
        ]
        if rules:
            body["pronunciation_map"] = rules
    if "markdown_filter" in extra:
        body["markdown_filter"] = bool(extra["markdown_filter"])
    use_url = False
    if extra.get("timestamp") is True:
        # Official docs require return_url=true (or sse) whenever timestamp=true.
        body["timestamp"] = True
        body["return_url"] = True
        use_url = True

    wire = f"pcm:{req.sample_rate or 24000}" if sf_fmt == "pcm" else sf_fmt
    if use_url:
        wire = "url|" + wire
    return encode_json(body, out_ext, wire)


def decode(raw_resp: bytes, wire_format: str):
    if wire_format.startswith("url|"):
        data = response_object(raw_resp)
        dl_url = ((data.get("data") or {}).get("url") or "").strip()
        if dl_url.startswith(("http://", "https://")):
            return b"", dl_url, False
        raise RuntimeError("阶跃星辰未返回有效音频下载链接")
    if wire_format.startswith("pcm:"):
        sr = int(wire_format.split(":", 1)[1])
        return pcm16_to_wav_bytes(raw_resp, sr), "", False
    return raw_resp, "", False


async def create_voice(post, cfg, req, name, sample, decode_clip):
    model = cfg.get("model") or "stepaudio-3-tts"
    upload = await post(cfg, "files", fields={"purpose": "storage", "file": sample})
    file_id = upload.get("id")
    if not isinstance(file_id, str) or not file_id.strip():
        raise ValueError("阶跃星辰未返回有效文件 ID，请检查音频格式（MP3/WAV）与密钥权限")
    body: dict[str, Any] = {
        "file_id": file_id.strip(),
        "model": model,
    }
    transcript = str(req.get("sample_text") or "").strip()
    if transcript:
        body["text"] = transcript[:500]
    res = await post(cfg, "audio/voices", body=body)
    voice_id = res.get("id")
    if not isinstance(voice_id, str) or not voice_id.strip():
        raise ValueError("阶跃星辰未返回有效复刻音色 ID，请检查音频时长（推荐 5–10 秒）及模型支持情况")
    return voice_id.strip()
