"""Platform capability detection, identity helpers and safe Record construction."""

from __future__ import annotations

import json
import re
import shutil
from copy import copy
from dataclasses import dataclass
from types import SimpleNamespace
from typing import Any
from urllib.parse import urlsplit

from astrbot.api.message_components import Record

from ..defaults import PLATFORM_UPLOAD_SEND_TIMEOUT_SEC, VOICE_SEND_TIMEOUT_SEC
from .outbound import DeliveryBlocked, is_stock_webchat, rejected, send_webchat
from .turn import reply_state

# Exact official adapter IDs from AstrBot v4.30.5 ADAPTER_NAME_2_TYPE.
PLATFORM_LABELS: dict[str, str] = {
    "aiocqhttp": "QQ (OneBot)",
    "qq_official": "QQ 官方机器人",
    "qq_official_webhook": "QQ 官方机器人 (Webhook)",
    "telegram": "Telegram",
    "discord": "Discord",
    "lark": "飞书 / Lark",
    "dingtalk": "钉钉",
    "kook": "KOOK",
    "slack": "Slack",
    "webchat": "WebChat",
    "satori": "Satori",
    "wecom": "企业微信",
    "wecom_ai_bot": "企业微信智能机器人",
    "weixin_official_account": "微信公众号",
    "mattermost": "Mattermost",
    "line": "LINE",
    "misskey": "Misskey",
    "weixin_oc": "个人微信",
    "vocechat": "VoceChat",
    "matrix": "Matrix",
}

# Official adapters with native outbound Record support in AstrBot v4.30.5.
SUPPORTED_VOICE_PLATFORMS: tuple[str, ...] = (
    "aiocqhttp",
    "qq_official",
    "qq_official_webhook",
    "telegram",
    "discord",
    "lark",
    "dingtalk",
    "kook",
    "slack",
    "webchat",
    "satori",
    "wecom",
    "weixin_official_account",
    "mattermost",
    "line",
    "misskey",
)

# Adapters that transcode audio and/or upload media to remote platform APIs.
_UPLOAD_TRANSCODE_PLATFORMS = frozenset(
    {
        "qq_official",
        "qq_official_webhook",
        "telegram",
        "discord",
        "lark",
        "dingtalk",
        "kook",
        "slack",
        "wecom",
        "wecom_ai_bot",
        "weixin_official_account",
        "mattermost",
        "line",
        "misskey",
    }
)

# Adapters whose pipeline closes the response stream immediately after hooks finish
# via `await event.send(None)` in AstrBot's scheduler.
_CLOSING_STREAM_PLATFORMS = frozenset({"webchat", "wecom_ai_bot"})

# Adapters that require ffmpeg for common TTS formats (mp3/wav -> silk/opus/amr/ogg).
_FFMPEG_PLATFORMS = frozenset(
    {
        "qq_official",
        "qq_official_webhook",
        "lark",
        "dingtalk",
        "wecom",
        "weixin_official_account",
        "discord",
    }
)

_QQ_OFFICIAL_PLATFORMS = frozenset({"qq_official", "qq_official_webhook"})
_QQ_GROUP_CLASSES = frozenset({"GroupMessage", "PatchedGroupMessage"})
_QQ_C2C_CLASSES = frozenset({"C2CMessage", "PatchedC2CMessage"})
_QQ_GUILD_CLASSES = frozenset({"Message", "PatchedMessage"})
_QQ_GUILD_DM_CLASSES = frozenset({"DirectMessage", "PatchedDirectMessage"})

USER_ID_PATTERN = re.compile(r"^[^\s\x00-\x1f\x7f]{1,128}$")


@dataclass(frozen=True)
class PlatformCapabilities:
    """Resolved runtime voice capabilities for a single message event."""

    platform: str
    label: str
    scene: str = "default"
    voice_supported: bool = True
    unsupported_reason: str = ""
    allow_background_async: bool = True
    send_timeout_sec: float = VOICE_SEND_TIMEOUT_SEC


def is_valid_user_id(value: Any) -> bool:
    """Return True for any non-empty cross-platform user identifier."""
    if not isinstance(value, str):
        return False
    return bool(USER_ID_PATTERN.fullmatch(value.strip()))


