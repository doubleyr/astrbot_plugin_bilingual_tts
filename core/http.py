"""Shared transport, bounded responses and a credential-free error boundary."""

from __future__ import annotations

import asyncio
import socket
from collections.abc import Awaitable, Callable
from contextlib import suppress
from contextvars import ContextVar

import aiohttp

from ..defaults import MAX_PREVIEW_AUDIO_BYTES

SendCheck = Callable[[], Awaitable[None]]
PROXY_AUTH_FAILED = "代理认证失败，请检查代理账号和密码。"
# aiohttp's ws_connect does not accept trace_request_ctx. Scope the guard
# to the handshake task so concurrent requests can share the same session.
_handshake: ContextVar[SendCheck | None] = ContextVar("tts_handshake", default=None)


async def _before_headers(session, context, params):
    # aiohttp calls this after acquiring the connection, before serializing
    # headers. The check belongs to one request, never to the pooled session.
    if check := context.trace_request_ctx or _handshake.get():
        await check()


async def _reject_socket_redirect(session, context, params):
    if _handshake.get() is not None:
        params.response.close()
        raise HTTPStatusError(params.response.status)


class HTTPStatusError(RuntimeError):
    """Never propagate a response body, signed URL or authorization header."""

    def __init__(self, status: int):
        self.status = status
        message = "请填写最终的 TTS 接口地址" if 300 <= status < 400 else "语音服务请求失败"
        super().__init__(f"{message} HTTP {status}")


class ServiceConnectionError(ConnectionError):
    """A connection failure safe to show without the target URL or credentials."""


def _public_download(data, headers):
    """Only a credential-free audio download may follow a redirect."""
    return data is None and all(key.lower() == "user-agent" for key in headers)


def _check_pcm_type(resp):
    media = resp.headers.get("Content-Type", "").partition(";")[0].strip().lower()
    if media.startswith("text/") or media.endswith(("/json", "+json", "/xml", "+xml")):
        raise RuntimeError("语音服务未返回有效音频")


class Transport:
    def __init__(self):
        self._http_session: aiohttp.ClientSession | None = None
        self.closed = False

    def get_http_session(self) -> aiohttp.ClientSession:
        if self.closed:
            raise RuntimeError("插件已卸载")
        if self._http_session is None or self._http_session.closed:
            # Each saved service has its own speech limit (up to 32). Keep the
            # connector's default global safety bound instead of bottlenecking all at 16.
            connector = aiohttp.TCPConnector(ttl_dns_cache=300)
            trace = aiohttp.TraceConfig()
            trace.on_request_headers_sent.append(_before_headers)
            trace.on_request_redirect.append(_reject_socket_redirect)
            self._http_session = aiohttp.ClientSession(
                connector=connector, trust_env=True, cookie_jar=aiohttp.DummyCookieJar(),
                trace_configs=[trace],
            )
        return self._http_session

    async def websocket(
        self, url: str, *, headers: dict, proxy: str, timeout: float,
        before_send: SendCheck, exchange: Callable[[aiohttp.ClientWebSocketResponse], Awaitable[bytes]],
    ) -> bytes:
        """Run one exchange. The deadline covers connection and audio, not the closing handshake."""
        ws = None

        async def run():
            nonlocal ws
            await before_send()
            token = _handshake.set(before_send)
            try:
                # Handshake over HTTP(S) so trust_env uses the same proxy as /models.
                handshake_url = "http" + url[2:]  # ws:// → http://, wss:// → https://
                ws = await self.get_http_session().ws_connect(handshake_url, headers=headers, proxy=proxy or None)
            finally:
                _handshake.reset(token)
            await before_send()
            return await exchange(ws)

        try:
            return await asyncio.wait_for(run(), timeout)
        except aiohttp.WSServerHandshakeError as exc:
            raise HTTPStatusError(exc.status) from None
        except (aiohttp.ClientProxyConnectionError, aiohttp.ClientHttpProxyError) as exc:
            if getattr(exc, "status", None) == 407:
                raise ServiceConnectionError(PROXY_AUTH_FAILED) from None
            raise ServiceConnectionError("无法通过代理连接，请检查代理设置。") from None
        except aiohttp.ClientError:
            raise ServiceConnectionError("Realtime 网络请求失败，请检查 WebSocket 支持") from None
        finally:
            if ws is not None:
                # A silent peer should not hold the synthesis slot for another 10 seconds.
                with suppress(asyncio.TimeoutError, aiohttp.ClientError, OSError):
                    await asyncio.wait_for(ws.close(), 0.25)

    @staticmethod
    async def read_aiohttp_bytes_limited(
        resp: aiohttp.ClientResponse, max_bytes: int = MAX_PREVIEW_AUDIO_BYTES,
    ) -> bytes:
        buf = bytearray()
        async for chunk in resp.content.iter_chunked(65536):
            if len(buf) + len(chunk) > max_bytes:
                raise RuntimeError(f"自定义 TTS 返回响应超过上限（>{max_bytes // (1024 * 1024)}MB），已拦截")
            buf.extend(chunk)
        return bytes(buf)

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
        head_only: bool = False,
        before_send: SendCheck | None = None,
    ) -> tuple[int, bytes]:
        if not url.lower().startswith(("http://", "https://")):
            raise ValueError("语音服务地址应以 http:// 或 https:// 开头")
        session = self.get_http_session()
        try:
            method = "GET" if data is None else "POST"
            async with session.request(
                "HEAD" if head_only else method,
                url,
                headers=headers,
                data=data,
                allow_redirects=not head_only and _public_download(data, headers),
                proxy=proxy or None,
                trace_request_ctx=before_send,
                timeout=aiohttp.ClientTimeout(total=timeout, ceil_threshold=float("inf")),
            ) as resp:
                if head_only:
                    return resp.status, b""
                if not 200 <= resp.status < 300:
                    raise HTTPStatusError(resp.status)
                if expect_pcm:
                    _check_pcm_type(resp)
                return resp.status, await self.read_aiohttp_bytes_limited(resp, max_bytes)
        except asyncio.TimeoutError:
            raise TimeoutError("语音服务响应超时") from None
        except (aiohttp.ClientProxyConnectionError, aiohttp.ClientHttpProxyError) as exc:
            if isinstance(exc, aiohttp.ClientHttpProxyError) and exc.status == 407:
                raise ServiceConnectionError(PROXY_AUTH_FAILED) from None
            raise ServiceConnectionError("无法通过代理连接，请检查代理设置。") from None
        except aiohttp.ClientSSLError:
            raise ServiceConnectionError("安全连接失败，请检查服务地址和证书。") from None
        except aiohttp.ClientConnectorError as exc:
            if isinstance(exc.os_error, socket.gaierror):
                raise ServiceConnectionError("无法解析域名，请检查服务地址和网络。") from None
            if isinstance(exc.os_error, ConnectionRefusedError):
                raise ServiceConnectionError("服务器拒绝连接，请检查服务是否启动、端口是否正确。") from None
            raise ServiceConnectionError("无法连接服务器，请检查网络和服务地址。") from None
        except (aiohttp.ClientConnectionError, aiohttp.ClientPayloadError):
            raise ConnectionError("语音服务网络请求失败") from None
        except aiohttp.ClientError:
            raise RuntimeError("语音服务请求失败，请检查接口地址") from None

    async def close(self):
        self.closed = True
        session, self._http_session = self._http_session, None
        if session is not None and not session.closed:
            await session.close()
