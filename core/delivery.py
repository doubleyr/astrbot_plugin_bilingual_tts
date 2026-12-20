"""Render simple-mode replies and flush deferred audio once."""

from __future__ import annotations

import asyncio
import os

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent, MessageChain
from astrbot.api.message_components import Plain, Record
from astrbot.api.provider import LLMResponse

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
from .prompts import PromptBuilder
from .rhythm import ConversationRhythm
from .sessions import SessionDirectory
from .synthesis import Synthesizer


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

    async def strip_voice_tags_from_llm_response(self, event: AstrMessageEvent, resp: LLMResponse):
        """在响应落盘进多轮历史前剥离 <voice> 标签，避免上下文污染与重复 Token 消耗。"""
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

    async def handle_bilingual_tts_scoped(self, event):
        self.sessions.record_session_from_event(event)
        result = event.get_result()
        if not result or not result.chain:
            return

        enable = self.plans.voice_enabled()
        output_mode = self.plans.get_output_mode()
        max_len = self.plans.get_max_voice_length()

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

        if not enable or not self.plans.is_event_allowed(event):
            if chain_modified and new_chain:
                result.chain = new_chain
            return

        triggered = getattr(event, "_btts_trigger", None)
        if triggered is False or triggered is None:
            if chain_modified and new_chain:
                result.chain = new_chain
            return

        reply_plain = " ".join(plain_texts).strip()
        split_mode = self.plans.is_split_language_mode()
        force_speak = bool(getattr(event, "_btts_force_speak", False))
        threshold = int(getattr(event, "_btts_threshold", 3) or 3)

        if triggered == "tool_calling":
            if getattr(event, "_btts_tool_sent", False):
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=True, force_speak=force_speak)
                if output_mode == "voice_only":
                    non_plain = [c for c in new_chain if not isinstance(c, Plain)]
                    result.chain = non_plain
                elif chain_modified and new_chain:
                    result.chain = new_chain
                return
            if not found_tag:
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            speech_text = " ".join(voice_segments).strip()
        elif triggered == "self_smart":
            if found_tag:
                if not force_speak and voice_score < threshold:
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
                self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
        elif split_mode:
            if not found_tag:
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
        if speech_text and meaningful_cnt >= 2 and len(speech_text) <= max_len:
            reserved, gkey, reservation = self.rhythm.try_reserve_group_cooldown(event)
            if not reserved:
                if chain_modified and new_chain:
                    result.chain = new_chain
                return
            try:
                custom_model = (
                    self.plans.get_active_custom_tts_model() if self.plans.uses_direct_model() else None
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
                        audio_record = Record.fromFileSystem(audio_path)
                        self.files.schedule_cache_cleanup(audio_path, delay=CACHE_DELETE_DELAY_SEC)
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
                            audio_record = Record.fromFileSystem(audio_path)
                            self.files.schedule_cache_cleanup(audio_path, delay=CACHE_DELETE_DELAY_SEC)
                        else:
                            self.rhythm.rollback_group_cooldown(gkey, reservation)
                            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] TTS 返回空音频路径。")
                    else:
                        self.rhythm.rollback_group_cooldown(gkey, reservation)
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 未找到可用的 TTS 供应商。")
            except SpeechQueueFull:
                self.rhythm.rollback_group_cooldown(gkey, reservation)
            except asyncio.CancelledError:
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                raise
            except asyncio.TimeoutError:
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                logger.error(f"[{PLUGIN_DISPLAY_NAME}] TTS 合成超时（>{synth_timeout:.0f}s）。")
            except Exception as exc:
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                logger.error(
                    f"[{PLUGIN_DISPLAY_NAME}] TTS 合成失败 ({type(exc).__name__}) {preview_error(exc).replace('试听', '合成')}"
                )
        elif speech_text and len(speech_text) > max_len:
            logger.info(
                f"[{PLUGIN_DISPLAY_NAME}] 语音文本长度 {len(speech_text)} 超过上限 {max_len}，已跳过合成。"
            )

        if audio_record and not self.plans.still_allowed(event):
            self.rhythm.rollback_group_cooldown(gkey, reservation)
            self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
            audio_record = None
        if audio_record:
            # 将语音与文字拆分为独立消息发送，保持主 result.chain 为纯文本/图片，
            # 避免 AstrBot ResultDecorateStage 因含 Record 跳过 Reply 引用与 At 装饰。
            if output_mode == "voice_then_text":
                if new_chain:
                    try:
                        await event.send(MessageChain([audio_record]))
                        if audio_path:
                            self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                    except Exception:
                        logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 独立发送前置语音失败，回退至同链发送。")
                        new_chain.insert(0, audio_record)
                        if audio_path:
                            paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
                            paths.append(audio_path)
                            setattr(event, "_btts_cleanup_paths", paths)
                else:
                    new_chain = [audio_record]
                    if audio_path:
                        paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
                        paths.append(audio_path)
                        setattr(event, "_btts_cleanup_paths", paths)
            elif output_mode == "text_then_voice":
                if new_chain:
                    deferred = list(getattr(event, "_btts_deferred_voices", []) or [])
                    deferred.append((audio_record, audio_path))
                    setattr(event, "_btts_deferred_voices", deferred)
                    if audio_path:
                        self.files.schedule_cache_cleanup(audio_path, delay=DEFERRED_CACHE_DELETE_DELAY_SEC)
                else:
                    new_chain = [audio_record]
                    if audio_path:
                        paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
                        paths.append(audio_path)
                        setattr(event, "_btts_cleanup_paths", paths)
            else:
                non_plain = [c for c in new_chain if not isinstance(c, Plain)]
                new_chain = [audio_record, *non_plain]
                if audio_path:
                    paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
                    paths.append(audio_path)
                    setattr(event, "_btts_cleanup_paths", paths)

        if audio_record:
            self.rhythm.update_rhythm_after_turn(event, spoke_voice=True, force_speak=force_speak)
            if output_mode == "text_then_voice" and getattr(event, "_btts_deferred_voices", None):
                event._btts_deferred_transcript = speech_text
            else:
                self.rhythm.record_voice_transcript(event, speech_text)
        else:
            self.rhythm.update_rhythm_after_turn(event, spoke_voice=False)

        if new_chain:
            result.chain = new_chain

    async def on_after_message_sent(self, event: AstrMessageEvent):
        deferred = list(getattr(event, "_btts_deferred_voices", []) or [])
        if deferred:
            setattr(event, "_btts_deferred_voices", [])
            transcript = getattr(event, "_btts_deferred_transcript", "")
            event._btts_deferred_transcript = ""
            for audio_record, audio_path in deferred:
                if not self.plans.still_allowed(event):
                    self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                    continue
                if audio_path and not await asyncio.to_thread(os.path.isfile, audio_path):
                    self.files.cancel_cache_cleanup(audio_path)
                    logger.warning(
                        f"[{PLUGIN_DISPLAY_NAME}] 后置语音缓存文件已不存在（可能因上游响应超时过久已被清理），已跳过发送。"
                    )
                    continue
                try:
                    # File checks yield to the host. Recheck after a concurrent mute or reload.
                    if not self.plans.still_allowed(event):
                        continue
                    await event.send(MessageChain([audio_record]))
                    if transcript:
                        self.rhythm.record_voice_transcript(event, transcript)
                except Exception:
                    logger.error(f"[{PLUGIN_DISPLAY_NAME}] 发送后置语音失败。")
                finally:
                    if audio_path:
                        self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)

        paths = list(getattr(event, "_btts_cleanup_paths", []) or [])
        if not paths:
            return
        setattr(event, "_btts_cleanup_paths", [])
        for audio_path in paths:
            self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
