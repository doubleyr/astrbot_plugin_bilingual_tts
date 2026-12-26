"""Guard tool execution and single-turn completion."""

from __future__ import annotations

import asyncio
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
from ..defaults import (
    AFTER_SENT_DELETE_DELAY_SEC,
    CACHE_DELETE_DELAY_SEC,
    DEFERRED_CACHE_DELETE_DELAY_SEC,
    MEANINGFUL_SPEECH_PATTERN,
    PLUGIN_DISPLAY_NAME,
    TTS_TIMEOUT_SEC,
    TTS_VOICE_ONLY_RETRY_COUNT,
    TTS_VOICE_ONLY_TIMEOUT_SEC,
)
from .catalog import ProviderCatalog
from .cleaning import SpeechCleaner
from .errors import SpeechQueueFull, preview_error
from .files import AudioFiles
from .plans import VoicePlans
from .platforms import build_voice_record, check_delivery_allowed, send_record
from .prompts import PromptBuilder
from .rhythm import ConversationRhythm
from .synthesis import DeferredSpeech, Synthesizer
from .turn import FinalBody, VoiceTurn, body_text, narration_of, voice_decision


class SpeechTool:
    def __init__(
        self,
        *,
        catalog: ProviderCatalog,
        cleaning: SpeechCleaner,
        files: AudioFiles,
        plans: VoicePlans,
        prompts: PromptBuilder,
        rhythm: ConversationRhythm,
        synthesis: Synthesizer,
    ):
        self.catalog = catalog
        self.cleaning = cleaning
        self.files = files
        self.plans = plans
        self.prompts = prompts
        self.rhythm = rhythm
        self.synthesis = synthesis

    async def begin_voice_turn(self, event: AstrMessageEvent, run_context):
        if getattr(event, "_btts_trigger", None) != "tool_calling" and not getattr(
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
            event._btts_turn = VoiceTurn(run_context, turn)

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

    async def finish_voice_turn(self, event: AstrMessageEvent, run_context, response, delivery):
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
            if state.queued_narration() and not state.already_sent():
                event._btts_final_body = FinalBody(state.narration, "")
            return

        self._save_body(state, state.body)
        if state.already_sent():
            await delivery.finish_after_sent_body(event, state.spoke)
            return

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
        if not body:
            self.rhythm.update_rhythm_after_turn(
                event, spoke_voice=state.spoke, force_speak=bool(getattr(event, "_btts_force_speak", False))
            )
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
        self, event, text, language, emotion, speed, reply_text, style="", intensity=None, score=None
    ):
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
            for message in reversed(state.run.messages):
                if getattr(message, "role", None) == "tool":
                    continue
                if getattr(message, "role", None) == "assistant" and getattr(message, "tool_calls", None):
                    self._replace_text(message, body_text(narration_of(message)))
                break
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
        output_mode = self.plans.get_output_mode()
        if not self.plans.voice_enabled() or not self.plans.get_enable_advanced_tts():
            return finish("语音工具未启用。")
        if not self.plans.still_allowed(event):
            return finish("当前会话未开放语音权限。")
        if getattr(event, "_btts_send_unknown", False):
            return finish("语音发送结果未知。")
        blocked_reason = str(getattr(event, "_btts_tool_blocked_reason", "") or "")
        if getattr(event, "_btts_score_rejected", False):
            return finish("本轮语音评分未达门槛。")
        if blocked_reason or getattr(event, "_btts_trigger", None) is False:
            reason_tip = f"（{blocked_reason}）" if blocked_reason else ""
            return finish(f"本轮禁止发送语音{reason_tip}，未调用语音合成。")
        platform_ok, platform_reason, caps = check_delivery_allowed(event, output_mode)
        if not platform_ok:
            return finish(f"{platform_reason}。")
        if self.plans.get_enable_smart_judge() and not getattr(event, "_btts_force_speak", False):
            threshold = getattr(event, "_btts_threshold", 3)
            # AstrBot number may arrive as 3 or 3.0. Reject bool, fractions and non-finite values.
            if type(score) not in (int, float) or score not in (1, 2, 3, 4, 5) or score < threshold:
                event._btts_score_rejected = True
                self.rhythm.skip(event, "score")
                return finish("本轮评分无效或未达门槛。")
        speech_text = str(text or "").strip()
        skip_reason = self.cleaning.check_skip_before_tts(speech_text, speech_text, from_tag=True)
        if skip_reason:
            self.rhythm.skip(event, "rule")
            return finish(f"台词命中跳过规则（{skip_reason}）。")
        if speech_text and self.plans.get_enable_text_clean():
            speech_text = self.cleaning.clean_speech_text(speech_text)

        max_len = self.plans.get_max_voice_length()
        if not speech_text or len(MEANINGFUL_SPEECH_PATTERN.findall(speech_text)) < 2:
            self.rhythm.skip(event, "short")
            return finish("台词内容为空或有效字符过少，已跳过语音发送。")
        if len(speech_text) > max_len:
            self.rhythm.skip(event, "long")
            return finish(f"台词长度 {len(speech_text)} 超过上限 {max_len}。")

        custom_model = self.plans.get_active_custom_tts_model()
        emotion = self.plans.voice.get("emotion") or emotion
        base_speed = (custom_model or self.plans.voice).get("speed") or 1.0
        speed_override = self._tool_speed(base_speed, speed, smart=bool(self.plans.voice.get("_expression")))
        if output_mode == "text_async_voice":
            if self.rhythm.is_group_in_cooldown(event):
                self.rhythm.skip(event, "cooldown")
                return finish("群聊语音仍在冷却中。")
            if not self.plans.still_allowed(event):
                return finish("语音权限已变更。")
            event._btts_deferred = DeferredSpeech(
                speech_text, str(emotion or "").strip(), speed_override, style=style, intensity=intensity
            )
            # This flag gates duplicate tools. Delivery is counted only after event.send returns.
            event._btts_tool_sent = True
            return finish("已安排在正文后尝试发送语音。")

        reserved, gkey, reservation = self.rhythm.try_reserve_group_cooldown(event)
        if not reserved:
            self.rhythm.skip(event, "cooldown")
            return finish("群聊语音仍在冷却中。")

        started = time.monotonic()
        status, detail = "synthesis", ""
        try:
            path_label = "单轮" if plan is not None else "常规"

            is_voice_only = output_mode == "voice_only"
            synth_timeout = TTS_VOICE_ONLY_TIMEOUT_SEC if is_voice_only else TTS_TIMEOUT_SEC
            synth_retries = TTS_VOICE_ONLY_RETRY_COUNT if is_voice_only else 0

            if custom_model:
                logger.info(
                    f"[{PLUGIN_DISPLAY_NAME}] [语音工具/{custom_model['name']}] 正在合成语音 ({path_label}，{len(speech_text)} 字符)"
                )
                async with self.synthesis.speech_slot(synth_timeout, event) as remaining:
                    audio_path = await asyncio.wait_for(
                        self.synthesis.synthesize_with_custom_tts(
                            custom_model,
                            speech_text,
                            emotion=str(emotion or "").strip(),
                            speed_override=speed_override,
                            style=style, intensity=intensity,
                            max_retries=synth_retries,
                            total_timeout=remaining,
                        ),
                        timeout=remaining,
                    )
            else:
                tts_provider = self.catalog.connected_provider(self.plans.voice.get("tts_provider_id"))
                if not tts_provider:
                    self.rhythm.rollback_group_cooldown(gkey, reservation)
                    return finish("未找到可用的语音模型。")
                logger.info(
                    f"[{PLUGIN_DISPLAY_NAME}] [语音工具/共享连接] 正在合成语音 ({path_label}，{len(speech_text)} 字符)"
                )
                async with self.synthesis.speech_slot(synth_timeout, event) as remaining:
                    audio_path = await asyncio.wait_for(
                        self.synthesis.provider_audio(
                            tts_provider,
                            speech_text,
                            emotion=emotion,
                            speed=speed_override,
                            style=style, intensity=intensity,
                            max_retries=synth_retries,
                            total_timeout=remaining,
                        ),
                        timeout=remaining,
                    )
            if not audio_path:
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                return finish("TTS 合成返回空路径。")

            if (
                event.is_stopped()
                or (plan is not None and plan.turn.cancellation_requested)
                or not self.plans.still_allowed(event)
            ):
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                status = "blocked"
                self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                return finish("语音权限已变更。")
            if output_mode == "text_then_voice":
                self.files.schedule_cache_cleanup(audio_path, delay=DEFERRED_CACHE_DELETE_DELAY_SEC)
                # No reservation while waiting for confirmation of the full body.
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                synth_ms = round((time.monotonic() - started) * 1000)
                event._btts_deferred = DeferredSpeech(
                    speech_text,
                    str(emotion or "").strip(),
                    speed_override,
                    style=style, intensity=intensity,
                    audio_path=audio_path,
                    synth_ms=synth_ms,
                )
                event._btts_tool_sent = True
                status = "deferred"
                return finish("语音已合成，等待正文发送确认。")
            self.files.schedule_cache_cleanup(audio_path, delay=CACHE_DELETE_DELAY_SEC)
            audio_record = build_voice_record(audio_path, speech_text)
            status = "send"
            receipt = await asyncio.wait_for(
                send_record(event, audio_record, self.files), timeout=caps.send_timeout_sec
            )
            status = "sent"
            self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
            event._btts_tool_sent = True
            self.rhythm.record_voice_transcript(event, speech_text, receipt)
            return finish("已按仅发语音模式发送。" if is_voice_only else "语音已发送。", spoke=True)
        except SpeechQueueFull:
            status = "busy"
            self.rhythm.rollback_group_cooldown(gkey, reservation)
            return finish("语音服务繁忙。")
        except asyncio.CancelledError:
            status = "cancelled"
            self.rhythm.rollback_group_cooldown(gkey, reservation)
            raise
        except Exception as exc:
            self.rhythm.rollback_group_cooldown(gkey, reservation)
            if status == "send":
                if isinstance(exc, asyncio.TimeoutError):
                    event._btts_send_unknown = True
                    detail = "发送超时，结果未知"
                    logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 语音发送超时，保留文字回复。")
                    return finish("语音发送超时，状态未知。")
                self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                detail = f"发送异常 ({type(exc).__name__})"
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 语音{detail}，保留正文。")
                return finish("语音发送异常。")
            if self.plans.closing or not self.plans.still_allowed(event):
                status = "blocked"
                return finish("语音权限已变更。")
            detail = preview_error(exc).replace("试听", "合成")
            logger.error(
                f"[{PLUGIN_DISPLAY_NAME}] [Tool] 合成失败 ({type(exc).__name__}) {preview_error(exc).replace('试听', '合成')}"
            )
            return finish("语音合成失败。")
        finally:
            if status != "deferred":
                self.rhythm.trace("direct", status, ms=round((time.monotonic() - started) * 1000), detail=detail)
