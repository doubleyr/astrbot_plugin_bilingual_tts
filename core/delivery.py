"""Render simple-mode replies and flush deferred audio once."""

from __future__ import annotations

import asyncio
import os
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
from .errors import SpeechQueueFull, preview_error
from .files import AudioFiles
from .plans import VoicePlans
from .platforms import (
    send_record,
    needs_silk,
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
        self.queue = DeliveryQueue(rhythm.delivery_counts, rhythm.trace)

    @staticmethod
    def _is_streaming_finish(result) -> bool:
        return (
            ResultContentType is not None
            and getattr(result, "result_content_type", None) == ResultContentType.STREAMING_FINISH
        )

    def diagnostics(self):
        samples = self.queue.durations
        return {
            "counts": dict(self.rhythm.delivery_counts),
            "active": len(self.queue.active), "waiting": self.queue.depth,
            "cache": self.synthesis.cache.stats(), "merged": self.synthesis.shared.merged,
            "median": round(median(samples)) if samples else None,
            "recent": list(self.rhythm.history),
            "uptime": max(0, int(time.time() - self.rhythm.started)),
            "p95": sorted(samples)[(95 * len(samples) - 1) // 100] if samples else None,
            "sample_count": len(samples),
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
            },
        )
        # 仅有完整台词时，历史保留可读文本。发声成功时避免再把它作为正文发送。
        if not cleaned and segments:
            cleaned = " ".join(segments)
            event._btts_llm_extract["fallback_text"] = cleaned
        if cleaned:
            try:
                resp.completion_text = cleaned
            except Exception:
                pass

    @staticmethod
    def _pending_voice_tool_call(event) -> tuple[bool, str]:
        run = getattr(event, "_btts_run", None)
        messages = getattr(run, "messages", None)
        if not isinstance(messages, list) or not messages:
            return False, ""
        decision = messages[-1]
        if getattr(decision, "role", None) != "assistant":
            return False, ""
        calls = getattr(decision, "tool_calls", None) or ()
        has_voice_call = False
        for call in calls:
            fn = call.get("function") if isinstance(call, dict) else getattr(call, "function", None)
            name = fn.get("name") if isinstance(fn, dict) else getattr(fn, "name", None)
            if name == "send_voice_message":
                has_voice_call = True
                break
        if not has_voice_call:
            return False, ""
        content = getattr(decision, "content", None)
        narration = content if isinstance(content, str) else "".join(
            getattr(part, "text", "") or ""
            for part in content or ()
            if getattr(part, "type", None) == "text"
        )
        return True, narration

    def _matches_narration(self, raw_text: str, cleaned_text: str, narration: str) -> bool:
        if not narration.strip():
            return False
        candidates = [narration]
        segs, found_tag, found_marker, cleaned, _ = self.prompts.extract_tags_from_text(narration.strip())
        if found_tag or found_marker:
            if cleaned:
                candidates.append(cleaned)
            if segs:
                candidates.append(" ".join(segs))
        norm_targets = {"".join(item.split()) for item in candidates if item.strip()}
        return any("".join(text.split()) in norm_targets for text in (raw_text, cleaned_text) if text.strip())

    def _clean_text_only(self, result):
        # 保留引用、图片和代码示例。仅有台词时仍保留可读文字。
        body, speech = [], []
        changed = False
        for part in result.chain:
            if not isinstance(part, Plain):
                body.append(part)
                continue
            segments, tag, marker, cleaned, _ = self.prompts.extract_tags_from_text(part.text or "")
            if not tag and not marker:
                body.append(part)
                continue
            changed = True
            speech.extend(segments)
            if cleaned:
                body.append(Plain(cleaned))
        if changed:
            if speech and not any(isinstance(c, Plain) and (c.text or "").strip() for c in body):
                body.append(Plain(" ".join(speech)))
            result.chain = body

    async def handle_bilingual_tts(self, event):
        self.sessions.record_session_from_event(event)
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
        max_len = self.plans.get_max_voice_length()
        is_streaming_finish = self._is_streaming_finish(result)
        platform_ok, _, caps = check_delivery_allowed(event, output_mode)

        stashed = getattr(event, "_btts_llm_extract", None)
        setattr(event, "_btts_llm_extract", None)

        voice_segments: list[str] = (
            list(stashed.get("voice_segments", [])) if isinstance(stashed, dict) else []
        )
        found_tag = bool(stashed.get("found_tag")) if isinstance(stashed, dict) else False
        found_marker = bool(stashed.get("found_marker")) if isinstance(stashed, dict) else False
        voice_score = int(stashed.get("voice_score", 3)) if isinstance(stashed, dict) else 3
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
                        voice_score = max(voice_score, seg_score) if stashed else seg_score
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
        force_speak = bool(getattr(event, "_btts_force_speak", False))
        threshold = int(getattr(event, "_btts_threshold", 3) or 3)

        if getattr(event, "_btts_send_unknown", False):
            if chain_modified and new_chain:
                result.chain = new_chain
            return

        if is_streaming_finish and output_mode not in TEXT_FIRST_MODES:
            # A runner ignored the waiting hook. The body has already gone out.
            # Do not synthesize another message in the wrong order.
            if getattr(event, "_btts_tool_sent", False):
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=True, force_speak=force_speak)
            else:
                self.rhythm.skip(event, "streaming_order")
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
            return

        if triggered == "tool_calling":
            if getattr(event, "_btts_tool_sent", False):
                if output_mode in TEXT_FIRST_MODES:
                    deferred = getattr(event, "_btts_deferred", None)
                    if deferred and is_streaming_finish:
                        # RespondStage skips on_after_message_sent for STREAMING_FINISH;
                        # the streamed text has already been sent, so flush voice now.
                        event._btts_delivery_consumed = True
                        event._btts_deferred = event._btts_target_result = None
                        await self._flush_deferred(event, deferred, caps)
                        return
                    if deferred and new_chain:
                        event._btts_target_result = result
                        self.rhythm.trace("body", "pending")
                    elif deferred and deferred.audio_path:
                        event._btts_delivery_consumed = True
                        event._btts_deferred = event._btts_target_result = None
                        if needs_silk(caps.platform) or caps.platform == "line":
                            if await self._flush_deferred(event, deferred, caps) is True:
                                result.chain = []
                            return
                        result.chain = [build_voice_record(deferred.audio_path, deferred.text)]
                        event._btts_cleanup_paths = [
                            *getattr(event, "_btts_cleanup_paths", []),
                            deferred.audio_path,
                        ]
                        self.rhythm.trace("direct", "handoff", ms=deferred.synth_ms or 0)
                        self.rhythm.update_rhythm_after_turn(event, spoke_voice=True, force_speak=force_speak)
                        self.rhythm.record_voice_transcript(event, deferred.text, None)
                        return
                    elif deferred:
                        event._btts_delivery_consumed = True
                        event._btts_deferred = event._btts_target_result = None
                        if await self._flush_deferred(event, deferred, caps) is True:
                            result.chain = []
                        return
                else:
                    self.rhythm.update_rhythm_after_turn(event, spoke_voice=True, force_speak=force_speak)
                if output_mode == "voice_only":
                    non_plain = [c for c in new_chain if not isinstance(c, Plain)]
                    result.chain = non_plain
                elif chain_modified and new_chain:
                    result.chain = new_chain
                return
            pending_tool, decision_narration = self._pending_voice_tool_call(event)
            tool_active = getattr(event, "_btts_tool_running", False) or (
                pending_tool and not getattr(event, "_btts_tool_attempted", False)
            )
            # 工具即将执行、执行中或已失败时，残留标签只参与清洗，不能再启动一次合成。
            if tool_active or getattr(event, "_btts_tool_attempted", False):
                raw_text = "".join(c.text or "" for c in result.chain if isinstance(c, Plain))
                self._clean_text_only(result)
                cleaned_text = "".join(c.text or "" for c in result.chain if isinstance(c, Plain))
                if (
                    tool_active
                    and decision_narration.strip()
                    and getattr(event, "_btts_narration_result", None) is None
                    and self._matches_narration(raw_text, cleaned_text, decision_narration)
                ):
                    event._btts_narration_result = result
                    event._btts_narration_inflight = True
                if not tool_active:
                    self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                return
            if not found_tag or getattr(event, "_btts_score_rejected", False) or (
                self.plans.get_enable_smart_judge() and not force_speak and voice_score < threshold
            ):
                self.rhythm.skip(event, "score" if found_tag else "no_tool")
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            speech_text = " ".join(voice_segments).strip()
        elif triggered == "self_smart":
            if found_tag:
                if not force_speak and voice_score < threshold:
                    self.rhythm.skip(event, "score")
                    logger.info(
                        f"[{PLUGIN_DISPLAY_NAME}] 语音打分 {voice_score} 低于本轮阈值 {threshold}，已跳过语音。"
                    )
                    self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                    if chain_modified and new_chain:
                        result.chain = new_chain
                    return
                speech_text = " ".join(voice_segments).strip()
            elif not split_mode and (found_marker or force_speak):
                speech_text = reply_plain
            else:
                self.rhythm.skip(event, "no_tag")
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
        elif split_mode:
            if not found_tag:
                self.rhythm.skip(event, "no_tag")
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            speech_text = " ".join(voice_segments).strip()
        else:
            if triggered is not True:
                return
            speech_text = " ".join(voice_segments).strip() if found_tag else reply_plain

        skip_reason = self.cleaning.check_skip_before_tts(
            speech_text, reply_plain, from_tag=(found_tag and bool(speech_text))
        )
        if skip_reason:
            self.rhythm.skip(event, "rule")
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 触发防社死跳过（{skip_reason}），仅发文字。")
            self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
            if chain_modified and new_chain:
                result.chain = new_chain
            return

        if speech_text and self.plans.get_enable_text_clean():
            speech_text = self.cleaning.clean_speech_text(speech_text)

        meaningful_cnt = len(MEANINGFUL_SPEECH_PATTERN.findall(speech_text)) if speech_text else 0
        audio_record = None
        audio_path = ""
        if not speech_text or meaningful_cnt < 2:
            self.rhythm.skip(event, "short")
        elif len(speech_text) > max_len:
            self.rhythm.skip(event, "long")
        if speech_text and meaningful_cnt >= 2 and len(speech_text) <= max_len:
            if output_mode == "text_async_voice" and new_chain:
                result.chain = new_chain
                if getattr(event, "_btts_delivery_consumed", False):
                    return
                if is_streaming_finish:
                    event._btts_delivery_consumed = True
                    await self._flush_deferred(event, DeferredSpeech(speech_text), caps)
                    return
                event._btts_deferred = DeferredSpeech(speech_text)
                event._btts_target_result = result
                self.rhythm.trace("body", "pending")
                return
            reserved, gkey, reservation = self.rhythm.try_reserve_group_cooldown(event)
            if not reserved:
                self.rhythm.skip(event, "cooldown")
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            started = time.monotonic()
            failure = "synthesis"
            detail = ""
            try:
                custom_model = (
                    self.plans.get_active_custom_tts_model() if self.plans.uses_direct_model() else None
                )
                cleanup_delay = (
                    DEFERRED_CACHE_DELETE_DELAY_SEC
                    if output_mode == "text_then_voice" and new_chain and not is_streaming_finish
                    else CACHE_DELETE_DELAY_SEC
                )
                is_voice_only = output_mode == "voice_only"
                synth_timeout = TTS_VOICE_ONLY_TIMEOUT_SEC if is_voice_only else TTS_TIMEOUT_SEC
                synth_retries = TTS_VOICE_ONLY_RETRY_COUNT if is_voice_only else 0
                if custom_model:
                    logger.info(
                        f"[{PLUGIN_DISPLAY_NAME}] 正在使用自定义模型合成语音 ({custom_model.get('name', 'custom')} / {self.plans.get_target_language()})，{len(speech_text)} 字符"
                    )
                    async with self.synthesis.speech_slot(synth_timeout, event) as remaining:
                        audio_path = await asyncio.wait_for(
                            self.synthesis.synthesize_with_custom_tts(
                                custom_model,
                                speech_text,
                                max_retries=synth_retries,
                                total_timeout=remaining,
                            ),
                            timeout=remaining,
                        )
                    if audio_path:
                        audio_record = build_voice_record(audio_path, speech_text)
                        self.files.schedule_cache_cleanup(audio_path, delay=cleanup_delay)
                    else:
                        self.rhythm.rollback_group_cooldown(gkey, reservation)
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 自定义 TTS 返回空音频路径。")
                else:
                    tts_provider = self.catalog.connected_provider(self.plans.voice.get("tts_provider_id"))
                    if tts_provider:
                        logger.info(
                            f"[{PLUGIN_DISPLAY_NAME}] 正在合成语音 ({self.plans.get_target_language()})，{len(speech_text)} 字符"
                        )
                        async with self.synthesis.speech_slot(synth_timeout, event) as remaining:
                            audio_path = await asyncio.wait_for(
                                self.synthesis.provider_audio(
                                    tts_provider,
                                    speech_text,
                                    max_retries=synth_retries,
                                    total_timeout=remaining,
                                ),
                                timeout=remaining,
                            )
                        if audio_path:
                            audio_record = build_voice_record(audio_path, speech_text)
                            self.files.schedule_cache_cleanup(audio_path, delay=cleanup_delay)
                        else:
                            self.rhythm.rollback_group_cooldown(gkey, reservation)
                            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] TTS 返回空音频路径。")
                    else:
                        self.rhythm.rollback_group_cooldown(gkey, reservation)
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 未找到可用的语音服务。")
            except SpeechQueueFull:
                failure = "busy"
                self.rhythm.rollback_group_cooldown(gkey, reservation)
            except asyncio.CancelledError:
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                raise
            except asyncio.TimeoutError:
                detail = "合成超时，请检查网络和语音服务响应速度。"
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                logger.error(f"[{PLUGIN_DISPLAY_NAME}] TTS 合成超时（>{synth_timeout:.0f}s）。")
            except Exception as exc:
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                if self.plans.closing or not self.plans.still_allowed(event):
                    failure = "blocked"
                else:
                    detail = preview_error(exc).replace("试听", "合成")
                    logger.error(f"[{PLUGIN_DISPLAY_NAME}] TTS 合成失败 ({type(exc).__name__}) {detail}")
            if not audio_record:
                self.rhythm.trace("direct", failure, ms=round((time.monotonic() - started) * 1000), detail=detail)
        elif speech_text and len(speech_text) > max_len:
            logger.info(
                f"[{PLUGIN_DISPLAY_NAME}] 语音文本长度 {len(speech_text)} 超过上限 {max_len}，已跳过合成。"
            )

        if audio_record and not self.plans.still_allowed(event):
            self.rhythm.rollback_group_cooldown(gkey, reservation)
            self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
            audio_record = None
            self.rhythm.trace("direct", "blocked")
        receipt = None
        if audio_record:
            checked_send = needs_silk(caps.platform) or caps.platform == "line"
            if is_streaming_finish or (checked_send and (output_mode == "voice_only" or not new_chain)):
                # Keep the original text until checked delivery succeeds.
                if not is_streaming_finish and new_chain:
                    result.chain = new_chain
                try:
                    receipt = await asyncio.wait_for(
                        send_record(event, audio_record, self.files), timeout=caps.send_timeout_sec
                    )
                    if audio_path:
                        self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                except asyncio.TimeoutError:
                    event._btts_send_unknown = True
                    self.rhythm.rollback_group_cooldown(gkey, reservation)
                    self.rhythm.trace(
                        "direct", "send", ms=round((time.monotonic() - started) * 1000),
                        detail="发送超时，结果未知",
                    )
                    self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                    logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 语音发送超时。")
                    return
                except Exception as exc:
                    self.rhythm.rollback_group_cooldown(gkey, reservation)
                    if audio_path:
                        self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                    self.rhythm.trace(
                        "direct", "send", ms=round((time.monotonic() - started) * 1000),
                        detail=f"发送异常 ({type(exc).__name__})",
                    )
                    self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                    logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 语音发送失败 ({type(exc).__name__})。")
                    return
                if not is_streaming_finish:
                    result.chain = [c for c in new_chain if not isinstance(c, Plain)]
                self.rhythm.trace("direct", "sent", ms=round((time.monotonic() - started) * 1000))
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=True, force_speak=force_speak)
                self.rhythm.record_voice_transcript(event, speech_text, receipt)
                return
            # 将语音与文字拆分为独立消息发送，保持主 result.chain 为纯文本/图片，
            # 避免 AstrBot ResultDecorateStage 因含 Record 跳过 Reply 引用与 At 装饰。
            if output_mode == "voice_then_text":
                if new_chain:
                    try:
                        receipt = await asyncio.wait_for(
                            send_record(event, audio_record, self.files), timeout=caps.send_timeout_sec
                        )
                        if audio_path:
                            self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                    except asyncio.TimeoutError:
                        event._btts_send_unknown = True
                        # The adapter may already have delivered the record. Never resend it.
                        self.rhythm.rollback_group_cooldown(gkey, reservation)
                        self.rhythm.trace("direct", "send", ms=round((time.monotonic() - started) * 1000),
                                          detail="发送超时，结果未知")
                        self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 前置语音发送超时，保留正文。")
                        result.chain = new_chain
                        return
                    except Exception as exc:
                        # 适配器可能已提交语音才抛错，不能再把 Record 拼回正文重发。
                        self.rhythm.rollback_group_cooldown(gkey, reservation)
                        if audio_path:
                            self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                        self.rhythm.trace(
                            "direct", "send", ms=round((time.monotonic() - started) * 1000),
                            detail="发送失败，保留正文",
                        )
                        self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 前置语音发送异常 ({type(exc).__name__})，保留正文。")
                        result.chain = new_chain
                        return
                else:
                    new_chain = [audio_record]
                    if audio_path:
                        paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
                        paths.append(audio_path)
                        setattr(event, "_btts_cleanup_paths", paths)
            elif output_mode == "text_then_voice" and new_chain:
                result.chain = new_chain
                if getattr(event, "_btts_delivery_consumed", False):
                    self.rhythm.rollback_group_cooldown(gkey, reservation)
                    if audio_path:
                        self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                    return
                event._btts_deferred = DeferredSpeech(
                    speech_text,
                    audio_path=audio_path,
                    gkey=gkey,
                    reservation=reservation,
                    synth_ms=round((time.monotonic() - started) * 1000),
                )
                event._btts_target_result = result
                self.rhythm.trace("body", "pending")
                return
            elif output_mode in TEXT_FIRST_MODES:
                # A tag-only response has no separate body to trigger an after-send hook.
                new_chain = [audio_record]
                event._btts_cleanup_paths = [*getattr(event, "_btts_cleanup_paths", []), audio_path]
            else:
                non_plain = [c for c in new_chain if not isinstance(c, Plain)]
                new_chain = [audio_record, *non_plain]
                if audio_path:
                    paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
                    paths.append(audio_path)
                    setattr(event, "_btts_cleanup_paths", paths)

        if audio_record:
            status = "handoff" if any(c is audio_record for c in new_chain) else "sent"
            self.rhythm.trace("direct", status, ms=round((time.monotonic() - started) * 1000))
            self.rhythm.update_rhythm_after_turn(event, spoke_voice=True, force_speak=force_speak)
            self.rhythm.record_voice_transcript(event, speech_text, receipt)
        else:
            self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)

        if new_chain:
            result.chain = new_chain

    def _abort_deferred(self, speech: DeferredSpeech):
        self.rhythm.rollback_group_cooldown(speech.gkey, speech.reservation)
        if speech.audio_path:
            if self.plans.closing:
                self.files.safe_remove_file_sync(speech.audio_path)
            else:
                self.files.schedule_cache_cleanup(speech.audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)

    def _can_deliver(self, event):
        return (
            not self.plans.closing
            and getattr(event, "_btts_generation", None) is self.plans.generation
            and self.plans.still_allowed(event, exact=True)
            and not event.is_stopped()
        )

    async def _flush_deferred(self, event, speech: DeferredSpeech, caps=None):
        if caps is None:
            caps = inspect_event_platform(event)
        if self.plans.get_output_mode() != "text_async_voice" or not caps.allow_background_async:
            return await self._deliver(event, speech, time.monotonic())
        key = self.rhythm.delivery_key(event)
        self.queue.submit(
            key, lambda submitted: self._deliver(event, speech, submitted),
            bool(self.rhythm._get_group_key(event) and self.plans.get_group_cooldown() > 0),
        )
        return None

    async def _deliver(self, event, speech: DeferredSpeech, submitted):
        outcome = "blocked"
        started = ready = sending = None
        detail = ""
        path = speech.audio_path
        gkey, reservation = speech.gkey, speech.reservation
        caps = inspect_event_platform(event)
        try:
            if not self._can_deliver(event):
                return False
            if not path:
                reserved, gkey, reservation = self.rhythm.try_reserve_group_cooldown(event)
                if not reserved:
                    outcome = "cooldown"
                    return False
                outcome = "synthesis"
                queued = time.monotonic() - submitted
                async with self.synthesis.speech_slot(TTS_TIMEOUT_SEC, event, queued=queued) as remaining:
                    if not self._can_deliver(event):
                        outcome = "blocked"
                        return False
                    started = time.monotonic()
                    model = self.plans.get_active_custom_tts_model() if self.plans.uses_direct_model() else None
                    if model:
                        work = self.synthesis.synthesize_with_custom_tts(
                            model, speech.text, emotion=speech.emotion, speed_override=speech.speed,
                            style=speech.style, intensity=speech.intensity,
                            max_retries=0, total_timeout=remaining,
                        )
                    else:
                        provider = self.catalog.connected_provider(self.plans.voice.get("tts_provider_id"))
                        if not provider:
                            return False
                        work = self.synthesis.provider_audio(
                            provider, speech.text, emotion=speech.emotion, speed=speech.speed,
                            style=speech.style, intensity=speech.intensity,
                            max_retries=0, total_timeout=remaining,
                        )
                    path = await asyncio.wait_for(work, timeout=remaining)
                    ready = time.monotonic()
            if not path or not await asyncio.to_thread(os.path.isfile, path):
                outcome = "synthesis"
                return False
            if not self._can_deliver(event):
                outcome = "blocked"
                return False
            record = build_voice_record(path, speech.text)
            outcome = "send"
            sending = time.monotonic()
            receipt = await asyncio.wait_for(
                send_record(event, record, self.files), timeout=caps.send_timeout_sec
            )
            outcome = "sent"
            if not self.plans.closing:
                self.rhythm.record_voice_transcript(event, speech.text, receipt)
                self.rhythm.update_rhythm_after_turn(
                    event, spoke_voice=True, force_speak=bool(getattr(event, "_btts_force_speak", False))
                )
            return True
        except asyncio.CancelledError:
            outcome = "cancelled"
            raise
        except SpeechQueueFull:
            outcome = "busy"
            return False
        except Exception as exc:
            if outcome == "synthesis" and (self.plans.closing or self.plans.generation is not getattr(event, "_btts_generation", None)
                                           or not self.plans.still_allowed(event)):
                outcome = "blocked"
                return False
            if outcome == "synthesis":
                detail = preview_error(exc, bool(self.plans.voice.get("sample_id"))).replace("试听", "合成")
            if outcome == "send" and isinstance(exc, asyncio.TimeoutError):
                event._btts_send_unknown = True
                detail = "发送超时，结果未知"
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 后置语音异常 ({outcome}/{type(exc).__name__})")
            return False
        finally:
            if outcome != "sent":
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                if not self.plans.closing:
                    self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
            if not self.plans.closing:
                self.rhythm.delivery_counts[outcome] += 1
                elapsed = round((time.monotonic() - submitted) * 1000)
                if outcome == "sent":
                    self.queue.durations.append(elapsed)
                row = {"ms": elapsed, "detail": detail}
                if started is not None:
                    row["queue_ms"] = round((started - submitted) * 1000)
                if ready is not None and started is not None:
                    row["synth_ms"] = round((ready - started) * 1000)
                elif speech.synth_ms is not None:
                    row["synth_ms"] = speech.synth_ms
                if sending is not None:
                    row["send_ms"] = round((time.monotonic() - sending) * 1000)
                self.rhythm.trace("delivery", outcome, **row)
            if path:
                if self.plans.closing:
                    await asyncio.to_thread(self.files.safe_remove_file_sync, path)
                else:
                    self.files.schedule_cache_cleanup(path, delay=AFTER_SENT_DELETE_DELAY_SEC)

    async def finish_after_sent_body(self, event, spoke):
        speech = getattr(event, "_btts_deferred", None)
        if speech is None:
            if not getattr(event, "_btts_delivery_consumed", False):
                self.rhythm.update_rhythm_after_turn(
                    event, spoke_voice=spoke, force_speak=bool(getattr(event, "_btts_force_speak", False))
                )
            return bool(spoke)
        event._btts_delivery_consumed = True
        event._btts_deferred = event._btts_target_result = None
        async with self.plans.voice_scope(event):
            if not self._can_deliver(event):
                self._abort_deferred(speech)
                self.rhythm.delivery_counts["blocked"] += 1
                self.rhythm.trace("delivery", "blocked")
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                return False
            return await self._flush_deferred(event, speech)

    async def on_after_message_sent(self, event: AstrMessageEvent):
        current = event.get_result()
        sent = getattr(event, "_btts_body_sent", None)
        narration_result = getattr(event, "_btts_narration_result", None)
        narration_inflight = bool(getattr(event, "_btts_narration_inflight", False))
        narration_matched = False

        if narration_result is not None:
            if current is narration_result or (current is None and narration_inflight):
                narration_matched = True
                event._btts_narration_inflight = False
                event._btts_narration_sent = True
                event._btts_sent_result = narration_result
                if sent is not None:
                    sent.set()
        elif sent is not None and current is not None:
            chain = getattr(current, "chain", None) or ()
            text = "".join(c.text or "" for c in chain if isinstance(c, Plain))
            if text.strip():
                event._btts_sent_text = text
                event._btts_sent_result = current
                texts = getattr(event, "_btts_sent_texts", None)
                if not isinstance(texts, set):
                    texts = set()
                    event._btts_sent_texts = texts
                texts.add("".join(text.split()))
                sent.set()

        paths = getattr(event, "_btts_cleanup_paths", None) or []
        event._btts_cleanup_paths = []
        for path in paths:
            self.files.schedule_cache_cleanup(path, delay=AFTER_SENT_DELETE_DELAY_SEC)

        speech = getattr(event, "_btts_deferred", None)
        target = getattr(event, "_btts_target_result", None)
        if speech is None or target is None:
            return
        # Consume before yielding. No hook means no synthesis, file, or cooldown reservation.
        event._btts_delivery_consumed = True
        event._btts_deferred = event._btts_target_result = None
        if self.plans.closing:
            self._abort_deferred(speech)
            return
        target_matched = current is target or (narration_matched and target is narration_result)
        if not target_matched:
            self._abort_deferred(speech)
            self.rhythm.delivery_counts["blocked"] += 1
            self.rhythm.trace("delivery", "blocked")
            self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
            return
        async with self.plans.voice_scope(event):
            if not self._can_deliver(event):
                self._abort_deferred(speech)
                self.rhythm.delivery_counts["blocked"] += 1
                self.rhythm.trace("delivery", "blocked")
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                return
            await self._flush_deferred(event, speech)
