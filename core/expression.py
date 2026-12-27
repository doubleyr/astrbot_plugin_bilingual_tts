"""Per-plan delivery limits and local translation to provider-specific controls."""
from __future__ import annotations

from ..providers import effective_profile, stepfun, volcengine

EMOTIONS = {
    "calm": "平静", "happy": "开心", "sad": "悲伤", "angry": "生气", "surprised": "惊讶",
    "fearful": "害怕", "disgusted": "厌恶", "excited": "兴奋", "worried": "担忧", "disappointed": "失落",
}
STYLES = {
    "gentle": "温柔", "shy": "害羞", "playful": "俏皮", "bright": "明快", "soft": "轻声",
    "whisper": "耳语", "serious": "认真", "restrained": "克制", "narrative": "叙述",
    "affectionate": "撒娇", "tsundere": "傲娇", "teasing": "调侃", "distant": "冷淡",
    "lazy": "慵懒", "hesitant": "犹豫", "comforting": "安慰", "mysterious": "神秘",
}
LEVELS = {
    "subtle": dict(name="克制", speed=[0.95, 1.05], intensity=[0, 0.40], hint="保持平稳，情绪轻微"),
    "natural": dict(name="自然", speed=[0.90, 1.10], intensity=[0, 0.75], hint="贴近日常对话"),
    "lively": dict(name="生动", speed=[0.85, 1.15], intensity=[0, 0.90], hint="情绪鲜明，注意轻重缓急"),
    "rich": dict(name="丰富", speed=[0.80, 1.20], intensity=[0, 1], hint="允许更丰富的情绪变化，平常对话仍要自然"),
}
_AZURE = {"happy": "cheerful", "fearful": "terrified", "disgusted": "disgruntled",
          "worried": "sad", "disappointed": "sad"}
_BASIC = {"excited": "happy", "worried": "sad", "disappointed": "sad"}
_ALIASES = {**{v: k for k, v in EMOTIONS.items()}, "高兴": "happy", "恐惧": "fearful",
            "cheerful": "happy", "neutral": "calm", "gentle": "calm",
            "scared": "fearful", "surprise": "surprised"}


def _number(value, low, high):
    return type(value) in (float, int) and low <= value <= high


def _range(raw, field, bounds):
    values = raw.get(field)
    if values is None:
        return None
    if (not isinstance(values, list) or len(values) != 2
            or not all(_number(v, *bounds) for v in values) or values[0] > values[1]):
        raise ValueError("演绎范围无效，请检查上下限")
    return list(values)


def validate(raw):
    """Canonicalize saved and preview settings."""
    if not isinstance(raw, dict):
        raise ValueError("演绎配置格式无效")
    level, enabled = raw.get("level", "natural"), raw.get("enabled", True)
    mode = raw.get("mode", "auto")
    emotion, style = raw.get("emotion", "calm"), raw.get("style", "")
    pin, hint = raw.get("pin", False), raw.get("hint", "")
    if level not in tuple(LEVELS) or type(enabled) is not bool or type(pin) is not bool:
        raise ValueError("演绎开关或丰富度无效")
    if not isinstance(hint, str) or len(hint) > 160:
        raise ValueError("额外演绎要求请控制在 160 字内")
    if mode not in ("auto", "limited", "fixed") or emotion not in tuple(EMOTIONS) or style not in ("", *STYLES):
        raise ValueError("请选择有效的情绪和风格")
    intensity, speed = raw.get("intensity", .5), raw.get("speed", 1)
    if not _number(intensity, 0, 1) or not _number(speed, .8, 1.2):
        raise ValueError("演绎强度应为 0–100%，语速倍率应为 0.8–1.2")
    allowed, styles = raw.get("allowed", []), raw.get("styles", [])
    if not isinstance(allowed, list) or any(k not in tuple(EMOTIONS) for k in allowed):
        raise ValueError("允许的情绪列表无效")
    if (mode == "limited" or (mode == "fixed" and allowed)) and emotion not in allowed:
        raise ValueError("受限情绪必须包含默认情绪")
    if not isinstance(styles, list) or any(k not in tuple(STYLES) for k in styles):
        raise ValueError("允许的风格列表无效")
    if style and styles and style not in styles:
        raise ValueError("指定的风格不在允许列表内")
    fixed = raw.get("fixed_settings")
    if fixed is not None and (
        not isinstance(fixed, dict) or fixed.get("emotion") not in tuple(EMOTIONS)
        or not isinstance(fixed.get("hint"), str) or len(fixed["hint"]) > 160
    ):
        raise ValueError("固定档情绪或演绎要求无效")
    return dict(enabled=enabled, level=level, mode=mode, pin=pin, hint=hint.strip(),
                **({"fixed_settings": dict(emotion=fixed["emotion"], hint=fixed["hint"].strip())} if fixed else {}),
                emotion=emotion, style=style, intensity=intensity, speed=speed,
                allowed=list(dict.fromkeys(allowed)) if mode in ("limited", "fixed") else [],
                styles=list(dict.fromkeys(styles)),
                speed_range=_range(raw, "speed_range", (.8, 1.2)),
                intensity_range=_range(raw, "intensity_range", (0, 1)))


