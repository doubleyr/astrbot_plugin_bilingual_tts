"""Conversation discovery and debounced JSON persistence."""

from __future__ import annotations

import asyncio
import json
import math
import os
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any
from urllib.parse import quote

from astrbot.api import logger
from astrbot.api.event import AstrMessageEvent
from astrbot.api.star import Context

from ..compat import (
    json_response,
)
from ..defaults import (
    MAX_KNOWN_SESSIONS,
    PLUGIN_DISPLAY_NAME,
    SESSIONS_SAVE_DEBOUNCE_SEC,
)
from .files import AudioFiles
from .platforms import extract_platform_name, is_valid_user_id, platform_label

MAX_KNOWN_USERS = 200


def event_text(event, getter):
    """Not every adapter implements each AstrBot identity getter."""
    try:
        method = getattr(event, getter, None)
        return str(method() or "").strip() if callable(method) else ""
    except Exception:
        return ""


def scoped_sender(event, sender_id):
    umo = str(getattr(event, "unified_msg_origin", "") or "")
    instance = umo.partition(":")[0] if ":" in umo else ""
    if not instance or not is_valid_user_id(sender_id):
        return ""
    return f"@{quote(instance, safe='')}/{sender_id}"


class SessionDirectory:
    def __init__(self, *, context: Context, files: AudioFiles):
        self.context = context
        self.files = files
        self._sessions_save_lock = asyncio.Lock()
        self._closing = False
        self._known_sessions: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._known_users: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self.sessions_dirty = False
        self._last_sessions_save_ts = 0.0
        self.sessions_save_task: asyncio.Task[Any] | None = None

    def load_known_sessions(self):
        try:
            fp = self.files.get_sessions_file()
            data = json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else {}
        except (OSError, ValueError):
            data = {}
        if not isinstance(data, dict):
            return
        rows = []
        for key, value in data.items():
            umo = key.strip()
            if not umo or not isinstance(value, dict):
                continue
            try:
                seen = float(value.get("last_seen") or 0)
            except (ValueError, TypeError, OverflowError):
                seen = 0
            rows.append((umo, {
                "umo": umo,
                "name": str(value.get("name") or umo),
                "platform": str(value.get("platform") or "未知"),
                "platform_type": str(value.get("platform_type") or ""),
                "chat_type": str(value.get("chat_type") or "会话"),
                "group_id": str(value.get("group_id") or ""),
                "last_seen": seen if math.isfinite(seen) else 0,
            }))
        # Sort once on load. New events only move the touched entry to the end.
        rows.sort(key=lambda item: item[1]["last_seen"])
        self._known_sessions = OrderedDict(rows[-MAX_KNOWN_SESSIONS:])

    @staticmethod
    def _write_json_atomic(fp: Path, payload: dict[str, Any]):
        fp.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = fp.with_suffix(".json.tmp")
        tmp_path.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        os.replace(tmp_path, fp)

    async def flush_known_sessions_async(self):
        async with self._sessions_save_lock:
            if not self.sessions_dirty:
                return
            snapshot = {k: dict(v) for k, v in self._known_sessions.items()}
            fp = self.files.get_sessions_file()
            try:
                self.sessions_dirty = False
                await asyncio.to_thread(self._write_json_atomic, fp, snapshot)
                self._last_sessions_save_ts = time.monotonic()
            except asyncio.CancelledError:
                self.sessions_dirty = True
                raise
            except Exception as e:
                self.sessions_dirty = True
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] 持久化会话记录失败 ({type(e).__name__})")
            else:
                if self.sessions_dirty:
                    self.sessions_save_task = None
                    self._schedule_sessions_save()

    async def _debounced_save_sessions(self, delay: float):
        try:
            if delay > 0:
                await asyncio.sleep(delay)
            await self.flush_known_sessions_async()
        except asyncio.CancelledError:
            pass

    def _schedule_sessions_save(self):
        if self._closing or not self.sessions_dirty:
            return
        if self.sessions_save_task and not self.sessions_save_task.done():
            # Never cancel a file write that may still be running in the executor.
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        elapsed = time.monotonic() - self._last_sessions_save_ts
        delay = max(0.0, SESSIONS_SAVE_DEBOUNCE_SEC - elapsed)
        self.sessions_save_task = loop.create_task(self._debounced_save_sessions(delay))

    @staticmethod
    def _parse_umo_info(umo: str) -> tuple[str, str, str]:
        parts = umo.split(":", 2)
        platform = parts[0] if len(parts) >= 1 and parts[0] else "未知"
        msg_type = parts[1] if len(parts) >= 2 else ""
        sid = parts[2] if len(parts) >= 3 else umo
        msg_lower = msg_type.lower()
        if any(k in msg_lower for k in ("group", "guild", "channel", "room")):
            chat_type = "群聊"
        elif any(k in msg_lower for k in ("friend", "private", "c2c", "direct", "dm")):
            chat_type = "私聊"
        else:
            chat_type = "会话"
        return platform, chat_type, sid

    def extract_event_identity(self, event: AstrMessageEvent) -> tuple[str, str, str, str]:
        """提取事件身份，兼容开启 unique_session 隔离对话后的复合 session_id。"""
        umo = str(getattr(event, "unified_msg_origin", "") or "").strip()
        group_id = event_text(event, "get_group_id")
        sender_id = event_text(event, "get_sender_id")
        message = getattr(event, "message_obj", None)
        if not group_id:
            group = getattr(message, "group", None)
            group_id = str(getattr(message, "group_id", "") or getattr(group, "group_id", "") or "").strip()
        if not sender_id:
            sender = getattr(message, "sender", None)
            sender_id = str(getattr(sender, "user_id", "") or "").strip()

        canonical_group_umo = ""
        if group_id and umo:
            parts = umo.split(":", 2)
            if len(parts) >= 3:
                canonical_group_umo = f"{parts[0]}:{parts[1]}:{group_id}"

        return umo, group_id, sender_id, canonical_group_umo

    def record_session_from_event(self, event: AstrMessageEvent):
        if self._closing:
            return
        umo, group_id, sender_id, _ = self.extract_event_identity(event)
        platform_type = extract_platform_name(event)
        now_wall = time.time()
        platform, chat_type, sid = self._parse_umo_info(umo)
        message = getattr(event, "message_obj", None)
        sender = getattr(message, "sender", None)
        sender_name = event_text(event, "get_sender_name") or str(getattr(sender, "nickname", "") or "").strip()
        target = scoped_sender(event, sender_id)
        if target:
            previous = self._known_users.pop(target, {})
            self._known_users[target] = {
                "target": target,
                "instance": platform,
                "user_id": sender_id,
                "name": sender_name or previous.get("name") or sender_id,
                "platform": platform_type or previous.get("platform") or "",
            }
            if len(self._known_users) > MAX_KNOWN_USERS:
                self._known_users.popitem(last=False)
        if not umo:
            return
        previous = self._known_sessions.get(umo, {})
        if group_id:
            chat_type = "群聊"
        if chat_type == "群聊":
            group = getattr(message, "group", None)
            name = str(getattr(group, "group_name", "") or getattr(message, "group_name", "") or "").strip()
        else:
            name = sender_name
        # Sparse events should not replace useful group names with a member name or ID.
        session = {
            "umo": umo,
            "name": name or previous.get("name") or group_id or sid,
            "platform": platform,
            "platform_type": platform_type or previous.get("platform_type") or "",
            "chat_type": chat_type,
            "group_id": group_id,
            "last_seen": now_wall,
        }
        if previous:
            previous["last_seen"] = now_wall
        if previous != session:
            self._known_sessions[umo] = session
            if len(self._known_sessions) > MAX_KNOWN_SESSIONS:
                self._known_sessions.popitem(last=False)
            self.sessions_dirty = True
            self._schedule_sessions_save()
        self._known_sessions.move_to_end(umo)

    def collect_known_users(self) -> list[dict[str, Any]]:
        out = []
        for r in reversed(self._known_users.values()):
            plat = str(r.get("platform") or "")
            row: dict[str, Any] = {
                "user_id": r["user_id"],
                "target": r["target"],
                "instance": r["instance"],
                "name": r.get("name") or r["user_id"],
            }
            if plat:
                row["platform"] = plat
                row["platform_label"] = platform_label(plat)
            out.append(row)
        return out

    def collect_all_sessions(self) -> list[dict[str, str]]:
        merged: dict[str, dict[str, str]] = {}
        for k, v in self._known_sessions.items():
            plat = str(v.get("platform") or "未知")
            ptype = str(v.get("platform_type") or "")
            merged[k] = {
                "umo": str(v.get("umo") or k),
                "name": str(v.get("name") or k),
                "group_id": str(v.get("group_id") or ""),
                "platform": plat,
                "platform_type": ptype,
                "platform_label": platform_label(ptype or plat),
                "chat_type": str(v.get("chat_type") or "会话"),
            }

        conv_mgr = getattr(self.context, "conversation_manager", None) or getattr(
            self.context, "conversations", None
        )
        if conv_mgr is not None:
            for attr in ("session_conversations", "conversations", "umo_to_cid"):
                val = getattr(conv_mgr, attr, None)
                if isinstance(val, dict):
                    for k in val.keys():
                        umo = str(k or "").strip()
                        if ":" in umo and umo not in merged:
                            platform, chat_type, sid = self._parse_umo_info(umo)
                            merged[umo] = {
                                "umo": umo,
                                "name": sid,
                                "group_id": "",
                                "platform": platform,
                                "platform_type": "",
                                "platform_label": platform_label(platform),
                                "chat_type": chat_type,
                            }

        return sorted(merged.values(), key=lambda x: (x.get("chat_type", ""), x.get("name", "")))

    async def api_get_sessions(self):
        return json_response(
            {
                "sessions": self.collect_all_sessions(),
                "users": self.collect_known_users(),
            }
        )

    async def close(self):
        """Cancel a sleeping timer only. Cancelling to_thread cannot stop the disk writer."""
        self._closing = True
        job = self.sessions_save_task
        if job and not job.done():
            if not self._sessions_save_lock.locked():
                job.cancel()
            await asyncio.gather(job, return_exceptions=True)
        self.sessions_save_task = None
        await self.flush_known_sessions_async()
