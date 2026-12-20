"""Shared transport lifecycle and bounded response reads."""

from __future__ import annotations

from typing import Any

from ..compat import (
    aiohttp,
)
from ..defaults import (
    MAX_PREVIEW_AUDIO_BYTES,
)


class Transport:
    def __init__(self):
        self._http_session: Any = None
        self.closed = False

    def get_http_session(self):
        if self.closed:
            raise RuntimeError("插件已卸载")
        if aiohttp is None:
            return None
        if self._http_session is None or getattr(self._http_session, "closed", True):
            connector = aiohttp.TCPConnector(limit=16, ttl_dns_cache=300)
            self._http_session = aiohttp.ClientSession(connector=connector)
        return self._http_session

    @staticmethod
    def read_urllib_bytes_limited(resp: Any, max_bytes: int = MAX_PREVIEW_AUDIO_BYTES) -> bytes:
        data = resp.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise RuntimeError(f"自定义 TTS 返回响应超过上限（>{max_bytes // (1024 * 1024)}MB），已拦截")
        return data

    @staticmethod
    async def read_aiohttp_bytes_limited(resp: Any, max_bytes: int = MAX_PREVIEW_AUDIO_BYTES) -> bytes:
        buf = bytearray()
        async for chunk in resp.content.iter_chunked(65536):
            buf.extend(chunk)
            if len(buf) > max_bytes:
                raise RuntimeError(
                    f"自定义 TTS 返回响应超过上限（>{max_bytes // (1024 * 1024)}MB），已拦截"
                )
        return bytes(buf)

    async def close(self):
        self.closed = True
        if self._http_session is not None:
            try:
                if not getattr(self._http_session, "closed", True):
                    await self._http_session.close()
            except Exception:
                pass
            self._http_session = None
