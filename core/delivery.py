"""Render simple-mode replies and flush deferred audio once."""

from __future__ import annotations

import asyncio
import os
import re
import time
from statistics import median

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent
from astrbot.api.message_components import Plain
from astrbot.api.provider import LLMResponse

from ..compat import ResultContentType
from ..defaults import (
    TEXT_FIRST_MODES,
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
from .diagnostics import content, model_done, step
from .errors import SpeechQueueFull, preview_error
from .files import AudioFiles
from .outbound import BodyReceipt, rejected
from .plans import VoicePlans
from .platforms import (
    send_record,
    build_voice_record,
    check_delivery_allowed,
    environment_capabilities,
    inspect_event_platform,
)
from .prompts import PromptBuilder
from .rhythm import ConversationRhythm
from .sessions import SessionDirectory
from .runtime import DeliveryQueue
from .synthesis import DeferredSpeech, Synthesizer


class ReplyDelivery:
    def __init__(
        self,
        *,
        catalog: ProviderCatalog,
        cleaning: SpeechCleaner,
        files: AudioFiles,
        plans: VoicePlans,
        prompts: PromptBuilder,
        rhythm: ConversationRhythm,
        sessions: SessionDirectory,
        synthesis: Synthesizer,
    ):
        self.catalog = catalog
        self.cleaning = cleaning
        self.files = files
        self.plans = plans
        self.prompts = prompts
        self.rhythm = rhythm
        self.sessions = sessions
        self.synthesis = synthesis
        self.queue = DeliveryQueue(rhythm.delivery_counts)

    @staticmethod
    def _is_streaming_finish(result) -> bool:
        return (
            ResultContentType is not None
            and getattr(result, "result_content_type", None) == ResultContentType.STREAMING_FINISH
        )

    def diagnostics(self):
        rows = list(self.rhythm.logs.export())
        completed = sorted(row["ms"] for row in rows if row["status"] == "sent")
        return {
            "median": round(median(completed)) if completed else None,
            "p95": completed[(95 * len(completed) - 1) // 100] if completed else None,
            "counts": dict(self.rhythm.delivery_counts),
            "active": len(self.queue.active), "waiting": self.queue.depth,
            "debug": self.rhythm.logs.debug,
            "recent": rows,
            "uptime": max(0, int(time.time() - self.rhythm.started)),
            "decisions": dict(self.rhythm.decisions),
            "skips": dict(self.rhythm.skips),
            "environment": environment_capabilities(self.plans.context),
        }

    async def strip_voice_tags_from_llm_response(self, event: AstrMessageEvent, resp: LLMResponse):
        """在响应落盘进多轮历史前剥离 <voice> 标签，避免上下文污染与重复 Token 消耗。"""
        if (
            self.plans.closing
            or (not self.plans.config.get("enable", True) and not getattr(event, "_btts_trigger", False))
        ):
            return
        completion = getattr(resp, "completion_text", None)
        if not isinstance(completion, str) or not completion:
            return
        if getattr(event, "_btts_other_tools", False):
            event._btts_answer_text = completion.strip()
        segments, found_tag, found_marker, cleaned, voice_score = self.prompts.extract_tags_from_text(
            completion
        )
        if not found_tag and not found_marker:
            return

        setattr(
            event,
            "_btts_llm_extract",
            {
                "voice_segments": segments,
                "found_tag": found_tag,
                "found_marker": found_marker,
                "voice_score": voice_score,
                "intent": PromptBuilder.tag_intent(completion),
            },
        )
        # 仅有完整台词时，历史保留可读文本。发声成功时避免再把它作为正文发送。
        if not cleaned and segments:
            cleaned = " ".join(segments)
            event._btts_llm_extract["fallback_text"] = cleaned
        if cleaned:
            if getattr(event, "_btts_other_tools", False):
                event._btts_answer_text = cleaned.strip()
            try:
                resp.completion_text = cleaned
            except Exception:
                pass

    def _clean_text_only(self, result, *, fallback=True):
        # 保留引用、图片和代码示例。仅有台词时仍保留可读文字。
        body, speech = [], []
        changed = False
        for part in result.chain:
            if not isinstance(part, Plain):
                body.append(part)
                continue
            segments, tag, marker, cleaned, _ = self.prompts.extract_tags_from_text(
                part.text or "", empty_fallback=fallback
            )
            if not tag and not marker:
                body.append(part)
                continue
            changed = True
            speech.extend(segments)
            if cleaned:
                body.append(Plain(cleaned))
        if changed:
            if fallback and speech and not any(isinstance(c, Plain) and (c.text or "").strip() for c in body):
                body.append(Plain(" ".join(speech)))
            result.chain = body

    def _bind_body(self, event, result):
        previous = getattr(event, "_btts_receipt", None)
        if previous is not None:
            previous.restore(event)
        event._btts_target_result = result
        event._btts_receipt = BodyReceipt(event, result)
        step(event, "body", "waiting_body", outcome="waiting_body")

    async def handle_bilingual_tts(self, event):
        await self._handle_result(event)
        result = event.get_result()
        if (getattr(event, "_btts_log", None) and getattr(result, "chain", None)
                and ResultContentType is not None and result.result_content_type == ResultContentType.LLM_RESULT
                and not getattr(event, "_btts_turn", None)):
            text = " ".join(c.text for c in result.chain if isinstance(c, Plain) and c.text)
            if text:
                content(event, "body", text)
                if getattr(event, "_btts_receipt", None) is None:
                    event._btts_receipt = BodyReceipt(event, result)

    async def _handle_result(self, event):
        self.sessions.record_session_from_event(event)
        # Capture before any await. A pending assistant message is not delivery
        # confirmation. Re-enter the normal pipeline only after the tool settles.
        result = event.get_result()
        state = getattr(event, "_btts_turn", None)
        tool_turn = getattr(event, "_btts_trigger", None) == "tool_calling" or getattr(
            event, "_btts_tool_blocked_reason", None
        )
        if tool_turn and state is not None:
            if state.capture(result):
                return
            state.presenting = result
        final = getattr(event, "_btts_final_body", None)
        if self._is_streaming_finish(result):
            self.rhythm.skip(event, "streaming_order")
            return
        if final is not None:
            matched = final.apply(result)
            # A buffered chain can also include tagged output of earlier tools.
            if getattr(result, "chain", None) and (
                getattr(event, "_btts_other_tools", False) or getattr(event, "_btts_skip_tag_fallback", False)
            ):
                self._clean_text_only(result, fallback=False)
            if not matched:
                return
            event._btts_final_body = None
            if final.speech is not None:
                # No reservation is held before the host confirms delivery.
                event._btts_deferred = final.speech
                self._bind_body(event, result)
            return
        if getattr(event, "_btts_native_completed", False):
            # Only FinalBody may hide text or bind a receipt in a completed
            # native turn. Notices and earlier tool output remain independent.
            if (
                getattr(result, "chain", None) and ResultContentType is not None
                and getattr(result, "result_content_type", None) == ResultContentType.LLM_RESULT
            ):
                self._clean_text_only(result)
            return
        if getattr(result, "chain", None) and (
            getattr(event, "_btts_other_tools", False) or (state and state.pending_call(other_only=True))
        ):
            # A query's progress message may arrive before or after the answer
            # hook, or share its buffer. Never use its tags to authorize speech.
            kind = getattr(result, "result_content_type", None)
            if ResultContentType is not None and kind is not None and kind != ResultContentType.LLM_RESULT:
                return
            self._clean_text_only(result, fallback=False)
            answer = getattr(event, "_btts_answer_text", "")
            text = " ".join(c.text for c in result.chain if isinstance(c, Plain) and c.text)
            if not answer or not text.strip().endswith(answer):
                return
        if not getattr(event, "_btts_trigger", False):
            if deferred := getattr(event, "_btts_deferred", None):
                event._btts_deferred = event._btts_target_result = None
                self._abort_deferred(deferred)
            # 纯文字轮次不解析语音方案，也不改写命令或其他插件的普通消息。
            result = event.get_result()
            extracted = getattr(event, "_btts_llm_extract", None)
            event._btts_llm_extract = None
            if (self.plans.closing or not self.plans.config.get("enable", True)) and not extracted:
                return
            if not result or not result.chain:
                return
            if not extracted and not (
                ResultContentType is not None
                and getattr(result, "result_content_type", None) == ResultContentType.LLM_RESULT
            ):
                return
            self._clean_text_only(result)
            return
        async with self.plans.voice_scope(event):
            await self.handle_bilingual_tts_scoped(event)

    async def handle_bilingual_tts_scoped(self, event):
        result = event.get_result()
        if not result or not result.chain:
            return

        enable = self.plans.voice_enabled()
        output_mode = self.plans.get_output_mode()
        platform_ok, _, caps = check_delivery_allowed(event, output_mode)

        stashed = getattr(event, "_btts_llm_extract", None)
        setattr(event, "_btts_llm_extract", None)

        voice_segments: list[str] = (
            list(stashed.get("voice_segments", [])) if isinstance(stashed, dict) else []
        )
        intent = stashed.get("intent", "normal") if isinstance(stashed, dict) else "normal"
        found_tag = bool(stashed.get("found_tag")) if isinstance(stashed, dict) else False
        found_marker = bool(stashed.get("found_marker")) if isinstance(stashed, dict) else False
        voice_score = stashed.get("voice_score") if isinstance(stashed, dict) else None
        chain_modified = False

        plain_texts: list[str] = []
        new_chain = []

        for comp in result.chain:
            if isinstance(comp, Plain):
                raw_text = comp.text or ""
                segs, has_tag, has_marker, cleaned, seg_score = self.prompts.extract_tags_from_text(
                    raw_text
                )
                if has_tag or has_marker:
                    chain_modified = True
                    if has_tag:
                        found_tag = True
                        tag_intent = PromptBuilder.tag_intent(raw_text)
                        if tag_intent == "refuse" or intent == "normal":
                            intent = tag_intent
                        if seg_score is not None:
                            voice_score = max(voice_score or 0, seg_score)
                        for s in segs:
                            if s not in voice_segments:
                                voice_segments.append(s)
                    if has_marker:
                        found_marker = True
                    if cleaned:
                        plain_texts.append(cleaned)
                        new_chain.append(Plain(cleaned))
                else:
                    if raw_text.strip():
                        plain_texts.append(raw_text.strip())
                    new_chain.append(comp)
            else:
                new_chain.append(comp)

        # 先为禁发、跳过或合成失败准备无标签的文字兜底。
        # 正常合成继续沿用原来的纯语音路径，其他插件补充的正文照常保留。
        if isinstance(stashed, dict) and stashed.get("fallback_text") and len(new_chain) == 1:
            if isinstance(new_chain[0], Plain) and new_chain[0].text.strip() == stashed["fallback_text"]:
                new_chain = []
                plain_texts = []
        if chain_modified and not new_chain and voice_segments:
            result.chain = [Plain(" ".join(voice_segments))]

        if not enable or not platform_ok or not self.plans.still_allowed(event):
            self.rhythm.skip(event, "blocked" if platform_ok else "unsupported_platform")
            if deferred := getattr(event, "_btts_deferred", None):
                event._btts_deferred = None
                self._abort_deferred(deferred)
            if chain_modified and new_chain:
                result.chain = new_chain
            return

        triggered = getattr(event, "_btts_trigger", None)
        if triggered is False or triggered is None:
            if deferred := getattr(event, "_btts_deferred", None):
                event._btts_deferred = None
                self._abort_deferred(deferred)
            if chain_modified and new_chain:
                result.chain = new_chain
            return

        reply_plain = " ".join(plain_texts).strip()
        split_mode = self.plans.is_split_language_mode()
        threshold = int(getattr(event, "_btts_threshold", 3) or 3)

        if getattr(event, "_btts_send_unknown", False):
            if chain_modified and new_chain:
                result.chain = new_chain
            return

        if chain_modified and new_chain:
            result.chain = new_chain
        if getattr(event, "_btts_delivery_consumed", False) or getattr(event, "_btts_simple_attempted", False):
            return
        if triggered == "tool_calling":
            if getattr(event, "_btts_tool_sent", False):
                if output_mode in TEXT_FIRST_MODES:
                    deferred = getattr(event, "_btts_deferred", None)
                    if deferred and reply_plain and getattr(event, "_btts_target_result", None) is None:
                        if output_mode == "text_async_voice":
                            await self.flush_pending_voice(event, False)
                        else:
                            self._bind_body(event, result)
                elif output_mode == "voice_only":
                    result.chain = [c for c in new_chain if not isinstance(c, Plain)]
                return
            state = getattr(event, "_btts_turn", None)
            if (getattr(event, "_btts_tool_running", False) or (state and state.pending_call())
                    or getattr(event, "_btts_tool_attempted", False)
                    or getattr(event, "_btts_skip_tag_fallback", False)):
                return
            if not found_tag or not voice_segments:
                self.rhythm.skip(event, getattr(event, "_btts_soft_block", "") or "no_tool")
                return
        model_done(event)
        content(event, "body", reply_plain)
        step(event, "mode", "fallback" if triggered == "tool_calling" else "simple",
             intent=intent, score=voice_score if found_tag and self.plans.get_enable_smart_judge() else None)
        if not self.rhythm.allow_intent(event, intent):
            return
        force_speak = getattr(event, "_btts_force_speak", False)
        if found_tag and self.plans.get_enable_smart_judge() and not force_speak and voice_score is None:
            # Legacy voice/jp tags were unscored. Label the default explicitly.
            voice_score = 3
            step(event, "mode", "legacy_score", score=voice_score)
        if getattr(event, "_btts_score_rejected", False) or (
            found_tag and self.plans.get_enable_smart_judge() and not force_speak and voice_score < threshold
        ):
            self.rhythm.skip(event, "score")
            return
        if found_tag:
            speech_text = " ".join(voice_segments).strip()
        elif not split_mode and (found_marker or force_speak):
            # A buffered result may also contain a progress message from an earlier tool.
            speech_text = getattr(event, "_btts_answer_text", "") or reply_plain
        else:
            self.rhythm.skip(event, "no_tag")
            return
        event._btts_simple_attempted = True
        line = self.clean_line(event, speech_text)
        if not line:
            return
        speech = DeferredSpeech(line)
        if output_mode == "text_async_voice" and new_chain:
            event._btts_delivery_consumed = True
            await self._flush_deferred(event, speech, caps)
            return
        sent = await self.speak(event, speech, wait_body=output_mode == "text_then_voice" and bool(new_chain))
        if getattr(event, "_btts_deferred", None):
            self._bind_body(event, result)
        elif sent and (output_mode == "voice_only" or not new_chain):
            result.chain = [c for c in new_chain if not isinstance(c, Plain)]

    def clean_line(self, event, text):
        start = time.monotonic()
        try:
            line = self.cleaning.prepare_speech(text)
        except (ValueError, IndexError, OverflowError, RecursionError, re.error) as exc:
            # Invalid replacement strings may predate validation at save time.
            step(event, "clean", "failed", start=start, error=type(exc).__name__)
            self.rhythm.skip(event, "invalid_rule")
            return ""
        content(event, "script", text)
        content(event, "spoken", line)
        step(event, "clean", "changed" if line != text else "unchanged", start=start,
             before=len(text), after=len(line))
        if not MEANINGFUL_SPEECH_PATTERN.search(line):
            self.rhythm.skip(event, "short")
        elif len(line) > self.plans.get_max_voice_length():
            self.rhythm.skip(event, "long")
        else:
            return line
        return ""

    def _abort_deferred(self, speech):
        if speech.audio_path:
            if self.plans.closing:
                self.files.safe_remove_file_sync(speech.audio_path)
            else:
                self.files.schedule_cache_cleanup(speech.audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)

    def _can_deliver(self, event):
        turn = getattr(event, "_btts_turn", None)
        return (
            not self.plans.closing
            and getattr(event, "_btts_generation", None) is self.plans.generation
            and self.plans.still_allowed(event, exact=True)
            and not event.is_stopped()
            and not (turn and turn.turn.cancellation_requested)
        )

    async def _flush_deferred(self, event, speech, caps=None):
        if speech.audio_path:
            return await self.speak(event, speech)
        caps = caps or inspect_event_platform(event)
        # WebChat closes its reply queue at the end of the host pipeline.
        # Start now too, but keep that pipeline alive during the final hook.
        if not caps.allow_background_async:
            event._btts_join = asyncio.Event()
        self.queue.submit(
            self.rhythm.delivery_key(event),
            lambda submitted: self.speak(event, speech, submitted=submitted),
            event,
        )

    async def _synthesize(self, event, speech, queued):
        only = self.plans.get_output_mode() == "voice_only"
        timeout = TTS_VOICE_ONLY_TIMEOUT_SEC if only else TTS_TIMEOUT_SEC
        retries = TTS_VOICE_ONLY_RETRY_COUNT if only else 0
        async with self.synthesis.speech_slot(timeout, event, queued=queued) as remaining:
            if not self._can_deliver(event):
                raise RuntimeError("语音权限已变更")
            start = time.monotonic()
            step(event, "synthesis", "started", budget=timeout, retries=retries)
            opts = dict(emotion=speech.emotion, style=speech.style, intensity=speech.intensity,
                        max_retries=retries, total_timeout=remaining)
            try:
                if self.plans.uses_direct_model():
                    model = self.plans.get_active_custom_tts_model()
                    if not model:
                        raise RuntimeError("语音服务不可用")
                    work = self.synthesis.synthesize_with_custom_tts(
                        model, speech.text, speed_override=speech.speed, **opts
                    )
                else:
                    provider = self.catalog.connected_provider(self.plans.voice.get("tts_provider_id"))
                    if not provider:
                        raise RuntimeError("语音服务不可用")
                    work = self.synthesis.provider_audio(provider, speech.text, speed=speech.speed, **opts)
                path = await asyncio.wait_for(work, remaining)
                if not path:
                    raise RuntimeError("空音频")
            except BaseException as exc:
                step(event, "synthesis", "failed", start=start, error=type(exc).__name__)
                raise
            step(event, "synthesis", "ready", start=start)
            return path

    async def speak(self, event, speech, *, wait_body=False, submitted=None, deadline=None):
        """Tool and simple replies share admission, synthesis, ordering and failure handling."""
        started = time.monotonic() if submitted is None else submitted
        status, detail = "blocked", ""
        path = speech.audio_path
        gkey, reservation = speech.gkey, None
        caps = inspect_event_platform(event)
        sending = None
        try:
            if not self._can_deliver(event):
                return False
            if not path:
                reserved, gkey, reservation = self.rhythm.try_reserve_group_cooldown(event)
                if not reserved:
                    status = "cooldown"
                    return False
                status = "synthesis"
                work = self._synthesize(event, speech, time.monotonic() - started)
                if deadline is None:
                    path = await work
                else:
                    path = await asyncio.wait_for(work, max(0, deadline - time.monotonic()))
            elif not await asyncio.to_thread(os.path.isfile, path):
                status, detail = "synthesis", "临时音频已失效"
                return False
            if not self._can_deliver(event):
                status = "blocked"
                return False
            if wait_body:
                # Keep the original grant. A later cooldown cannot discard paid
                # audio. Do not hold a group slot if the body callback never runs.
                self.files.schedule_cache_cleanup(path, delay=DEFERRED_CACHE_DELETE_DELAY_SEC)
                event._btts_deferred = DeferredSpeech(speech.text, audio_path=path, gkey=gkey)
                status = "waiting_body"
                step(event, "delivery", status, outcome=status)
                return False
            status = "send"
            record = build_voice_record(path, speech.text)
            sending = time.monotonic()
            step(event, "send", "started", platform=getattr(caps, "platform", ""))
            send_budget = caps.send_timeout_sec
            if deadline is not None:
                send_budget = min(send_budget, max(0, deadline - sending))
            receipt = await asyncio.wait_for(send_record(event, record, self.files), send_budget)
            if rejected(receipt):
                raise RuntimeError("平台拒收")
            status = "sent"
            if not self.plans.closing:
                if gkey:
                    self.rhythm.group_last_voice_ts[gkey] = time.monotonic()
                mid = self.rhythm.record_voice_transcript(event, speech.text, receipt)
                step(event, "send", "receipt" if mid else "accepted" if receipt is True else "returned",
                     start=sending, message_id=mid or "")
            return True
        except asyncio.CancelledError:
            status = "cancelled"
            raise
        except SpeechQueueFull:
            status = "busy"
            return False
        except Exception as exc:
            if status == "synthesis":
                if not self._can_deliver(event):
                    status = "blocked"
                else:
                    detail = preview_error(exc, bool(self.plans.voice.get("sample_id"))).replace("试听", "合成")
            elif status == "send":
                if isinstance(exc, asyncio.TimeoutError) or getattr(event, "_btts_send_unknown", False):
                    event._btts_send_unknown = True
                    status, detail = "unknown", "发送结果未知，未重发"
                else:
                    detail = "平台拒收" if str(exc) == "平台拒收" else "语音发送异常"
                step(event, "send", status, start=sending, error=type(exc).__name__)
            if status != "blocked":
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] {detail} ({type(exc).__name__})")
            return False
        finally:
            if status != "sent":
                self.rhythm.rollback_group_cooldown(gkey, reservation)
            if status != "waiting_body":
                if not self.plans.closing:
                    self.rhythm.delivery_counts[status] += 1
                    step(event, "delivery", status, start=started, outcome=status, detail=detail)
                if path:
                    if self.plans.closing:
                        await asyncio.to_thread(self.files.safe_remove_file_sync, path)
                    else:
                        delay = CACHE_DELETE_DELAY_SEC if status == "unknown" else AFTER_SENT_DELETE_DELAY_SEC
                        self.files.schedule_cache_cleanup(path, delay=delay)

    async def flush_pending_voice(self, event, spoke):
        speech = getattr(event, "_btts_deferred", None)
        if speech is None or getattr(event, "_btts_delivery_consumed", False):
            return bool(spoke)
        event._btts_delivery_consumed = True
        event._btts_deferred = event._btts_target_result = None
        async with self.plans.voice_scope(event):
            if not self._can_deliver(event):
                self._abort_deferred(speech)
                self.rhythm.delivery_counts["blocked"] += 1
                step(event, "delivery", "blocked", outcome="blocked")
                return False
            return await self._flush_deferred(event, speech)

    async def on_after_message_sent(self, event: AstrMessageEvent):
        current = event.get_result()
        state = getattr(event, "_btts_turn", None)
        if state is not None:
            state.record_sent(current)
        receipt = getattr(event, "_btts_receipt", None)
        if receipt is not None and receipt.result is current:
            receipt.restore(event)
            event._btts_receipt = None
            step(event, "body", "confirmed" if receipt.complete() else "unconfirmed", start=receipt.start)
        if join := getattr(event, "_btts_join", None):
            await join.wait()
            event._btts_join = None
        speech = getattr(event, "_btts_deferred", None)
        target = getattr(event, "_btts_target_result", None)
        if speech is None or target is None or current is not target:
            return
        if self.plans.closing or receipt is None or receipt.result is not current or not receipt.complete():
            event._btts_delivery_consumed = True
            event._btts_deferred = event._btts_target_result = None
            self._abort_deferred(speech)
            step(event, "delivery", "unconfirmed", outcome="unconfirmed")
            return
        await self.flush_pending_voice(event, spoke=False)
