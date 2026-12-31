"""Current configuration format and values shared by the panel and runtime."""

from __future__ import annotations

import re
from typing import Any

from ..defaults import (
    CONFIG_VERSION,
    MAX_UMO_LIST_ITEMS,
    PLAN_FIELDS,
    PLAN_STATUSES,
    RULE_DEFAULTS,
    SOUND_FIELDS,
    TUNING_FIELDS,
    VALID_OUTPUT_MODES,
)
from ..providers import AUDIO_PROFILES, codec, effective_profile


PLAN_KEYS = {
    "plan_id", "name", "status", "personas", "sessions", "users", "all_sessions",
    "preset_id", "rule_id", "settings",
}
# Early format-4 rules stored switches alongside the text.
_OLD_RULE_SWITCHES = {"enable_custom_judge", "enable_text_clean", "skip_code_and_url"}
# Required and optional fields in each persisted row.
_CONFIG_TABLES = {
    "custom_tts_models": ({"id", "name", "protocol", "model", "base_url", "api_key"}, {"proxy"}),
    "provider_models": ({"id", "model"}, set()),
    "voice_presets": ({"id", "name", *SOUND_FIELDS}, {"use_default_tone", "tone_missing", *TUNING_FIELDS}),
    "voice_rules": ({"id", "name", *RULE_DEFAULTS}, _OLD_RULE_SWITCHES),
    "voice_plans": (PLAN_KEYS, set()),
}


def validate_config(config):
    """AstrBot inserts missing schema defaults before loading a plugin, including its version.
    Check list rows too, before any voices can be routed or any data sent to the page.
    """
    error = "语音配置格式不兼容，请备份并移走旧配置，再重新加载插件并配置语音。"
    if config.keys() != {"config_version", "enable", "tts_concurrency", *_CONFIG_TABLES}:
        raise ValueError(error)
    for table, (required, optional) in _CONFIG_TABLES.items():
        allowed = required | optional
        rows = config[table]
        if not isinstance(rows, list):
            raise ValueError(error)
        ids = set()
        for row in rows:
            if not isinstance(row, dict) or not required <= row.keys() <= allowed:
                raise ValueError(error)
            key = row.get("plan_id" if table == "voice_plans" else "id")
            if not isinstance(key, str) or not key.strip() or key in ids:
                raise ValueError(error)
            ids.add(key)
    try:
        parse_globals(config)
        for row in config["voice_rules"]:
            if (any(not isinstance(row[k], str) for k in RULE_DEFAULTS)
                    or any(type(row[k]) is not bool for k in _OLD_RULE_SWITCHES & row.keys())):
                raise ValueError("语音规则格式错误")
        for row in config["voice_plans"]:
            parse_plan(row)
    except ValueError as exc:
        raise ValueError(f"{error} {exc}") from None


def rule_fields(row):
    """The editor and runtime must see the same active text, including on upgrade."""
    fields = {key: row[key].strip() for key in RULE_DEFAULTS}
    if row.get("enable_custom_judge") is False:
        fields["custom_judge_rules"] = ""
    return fields


def check_text(value, limit, required=False):
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        raise ValueError("名称、目标或 ID 为空或过长")
    return value


def targets(items):
    if not isinstance(items, list):
        raise ValueError("方案目标格式错误")
    return list(dict.fromkeys(check_text(v, 1024, True) for v in items))


def parse_globals(payload):
    if type(payload.get("config_version")) is not int or payload["config_version"] != CONFIG_VERSION:
        raise ValueError("配置格式不兼容，请刷新设置页并重新配置")
    if type(payload.get("enable")) is not bool:
        raise ValueError("全局语音开关格式错误")
    limit = payload.get("tts_concurrency")
    if type(limit) is not int or not 1 <= limit <= 32:
        raise ValueError("每个语音连接的并发上限必须是 1 到 32 之间的整数")
    return dict(config_version=CONFIG_VERSION, enable=payload["enable"], tts_concurrency=limit)


