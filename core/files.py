"""Data paths, temporary audio ownership and cleanup tasks."""

from __future__ import annotations

import asyncio
import os
import tempfile
import time
from pathlib import Path
from typing import Any

from astrbot.api import AstrBotConfig, logger

from ..compat import (
    get_astrbot_data_path,
    get_astrbot_plugin_data_path,
)
from ..defaults import (
    AUDIO_CACHE_EXTS,
    CACHE_DELETE_DELAY_SEC,
    PLUGIN_DISPLAY_NAME,
    PLUGIN_NAME,
    STALE_CACHE_AGE_SEC,
)


class AudioFiles:
    def __init__(self, *, config: AstrBotConfig):
        self.config = config
        self._closed = False
        self.pending_cleanup_tasks: dict[str, asyncio.Task[Any]] = {}

    def get_plugin_data_dir(self) -> Path:
        if callable(get_astrbot_plugin_data_path):
            try:
                return Path(get_astrbot_plugin_data_path()) / PLUGIN_NAME
            except Exception:
                pass
        if callable(get_astrbot_data_path):
            try:
                return Path(get_astrbot_data_path()) / "plugin_data" / PLUGIN_NAME
            except Exception:
                pass
        return Path("data/plugin_data") / PLUGIN_NAME

    def _get_temp_dir(self) -> Path:
        if callable(get_astrbot_data_path):
            try:
                return Path(get_astrbot_data_path()) / "temp"
            except Exception:
                pass
        return Path("data/temp")

    def _get_plugin_temp_dir(self) -> Path:
        return self._get_temp_dir() / "btts"

    def get_sessions_file(self) -> Path:
        return self.get_plugin_data_dir() / "known_sessions.json"

    def get_auto_clean_cache(self) -> bool:
        adv = self.config.get("advanced") or {}
        val = adv.get("auto_clean_cache", True)
        return True if val is None else bool(val)

    def write_temp_audio_sync(self, audio_bytes: bytes, ext: str) -> str:
        temp_dir = self._get_plugin_temp_dir()
        temp_dir.mkdir(parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(dir=temp_dir, prefix="btts_custom_", suffix=f".{ext}")
        try:
            with os.fdopen(fd, "wb") as fp:
                fp.write(audio_bytes)
            return name
        except BaseException:
            try:
                os.unlink(name)
            except OSError:
                pass
            raise

    def _is_safe_temp_audio_path(self, path_str: str) -> bool:
        if not path_str:
            return False
        try:
            p = Path(path_str).resolve()
            if p.suffix.lower() not in AUDIO_CACHE_EXTS:
                return False
            return (
                not Path(path_str).is_symlink()
                and p.name.startswith("btts_")
                and p.parent
                in (
                    self._get_plugin_temp_dir().resolve(),
                    self._get_temp_dir().resolve(),
                    Path(tempfile.gettempdir()).resolve(),
                )
            )
        except Exception:
            return False

    def safe_remove_file_sync(self, path_str: str):
        if not self._is_safe_temp_audio_path(path_str):
            return
        try:
            p = Path(path_str)
            if p.is_file():
                p.unlink()
        except Exception:
            pass

    def remove_audio_files_sync(self, paths: list[str]):
        for p in paths:
            self.safe_remove_file_sync(p)

    def _cleanup_stale_audio_cache_sync(self) -> int:
        now = time.time()
        removed = 0
        targets = (
            (self._get_plugin_temp_dir(), False),
            (self._get_temp_dir(), True),
        )
        for directory, prefix_only in targets:
            if not directory.is_dir() or directory.is_symlink():
                continue
            try:
                for item in directory.iterdir():
                    if not item.is_file() or item.suffix.lower() not in AUDIO_CACHE_EXTS:
                        continue
                    if prefix_only and not item.name.startswith("btts_"):
                        continue
                    try:
                        if (now - item.stat().st_mtime) > STALE_CACHE_AGE_SEC:
                            item.unlink()
                            removed += 1
                    except Exception:
                        pass
            except Exception:
                pass
        return removed

    async def cleanup_stale_audio_cache_async(self):
        removed = await asyncio.to_thread(self._cleanup_stale_audio_cache_sync)
        if removed:
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 启动清理了 {removed} 个陈旧 TTS 音频缓存。")

    async def _delayed_remove_file(self, path_str: str, delay: float):
        try:
            await asyncio.sleep(delay)
            await asyncio.to_thread(self.safe_remove_file_sync, path_str)
        except asyncio.CancelledError:
            pass
        except Exception:
            pass
        finally:
            current = asyncio.current_task()
            if self.pending_cleanup_tasks.get(path_str) is current:
                self.pending_cleanup_tasks.pop(path_str, None)

    def schedule_cache_cleanup(self, path_str: str, delay: float = CACHE_DELETE_DELAY_SEC):
        if self._closed or not path_str or not self.get_auto_clean_cache():
            return
        if not self._is_safe_temp_audio_path(path_str):
            return
        # 若同一路径已有更晚的兜底任务，取消旧任务避免重复挂起
        prev_task = self.pending_cleanup_tasks.get(path_str)
        if prev_task and not prev_task.done():
            prev_task.cancel()
        try:
            task = asyncio.create_task(self._delayed_remove_file(path_str, delay=delay))
            self.pending_cleanup_tasks[path_str] = task
        except RuntimeError:
            pass

    def cancel_cache_cleanup(self, path_str: str):
        if not path_str:
            return
        prev_task = self.pending_cleanup_tasks.pop(path_str, None)
        if prev_task and not prev_task.done():
            prev_task.cancel()

    async def close(self):
        self._closed = True
        pending = dict(self.pending_cleanup_tasks)
        for task in pending.values():
            task.cancel()
        if pending:
            await asyncio.gather(*pending.values(), return_exceptions=True)
            if self.get_auto_clean_cache():
                await asyncio.to_thread(self.remove_audio_files_sync, list(pending))
        self.pending_cleanup_tasks.clear()
