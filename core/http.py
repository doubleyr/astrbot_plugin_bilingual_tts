"""Shared transport, bounded responses and a credential-free error boundary."""

from __future__ import annotations

import asyncio
import errno
import http.client
import socket
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Awaitable, Callable
from typing import Any

from ..compat import aiohttp
from ..defaults import MAX_PREVIEW_AUDIO_BYTES

SendCheck = Callable[[], Awaitable[None]]


async def _before_headers(session, context, params):
    # aiohttp calls this after acquiring the connection, before serializing
    # headers. The check belongs to one request, never to the pooled session.
    if check := context.trace_request_ctx:
        await check()


class HTTPStatusError(RuntimeError):
    """Never propagate a response body, signed URL or authorization header."""

    def __init__(self, status: int):
        self.status = status
        message = "请填写最终的 TTS 接口地址" if 300 <= status < 400 else "语音服务请求失败"
        super().__init__(f"{message} HTTP {status}")


class ConnectionNotEstablished(ConnectionError):
    """A transport failure known to precede sending the synthesis request."""


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class _RequestHandler(urllib.request.HTTPHandler, urllib.request.HTTPSHandler):
    """urllib wraps connect and sendall failures alike in URLError."""

    def __init__(self, check):
        super().__init__()
        self.check = check

    def do_open(self, http_class, req, **options):
        connected = False
        check = self.check

        class TrackedConnection(http_class):
            def connect(self):
                nonlocal connected
                super().connect()
                connected = True
                check()

        try:
            return super().do_open(TrackedConnection, req, **options)
        except urllib.error.URLError as exc:
            # After connect, even a routing error could be a partial POST.
            # Keep it out of the retryable connect-failure path.
            if connected and isinstance(exc.reason, OSError):
                raise exc.reason from None
            raise


def _public_download(data, headers):
    """Only a credential-free audio download may follow a redirect."""
    return data is None and all(key.lower() == "user-agent" for key in headers)


def _check_size(size: int, limit: int):
    if size > limit:
        raise RuntimeError(f"自定义 TTS 返回响应超过上限（>{limit // (1024 * 1024)}MB），已拦截")


def _check_pcm_type(resp):
    media = resp.headers.get("Content-Type", "").partition(";")[0].strip().lower()
    if media.startswith("text/") or media.endswith(("/json", "+json", "/xml", "+xml")):
        raise RuntimeError("语音服务未返回有效音频")