def platform_label(platform: str) -> str:
    """Return a human-readable Chinese display name for a platform adapter ID."""
    key = str(platform or "").strip().lower()
    if not key:
        return "未知平台"
    return PLATFORM_LABELS.get(key, str(platform).strip())


def extract_platform_name(event: Any) -> str:
    """Resolve the AstrBot adapter type name (e.g. 'qq_official', 'aiocqhttp')."""
    try:
        getter = getattr(event, "get_platform_name", None)
        if callable(getter):
            name = str(getter() or "").strip().lower()
            if name:
                return name
    except Exception:
        pass
    meta = getattr(event, "platform_meta", None)
    if meta is not None:
        name = str(getattr(meta, "name", "") or "").strip().lower()
        if name:
            return name
    umo = str(getattr(event, "unified_msg_origin", "") or "").strip()
    if ":" in umo:
        prefix = umo.split(":", 1)[0].strip().lower()
        if prefix in PLATFORM_LABELS:
            return prefix
    return ""


def _class_names(obj: Any) -> set[str]:
    if obj is None:
        return set()
    try:
        return {cls.__name__ for cls in type(obj).__mro__}
    except Exception:
        return {type(obj).__name__}


def _inspect_qq_official(platform: str, event: Any) -> PlatformCapabilities:
    """Inspect QQ Official (WebSocket or Webhook) scene capabilities.

    In AstrBot v4.30.5:
    - GroupMessage / C2CMessage / Interaction(group|c2c) convert Record to
      Tencent SILK, upload via VOICE_FILE_TYPE=3, and send msg_type=7.
    - Guild channel Message / DirectMessage / Interaction(guild) ignore
      record_file_path completely because the guild API has no voice upload.
    """
    label = platform_label(platform)
    msg_obj = getattr(event, "message_obj", None)
    source = getattr(msg_obj, "raw_message", None) if msg_obj is not None else None
    timeout = PLATFORM_UPLOAD_SEND_TIMEOUT_SEC

    if source is None:
        return PlatformCapabilities(
            platform=platform,
            label=label,
            scene="unknown", voice_supported=False,
            send_timeout_sec=timeout,
        )

    names = _class_names(source)
    if "Interaction" in names:
        scene = str(getattr(source, "scene", "") or "").strip().lower()
        if scene == "group":
            return PlatformCapabilities(
                platform=platform,
                label=label,
                scene="qq_group",
                voice_supported=True,
                send_timeout_sec=timeout,
            )
        if scene == "c2c":
            return PlatformCapabilities(
                platform=platform,
                label=label,
                scene="qq_c2c",
                voice_supported=True,
                send_timeout_sec=timeout,
            )
        return PlatformCapabilities(
            platform=platform,
            label=label,
            scene="qq_guild" if scene == "guild" else "qq_interaction",
            voice_supported=False,
            unsupported_reason="QQ 官方频道交互暂不支持发送语音消息",
            send_timeout_sec=timeout,
        )

    if names & _QQ_GROUP_CLASSES:
        return PlatformCapabilities(
            platform=platform,
            label=label,
            scene="qq_group",
            voice_supported=True,
            send_timeout_sec=timeout,
        )

    if names & _QQ_C2C_CLASSES:
        return PlatformCapabilities(
            platform=platform,
            label=label,
            scene="qq_c2c",
            voice_supported=True,
            send_timeout_sec=timeout,
        )

    if names & _QQ_GUILD_DM_CLASSES or (
        getattr(source, "guild_id", None) and not getattr(source, "channel_id", None)
    ):
        return PlatformCapabilities(
            platform=platform,
            label=label,
            scene="qq_guild_dm",
            voice_supported=False,
            unsupported_reason="QQ 官方频道私信暂不支持发送语音消息",
            send_timeout_sec=timeout,
        )

    if names & _QQ_GUILD_CLASSES or getattr(source, "channel_id", None):
        return PlatformCapabilities(
            platform=platform,
            label=label,
            scene="qq_guild",
            voice_supported=False,
            unsupported_reason="QQ 官方频道暂不支持发送语音消息",
            send_timeout_sec=timeout,
        )

    return PlatformCapabilities(
        platform=platform,
        label=label,
        scene="unknown", voice_supported=False,
        send_timeout_sec=timeout,
    )


