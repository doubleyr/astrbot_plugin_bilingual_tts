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
        text = re.sub(r"</?voice\b[^>]*>", "", template, flags=re.I)
        return "\n在满足上述完整性和格式要求的前提下，按以下双语要求措辞。\n" + text.replace("{lang}", lang)

    @staticmethod
    def _set_prompt(req: ProviderRequest, rules="", context=""):
        """Replace only this plugin's contribution when the same request is prepared again."""
        system = req.system_prompt or ""
        parts = getattr(req, "extra_user_content_parts", None)
        pos, previous, old_part = getattr(req, "_btts_prompt", (len(system), "", None))
        if not previous and not rules:
            return

        # Never mutate the host's list in place or identify our part by its
        # text. Other plugins and the user can supply identical content.
        part = None
        if context and TextPart is not None and isinstance(parts, list):
            part = TextPart(text=context)
            if callable(getattr(part, "mark_as_temp", None)):
                part = part.mark_as_temp() or part
        elif context:
            rules += "\n\n" + context
        if isinstance(parts, list) and (old_part is not None or part is not None):
            parts = list(parts)
            slot = len(parts)
            if old_part is not None:
                slot = next((i for i, item in enumerate(parts) if item is old_part), slot)
            parts[slot:slot + 1] = [part] if part is not None else []
            req.extra_user_content_parts = parts

        # Preserve text appended after us, even in older hosts that need
        # the dynamic instruction in system_prompt.
        if previous and not system.startswith(previous, pos):
            pos = system.find(previous)
        if not previous or pos < 0:
            pos = len(system)
        block = ("\n\n" if pos and rules else "") + rules
        req.system_prompt = system[:pos] + block + system[pos + len(previous):]
        req._btts_prompt = (pos, block, part)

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
                    description="完整正文，不含语音标签。",
                ),
                "text": dict(type="string", description=script_hint),
            }
            if smart:
                props["score"] = dict(type="integer", minimum=1, maximum=5,
                                      description="本轮场景评分。")
            local_tool = copy.copy(tool)
            local_tool.parameters = {
                "type": "object", "properties": props, "required": list(props), "additionalProperties": False,
            }
            local_tool.description = "一次提交完整正文和台词，由插件决定是否合成语音。"
            local_set = copy.copy(tool_set)
            local_set.tools = list(tools)
            local_set.tools[index] = local_tool
            req.func_tool = local_set
            return

    def _static_rules(self, req: ProviderRequest, *, tool: bool, smart: bool) -> str:
        """Keep all constraints in the prompt even when the host strips tool descriptions."""
        plans = self.plans
        split = plans.is_split_language_mode()
        lang = plans.get_target_language() if split else "与正文相同的语言"
        hint, guidance = VOICE_ONLY_SCRIPT if plans.get_output_mode() == "voice_only" else COMPANION_SCRIPT
        if tool:
            try:
                self._configure_voice_tool(req, smart=smart, script_hint=hint)
            except (AttributeError, TypeError, copy.Error) as exc:
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 无法设置单轮必填项，保留原工具 ({type(exc).__name__})")
            prompt = TOOL_CALLING_PROMPT_TEMPLATE.format(score="按实际场景填整数 score（1–5）。" if smart else "")
        else:
            self._disable_voice_tool_in_request(req)
            tag = ('`<voice score="3">台词</voice>`。3 是问候示例，按实际场景填 1–5 的整数。'
                   if smart else '`<voice>台词</voice>`。')
            prompt = SIMPLE_PROMPT_TEMPLATE.format(tag=tag)
        if smart:
            prompt += "\n" + VOICE_RUBRIC
            if plans.get_enable_custom_judge() and (rule := plans.get_custom_judge_rules()):
                prompt += f"附加评分规则为“{rule}”。"
        prompt += f"\n台词用{lang}，符合人设，最多 {plans.get_max_voice_length()} 字。用自然口语，不写动作、链接或代码。"
        prompt += hint + guidance
        if split:
            prompt += self._bilingual_guidance(lang)
        return prompt

    def _decision(self, event, category, *, probability=None, draw=None):
        state = reply_state(event)
        if state.decision:
            return
        state.decision = category
        self.rhythm.decisions[category] += 1
        step(event, "decision", category, start=state.deciding,
             outcome=None if category == "eligible" else category,
             threshold=state.threshold, probability=probability, draw=draw)

    def _decide_once(self, event, state, smart):
        if state.decision:
            return
        allowed, reason, _ = check_delivery_allowed(event)
        if not allowed:
            state.blocked = reason
            self._decision(event, "unsupported_platform")
        elif self.rhythm.is_group_in_cooldown(event):
            state.blocked = "群聊合成冷却中"
            self._decision(event, "cooldown")
        elif smart:
            state.threshold = self.plans.get_speak_tendency()
            self._decision(event, "eligible")
        else:
            chance = self.plans.get_speak_probability()
            draw = random.random() if 0 < chance < 100 else None
            if chance == 0 or (draw is not None and draw >= chance / 100):
                state.blocked = "本轮未抽中"
            self._decision(event, "probability" if state.blocked else "eligible", probability=chance, draw=draw)

    def block_voice_request(self, event, req, reason):
        state = reply_state(event)
        state.mode = ""
        state.blocked = "当前会话未启用语音"
        self._decision(event, reason)
        self._set_prompt(req)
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
        rules = self._static_rules(req, tool=tool, smart=smart)
        # The prompt owns the controls even on a text-only draw.
        state.mode = "tool" if tool else "simple"
        if state.tool_sent or state.attempted:
            hint = ("本轮语音已处理，不要重复已发送的正文，不要再次调用语音工具。"
                    if state.tool_sent else "本轮只回文字，不再调用语音工具或附加语音标签。")
            self._set_prompt(req, rules, "[语音状态] " + hint)
            return

        self._decide_once(event, state, smart)
        if state.blocked:
            hint = f"[语音状态] 本轮只回文字（{state.blocked}），不要调用语音工具或附加语音标签。"
        else:
            # Only the plugin applies the threshold, after receiving the complete reply.
            hint = ("[语音指令] 本轮必须同时提交完整正文、台词和评分，低分也要提交。由插件决定是否发声。"
                    if smart else "[语音指令] 本轮必须同时提交完整正文和台词。")
        quote = self.rhythm.match_quote(event)
        if quote:
            hint = f"[引用语音上下文] 用户正在回复你发送的语音，原台词为：「{quote.text}」\n{hint}"
        self._set_prompt(req, rules, hint)
        if quote:
            quote_matched(event, quote.turn)