class Transport:
    def __init__(self):
        self._http_session: Any = None
        self.closed = False

    def get_http_session(self):
        if self.closed:
            raise RuntimeError("插件已卸载")
        if aiohttp is None:
            return None
        if self._http_session is None or self._http_session.closed:
            # Each saved service has its own speech limit (up to 32). Keep the
            # connector's default global safety bound instead of bottlenecking all at 16.
            connector = aiohttp.TCPConnector(ttl_dns_cache=300)
            trace = aiohttp.TraceConfig()
            trace.on_request_headers_sent.append(_before_headers)
            self._http_session = aiohttp.ClientSession(
                connector=connector, trust_env=True, cookie_jar=aiohttp.DummyCookieJar(),
                trace_configs=[trace],
            )
        return self._http_session

    @staticmethod
    def open_urllib(req_obj: Any, *, check, timeout: float, proxy: str = ""):
        handlers = [_RequestHandler(check)]
        if not _public_download(req_obj.data, dict(req_obj.header_items())):
            handlers.append(_NoRedirect())
        if proxy:
            handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
        return urllib.request.build_opener(*handlers).open(req_obj, timeout=timeout)

    @staticmethod
    def read_urllib_bytes_limited(resp: Any, max_bytes: int = MAX_PREVIEW_AUDIO_BYTES) -> bytes:
        data = resp.read(max_bytes + 1)
        _check_size(len(data), max_bytes)
        # HTTPResponse.read(n) may silently return a short body on early EOF.
        if getattr(resp, "length", None):
            raise ConnectionError("语音服务响应中断")
        return data

    @staticmethod
    async def read_aiohttp_bytes_limited(resp: Any, max_bytes: int = MAX_PREVIEW_AUDIO_BYTES) -> bytes:
        buf = bytearray()
        async for chunk in resp.content.iter_chunked(65536):
            _check_size(len(buf) + len(chunk), max_bytes)
            buf.extend(chunk)
        return bytes(buf)

    def _request_sync(self, url, headers, data, timeout, proxy, max_bytes, expect_pcm, check):
        # This worker performs just one exchange. Retrying, decoding and writing
        # output all stay with the caller so cancellation cannot trigger more work.
        req = urllib.request.Request(url, data=data)
        for key, value in headers.items():
            req.add_unredirected_header(key, value)
        resp = None
        try:
            with self.open_urllib(req, check=check, timeout=timeout, proxy=proxy) as resp:
                if expect_pcm:
                    _check_pcm_type(resp)
                return resp.status, self.read_urllib_bytes_limited(resp, max_bytes)
        except urllib.error.HTTPError as exc:
            exc.close()
            raise HTTPStatusError(exc.code) from None
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, TimeoutError):
                raise TimeoutError("语音服务响应超时") from None
            if resp is None and (
                isinstance(exc.reason, (socket.gaierror, ConnectionRefusedError))
                or getattr(exc.reason, "errno", None) in (errno.ENETUNREACH, errno.EHOSTUNREACH)
            ):
                raise ConnectionNotEstablished("语音服务连接失败") from None
            raise ConnectionError("语音服务网络请求失败") from None
        except TimeoutError:
            raise TimeoutError("语音服务响应超时") from None
        except (http.client.HTTPException, OSError):
            raise ConnectionError("语音服务网络请求失败") from None

    async def _request_urllib(self, url, headers, data, timeout, proxy, max_bytes, expect_pcm, before_send):
        # Cancelling to_thread doesn't stop a worker blocked in DNS or TLS.
        # Keep host state on the event loop and bound the handoff by the same deadline.
        loop = asyncio.get_running_loop()
        deadline = time.monotonic() + timeout
        stopped = threading.Event()

        def check():
            if before_send and not stopped.is_set():
                pending = asyncio.run_coroutine_threadsafe(before_send(), loop)
                try:
                    pending.result(timeout=max(0, deadline - time.monotonic()))
                except TimeoutError:
                    pending.cancel()
                    raise
            if stopped.is_set() or self.closed or time.monotonic() >= deadline:
                raise TimeoutError

        try:
            return await asyncio.wait_for(
                asyncio.to_thread(self._request_sync, url, headers, data, timeout, proxy, max_bytes, expect_pcm, check),
                timeout,
            )
        finally:
            stopped.set()

    async def request(
        self,
        url: str,
        *,
        headers: dict,
        data: bytes | None = None,
        timeout: float,
        proxy: str = "",
        max_bytes: int = MAX_PREVIEW_AUDIO_BYTES,
        expect_pcm: bool = False,
        before_send: SendCheck | None = None,
    ) -> tuple[int, bytes]:
        if not url.lower().startswith(("http://", "https://")):
            raise ValueError("语音服务地址应以 http:// 或 https:// 开头")
        session = self.get_http_session()
        if session is None:
            return await self._request_urllib(
                url, headers, data, timeout, proxy, max_bytes, expect_pcm, before_send,
            )
        resp = None
        try:
            async with session.request(
                "GET" if data is None else "POST",
                url,
                headers=headers,
                data=data,
                allow_redirects=_public_download(data, headers),
                proxy=proxy or None,
                trace_request_ctx=before_send,
                timeout=aiohttp.ClientTimeout(total=timeout, ceil_threshold=float("inf")),
            ) as resp:
                if not 200 <= resp.status < 300:
                    raise HTTPStatusError(resp.status)
                if expect_pcm:
                    _check_pcm_type(resp)
                return resp.status, await self.read_aiohttp_bytes_limited(resp, max_bytes)
        except asyncio.TimeoutError:
            raise TimeoutError("语音服务响应超时") from None
        except aiohttp.ClientConnectorError:
            if resp is not None:
                raise ConnectionError("语音服务响应中断") from None
            raise ConnectionNotEstablished("语音服务连接失败") from None
        except (aiohttp.ClientConnectionError, aiohttp.ClientPayloadError):
            raise ConnectionError("语音服务网络请求失败") from None
        except aiohttp.ClientError:
            raise RuntimeError("语音服务请求失败，请检查接口地址") from None

    async def close(self):
        self.closed = True
        session, self._http_session = self._http_session, None
        if session is not None and not session.closed:
            await session.close()
