"""Prepare tool and plain reply prompts without changing normal history."""

from __future__ import annotations

import copy
import random
import re

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent
from astrbot.api.provider import ProviderRequest

from ..compat import (
    TextPart,
)
from ..defaults import (
    DEFAULT_PROMPT_TEMPLATE,
    PLUGIN_DISPLAY_NAME,
    SAME_LANG_SPLIT_PROMPT,
    SMART_SELF_SAME_LANG_PROMPT,
    SMART_SELF_SPLIT_TEMPLATE,
    TOOL_CALLING_PROMPT_TEMPLATE,
    UNCLOSED_TAG_PATTERN,
    VOICE_MARKER_PATTERN,
    VOICE_RUBRIC,
    VOICE_TAG_PATTERN,
)
from ..providers import effective_profile
from .expression import EMOTIONS, LEVELS, capabilities, dynamic_fields
from .plans import VoicePlans
from .platforms import check_delivery_allowed
from .rhythm import ConversationRhythm
from .sessions import SessionDirectory


# Keep protocol examples literal, even when a real speech tag follows the example.
_CODE = re.compile(
    r"^ {0,3}(?P<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}(?P=fence)[`~]*[ \t]*\r?$|\Z)"
    r"|(?<!`)(?P<ticks>`+)(?!`)[\s\S]*?(?<!`)(?P=ticks)(?!`)",
    re.MULTILINE,
)


