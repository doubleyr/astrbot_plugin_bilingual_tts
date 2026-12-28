"""Platform capability detection, identity helpers and safe Record construction."""

from __future__ import annotations

import asyncio
import json
import re
import shutil
from copy import copy
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from urllib.parse import urlsplit

from astrbot.api.message_components import Record

from ..defaults import PLATFORM_UPLOAD_SEND_TIMEOUT_SEC, VOICE_SEND_TIMEOUT_SEC
from .outbound import OBSERVED_SENDERS, DeliveryBlocked, is_stock_webchat, rejected, send_observed, send_webchat
from .platform_receipts import (
    DeliveryUnknown,
    _record_send,
    line_route,
    native_sender,
    normalized_message_id,
    satori_route,
    send_line,
    send_satori,
)
from .turn import existing_reply, reply_state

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


def _sender(event):
    sender = getattr(event, "send", None)
    state = existing_reply(event)
    if state and state.receipt and sender is state.receipt.observe:
        return state.receipt.original
    return sender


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
    if platform == "satori" and native_sender(_sender(event)) == "satori" and not satori_route(event):
        return blocked("no_route", "Satori 缺少明确的频道或登录账号")
    if platform == "line":
        if not line_base() or not has_ffmpeg():
            return blocked("no_media", "LINE 需要 HTTPS callback_api_base 和 ffmpeg")
        # Never synthesize on the strength of a one-shot reply token alone.
        # A separate body, voice or text fallback may need to use push.
        send, target, _ = line_route(event, push=True)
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


class _CheckedClient:
    """Bind a single record's permission to the API calls made by the host parser."""

    def __init__(self, client, check):
        self.client = client
        self.check = check
        self.response = False

    def __getattr__(self, name):
        async def call(*args, **kwargs):
            self.check()
            self.response = await getattr(self.client, name)(*args, **kwargs)
            return self.response
        return call


async def _slack_record(event, record, check):
    # Slack's parser swallows every exception (including cancellation of the
    # grant) and substitutes caption text. Observe the upload itself instead.
    client = event.web_client
    channel = event.get_group_id() or event.get_sender_id()
    if not channel:
        return False
    path = Path(await record.convert_to_file_path())
    if channel.startswith(("U", "W")):
        channel = (await client.conversations_open(users=channel))["channel"]["id"]
    data = await asyncio.to_thread(path.read_bytes)
    check()
    response = await client.files_upload_v2(file=data, filename=path.name, channel=channel)
    if response is False:
        return False
    if response is None or "ok" not in response:
        raise DeliveryUnknown
    return response["ok"] is True


async def _kook_record(event, record, check):
    from astrbot.core.platform.message_type import MessageType
    from astrbot.core.platform.sources.kook.kook_client import KookApiPaths, KookClient

    # Calling send() would convert an upload exception into a text message.
    local = copy(event)
    local.client = _CheckedClient(event.client, check)
    item = await local._wrap_message(0, record)
    check()
    if getattr(event.client.send_text, "__func__", None) is not KookClient.send_text:
        return await event.client.send_text(event.channel_id, item.text, event.astrbot_message_type, item.type, "")
    # KookClient.send_text catches transport errors and returns None on both paths.
    direct = event.astrbot_message_type == MessageType.FRIEND_MESSAGE
    route = KookApiPaths.DIRECT_MESSAGE_CREATE if direct else KookApiPaths.CHANNEL_MESSAGE_CREATE
    payload = {"target_id": event.channel_id, "content": item.text, "type": item.type}
    async with event.client._http_client.post(route, json=payload) as response:
        if response.status != 200:
            if 400 <= response.status < 500 and response.status != 408:
                return False
            raise DeliveryUnknown
        receipt = await response.json()
    if not isinstance(receipt, dict) or "code" not in receipt:
        raise DeliveryUnknown
    return receipt["code"] == 0