def _line_route(event, *, independent=False):
    raw = getattr(getattr(event, "message_obj", None), "raw_message", None)
    token = str(raw.get("replyToken") or "").strip() if isinstance(raw, dict) else ""
    api = getattr(event, "line_api", None)
    # A concurrent text reply may already own the one-use token. AstrBot only
    # updates _has_send_oper once that request has returned.
    if token and not independent and not getattr(event, "_has_send_oper", False):
        return getattr(api, "reply_message", None), token
    source = raw.get("source") if isinstance(raw, dict) else None
    if isinstance(source, dict):
        key = {"group": "groupId", "room": "roomId", "user": "userId"}.get(source.get("type"))
        target = str(source.get(key) or "").strip() if key else ""
    else:
        group = getattr(event, "get_group_id", None)
        sender = getattr(event, "get_sender_id", None)
        target = str((group() if callable(group) else None) or (sender() if callable(sender) else None) or "").strip()
    return getattr(api, "push_message", None), target


def inspect_event_platform(event: Any) -> PlatformCapabilities:
    """Inspect an AstrMessageEvent and return its voice delivery capabilities."""
    platform = extract_platform_name(event)
    label = platform_label(platform) if platform else "未知平台"
    timeout = (
        PLATFORM_UPLOAD_SEND_TIMEOUT_SEC
        if platform in _UPLOAD_TRANSCODE_PLATFORMS
        else VOICE_SEND_TIMEOUT_SEC
    )

    if platform in _QQ_OFFICIAL_PLATFORMS:
        return _inspect_qq_official(platform, event)

    if platform == "weixin_oc":
        return PlatformCapabilities(
            platform=platform,
            label=label,
            scene="unsupported",
            voice_supported=False,
            unsupported_reason="个人微信适配器当前版本不支持发送语音消息",
            allow_background_async=False,
            send_timeout_sec=timeout,
        )

    def blocked(scene, reason):
        return PlatformCapabilities(platform, label, scene, False, reason,
                                    allow_background_async=False, send_timeout_sec=timeout)

    if platform == "wecom_ai_bot":
        return blocked("fixed_webhook", "企微智能机器人的固定 Webhook 无法核实收件群，已停用语音")
    if platform not in SUPPORTED_VOICE_PLATFORMS:
        return blocked("unknown", "未确认此适配器支持出站语音")
    if platform == "weixin_official_account":
        raw = getattr(getattr(event, "message_obj", None), "raw_message", None)
        if not isinstance(raw, dict) or raw.get("active_send_mode") is not True:
            return blocked("passive_xml", "微信公众号被动或未知回复模式仅发文字")
        return PlatformCapabilities(platform, label, "active", send_timeout_sec=timeout)
    if platform == "misskey" and getattr(
        getattr(event, "client", None), "enable_file_upload", None
    ) is not True:
        return blocked("no_upload", "Misskey 未启用文件上传")
    if platform == "line":
        if not line_base() or not has_ffmpeg():
            return blocked("no_media", "LINE 需要 HTTPS callback_api_base 和 ffmpeg")
        send, target = _line_route(event)
        if not target or not callable(send) or not callable(getattr(event, "build_line_messages", None)):
            return blocked("no_route", "LINE 缺少有效收件目标或发送接口")

    if platform == "webchat":
        return PlatformCapabilities(
            platform=platform,
            label=label,
            scene="webchat",
            voice_supported=True,
            allow_background_async=False,
            send_timeout_sec=VOICE_SEND_TIMEOUT_SEC,
        )

    return PlatformCapabilities(
        platform=platform,
        label=label,
        scene="default",
        voice_supported=True,
        allow_background_async=platform not in _CLOSING_STREAM_PLATFORMS,
        send_timeout_sec=timeout,
    )


def check_delivery_allowed(event: Any) -> tuple[bool, str, PlatformCapabilities]:
    """Check whether voice delivery is viable for this event."""
    caps = inspect_event_platform(event)
    if not caps.voice_supported:
        return False, caps.unsupported_reason or f"{caps.label}暂不支持发送语音消息", caps
    if needs_silk(caps.platform):
        if not has_silk_encoder():
            return False, "QQ 官方机器人缺少可用的 silk-python (pysilk)", caps
        if not callable(getattr(event, "_post_send_one", None)):
            return False, "当前 QQ 官方适配器不支持获取发送结果", caps
    return True, "", caps


