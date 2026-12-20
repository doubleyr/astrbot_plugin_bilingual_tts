"""Prepare tool and plain reply prompts without changing normal history."""

from __future__ import annotations

import copy
import random
import re
import time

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
    TEMP_MUTE_DURATION_SEC,
    TEMP_MUTE_TURNS,
    TOOL_CALLING_PROMPT_TEMPLATE,
    UNCLOSED_TAG_PATTERN,
    VOICE_MARKER_PATTERN,
    VOICE_RUBRIC,
    VOICE_TAG_PATTERN,
)
from .plans import VoicePlans
from .rhythm import ConversationRhythm
from .sessions import SessionDirectory


class PromptBuilder:
    def __init__(self, *, plans: VoicePlans, rhythm: ConversationRhythm, sessions: SessionDirectory):
        self.plans = plans
        self.rhythm = rhythm
        self.sessions = sessions

    def _build_split_prompt(self, lang: str, self_decide: bool) -> str:
        custom_tpl = self.plans.get_custom_prompt_template()
        custom_rule = self.plans.get_custom_judge_rules() if self.plans.get_enable_custom_judge() else ""
        custom_rule_line = f" 附加自定义规则：{custom_rule}" if custom_rule else ""
        if custom_tpl:
            try:
                base = custom_tpl.format(lang=lang)
            except Exception:
                base = DEFAULT_PROMPT_TEMPLATE.format(lang=lang)
            if self_decide:
                base += (
                    f"\n5. {VOICE_RUBRIC}达到本轮门槛时"
                    '附带 `<voice score="1~5">...</voice>` 标签。' + custom_rule_line
                )
            return base
        if self_decide:
            return SMART_SELF_SPLIT_TEMPLATE.format(lang=lang, custom_rule_line=custom_rule_line)
        return DEFAULT_PROMPT_TEMPLATE.format(lang=lang)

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
        has_voice_tag = "<voice" in lower or "<jp" in lower or bool(VOICE_TAG_PATTERN.search(raw_text))
        has_marker = bool(VOICE_MARKER_PATTERN.search(raw_text))
        if not has_voice_tag and not has_marker:
            return [], False, False, raw_text, 3

        segments: list[str] = []
        scores: list[int] = []
        if has_voice_tag:
            for score_str, body in VOICE_TAG_PATTERN.findall(raw_text):
                s = body.strip()
                if s:
                    segments.append(s)
                    if score_str and score_str.isdigit():
                        scores.append(max(1, min(5, int(score_str))))

        max_score = max(scores) if scores else 3
        cleaned = VOICE_TAG_PATTERN.sub("", raw_text)
        cleaned = UNCLOSED_TAG_PATTERN.sub("", cleaned)
        cleaned = VOICE_MARKER_PATTERN.sub("", cleaned).strip()
        if not cleaned and not segments and (has_voice_tag or has_marker):
            # Empty and broken tag-only replies need a readable fallback in history as well as chat.
            plain = re.sub(r"</?(?:voice|jp)\b[^>]*(?:>|$)", "", raw_text, flags=re.I)
            cleaned = VOICE_MARKER_PATTERN.sub("", plain).strip() or "这次没收到有效台词，请再试一次。"
        return segments, has_voice_tag, has_marker, cleaned, max_score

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
    def _require_single_round_fields(req: ProviderRequest):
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
        try:
            self._require_single_round_fields(req)
        except (AttributeError, KeyError, TypeError, copy.Error) as exc:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 无法设置单轮必填项，保留原工具 ({type(exc).__name__})")
        reply_hint = (
            "本轮最多调用一次语音工具。只需语音工具时，在同一次调用中提交两个非空字段："
            "reply_text 是给用户的完整正文，使用正常聊天语言，不含语音标签；"
            "text 是一句简短的口语台词，表达情绪即可。多人、多项内容都写进正文，语音只说一句。"
            "不要另写过场白。若还需其他工具，reply_text 填空字符串，按工具结果继续回复。"
        )
        if split_mode and lang == "日语":
            reply_hint += (
                ' 参数示例（中文聊天时）：{"reply_text":"今天辛苦啦，快去休息吧！",'
                '"text":"お疲れさま！","language":"日语","speed":1.0}。'
            )
        if enable_smart:
            custom_rule = (
                f" 附加规则：{self.plans.get_custom_judge_rules()}"
                if self.plans.get_enable_custom_judge() and self.plans.get_custom_judge_rules()
                else ""
            )
            decision_hint = f"{VOICE_RUBRIC}遵守末尾的语音状态、节奏或指令。{custom_rule}"
        else:
            decision_hint = "严格遵守末尾 [语音状态] / [语音指令] 提示决定本轮是否调用工具。"

        lang_hint = f"自然{lang}" if split_mode else "与正文相同的"
        custom_model = self.plans.get_active_custom_tts_model()
        proto = custom_model.get("protocol") if custom_model else self.plans.voice.get("_protocol")
        if proto:
            if proto == "fish_audio":
                emotion_hint = (
                    "每次调用请务必结合台词语境主动填写 `emotion`（用简洁英文情绪/语气词，如 "
                    "happy、excited、gentle、shy、proud、sad、angry、surprised、whispering、sarcastic、calm，不要加括号），"
                    "并可按情绪微调 `speed`（如兴奋/吐槽 1.05~1.15，温柔/低落 0.85~0.95，常规 1.0）。"
                )
            elif proto == "minimax":
                emotion_hint = (
                    "每次调用请务必结合台词语境填写 `emotion`（仅限 7 种枚举：happy、sad、angry、fearful、disgusted、surprised、calm），"
                    "并可按情绪微调 `speed`（0.85~1.15，常规 1.0）。"
                )
            else:
                emotion_hint = (
                    "每次调用请务必结合台词语境主动填写 `emotion`（用简短自然的听觉化语气描述，侧重音高、停顿、气声与节奏而非抽象标签，"
                    "如「轻快带笑意、尾音微微上扬」「压低声音、语速放慢带点气声」「略带傲娇吐槽、前半句偏快」），"
                    "并可按情绪微调 `speed`（0.85~1.15，常规 1.0）。"
                )
        else:
            emotion_hint = "可按语境填写 `emotion` 与 `speed` 参数。"

        if self.plans.voice.get("emotion"):
            emotion_hint = "已固定语气，emotion 留空，可按语境微调 speed（0.85~1.15）。"
        static_prompt = TOOL_CALLING_PROMPT_TEMPLATE.format(
            lang_hint=lang_hint,
            decision_hint=decision_hint,
            emotion_hint=emotion_hint,
            reply_hint=reply_hint,
        )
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
    ) -> None:
        """抑制本轮发声：
        - 工具模式下保持 tools 定义与静态 system_prompt 恒定不变（避免打穿服务端 KV-Cache），
          改由末尾临时块提示模型不调工具，并在 send_voice_message 入口用 Python 硬门卫兜底拦截；
        - 默认标签模式下照常移除工具且零注入。
        """
        setattr(event, "_btts_trigger", False)
        setattr(event, "_btts_tool_blocked_reason", reason)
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

    async def inject_voice_prompt_scoped(self, event, req):
        self.sessions.record_session_from_event(event)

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
                done_hint = (
                    "[语音状态] 本轮语音已发送。当前为「仅发语音」模式，请直接结束本轮回复，不要再次调用 `send_voice_message`，也不要输出多余文字。"
                    if self.plans.get_output_mode() == "voice_only"
                    else "[语音状态] 本轮语音已发送，请直接输出简短的文字回复，不要再次调用 `send_voice_message`。"
                )
                self._inject_prompt_to_request(req, done_hint, dynamic=True)
            return

        # 引用语音还原：若用户引用了近期发出的语音条且未带文字，把原台词以临时上下文喂回
        if self.rhythm.extract_quoted_voice_flag(event):
            last_transcript = self.rhythm.get_latest_voice_transcript(event)
            if last_transcript:
                self._inject_prompt_to_request(
                    req,
                    f"[引用语音上下文] 用户正在回复你刚才发送的语音消息，原台词为：「{last_transcript}」",
                    dynamic=True,
                )

        if not self.plans.voice_enabled() or not self.plans.is_event_allowed(event):
            setattr(event, "_btts_trigger", False)
            setattr(event, "_btts_tool_blocked_reason", "当前会话未启用语音")
            self._disable_voice_tool_in_request(req)
            return

        enable_tool = self.plans.get_enable_advanced_tts()
        enable_smart = self.plans.get_enable_smart_judge()
        tendency = self.plans.get_speak_tendency()
        prob = self.plans.get_speak_probability()
        split_mode = self.plans.is_split_language_mode()
        lang = self.plans.get_target_language()
        cooldown_active = self.plans.get_group_cooldown() > 0

        user_msg = (getattr(event, "message_str", "") or getattr(req, "prompt", "") or "").strip()
        setattr(event, "_btts_user_msg", user_msg)

        rkey = self.rhythm.get_rhythm_key(event)
        state = self.rhythm.get_rhythm_state(rkey)
        now = time.monotonic()
        intent = self.rhythm.detect_voice_intent(user_msg)
        force_speak = False
        setattr(event, "_btts_force_speak", False)

        if intent == "mute":
            state["mute_until"] = now + TEMP_MUTE_DURATION_SEC
            state["mute_turns"] = TEMP_MUTE_TURNS
            state["boost_until"] = 0.0
            state["boost_turns"] = 0
            state["last_updated"] = now
            self._suppress_voice_turn(
                event,
                req,
                "临时静音中",
                enable_tool=enable_tool,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
            )
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 检测到静音意图，本会话已进入临时静音。")
            return
        if intent == "speak":
            state["mute_until"] = 0.0
            state["mute_turns"] = 0
            force_speak = True
            setattr(event, "_btts_force_speak", True)
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 检测到开口意图，已解除临时静音，仍受群冷却限制。")

        is_muted = int(state.get("mute_turns") or 0) > 0 and now < float(state.get("mute_until") or 0.0)
        if is_muted:
            if not getattr(event, "_btts_mute_decremented", False):
                state["mute_turns"] = max(0, int(state["mute_turns"]) - 1)
                if state["mute_turns"] == 0:
                    state["mute_until"] = 0.0
                setattr(event, "_btts_mute_decremented", True)
            self._suppress_voice_turn(
                event,
                req,
                "临时静音中",
                enable_tool=enable_tool,
                enable_smart=enable_smart,
                split_mode=split_mode,
                lang=lang,
            )
            return

        # 冷却期仍要处理临时静音、解除及轮次计数，但不放行语音。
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
                triggered = force_speak or prob >= 100 or (prob > 0 and random.random() < prob / 100.0)
                if not triggered:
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
                " 如决定发声且无需其他工具，只调用一次，同时填好 reply_text（完整正文）"
                "和 text（一句短台词），两项都不能为空。"
            )
            self._inject_prompt_to_request(req, rhythm_line, dynamic=True)
            return

        # 未开启工具调用：移除 send_voice_message，走零延迟一轮标签输出
        self._disable_voice_tool_in_request(req)

        if enable_smart:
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
            self._inject_prompt_to_request(req, injected, dynamic=cooldown_active)
            if force_speak:
                self._inject_prompt_to_request(
                    req,
                    '[语音指令] 用户明确要求发语音，本轮请在末尾附带 `<voice score="5">...</voice>` 口语台词。',
                    dynamic=True,
                )
            else:
                self._inject_prompt_to_request(req, rhythm, dynamic=True)
        else:
            triggered = force_speak or prob >= 100 or (prob > 0 and random.random() < prob / 100.0)
            setattr(event, "_btts_trigger", triggered)
            if not triggered:
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                return
            injected = (
                self._build_split_prompt(lang, self_decide=False) if split_mode else SAME_LANG_SPLIT_PROMPT
            )
            is_dynamic = cooldown_active or prob < 100 or force_speak
            self._inject_prompt_to_request(req, injected, dynamic=is_dynamic)