async def _onebot_record(event, sender, chain, check):
    """Keep the real send chain, observing only this Record's native OneBot call.

    AstrBot's send() and send_message() both discard the API return. Even an
    instance-specific sender can delegate to them. Never replace the shared
    bot or the adapter class, or observe another message as this one's receipt.
    """
    dispatch = getattr(event, "send_message", None)
    observed = None
    record = chain.chain[0]

    async def observe(*args, **kwargs):
        nonlocal observed
        parts = getattr(kwargs.get("message_chain"), "chain", ())
        if (not args and len(parts) == 1 and parts[0] is record
                and kwargs.get("bot") is event.bot
                and kwargs.get("event") is getattr(event.message_obj, "raw_message", None)
                and kwargs.get("is_group") is bool(event.get_group_id())
                and kwargs.get("session_id") == (event.get_group_id() or event.get_sender_id())):
            if observed is not None:
                raise DeliveryUnknown
            observed = _CheckedClient(event.bot, check)
            kwargs["bot"] = observed
        return await dispatch(*args, **kwargs)

    # The verified adapter passes all five arguments by name. Other transports
    # own their protocol and can provide an explicit receipt themselves.
    stock = native_sender(dispatch, "send_message") == "aiocqhttp" and "send_message" not in vars(event)
    if stock:
        event.send_message = observe
    try:
        result = await sender(chain)
    finally:
        if stock and getattr(event, "send_message", None) is observe:
            del event.send_message

    if rejected(result):
        return False
    if observed is not None:
        result = observed.response
        if rejected(result):
            return False
        if not result:
            raise DeliveryUnknown
        source = "OneBot 原生接口" if native_sender(sender) == "aiocqhttp" else "经转发的 OneBot 原生接口"
    else:
        source = "OneBot 自定义发送接口"

    return _onebot_receipt(event, result, source)


def _onebot_receipt(event, result, source):
    """Accept aiocqhttp's data object or a successful OneBot v11 envelope."""
    data = result
    if isinstance(result, dict) and ("status" in result or "retcode" in result):
        if result.get("status", "ok") != "ok" or type(result.get("retcode", 0)) not in (str, int):
            raise DeliveryUnknown
        data = result.get("data", result)
        if rejected(data):
            return False
    # Only message_id identifies the posted message. Never use echo or event IDs.
    mid = data.get("message_id") if isinstance(data, dict) else getattr(data, "message_id", None)
    if normalized_message_id(mid):
        return {"message_id": mid}

    if result is None:
        detail = "未返回回执"
    elif mid is None:
        detail = "回执中没有消息编号"
    else:
        detail = "返回的消息编号无效"
    reply_state(event).receipt_detail = source + detail
    return True if result is True else None


async def _stock_send(event, chain, platform, check):
    """Keep custom senders intact. Observe native calls before the host discards the result."""
    sender = _sender(event)
    if platform == "aiocqhttp":
        return await _onebot_record(event, sender, chain, check)
    if platform == "webchat" and is_stock_webchat(sender):
        return await send_webchat(event, chain, check=check)
    if native_sender(sender) != platform:
        response = await sender(chain)
        if platform == "satori" and not response and response is not False:
            raise DeliveryUnknown
        return response

    if platform == "satori":
        return await send_satori(event, chain, check)
    if platform in OBSERVED_SENDERS:
        return await send_observed(platform, event, chain, check)
    if platform == "telegram":
        client = _CheckedClient(event.client, check)
        await event.send_with_client(client, chain, event.get_group_id() or event.get_sender_id())
        response = client.response
    elif platform == "mattermost":
        client = copy(event.client)
        checked = _CheckedClient(event.client, check)
        client.upload_file = checked.upload_file
        client.create_post = checked.create_post
        response = await client.send_message_chain(event.get_session_id(), chain)
    elif platform == "discord":
        response = await _discord_record(event, chain, check)
    elif platform == "slack":
        response = await _slack_record(event, chain.chain[0], check)
    elif platform == "kook":
        response = await _kook_record(event, chain.chain[0], check)
    else:
        return await sender(chain)
    if rejected(response):
        return False
    if not response:
        raise DeliveryUnknown
    await _record_send(event, chain)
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
    outgoing.upload_group_and_c2c_media = _CheckedClient(event, check).upload_group_and_c2c_media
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
        except BaseException:
            files.safe_remove_file_sync(path)
            raise
        files.schedule_cache_cleanup(path, delay=310)
        return await send_line(event, chain, messages, independent=independent)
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