CATALOG = dict(emotions=EMOTIONS, styles=STYLES, levels=LEVELS, defaults=validate({}))


def emotion_tuning(raw):
    """Validate only overrides for existing tool emotions, never free-form labels."""
    if not isinstance(raw, dict):
        raise ValueError("声音情绪设置格式无效")
    result = {}
    for key, fields in raw.items():
        if key not in EMOTIONS or not isinstance(fields, dict) or fields.keys() - {"style", "speed", "intensity"}:
            raise ValueError("声音情绪或参数无效")
        if fields:
            checked = validate(fields)
            result[key] = {k: checked[k] for k in fields}
    return result


def for_plan(row, presets):
    if "expression" in row:
        role = validate(row["expression"] if row["expression"] is not None else {})
        if not role["enabled"]:
            role.update(enabled=True, mode="fixed")
            role.setdefault("fixed_settings", dict(emotion=role["emotion"], hint=role["hint"]))
        return role
    ref = row.get("expression_preset_id")
    if ref:
        for saved in presets or ():
            if isinstance(saved, dict) and saved.get("id") == ref:
                # beta.1 used ±15% and an independent multiplier, including in simple mode.
                migrated = validate({**saved, "level": "lively", "intensity_range": [0, 1]})
                if migrated["mode"] == "limited":
                    migrated["intensity_range"][1] = migrated["intensity"]
                return migrated
    return validate({})


def playback_role(role, tool_mode):
    """Keep saved dynamic settings intact when simple mode temporarily locks the plan."""
    if tool_mode and role["mode"] != "fixed":
        return role
    fixed = role.get("fixed_settings")
    if fixed is None and role["mode"] == "fixed":
        return role
    return validate(dict(mode="fixed", **(fixed or dict(emotion=role["emotion"], hint=role["hint"]))))


def capabilities(proto, model, *, url="", voice=""):
    profile = effective_profile(proto, model)
    if not profile.get("emotion") or (not model and proto in ("openai", "elevenlabs")):
        return "none"
    if proto == "stepfun" and model and not stepfun.uses_instruction(model):
        return "legacy"
    if proto == "minimax":
        return "enum"
    if proto == "volcengine" and volcengine.uses_emotion_scale(model, voice, url):
        return "scale"
    if proto == "azure":
        return "ssml"
    if proto in ("elevenlabs", "fish_audio"):
        return "tag"
    return "instruction"


def limits(settings, key):
    return settings[key + "_range"] or LEVELS[settings["level"]][key]


def dynamic_fields(settings, kind, locked, speed_supported, extra):
    """Only give the model controls accepted by this voice and this plan."""
    if not settings["enabled"] or settings["mode"] == "fixed":
        return {}
    fields = {}
    if speed_supported:
        lo, hi = limits(settings, "speed")
        if lo < hi:
            fields["speed"] = dict(type="number", minimum=lo, maximum=hi, description="相对语速，平常为 1")
    if locked or kind == "none":
        return fields
    if not settings["pin"]:
        emotions = settings["allowed"] or list(EMOTIONS)
        fields["emotion"] = dict(type="string", enum=emotions, description="结合人格与语境选情绪")
    if kind == "instruction" and not settings["style"]:
        styles = settings["styles"] or list(STYLES)
        if settings["level"] in ("lively", "rich") and len(styles) > 1:
            fields["style"] = dict(type="string", description="语气，最多选两项用逗号分隔：" + ",".join(styles))
        else:
            fields["style"] = dict(type="string", enum=styles, description="语气，可省略")
    strength_key = {"ssml": "styledegree", "scale": "emotion_scale"}.get(kind)
    if kind in ("instruction", "scale", "ssml") and strength_key not in extra:
        lo, hi = limits(settings, "intensity")
        if lo < hi:
            fields["intensity"] = dict(type="number", minimum=lo, maximum=hi, description="情绪强度")
    return fields


