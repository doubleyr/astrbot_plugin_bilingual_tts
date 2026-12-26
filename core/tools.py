"""Guard tool execution and single-turn completion."""

from __future__ import annotations

import asyncio
import math
import re
import time
import uuid

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent

from ..compat import (
    Message,
    MessageCompleted,
    PlainOutput,
    TextPart,
)
from ..defaults import (
    AFTER_SENT_DELETE_DELAY_SEC,
    CACHE_DELETE_DELAY_SEC,
    DEFERRED_CACHE_DELETE_DELAY_SEC,
    MAX_TEXT_FIELD_LEN,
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
        if (
            getattr(event, "_btts_trigger", None) != "tool_calling"
            or MessageCompleted is None
            or TextPart is None
        ):
            return
        ctx = getattr(run_context, "context", None)
        turn = getattr(ctx, "_output_turn", None)
        request = getattr(turn, "input", None)
        if (
            getattr(request, "event", None) is event
            and getattr(request, "streaming", None) is False
            and getattr(ctx, "send_to_user", False)
            and callable(getattr(turn, "emit", None))
            and hasattr(run_context, "run_end_reason")
            and isinstance(getattr(run_context, "messages", None), list)
        ):
            event._btts_run = run_context

    async def finish_voice_turn(self, event: AstrMessageEvent, run_context, response):
        if getattr(event, "_btts_run", None) is not run_context:
            return
        event._btts_run = None
        pending = getattr(event, "_btts_pending_reply", None)
        event._btts_pending_reply = None
        if pending is None:
            return
        turn, output, history, spoke = pending
        if (
            response is not None
            or run_context.run_end_reason != "completed"
            or turn.cancellation_requested
            or event.is_stopped()
        ):
            deferred = getattr(event, "_btts_deferred", None)
            event._btts_deferred = None
            if deferred is not None:
                self.rhythm.rollback_group_cooldown(deferred.gkey, deferred.reservation)
                if deferred.audio_path:
                    self.files.schedule_cache_cleanup(deferred.audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
            return

        # 此时运行器已补齐 tool 消息，历史仍未提交。通过原生消息事件走
        # ResultDecorateStage 和 RespondStage，保留引用、@ 以及后置语音。
        if output is not None:
            try:
                turn.emit(output)
            except Exception:
                # 仅限非流式。若运行器不再接受事件，交给后续流水线处理。
                from astrbot.api.event import ResultContentType

                result = event.plain_result(output.content[0].text)
                event.set_result(result.set_result_content_type(ResultContentType.LLM_RESULT))
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 单轮正文已回退到事件结果。")
            run_context.messages.append(history)
        else:
            # 仅语音成功时无正文，不会触发正文装饰钩子。
            self.rhythm.update_rhythm_after_turn(
                event,
                spoke_voice=True,
                force_speak=bool(getattr(event, "_btts_force_speak", False)),
            )
        if getattr(event, "_btts_deferred", None):
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 单轮正文完成，语音待发送")
            return
        logger.info(f"[{PLUGIN_DISPLAY_NAME}] 单轮完成 voice={int(spoke)} text={int(output is not None)}")

    def _prepare_single_round(self, event, reply_text):
        """仅在原生运行器的本次决策是独立语音工具时允许结束循环。"""
        run = getattr(event, "_btts_run", None)

        def fallback(reason):
            # 在工具执行时核对运行器保留的定义。只记状态，不能据此推断语音服务收到的请求。
            required = "unknown"
            for tool in getattr(getattr(run, "tools", None), "tools", ()) or ():
                if getattr(tool, "name", None) == "send_voice_message":
                    params = getattr(tool, "parameters", None)
                    if isinstance(params, dict):
                        required = int("reply_text" in (params.get("required") or ()))
                    break
            has_reply = int(isinstance(reply_text, str) and bool(reply_text.strip()))
            logger.info(
                f"[{PLUGIN_DISPLAY_NAME}] 单轮回退：{reason} required={required} reply_present={has_reply}"
            )
            return None

        if run is None:
            return fallback("未取得非流式原生会话")
        turn = getattr(run.context, "_output_turn", None)
        if (
            turn is None
            or turn.cancellation_requested
            or event.is_stopped()
            or getattr(event.get_result(), "chain", None)
        ):
            return fallback("会话状态变化或已有回复")
        messages = run.messages
        if len(messages) < 2 or getattr(messages[-2], "role", None) != "user":
            return fallback("本轮非独立调用")
        decision = messages[-1]
        calls = getattr(decision, "tool_calls", None)
        if getattr(decision, "role", None) != "assistant" or not calls:
            return fallback("无法确认工具列表")
        if len(calls) != 1:
            return fallback(f"同轮多次调用 count={len(calls)}")
        call = calls[0]
        fn = call.get("function") if isinstance(call, dict) else getattr(call, "function", None)
        name = fn.get("name") if isinstance(fn, dict) else getattr(fn, "name", None)
        if name != "send_voice_message":
            return fallback("工具名称不匹配")
        # 前置正文可能已经发送或等待宿主合并，不能再发布另一份。
        content = getattr(decision, "content", None)
        if content and (
            isinstance(content, str) or any(getattr(part, "type", None) != "think" for part in content)
        ):
            return fallback("模型已有前置输出")
        if not isinstance(reply_text, str) or len(reply_text) > MAX_TEXT_FIELD_LEN:
            return fallback("正文格式或长度不符")
        if not reply_text.strip():
            return fallback("reply_text 未提供或为空")
        cleaned = self.prompts.extract_tags_from_text(reply_text.strip())[3].strip()
        if not cleaned or re.search(r"</?(?:voice|jp)\b", cleaned, re.I):
            return fallback("缺少有效正文")
        output = MessageCompleted(message_id=uuid.uuid4().hex, content=(PlainOutput(text=cleaned),))
        history = Message(role="assistant", content=[TextPart(text=cleaned)])
        return turn, output, history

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
        if not self.plans.voice_enabled() or not self.plans.get_enable_advanced_tts():
            return "语音工具未启用，请直接输出文字回复。"
        if not self.plans.still_allowed(event):
            return "当前会话未开放语音权限，请直接输出文字回复。"
        if getattr(event, "_btts_send_unknown", False):
            return "语音发送结果未知，请勿重发，请直接用文字回复。"
        blocked_reason = str(getattr(event, "_btts_tool_blocked_reason", "") or "")
        if getattr(event, "_btts_score_rejected", False):
            return "本轮只回复文字，请勿再次调用语音工具。"
        if blocked_reason or getattr(event, "_btts_trigger", None) is False:
            reason_tip = f"（{blocked_reason}）" if blocked_reason else ""
            return f"本轮禁止发送语音{reason_tip}，未调用语音合成，请直接输出纯文本回复。"
        if getattr(event, "_btts_tool_sent", False):
            return (
                "本轮已发送过语音，请直接结束本轮回复，不要再输出文字。"
                if self.plans.get_output_mode() == "voice_only"
                else "本轮已安排语音，请直接输出简短的文字回复即可。"
            )

        if getattr(event, "_btts_pending_reply", None) is not None:
            return "本轮已有回复，请勿重复调用。"
        try:
            plan = self._prepare_single_round(event, reply_text)
        except Exception as exc:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 单轮能力检查失败，沿用原流程 ({type(exc).__name__})")
            plan = None

        def finish(result: str, *, spoke: bool = False) -> str | None:
            if plan is None or getattr(event.get_result(), "chain", None):
                return result
            turn, output, history = plan
            if spoke and output_mode == "voice_only":
                output = history = None
            event._btts_pending_reply = (turn, output, history, spoke)
            # 执行器看到 None 时会检查事件结果，切勿在此提前 set_result。
            return None

        event._btts_tool_attempted = True
        output_mode = self.plans.get_output_mode()
        platform_ok, platform_reason, caps = check_delivery_allowed(event, output_mode)
        if not platform_ok:
            return finish(f"{platform_reason}，请直接输出文字回复。")
        if self.plans.get_enable_smart_judge() and not getattr(event, "_btts_force_speak", False):
            threshold = getattr(event, "_btts_threshold", 3)
            # AstrBot number may arrive as 3 or 3.0. Reject bool, fractions and non-finite values.
            if type(score) not in (int, float) or score not in (1, 2, 3, 4, 5) or score < threshold:
                event._btts_score_rejected = True
                self.rhythm.skip(event, "score")
                return finish("本轮评分无效或未达门槛，请仅输出文字回复，不再调用语音工具。")
        speech_text = str(text or "").strip()
        skip_reason = self.cleaning.check_skip_before_tts(speech_text, speech_text, from_tag=True)
        if skip_reason:
            self.rhythm.skip(event, "rule")
            return finish(f"台词命中跳过规则（{skip_reason}），请直接输出文字回复。")
        if speech_text and self.plans.get_enable_text_clean():
            speech_text = self.cleaning.clean_speech_text(speech_text)

        max_len = self.plans.get_max_voice_length()
        if not speech_text or len(MEANINGFUL_SPEECH_PATTERN.findall(speech_text)) < 2:
            self.rhythm.skip(event, "short")
            return finish("台词内容为空或有效字符过少，已跳过语音发送。")
        if len(speech_text) > max_len:
            self.rhythm.skip(event, "long")
            return finish(f"台词长度 {len(speech_text)} 超过上限 {max_len}，请改用简短文字回复。")

        custom_model = self.plans.get_active_custom_tts_model()
        emotion = self.plans.voice.get("emotion") or emotion
        base_speed = (custom_model or self.plans.voice).get("speed") or 1.0
        speed_override = self._tool_speed(base_speed, speed, smart=bool(self.plans.voice.get("_expression")))
        if output_mode == "text_async_voice":
            if self.rhythm.is_group_in_cooldown(event):
                self.rhythm.skip(event, "cooldown")
                return finish("群聊语音仍在冷却中，本轮请只发文字回复。")
            if not self.plans.still_allowed(event):
                return finish("语音权限已变更，请直接用文字回复。")
            event._btts_deferred = DeferredSpeech(
                speech_text, str(emotion or "").strip(), speed_override, style=style, intensity=intensity
            )
            # This flag gates duplicate tools. Delivery is counted only after event.send returns.
            event._btts_tool_sent = True
            return finish("已安排在正文后尝试发送语音，请继续输出简短的文字回复。", spoke=False)

        reserved, gkey, reservation = self.rhythm.try_reserve_group_cooldown(event)
        if not reserved:
            self.rhythm.skip(event, "cooldown")
            return finish("群聊语音仍在冷却中，本轮请只发文字回复。")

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
                    return finish("未找到可用的语音模型，请只发文字回复。")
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
                return finish("TTS 合成返回空路径，请改用文字回复。")

            if not self.plans.still_allowed(event):
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                status = "blocked"
                self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                return finish("语音权限已变更，请直接用文字回复。")
            if output_mode == "text_then_voice":
                self.files.schedule_cache_cleanup(audio_path, delay=DEFERRED_CACHE_DELETE_DELAY_SEC)
                synth_ms = round((time.monotonic() - started) * 1000)
                event._btts_deferred = DeferredSpeech(
                    speech_text,
                    str(emotion or "").strip(),
                    speed_override,
                    style=style, intensity=intensity,
                    audio_path=audio_path,
                    gkey=gkey,
                    reservation=reservation,
                    synth_ms=synth_ms,
                )
                event._btts_tool_sent = True
                status = "deferred"
                return finish("语音已合成，将在正文发出后立即发送，请继续输出简短的文字回复。", spoke=False)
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
            if output_mode == "voice_only":
                return finish(
                    "语音已发送。当前为「仅发语音」模式，请直接结束本轮回复，不要再输出多余文字。",
                    spoke=True,
                )
            return finish("语音已准备并安排发送，请继续输出简短的文字回复。", spoke=True)
        except SpeechQueueFull:
            status = "busy"
            self.rhythm.rollback_group_cooldown(gkey, reservation)
            return finish("语音服务繁忙，请直接用文字回复。")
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
                    return finish("语音发送超时，状态未知，请勿重发，请直接用文字回复。")
                self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                return finish("语音发送异常，请勿重发，请直接用文字回复。")
            detail = preview_error(exc).replace("试听", "合成")
            logger.error(
                f"[{PLUGIN_DISPLAY_NAME}] [Tool] 合成失败 ({type(exc).__name__}) {preview_error(exc).replace('试听', '合成')}"
            )
            return finish("语音合成失败，请直接用文字回复。")
        finally:
            if status != "deferred":
                self.rhythm.trace("direct", status, ms=round((time.monotonic() - started) * 1000), detail=detail)
