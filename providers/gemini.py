"""Speech format and wire protocol for Google Gemini TTS REST API."""

from __future__ import annotations

import base64
import json
import re
import urllib.parse
from typing import Any

from .common import Encoded, SpeechInput, encode_json, pcm16_to_wav_bytes, pop_bearer_key

BASE_URL = "https://generativelanguage.googleapis.com"
PATH = "/v1beta/models"
DISPLAY_NAME = "Google Gemini TTS"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = False
USES_V1_PREFIX = False

_RATE_RE = re.compile(r"rate=(\d+)", re.IGNORECASE)


def supports_sample(model: str) -> bool:
    return False


def _parse_multi_speakers(raw: str) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    for line in str(raw or "").splitlines():
        line = line.strip()
        if not line:
            continue
        sep = "：" if "：" in line and ":" not in line else ":"
        if sep not in line:
            continue
        speaker, voice = line.split(sep, 1)
        if speaker.strip() and voice.strip():
            entries.append(
                {
                    "speaker": speaker.strip(),
                    "voiceConfig": {
                        "prebuiltVoiceConfig": {
                            "voiceName": voice.strip(),
                        }
                    },
                }
            )
    return entries


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    api_key = pop_bearer_key(headers)
    if api_key:
        headers["x-goog-api-key"] = api_key

    model = (req.model or "gemini-2.5-flash-preview-tts").strip().removeprefix("models/")
    base = (req.base_url or BASE_URL).strip().rstrip("/")
    if ":generateContent" in base:
        url = base
    else:
        for suffix in ("/v1beta/models", "/v1/models", "/v1beta", "/v1"):
            if base.endswith(suffix):
                base = base[: -len(suffix)]
                break
        url = f"{base}/v1beta/models/{urllib.parse.quote(model, safe='')}:generateContent"

    extra = req.extra or {}
    prompt = f"{req.emotion}: {req.text}" if req.emotion else req.text
    multi = _parse_multi_speakers(extra.get("multi_speakers", ""))
    speech_cfg: dict[str, Any] = {}
    if len(multi) == 2:
        # Official Gemini TTS API requires exactly 2 speakerVoiceConfigs, mutually exclusive with voiceConfig.
        speech_cfg["multiSpeakerVoiceConfig"] = {"speakerVoiceConfigs": multi}
    else:
        speech_cfg["voiceConfig"] = {
            "prebuiltVoiceConfig": {
                "voiceName": req.voice or "Kore",
            }
        }
    if extra.get("language_code"):
        speech_cfg["languageCode"] = str(extra["language_code"]).strip()

    body = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": speech_cfg,
        },
    }
    return encode_json(body, "wav", "gemini", url=url)


def decode(raw_resp: bytes, wire_format: str):
    try:
        data = json.loads(raw_resp.decode("utf-8"))
    except Exception as exc:
        raise RuntimeError(f"Gemini TTS 返回非 JSON 响应: {exc}") from exc
    if isinstance(data.get("error"), dict):
        err = data["error"]
        raise RuntimeError(f"Gemini 错误 {err.get('code', '')}: {err.get('message', '')}")
    candidates = data.get("candidates")
    cand = candidates[0] if isinstance(candidates, list) and candidates and isinstance(candidates[0], dict) else {}
    parts = (cand.get("content") or {}).get("parts") or []
    inline = None
    for part in parts:
        if isinstance(part, dict):
            inline = part.get("inlineData") or part.get("inline_data")
            if isinstance(inline, dict) and inline.get("data"):
                break
    if not isinstance(inline, dict) or not inline.get("data"):
        raise RuntimeError("Gemini TTS 未返回有效音频数据")
    audio = base64.b64decode(inline["data"])
    if len(audio) > 12 and audio[:4] == b"RIFF" and audio[8:12] == b"WAVE":
        return audio, "", False
    mime = str(inline.get("mimeType") or inline.get("mime_type") or "")
    m = _RATE_RE.search(mime)
    sr = int(m.group(1)) if m else 24000
    return pcm16_to_wav_bytes(audio, sr), "", False
