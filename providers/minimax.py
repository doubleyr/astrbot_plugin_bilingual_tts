"""Speech format and wire protocol for minimax."""

from __future__ import annotations

import uuid
from typing import Any

from ..defaults import PLUGIN_VERSION
from .common import Encoded, SpeechInput, encode_json, response_object

BASE_URL = "https://api.minimaxi.com/v1"
PATH = "/t2a_v2"
DISPLAY_NAME = "MiniMax T2A v2"


def voice_catalog(endpoint: str, api_key: str) -> tuple[str, dict[str, str]]:
    api_key = str(api_key or "").strip()
    if not api_key:
        raise ValueError("MiniMax 需要填写 API Key")
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
        "User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}",
    }
    return endpoint.removesuffix(PATH) + "/get_voice", headers


def check_status(data: dict, *, required=False):
    info = data.get("base_resp") or {}
    status = info.get("status_code") if isinstance(info, dict) else None
    if status is None and not required and isinstance(info, dict):
        return
    if type(status) is not int:
        raise ValueError("MiniMax 未返回有效状态码，请检查服务商后台")
    if status:
        raise ValueError(f"MiniMax 请求失败（状态码 {status}），请检查服务权限和参数")


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    voice_setting: dict[str, Any] = {
        "voice_id": req.voice or "female-shaonv",
        "speed": req.speed,
        "vol": round(req.linear_gain, 2),
        "pitch": req.pitch,
    }
    audio_setting: dict[str, Any] = {
        "format": req.format,
        "sample_rate": req.sample_rate,
        "channel": 1,
    }
    if req.format == "mp3":
        audio_setting["bitrate"] = 128000
    body = {
        "model": req.model or "speech-2.8-hd",
        "text": req.text,
        "stream": False,
        "voice_setting": voice_setting,
        "audio_setting": audio_setting,
        "language_boost": "auto",
        "output_format": "hex",
    }
    return encode_json(body, req.format)


def decode(raw_resp: bytes, wire_format: str):
    data = response_object(raw_resp)
    check_status(data)
    audio_field = (data.get("data") or {}).get("audio") or ""
    if isinstance(audio_field, str) and audio_field.startswith(("http://", "https://")):
        return b"", audio_field, False
    if isinstance(audio_field, str) and audio_field:
        return bytes.fromhex(audio_field), "", False
    raise RuntimeError("MiniMax 未返回有效音频数据")


async def create_voice(post, cfg, req, name, sample, decode_clip):
    voice = "btts" + uuid.uuid4().hex
    upload = await post(cfg, "files/upload", fields={"purpose": "voice_clone", "file": sample})
    file_id = (upload.get("file") or {}).get("file_id")
    if not str(file_id).isdigit():
        raise ValueError("MiniMax 未返回音频文件 ID")
    result = await post(cfg, "voice_clone", body={"file_id": int(file_id), "voice_id": voice})
    sensitive = result.get("input_sensitive")
    if sensitive is True or (isinstance(sensitive, dict) and sensitive.get("type")):
        raise ValueError("音频未通过平台审核")
    return voice
