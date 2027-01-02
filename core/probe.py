"""Test connectivity with a directory lookup or a credential-free HEAD request."""

from __future__ import annotations

import json
import re
from typing import NamedTuple
from urllib.parse import urlsplit

from ..providers import endpoint, minimax, openai
from .voice_discovery import EDGE_VOICES_URL


class ProbeRequest(NamedTuple):
    url: str
    headers: dict[str, str]
    data: bytes | None = None
    no_catalog: str = ""


def reachable(reason):
    return {
        "ok": True, "scope": "reachable", "models": [],
        "detail": f"连接成功，未获取目录。{reason}。",
    }


def catalog_error(status, protocol):
    if 300 <= status < 400:
        reason = "服务要求跳转，请填写最终接口地址"
    elif status in (401, 403):
        reason = "音色目录访问受限" if protocol == "edge_tts" else "请检查密钥和目录访问权限"
    elif status in (404, 405, 501):
        reason = "目录接口不可用，请检查地址"
    elif status == 429:
        reason = "请求受限，请稍后再试"
    elif status >= 500:
        reason = "服务异常，请稍后再试"
    else:
        reason = "目录查询失败，请检查地址和协议"
    return reachable(f"{reason}（HTTP {status}）")


def probe_request(cfg):
    """Choose one request. Never send text, recordings or a synthesis payload."""
    protocol, key = cfg["protocol"], cfg.get("api_key")
    headers = {"Accept": "application/json"}
    if protocol == "edge_tts":
        return ProbeRequest(EDGE_VOICES_URL, headers)

    address = endpoint(cfg["base_url"], protocol)
    parsed = urlsplit(address)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("请检查语音服务地址")

    # A custom path or query can route to synthesis. Test only the origin
    # without URL credentials, service keys, query parameters or redirects.
    def head(reason):
        origin = f"{parsed.scheme}://{parsed.netloc.rsplit('@', 1)[-1]}/"
        return ProbeRequest(origin, {}, no_catalog=reason)

    if parsed.query or parsed.fragment:
        return head("当前地址不支持查询目录")
    if protocol == "minimax":
        if not key:
            return head("查询 MiniMax 音色需要填写密钥")
        # get_voice is a read-only POST. Its body only contains the voice type.
        url, headers = minimax.voice_catalog(address, key)
        return ProbeRequest(url, headers, b'{"voice_type": "all"}')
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
            return head("当前地址不支持查询目录")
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
        return head("当前服务不支持查询目录")
    return ProbeRequest(url, headers)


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
    if cfg["protocol"] == "openai":
        names = [name for name in names if not openai.RETIRED_MODEL.fullmatch(name)]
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
    detail = ""
    if protocol == "minimax":
        if not isinstance(data, dict) or any(
            data.get(k) is not None and not isinstance(data[k], list) for k in ("system_voice", "voice_cloning")
        ):
            raise ValueError("MiniMax 未返回有效音色目录")
        minimax.check_status(data, required=True)
        system = len(data.get("system_voice") or [])
        cloned = len(data.get("voice_cloning") or [])
        if not system and not cloned:
            return reachable("未找到可用音色")
        detail = f"可用音色：系统 {system} 个 / 克隆 {cloned} 个"
    elif protocol in ("edge_tts", "azure"):
        if data == []:
            return reachable("未找到可用音色")
        if not isinstance(data, list) or not any(
            isinstance(row, dict) and isinstance(row.get("ShortName"), str) and row["ShortName"].strip()
            for row in data
        ):
            raise ValueError("服务未返回有效音色目录")
    elif protocol == "fish_audio":
        if not isinstance(data, dict) or not isinstance(data.get("items"), list):
            raise ValueError("Fish Audio 未返回有效音色目录")
        if not data["items"]:
            return reachable("未找到可用音色")
    else:
        rows = data.get("data", data.get("models")) if isinstance(data, dict) else data
        if not isinstance(rows, list):
            raise ValueError("服务未返回有效模型目录，请检查接口地址和协议")
        scope = "models"
        models = _models(rows, cfg)
        if not models:
            return reachable("未找到可列出的语音模型")
    return {
        "ok": True, "scope": scope, "models": models,
        "detail": "连接成功，已获取目录。" + detail,
    }
