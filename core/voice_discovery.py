"""Online voice catalog discovery, ElevenLabs shared-voice adoption, and safe sample preview proxy."""

from __future__ import annotations

import asyncio
import base64
import ipaddress
import json
import re
import socket
import urllib.parse
from typing import Any

import aiohttp

from ..defaults import AUDIO_MIME_MAP, PLUGIN_VERSION
from ..providers import elevenlabs, endpoint, fish_audio, gemini, minimax
from ..providers.common import compressed_audio_format, wav_has_frames
from .http import SendCheck, Transport
from .validation import clamp_int, normalize_proxy_url

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,120}$")
_FISH_HEX_ID_RE = re.compile(r"^[0-9a-fA-F]{32}$")
_MAX_DISCOVERY_BYTES = 4 * 1024 * 1024
_MAX_SAMPLE_BYTES = 4 * 1024 * 1024
EDGE_VOICES_URL = (
    "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list"
    "?trustedclienttoken=6A5AA1D4EAFF4E9FB37E23D68491D6F4"
)

_PREVIEW_ALLOWED_SUFFIXES: dict[str, tuple[str, ...]] = {
    "fish_audio": (
        "fish.audio",
        "r2.dev",
        "cloudflarestorage.com",
        "storage.googleapis.com",
        "cloudfront.net",
        "amazonaws.com",
    ),
    "elevenlabs": (
        "elevenlabs.io",
        "storage.googleapis.com",
        "cloudfront.net",
        "amazonaws.com",
    ),
}

_GENDER_ZH = {
    "female": "女",
    "male": "男",
    "neutral": "中性",
    "non-binary": "中性",
}


def _clean_base_url(raw: str, default: str) -> str:
    url = (raw or "").strip().rstrip("/") or default
    if "://" not in url:
        url = "https://" + url
    if not url.lower().startswith(("http://", "https://")):
        raise ValueError("语音服务接口地址仅支持 http:// 或 https://")
    return url


def _fish_root(base_url: str) -> str:
    url = _clean_base_url(base_url, fish_audio.BASE_URL)
    for suffix in ("/v1/tts", "/v1"):
        if url.endswith(suffix):
            return url[: -len(suffix)]
    return url


def _elevenlabs_root(base_url: str) -> str:
    url = _clean_base_url(base_url, elevenlabs.BASE_URL)
    for suffix in ("/v1/text-to-speech", "/text-to-speech", "/v1", "/v2"):
        if url.endswith(suffix):
            url = url[: -len(suffix)]
    return url


def _gemini_root(base_url: str) -> str:
    url = _clean_base_url(base_url, gemini.BASE_URL)
    if ":generateContent" in url:
        url = url.split(":generateContent", 1)[0]
    for suffix in ("/v1beta/models", "/v1/models", "/v1beta", "/v1"):
        if url.endswith(suffix):
            url = url[: -len(suffix)]
            break
    return url


def _gender_label(raw: Any) -> str:
    key = str(raw or "").strip().lower()
    return _GENDER_ZH.get(key, "")


def _languages(*fields: Any) -> list[str]:
    """Keep full language metadata separate from the abbreviated display text."""
    codes = {}
    for field in fields:
        values = field if isinstance(field, list) else (field,)
        for value in values:
            if isinstance(value, str) and (code := value.strip()):
                codes.setdefault(code.lower().replace("_", "-"), code)
    return list(codes.values())


def _detect_audio_mime(raw: bytes) -> str:
    # A successful CDN response can carry a valid media type but no audio.
    if raw.startswith(b"RIFF") and raw[8:12] == b"WAVE":
        return "audio/wav" if wav_has_frames(raw) else ""
    return AUDIO_MIME_MAP.get("." + compressed_audio_format(raw), "")


def _host_matches_suffix(host: str, suffixes: tuple[str, ...]) -> bool:
    h = host.strip().lower().rstrip(".")
    for s in suffixes:
        s = s.strip().lower().rstrip(".")
        if h == s or h.endswith("." + s):
            return True
    return False


def _preview_base_host(base_url: str) -> str:
    try:
        return (urllib.parse.urlsplit(_clean_base_url(base_url, "")).hostname or "").rstrip(".")
    except ValueError:
        return ""


