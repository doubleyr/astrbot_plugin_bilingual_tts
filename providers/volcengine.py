"""Speech format and wire protocol for Volcengine / Doubao TTS (v3 HTTP + legacy v1)."""

from __future__ import annotations

import base64
import json
import uuid
from typing import Any

from .common import Encoded, SpeechInput, encode_json, pcm16_to_wav_bytes, pop_bearer_key

BASE_URL = "https://openspeech.bytedance.com"
PATH = "/api/v3/tts/unidirectional"
DISPLAY_NAME = "火山引擎豆包 TTS"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = False
USES_V1_PREFIX = False

_V1_RESOURCES = frozenset({"seed-tts-1.0", "seed-tts-1.0-concurr", "volc.seedicl.default"})


def resource_for(model: str, speaker: str) -> str:
    resource = model or "seed-tts-2.0"
    if speaker.startswith("S_") and resource in ("seed-tts-2.0", "seed-tts-1.0", "seed-tts-1.0-concurr"):
        return "seed-icl-2.0"
    return resource


def uses_emotion_scale(model: str, speaker: str, url: str) -> bool:
    return url.rstrip("/").endswith("/api/v1/tts") or resource_for(model, speaker) in _V1_RESOURCES


def supports_sample(model: str) -> bool:
    return False


def _split_key(raw_key: str) -> list[str]:
    if "|" in raw_key:
        return [p.strip() for p in raw_key.split("|")]
    if ":" in raw_key:
        return [p.strip() for p in raw_key.split(":")]
    return [raw_key.strip()]


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    raw_key = pop_bearer_key(headers)
    fmt = req.format if req.format in ("mp3", "wav", "opus", "pcm16") else "mp3"
    wire_fmt = "pcm" if fmt == "pcm16" else ("ogg_opus" if fmt == "opus" else fmt)
    out_ext = "wav" if wire_fmt == "pcm" else ("ogg" if wire_fmt == "ogg_opus" else wire_fmt)
    sr = req.sample_rate or 24000
    loudness = round(max(0.5, min(2.0, 10.0 ** (req.volume / 20.0))), 2)
    extra = req.extra or {}

    base = (req.base_url or "").rstrip("/")
    if base.endswith("/api/v1/tts"):
        parts = _split_key(raw_key)
        appid = parts[0] if len(parts) >= 2 else ""
        token = parts[1] if len(parts) >= 2 else raw_key
        cluster = parts[2] if len(parts) >= 3 and parts[2] else "volcano_tts"
        if token:
            headers["Authorization"] = f"Bearer; {token}"
        audio_obj: dict[str, Any] = {
            "voice_type": req.voice or "BV001_streaming",
            "encoding": wire_fmt,
            "rate": sr,
            "speed_ratio": round(max(0.5, min(2.0, req.speed)), 2),
            "volume_ratio": loudness,
        }
        if req.emotion:
            audio_obj["emotion"] = req.emotion
        if "emotion_scale" in extra:
            audio_obj["emotion_scale"] = round(max(1.0, min(5.0, float(extra["emotion_scale"]))), 1)
        body = {
            "app": {"appid": appid, "token": token, "cluster": cluster},
            "user": {"uid": "btts"},
            "audio": audio_obj,
            "request": {
                "reqid": uuid.uuid4().hex,
                "text": req.text,
                "text_type": "plain",
                "operation": "query",
            },
        }
        if "silence_duration" in extra:
            body["request"]["silence_duration"] = max(0, min(30000, int(extra["silence_duration"])))
        wire = f"v1_pcm:{sr}" if wire_fmt == "pcm" else "v1"
        return encode_json(body, out_ext, wire, url=base)

    # Volcengine v3 HTTP unidirectional.
    parts = _split_key(raw_key)
    if len(parts) >= 2 and parts[0] and parts[1]:
        headers["X-Api-App-Id"] = parts[0]
        headers["X-Api-Access-Key"] = parts[1]
    elif raw_key:
        headers["X-Api-Key"] = raw_key

    default_speaker = (
        "zh_female_shuangkuaisisi_moon_bigtts"
        if (req.model or "").strip().lower().startswith("seed-tts-1.0")
        else "zh_female_vv_uranus_bigtts"
    )
    speaker = req.voice or default_speaker
    resource_id = resource_for(req.model, speaker)
    headers["X-Api-Resource-Id"] = resource_id
    headers["X-Api-Request-Id"] = uuid.uuid4().hex

    speech_rate = max(-50, min(100, int(round((req.speed - 1.0) * 100))))
    audio_params: dict[str, Any] = {
        "format": wire_fmt,
        "sample_rate": sr,
        "speech_rate": speech_rate,
        "loudness_ratio": loudness,
    }
    if "enable_subtitle" in extra:
        audio_params["enable_subtitle"] = bool(extra["enable_subtitle"])

    additions_obj: dict[str, Any] = {}
    if speaker.startswith("S_") and resource_id == "seed-icl-2.0":
        additions_obj["model_type"] = 4

    is_v1_res = resource_id in _V1_RESOURCES
    if is_v1_res:
        if req.emotion:
            audio_params["emotion"] = req.emotion
        if "emotion_scale" in extra:
            audio_params["emotion_scale"] = round(max(1.0, min(5.0, float(extra["emotion_scale"]))), 1)
    else:
        ctx_lines: list[str] = []
        if extra.get("context_texts"):
            ctx_lines.extend(
                line.strip() for line in str(extra["context_texts"]).splitlines() if line.strip()
            )
        if req.emotion:
            ctx_lines.insert(0, req.emotion)
        if ctx_lines:
            additions_obj["context_texts"] = ctx_lines

    if extra.get("explicit_language"):
        additions_obj["explicit_language"] = str(extra["explicit_language"]).strip()
    if "disable_markdown_filter" in extra:
        additions_obj["disable_markdown_filter"] = bool(extra["disable_markdown_filter"])
    if "silence_duration" in extra:
        additions_obj["silence_duration"] = max(0, min(30000, int(extra["silence_duration"])))

    req_params: dict[str, Any] = {
        "text": req.text,
        "speaker": speaker,
        "audio_params": audio_params,
    }
    if additions_obj:
        req_params["additions"] = json.dumps(additions_obj, ensure_ascii=False)

    body = {
        "user": {"uid": "btts"},
        "req_params": req_params,
    }
    wire = f"v3_pcm:{sr}" if wire_fmt == "pcm" else "v3"
    return encode_json(body, out_ext, wire)


