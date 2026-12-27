"""Render simple-mode replies and flush deferred audio once."""

from __future__ import annotations

import asyncio
import os
import re
import time
import unicodedata
from functools import partial
from statistics import median
from weakref import ref

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent
from astrbot.api.message_components import Plain
from astrbot.api.provider import LLMResponse

from ..compat import ResultContentType
from ..defaults import (
    AFTER_SENT_DELETE_DELAY_SEC,
    CACHE_DELETE_DELAY_SEC,
    CODE_PATTERN,
    DEFERRED_CACHE_DELETE_DELAY_SEC,
    MEANINGFUL_SPEECH_PATTERN,
    PLUGIN_DISPLAY_NAME,
    TTS_TIMEOUT_SEC,
    TTS_VOICE_ONLY_RETRY_COUNT,
    TTS_VOICE_ONLY_TIMEOUT_SEC,
    URL_PATTERN,
)
from .catalog import ProviderCatalog
from .cleaning import SpeechCleaner
from .diagnostics import content, model_done, step, step_state
from .errors import SpeechQueueFull, preview_error
from .files import AudioFiles
from .outbound import BodyReceipt, DeliveryBlocked, guard_webchat_close, rejected
from .plans import VoicePlans
from .platform_receipts import DeliveryUnknown, native_sender
from .platforms import (
    build_voice_record,
    check_delivery_allowed,
    environment_capabilities,
    inspect_event_platform,
    send_record,
)
from .rhythm import ConversationRhythm
from .runtime import DeliveryQueue
from .sessions import SessionDirectory
from .synthesis import DeferredSpeech, Synthesizer
from .tags import ReplyText, join_fragments, may_have_code, parse_reply, trim_body
from .turn import FinalBody, reply_state, voice_allowed, voice_score


_LIST_ITEM = re.compile(r"^\s*(?:[-*+•]\s+|\(?[0-9一二三四五六七八九十]+[)、]|\d+\.(?!\d))")
_NUMBER = re.compile(r"(?:(?<!\d)[-+−])?\d+(?:\.\d+)?%?")


def _requires_text(body: str, line: str) -> bool:
    """Catch observable losses before synthesis. Never infer intent from the user's message."""
    body, line = (unicodedata.normalize("NFKC", text) for text in (body, line))
    if URL_PATTERN.search(body) or (may_have_code(body) and CODE_PATTERN.search(body)):
        return True
    rows = body.splitlines()
    if (sum(bool(_LIST_ITEM.match(row)) for row in rows) >= 2
            or sum("|" in row for row in rows) >= 2):
        return True

    if _NUMBER.findall(body) != _NUMBER.findall(line):
        return True

    # Allow short replies and translations to vary in length. Compare only
    # meaningful characters, counting a wide character as two narrow ones.
    def width(text):
        return sum(2 if unicodedata.east_asian_width(c) in ("W", "F") else 1 for c in text if c.isalnum())

    size = width(body)
    return size >= 24 and 3 * width(line) < size