def _validate_preview_url(url: str, protocol: str, base_url: str) -> str:
    raw = str(url or "").strip()
    # A relay can percent-encode a complete, signed sample URL in its query.
    if not raw or len(raw) > 8192:
        raise ValueError("试听链接无效")
    parsed = urllib.parse.urlsplit(raw)
    if parsed.scheme.lower() != "https" or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("仅支持安全的 HTTPS 试听链接")
    host = parsed.hostname.lower().rstrip(".")
    allowed = list(_PREVIEW_ALLOWED_SUFFIXES.get(protocol, ()))
    relay = _preview_base_host(base_url)
    if relay:
        allowed.append(relay)
    if len(raw) > 2048 and not (host == relay and parsed.path.endswith("/__tts_sample")):
        raise ValueError("试听链接无效")
    if not _host_matches_suffix(host, tuple(allowed)):
        raise ValueError("试听音频域名不在该服务商允许范围内")
    return raw


def _preview_timeout(target: urllib.parse.SplitResult, protocol: str, base_url: str) -> str:
    # Report the last hop, never a private hostname, object key or signed query.
    host = (target.hostname or "").rstrip(".")
    if host and host == _preview_base_host(base_url):
        if target.path.endswith("/__tts_sample"):
            return "请求中转的样音接口超时。请检查服务器到中转、中转到样音存储的连接。"
        return "下载 API 同域样音超时。请检查服务器到服务商的连接。"
    for suffix in _PREVIEW_ALLOWED_SUFFIXES.get(protocol, ()):
        if _host_matches_suffix(host, (suffix,)):
            return f"下载外部样音（{suffix}）超时。请检查网络或代理。若使用中转，请确认支持样音并重新搜索。"
    return "下载外部样音超时。请检查服务器网络或代理设置。"


async def _ensure_public_host(host: str) -> None:
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        loop = asyncio.get_running_loop()
        try:
            infos = await asyncio.wait_for(
                loop.getaddrinfo(host, None, type=socket.SOCK_STREAM),
                timeout=5.0,
            )
        except Exception:
            raise ValueError("无法解析试听音频地址") from None
        ips = []
        for info in infos:
            addr = info[4][0]
            try:
                ips.append(ipaddress.ip_address(addr.split("%", 1)[0]))
            except ValueError:
                continue
        if not ips:
            raise ValueError("无法解析试听音频地址")
        for ip in ips:
            if not ip.is_global:
                raise ValueError("已拦截非公网试听地址")
        return
    if not ip.is_global:
        raise ValueError("已拦截非公网试听地址")


def _safe_preview_href(raw: Any, protocol: str, base_url: str) -> str:
    if not isinstance(raw, str) or not raw.strip():
        return ""
    try:
        return _validate_preview_url(raw, protocol, base_url)
    except ValueError:
        return ""


def _parse_fish_item(item: dict[str, Any], base_url: str) -> dict[str, Any] | None:
    vid = str(item.get("_id") or item.get("id") or "").strip()
    if not vid:
        return None
    title = str(item.get("title") or vid).strip()
    langs = _languages(item.get("languages"))
    tags = [str(x).strip() for x in (item.get("tags") or []) if str(x).strip()]
    desc = str(item.get("description") or "").strip()
    samples = item.get("samples") if isinstance(item.get("samples"), list) else []
    preview = ""
    for smp in samples:
        if isinstance(smp, dict) and smp.get("audio"):
            preview = _safe_preview_href(smp.get("audio"), "fish_audio", base_url)
            if preview:
                break
    tag = langs[0].upper() if langs else (tags[0] if tags else "社区")
    meta_parts = []
    if langs:
        meta_parts.append("/".join(langs[:4]))
    if tags:
        meta_parts.append(" · ".join(tags[:4]))
    if desc:
        meta_parts.append(desc[:140])
    return {
        "voice": vid,
        "name": title[:80],
        "tag": tag[:16],
        "language": ", ".join(langs),
        "gender": "",
        "desc": " · ".join(meta_parts)[:220],
        "preview_url": preview,
    }


