"""Data paths, temporary audio ownership and cleanup tasks."""

from __future__ import annotations

import asyncio
import os
import tempfile
import time
from contextvars import Context
from pathlib import Path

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
        self._timers: dict[str, asyncio.TimerHandle] = {}
        self._removing: set[asyncio.Future] = set()

    @staticmethod
    def _data_dir() -> Path:
        if callable(get_astrbot_data_path):
            try:
                return Path(get_astrbot_data_path())
            except (TypeError, ValueError, OSError, RuntimeError):
                return Path("data")
        return Path("data")

    def get_plugin_data_dir(self) -> Path:
        if callable(get_astrbot_plugin_data_path):
            try:
                return Path(get_astrbot_plugin_data_path()) / PLUGIN_NAME
            except (TypeError, ValueError, OSError, RuntimeError):
                pass
        return self._data_dir() / "plugin_data" / PLUGIN_NAME

    def _get_temp_dir(self) -> Path:
        return self._data_dir() / "temp"

    def _get_plugin_temp_dir(self) -> Path:
        return self._get_temp_dir() / "btts"

    def get_sessions_file(self) -> Path:
        return self.get_plugin_data_dir() / "known_sessions.json"

    def write_temp_audio_sync(self, audio_bytes: bytes, ext: str) -> str:
        if self._closed:
            raise RuntimeError("插件已卸载")
        if f".{ext.lower()}" not in AUDIO_CACHE_EXTS:
            raise ValueError("不支持的音频格式")
        temp_dir = self._get_plugin_temp_dir()
        temp_dir.mkdir(parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(dir=temp_dir, prefix="btts_custom_", suffix=f".{ext}")
        try:
            with os.fdopen(fd, "wb") as fp:
                fp.write(audio_bytes)
            if self._closed:
                raise RuntimeError("插件已卸载")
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
        except (TypeError, ValueError, OSError, RuntimeError):
            return False

    def safe_remove_file_sync(self, path_str: str):
        if not self._is_safe_temp_audio_path(path_str):
            return
        try:
            p = Path(path_str)
            if p.is_file():
                p.unlink()
        except OSError:
            # Locked platform copies are retried by the next startup sweep.
            return

    def remove_audio_files_sync(self, paths: list[str]):
        for p in paths:
            self.safe_remove_file_sync(p)

    def _cleanup_stale_audio_cache_sync(self) -> int:
        cutoff = time.time() - STALE_CACHE_AGE_SEC
        removed = 0
        for directory in (self._get_plugin_temp_dir(), self._get_temp_dir()):
            if directory.is_symlink():
                continue
            try:
                with os.scandir(directory) as entries:
                    for item in entries:
                        if not item.name.startswith("btts_") or Path(item.name).suffix.lower() not in AUDIO_CACHE_EXTS:
                            continue
                        try:
                            if item.is_file(follow_symlinks=False) and item.stat(follow_symlinks=False).st_mtime < cutoff:
                                os.unlink(item.path)
                                removed += 1
                        except OSError:
                            continue
            except OSError:
                continue
        return removed

    async def cleanup_stale_audio_cache_async(self):
        removed = await asyncio.to_thread(self._cleanup_stale_audio_cache_sync)
        if removed:
            logger.info(f"[{PLUGIN_DISPLAY_NAME}] 启动清理了 {removed} 个过期的 TTS 临时文件。")

    def _remove_due(self, path: str, on_expire=None):
        self._timers.pop(path, None)
        job = asyncio.get_running_loop().run_in_executor(None, self.safe_remove_file_sync, path)
        self._removing.add(job)
        job.add_done_callback(self._removing.discard)
        if on_expire is not None:
            on_expire()

    def schedule_cache_cleanup(self, path_str: str, delay: float = CACHE_DELETE_DELAY_SEC, *, on_expire=None):
        if not path_str or not Path(path_str).name.startswith("btts_"):
            return
        if self._closed:
            self.safe_remove_file_sync(path_str)
            return
        self.cancel_cache_cleanup(path_str)
        # A ten-minute fallback timer must not retain the chat, its credentials
        # or an idle coroutine. The worker verifies path ownership before deleting.
        self._timers[path_str] = asyncio.get_running_loop().call_later(
            delay, self._remove_due, path_str, on_expire, context=Context()
        )

    def cancel_cache_cleanup(self, path_str: str):
        timer = self._timers.pop(path_str, None)
        if timer is not None:
            timer.cancel()

    async def close(self):
        self._closed = True
        timers, self._timers = self._timers, {}
        for timer in timers.values():
            timer.cancel()
        if self._removing:
            await asyncio.gather(*self._removing, return_exceptions=True)
        if timers:
            await asyncio.to_thread(self.remove_audio_files_sync, list(timers))