class ReplyDelivery:
    def __init__(
        self,
        *,
        catalog: ProviderCatalog,
        cleaning: SpeechCleaner,
        files: AudioFiles,
        plans: VoicePlans,
        rhythm: ConversationRhythm,
        sessions: SessionDirectory,
        synthesis: Synthesizer,
    ):
        self.catalog = catalog
        self.cleaning = cleaning
        self.files = files
        self.plans = plans
        self.rhythm = rhythm
        self.sessions = sessions
        self.synthesis = synthesis
        self.queue = DeliveryQueue(rhythm.delivery_counts)
        self.preparing: set[asyncio.Task] = set()

    async def close(self):
        # Only our preparation jobs are cancelled here, never AstrBot's presenter.
        tasks = list(self.preparing)
        for task in tasks:
            task.cancel()
        await self.queue.close()
        await asyncio.gather(*tasks, return_exceptions=True)

    @staticmethod
    def _is_streaming_finish(result) -> bool:
        return (
            ResultContentType is not None
            and getattr(result, "result_content_type", None) == ResultContentType.STREAMING_FINISH
        )

    def diagnostics(self):
        rows = list(self.rhythm.logs.export())
        completed = sorted(row["ms"] for row in rows if row["status"] == "sent")
        waiting = len(self.queue.waiting_for_slot)
        return {
            "median": round(median(completed)) if completed else None,
            "p95": completed[(95 * len(completed) - 1) // 100] if completed else None,
            "counts": dict(self.rhythm.delivery_counts),
            "active": len(self.queue.active) + len(self.preparing) - waiting, "waiting": self.queue.depth + waiting,
            "debug": self.rhythm.logs.debug,
            "recent": rows,
            "uptime": max(0, int(time.time() - self.rhythm.started)),
            "decisions": dict(self.rhythm.decisions),
            "skips": dict(self.rhythm.skips),
            "environment": environment_capabilities(self.plans.context),
        }

    async def strip_voice_tags_from_llm_response(self, event: AstrMessageEvent, resp: LLMResponse):
        """Extract speech before history is saved, preserving inline attachments."""
        state = reply_state(event)
        if self.plans.closing or (not self.plans.config.get("enable", True) and not state.mode):
            return
        chain = getattr(resp, "result_chain", None)
        if getattr(chain, "chain", None):
            state.answer = self._read_chain(chain)
            return
        text = getattr(resp, "completion_text", None)
        if not isinstance(text, str) or not text:
            return
        answer = state.answer = parse_reply(text)
        if answer.changed:
            resp.completion_text = answer.visible

    @staticmethod
    def _read_chain(result, *, fallback=True):
        """Remove controls across text fragments without moving attachments or quotes."""
        if len(result.chain) == 1 and isinstance(result.chain[0], Plain):
            answer = parse_reply(result.chain[0].text or "")
            if answer.changed:
                text = answer.visible if fallback else answer.body
                result.chain = [Plain(text)] if text else []
            return answer

        texts = [item.text or "" for item in result.chain if isinstance(item, Plain)]
        if not any("<" in text or "[" in text for text in texts):
            return ReplyText(" ".join(texts))
        removed = []
        joined, offsets = join_fragments(texts)
        answer = parse_reply(joined, removed=removed)
        if not answer.changed:
            return ReplyText(" ".join(texts))

        output = []
        starts = iter(offsets)
        index = 0
        for item in result.chain:
            if not isinstance(item, Plain):
                output.append(item)
                continue
            text = item.text or ""
            pos = next(starts)
            end = pos + len(text)
            start = pos
            keep = []
            while index < len(removed) and removed[index][0] < end:
                left, right = removed[index]
                if left > start:
                    keep.append(text[start-pos:left-pos])
                start = right
                if right > end:
                    break
                index += 1
            if start < end:
                keep.append(text[start-pos:])
            cleaned = "".join(keep)
            if cleaned.strip():
                output.append(item if cleaned == text else Plain(trim_body(cleaned)))
        # Match later presenter output using the actual surviving components.
        body = trim_body(" ".join(item.text for item in output if isinstance(item, Plain)))
        if fallback and not answer.body:
            first = next(i for i, part in enumerate(result.chain) if isinstance(part, Plain))
            output.insert(first, Plain(answer.visible))
        result.chain = output
        return ReplyText(body, answer.script, answer.score, changed=True)

    def _bind_body(self, event, result):
        state = reply_state(event)
        if state.receipt:
            state.receipt.restore(event)
        state.receipt = BodyReceipt(event, result, cancel_voice=self._abort_deferred)
        step(event, "body", "waiting_body")

    async def handle_bilingual_tts(self, event):
        state = reply_state(event)
        if not state.decision:
            self.sessions.record_session_from_event(event)
        result = event.get_result()
        if not getattr(result, "chain", None):
            return
        # An intermediate LINE result can be replaced without a host callback.
        previous = state.receipt
        if previous and previous.result is not result and native_sender(previous.original) == "line":
            previous.cancel(event)
            state.receipt = None
        await self._decorate(event, result, state)
        # LINE also needs a shared token when just an attachment remains, or
        # an intermediate result is presented outside the normal body path.
        if (result.chain and state.log and not state.receipt
                and native_sender(getattr(event, "send", None)) == "line"):
            state.receipt = BodyReceipt(event, result, track_body=False)

    async def _decorate(self, event, result, state):
        # Capture before the first await. A pending assistant message does not
        # confirm delivery. General notices must not consume the answer.
        if state.native and (state.mode == "tool" or state.blocked):
            if state.native.capture(result):
                return
            state.native.presenting = result
        if self._is_streaming_finish(result):
            self.rhythm.skip(event, "streaming_order")
            return
        kind = getattr(result, "result_content_type", None)
        if ResultContentType is not None and kind is not None and kind != ResultContentType.LLM_RESULT:
            return

        if state.final:
            final = state.final
            matched = final.apply(result)
            if state.other_tools or state.unfinished_tool:
                self._read_chain(result, fallback=False)
            if not matched:
                return
            state.final = None
            if not final.body:
                # The buffer may still contain query progress or attachments.
                return
            if state.pending:
                self._bind_body(event, result)
        elif state.completed:
            self._read_chain(result)
            return
        elif state.mode or state.answer or (kind is not None and self.plans.config.get("enable", True)):
            # Query progress can share a buffer with the answer. Only the
            # answer can authorize speech or start a body measurement.
            query = state.other_tools or (state.native and state.native.pending_call(other_only=True))
            shown = self._read_chain(result, fallback=not query)
            answer = state.answer or shown
            if query and (not state.answer or not shown.body.strip().endswith(answer.visible.strip())):
                return
            content(event, "body", answer.body)
            if state.mode and not self.plans.closing:
                if await self._present_voice(event, result, state, answer, shown):
                    return

        if not state.log or not result.chain or state.native:
            return
        text = " ".join(c.text for c in result.chain if isinstance(c, Plain) and c.text)
        if text:
            content(event, "body", text)
            if not state.receipt:
                state.receipt = BodyReceipt(event, result)

    async def _present_voice(self, event, result, state, answer, shown) -> bool:
        """Return true only when voice has replaced the final text."""
        if state.tool_sent:
            # Compatibility with hosts without the native turn hooks.
            if state.pending and shown.body and not state.receipt:
                if state.pending.after_body:
                    async with self.plans.voice_scope(event):
                        if self.start_ordered(event, state.pending):
                            self._bind_body(event, result)
                else:
                    await self.flush_pending_voice(event)
            return False
        if state.attempted or state.tool_running or state.unfinished_tool:
            return False
        if state.mode == "tool" and state.native and state.native.pending_call():
            return False
        state.answer = None
        model_done(event)
        if not answer.script:
            self.rhythm.skip(event, "no_tool" if state.mode == "tool" else "no_tag")
            return False

        async with self.plans.voice_scope(event):
            line = self.prepare_line(event, answer.script, answer.score, body=answer.visible,
                                     source="fallback" if state.mode == "tool" else "simple")
            if not line:
                return False
            mode = self.plans.get_output_mode()
            speech = DeferredSpeech(line)
            # A translation alone is readable fallback text, never the body.
            has_body = bool(answer.body.strip())
            if mode == "text_async_voice" and has_body:
                await self._flush_deferred(event, speech)
                return False
            if mode == "text_then_voice" and has_body:
                if self.start_ordered(event, speech):
                    self._bind_body(event, result)
                return False
            sent = await self.speak(event, speech)
            if sent and (mode == "voice_only" or not has_body):
                return FinalBody(answer.visible, "").apply(result)
        return False

    def prepare_line(self, event, text, score, *, source, body):
        """A tool and a tagged answer use the same one-shot admission rules."""
        state = reply_state(event)
        if state.attempted or state.send_unknown:
            return ""
        state.attempted = True
        smart = self.plans.get_enable_smart_judge()
        score = voice_score(score) if smart else None
        step(event, "mode", source, score=score)
        if state.blocked:
            return ""
        if (not state.mode or not self.plans.voice_enabled() or not self._can_deliver(event)
                or (source == "tool" and (state.mode != "tool" or not self.plans.get_enable_advanced_tts()))):
            self.rhythm.skip(event, "blocked")
            return ""
        if not check_delivery_allowed(event)[0]:
            self.rhythm.skip(event, "unsupported_platform")
            return ""
        if smart and (score is None or state.threshold is None or score < state.threshold):
            self.rhythm.skip(event, "score")
            return ""
        if not text:
            self.rhythm.skip(event, "short")
            return ""
        line = self.clean_line(event, text)
        if line and self.plans.get_output_mode() == "voice_only" and _requires_text(body, line):
            self.rhythm.skip(event, "text_required")
            return ""
        return line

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
        max_length = self.plans.get_max_voice_length()
        step(event, "clean", "changed" if line != text else "unchanged", start=start,
             before=len(text), after=len(line), max_length=max_length)
        if not MEANINGFUL_SPEECH_PATTERN.search(line):
            self.rhythm.skip(event, "short")
        elif len(line) > max_length:
            self.rhythm.skip(event, "long")
        else:
            return line
        return ""

    def _expire_deferred(self, state_ref, speech_ref):
        state, speech = state_ref(), speech_ref()
        if speech is None or (state and state.pending is not speech):
            return
        if state:
            state.take_pending()
        self._release(speech)
        self.rhythm.delivery_counts["expired"] += 1
        step_state(state, "delivery", "body_expired", outcome="body_expired")

    def _release(self, speech, sent=False):
        key, speech.gkey = speech.gkey, None
        if key is not None:
            self.rhythm.finish_group(key, speech, sent)

    def _discard_audio(self, speech, *, unknown=False):
        path, speech.audio_path = speech.audio_path, ""
        if not path:
            return
        if self.plans.closing:
            self.files.safe_remove_file_sync(path)
        else:
            delay = CACHE_DELETE_DELAY_SEC if unknown else AFTER_SENT_DELETE_DELAY_SEC
            self.files.schedule_cache_cleanup(path, delay=delay)

    def _abort_deferred(self, speech):
        # The body can fail before the coroutine even gets its first timeslice.
        self._release(speech)
        if speech.preparation:
            speech.preparation.cancel()
        self._discard_audio(speech)

    def _can_deliver(self, event):
        return voice_allowed(event, self.plans)

    async def _flush_deferred(self, event, speech):
        if speech.after_body:
            return await self._send(event, speech, time.monotonic())
        if not inspect_event_platform(event).allow_background_async:
            state = reply_state(event)
            state.join = asyncio.Event()
            guard_webchat_close(event, state.join)
        direct = self.plans.voice.get("active_custom_tts_id")
        self.queue.submit(
            self.rhythm.delivery_key(event),
            lambda submitted: self.speak(event, speech, submitted=submitted),
            event,
            service=("direct", direct) if direct else ("host", self.plans.voice.get("tts_provider_id")),
        )

    async def _synthesize(self, event, speech, queued):
        only = self.plans.get_output_mode() == "voice_only"
        timeout = TTS_VOICE_ONLY_TIMEOUT_SEC if only else TTS_TIMEOUT_SEC
        retries = TTS_VOICE_ONLY_RETRY_COUNT if only else 0
        async with self.synthesis.speech_slot(timeout, event, queued=queued) as remaining:
            self.queue.waiting_for_slot.discard(id(event))
            if not self._can_deliver(event):
                raise RuntimeError("语音权限已变更")
            start = time.monotonic()
            step(event, "synthesis", "started", budget=timeout, retries=retries)
            opts = dict(max_retries=retries, total_timeout=remaining)
            try:
                if self.plans.uses_direct_model():
                    model = self.plans.get_active_custom_tts_model()
                    if not model:
                        raise RuntimeError("语音服务不可用")
                    work = self.synthesis.synthesize_with_custom_tts(model, speech.text, **opts)
                else:
                    provider = self.catalog.connected_provider(self.plans.voice.get("tts_provider_id"))
                    if not provider:
                        raise RuntimeError("语音服务不可用")
                    work = self.synthesis.provider_audio(provider, speech.text, **opts)
                path = await asyncio.wait_for(work, remaining)
                if not path:
                    raise RuntimeError("空音频")
            except BaseException as exc:
                step(event, "synthesis", "failed", start=start, error=type(exc).__name__)
                raise
            step(event, "synthesis", "ready", start=start)
            return path

    def _outcome(self, event, status, start=None, detail=""):
        if not self.plans.closing:
            self.rhythm.delivery_counts[status] += 1
            step(event, "delivery", status, start=start, outcome=status, detail=detail)

    def _reserve(self, event, speech):
        if not self._can_deliver(event):
            self._outcome(event, "blocked")
            return False
        speech.gkey = self.rhythm.reserve_group(event, speech)
        if speech.gkey is None:
            self._outcome(event, "cooldown")
            return False
        return True

    def start_ordered(self, event, speech):
        """Start preparing a voice. Only the final body receipt may submit it."""
        state = reply_state(event)
        if speech.preparation or speech.audio_path:
            return state.pending is speech
        if not self._reserve(event, speech):
            if state.pending is speech:
                state.take_pending()
            return False
        state.pending = speech
        speech.after_body = True

        def settled(task):
            self.preparing.discard(task)
            # Cancellation before the first coroutine step skips its finally.
            if task.cancelled() and speech.preparation is task:
                speech.preparation = None
                if state.pending is speech:
                    state.take_pending()
                if speech.gkey is not None:
                    self._release(speech)
                    self._outcome(event, "cancelled")

        task = asyncio.create_task(self._prepare(event, speech, time.monotonic()))
        if not task.done():
            speech.preparation = task
        self.preparing.add(task)
        task.add_done_callback(settled)
        return True

    async def _prepare(self, event, speech, started, *, deadline=None):
        """All modes use one grant and one synthesis. Never wait here for the body."""
        state = reply_state(event)
        status, detail = "synthesis", ""
        try:
            if speech.after_body:
                self.queue.waiting_for_slot.add(id(event))
            if not self._can_deliver(event):
                status = "blocked"
                return False
            work = self._synthesize(event, speech, time.monotonic() - started)
            if deadline is None:
                speech.audio_path = await work
            else:
                speech.audio_path = await asyncio.wait_for(work, max(0, deadline - time.monotonic()))
            if speech.gkey is None or not self._can_deliver(event):
                status = "blocked"
                return False
            # If the presenter has already claimed this attempt it is waiting
            # on this task. Otherwise retain just the file with a bounded expiry.
            if speech.after_body and state.pending is speech:
                speech.expires_at = time.monotonic() + DEFERRED_CACHE_DELETE_DELAY_SEC
                self.files.schedule_cache_cleanup(
                    speech.audio_path, delay=DEFERRED_CACHE_DELETE_DELAY_SEC,
                    on_expire=partial(self._expire_deferred, ref(state), ref(speech)),
                )
                step(event, "delivery", "waiting_body", outcome="waiting_body")
            status = ""
            return True
        except asyncio.CancelledError:
            status = "cancelled"
            raise
        except SpeechQueueFull:
            status = "busy"
            return False
        except Exception as exc:
            if not self._can_deliver(event):
                status = "blocked"
            else:
                detail = preview_error(exc, bool(self.plans.voice.get("sample_id"))).replace("试听", "合成")
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] {detail} ({type(exc).__name__})")
            return False
        finally:
            self.queue.waiting_for_slot.discard(id(event))
            speech.preparation = None
            if status:
                if state.pending is speech:
                    state.take_pending()
                if speech.gkey is not None:
                    self._release(speech)
                    self._outcome(event, status, started, detail)
                self._discard_audio(speech)

    async def speak(self, event, speech, *, submitted=None, deadline=None):
        """Immediate modes and independent delivery do not require a body receipt."""
        started = time.monotonic() if submitted is None else submitted
        if not self._reserve(event, speech):
            return False
        if submitted is not None:
            self.queue.waiting_for_slot.add(id(event))
        if not await self._prepare(event, speech, started, deadline=deadline):
            return False
        return await self._send(event, speech, started, independent=submitted is not None, deadline=deadline)

    async def _send(self, event, speech, started, *, independent=False, deadline=None):
        status, detail = "blocked", ""
        path = speech.audio_path
        caps = inspect_event_platform(event)
        sending = None
        try:
            if speech.after_body and not await asyncio.to_thread(os.path.isfile, path):
                status, detail = "synthesis", "临时音频已失效"
                return False
            if not self._can_deliver(event):
                return False
            status = "send"
            record = build_voice_record(path, speech.text)
            sending = time.monotonic()
            step(event, "send", "started", platform=getattr(caps, "platform", ""))
            send_budget = caps.send_timeout_sec
            if deadline is not None:
                send_budget = min(send_budget, max(0, deadline - sending))
            receipt = await asyncio.wait_for(
                send_record(
                    event, record, self.files,
                    can_deliver=self._can_deliver, independent=independent,
                ),
                send_budget,
            )
            if rejected(receipt):
                raise RuntimeError("平台拒收")
            status = "sent"
            if not self.plans.closing:
                mid = self.rhythm.record_voice_transcript(event, speech.text, receipt)
                step(event, "send", "receipt" if mid else "accepted" if receipt is True else "returned",
                     start=sending, message_id=mid or "", detail=reply_state(event).receipt_detail)
            return True
        except asyncio.CancelledError:
            status = "cancelled"
            raise
        except DeliveryBlocked:
            status = "blocked"
            step(event, "send", status, start=sending)
            return False
        except Exception as exc:
            if status == "send":
                if isinstance(exc, (asyncio.TimeoutError, DeliveryUnknown)) or reply_state(event).send_unknown:
                    reply_state(event).send_unknown = True
                    status, detail = "unknown", "发送结果未知，未重发"
                else:
                    detail = "平台拒收" if str(exc) == "平台拒收" else "语音发送异常"
                step(event, "send", status, start=sending, error=type(exc).__name__)
            if status != "blocked":
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] {detail} ({type(exc).__name__})")
            return False
        finally:
            self._release(speech, status == "sent")
            self._outcome(event, status, started, detail)
            self._discard_audio(speech, unknown=status == "unknown")

    async def flush_pending_voice(self, event, spoke=False):
        state = reply_state(event)
        if state.pending is None:
            return spoke
        async with self.plans.voice_scope(event):
            speech = state.pending
            if speech is None:
                return spoke
            if speech.expires_at and time.monotonic() >= speech.expires_at:
                self._expire_deferred(ref(state), ref(speech))
                return False
            # Claim exactly once before waiting. A second callback cannot
            # submit the file or remove it from under the first sender.
            state.take_pending()
            if not self._can_deliver(event):
                self._abort_deferred(speech)
                self._outcome(event, "blocked")
                return False
            if task := speech.preparation:
                try:
                    if not await asyncio.shield(task):
                        return False
                except asyncio.CancelledError:
                    # The caller can be cancelled while the preparation
                    # belongs to it. Settle that attempt only once.
                    if speech.gkey is not None:
                        self._outcome(event, "cancelled")
                    self._abort_deferred(speech)
                    # A provider or plugin shutdown may cancel the child.
                    # Only propagate cancellation requested on this host hook.
                    if asyncio.current_task().cancelling():
                        raise
                    return False
            if speech.audio_path:
                self.files.cancel_cache_cleanup(speech.audio_path)
            return await self._flush_deferred(event, speech)

    async def on_after_message_sent(self, event: AstrMessageEvent):
        current = event.get_result()
        state = reply_state(event)
        if state.native:
            state.native.record_sent(current)
        receipt = state.receipt
        if receipt and receipt.result is current:
            state.receipt = None
            receipt.restore(event)
            confirmed = receipt.complete()
            if receipt.required or receipt.cancel_voice:
                step(event, "body", "confirmed" if confirmed else "unconfirmed", start=receipt.start,
                     outcome="pending" if confirmed and receipt.cancel_voice and state.pending else None)
            if receipt.cancel_voice and state.pending:
                if confirmed and not self.plans.closing:
                    await self.flush_pending_voice(event)
                else:
                    receipt.cancel(event)
                    step(event, "delivery", "unconfirmed", outcome="unconfirmed")
        if join := state.join:
            await join.wait()
            state.join = None