def _parse_elevenlabs_voice(
    item: dict[str, Any], base_url: str, *, account: bool, model: str
) -> dict[str, Any] | None:
    vid = str(item.get("voice_id") or "").strip()
    if not vid:
        return None
    labels = item.get("labels") if account else item
    if not isinstance(labels, dict):
        labels = {}
    fields = [labels.get("language")]
    if not account:
        fields.append(item.get("locale"))
    # A voice can have different verified languages on different models.
    verified = item.get("verified_languages")
    if isinstance(verified, list):
        for entry in verified:
            if isinstance(entry, dict) and entry.get("model_id") == model:
                fields.extend((entry.get("language"), entry.get("locale")))
    langs = _languages(fields)
    if account:
        category = str(item.get("category") or "").strip()
        tags = {"premade": "官方", "cloned": "克隆", "generated": "设计", "professional": "专业"}
        tag = tags.get(category.lower(), category or "账号")
        use_case = str(labels.get("use_case") or labels.get("use case") or "").strip()
        detail = ", ".join(langs[:4])
    else:
        use_case = str(item.get("use_case") or "").strip()
        tag = langs[0].upper() if langs else (use_case or "社区")
        detail = str(item.get("descriptive") or "").strip()

    gender = _gender_label(labels.get("gender"))
    age = str(labels.get("age") or "").strip()
    accent = str(labels.get("accent") or "").strip()
    desc = str(item.get("description") or "").strip()[:140]
    info = (gender, age, accent, use_case, detail, desc)
    voice = {
        "voice": vid,
        "name": str(item.get("name") or vid).strip()[:80],
        "tag": tag[:16],
        "language": ", ".join(langs),
        "gender": gender,
        "desc": " · ".join(p for p in info if p)[:220],
        "preview_url": _safe_preview_href(item.get("preview_url"), "elevenlabs", base_url),
    }
    if not account:
        owner = str(item.get("public_owner_id") or "").strip()
        voice["public_owner_id"] = owner
        voice["can_add"] = bool(_ID_RE.fullmatch(owner) and _ID_RE.fullmatch(vid))
    return voice


def _parse_gemini_voice(item: dict[str, Any]) -> dict[str, Any] | None:
    raw_id = (
        item.get("voice")
        or item.get("voiceId")
        or item.get("voice_id")
        or item.get("name")
        or item.get("id")
        or ""
    )
    vid = str(raw_id).strip().removeprefix("voices/")
    if not vid:
        return None
    display = str(item.get("displayName") or item.get("display_name") or vid).strip()
    gender = _gender_label(item.get("gender"))
    langs = _languages(
        item.get("language_code"), item.get("languageCode"), item.get("language_codes"), item.get("languageCodes")
    )
    persona = item.get("persona") or item.get("personas") or ""
    if isinstance(persona, list):
        persona = ", ".join(str(x).strip() for x in persona[:3] if str(x).strip())
    else:
        persona = str(persona).strip()
    pitch = str(item.get("pitch") or "").strip()
    desc = str(item.get("description") or "").strip()
    tag = langs[0] if langs else (persona or ("自定义" if vid.startswith("voice_") else "扩展"))
    info = [p for p in (gender, ", ".join(langs[:4]), persona, pitch) if p]
    if desc:
        info.append(desc[:140])
    return {
        "voice": vid,
        "name": display[:80],
        "tag": tag[:16],
        "language": ", ".join(langs),
        "gender": gender,
        "desc": " · ".join(info)[:220],
        "preview_url": "",
    }


def _parse_minimax_items(data: dict[str, Any], scope: str) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    groups = [
        ("voice_cloning", "云端克隆", "cloning"),
        ("voice_generation", "音色设计", "cloning"),
        ("system_voice", "系统音色", "system"),
    ]
    for field, badge, group_key in groups:
        if scope == "system" and group_key != "system":
            continue
        if scope == "cloning" and group_key != "cloning":
            continue
        rows = data.get(field)
        if not isinstance(rows, list):
            continue
        for row in rows:
            if not isinstance(row, dict):
                continue
            vid = str(row.get("voice_id") or "").strip()
            if not vid or vid in seen:
                continue
            seen.add(vid)
            vname = str(row.get("voice_name") or "").strip() or vid
            desc_raw = row.get("description")
            if isinstance(desc_raw, list):
                desc = " · ".join(str(x).strip() for x in desc_raw if str(x).strip())
            else:
                desc = str(desc_raw or "").strip()
            items.append(
                {
                    "voice": vid,
                    "voice_type": field,
                    "name": vname[:80],
                    "tag": badge,
                    "language": "",
                    "gender": "",
                    "desc": desc[:220],
                    "preview_url": "",
                }
            )
    return items


