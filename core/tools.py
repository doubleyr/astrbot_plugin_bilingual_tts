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
            event._btts_body_sent = asyncio.Event()
            event._btts_sent_result = None
            event._btts_sent_text = ""
            event._btts_sent_texts = set()
            event._btts_narration_result = None
            event._btts_narration_inflight = False
            event._btts_narration_sent = False
            event._btts_has_narration = False

    def _clean_decision_narration(self, decision) -> None:
        if decision is None:
            return
        content = getattr(decision, "content", None)
        if isinstance(content, str):
            segments, found_tag, found_marker, cleaned, _ = self.prompts.extract_tags_from_text(content)
            if found_tag or found_marker:
                replacement = cleaned or " ".join(segments)
                if replacement:
                    try:
                        decision.content = replacement
                    except Exception:
                        pass
            return
        if isinstance(content, list):
            for part in content:
                if getattr(part, "type", None) != "text":
                    continue
                raw = getattr(part, "text", None)
                if not isinstance(raw, str) or not raw:
                    continue
                segments, found_tag, found_marker, cleaned, _ = self.prompts.extract_tags_from_text(raw)
                if found_tag or found_marker:
                    replacement = cleaned or " ".join(segments)
                    if replacement:
                        try:
                            part.text = replacement
                        except Exception:
                            pass

    async def finish_voice_turn(self, event: AstrMessageEvent, run_context, response, delivery):
        if getattr(event, "_btts_run", None) is not run_context:
            return
        event._btts_run = None
        event._btts_body_sent = None
        pending = getattr(event, "_btts_pending_reply", None)
        event._btts_pending_reply = None
        if pending is None:
            return
        turn, output, history, spoke, mode, decision = pending
        if (
            response is not None
            or run_context.run_end_reason != "completed"
            or turn.cancellation_requested
            or event.is_stopped()
        ):
            event._btts_narration_inflight = False
            event._btts_target_result = None
            deferred = getattr(event, "_btts_deferred", None)
            event._btts_deferred = None
            if deferred is not None:
                self.rhythm.rollback_group_cooldown(deferred.gkey, deferred.reservation)
                if deferred.audio_path:
                    self.files.schedule_cache_cleanup(deferred.audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
            return

        if mode != "emit":
            self._clean_decision_narration(decision)

        # 此时运行器已补齐 tool 消息，历史仍未提交。通过原生消息事件走
        # ResultDecorateStage 和 RespondStage，保留引用、@ 以及后置语音。
        if mode == "emit":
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
            return

        # 前置正文已在 assistant 工具决策中，绝不再 emit 或追加历史。
        if mode == "sent" or getattr(event, "_btts_narration_sent", False):
            delivered = await delivery.finish_after_sent_body(event, spoke)
            if delivered is None:
                logger.info(f"[{PLUGIN_DISPLAY_NAME}] 单轮正文已发，语音已入队")
            else:
                logger.info(
                    f"[{PLUGIN_DISPLAY_NAME}] 单轮完成（前置正文已发）voice={int(bool(delivered))} text=1"
                )
            return

        if mode == "inflight":
            # RespondStage 仍在发送前置正文：若有后置语音，由 on_after_message_sent 接力发送；
            # 否则在此更新本轮节奏。
            if getattr(event, "_btts_deferred", None) is not None:
                logger.info(f"[{PLUGIN_DISPLAY_NAME}] 单轮前置正文发送中，语音待发送")
            else:
                self.rhythm.update_rhythm_after_turn(
                    event,
                    spoke_voice=spoke,
                    force_speak=bool(getattr(event, "_btts_force_speak", False)),
                )
                logger.info(f"[{PLUGIN_DISPLAY_NAME}] 单轮完成（前置正文发送中）voice={int(spoke)} text=1")
            return

        # mode == "pending_in_turn": 前置正文仍在 turn 队列或缓冲中，将由宿主流水线按序处理。
        if getattr(event, "_btts_deferred", None) is not None:
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 单轮前置正文待发送，语音待发送")
        else:
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 单轮完成（沿用宿主前置正文）voice={int(spoke)} text=1")

    @staticmethod
    def _extract_narration(decision) -> str:
        content = getattr(decision, "content", None)
        if isinstance(content, str):
            return content
        return "".join(
            getattr(part, "text", "") or ""
            for part in content or ()
            if getattr(part, "type", None) == "text"
        )

    @staticmethod
    def _norm_text(text: str) -> str:
        return "".join((text or "").split())

    def _matches_body(self, candidate_text: str, narration: str, reply_text: str = "") -> bool:
        norm = self._norm_text(candidate_text)
        if not norm:
            return False
        candidates: list[str] = []
        for raw in (narration, reply_text):
            if isinstance(raw, str) and raw.strip():
                candidates.append(raw)
                segs, found_tag, found_marker, cleaned, _ = self.prompts.extract_tags_from_text(raw.strip())
                if found_tag or found_marker:
                    if cleaned:
                        candidates.append(cleaned)
                    if segs:
                        candidates.append(" ".join(segs))
        return any(self._norm_text(item) == norm for item in candidates)

    @staticmethod
    def _plain_text_of_result(result) -> str:
        chain = getattr(result, "chain", None) or ()
        parts: list[str] = []
        for comp in chain:
            text = getattr(comp, "text", None)
            if isinstance(text, str) and type(comp).__name__ == "Plain":
                parts.append(text)
        return "".join(parts)

    def _is_narration_result(self, event, narration: str, reply_text: str = "") -> bool:
        current = event.get_result()
        if not getattr(current, "chain", None):
            return False
        narration_result = getattr(event, "_btts_narration_result", None)
        if narration_result is not None and current is narration_result:
            return True
        if not narration.strip():
            return False
        return self._matches_body(self._plain_text_of_result(current), narration, reply_text)

    def _has_unrelated_unsent_result(self, event, narration: str = "", reply_text: str = "") -> bool:
        current = event.get_result()
        if not getattr(current, "chain", None):
            return False
        if current is getattr(event, "_btts_sent_result", None) and self._sent_matches_body(
            event, narration, reply_text
        ):
            return False
        if narration.strip() and self._is_narration_result(event, narration, reply_text):
            return False
        return True

    def _sent_matches_body(self, event, narration: str, reply_text: str = "") -> bool:
        if getattr(event, "_btts_narration_sent", False):
            return True
        sent_texts = getattr(event, "_btts_sent_texts", None)
        if isinstance(sent_texts, set) and sent_texts:
            return any(self._matches_body(item, narration, reply_text) for item in sent_texts)
        sent_text = getattr(event, "_btts_sent_text", "")
        if isinstance(sent_text, str) and sent_text.strip():
            return self._matches_body(sent_text, narration, reply_text)
        return False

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
        messages = run.messages
        decision = messages[-1] if messages else None
        narration = self._extract_narration(decision) if getattr(decision, "role", None) == "assistant" else ""
        if narration.strip():
            event._btts_has_narration = True
        if (
            turn is None
            or turn.cancellation_requested
            or event.is_stopped()
            or self._has_unrelated_unsent_result(event, narration, reply_text)
        ):
            return fallback("会话状态变化或已有回复")
        if len(messages) < 2 or getattr(messages[-2], "role", None) != "user":
            return fallback("本轮非独立调用")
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

        # 只要 assistant 决策含可见前置正文，AstrBot 运行器在进入工具前已将其写入
        # run_context.messages 并 emit 到 turn，插件绝不能再重复 emit 或追加历史。
        if narration.strip():
            return turn, None, None, True, narration, decision

        # 无前置文字时，兼容外部已提前发送且内容匹配 reply_text 的场景。
        if getattr(event, "_btts_sent_result", None) is not None:
            if self._sent_matches_body(event, "", reply_text):
                return turn, None, None, True, "", decision
            return fallback("已发送内容与本轮正文不符")

        cleaned = ""
        if isinstance(reply_text, str) and reply_text.strip() and len(reply_text) <= MAX_TEXT_FIELD_LEN:
            candidate = self.prompts.extract_tags_from_text(reply_text.strip())[3].strip()
            if candidate and not re.search(r"</?(?:voice|jp)\b", candidate, re.I):
                cleaned = candidate
        if not cleaned:
            return fallback("缺少有效正文")
        output = MessageCompleted(message_id=uuid.uuid4().hex, content=(PlainOutput(text=cleaned),))
        history = Message(role="assistant", content=[TextPart(text=cleaned)])
        return turn, output, history, False, "", decision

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

        if getattr(event, "_btts_pending_reply", None) is not None:
            return "本轮已有回复，请勿重复调用。"
        if getattr(event, "_btts_tool_attempted", False):
            return "本轮已尝试处理语音，请勿重复调用。"
        try:
            plan = self._prepare_single_round(event, reply_text)
        except Exception as exc:
            logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 单轮能力检查失败，沿用原流程 ({type(exc).__name__})")
            plan = None

        async def finish(
            result: str,
            *,
            spoke: bool = False,
            text_prompt: str = "请直接用文字回复。",
        ) -> str | None:
            def fallback_text() -> str:
                if spoke and output_mode == "voice_only":
                    return result
                has_body = bool(
                    getattr(event, "_btts_has_narration", False)
                    or getattr(event, "_btts_narration_sent", False)
                    or getattr(event, "_btts_narration_inflight", False)
                    or getattr(event, "_btts_sent_result", None) is not None
                )
                if has_body or not text_prompt:
                    return result
                return f"{result}{text_prompt}"

            resolved = plan
            if resolved is None and getattr(event, "_btts_sent_result", None) is not None:
                try:
                    resolved = self._prepare_single_round(event, reply_text)
                except Exception as exc:
                    logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 单轮收尾检查失败，沿用原流程 ({type(exc).__name__})")
                    resolved = None
            if resolved is None:
                return fallback_text()

            turn, output, history, narration_owned, narration, decision = resolved
            if narration_owned:
                is_sent = self._sent_matches_body(event, narration, reply_text)
                is_inflight = bool(getattr(event, "_btts_narration_inflight", False)) or self._is_narration_result(
                    event, narration, reply_text
                )
                if not is_sent and is_inflight:
                    if getattr(event, "_btts_narration_result", None) is None and self._is_narration_result(
                        event, narration, reply_text
                    ):
                        event._btts_narration_result = event.get_result()
                        event._btts_narration_inflight = True
                    sent = getattr(event, "_btts_body_sent", None)
                    if sent is not None and not sent.is_set():
                        try:
                            await asyncio.wait_for(sent.wait(), timeout=3.0)
                        except asyncio.TimeoutError:
                            pass
                    is_sent = self._sent_matches_body(event, narration, reply_text)
                    is_inflight = (
                        not is_sent
                        and (
                            bool(getattr(event, "_btts_narration_inflight", False))
                            or self._is_narration_result(event, narration, reply_text)
                        )
                    )

                if self._has_unrelated_unsent_result(event, narration, reply_text):
                    return fallback_text()

                if is_sent:
                    sent_result = getattr(event, "_btts_sent_result", None)
                    current = event.get_result()
                    # AstrBot 4.30.5 对 None 返回值会直接发送残留的结果链。
                    if current is not None and (
                        current is sent_result or self._is_narration_result(event, narration, reply_text)
                    ):
                        event.clear_result()
                    event._btts_pending_reply = (turn, None, None, spoke, "sent", decision)
                    return None

                if is_inflight:
                    nres = getattr(event, "_btts_narration_result", None)
                    if nres is None and self._is_narration_result(event, narration, reply_text):
                        nres = event.get_result()
                    if nres is not None:
                        event._btts_narration_result = nres
                        event._btts_narration_inflight = True
                        if getattr(event, "_btts_deferred", None) is not None:
                            event._btts_target_result = nres
                        # 清掉 event.result 防止 tool_executor 把正在发送的前置正文重发；
                        # RespondStage 持有局部引用不受影响，发完后会继续触发 on_after_message_sent。
                        if event.get_result() is nres:
                            event.clear_result()
                    event._btts_pending_reply = (turn, None, None, spoke, "inflight", decision)
                    return None

                event._btts_pending_reply = (turn, None, None, spoke, "pending_in_turn", decision)
                return None

            if self._has_unrelated_unsent_result(event):
                return fallback_text()
            if spoke and output_mode == "voice_only":
                output = history = None
            event._btts_pending_reply = (turn, output, history, spoke, "emit", decision)
            # 执行器看到 None 时会检查事件结果，切勿在此提前 set_result。
            return None

        event._btts_tool_attempted = True
        output_mode = self.plans.get_output_mode()
        if not self.plans.voice_enabled() or not self.plans.get_enable_advanced_tts():
            return await finish("语音工具未启用。", text_prompt="请直接输出文字回复。")
        if not self.plans.still_allowed(event):
            return await finish("当前会话未开放语音权限。", text_prompt="请直接输出文字回复。")
        if getattr(event, "_btts_send_unknown", False):
            return await finish("语音发送结果未知。", text_prompt="请勿重发，请直接用文字回复。")
        blocked_reason = str(getattr(event, "_btts_tool_blocked_reason", "") or "")
        if getattr(event, "_btts_score_rejected", False):
            return await finish("本轮语音评分未达门槛。", text_prompt="请仅输出文字回复，不再调用语音工具。")
        if blocked_reason or getattr(event, "_btts_trigger", None) is False:
            reason_tip = f"（{blocked_reason}）" if blocked_reason else ""
            return await finish(f"本轮禁止发送语音{reason_tip}，未调用语音合成。", text_prompt="请直接输出纯文本回复。")
        platform_ok, platform_reason, caps = check_delivery_allowed(event, output_mode)
        if not platform_ok:
            return await finish(f"{platform_reason}。", text_prompt="请直接输出文字回复。")
        if self.plans.get_enable_smart_judge() and not getattr(event, "_btts_force_speak", False):
            threshold = getattr(event, "_btts_threshold", 3)
            # AstrBot number may arrive as 3 or 3.0. Reject bool, fractions and non-finite values.
            if type(score) not in (int, float) or score not in (1, 2, 3, 4, 5) or score < threshold:
                event._btts_score_rejected = True
                self.rhythm.skip(event, "score")
                return await finish("本轮评分无效或未达门槛。", text_prompt="请仅输出文字回复，不再调用语音工具。")
        speech_text = str(text or "").strip()
        skip_reason = self.cleaning.check_skip_before_tts(speech_text, speech_text, from_tag=True)
        if skip_reason:
            self.rhythm.skip(event, "rule")
            return await finish(f"台词命中跳过规则（{skip_reason}）。", text_prompt="请直接输出文字回复。")
        if speech_text and self.plans.get_enable_text_clean():
            speech_text = self.cleaning.clean_speech_text(speech_text)

        max_len = self.plans.get_max_voice_length()
        if not speech_text or len(MEANINGFUL_SPEECH_PATTERN.findall(speech_text)) < 2:
            self.rhythm.skip(event, "short")
            return await finish("台词内容为空或有效字符过少，已跳过语音发送。", text_prompt="请直接输出文字回复。")
        if len(speech_text) > max_len:
            self.rhythm.skip(event, "long")
            return await finish(f"台词长度 {len(speech_text)} 超过上限 {max_len}。", text_prompt="请改用简短文字回复。")

        custom_model = self.plans.get_active_custom_tts_model()
        emotion = self.plans.voice.get("emotion") or emotion
        base_speed = (custom_model or self.plans.voice).get("speed") or 1.0
        speed_override = self._tool_speed(base_speed, speed, smart=bool(self.plans.voice.get("_expression")))
        if output_mode == "text_async_voice":
            if self.rhythm.is_group_in_cooldown(event):
                self.rhythm.skip(event, "cooldown")
                return await finish("群聊语音仍在冷却中。", text_prompt="本轮请只发文字回复。")
            if not self.plans.still_allowed(event):
                return await finish("语音权限已变更。", text_prompt="请直接用文字回复。")
            event._btts_deferred = DeferredSpeech(
                speech_text, str(emotion or "").strip(), speed_override, style=style, intensity=intensity
            )
            # This flag gates duplicate tools. Delivery is counted only after event.send returns.
            event._btts_tool_sent = True
            return await finish(
                "已安排在正文后尝试发送语音。",
                spoke=False,
                text_prompt="请继续输出简短的文字回复。",
            )

        reserved, gkey, reservation = self.rhythm.try_reserve_group_cooldown(event)
        if not reserved:
            self.rhythm.skip(event, "cooldown")
            return await finish("群聊语音仍在冷却中。", text_prompt="本轮请只发文字回复。")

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
                    return await finish("未找到可用的语音模型。", text_prompt="请只发文字回复。")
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
                return await finish("TTS 合成返回空路径。", text_prompt="请改用文字回复。")

            if not self.plans.still_allowed(event):
                self.rhythm.rollback_group_cooldown(gkey, reservation)
                status = "blocked"
                self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                return await finish("语音权限已变更。", text_prompt="请直接用文字回复。")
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
                return await finish(
                    "语音已合成，将在正文发出后立即发送。",
                    spoke=False,
                    text_prompt="请继续输出简短的文字回复。",
                )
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
                return await finish(
                    "语音已发送。当前为「仅发语音」模式，请直接结束本轮回复，不要再输出多余文字。",
                    spoke=True,
                    text_prompt="",
                )
            return await finish("语音已发送。", spoke=True, text_prompt="请继续输出简短的文字回复。")
        except SpeechQueueFull:
            status = "busy"
            self.rhythm.rollback_group_cooldown(gkey, reservation)
            return await finish("语音服务繁忙。", text_prompt="请直接用文字回复。")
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
                    return await finish("语音发送超时，状态未知。", text_prompt="请勿重发，请直接用文字回复。")
                self.files.schedule_cache_cleanup(audio_path, delay=AFTER_SENT_DELETE_DELAY_SEC)
                detail = f"发送异常 ({type(exc).__name__})"
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 语音{detail}，保留正文。")
                return await finish("语音发送异常。", text_prompt="请勿重发，请直接用文字回复。")
            if self.plans.closing or not self.plans.still_allowed(event):
                status = "blocked"
                return await finish("语音权限已变更。", text_prompt="请直接用文字回复。")
            detail = preview_error(exc).replace("试听", "合成")
            logger.error(
                f"[{PLUGIN_DISPLAY_NAME}] [Tool] 合成失败 ({type(exc).__name__}) {preview_error(exc).replace('试听', '合成')}"
            )
            return await finish("语音合成失败。", text_prompt="请直接用文字回复。")
        finally:
            if status != "deferred":
                self.rhythm.trace("direct", status, ms=round((time.monotonic() - started) * 1000), detail=detail)
