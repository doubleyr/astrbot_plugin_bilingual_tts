"""Speech format and wire protocol for minimax."""

from __future__ import annotations

import json
import uuid
from typing import Any

from ..defaults import PLUGIN_VERSION
from .common import Encoded, SpeechInput, encode_json, response_object

BASE_URL = "https://api.minimaxi.com/v1"
PATH = "/t2a_v2"
DISPLAY_NAME = "MiniMax T2A v2"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = True


def supports_sample(model: str) -> bool:
    return False


MINIMAX_EMOTIONS = frozenset({"happy", "sad", "angry", "fearful", "disgusted", "surprised", "calm"})
MINIMAX_EMOTION_ALIAS = {
    "joyful": "happy",
    "cheerful": "happy",
    "excited": "happy",
    "playful": "happy",
    "开心": "happy",
    "高兴": "happy",
    "兴奋": "happy",
    "俏皮": "happy",
    "难过": "sad",
    "悲伤": "sad",
    "低落": "sad",
    "委屈": "sad",
    "生气": "angry",
    "愤怒": "angry",
    "不满": "angry",
    "害怕": "fearful",
    "紧张": "fearful",
    "恐惧": "fearful",
    "厌恶": "disgusted",
    "嫌弃": "disgusted",
    "惊讶": "surprised",
    "吃惊": "surprised",
    "平静": "calm",
    "温柔": "calm",
    "gentle": "calm",
    "soft": "calm",
    "neutral": "calm",
}


def map_emotion(emotion: str) -> str:
    emo = str(emotion or "").strip().lower()
    if not emo:
        return ""
    if emo in MINIMAX_EMOTIONS:
        return emo
    if emo in MINIMAX_EMOTION_ALIAS:
        return MINIMAX_EMOTION_ALIAS[emo]
    for token, mapped in MINIMAX_EMOTION_ALIAS.items():
        if token in emo:
            return mapped
    return ""


def ping_params(model_cfg: dict[str, Any]) -> tuple[str, dict[str, str], bytes]:
    base = str(model_cfg.get("base_url") or "https://api.minimaxi.com/v1").strip().rstrip("/")
    if "://" not in base:
        base = f"https://{base}"
    if not base.lower().startswith(("http://", "https://")):
        raise ValueError("MiniMax 接口地址仅支持 http:// 或 https://")
    if base.endswith("/t2a_v2"):
        probe_url = base[: -len("/t2a_v2")] + "/get_voice"
    elif base.endswith("/v1"):
        probe_url = f"{base}/get_voice"
    else:
        probe_url = f"{base}/v1/get_voice"
    api_key = str(model_cfg.get("api_key") or "").strip()
    if not api_key:
        raise ValueError("MiniMax 需要填写 API Key")
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
        "User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}",
    }
    payload = json.dumps({"voice_type": "all"}).encode("utf-8")
    return probe_url, headers, payload


def check_status(data: dict, *, required=False):
    info = data.get("base_resp") or {}
    status = info.get("status_code") if isinstance(info, dict) else None
    if status is None and not required and isinstance(info, dict):
        return
    if type(status) is not int:
        raise ValueError("MiniMax 未返回有效状态码，请检查服务商后台")
    if status:
        raise ValueError(f"MiniMax 请求失败（状态码 {status}），请检查服务权限和参数")


def ping_result(data: dict[str, Any]) -> dict[str, Any]:
    check_status(data, required=True)
    sys_cnt = len(data.get("system_voice") or [])
    clone_cnt = len(data.get("voice_cloning") or [])
    return {"detail": f"可用音色：系统 {sys_cnt} 个 / 克隆 {clone_cnt} 个"}


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    text = req.text
    volume = req.volume
    speed = req.speed
    emo = req.emotion
    voice_id = req.voice
    model_name = req.model
    fmt = req.format
    out_ext = fmt
    mm_fmt = fmt if fmt in ("mp3", "wav", "flac") else "mp3"
    out_ext = mm_fmt
    mm_speed = round(max(0.5, min(2.0, speed)), 2)
    # 物理分贝换算：dB (-20..20) -> 线性倍率 (0.1..10.0)
    mm_vol = round(max(0.1, min(10.0, 10.0 ** (volume / 20.0))), 2)
    voice_setting: dict[str, Any] = {
        "voice_id": voice_id or "female-shaonv",
        "speed": mm_speed,
        "vol": mm_vol,
        "pitch": req.pitch,
    }
    mm_emo = map_emotion(emo)
    if mm_emo:
        voice_setting["emotion"] = mm_emo
    audio_setting: dict[str, Any] = {
        "format": mm_fmt,
        "sample_rate": req.sample_rate or 32000,
        "channel": 1,
    }
    if mm_fmt == "mp3":
        audio_setting["bitrate"] = 128000
    body = {
        "model": model_name or "speech-2.8-hd",
        "text": text,
        "stream": False,
        "voice_setting": voice_setting,
        "audio_setting": audio_setting,
        "language_boost": "auto",
        "output_format": "hex",
    }
    return encode_json(body, out_ext)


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
