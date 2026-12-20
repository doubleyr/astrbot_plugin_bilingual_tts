"""Stateless normalization shared by imports, UI and runtime."""

from __future__ import annotations

import math
import re
import uuid
from typing import Any

from ..defaults import (
    MAX_UMO_LIST_ITEMS,
    VALID_CUSTOM_FORMATS,
    VALID_CUSTOM_PROTOCOLS,
    VALID_TENDENCY_LEVELS,
    VOICE_ADVANCED,
    VOICE_FIELDS,
)
from ..providers import codec


def clamp_int(raw: Any, default: int, lo: int, hi: int) -> int:
    if raw in (None, ""):
        return default
    try:
        val = int(raw)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, val))


def voice_fields(config):
    settings = {k: config[k] for k in VOICE_FIELDS if k in config}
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
    except (TypeError, ValueError):
        return default
    clamped = max(0.0, min(100.0, val))
    snapped = int(round(clamped / 25.0)) * 25
    return snapped if snapped in VALID_TENDENCY_LEVELS else default


def normalize_custom_tts_models(raw: Any) -> list[dict[str, Any]]:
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
        if protocol not in VALID_CUSTOM_PROTOCOLS:
            protocol = "fish_audio"
        name = str(item.get("name") or "").strip()[:80] or codec(protocol).DISPLAY_NAME
        base_url = str(item.get("base_url") or "").strip()[:500]
        api_key = str(item.get("api_key") or "").strip()[:500]
        model = str(item.get("model") or "").strip()[:120]
        voice_id = str(item.get("voice_id") or "").strip()[:200]
        fmt = str(item.get("format") or "mp3").strip().lower()
        if fmt not in VALID_CUSTOM_FORMATS:
            fmt = "mp3"
        try:
            speed = float(item.get("speed", 1.0))
            if not math.isfinite(speed):
                speed = 1.0
        except (TypeError, ValueError):
            speed = 1.0
        speed = round(max(0.25, min(2.0, speed)), 2)
        try:
            volume = float(item.get("volume", 0.0))
            if not math.isfinite(volume):
                volume = 0.0
        except (TypeError, ValueError):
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
                # 仅旧数据和临时合成请求携带这三个字段。
                **({"voice_id": voice_id} if "voice_id" in item else {}),
                **({"speed": speed} if "speed" in item else {}),
                **({"volume": volume} if "volume" in item else {}),
            }
        )
        if len(out) >= 30:
            break
    return out


def normalize_umo_list(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in raw:
        s = str(item or "").strip()
        if s and s not in seen:
            seen.add(s)
            out.append(s)
            if len(out) >= MAX_UMO_LIST_ITEMS:
                break
    return out


def normalize_qq_id_list(raw: Any, strict: bool = False) -> list[str]:
    if not isinstance(raw, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in raw:
        s = str(item if item is not None else "").strip()
        if not s:
            continue
        if not re.fullmatch(r"\d{1,20}", s):
            if strict:
                raise ValueError(f"QQ 号必须为纯数字：{s[:32]}")
            continue
        if s not in seen:
            seen.add(s)
            out.append(s)
            if len(out) > MAX_UMO_LIST_ITEMS:
                if strict:
                    raise ValueError("每份名单最多 500 位用户")
                return out[:MAX_UMO_LIST_ITEMS]
    return out
