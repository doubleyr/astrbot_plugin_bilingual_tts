"""Guard tool execution and single-turn completion."""

from __future__ import annotations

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
from .diagnostics import content, model_done, record_voice_tool, step
from .synthesis import DeferredSpeech
from .tags import tool_script
from .turn import (
    FinalBody,
    VoiceTurn,
    body_text,
    narration_of,
    reply_state,
    tool_answer,
    voice_decision,
)


class SpeechTool:
    def __init__(self, delivery):
        self.delivery = delivery
        self.plans = delivery.plans
        self.rhythm = delivery.rhythm

    async def begin_voice_turn(self, event: AstrMessageEvent, run_context):
        reply = reply_state(event)
        if not reply.mode:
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
            reply.native = VoiceTurn(run_context, turn, tool_timeout=getattr(run_context, "tool_call_timeout", None))
            record_voice_tool(reply, run_context, agent=True)

    @staticmethod
    def before_tool(event, tool):
        state = reply_state(event).native
        if state is None:
            return
        if tool.name == "send_voice_message":
            state.tool_timeout = getattr(tool, "execution_timeout", None) or getattr(state.run, "tool_call_timeout", None)
            state.remember_notice(event.get_result())
            return
        # AstrBot skips on_llm_response for tool decisions. The presenter already
        # owns a separate copy, so clean both the history here and the output later.
        reply_state(event).other_tools = True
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

    def _prepare_single_round(self, event, reply_text, text) -> VoiceTurn | None:
        state = reply_state(event).native
        if state is None or state.turn.cancellation_requested or event.is_stopped():
            return None
        decision, conflict, shared = voice_decision(state.run, smart=self.plans.get_enable_smart_judge())
        if decision is None:
            return None
        narration = narration_of(decision)
        body = shared or tool_answer(reply_text, text, narration)
        if not body:
            return None
        state.decision = decision
        state.conflicting_voice = conflict
        state.narration = narration
        state.body = body
        return state

    @staticmethod
    def _save_body(state, text):
        if not state.narration.strip():
            if text and not state.already_sent():
                state.run.messages.append(Message(role="assistant", content=[TextPart(text=text)]))
            return
        if state.narration != text:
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
        reply = reply_state(event)
        delivery = self.delivery
        state = reply.native
        if state is None or state.run is not run_context:
            return
        if not reply.completed:
            reply.native = None
            return

        def stopped():
            return (response is not None or run_context.run_end_reason != "completed"
                    or state.turn.cancellation_requested or event.is_stopped())

        # Both ordered modes wait for the same synthesis after the tool loop
        # has ended. Keep capturing early narration until it is safe to publish.
        try:
            if state.speech and not stopped():
                async with self.plans.voice_scope(event):
                    state.spoke = await delivery.speak(event, state.speech)
        finally:
            reply.native = None
        if stopped():
            if (speech := reply.take_pending()) is not None:
                delivery._discard_audio(speech)
                step(event, "delivery", "cancelled", outcome="cancelled")
            if state.queued_narration() and not state.already_sent():
                reply.final = FinalBody(state.narration, "")
            return

        self._save_body(state, state.body)
        if state.already_sent():
            await delivery.flush_pending_voice(event, state.spoke)
            return

        speech = reply.pending
        if speech is not None and not speech.after_body:
            # Start as soon as the agent accepts this answer, independently of presentation.
            await delivery.flush_pending_voice(event, state.spoke)
            speech = None
        body = "" if state.hide_body else state.body
        queued = state.queued_narration()
        if queued or body:
            # Buffered presenters still own the original MessageCompleted. Rewrite
            # that chain in place. Pending audio stays with the turn until claimed or expired.
            reply.final = FinalBody(
                state.narration if queued else body, body, state.held_chain
            )
        if not queued and (body or state.extra):
            self._emit(state, event, body)
        logger.info(
            f"[{PLUGIN_DISPLAY_NAME}] 单轮完成 text={int(bool(body))} voice={int(state.spoke)} "
            f"deferred={int(speech is not None)}"
        )

    async def send_voice_message_tool_scoped(self, event, text, reply_text, score=None):
        reply = reply_state(event)
        entered = time.monotonic()
        model_done(event)
        if reply.tool_sent:
            return "本轮已安排语音，请勿重复调用。"

        if reply.attempted:
            return "本轮已尝试处理语音，请勿重复调用。"
        try:
            plan = self._prepare_single_round(event, reply_text, text)
        except Exception as exc:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 单轮能力检查失败，沿用原流程 ({type(exc).__name__})")
            plan = None

        state = reply.native
        body = plan.body if plan else body_text(reply_text)
        if not body or (state is not None and plan is None):
            # The same decision still has work to do, or supplied no answer.
            # Do not spend the voice attempt or hide the later, actual reply.
            reply.unfinished_tool = True
            step(event, "mode", "unfinished", outcome="unfinished")
            if state is None:
                return "请先完成任务并提交完整正文。"
            self._clean_tool_narration(state)
            if state.extra and not state.turn.cancellation_requested and not event.is_stopped():
                self._emit(state, event, "")
            state.decision = None
            state.held_result = None
            state.held_chain = []
            state.notice = None
            return "当前任务尚未完成，未发送语音。"

        output_mode = self.plans.get_output_mode()

        def finish(status_text: str, *, spoke: bool = False) -> str | None:
            if plan is None:
                # Hosts without native hooks may supply a different final answer.
                # Only suppress the exact answer already sent by voice.
                if spoke and output_mode == "voice_only" and body:
                    reply.final = FinalBody(body, "")
                return status_text
            plan.prepare_result(event)
            plan.hide_body = spoke and output_mode == "voice_only"
            plan.spoke = spoke
            reply.completed = True
            return None

        content(event, "body", body)
        if plan and plan.conflicting_voice:
            reply.attempted = True
            self.rhythm.skip(event, "conflicting_voice")
            return finish("同一正文的语音参数冲突，保留文字。")
        speech_text = self.delivery.prepare_line(event, tool_script(text), score, source="tool")
        if not speech_text:
            return finish("本轮只回复文字。")

        speech = DeferredSpeech(speech_text, after_body=output_mode == "text_then_voice")
        if output_mode == "text_async_voice":
            reply.pending = speech
            reply.tool_sent = True
            return finish("已安排独立发送语音。")
        if plan and output_mode in ("text_then_voice", "voice_then_text"):
            plan.speech = speech
            reply.tool_sent = True
            return finish("")
        # Leave time to return None before the native executor cancels the tool
        # and asks the model to handle an exception. User cancellation still propagates.
        deadline = None
        if plan and plan.tool_timeout and plan.tool_timeout > 0:
            deadline = entered + plan.tool_timeout - min(0.25, plan.tool_timeout * 0.1)
        sent = await self.delivery.speak(event, speech, deadline=deadline)
        if reply.pending is speech:
            reply.tool_sent = True
            return finish("等待正文发送后再发语音。")
        if sent:
            reply.tool_sent = True
            return finish("语音已发送。", spoke=True)
        return finish("未确认语音发送，保留正文。")
