"""Speech format and wire protocol for Alibaba Cloud DashScope (CosyVoice & Qwen-TTS)."""

from __future__ import annotations

import asyncio
import base64
import json
import re
import uuid
from typing import Any

from .common import Encoded, SpeechInput, encode_json, pcm16_to_wav_bytes

BASE_URL = "https://dashscope.aliyuncs.com"
PATH = "/api/v1/services/audio/tts/SpeechSynthesizer"
QWEN_PATH = "/api/v1/services/aigc/multimodal-generation/generation"
DISPLAY_NAME = "阿里云百炼 DashScope"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = True
USES_V1_PREFIX = False


def supports_sample(model: str) -> bool:
    return False


def is_qwen_multimodal(model: str) -> bool:
    low = (model or "").strip().lower()
    return low.startswith("qwen") and not low.startswith("qwen-audio")


def _root_url(base_url: str) -> str:
    url = (base_url or BASE_URL).strip().rstrip("/")
    for suffix in (PATH, QWEN_PATH, "/api/v1/services/audio/tts/customization"):
        if url.endswith(suffix):
            return url[: -len(suffix)]
    return url


def _parse_hot_fix(raw: str) -> dict[str, Any] | None:
    text = (raw or "").strip()
    if not text:
        return None
    if text.startswith("{"):
        try:
            obj = json.loads(text)
            if isinstance(obj, dict):
                return obj
        except ValueError:
            pass
    pron: list[dict[str, str]] = []
    repl: list[dict[str, str]] = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if "=" in line:
            src, dst = line.split("=", 1)
            if src.strip() and dst.strip():
                repl.append({src.strip(): dst.strip()})
        elif "/" in line:
            src, py = line.split("/", 1)
            if src.strip() and py.strip():
                pron.append({src.strip(): py.strip()})
    out: dict[str, Any] = {}
    if pron:
        out["pronunciation"] = pron
    if repl:
        out["replace"] = repl
    return out or None


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    model = req.model or "cosyvoice-v3-flash"
    root = _root_url(req.base_url)
    extra = req.extra or {}

    if is_qwen_multimodal(model):
        inp_q: dict[str, Any] = {
            "text": req.text,
            "voice": req.voice or "Cherry",
        }
        if extra.get("language_hints"):
            inp_q["language_type"] = str(extra["language_hints"]).split(",")[0].strip()
        return encode_json({"model": model, "input": inp_q}, "wav", "wav", url=root + QWEN_PATH)

    ds_fmt = "pcm" if req.format == "pcm16" else (req.format if req.format in ("mp3", "wav", "opus") else "mp3")
    out_ext = "wav" if ds_fmt == "pcm" else ("ogg" if ds_fmt == "opus" else ds_fmt)
    sr = req.sample_rate or 22050
    if ds_fmt == "opus" and sr in (22050, 44100):
        sr = 24000
    rate = round(max(0.5, min(2.0, req.speed)), 2)
    vol = max(0, min(100, int(round(50.0 * (10.0 ** (req.volume / 20.0))))))
    pitch = round(max(0.5, min(2.0, 2.0 ** (req.pitch / 12.0))), 2)

    low_model = model.lower()
    default_voice = (
        "longxiaochun_v2"
        if low_model.startswith("cosyvoice-v2")
        else "longanhuan_v3.1"
        if low_model.startswith("qwen-audio")
        else "longanyang"
    )
    inp: dict[str, Any] = {
        "text": req.text,
        "voice": req.voice or default_voice,
        "format": ds_fmt,
        "sample_rate": sr,
        "rate": rate,
        "volume": vol,
        "pitch": pitch,
    }
    if req.emotion:
        inp["instruction"] = req.emotion
    if extra.get("language_hints"):
        hints = [h.strip() for h in re.split(r"[,，\s]+", str(extra["language_hints"])) if h.strip()]
        if hints:
            inp["language_hints"] = hints
    if "enable_ssml" in extra:
        inp["enable_ssml"] = bool(extra["enable_ssml"])
    if ds_fmt == "opus" and "bit_rate" in extra:
        inp["bit_rate"] = max(6, min(510, int(extra["bit_rate"])))
    if "seed" in extra:
        inp["seed"] = max(0, min(65535, int(extra["seed"])))
    if "enable_markdown_filter" in extra:
        inp["enable_markdown_filter"] = bool(extra["enable_markdown_filter"])
    if "enable_llm_tn" in extra:
        inp["enable_llm_tn"] = bool(extra["enable_llm_tn"])
    if extra.get("hot_fix"):
        hf = _parse_hot_fix(str(extra["hot_fix"]))
        if hf:
            inp["hot_fix"] = hf

    body = {"model": model, "input": inp}
    wire = f"pcm:{sr}" if ds_fmt == "pcm" else ds_fmt
    return encode_json(body, out_ext, wire, url=root + PATH)


