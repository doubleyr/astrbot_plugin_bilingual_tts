"""Prepare tool and plain reply prompts without changing normal history."""

from __future__ import annotations

import copy
import random
import re

from astrbot.api import logger
from astrbot.api.provider import ProviderRequest

from ..compat import TextPart
from ..defaults import (
    COMPANION_SCRIPT,
    PLUGIN_DISPLAY_NAME,
    SIMPLE_PROMPT_TEMPLATE,
    TOOL_CALLING_PROMPT_TEMPLATE,
    VOICE_ONLY_SCRIPT,
    VOICE_RUBRIC,
)
from .diagnostics import quote_matched, step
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
        return "\n在满足上述完整性和格式要求的前提下，按以下双语要求措辞。\n" + text.replace("{lang}", lang)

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
    def _configure_voice_tool(req: ProviderRequest, *, smart: bool, script_hint: str):
        """Build a request-local schema. AstrBot can share both tools and parameters."""
        tool_set = getattr(req, "func_tool", None)
        tools = getattr(tool_set, "tools", None)
        if not isinstance(tools, list):
            return
        for index, tool in enumerate(tools):
            if getattr(tool, "name", None) != "send_voice_message":
                continue
            props = {
                "reply_text": dict(
                    type="string",
                    description="正常聊天语言的完整正文，不含语音标签。仅在还需要其他工具时填写空字符串。",
                ),
                "text": dict(type="string", description=script_hint),
            }
            if smart:
                props["score"] = dict(type="integer", minimum=1, maximum=5,
                                      description="根据完整回复评估发声场景，填 1 至 5 的整数。")
            local_tool = copy.copy(tool)
            local_tool.parameters = {
                "type": "object", "properties": props, "required": list(props), "additionalProperties": False,
            }
            local_tool.description = (
                "按语音指令决定是否发声。每轮最多调用一次，同时提交完整正文 reply_text 和语音台词 text。"
            )
            local_set = copy.copy(tool_set)
            local_set.tools = list(tools)
            local_set.tools[index] = local_tool
            req.func_tool = local_set
            return

    def _inject_static_prompt(self, req: ProviderRequest, *, tool: bool, smart: bool):
        """Both generation paths use the same output contract, independent of this turn's decision."""
        plans = self.plans
        split = plans.is_split_language_mode()
        lang = plans.get_target_language() if split else "与正文相同的语言"
        script_hint = (
            f"用{lang}写自然、贴合人设的口语台词，最多 {plans.get_max_voice_length()} 字。"
            "不写动作描写、链接或代码。不要在正文中另附台词。"
        )
        script_hint += VOICE_ONLY_SCRIPT if plans.get_output_mode() == "voice_only" else COMPANION_SCRIPT
        decision_hint = "遵守本轮的语音指令。"
        if smart:
            decision_hint = VOICE_RUBRIC
            if plans.get_enable_custom_judge() and (rule := plans.get_custom_judge_rules()):
                decision_hint += f" 附加评分规则为“{rule}”。"
            decision_hint += "达到本轮门槛时才发声，并如实填写 score（1 至 5 的整数）。"
        if tool:
            try:
                self._configure_voice_tool(req, smart=smart, script_hint=script_hint)
            except (AttributeError, TypeError, copy.Error) as exc:
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 无法设置单轮必填项，保留原工具 ({type(exc).__name__})")
            prompt = TOOL_CALLING_PROMPT_TEMPLATE.format(decision_hint=decision_hint, script_hint=script_hint)
        else:
            self._disable_voice_tool_in_request(req)
            prompt = SIMPLE_PROMPT_TEMPLATE.format(
                decision_hint=decision_hint, script_hint=script_hint,
                tag='<voice score="1~5">' if smart else "<voice>",
            )
        if split:
            prompt += self._bilingual_guidance(lang)
        self._inject_prompt_to_request(req, prompt, dynamic=False)

    def _decision(self, event, category):
        state = reply_state(event)
        if state.decision:
            return
        state.decision = category
        self.rhythm.decisions[category] += 1
        step(event, "decision", category, start=state.deciding,
             outcome=None if category == "eligible" else category,
             threshold=state.threshold, probability=state.probability,
             draw=state.draw)

    def block_voice_request(self, event, req, reason):
        state = reply_state(event)
        state.mode = ""
        state.blocked = "当前会话未启用语音"
        self._decision(event, reason)
        self._disable_voice_tool_in_request(req)

    async def inject_voice_prompt_scoped(self, event, req):
        self.sessions.record_session_from_event(event)
        state = reply_state(event)
        plans = self.plans
        if not plans.voice_enabled() or not plans.still_allowed(event):
            reason = ("disabled" if not plans.config.get("enable", True) else
                      "unmatched" if plans.voice.get("_source") == "未匹配方案" else
                      "incomplete" if not plans.voice_enabled() else "changed")
            self.block_voice_request(event, req, reason)
            return

        tool = plans.get_enable_advanced_tts()
        smart = plans.get_enable_smart_judge()
        self._inject_static_prompt(req, tool=tool, smart=smart)

        if state.tool_sent or state.attempted:
            hint = ("本轮语音已处理，不要重复已发送的正文，不要再次调用 `send_voice_message`。"
                    if state.tool_sent else "本轮只回复文字，不要再次调用语音工具或附加语音标签。")
            self._inject_prompt_to_request(req, "[语音状态] " + hint, dynamic=True)
            return

        if quote := self.rhythm.match_quote(event):
            self._inject_prompt_to_request(
                req, f"[引用语音上下文] 用户正在回复你发送的语音，原台词为：「{quote.text}」",
                dynamic=True,
            )
            quote_matched(event, quote.turn)

        if not state.decision:
            allowed, reason, _ = check_delivery_allowed(event)
            if not allowed:
                state.blocked = reason
                self._decision(event, "unsupported_platform")
            elif self.rhythm.is_group_in_cooldown(event):
                state.blocked = "群聊语音冷却中"
                self._decision(event, "cooldown")
            elif smart:
                state.threshold = self.rhythm.threshold(plans.get_speak_tendency())
                self._decision(event, "eligible")
            else:
                state.probability = plans.get_speak_probability()
                if 0 < state.probability < 100:
                    state.draw = random.random()
                if state.probability == 0 or (state.draw is not None and state.draw >= state.probability / 100):
                    state.blocked = "本轮未抽中"
                self._decision(event, "probability" if state.blocked else "eligible")

        if state.blocked:
            self._inject_prompt_to_request(
                req, f"[语音状态] 本轮只回文字（{state.blocked}），不要调用语音工具或附加语音标签。",
                dynamic=True,
            )
            return

        state.mode = "tool" if tool else "simple"
        rule = (f"按场景评分，达到 {state.threshold}/5 才可发声。" if smart
                else "本轮可以发声。")
        rule += "不适合发声时直接回复文字。"
        self._inject_prompt_to_request(req, "[语音指令] " + rule, dynamic=True)
