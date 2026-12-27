"""Guard tool execution and single-turn completion."""

from __future__ import annotations

import math
import time
import uuid

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent

from ..compat import (
    Message,
    MessageChain,
    MessageCompleted,
    PlainOutput,
    TextPart,
    content_from_chain,
)
from ..defaults import PLUGIN_DISPLAY_NAME
from .diagnostics import content, model_done, step
from .platforms import check_delivery_allowed
from .prompts import PromptBuilder
from .synthesis import DeferredSpeech
from .turn import FinalBody, VoiceTurn, body_text, conflicting_voice, narration_of, voice_decision


class SpeechTool:
    def __init__(self, delivery):
        self.delivery = delivery
        self.plans = delivery.plans
        self.rhythm = delivery.rhythm

    async def begin_voice_turn(self, event: AstrMessageEvent, run_context):
        if not getattr(event, "_btts_trigger", None) and not getattr(
            event, "_btts_tool_blocked_reason", None
        ):
            return
        if MessageCompleted is None or TextPart is None:
            return
        ctx = getattr(run_context, "context", None)
        turn = getattr(ctx, "_output_turn", None)
        request = getattr(turn, "input", None)
        if (
            getattr(request, "event", None) is event
            and getattr(ctx, "send_to_user", False)
            and callable(getattr(turn, "emit", None))
            and hasattr(run_context, "run_end_reason")
            and isinstance(getattr(run_context, "messages", None), list)
        ):
            event._btts_turn = VoiceTurn(run_context, turn, tool_timeout=getattr(run_context, "tool_call_timeout", None))

    @staticmethod
    def before_tool(event, tool):
        state = getattr(event, "_btts_turn", None)
        if state is None:
            return
        if tool.name == "send_voice_message":
            state.tool_timeout = getattr(tool, "execution_timeout", None) or getattr(state.run, "tool_call_timeout", None)
            state.remember_notice(event.get_result())
            return
        # AstrBot skips on_llm_response for tool decisions. The presenter already
        # owns a separate copy, so clean both the history here and the output later.
        event._btts_other_tools = True
        SpeechTool._clean_tool_narration(state)

    @staticmethod
    def _clean_tool_narration(state):
        for message in reversed(state.run.messages):
            if getattr(message, "role", None) == "tool":
                continue
            if getattr(message, "role", None) == "assistant" and getattr(message, "tool_calls", None):
                original = narration_of(message)
                clean = body_text(original)
                if clean != original.strip():
                    SpeechTool._replace_text(message, clean)
            break

    @staticmethod
    def _prepare_single_round(event, reply_text, speech_text) -> VoiceTurn | None:
        state = getattr(event, "_btts_turn", None)
        if state is None or state.turn.cancellation_requested or event.is_stopped():
            return None
        decision = voice_decision(state.run)
        if decision is None:
            return None
        state.decision = decision
        state.narration = narration_of(decision)
        # reply_text is the complete answer. Narration can be a preamble, a
        # translation or even just [voice]. Never promote a marker to an answer.
        state.body = body_text(reply_text)
        if not state.body:
            # A legacy inline pair or the spoken text itself can supply the
            # missing answer. Unrelated narration alone is not sufficient.
            segments, _, _, clean, _ = PromptBuilder.extract_tags_from_text(
                state.narration, empty_fallback=False
            )
            if segments or clean.strip() == str(speech_text or "").strip():
                state.body = clean.strip()
        if not state.body:
            return None
        return state

    @staticmethod
    def _save_body(state, text):
        if not state.narration.strip():
            if text and not state.already_sent():
                state.run.messages.append(Message(role="assistant", content=[TextPart(text=text)]))
            return
        SpeechTool._replace_text(state.decision, text)

    @staticmethod
    def _replace_text(decision, text):
        # Preserve reasoning, tool IDs and arguments, including in mixed turns.
        if isinstance(decision.content, str):
            decision.content = text or None
        else:
            parts = []
            for part in decision.content or ():
                if getattr(part, "type", None) != "text":
                    parts.append(part)
                elif text:
                    part.text = text
                    parts.append(part)
                    text = ""
            decision.content = parts or None

    @staticmethod
    def _emit(state, event, body):
        try:
            content = (PlainOutput(text=body),) if body else content_from_chain(MessageChain(chain=state.extra))
            state.turn.emit(MessageCompleted(message_id=uuid.uuid4().hex, content=content))
        except Exception:
            from astrbot.api.event import ResultContentType

            result = event.plain_result(body) if body else event.chain_result(state.extra)
            event.set_result(result.set_result_content_type(ResultContentType.LLM_RESULT))
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 单轮回复已回退到事件结果。")

    async def finish_voice_turn(self, event: AstrMessageEvent, run_context, response):
        delivery = self.delivery
        state = getattr(event, "_btts_turn", None)
        if state is None or state.run is not run_context:
            return
        event._btts_turn = None
        if not getattr(event, "_btts_native_completed", False):
            return
        speech = getattr(event, "_btts_deferred", None)
        if (
            response is not None
            or run_context.run_end_reason != "completed"
            or state.turn.cancellation_requested
            or event.is_stopped()
        ):
            event._btts_deferred = event._btts_target_result = None
            if speech is not None:
                delivery._abort_deferred(speech)
                step(event, "delivery", "cancelled", outcome="cancelled")
            if state.queued_narration() and not state.already_sent():
                event._btts_final_body = FinalBody(state.narration, "")
            return

        self._save_body(state, state.body)
        if state.already_sent():
            await delivery.flush_pending_voice(event, state.spoke)
            return

        if speech is not None and not speech.audio_path:
            # Start as soon as the agent accepts this answer, independently of presentation.
            await delivery.flush_pending_voice(event, state.spoke)
            speech = None
        body = "" if state.hide_body else state.body
        queued = state.queued_narration()
        event._btts_deferred = None
        if queued or body:
            # Buffered presenters still own the original MessageCompleted. Rewrite
            # that chain in place, never publish a second copy into the same buffer.
            event._btts_final_body = FinalBody(
                state.narration if queued else body, body, speech, state.extra
            )
        if not queued and (body or state.extra):
            self._emit(state, event, body)
        logger.info(
            f"[{PLUGIN_DISPLAY_NAME}] 单轮完成 text={int(bool(body))} voice={int(state.spoke)} "
            f"deferred={int(speech is not None)}"
        )

    @staticmethod
    def _tool_speed(base, factor, *, smart=False):
        try:
            factor = float(factor)
        except (ValueError, TypeError, OverflowError):
            return None
        if not math.isfinite(factor) or factor == 1.0:
            return None
        try:
            base = float(base)
        except (ValueError, TypeError, OverflowError):
            return None
        if not math.isfinite(base):
            return None
        # Enabled plans clamp to their own range in expression.resolve (up to ±20%).
        return base * (factor if smart else max(0.85, min(1.15, factor)))

    async def send_voice_message_tool_scoped(
        self, event, text, language, emotion, speed, reply_text, style="", intensity=None, score=None, voice_intent="normal"
    ):
        entered = time.monotonic()
        model_done(event)
        if getattr(event, "_btts_tool_sent", False):
            return "本轮已安排语音，请勿重复调用。"

        if getattr(event, "_btts_tool_attempted", False):
            return "本轮已尝试处理语音，请勿重复调用。"
        try:
            plan = self._prepare_single_round(event, reply_text, text)
        except Exception as exc:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 单轮能力检查失败，沿用原流程 ({type(exc).__name__})")
            plan = None

        state = getattr(event, "_btts_turn", None)
        if state is not None and plan is None:
            # The same decision still has work to do, or supplied no answer.
            # Do not spend the voice attempt or hide the later, actual reply.
            event._btts_skip_tag_fallback = True
            step(event, "mode", "unfinished", outcome="unfinished")
            self._clean_tool_narration(state)
            if state.extra and not state.turn.cancellation_requested and not event.is_stopped():
                self._emit(state, event, "")
            state.decision = None
            state.held_result = None
            state.extra = []
            state.notice = None
            return "当前任务尚未完成，未发送语音。"

        def finish(status_text: str, *, spoke: bool = False) -> str | None:
            if plan is None:
                # Hosts without native turn coordination need a tool result.
                return status_text
            plan.prepare_result(event)
            plan.hide_body = spoke and output_mode == "voice_only"
            plan.spoke = spoke
            event._btts_native_completed = True
            return None

        event._btts_tool_attempted = True
        content(event, "body", plan.body if plan else reply_text)
        score = score if type(score) in (int, float) and score in (1, 2, 3, 4, 5) else None
        intent = voice_intent if voice_intent in ("request", "refuse") else "normal"
        step(event, "mode", "tool", intent=intent, score=score,
             emotion=str(emotion or "")[:120], style=str(style or "")[:80],
             intensity=intensity if type(intensity) in (int, float) and 0 <= intensity <= 1 else None,
             speed=str(speed)[:20])
        output_mode = self.plans.get_output_mode()
        if not self.plans.voice_enabled() or not self.plans.get_enable_advanced_tts():
            if getattr(event, "_btts_trigger", None):
                self.rhythm.skip(event, "blocked")
            return finish("语音工具未启用。")
        if not self.plans.still_allowed(event):
            self.rhythm.skip(event, "blocked")
            return finish("当前会话未开放语音权限。")
        if getattr(event, "_btts_send_unknown", False):
            return finish("语音发送结果未知。")
        blocked_reason = str(getattr(event, "_btts_tool_blocked_reason", "") or "")
        if getattr(event, "_btts_score_rejected", False):
            return finish("本轮语音评分未达门槛。")
        if blocked_reason or getattr(event, "_btts_trigger", None) is False:
            reason_tip = f"（{blocked_reason}）" if blocked_reason else ""
            return finish(f"本轮禁止发送语音{reason_tip}，未调用语音合成。")
        if plan and conflicting_voice(plan.decision):
            self.rhythm.skip(event, "conflicting_voice")
            return finish("同一正文的语音参数冲突，保留文字。")
        platform_ok, platform_reason, _ = check_delivery_allowed(event, output_mode)
        if not platform_ok:
            self.rhythm.skip(event, "unsupported_platform")
            return finish(f"{platform_reason}。")
        if not self.rhythm.allow_intent(event, intent):
            return finish("本轮只回复文字。")
        if self.plans.get_enable_smart_judge() and not getattr(event, "_btts_force_speak", False):
            threshold = getattr(event, "_btts_threshold", None) or 3
            # AstrBot number may arrive as 3 or 3.0. Reject bool, fractions and non-finite values.
            if score is None or score < threshold:
                event._btts_score_rejected = True
                self.rhythm.skip(event, "score")
                return finish("本轮评分无效或未达门槛。")
        speech_text = self.delivery.clean_line(event, str(text or "").strip())
        if not speech_text:
            return finish("没有可朗读的台词或已超出长度限制。")

        custom_model = self.plans.get_active_custom_tts_model()
        emotion = self.plans.voice.get("emotion") or emotion
        base_speed = (custom_model or self.plans.voice).get("speed") or 1.0
        speed_override = self._tool_speed(base_speed, speed, smart=bool(self.plans.voice.get("_expression")))
        speech = DeferredSpeech(speech_text, str(emotion or "").strip(), speed_override,
                                style=style, intensity=intensity)
        if output_mode == "text_async_voice":
            event._btts_deferred = speech
            event._btts_tool_sent = True
            return finish("已安排独立发送语音。")
        # Leave time to return None before the native executor cancels the tool
        # and asks the model to handle an exception. User cancellation still propagates.
        deadline = None
        if plan and plan.tool_timeout and plan.tool_timeout > 0:
            deadline = entered + plan.tool_timeout - min(0.25, plan.tool_timeout * 0.1)
        sent = await self.delivery.speak(event, speech, wait_body=output_mode == "text_then_voice", deadline=deadline)
        if sent:
            event._btts_tool_sent = True
            return finish("语音已发送。", spoke=True)
        if getattr(event, "_btts_deferred", None):
            event._btts_tool_sent = True
            return finish("已合成，等待正文发送。")
        return finish("未确认语音发送，保留正文。")