def decode(raw_resp: bytes, wire_format: str):
    text = raw_resp.decode("utf-8", errors="replace").strip()
    if not text:
        raise RuntimeError("火山引擎未返回有效响应")

    if wire_format.startswith("v1"):
        try:
            data = json.loads(text)
        except Exception as exc:
            raise RuntimeError(f"火山引擎返回非 JSON 响应: {exc}") from exc
        code = data.get("code")
        if code not in (None, 3000):
            raise RuntimeError(f"火山引擎错误 {code}: {data.get('message', '')}")
        b64 = data.get("data") or ""
        if not b64:
            raise RuntimeError("火山引擎未返回有效音频数据")
        audio = base64.b64decode(b64)
        if wire_format.startswith("v1_pcm:"):
            sr = int(wire_format.split(":", 1)[1])
            return pcm16_to_wav_bytes(audio, sr), "", False
        return audio, "", False

    chunks: list[bytes] = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("data:"):
            line = line[5:].strip()
            if not line or line == "[DONE]":
                continue
        try:
            obj = json.loads(line)
        except Exception as exc:
            raise RuntimeError(f"火山引擎返回无法解析的流数据: {exc}") from exc
        code = obj.get("code")
        if code not in (None, 0, 20000000):
            raise RuntimeError(f"火山引擎错误 {code}: {obj.get('message', '')}")
        b64 = obj.get("data")
        if isinstance(b64, str) and b64:
            chunks.append(base64.b64decode(b64))
    audio = b"".join(chunks)
    if not audio:
        raise RuntimeError("火山引擎未返回有效音频数据")
    if wire_format.startswith("v3_pcm:"):
        sr = int(wire_format.split(":", 1)[1])
        return pcm16_to_wav_bytes(audio, sr), "", False
    return audio, "", False