def decode(raw_resp: bytes, wire_format: str):
    try:
        data = json.loads(raw_resp.decode("utf-8"))
    except Exception as exc:
        raise RuntimeError(f"阿里云百炼返回非 JSON 响应: {exc}") from exc
    if data.get("code"):
        raise RuntimeError(f"阿里云百炼错误 {data.get('code')}: {data.get('message', '')}")
    audio = (data.get("output") or {}).get("audio") or {}
    b64 = audio.get("data") or ""
    if isinstance(b64, str) and b64:
        raw = base64.b64decode(b64)
        if wire_format.startswith("pcm:"):
            sr = int(wire_format.split(":", 1)[1])
            return pcm16_to_wav_bytes(raw, sr), "", False
        return raw, "", False
    dl_url = audio.get("url") or ""
    if isinstance(dl_url, str) and dl_url.startswith(("http://", "https://")):
        return b"", dl_url, False
    raise RuntimeError("阿里云百炼未返回有效音频数据")


async def create_voice(post, cfg, req, name, sample, decode_clip):
    target_model = cfg.get("model") or "cosyvoice-v3-flash"
    if is_qwen_multimodal(target_model):
        raise ValueError("当前 Qwen-TTS 模型不支持云端声音复刻，请切换至 CosyVoice 或 Qwen-Audio-TTS 模型")
    cleaned = re.sub(r"[^a-z0-9]", "", name.lower())[:10]
    prefix = cleaned if cleaned else f"btts{uuid.uuid4().hex[:6]}"
    data_uri = f"data:{sample[1]};base64,{base64.b64encode(sample[0]).decode('ascii')}"
    inp: dict[str, Any] = {
        "action": "create_voice",
        "target_model": target_model,
        "prefix": prefix,
        "audio": data_uri,
    }
    if req.get("enable_preprocess") is True:
        inp["enable_preprocess"] = True
    res = await post(
        cfg,
        "api/v1/services/audio/tts/customization",
        body={"model": "voice-enrollment", "input": inp},
    )
    if res.get("code"):
        raise ValueError(f"阿里云百炼复刻失败（{res.get('code')}），请检查音频格式、时长及模型权限")
    voice_id = (res.get("output") or {}).get("voice_id")
    if not isinstance(voice_id, str) or not voice_id.strip():
        raise ValueError("阿里云百炼未返回有效音色 ID")
    voice_id = voice_id.strip()

    for _ in range(15):
        await asyncio.sleep(2)
        status_res = await post(
            cfg,
            "api/v1/services/audio/tts/customization",
            body={
                "model": "voice-enrollment",
                "input": {
                    "action": "query_voice",
                    "voice_id": voice_id,
                },
            },
        )
        status = ((status_res.get("output") or {}).get("status") or "").upper()
        if status == "OK":
            return voice_id
        if status in ("UNDEPLOYED", "FAILED"):
            raise ValueError("阿里云百炼音色复刻未通过审核，请更换清晰单人录音重试")
    return voice_id
