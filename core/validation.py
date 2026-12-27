"""Stateless normalization shared by imports, UI and runtime."""

from __future__ import annotations

import math
import re
import uuid
from typing import Any

from ..defaults import (
    MAX_UMO_LIST_ITEMS,
    SAME_LANG_ALIASES,
    SAME_LANG_LABEL,
    VALID_CUSTOM_FORMATS,
    VALID_TENDENCY_LEVELS,
    VOICE_ADVANCED,
    VOICE_FIELDS,
)
from ..providers import AUDIO_PROFILES, codec, effective_profile


def clamp_int(raw: Any, default: int, lo: int, hi: int) -> int:
    if raw in (None, ""):
        return default
    try:
        val = int(raw)
    except (TypeError, ValueError, OverflowError):
        return default
    return max(lo, min(hi, val))


def legacy_percent(raw):
    """Old probabilities accepted either fractions or percentages."""
    value = float(raw)
    if not math.isfinite(value):
        raise ValueError("触发概率必须是有效数字")
    value = max(0.0, min(100.0, value))
    return round(value * 100 if value <= 1 else value)


def speech_probability(settings):
    """Preserve the exact percentage independently of the nearest smart tier."""
    if settings.get("speak_probability") not in (None, ""):
        return clamp_int(settings["speak_probability"], 50, 0, 100)
    if "trigger_probability" in settings:
        try:
            return legacy_percent(settings["trigger_probability"])
        except (TypeError, ValueError, OverflowError):
            pass
    return clamp_int(settings.get("speak_tendency"), 50, 0, 100)


def target_language(raw):
    lang = str(raw or "").strip() or "日语"
    return SAME_LANG_LABEL if lang.lower() in SAME_LANG_ALIASES else lang


def voice_fields(config):
    """Compare active turns using the same effective settings before and after a v3 save."""
    settings = {k: config[k] for k in VOICE_FIELDS if k in config}
    settings["voice_language"] = target_language(config.get("voice_language"))
    # A legacy probability can be 37% even though the nearest smart tier is 25.
    settings["speak_probability"] = speech_probability(config)
    settings["speak_tendency"] = snap_tendency(config.get("speak_tendency"))
    settings.pop("single_round_tool", None)
    advanced = config.get("advanced")
    if not isinstance(advanced, dict):
        advanced = {}
    settings["advanced"] = {k: advanced[k] for k in VOICE_ADVANCED if k in advanced}
    return settings


def snap_tendency(raw: Any, default: int = 50) -> int:
    if raw in (None, ""):
        return default
    try:
        val = float(raw)
        if not math.isfinite(val):
            return default
    except (TypeError, ValueError, OverflowError):
        return default
    clamped = max(0.0, min(100.0, val))
    snapped = round(clamped / 25.0) * 25
    return snapped if snapped in VALID_TENDENCY_LEVELS else default


_PROXY_URL_RE = re.compile(r"^https?://[^/\s]+(?::\d+)?(?:/[^\s]*)?$", re.IGNORECASE)


def normalize_proxy_url(raw: Any) -> str:
    val = str(raw or "").strip()[:300]
    if not val:
        return ""
    if not _PROXY_URL_RE.fullmatch(val):
        return ""
    return val


def normalize_custom_tts_models(raw: Any, *, preserve_unknown=False) -> list[dict[str, Any]]:
    """Unknown protocols may be displayed for repair, never borrowed for another provider."""
    if not isinstance(raw, list):
        return []
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        mid = str(item.get("id") or "").strip()[:64] or uuid.uuid4().hex[:10]
        if mid in seen_ids:
            mid = uuid.uuid4().hex[:10]
        seen_ids.add(mid)
        protocol = str(item.get("protocol") or "fish_audio").strip().lower()
        if protocol == "nimo":
            protocol = "mimo"
        if protocol not in AUDIO_PROFILES and not preserve_unknown:
            continue
        name = str(item.get("name") or "").strip()[:80]
        if not name:
            name = codec(protocol).DISPLAY_NAME if protocol in AUDIO_PROFILES else "待重新选择协议"
        base_url = str(item.get("base_url") or "").strip()[:500]
        api_key = str(item.get("api_key") or "").strip()[:500]
        proxy = normalize_proxy_url(item.get("proxy"))
        model = str(item.get("model") or "").strip()[:120]
        voice_id = str(item.get("voice_id") or "").strip()[:200]
        default_format = effective_profile(protocol, model).get("formats", ["mp3"])[0]
        fmt = str(item.get("format") or default_format).strip().lower()
        if fmt not in VALID_CUSTOM_FORMATS:
            fmt = default_format
        try:
            speed = float(item.get("speed", 1.0))
            if not math.isfinite(speed):
                speed = 1.0
        except (TypeError, ValueError, OverflowError):
            speed = 1.0
        speed = round(max(0.25, min(2.0, speed)), 2)
        try:
            volume = float(item.get("volume", 0.0))
            if not math.isfinite(volume):
                volume = 0.0
        except (TypeError, ValueError, OverflowError):
            volume = 0.0
        volume = round(max(-20.0, min(20.0, volume)), 1)
        out.append(
            {
                "id": mid,
                "name": name,
                "protocol": protocol,
                "base_url": base_url,
                "api_key": api_key,
                "model": model,
                "format": fmt,
                **({"proxy": proxy} if proxy else {}),
                # 仅旧数据和临时合成请求携带这三个字段。
                **({"voice_id": voice_id} if "voice_id" in item else {}),
                **({"speed": speed} if "speed" in item else {}),
                **({"volume": volume} if "volume" in item else {}),
            }
        )
        if len(out) >= 30:
            break
    return out


_USER_ID_RE = re.compile(r"^[^\s\x00-\x1f\x7f]{1,128}$")


def valid_user_target(item):
    if not isinstance(item, str):
        return False
    value = item.strip()
    if value.startswith("@") and "/" in value:
        instance, uid = value[1:].split("/", 1)
        return bool(re.fullmatch(r"(?:[A-Za-z0-9_.~-]|%[0-9A-F]{2}){1,1024}", instance)
                    and _USER_ID_RE.fullmatch(uid))
    return bool(_USER_ID_RE.fullmatch(value))


def normalize_user_id_list(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        raise ValueError("发言人目标格式错误")
    users = []
    for item in raw:
        if not valid_user_target(item):
            raise ValueError("用户 ID 不能包含空白字符且长度应为 1 至 128 位")
        users.append(item.strip())
    users = list(dict.fromkeys(users))
    if len(users) > MAX_UMO_LIST_ITEMS:
        raise ValueError("每个方案最多选择 500 位用户")
    return users


# Backward-compatible alias for existing callers and tests.
normalize_qq_id_list = normalize_user_id_list