def build_voice_record(audio_path: str, speech_text: str = "") -> Record:
    """Create a Record component with optional fallback caption text.

    Telegram uses ``Record.text`` as caption on Voice_messages_forbidden document
    fallback and KOOK uses it as the audio card title.
    """
    caption = str(speech_text or "").strip() or None
    if caption is not None:
        try:
            return Record.fromFileSystem(audio_path, text=caption)
        except TypeError:
            rec = Record.fromFileSystem(audio_path)
            try:
                setattr(rec, "text", caption)
            except Exception:
                pass
            return rec
    return Record.fromFileSystem(audio_path)


def line_base() -> str:
    try:
        from astrbot.core import astrbot_config
        base = str(astrbot_config.get("callback_api_base") or "").strip().rstrip("/")
        url = urlsplit(base)
        if url.scheme == "https" and url.hostname and not (url.username or url.password or url.query or url.fragment):
            return base
    except (ImportError, ValueError, AttributeError):
        pass
    return ""


async def _discord_record(event, chain, check):
    # The stock send() swallows conversion and attachment failures. Retain
    # its WAV conversion and destination selection, but observe the actual send.
    _, files, *_ = await event._parse_to_discord(chain)
    if not files:
        return False
    webhook = event.interaction_followup_webhook
    target = webhook or await event._get_channel()
    if not target:
        return False
    check()
    result = await target.send(files=files, **({"wait": True} if webhook else {}))
    if result is None:
        reply_state(event).send_unknown = True
        raise RuntimeError("Discord 未返回消息")
    return result


async def _satori_record(event, chain, check):
    # SatoriPlatformEvent.send logs HTTP failures and returns None on both
    # success and failure. Use the same converter, channel and login routing.
    content = await event._convert_component_to_satori(chain.chain[0])
    if not content:
        return False
    check()
    response = await event.adapter.send_http_request(
        "POST", "/message.create", {"channel_id": event.session_id, "content": content},
        event.platform, event.user_id,
    )
    if isinstance(response, list) and len(response) == 1:
        response = response[0]
    return response or False


async def _stock_send(event, chain, platform, check):
    """Preserve host routing and capture the response before stock send() discards it."""
    from astrbot.api import logger
    from astrbot.api.event import AstrMessageEvent

    sender = event.send
    observer = reply_state(event).receipt
    if observer and sender is observer.observe:
        sender = observer.original
    method = getattr(sender, "__func__", None)
    module = getattr(method, "__module__", "")
    if platform == "aiocqhttp" and module.endswith(".aiocqhttp_message_event"):
        from astrbot.core.platform.sources.aiocqhttp.aiocqhttp_message_event import (
            AiocqhttpMessageEvent,
        )
        if method is not AiocqhttpMessageEvent.send:
            return await sender(chain)

        class Capture:
            response = False

            def __getattr__(self, name):
                async def call(*args, **kwargs):
                    self.response = await getattr(event.bot, name)(*args, **kwargs)
                    return self.response
                return call

        bot = Capture()
        group = event.get_group_id()
        await event.send_message(bot=bot, message_chain=chain, event=getattr(event.message_obj, "raw_message", None),
                                 is_group=bool(group), session_id=group or event.get_sender_id())
        response = bot.response
    elif platform == "discord" and module.endswith(".discord_platform_event"):
        from astrbot.core.platform.sources.discord.discord_platform_event import (
            DiscordPlatformEvent,
        )

        if method is not DiscordPlatformEvent.send:
            return await sender(chain)
        response = await _discord_record(event, chain, check)
    elif platform == "satori":
        if not module.endswith(".satori_event"):
            return await sender(chain) or False
        from astrbot.core.platform.sources.satori.satori_event import SatoriPlatformEvent

        if method is not SatoriPlatformEvent.send:
            return await sender(chain) or False
        response = await _satori_record(event, chain, check)
    elif platform == "slack" and module.endswith(".slack_event"):
        from astrbot.core.platform.sources.slack.slack_event import SlackMessageEvent

        if method is not SlackMessageEvent.send:
            return await sender(chain)
        # The stock parser uploads the single Record and returns an empty
        # pair on success. Discard its fallback caption in favour of the body.
        blocks, text = await event._parse_slack_blocks(
            chain, event.web_client, channel_id=event.get_group_id() or event.get_sender_id()
        )
        response = not (blocks or text)
    elif platform == "webchat" and is_stock_webchat(sender):
        return await send_webchat(event, chain)
    else:
        return await sender(chain)
    if rejected(response):
        return False
    try:
        await AstrMessageEvent.send(event, chain)
    except Exception:
        logger.warning("平台已接受语音，宿主发送记录更新失败。")
    return response


