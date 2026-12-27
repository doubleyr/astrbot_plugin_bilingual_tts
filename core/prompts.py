"""Prepare tool and plain reply prompts without changing normal history."""

from __future__ import annotations

import copy
import random
import re

from astrbot.api import logger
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
    VOICE_RUBRIC,
)
from ..providers import effective_profile
from .diagnostics import step
from .expression import EMOTIONS, LEVELS, capabilities, dynamic_fields
from .plans import VoicePlans
from .platforms import check_delivery_allowed
from .rhythm import ConversationRhythm
from .sessions import SessionDirectory
from .turn import reply_state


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
                if extra_parts and getattr(extra_parts[-1], "text", None) == injected:
                    return
                part = TextPart(text=injected)
                if hasattr(part, "mark_as_temp") and callable(part.mark_as_temp):
                    marked = part.mark_as_temp()
                    if marked is not None:
                        part = marked
                extra_parts.append(part)
                return

        if req.system_prompt and req.system_prompt.endswith(injected):
            return
        if req.system_prompt:
            req.system_prompt = f"{req.system_prompt}\n\n{injected}"
        else:
            req.system_prompt = injected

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
            params["required"] = [k for k in params.get("required", []) if k not in dynamic and k not in ("score", "voice_intent")]
            props["voice_intent"] = dict(type="string", enum=["normal", "request", "refuse"],
                description="仅本轮用户明确要求语音填 request，拒绝填 refuse，其他填 normal。")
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
            "本轮用户要求用声音回答时填 voice_intent=request，可跳过概率和评分。用户不方便听或只要文字时直接回复文字，不调工具。"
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
            decision_hint = f"{VOICE_RUBRIC}调用时如实填写 score（1 至 5 的整数），插件会核对门槛。遵守末尾的语音指令。{custom_rule}"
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

    def _decision(self, event, category):
        state = reply_state(event)
        if state.decision:
            return
        state.decision = category
        self.rhythm.decisions[category] += 1
        step(event, "decision", category, start=state.deciding,
             outcome=None if category == "eligible" else category,
             threshold=state.threshold, probability=state.probability,
             draw=state.draw, intent=state.intent)

    def block_voice_request(self, event, req, reason):
        state = reply_state(event)
        state.mode = ""
        state.blocked = "当前会话未启用语音"
        self._decision(event, reason)
        self._disable_voice_tool_in_request(req)

    def _choose_rule(self, event, smart):
        state = reply_state(event)
        if smart:
            state.threshold = self.rhythm.threshold(self.plans.get_speak_tendency())
            if state.threshold is None:
                state.invitation_only = "invite"
            rule = f"按场景评分，达到 {state.threshold}/5 时发语音。"
        else:
            state.probability = self.plans.get_speak_probability()
            if state.probability <= 0:
                state.invitation_only = "invite"
            elif state.probability < 100 and state.intent != "request":
                if state.draw is None:
                    state.draw = random.random()
                if state.draw >= state.probability / 100:
                    state.invitation_only = "probability"
            rule = "本轮已触发，请发一条语音。"
        if state.intent == "request":
            state.invitation_only = ""
            rule = "用户本轮要求语音，请发一条语音。"
        elif state.invitation_only:
            rule = "仅在用户本轮要求语音时发声，其他情况只发文字。"
        self._decision(event, state.invitation_only or "eligible")
        return rule

    def _simple_prompt(self, smart, split, lang):
        if split:
            base = self._build_split_prompt(lang, self_decide=smart)
        elif smart:
            custom = self.plans.get_custom_judge_rules() if self.plans.get_enable_custom_judge() else ""
            base = SMART_SELF_SAME_LANG_PROMPT.format(custom_rule_line=custom)
        else:
            base = SAME_LANG_SPLIT_PROMPT
        return base + "\n仅在本轮语音指令允许发声时附加台词，其他情况仅回复正文。" + self._fixed_guidance()

    async def inject_voice_prompt_scoped(self, event, req):
        self.sessions.record_session_from_event(event)
        state = reply_state(event)
        plans = self.plans
        if not plans.voice_enabled() or not plans.still_allowed(event):
            reason = ("disabled" if not plans.config.get("enable", True) else
                      "muted_plan" if plans.voice.get("_muted") else
                      "unmatched" if plans.voice.get("_source") == "未匹配方案" else
                      "incomplete" if not plans.voice_enabled() else "changed")
            self.block_voice_request(event, req, reason)
            return

        tool = plans.get_enable_advanced_tts()
        smart = plans.get_enable_smart_judge()
        split = plans.is_split_language_mode()
        lang = plans.get_target_language()
        # The static prefix and tool definition do not depend on this turn's
        # score, cooldown, draw or re-entry. Only the temporary instruction does.
        if tool:
            self._inject_static_tool_prompt(req, enable_smart=smart, split_mode=split, lang=lang)
        else:
            self._disable_voice_tool_in_request(req)

        if state.tool_sent or state.attempted:
            hint = ("本轮语音已处理，不要重复已发送的正文，不要再次调用 `send_voice_message`。"
                    if state.tool_sent else "本轮只回复文字，不要再次调用语音工具或附加语音标签。")
            self._inject_prompt_to_request(req, "[语音状态] " + hint, dynamic=True)
            return

        if transcript := self.rhythm.quoted_transcript(event):
            self._inject_prompt_to_request(
                req, f"[引用语音上下文] 用户正在回复你发送的语音，原台词为：「{transcript}」",
                dynamic=True,
            )

        if not state.decision:
            user_msg = getattr(event, "message_str", "") or getattr(req, "prompt", "") or ""
            state.intent = self.rhythm.detect_voice_intent(user_msg.strip())
            allowed, reason, _ = check_delivery_allowed(event, plans.get_output_mode())
            if not allowed:
                state.blocked = reason
                self._decision(event, "unsupported_platform")
            elif state.intent == "refuse":
                state.blocked = "用户要求只发文字"
                self._decision(event, "refuse")
            elif self.rhythm.is_group_in_cooldown(event):
                state.blocked = "群聊语音冷却中"
                self._decision(event, "cooldown")

        if state.blocked:
            if tool:
                self._inject_prompt_to_request(
                    req, f"[语音状态] 本轮禁止发语音（{state.blocked}），请直接输出纯文本回复，不要调用 `send_voice_message`。",
                    dynamic=True,
                )
            return

        state.mode = "tool" if tool else "simple"
        rule = self._choose_rule(event, smart)
        if tool:
            rule += "用户点名要语音时跳过评分门槛，填 voice_intent=request。发声时只调用一次 send_voice_message，reply_text、text 均非空。"
        else:
            self._inject_prompt_to_request(req, self._simple_prompt(smart, split, lang), dynamic=False)
            rule += '用户要求听语音时用 <voice intent="request">台词</voice>，跳过评分。其他情况按以上指令决定是否加标签。'
        self._inject_prompt_to_request(req, "[语音指令] " + rule + "若用户拒绝语音或不方便听，只回文字。", dynamic=True)
