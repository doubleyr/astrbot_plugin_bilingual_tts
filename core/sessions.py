"""Conversation discovery and debounced JSON persistence."""

from __future__ import annotations

import asyncio
import json
import os
import time
from pathlib import Path
from urllib.parse import quote
from typing import Any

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
        self._known_sessions: dict[str, dict[str, Any]] = {}
        self._known_users: dict[str, dict[str, Any]] = {}
        self.sessions_dirty = False
        self._last_sessions_save_ts = 0.0
        self.sessions_save_task: asyncio.Task[Any] | None = None

    def load_known_sessions(self):
        try:
            fp = self.files.get_sessions_file()
            if fp.is_file():
                data = json.loads(fp.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    loaded: dict[str, dict[str, Any]] = {}
                    for k, v in data.items():
                        if isinstance(v, dict) and str(k).strip():
                            umo = str(k).strip()
                            loaded[umo] = {
                                "umo": umo,
                                "name": str(v.get("name") or umo),
                                "platform": str(v.get("platform") or "未知"),
                                "platform_type": str(v.get("platform_type") or ""),
                                "chat_type": str(v.get("chat_type") or "会话"),
                                "group_id": str(v.get("group_id") or ""),
                                "last_seen": float(v.get("last_seen") or 0.0),
                            }
                    self._known_sessions = loaded
                    self._evict_excess_sessions()
        except Exception:
            self._known_sessions = {}

    def _evict_excess_sessions(self):
        if len(self._known_sessions) <= MAX_KNOWN_SESSIONS:
            return
        ordered = sorted(
            self._known_sessions.items(),
            key=lambda kv: float(kv[1].get("last_seen") or 0.0),
            reverse=True,
        )
        self._known_sessions = dict(ordered[:MAX_KNOWN_SESSIONS])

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

    def _schedule_sessions_save(self, immediate: bool = False):
        if self._closing or not self.sessions_dirty:
            return
        now = time.monotonic()
        elapsed = now - self._last_sessions_save_ts
        delay = (
            0.0
            if (immediate or elapsed >= SESSIONS_SAVE_DEBOUNCE_SEC)
            else (SESSIONS_SAVE_DEBOUNCE_SEC - elapsed)
        )
        if self.sessions_save_task and not self.sessions_save_task.done():
            # Never cancel a file write that may still be running in the executor.
            return
        try:
            self.sessions_save_task = asyncio.create_task(self._debounced_save_sessions(delay))
        except RuntimeError:
            pass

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
        group_id = ""
        sender_id = ""
        try:
            if hasattr(event, "get_group_id"):
                group_id = str(event.get_group_id() or "").strip()
        except Exception:
            pass
        if not group_id:
            msg_obj = getattr(event, "message_obj", None)
            if msg_obj is not None:
                group_id = str(getattr(msg_obj, "group_id", "") or "").strip()
                if not group_id:
                    group_obj = getattr(msg_obj, "group", None)
                    if group_obj is not None:
                        group_id = str(getattr(group_obj, "group_id", "") or "").strip()

        try:
            if hasattr(event, "get_sender_id"):
                sender_id = str(event.get_sender_id() or "").strip()
        except Exception:
            pass
        if not sender_id:
            try:
                msg_obj = getattr(event, "message_obj", None)
                sender_obj = getattr(msg_obj, "sender", None) if msg_obj is not None else None
                if sender_obj is not None:
                    sender_id = str(getattr(sender_obj, "user_id", "") or "").strip()
            except Exception:
                pass

        canonical_group_umo = ""
        if group_id and umo:
            parts = umo.split(":", 2)
            if len(parts) >= 3:
                canonical_group_umo = f"{parts[0]}:{parts[1]}:{group_id}"

        return umo, group_id, sender_id, canonical_group_umo

    def record_session_from_event(self, event: AstrMessageEvent):
        umo, group_id, sender_id, _ = self.extract_event_identity(event)
        platform_type = extract_platform_name(event)
        now_wall = time.time()
        platform, chat_type, sid = self._parse_umo_info(umo)
        target = scoped_sender(event, sender_id)
        if target:
            sender_name = ""
            try:
                if hasattr(event, "get_sender_name"):
                    sender_name = str(event.get_sender_name() or "").strip()
            except Exception:
                pass
            if not sender_name:
                try:
                    msg_obj = getattr(event, "message_obj", None)
                    sender_obj = getattr(msg_obj, "sender", None) if msg_obj is not None else None
                    if sender_obj is not None:
                        sender_name = str(getattr(sender_obj, "nickname", "") or "").strip()
                except Exception:
                    pass
            prev_u = self._known_users.get(target)
            user_platform = platform_type or (prev_u.get("platform") if prev_u else "") or ""
            self._known_users[target] = {
                "target": target,
                "instance": platform,
                "user_id": sender_id,
                "name": sender_name or (prev_u.get("name") if prev_u else "") or sender_id,
                "platform": user_platform,
                "last_seen": now_wall,
            }
            if len(self._known_users) > 200:
                ordered_u = sorted(
                    self._known_users.items(),
                    key=lambda kv: float(kv[1].get("last_seen", 0.0)),
                    reverse=True,
                )
                self._known_users = dict(ordered_u[:200])
        if not umo:
            return
        if group_id:
            chat_type = "群聊"
        name = ""
        try:
            msg_obj = getattr(event, "message_obj", None)
            if chat_type == "群聊" and msg_obj is not None:
                group_obj = getattr(msg_obj, "group", None)
                group_name = getattr(group_obj, "group_name", "") if group_obj is not None else ""
                name = str(
                    group_name
                    or getattr(msg_obj, "group_name", "")
                    or group_id
                    or getattr(msg_obj, "group_id", "")
                    or ""
                ).strip()
            if not name and hasattr(event, "get_sender_name"):
                name = str(event.get_sender_name() or "").strip()
        except Exception:
            pass
        if not name:
            name = group_id or sid
        prev = self._known_sessions.get(umo)
        resolved_type = platform_type or (prev.get("platform_type") if prev else "") or ""
        if (
            prev is None
            or prev.get("name") != name
            or prev.get("platform") != platform
            or prev.get("platform_type") != resolved_type
            or prev.get("chat_type") != chat_type
            or prev.get("group_id") != group_id
        ):
            self._known_sessions[umo] = {
                "umo": umo,
                "name": name,
                "platform": platform,
                "platform_type": resolved_type,
                "chat_type": chat_type,
                "group_id": group_id,
                "last_seen": now_wall,
            }
            self._evict_excess_sessions()
            self.sessions_dirty = True
            self._schedule_sessions_save(immediate=prev is None)
        else:
            prev["last_seen"] = now_wall

    def collect_known_users(self) -> list[dict[str, Any]]:
        rows = sorted(
            self._known_users.values(),
            key=lambda x: float(x.get("last_seen", 0.0)),
            reverse=True,
        )
        out = []
        for r in rows[:200]:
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
