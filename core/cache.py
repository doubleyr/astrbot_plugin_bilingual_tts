"""Bounded in-memory audio cache. Owns the lock and byte accounting."""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections import OrderedDict

from ..defaults import (
    AUDIO_LRU_CACHE_MAX_BYTES,
    AUDIO_LRU_CACHE_MAX_ITEMS,
    AUDIO_LRU_CACHE_MAX_TOTAL_BYTES,
    AUDIO_LRU_CACHE_TTL_SEC,
)


class AudioCache:
    def __init__(self):
        self._audio_lru_lock = threading.Lock()
        self._audio_lru_cache: OrderedDict[str, tuple[float, str, bytes]] = OrderedDict()
        self._audio_lru_total_bytes: int = 0
        self.hits = self.misses = 0

    @staticmethod
    def make_audio_cache_key(
        protocol: str,
        url: str,
        model_name: str,
        voice_id: str,
        speed: float,
        volume: float,
        fmt: str,
        emotion: str,
        text: str,
    ) -> str:
        raw = json.dumps(
            [protocol, url, model_name, voice_id, speed, volume, fmt, emotion, text],
            ensure_ascii=False,
        )
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()

    def get_cached_audio_bytes(self, cache_key: str) -> tuple[str, bytes] | None:
        now = time.monotonic()
        with self._audio_lru_lock:
            entry = self._audio_lru_cache.get(cache_key)
            if not entry:
                self.misses += 1
                return None
            ts, ext, data = entry
            if now - ts > AUDIO_LRU_CACHE_TTL_SEC:
                self.misses += 1
                self._audio_lru_cache.pop(cache_key, None)
                self._audio_lru_total_bytes = max(0, self._audio_lru_total_bytes - len(data))
                return None
            self.hits += 1
            self._audio_lru_cache.move_to_end(cache_key)
            return ext, data

    def put_cached_audio_bytes(self, cache_key: str, ext: str, data: bytes) -> None:
        data_len = len(data)
        if not data or data_len > AUDIO_LRU_CACHE_MAX_BYTES:
            return
        now = time.monotonic()
        with self._audio_lru_lock:
            prev = self._audio_lru_cache.pop(cache_key, None)
            if prev is not None:
                self._audio_lru_total_bytes = max(0, self._audio_lru_total_bytes - len(prev[2]))
            self._audio_lru_cache[cache_key] = (now, ext, data)
            self._audio_lru_total_bytes += data_len
            self._audio_lru_cache.move_to_end(cache_key)
            while (
                len(self._audio_lru_cache) > AUDIO_LRU_CACHE_MAX_ITEMS
                or self._audio_lru_total_bytes > AUDIO_LRU_CACHE_MAX_TOTAL_BYTES
            ):
                _, evicted = self._audio_lru_cache.popitem(last=False)
                self._audio_lru_total_bytes = max(0, self._audio_lru_total_bytes - len(evicted[2]))

    def evict_sample(self, key: str):
        with self._audio_lru_lock:
            for cache_key in list(self._audio_lru_cache):
                if f":sample:{key}:" in cache_key:
                    self._audio_lru_total_bytes -= len(self._audio_lru_cache.pop(cache_key)[2])

    def stats(self):
        with self._audio_lru_lock:
            return dict(hits=self.hits, misses=self.misses, items=len(self._audio_lru_cache),
                        bytes=self._audio_lru_total_bytes)

    def clear(self):
        with self._audio_lru_lock:
            self._audio_lru_cache.clear()
            self._audio_lru_total_bytes = 0
