"""A connection test can only query a catalog. Only an explicit audition may synthesize."""

from __future__ import annotations

import json
import re
from urllib.parse import urlsplit

from ..providers import endpoint, minimax
from .voice_discovery import EDGE_VOICES_URL


def preview_required(reason):
    return {
        "ok": False, "scope": "preview_required", "models": [],
        "detail": f"{reason}。未验证语音合成，请选用声音后主动试听，可能产生费用。",
    }


def catalog_request(cfg):
    """Build a read-only request from the service, never from the audition payload."""
    protocol, key = cfg["protocol"], cfg.get("api_key")
    headers = {"Accept": "application/json"}
    if protocol == "edge_tts":
        return EDGE_VOICES_URL, headers, None

    address = endpoint(cfg["base_url"], protocol)
    parsed = urlsplit(address)
    if not parsed.hostname:
        raise ValueError("请检查语音服务地址")
    # A gateway with query parameters or a fragment may route to the original
    # synthesis path regardless of the suffix. Never probe that path.
    if parsed.query or parsed.fragment:
        return None
    if protocol == "minimax":
        # get_voice is a read-only POST. Its body only contains the voice type.
        return minimax.ping_params(cfg)
    if protocol in ("openai", "mimo", "stepfun", "deepseek"):
        url = address.rsplit("/", 2)[0] + "/models"
        if key:
            headers["Authorization"] = "Bearer " + key
            if protocol == "mimo":
                headers["api-key"] = key
    elif protocol == "elevenlabs":
        url = address.removesuffix("/text-to-speech") + "/models"
        if key:
            headers["xi-api-key"] = key
    elif protocol == "gemini":
        if ":generateContent" in address and "/models/" not in parsed.path:
            return None
        url = address.rsplit("/models/", 1)[0] + "/models" if ":generateContent" in address else address
        if key:
            headers["x-goog-api-key"] = key
    elif protocol == "azure":
        url = address.removesuffix("/cognitiveservices/v1") + "/cognitiveservices/voices/list"
        if key:
            headers["Ocp-Apim-Subscription-Key"] = key
    elif protocol == "fish_audio":
        url = address.removesuffix("/v1/tts") + "/model?self=true&page_size=1"
        if key:
            headers["Authorization"] = "Bearer " + key
    else:
        return None
    return url, headers, None


def _models(rows, cfg):
    key = cfg.get("api_key")
    names = {}
    for row in rows:
        if isinstance(row, dict):
            row = row.get("id") or row.get("model_id") or row.get("name")
        if not isinstance(row, str):
            continue
        name = row.strip().removeprefix("models/")
        if not 0 < len(name) <= 120 or not name.isprintable():
            continue
        if key and (name in (key, "Bearer " + key) or (len(key) >= 6 and key in name)):
            continue
        names[name] = None
    if rows and not names:
        raise ValueError("目录没有有效的模型标识，请检查接口地址和协议")
    # These directories also include unrelated chat models.
    if cfg["protocol"] in ("gemini", "deepseek"):
        return sorted((name for name in names if "tts" in name.lower()), key=str.lower)[:500]
    return sorted(
        names, key=lambda n: (not re.search(r"tts|speech|voice|cosy|audio|eleven", n, re.I), n.lower())
    )[:500]


def catalog_result(cfg, raw):
    """Report only what the endpoint proved, without disclosing raw provider output."""
    try:
        data = json.loads(raw)
    except (ValueError, RecursionError):
        raise ValueError("服务未返回有效目录，请检查接口地址和协议") from None
    protocol = cfg["protocol"]
    if isinstance(data, dict) and data.get("error"):
        raise ValueError("服务拒绝查询目录，请检查密钥和目录访问权限")
    models = []
    scope = "voices"
    if protocol == "minimax":
        if not isinstance(data, dict) or any(
            data.get(k) is not None and not isinstance(data[k], list) for k in ("system_voice", "voice_cloning")
        ):
            raise ValueError("MiniMax 未返回有效音色目录")
        detail = minimax.ping_result(data)["detail"]
    elif protocol in ("edge_tts", "azure"):
        if not isinstance(data, list) or not any(
            isinstance(row, dict) and isinstance(row.get("ShortName"), str) and row["ShortName"].strip()
            for row in data
        ):
            raise ValueError("服务未返回有效音色目录")
        detail = "已读取音色目录"
    elif protocol == "fish_audio":
        if not isinstance(data, dict) or not isinstance(data.get("items"), list):
            raise ValueError("Fish Audio 未返回有效音色目录")
        detail = "已读取账号音色目录"
    else:
        rows = data.get("data", data.get("models")) if isinstance(data, dict) else data
        if not isinstance(rows, list):
            raise ValueError("服务未返回有效模型目录，请检查接口地址和协议")
        scope = "models"
        models = _models(rows, cfg)
        detail = f"已读取模型目录，列出 {len(models)} 个模型" if models else "已读取模型目录，未找到可列出的模型"
    return {
        "ok": True, "scope": scope, "models": models,
        "detail": detail + "。尚未验证语音合成，请选用声音后试听，可能产生费用。",
    }