def _clamp(value, bounds):
    return max(bounds[0], min(bounds[1], value))


def resolve(cfg, role, emotion="", speed=None, style="", intensity=None):
    """Apply the voice and plan controls once before encoding."""
    proto, model = cfg["protocol"], cfg.get("model") or ""
    kind = capabilities(proto, model, url=cfg.get("base_url") or "", voice=cfg.get("voice_id") or "")
    profile = effective_profile(proto, model)
    locked = cfg.get("emotion") or ""
    base = float(cfg.get("speed") or 1)
    extra = dict(cfg.get("extra") or {})
    if not role["enabled"]:
        return dict(kind=kind, emotion=locked, speed=base, extra=extra, notes=[], strength={})
    fixed = role["mode"] == "fixed"
    label = str(emotion or "").strip().lower()
    key = _ALIASES.get(label, label)
    if fixed or role["pin"] or key not in (role["allowed"] or EMOTIONS):
        key = role["emotion"]
    # The model chooses an existing emotion. Only edited values replace its
    # dynamic arguments. Fixed plans and legacy voice locks keep precedence.
    tuning = {} if fixed or locked or kind == "none" else role.get("_tuning", {}).get(key, {})
    if "style" in tuning and tuning["style"] in (role["styles"] or STYLES):
        style = tuning["style"]
    factor = 1 if speed is None else speed / base
    rate = base * role["speed"] * (1 if fixed else _clamp(factor, limits(role, "speed")))
    notes = []
    if "speed" in tuning:
        rate = base * _clamp(tuning["speed"], role["speed_range"] or (.8, 1.2))
    if tuning:
        notes.append("已应用声音的情绪设置")
    if not profile.get("speed"):
        rate = 1.0
        notes.append("当前模型不支持语速调节")
    else:
        bounded = _clamp(rate, (profile.get("speed_min", .25), profile.get("speed_max", 2)))
        if bounded != rate:
            notes.append("语速已限制在模型范围内")
        rate = round(bounded, 2)
    tone = STYLES.get(role["style"], "")
    if not tone and not fixed and kind == "instruction" and isinstance(style, str):
        candidates = (s.strip() for s in style[:80].lower().replace("，", ",").split(","))
        selected = dict.fromkeys(s for s in candidates if s in (role["styles"] or STYLES))
        count = 2 if role["level"] in ("lively", "rich") else 1
        tone = "、".join(STYLES[s] for s in list(selected)[:count])
    level = role["intensity"]
    if "intensity" in tuning:
        level = _clamp(tuning["intensity"], role["intensity_range"] or (0, 1))
    elif not fixed:
        if _number(intensity, 0, 1):
            level = intensity
        if not locked and not role["intensity_range"]:
            level *= {"subtle": .5, "natural": 1, "lively": 1.3, "rich": 1.6}[role["level"]]
        level = _clamp(level, limits(role, "intensity"))
    basic = _BASIC.get(key, key)
    if kind == "none":
        result = ""
        notes.append("跳过情绪、风格和强度")
    elif locked:
        result = locked
        notes.append("声音库已锁定情绪，仅应用演绎语速")
    elif kind == "instruction":
        strength = ("很轻微", "轻微", "适中", "明显", "强烈")[min(4, int(level * 5))]
        result = "，".join(filter(None, (EMOTIONS[key], tone, "情绪" + strength)))
        notes.append("强度转为五档自然语言提示")
    elif kind in ("ssml", "scale"):
        result = _AZURE.get(key, key) if kind == "ssml" else basic
        param, value = (("styledegree", round(max(.01, level * 2), 2)) if kind == "ssml"
                        else ("emotion_scale", round(1 + 4 * level, 1)))
        if param in extra:
            notes.append("声音库已指定强度，保留原值")
        else:
            extra[param] = value
        notes.append("需音色支持该情绪")
    else:
        result = stepfun.map_legacy_emotion(basic) if kind == "legacy" else basic
        notes.append("此服务支持选择情绪，无法单独调节强度")
    if kind == "legacy" and result and (extra.get("voice_label_language") or extra.get("voice_label_style")):
        notes.append("情绪优先，语言和风格标签不生效")
    if kind not in ("none", "instruction") and tone and not locked:
        notes.append("当前协议不叠加演绎风格")
    strength_key = {"ssml": "styledegree", "scale": "emotion_scale"}.get(kind)
    strength = {strength_key: extra[strength_key]} if strength_key in extra and result else {}
    return dict(kind=kind, emotion=result, speed=rate, extra=extra, notes=notes, strength=strength)