def _parse_edge_items(raw_list: list[dict[str, Any]]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in raw_list:
        if not isinstance(row, dict):
            continue
        vid = str(row.get("ShortName") or "").strip()
        if not vid or vid in seen:
            continue
        seen.add(vid)
        locale = row["Locale"].strip() if isinstance(row.get("Locale"), str) else ""
        gender = _gender_label(row.get("Gender"))
        friendly = str(row.get("FriendlyName") or "").strip()
        short_label = friendly.removeprefix("Microsoft ").split(" Online", 1)[0].strip() or vid
        vtag = row.get("VoiceTag") if isinstance(row.get("VoiceTag"), dict) else {}
        cats = [str(x).strip() for x in (vtag.get("ContentCategories") or []) if str(x).strip()]
        pers = [str(x).strip() for x in (vtag.get("VoicePersonalities") or []) if str(x).strip()]
        info = [p for p in (gender, locale, ", ".join(pers[:3]), ", ".join(cats[:3])) if p]
        tag = locale.split("-", 1)[0].upper() if locale else "Edge"
        if locale.lower().startswith("zh"):
            tag = "中文"
        elif locale.lower().startswith("ja"):
            tag = "日语"
        elif locale.lower().startswith("ko"):
            tag = "韩语"
        elif locale.lower().startswith("en"):
            tag = "英语"
        items.append(
            {
                "voice": vid,
                "name": short_label[:80],
                "tag": tag[:16],
                "language": locale,
                "gender": gender,
                "desc": " · ".join(info)[:220],
                "preview_url": "",
            }
        )
    items.sort(
        key=lambda x: (
            0 if x["language"].lower().startswith("zh") else
            1 if x["language"].lower().startswith("ja") else
            2 if x["language"].lower().startswith("en") else
            3 if x["language"].lower().startswith("ko") else 4,
            x["language"],
            x["voice"],
        )
    )
    return items


class VoiceDiscovery:
    def __init__(self, *, http: Transport):
        self.http = http

    async def _request_json(
        self,
        method: str,
        url: str,
        *,
        headers: dict[str, str],
        params: list[tuple[str, str]] | None = None,
        json_body: dict[str, Any] | None = None,
        proxy: str | None = None,
        timeout_sec: float = 20.0,
        before_send: SendCheck | None = None,
    ) -> Any:
        session = self.http.get_http_session()
        kwargs: dict[str, Any] = {
            "headers": {"Accept": "application/json", "User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}", **headers},
            "timeout": aiohttp.ClientTimeout(total=timeout_sec),
            "allow_redirects": False,
            "proxy": proxy,
        }
        if before_send:
            kwargs["trace_request_ctx"] = before_send
        if params:
            kwargs["params"] = params
        if json_body is not None:
            kwargs["json"] = json_body
        try:
            async with session.request(method, url, **kwargs) as resp:
                if resp.status == 401 or resp.status == 403:
                    raise ValueError(f"鉴权失败（HTTP {resp.status}），请检查 API Key 或账号权限")
                if resp.status == 404:
                    raise ValueError("未找到匹配的音色或接口不支持（HTTP 404）")
                if resp.status == 429:
                    raise ValueError("请求过于频繁（HTTP 429），请稍后再试")
                if not 200 <= resp.status < 300:
                    raise ValueError(f"在线查询失败（HTTP {resp.status}），请检查网络、代理或转发白名单")
                raw = await self.http.read_aiohttp_bytes_limited(resp, _MAX_DISCOVERY_BYTES)
        except aiohttp.InvalidURL:
            raise ValueError("在线查询地址无效，请检查连接设置") from None
        except ValueError:
            raise
        except asyncio.TimeoutError:
            raise ValueError("在线查询超时，请检查网络连接或代理设置") from None
        except Exception as exc:
            raise ValueError(f"在线查询网络异常（{type(exc).__name__}），请检查连接或代理") from None
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            raise ValueError("服务商未返回有效的 JSON 数据") from None

    async def discover(self, cfg: dict[str, Any], req: dict[str, Any]) -> dict[str, Any]:
        proto = str(cfg.get("protocol") or "")
        if proto == "fish_audio":
            return await self._discover_fish(cfg, req)
        if proto == "elevenlabs":
            return await self._discover_elevenlabs(cfg, req)
        if proto == "gemini":
            return await self._discover_gemini(cfg, req)
        if proto == "minimax":
            return await self._discover_minimax(cfg, req)
        if proto == "edge_tts":
            return await self._discover_edge(cfg)
        raise ValueError("当前语音服务暂不支持在线音色搜索")

    async def _discover_fish(self, cfg: dict[str, Any], req: dict[str, Any]) -> dict[str, Any]:
        api_key = str(cfg.get("api_key") or "").strip()
        if not api_key:
            raise ValueError("Fish Audio 在线搜索需要先保存有效的 API Key")
        root = _fish_root(cfg.get("base_url") or "")
        proxy = normalize_proxy_url(cfg.get("proxy")) or None
        headers = {"Authorization": f"Bearer {api_key}"}

        query = str(req.get("query") or "").strip()[:100]
        scope = str(req.get("scope") or "public").strip().lower()
        language = str(req.get("language") or "").strip()[:32]
        sort_by = str(req.get("sort") or "score").strip().lower()
        if sort_by not in ("score", "task_count", "created_at"):
            sort_by = "score"
        page = clamp_int(req.get("page"), 1, 1, 200)
        page_size = clamp_int(req.get("page_size") or 20, 20, 1, 50)

        # Direct ID lookup if requested or query is a 32-char Fish reference_id hex.
        if scope == "lookup" or (query and _FISH_HEX_ID_RE.fullmatch(query)):
            if not _ID_RE.fullmatch(query):
                raise ValueError("请输入有效的 Fish Audio 音色 ID（32 位字母数字）")
            data = await self._request_json(
                "GET",
                f"{root}/model/{urllib.parse.quote(query, safe='')}",
                headers=headers,
                proxy=proxy,
            )
            parsed = _parse_fish_item(data, cfg.get("base_url") or "") if isinstance(data, dict) else None
            return {"items": [parsed] if parsed else [], "has_more": False}

        params: list[tuple[str, str]] = [
            ("sort_by", sort_by),
            ("page_size", str(page_size)),
            ("page_number", str(page)),
        ]
        if query:
            params.append(("title", query))
        if scope == "self":
            params.append(("self", "true"))
        elif scope == "licensed":
            params.append(("licensed", "true"))
        if language:
            for lang in re.split(r"[,，\s]+", language):
                if lang.strip():
                    params.append(("language", lang.strip()))

        data = await self._request_json("GET", f"{root}/model", headers=headers, params=params, proxy=proxy)
        if not isinstance(data, dict):
            raise ValueError("Fish Audio 响应格式异常")
        raw_items = data.get("items") if isinstance(data.get("items"), list) else []
        items = [
            voice for row in raw_items
            if isinstance(row, dict) and (voice := _parse_fish_item(row, cfg.get("base_url") or ""))
        ]
        has_more = bool(data.get("has_more", len(raw_items) >= page_size))
        return {"items": items, "has_more": has_more, "next_page": page + 1 if has_more else None}

    async def _discover_elevenlabs(self, cfg: dict[str, Any], req: dict[str, Any]) -> dict[str, Any]:
        api_key = str(cfg.get("api_key") or "").strip()
        if not api_key:
            raise ValueError("ElevenLabs 在线搜索需要先保存有效的 xi-api-key")
        root = _elevenlabs_root(cfg.get("base_url") or "")
        proxy = normalize_proxy_url(cfg.get("proxy")) or None
        headers = {"xi-api-key": api_key}

        query = str(req.get("query") or "").strip()[:100]
        scope = str(req.get("scope") or "shared").strip().lower()
        language = str(req.get("language") or "").strip()[:16]
        gender = str(req.get("gender") or "").strip().lower()
        if gender not in ("female", "male", "neutral"):
            gender = ""
        page_size = clamp_int(req.get("page_size") or 20, 20, 1, 50)
        params = [("page_size", str(page_size))]
        account = scope == "account"
        if account:
            path = "/v2/voices"
            params.append(("include_total_count", "false"))
            token = str(req.get("page_token") or "").strip()[:512]
            if token:
                params.append(("next_page_token", token))
        else:
            path = "/v1/shared-voices"
            page = clamp_int(req.get("page"), 0, 0, 200)
            sort = str(req.get("sort") or "trending").strip()
            if sort not in ("trending", "usage_character_count_1y", "created_date", "cloned_by_count"):
                sort = "trending"
            params.extend([("page", str(page)), ("sort", sort)])
            if scope == "featured":
                params.append(("featured", "true"))
        if query:
            params.append(("search", query))
        if language:
            params.append(("language", language))
        if gender:
            params.append(("gender", gender))

        data = await self._request_json("GET", root + path, headers=headers, params=params, proxy=proxy)
        if not isinstance(data, dict):
            raise ValueError("ElevenLabs 响应格式异常")
        raw_voices = data.get("voices") if isinstance(data.get("voices"), list) else []
        model = str(cfg.get("model") or "").strip() or "eleven_multilingual_v2"
        base_url = cfg.get("base_url") or ""
        items = [
            voice for row in raw_voices
            if isinstance(row, dict) and (voice := _parse_elevenlabs_voice(row, base_url, account=account, model=model))
        ]
        has_more = bool(data.get("has_more"))
        if account:
            token = str(data.get("next_page_token") or "").strip() if has_more else ""
            return {"items": items, "has_more": bool(token), "next_page_token": token}
        return {"items": items, "has_more": has_more, "next_page": page + 1 if has_more else None}

    async def add_elevenlabs_shared(
        self, cfg: dict[str, Any], *, public_owner_id: str, voice_id: str, new_name: str, before_send: SendCheck
    ) -> str:
        if cfg.get("protocol") != "elevenlabs":
            raise ValueError("仅 ElevenLabs 服务支持添加社区音色")
        api_key = str(cfg.get("api_key") or "").strip()
        if not api_key:
            raise ValueError("请先保存有效的 ElevenLabs API Key")
        owner = str(public_owner_id or "").strip()
        vid = str(voice_id or "").strip()
        if not _ID_RE.fullmatch(owner) or not _ID_RE.fullmatch(vid):
            raise ValueError("社区音色标识格式无效")
        name = str(new_name or "").strip()[:80] or vid
        root = _elevenlabs_root(cfg.get("base_url") or "")
        proxy = normalize_proxy_url(cfg.get("proxy")) or None
        url = (
            f"{root}/v1/voices/add/"
            f"{urllib.parse.quote(owner, safe='')}/{urllib.parse.quote(vid, safe='')}"
        )
        data = await self._request_json(
            "POST",
            url,
            headers={"xi-api-key": api_key},
            json_body={"new_name": name, "bookmarked": True},
            before_send=before_send,
            proxy=proxy,
        )
        added = str((data or {}).get("voice_id") or "").strip() if isinstance(data, dict) else ""
        if not added or not _ID_RE.fullmatch(added):
            raise ValueError("ElevenLabs 未返回有效音色 ID，请检查账号音色槽位限额")
        return added

    async def _discover_gemini(self, cfg: dict[str, Any], req: dict[str, Any]) -> dict[str, Any]:
        api_key = str(cfg.get("api_key") or "").strip()
        if not api_key:
            raise ValueError("Google Gemini 扩展音色库查询需要先保存有效的 API Key")
        root = _gemini_root(cfg.get("base_url") or "")
        proxy = normalize_proxy_url(cfg.get("proxy")) or None
        headers = {"x-goog-api-key": api_key}

        query = str(req.get("query") or "").strip()[:100]
        scope = str(req.get("scope") or "prebuilt").strip().lower()
        language = str(req.get("language") or "").strip()[:32]
        gender = str(req.get("gender") or "").strip().lower()
        if gender not in ("female", "male", "neutral"):
            gender = ""
        page_token = str(req.get("page_token") or "").strip()[:512]
        page_size = clamp_int(req.get("page_size") or 30, 30, 1, 100)
        params: list[tuple[str, str]] = [("page_size", str(page_size))]
        if scope == "prebuilt":
            params.append(("type", "prebuilt"))
        if query:
            params.append(("search", query))
        if language:
            for code in re.split(r"[,，\s]+", language):
                if code.strip():
                    params.append(("language_code", code.strip()))
        if gender:
            params.append(("gender", gender))
        if page_token:
            params.append(("page_token", page_token))

        data = await self._request_json(
            "GET", f"{root}/v1beta/voices", headers=headers, params=params, proxy=proxy
        )
        if not isinstance(data, dict):
            raise ValueError("Gemini 音色接口响应格式异常")
        raw_voices = data.get("voices") if isinstance(data.get("voices"), list) else []
        items = [voice for row in raw_voices if isinstance(row, dict) and (voice := _parse_gemini_voice(row))]
        next_token = str(data.get("next_page_token") or data.get("nextPageToken") or "").strip()
        return {"items": items, "has_more": bool(next_token), "next_page_token": next_token}

    async def _discover_minimax(self, cfg: dict[str, Any], req: dict[str, Any]) -> dict[str, Any]:
        address = endpoint(cfg.get("base_url", ""), "minimax")
        url, headers = minimax.voice_catalog(address, cfg.get("api_key", ""))
        scope = str(req.get("scope") or "all").strip().lower()
        voice_type = "system" if scope == "system" else ("voice_cloning" if scope == "cloning" else "all")
        proxy = normalize_proxy_url(cfg.get("proxy")) or None
        data = await self._request_json(
            "POST",
            url,
            headers=headers,
            json_body={"voice_type": voice_type},
            proxy=proxy,
        )
        if not isinstance(data, dict):
            raise ValueError("MiniMax 响应格式异常")
        minimax.check_status(data)
        return {"items": _parse_minimax_items(data, scope), "has_more": False}

    async def _discover_edge(self, cfg: dict[str, Any]) -> dict[str, Any]:
        proxy = normalize_proxy_url(cfg.get("proxy")) or None
        try:
            import edge_tts

            raw_list = await asyncio.wait_for(edge_tts.list_voices(proxy=proxy), timeout=15.0)
        except Exception:
            raw_list = None
        if not isinstance(raw_list, list) or not raw_list:
            raw_list = await self._request_json(
                "GET",
                EDGE_VOICES_URL,
                headers={},
                proxy=proxy,
                timeout_sec=15.0,
            )
        if not isinstance(raw_list, list):
            raise ValueError("Edge TTS 音色列表响应格式异常")
        return {"items": _parse_edge_items(raw_list), "has_more": False}

    async def fetch_preview_audio(self, cfg: dict[str, Any], raw_url: str) -> dict[str, Any]:
        proto = str(cfg.get("protocol") or "")
        if proto not in ("fish_audio", "elevenlabs"):
            raise ValueError("当前服务不支持外链试听代理")
        base_url = cfg.get("base_url") or ""
        url = _validate_preview_url(raw_url, proto, base_url)
        session = self.http.get_http_session()
        proxy = normalize_proxy_url(cfg.get("proxy")) or None

        current_url = url
        for _ in range(3):
            parsed = urllib.parse.urlsplit(current_url)
            if not proxy:
                await _ensure_public_host(parsed.hostname or "")
            try:
                async with session.get(
                    current_url,
                    headers={"User-Agent": f"AstrBot-BetterTTS/{PLUGIN_VERSION}"},
                    timeout=aiohttp.ClientTimeout(total=15.0),
                    allow_redirects=False,
                    proxy=proxy,
                ) as resp:
                    if resp.status in (301, 302, 303, 307, 308):
                        loc = resp.headers.get("Location") or ""
                        if not loc:
                            raise ValueError("试听音频重定向无效")
                        next_url = urllib.parse.urljoin(current_url, loc)
                        current_url = _validate_preview_url(next_url, proto, base_url)
                        continue
                    if not 200 <= resp.status < 300:
                        raise ValueError(f"试听音频获取失败（HTTP {resp.status}）")
                    raw = await self.http.read_aiohttp_bytes_limited(resp, _MAX_SAMPLE_BYTES)
                    mime = await asyncio.to_thread(_detect_audio_mime, raw)
                    if not mime:
                        raise ValueError("试听链接未返回有效音频内容")
                    return {
                        "mime": mime,
                        "audio": base64.b64encode(raw).decode("ascii"),
                    }
            except ValueError:
                raise
            except asyncio.TimeoutError:
                raise ValueError(_preview_timeout(parsed, proto, base_url)) from None
            except Exception as exc:
                raise ValueError(f"获取试听音频失败（{type(exc).__name__}）") from None
        raise ValueError("试听音频重定向次数过多")