async def _qq_record(event, chain, check):
    """Keep the host's conversion, upload and routing. Only post this voice once."""
    method = getattr(event._post_send_one, "__func__", None)
    if not (getattr(method, "__module__", "") or "").endswith(".qqofficial_message_event"):
        return await event._post_send_one(chain)
    from aiohttp import ClientError
    from astrbot.core.platform.sources.qqofficial.qqofficial_message_event import (
        QQOfficialMessageEvent,
    )
    from botpy.api import BotAPI
    from botpy.errors import ServerError
    from botpy.http import BotHttp

    request = getattr(getattr(event.bot.api, "_http", None), "request", None)
    if method is not QQOfficialMessageEvent._post_send_one or not callable(request):
        return await event._post_send_one(chain)

    async def post_once(route, **kwargs):
        check()
        if not kwargs["json"].get("media"):
            raise RuntimeError("QQ 官方语音上传失败")
        if getattr(request, "__func__", None) is BotHttp.request:
            # botpy 1.2.1 retries connection resets up to retry_time=2.
            kwargs["retry_time"] = 2
        try:
            result = await request(route, **kwargs)
        except (OSError, ClientError, RuntimeError) as exc:
            # AstrBot retries transport and QQ API exceptions, sometimes even
            # posting proactively. A plain RuntimeError stops both retry paths.
            if isinstance(exc, (OSError, ClientError, ServerError)):
                reply_state(event).send_unknown = True
            raise RuntimeError("QQ 官方语音发送失败") from exc
        if isinstance(result, str):
            try:
                result = json.loads(result)
            except ValueError:
                result = None
        if not isinstance(result, dict) or not result:
            reply_state(event).send_unknown = True
            raise RuntimeError("QQ 官方语音无发送结果")
        return result

    # Scope this transport to one final message. Native uploads and concurrent
    # text sends keep the original client, including its retry settings.
    outgoing = copy(event)
    outgoing.bot = SimpleNamespace(api=BotAPI(SimpleNamespace(request=post_once)))
    outgoing.upload_group_and_c2c_media = event.upload_group_and_c2c_media
    result = await outgoing._post_send_one(chain)
    if result is not None and not rejected(result):
        event._has_send_oper = True
    return result


async def send_record(event, record, files, *, can_deliver=None, independent=False):
    """Send a single record without mutating the adapter's streaming buffer."""
    from astrbot.api.event import MessageChain

    def check():
        if can_deliver is not None and not can_deliver(event):
            raise DeliveryBlocked

    check()
    ok, reason, caps = check_delivery_allowed(event)
    if not ok:
        raise RuntimeError(reason)
    chain = MessageChain([record])
    if needs_silk(caps.platform):
        # 4.30.5 send() discards the response. This method still performs all
        # adapter parsing, upload, routing and base-event bookkeeping.
        response = await _qq_record(event, chain, check)
        if response is None:
            raise RuntimeError("QQ 官方语音转码失败或无发送结果")
        return response
    if caps.platform == "line":
        from astrbot.api import logger
        from astrbot.api.event import AstrMessageEvent
        from astrbot.core import file_token_service
        from astrbot.core.utils.media_utils import convert_audio_format
        # LINE fetches the URL later. Only this independent copy outlives fast cleanup.
        path = files.write_temp_audio_sync(b"", "m4a")
        try:
            await convert_audio_format(record.path, "m4a", path, channels=1)
            check()
            token = await file_token_service.register_file(path, timeout=300, single_use=False)
            base = line_base()
            if not base:
                raise RuntimeError("LINE 文件服务不可用")
            record.url = f"{base}/api/file/{token}"
            messages = await event.build_line_messages(chain)
            if not messages:
                raise RuntimeError("LINE 未生成语音消息")
            check()
            send, target = _line_route(event, independent=independent)
            if not target or not callable(send):
                raise RuntimeError("LINE 缺少有效收件目标或发送接口")
        except BaseException:
            files.safe_remove_file_sync(path)
            raise
        files.schedule_cache_cleanup(path, delay=310)
        # AstrBot 4.30.5 LineMessageEvent.send discards both API results.
        # False also covers network timeouts. Never replay an uncertain reply via push.
        if await send(target, messages) is not True:
            reply_state(event).send_unknown = True
            raise RuntimeError("LINE 未确认语音发送成功")
        try:
            await AstrMessageEvent.send(event, chain)
        except Exception:
            logger.warning("LINE 已接受语音，但宿主发送记录更新失败。")
        return None
    return await _stock_send(event, chain, caps.platform, check)