def parse_plan(row):
    if not isinstance(row, dict) or row.keys() != PLAN_KEYS:
        raise ValueError("方案格式无效，请刷新设置页")
    name = check_text(row["name"], 255, True).strip()
    if row["status"] not in PLAN_STATUSES or type(row["all_sessions"]) is not bool:
        raise ValueError(f"方案「{name}」状态或目标格式错误")
    ref = check_text(row["preset_id"], 64)
    rid = check_text(row["rule_id"], 64)
    try:
        settings = plan_options(row["settings"])
    except ValueError as exc:
        raise ValueError(f"「{name}」{exc}") from exc
    return dict(
        plan_id=check_text(row["plan_id"], 64, True),
        name=name,
        status=row["status"],
        personas=targets(row["personas"]),
        sessions=targets(row["sessions"]),
        users=normalize_user_id_list(row["users"]),
        all_sessions=row["all_sessions"],
        preset_id=ref,
        rule_id=rid,
        settings=settings,
    )


def plan_options(data):
    """Only fields owned by a plan are stored in it. Validate the same schema on load and save."""
    if not isinstance(data, dict) or data.keys() != PLAN_FIELDS:
        raise ValueError("方案设置格式不正确")
    for key in ("enable_smart_judge", "enable_advanced_tts"):
        if type(data[key]) is not bool:
            raise ValueError("方案开关格式不正确")
    language = data["voice_language"]
    if not isinstance(language, str) or not 1 <= len(language.strip()) <= 64:
        raise ValueError("请选择语音语言或填写不超过 64 字的语言名称")
    if data["output_mode"] not in VALID_OUTPUT_MODES:
        raise ValueError("不支持的消息输出方式")
    for key, label, low, high in (
        ("threshold", "智能发声门槛", 1, 5),
        ("speak_probability", "触发概率", 0, 100),
        ("max_voice_length", "最大语音字数", 10, 2000),
        ("group_cooldown", "群聊合成间隔", 0, 3600),
    ):
        if type(data[key]) is not int or not low <= data[key] <= high:
            raise ValueError(f"{label}必须是 {low} 到 {high} 之间的整数")
    return dict(data, voice_language=language.strip())


def clamp_int(raw: Any, default: int, lo: int, hi: int) -> int:
    try:
        return max(lo, min(hi, int(raw)))
    except (TypeError, ValueError, OverflowError):
        return default


_PROXY_URL_RE = re.compile(r"^https?://[^/\s]+(?::\d+)?(?:/[^\s]*)?$", re.IGNORECASE)


def normalize_proxy_url(raw: Any) -> str:
    val = str(raw or "").strip()[:300]
    if not val:
        return ""
    if not _PROXY_URL_RE.fullmatch(val):
        return ""
    return val


def normalize_custom_tts_models(raw: Any, *, preserve_unknown=False) -> list[dict[str, Any]]:
    """Keep only connection fields. Unavailable protocols may be displayed for repair."""
    if not isinstance(raw, list):
        return []
    out = []
    seen = set()
    for item in raw:
        if not isinstance(item, dict):
            continue
        mid = str(item.get("id") or "").strip()[:64]
        protocol = str(item.get("protocol") or "").strip().lower()
        if mid in seen or not protocol or (protocol not in AUDIO_PROFILES and not preserve_unknown):
            continue
        seen.add(mid)
        name = str(item.get("name") or "").strip()[:80]
        if not name:
            name = codec(protocol).DISPLAY_NAME if protocol in AUDIO_PROFILES else "待重新选择协议"
        proxy = normalize_proxy_url(item.get("proxy"))
        out.append({
            "id": mid,
            "name": name,
            "protocol": protocol,
            "base_url": str(item.get("base_url") or "").strip()[:500],
            "api_key": str(item.get("api_key") or "").strip()[:500],
            "model": str(item.get("model") or "").strip()[:120],
            **({"proxy": proxy} if proxy else {}),
        })
    return out


def apply_voice(service, voice):
    """Apply the same voice controls to a direct connection for both chat and preview."""
    result = dict(service)
    for key in ("voice_id", *TUNING_FIELDS):
        if key != "pitch" and key in voice:
            result[key] = voice[key]
    if effective_profile(service["protocol"], service.get("model", "")).get("pitch"):
        result["preview_pitch"] = clamp_int(voice.get("pitch"), 0, -12, 12)
    return result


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
