"""Speech format and wire protocol for GPT-SoVITS api_v2."""

from __future__ import annotations

import os
import tempfile
import urllib.parse
from typing import Any

from .common import Encoded, SpeechInput, encode_json, raw_audio

BASE_URL = "http://127.0.0.1:9880"
PATH = "/tts"
DISPLAY_NAME = "GPT-SoVITS (api_v2)"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = False
USES_V1_PREFIX = False

_LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def supports_sample(model: str) -> bool:
    return True


def is_local_url(url: str) -> bool:
    address = (url or "").strip() or BASE_URL
    if "://" not in address:
        address = "https://" + address
    host = (urllib.parse.urlparse(address).hostname or "").lower()
    return host in _LOCAL_HOSTS


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    media_type = req.format if req.format in ("wav", "ogg", "aac") else "wav"
    ref_path = req.voice
    cleanup: tuple[str, ...] = ()
    extra = req.extra or {}

    if req.sample:
        if not is_local_url(req.base_url):
            raise ValueError(
                "GPT-SoVITS api_v2 要求参考音频在服务端本地，远程地址无法直接上传样本，请在音色 ID 填写服务端文件路径"
            )
        raw = req.sample(raw_audio=True)
        is_mp3 = raw[:3] == b"ID3" or (len(raw) >= 2 and raw[0] == 0xFF and (raw[1] & 0xE6) == 0xE2)
        suffix = ".mp3" if is_mp3 else ".wav"
        fd, tmp_path = tempfile.mkstemp(prefix="btts_gsv_", suffix=suffix)
        try:
            with os.fdopen(fd, "wb") as fp:
                fp.write(raw)
        except Exception:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
            raise
        ref_path = tmp_path
        cleanup = (tmp_path,)

    if not ref_path:
        raise ValueError("GPT-SoVITS 需要在音色 ID 填写服务端参考音频路径，或在本机部署时选用参考音频")

    body: dict[str, Any] = {
        "text": req.text,
        "text_lang": str(extra.get("text_lang") or "auto"),
        "ref_audio_path": ref_path,
        "prompt_lang": str(extra.get("prompt_lang") or "auto"),
        "prompt_text": req.transcript or "",
        "speed_factor": round(max(0.5, min(2.0, req.speed)), 2),
        "media_type": media_type,
        "streaming_mode": False,
    }
    if extra.get("aux_ref_audio_paths"):
        aux = [line.strip() for line in str(extra["aux_ref_audio_paths"]).splitlines() if line.strip()]
        if aux:
            body["aux_ref_audio_paths"] = aux
    for key, lo, hi in (
        ("top_k", 1, 100),
        ("batch_size", 1, 64),
        ("seed", -1, 2147483647),
        ("sample_steps", 4, 128),
    ):
        if key in extra:
            body[key] = max(lo, min(hi, int(extra[key])))
    for key, lo, hi in (
        ("top_p", 0.05, 1.0),
        ("temperature", 0.05, 2.0),
        ("fragment_interval", 0.01, 2.0),
        ("repetition_penalty", 1.0, 2.0),
    ):
        if key in extra:
            body[key] = round(max(lo, min(hi, float(extra[key]))), 2)
    if extra.get("text_split_method") in ("cut0", "cut1", "cut2", "cut3", "cut4", "cut5"):
        body["text_split_method"] = extra["text_split_method"]
    for key in ("super_sampling", "parallel_infer"):
        if key in extra:
            body[key] = bool(extra[key])

    return encode_json(body, media_type, cleanup_paths=cleanup)


decode = raw_audio