def has_ffmpeg() -> bool:
    return shutil.which("ffmpeg") is not None


def has_silk_encoder() -> bool:
    try:
        import pysilk
        return callable(getattr(pysilk, "encode", None))
    except Exception:
        return False


def needs_silk(platform: str) -> bool:
    return str(platform or "").strip().lower() in _QQ_OFFICIAL_PLATFORMS


def needs_ffmpeg(platform: str) -> bool:
    return str(platform or "").strip().lower() in _FFMPEG_PLATFORMS


def list_active_platforms(context: Any) -> list[dict[str, str]]:
    """Safely list active AstrBot platform adapter instances without credentials."""
    if context is None:
        return []
    mgr = getattr(context, "platform_manager", None)
    if mgr is None:
        return []
    insts = None
    for attr in ("get_insts", "platform_insts"):
        val = getattr(mgr, attr, None)
        try:
            insts = val() if callable(val) else val
        except Exception:
            insts = None
        if insts:
            break
    if not isinstance(insts, (list, tuple)):
        return []
    rows: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for inst in insts:
        try:
            meta = inst.meta() if callable(getattr(inst, "meta", None)) else getattr(inst, "metadata", None)
            if meta is None:
                continue
            name = str(getattr(meta, "name", "") or "").strip().lower()
            pid = str(getattr(meta, "id", "") or name).strip()
            if not name and not pid:
                continue
            key = (name, pid)
            if key in seen:
                continue
            seen.add(key)
            rows.append({"id": pid, "name": name, "label": platform_label(name or pid)})
        except Exception:
            continue
    return rows


def environment_capabilities(context: Any = None) -> dict[str, Any]:
    """Return safe runtime media/platform environment capabilities for diagnostics."""
    platforms = list_active_platforms(context)
    ffmpeg_ok = has_ffmpeg()
    silk_ok = has_silk_encoder()
    warnings: list[str] = []
    active_names = {p["name"] for p in platforms}
    if "line" in active_names and (not line_base() or not ffmpeg_ok):
        warnings.append("LINE 语音需要 HTTPS callback_api_base 和 ffmpeg。")
    if "wecom_ai_bot" in active_names:
        warnings.append("企微智能机器人使用固定推送地址，插件已停用该适配器的语音。")
    if active_names & _QQ_OFFICIAL_PLATFORMS:
        if not silk_ok:
            warnings.append("检测到 QQ 官方机器人，但当前环境缺少 silk-python (pysilk)，语音无法转为 SILK 格式发送。")
        if not ffmpeg_ok:
            warnings.append("检测到 QQ 官方机器人，但未找到 ffmpeg；请安装 ffmpeg 或将语音格式设为 WAV。")
    if (active_names & _FFMPEG_PLATFORMS) - _QQ_OFFICIAL_PLATFORMS and not ffmpeg_ok:
        warnings.append("当前环境未检测到 ffmpeg，飞书 / 钉钉 / 企业微信 / 微信公众号 / Discord 等平台转码语音可能失败。")
    return {
        "ffmpeg": ffmpeg_ok,
        "silk": silk_ok,
        "platforms": platforms,
        "warnings": warnings,
    }