class PromptBuilder:
    def __init__(self, *, plans: VoicePlans, rhythm: ConversationRhythm, sessions: SessionDirectory):
        self.plans = plans
        self.rhythm = rhythm
        self.sessions = sessions

    def _bilingual_guidance(self, lang: str) -> str:
        # Keep formatting instructions in the mode-specific prompt, even for custom rules.
        template = self.plans.get_custom_prompt_template()
        if not template:
            return ""
        text = re.sub(r"</?(?:voice|jp)\b[^>]*>", "", template, flags=re.I)
        return "\n双语台词要求（仅影响内容与风格，沿用上述输出格式）：" + text.replace("{lang}", lang)

    def _fixed_guidance(self):
        role = self.plans.voice.get("_expression")
        if not role or role["mode"] != "fixed":
            return ""
        mood = self.plans.voice.get("emotion") or EMOTIONS[role["emotion"]]
        hint = "。" + role["hint"] if role["hint"] else ""
        return f"\n仅在需要语音时，台词用词体现{mood}语气{hint}。不要写出情绪标签或更改评分和输出格式。"

    def _build_split_prompt(self, lang: str, self_decide: bool) -> str:
        custom_rule = self.plans.get_custom_judge_rules() if self.plans.get_enable_custom_judge() else ""
        custom_rule_line = f" 附加自定义规则：{custom_rule}" if custom_rule else ""
        base = (SMART_SELF_SPLIT_TEMPLATE.format(lang=lang, custom_rule_line=custom_rule_line)
                if self_decide else DEFAULT_PROMPT_TEMPLATE.format(lang=lang))
        return base + self._bilingual_guidance(lang)

    @staticmethod
    def _inject_prompt_to_request(req: ProviderRequest, injected: str, dynamic: bool):
        """按 AstrBot 官方缓存规范注入提示词：
        - 每轮动态变化的内容走 extra_user_content_parts + mark_as_temp()，保护服务端 KV 缓存且不污染历史；
        - 长期稳定的规则追加至 system_prompt，保持前缀字节级稳定。
        """
        if dynamic and TextPart is not None:
            extra_parts = getattr(req, "extra_user_content_parts", None)
            if isinstance(extra_parts, list):
                part = TextPart(text=injected)
                if hasattr(part, "mark_as_temp") and callable(part.mark_as_temp):
                    marked = part.mark_as_temp()
                    if marked is not None:
                        part = marked
                extra_parts.append(part)
                return

        if req.system_prompt:
            req.system_prompt = f"{req.system_prompt}\n\n{injected}"
        else:
            req.system_prompt = injected

    @staticmethod
    def extract_tags_from_text(raw_text: str) -> tuple[list[str], bool, bool, str, int]:
        if not raw_text:
            return [], False, False, "", 3
        lower = raw_text.lower()
        if "<voice" not in lower and "<jp" not in lower and "[voice]" not in lower:
            return [], False, False, raw_text, 3
        original = raw_text
        code = []
        if "`" in raw_text or "~~~" in raw_text:
            prefix = "\x00code:"
            while prefix in raw_text:
                prefix += ":"

            def protect(match):
                code.append(match.group())
                return f"{prefix}{len(code)};"

            raw_text = _CODE.sub(protect, raw_text)

        def restore(text):
            if not code:
                return text
            return re.sub(prefix + r"(\d+);", lambda m: code[int(m[1]) - 1], text)

        has_voice_tag = bool(UNCLOSED_TAG_PATTERN.search(raw_text))
        has_marker = bool(VOICE_MARKER_PATTERN.search(raw_text))
        if not has_voice_tag and not has_marker:
            return [], False, False, original, 3

        segments: list[str] = []
        scores: list[int] = []
        if has_voice_tag:
            for score_str, body in VOICE_TAG_PATTERN.findall(raw_text):
                s = body.strip()
                if s:
                    segments.append(restore(s))
                    if score_str and score_str.isdigit():
                        scores.append(max(1, min(5, int(score_str))))

        max_score = max(scores) if scores else 3
        cleaned = VOICE_TAG_PATTERN.sub("", raw_text)
        cleaned = UNCLOSED_TAG_PATTERN.sub("", cleaned)
        cleaned = VOICE_MARKER_PATTERN.sub("", cleaned).strip()
        if not cleaned and not segments:
            cleaned = "这次没收到有效台词，请再试一次。"
        return segments, has_voice_tag, has_marker, restore(cleaned), max_score

    @staticmethod
    def _disable_voice_tool_in_request(req: ProviderRequest):
        func_tool = getattr(req, "func_tool", None)
        if func_tool is not None and hasattr(func_tool, "remove_tool"):
            try:
                local = copy.copy(func_tool)
                if isinstance(getattr(func_tool, "tools", None), list):
                    local.tools = list(func_tool.tools)
                local.remove_tool("send_voice_message")
                req.func_tool = local
            except Exception:
                pass

    @staticmethod
    def _require_single_round_fields(req: ProviderRequest, fields=None, *, smart=False):
        """只替换当前请求的语音工具副本。工具集、工具和参数都可能跨请求共享。"""
        tool_set = getattr(req, "func_tool", None)
        tools = getattr(tool_set, "tools", None)
        if not isinstance(tools, list):
            return
        for index, tool in enumerate(tools):
            if getattr(tool, "name", None) != "send_voice_message":
                continue
            # v4.30.5 的装饰器只生成 properties，Python 默认值不决定必填项。
            params = copy.deepcopy(tool.parameters)
            props = params["properties"]
            dynamic = ("emotion", "style", "intensity", "speed")
            for field in dynamic if fields is not None else ("style", "intensity"):
                props.pop(field, None)
            props.update(fields or {})
            params["required"] = [k for k in params.get("required", []) if k not in dynamic and k != "score"]
            props.pop("score", None)
            if smart:
                props["score"] = dict(type="number", minimum=1, maximum=5,
                                      description="根据完整回复评估发声场景，填 1 至 5 的整数。")
                params["required"].append("score")
            props["reply_text"]["description"] = (
                "必填。直接发给用户的完整正文，使用正常聊天语言，不含语音标签。"
                "仅在还需要其他工具时填写空字符串。"
            )
            props["text"]["description"] = (
                "必填。只朗读这一句简短自然的台词，表达语气即可，无需逐句翻译正文。"
                "不要包含动作描写、代码或链接。"
            )
            params["required"] = list(dict.fromkeys(["reply_text", "text", *params.get("required", [])]))
            local_tool = copy.copy(tool)
            local_tool.parameters = params
            local_tool.description = (
                "按语音指令决定是否发声。每轮最多调用一次，同时提交完整正文 reply_text "
                "和短语音台词 text。多人或多项内容合并回复，不拆成多次调用。"
            )
            local_set = copy.copy(tool_set)
            local_set.tools = list(tools)
            local_set.tools[index] = local_tool
            req.func_tool = local_set
            return

    def _inject_static_tool_prompt(
        self,
        req: ProviderRequest,
        *,
        enable_smart: bool,
        split_mode: bool,
        lang: str,
    ) -> None:
        """正常、临时禁发和重入使用同一份静态工具定义与系统提示。"""
        reply_hint = (
            "每轮最多调用一次，无过场白。只需语音工具时同时填非空 reply_text（完整正文，正常聊天语言，"
            "无标签）和 text（贴合人设的一句口语）。保留原意、称呼和否定，长回复只说重点，不逐句翻译。"
            "还需其他工具时 reply_text 填空字符串，等结果再答。"
        )
        if split_mode and lang == "日语":
            example_score = ',"score":4' if enable_smart else ""
            reply_hint += (
                ' 参数示例（中文聊天时）：{"reply_text":"今天辛苦啦，快去休息吧！",'
                '"text":"お疲れさま！","language":"日语"' + example_score + '}。'
            )
        if enable_smart:
            custom_rule = (
                f" 附加规则：{self.plans.get_custom_judge_rules()}"
                if self.plans.get_enable_custom_judge() and self.plans.get_custom_judge_rules()
                else ""
            )
            decision_hint = f"{VOICE_RUBRIC}调用时如实填写 score（1 至 5 的整数），插件会核对门槛。遵守末尾的语音状态、节奏或指令。{custom_rule}"
        else:
            decision_hint = "严格遵守末尾 [语音状态] / [语音指令] 提示决定本轮是否调用工具。"

        lang_hint = lang if split_mode else "与正文同语种的"
        custom_model = self.plans.get_active_custom_tts_model()
        proto = custom_model.get("protocol") if custom_model else self.plans.voice.get("_protocol")
        model_name = (
            custom_model.get("model", "")
            if custom_model
            else str(self.plans.voice.get("model_id") or "")
        )
        role = self.plans.voice.get("_expression")
        source = custom_model or {}
        if role and not custom_model:
            # Use the same model default and resource version as the hosted codec.
            provider = self.plans.catalog.connected_provider(self.plans.voice.get("tts_provider_id"))
            if provider:
                try:
                    source = self.plans.catalog.connection_request(provider, self.plans.voice)
                    model_name = source["model"]
                except (KeyError, ValueError, TypeError):
                    pass
        profile = effective_profile(proto or "", model_name)
        style = {
            "fish_audio": "用简短英文语气词，如 gentle、happy、shy、whispering，不加括号",
            "minimax": "仅选 happy、sad、angry、fearful、disgusted、surprised、calm 之一",
            "elevenlabs": "用简短英文音频标签词，如 whispers、excited、sighs、laughs，不加方括号",
            "azure": "用 Azure SSML 英文风格名，如 cheerful、sad、angry、gentle、whispering、excited、calm",
            "stepfun": "stepaudio-2.5/3 填简短自然语言语气；step-tts-2/mini 仅选 高兴、生气、悲伤、惊讶、恐惧、厌恶、平静 之一",
            "volcengine": "简述语气或场景指令，如 温柔地安慰、开心地打招呼",
            "dashscope": "简述说话情绪或风格，如 开心、温柔轻声、带点调侃",
            "gemini": "简短描述说话语气，如 Say cheerfully、Whisper softly",
        }.get(proto, "简述声音变化，如轻声带笑、尾音上扬，避免动作描写")
        locked = bool(self.plans.voice.get("emotion"))
        kind = capabilities(proto, model_name, url=source.get("base_url") or "",
                            voice=source.get("voice_id") or "") if role else ""
        fields = None
        if role:
            fields = dynamic_fields(role, kind, locked, profile.get("speed", False),
                                    self.plans.voice.get("extra") or {})
        try:
            self._require_single_round_fields(req, fields, smart=enable_smart)
        except (AttributeError, KeyError, TypeError, copy.Error) as exc:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 无法设置单轮必填项，保留原工具 ({type(exc).__name__})")
        if role:
            emotion_hint = "台词不要插入演绎标签。"
            if role["mode"] == "fixed":
                emotion_hint += self._fixed_guidance()
            elif fields:
                emotion_hint += "结合人设和对话自然演绎，" + LEVELS[role["level"]]["hint"] + "。"
                if role["hint"]:
                    emotion_hint += "仅用于语音表现的要求：" + role["hint"]
        else:
            if profile and not profile.get("emotion", True):
                emotion_hint = "当前语音服务不支持情绪调节，emotion 留空。"
            elif locked:
                emotion_hint = "已固定语气，emotion 留空。"
            else:
                emotion_hint = f"emotion 随语境填写，{style}。"
            if profile.get("speed", True):
                emotion_hint += "speed 是倍率，平常 1，安慰 0.85~0.95，兴奋 1.05~1.15。"
            else:
                emotion_hint += "当前语音服务不支持变速，speed 保持 1。"
        static_prompt = TOOL_CALLING_PROMPT_TEMPLATE.format(
            lang_hint=lang_hint,
            decision_hint=decision_hint,
            emotion_hint=emotion_hint,
            reply_hint=reply_hint,
        )
        if split_mode:
            static_prompt += self._bilingual_guidance(lang)
        self._inject_prompt_to_request(req, static_prompt, dynamic=False)

    def _suppress_voice_turn(
        self,
        event: AstrMessageEvent,
        req: ProviderRequest,
        reason: str,
        *,
        enable_tool: bool,
        enable_smart: bool,
        split_mode: bool,
        lang: str,
        category: str = "",
    ) -> None:
        """抑制本轮发声：
        - 工具模式下保持 tools 定义与静态 system_prompt 恒定不变（避免打穿服务端 KV-Cache），
          改由末尾临时块提示模型不调工具，并在 send_voice_message 入口用 Python 硬门卫兜底拦截；
        - 默认标签模式下照常移除工具且零注入。
        """
        setattr(event, "_btts_trigger", False)
        setattr(event, "_btts_tool_blocked_reason", reason)
        resolved_category = category or (
            "cooldown" if "冷却" in reason
            else "probability" if reason == "本轮为纯文本轮次" else "invite"
        )
        self._decision(event, resolved_category)
        if not enable_tool:
            self._disable_voice_tool_in_request(req)
            return

        self._inject_static_tool_prompt(
            req,
            enable_smart=enable_smart,
            split_mode=split_mode,
            lang=lang,
        )
        self._inject_prompt_to_request(
            req,
            f"[语音状态] 本轮禁止发语音（{reason}），请直接输出纯文本回复，不要调用 `send_voice_message`。",
            dynamic=True,
        )

    def _decision(self, event, category):
        if not getattr(event, "_btts_decision_recorded", False):
            self.rhythm.decisions[category] += 1
            self.rhythm.trace("decision", category)
            event._btts_decision_recorded = True

    @staticmethod
    def _draw(event, probability):
        if not hasattr(event, "_btts_draw"):
            event._btts_draw = random.random()
        return event._btts_draw < probability / 100.0

    def block_voice_request(self, event, req, reason):
        event._btts_trigger = False
        self._decision(event, reason)
        event._btts_tool_blocked_reason = "当前会话未启用语音"
        self._disable_voice_tool_in_request(req)

    async def inject_voice_prompt_scoped(self, event, req):
        self.sessions.record_session_from_event(event)
        has_sent_body = bool(
            getattr(event, "_btts_has_narration", False)
            or getattr(event, "_btts_narration_sent", False)
            or getattr(event, "_btts_narration_inflight", False)
            or getattr(event, "_btts_sent_result", None) is not None
        )
        if getattr(event, "_btts_score_rejected", False):
            if self.plans.get_enable_advanced_tts():
                self._inject_static_tool_prompt(
                    req,
                    enable_smart=self.plans.get_enable_smart_judge(),
                    split_mode=self.plans.is_split_language_mode(),
                    lang=self.plans.get_target_language(),
                )
                score_hint = (
                    "[语音状态] 本轮评分未达门槛，不要重复已发送的正文，不要再次调用 `send_voice_message`。"
                    if has_sent_body
                    else "[语音状态] 本轮评分未达门槛，请直接输出纯文本回复，不要再次调用 `send_voice_message`。"
                )
                self._inject_prompt_to_request(req, score_hint, dynamic=True)
            else:
                self._disable_voice_tool_in_request(req)
                self._inject_prompt_to_request(req, "本轮已决定仅回复文字，不要附带语音标签。", dynamic=True)
            return

        # 工具调用重入保护：本轮已通过工具发送过语音，保持静态 system_prompt 不破坏 KV-Cache，
        # 且绝不覆写 _btts_trigger、不再复查冷却或重抽概率。
        if getattr(event, "_btts_tool_sent", False):
            if self.plans.get_enable_advanced_tts():
                self._inject_static_tool_prompt(
                    req,
                    enable_smart=self.plans.get_enable_smart_judge(),
                    split_mode=self.plans.is_split_language_mode(),
                    lang=self.plans.get_target_language(),
                )
                if self.plans.get_output_mode() == "voice_only":
                    done_hint = (
                        "[语音状态] 本轮语音已发送。当前为「仅发语音」模式，请直接结束本轮回复，不要再次调用 `send_voice_message`，也不要输出多余文字。"
                    )
                elif has_sent_body:
                    done_hint = "[语音状态] 本轮语音已安排，不要重复已发送的正文，不要再次调用 `send_voice_message`。"
                else:
                    done_hint = "[语音状态] 本轮语音已安排，请直接输出简短的文字回复，不要再次调用 `send_voice_message`。"
                self._inject_prompt_to_request(req, done_hint, dynamic=True)
            return

        if not self.plans.voice_enabled() or not self.plans.still_allowed(event):
            reason = ("disabled" if not self.plans.config.get("enable", True) else
                      "muted_plan" if self.plans.voice.get("_muted") else
                      "unmatched" if self.plans.voice.get("_source") == "未匹配方案" else
                      "incomplete" if not self.plans.voice_enabled() else "changed")
            self.block_voice_request(event, req, reason)
            return

        transcript = self.rhythm.quoted_transcript(event)
        if transcript:
            self._inject_prompt_to_request(
                req, f"[引用语音上下文] 用户正在回复你发送的语音，原台词为：「{transcript}」",
                dynamic=True,
            )

        enable_tool = self.plans.get_enable_advanced_tts()
        enable_smart = self.plans.get_enable_smart_judge()
        tendency = self.plans.get_speak_tendency()
        prob = self.plans.get_speak_probability()
        split_mode = self.plans.is_split_language_mode()
        lang = self.plans.get_target_language()
        cooldown_active = self.plans.get_group_cooldown() > 0

        platform_ok, platform_reason, _ = check_delivery_allowed(event, self.plans.get_output_mode())
        if not platform_ok:
            self._suppress_voice_turn(
                event,
                req,
                platform_reason,
                enable_tool=enable_tool,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
                category="unsupported_platform",
            )
            return

        user_msg = (getattr(event, "message_str", "") or getattr(req, "prompt", "") or "").strip()
        setattr(event, "_btts_user_msg", user_msg)

        rkey = self.rhythm.get_rhythm_key(event)
        state = self.rhythm.get_rhythm_state(rkey)
        force_speak = self.rhythm.detect_voice_intent(user_msg) == "speak"
        event._btts_force_speak = force_speak

        if self.rhythm.is_group_in_cooldown(event):
            self._suppress_voice_turn(
                event,
                req,
                "群聊语音冷却中",
                enable_tool=enable_tool,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
            )
            return

        is_voice_in = self.rhythm.is_incoming_voice_event(event)
        active_rate = tendency if enable_smart else prob
        if active_rate <= 0 and not force_speak:
            self._suppress_voice_turn(
                event,
                req,
                "应邀模式仅在明确要求语音时发声"
                if enable_smart
                else "触发概率为 0%，仅在明确要求语音时发声",
                enable_tool=enable_tool,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
            )
            return

        if enable_smart:
            threshold, reasons = self.rhythm.compute_effective_threshold(
                tendency, state, is_voice_in=is_voice_in, force_speak=force_speak
            )
            setattr(event, "_btts_threshold", threshold)
            label, effect = self.plans.get_tendency_tier(tendency)
            reason = "、".join(reasons) or "常规节奏"
            rhythm = f"[语音节奏] {label}（{effect}）。{reason}，本轮门槛 {threshold}/5，低于门槛只发文字。"

        if enable_tool:
            if not enable_smart:
                triggered = force_speak or prob >= 100 or (prob > 0 and self._draw(event, prob))
                if not triggered:
                    if not getattr(event, "_btts_decision_recorded", False):
                        self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                    self._suppress_voice_turn(
                        event,
                        req,
                        "本轮为纯文本轮次",
                        enable_tool=True,
                        enable_smart=False,
                        split_mode=split_mode,
                        lang=lang,
                    )
                    return

            self._decision(event, "eligible")
            setattr(event, "_btts_trigger", "tool_calling")
            setattr(event, "_btts_tool_blocked_reason", "")
            self._inject_static_tool_prompt(
                req,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
            )
            if enable_smart:
                rhythm_line = (
                    "[语音指令] 用户明确要求发语音，本轮请务必调用 `send_voice_message` 发送语音。"
                    if force_speak
                    else rhythm + "达到门槛就调用 `send_voice_message`。"
                )
            else:
                rhythm_line = (
                    "[语音指令] 本轮已触发语音回复，请务必先调用 `send_voice_message` 发送一条语音。"
                )
            rhythm_line += (
                " 单独发声时只调用一次，reply_text、text 均非空。"
            )
            self._inject_prompt_to_request(req, rhythm_line, dynamic=True)
            return

        # 未开启工具调用：移除 send_voice_message，走零延迟一轮标签输出
        self._disable_voice_tool_in_request(req)

        if enable_smart:
            self._decision(event, "eligible")
            setattr(event, "_btts_trigger", "self_smart")
            custom_rule = (
                self.plans.get_custom_judge_rules() if self.plans.get_enable_custom_judge() else ""
            )
            custom_rule_line = f" 附加自定义规则：{custom_rule}" if custom_rule else ""
            injected = (
                self._build_split_prompt(lang, self_decide=True)
                if split_mode
                else SMART_SELF_SAME_LANG_PROMPT.format(custom_rule_line=custom_rule_line)
            )
            self._inject_prompt_to_request(
                req, injected + self._fixed_guidance(), dynamic=cooldown_active or tendency <= 0
            )
            if force_speak:
                self._inject_prompt_to_request(
                    req,
                    '[语音指令] 用户明确要求发语音，本轮请在末尾附带 `<voice score="5">...</voice>` 口语台词。',
                    dynamic=True,
                )
            else:
                self._inject_prompt_to_request(req, rhythm, dynamic=True)
        else:
            triggered = force_speak or prob >= 100 or (prob > 0 and self._draw(event, prob))
            first = not getattr(event, "_btts_decision_recorded", False)
            self._decision(event, "eligible" if triggered else "probability")
            setattr(event, "_btts_trigger", triggered)
            if not triggered:
                if first:
                    self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                return
            injected = (
                self._build_split_prompt(lang, self_decide=False) if split_mode else SAME_LANG_SPLIT_PROMPT
            )
            is_dynamic = cooldown_active or prob < 100
            self._inject_prompt_to_request(req, injected + self._fixed_guidance(), dynamic=is_dynamic)
