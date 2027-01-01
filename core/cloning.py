"""Coordinate cloud voice creation and safe removal of referenced recordings."""

from __future__ import annotations

import asyncio
import copy
import sqlite3

import aiohttp
from astrbot.api import AstrBotConfig

from ..compat import error_response, json_response, web_request
from ..providers import codec, effective_profile, endpoint, minimax
from ..providers.common import response_object
from .catalog import HostedRevisionChanged, ProviderCatalog, connection_identity, hosted_model
from .http import Transport
from .library import VoiceLibrary
from .plans import VoicePlans
from .settings import Settings
from .validation import normalize_proxy_url
from .voice_discovery import VoiceDiscovery


class VoiceManager:
    def __init__(
        self,
        *,
        config: AstrBotConfig,
        catalog: ProviderCatalog,
        http: Transport,
        library: VoiceLibrary,
        plans: VoicePlans,
        settings: Settings,
    ):
        self.config = config
        self.catalog = catalog
        self.http = http
        self.library = library
        self.plans = plans
        self.settings = settings
        self.discovery = VoiceDiscovery(http=http)
        self._clone_busy = False

    def _clone_model(self, host, default, req):
        preset_id = req.get("preset_id")
        if preset_id and not any(
            v.get("id") == preset_id and v.get("tts_provider_id") == host
            for v in self.config["voice_presets"]
        ):
            raise ValueError("声音或语音服务已变更，请重新选择声音")
        model = hosted_model(self.config, host, default)
        if req.get("target_model", model) != model:
            raise ValueError("语音模型已变更，请重新选择声音")
        return model

    def _library_connection(self, source, *, target=None):
        if isinstance(source, str) and len(source) > 2:
            if source.startswith("m:"):
                model = self.plans.get_active_custom_tts_model(source[2:])
                if model:
                    return model
            elif source.startswith("p:"):
                provider = self.catalog.connected_provider(source[2:])
                if provider is not None:
                    host = source[2:]
                    if target is None:
                        return self.catalog.connection_request(provider, {"model_id": hosted_model(self.config, host, "")})
                    # The host can change without changing the plugin's config revision.
                    # Pass None on missing input so stale clients cannot skip the check.
                    return self.catalog.connection_request(provider, {
                        "model_id": self._clone_model(host, self.catalog.provider_model_name(provider), target),
                        "host_revision": target.get("host_revision"),
                    })
                if target and target.get("host_revision"):
                    raise HostedRevisionChanged("托管服务已停用或变更，请刷新页面后重新选择")
        raise ValueError("请先保存并启用语音服务")

    async def _voice_api(self, cfg, operation, *, before_send, fields=None, body=None):
        # URL 和凭据只取已保存的连接，不跟随跳转，不将第三方原始响应写入日志。
        proto = cfg["protocol"]
        url = endpoint(cfg["base_url"], proto)
        suffix = codec(proto).PATH
        url = url.removesuffix(suffix) + "/" + operation.lstrip("/")
        if not cfg.get("api_key"):
            raise ValueError("请检查语音服务密钥")
        session = self.http.get_http_session()
        kwargs = {}
        if fields:
            form = aiohttp.FormData()
            for key, value in fields.items():
                if isinstance(value, tuple):
                    raw, mime = value
                    ext = "mp3" if mime == "audio/mpeg" else ("m4a" if mime == "audio/mp4" else "wav")
                    form.add_field(key, raw, filename=f"{key}.{ext}", content_type=mime)
                else:
                    form.add_field(key, value)
            kwargs["data"] = form
        elif body is not None:
            kwargs["json"] = body
        if proto == "elevenlabs":
            headers = {"xi-api-key": cfg["api_key"]}
        else:
            headers = {"Authorization": "Bearer " + cfg["api_key"]}
        proxy = normalize_proxy_url(cfg.get("proxy")) or None
        async with session.request(
            "POST" if kwargs else "GET",
            url,
            headers=headers,
            timeout=aiohttp.ClientTimeout(total=45),
            allow_redirects=False,
            proxy=proxy,
            trace_request_ctx=before_send,
            **kwargs,
        ) as resp:
            if not 200 <= resp.status < 300:
                raise ValueError(f"语音服务返回 HTTP {resp.status}，请检查接口、权限和音频要求")
            raw = await self.http.read_aiohttp_bytes_limited(resp, 2 * 1024 * 1024)
        result = response_object(raw)
        if proto == "minimax":
            minimax.check_status(result, required=True)
        return result

    async def _create_cloud_voice(self, req):
        source = req.get("source")
        cfg = self._library_connection(source, target=req)
        proto = cfg["protocol"]
        profile = effective_profile(proto, cfg.get("model") or "")
        if (
            profile.get("cloning") != "cloud"
            or proto != req.get("protocol")
            or not hasattr(codec(proto), "create_voice")
        ):
            raise ValueError("请检查语音服务、协议和模型是否支持云端创建")
        if not isinstance(req.get("name", ""), str) or len(req.get("name", "")) > 80:
            raise ValueError("名称最多 80 字")
        destination = connection_identity(cfg)
        sample_id = req.get("id")
        revision = self.library.deletion_revision
        filename, mime, data = await asyncio.to_thread(self.library.read_clip, sample_id)
        sample = (data, mime)
        name = req.get("name", "").strip() or filename

        def current():
            try:
                return connection_identity(self._library_connection(source, target=req)) == destination
            except ValueError:
                return False

        async def check():
            nonlocal revision
            revision = await self.library.ensure_available(sample_id, revision)
            if not current():
                raise ValueError("语音服务已停用或变更，请重新选择服务")

        async def post(service, operation, **kwargs):
            await check()
            return await self._voice_api(service, operation, before_send=check, **kwargs)

        voice = await codec(proto).create_voice(post, cfg, req, name, sample, self.library.decode_clip)
        if isinstance(voice, dict) and voice.get("pending"):
            return voice
        if not current():
            return {"voice": voice, "pending": True, "saved": False}
        return await self._save_cloud_voice(source, name, voice)

    async def _save_cloud_voice(self, source, name, voice):
        # A successful cloud operation must not be repeated after a local save failure.
        preset = {"action": "preset", "source": source, "name": name or voice, "voice": voice}
        try:
            saved = await asyncio.to_thread(self.library.execute, preset)
        except (OSError, sqlite3.Error, ValueError):
            return {"voice": voice, "unsaved": True}
        return {**saved, "voice": voice}

    async def _delete_library_item(self, req):
        key = req.get("id")
        if not isinstance(key, str) or not key:
            raise ValueError("请选择要删除的条目")
        if key in self.library.deleting_samples:
            raise ValueError("正在删除，请稍候")
        if req.get("revision") != self.settings.revision():
            return json_response({"conflict": True})
        presets = copy.deepcopy(self.config.get("voice_presets") or [])
        affected = [v for v in presets if isinstance(v, dict) and v.get("sample_id") == key]
        if affected:
            for v in affected:
                v.pop("sample_id", None)
                v.pop("sample_text", None)
                v.update(tone_missing=True, voice_id="")
            if not self.settings.save_detached_presets(presets):
                raise ValueError("无法保存声音设置，录音已保留。请检查磁盘空间。")
        revision = self.settings.revision()
        self.library.deletion_revision += 1
        self.library.deleting_samples.add(key)
        try:
            try:
                result = await asyncio.to_thread(self.library.execute, req)
            except (OSError, sqlite3.Error):
                return json_response(
                    {"revision": revision, "detached": bool(affected), "delete_failed": True}
                )
            return json_response({**result, "revision": revision})
        finally:
            self.library.deleting_samples.discard(key)
            self.library.deletion_revision += 1

    async def _add_shared_voice(self, req):
        source = req.get("source")
        cfg = self._library_connection(source, target=req)
        destination = connection_identity(cfg)

        async def check():
            if connection_identity(self._library_connection(source, target=req)) != destination:
                raise ValueError("语音服务已变更，请刷新页面后重新选择")

        name = str(req.get("name") or "").strip()[:80]
        voice = await asyncio.wait_for(
            self.discovery.add_elevenlabs_shared(
                cfg,
                public_owner_id=str(req.get("public_owner_id") or ""),
                voice_id=str(req.get("voice") or ""),
                new_name=name,
                before_send=check,
            ),
            25,
        )
        try:
            await check()
        except ValueError:
            return {"voice": voice, "target_changed": True}
        return await self._save_cloud_voice(source, name, voice)

    def _search_connection(self, req):
        source = req.get("source")
        # Direct services share a configuration revision. Hosts have individual revisions.
        if isinstance(source, str) and source.startswith("m:"):
            if req.get("config_revision") != self.settings.revision()["body"]:
                return None
        try:
            return self._library_connection(source, target=req)
        except HostedRevisionChanged:
            return None

    async def _discover(self, req):
        cfg = self._search_connection(req)
        if cfg is None:
            return {"conflict": True}
        destination = connection_identity(cfg)

        # Results and errors both belong to the original connection. Let task
        # cancellation propagate without turning it into a directory conflict.
        failure = None
        try:
            result = await asyncio.wait_for(self.discovery.discover(cfg, req), 25)
        except Exception as exc:
            failure = exc

        try:
            current = self._search_connection(req)
        except ValueError:
            current = None
        if connection_identity(current) != destination:
            return {"conflict": True}
        if failure is not None:
            raise failure
        return result

    async def api_library(self):
        req = await web_request.json(default=None)
        if not isinstance(req, dict):
            return error_response("无效请求", status_code=400)
        action = req.get("action")
        try:
            if action in ("clone", "add_shared") and req.get("revision") != self.settings.revision():
                return json_response({"conflict": True})
            if action == "read" and req.get("source"):
                # A cloud creation dialog reads the clip locally to check its duration.
                self._library_connection(req["source"], target=req)
            if action in ("preset", "favorite"):
                # Only online results carry a revision. Manually entered IDs
                # are local presets and don't require a connected service.
                source = req.get("source")
                if isinstance(source, str) and source.startswith("p:") and "host_revision" in req:
                    if not self.catalog.matches_host_revision(source[2:], req["host_revision"]):
                        return json_response({"target_changed": True})
                if "config_revision" in req and req["config_revision"] != self.settings.revision()["body"]:
                    return json_response({"conflict": True})
                if action == "favorite" and req.get("favorite") and isinstance(source, str):
                    revision = "host_revision" if source.startswith("p:") else "config_revision"
                    if revision in req:
                        origin = self.settings.favorite_origin(source)
                        return json_response(await asyncio.to_thread(self.library.execute, req, favorite_origin=origin))
            if action == "discover":
                return json_response(await self._discover(req))
            if action == "add_shared":
                return json_response(await self._add_shared_voice(req))
            if action == "preview_sample":
                cfg = self._library_connection(req.get("source"))
                return json_response(
                    await asyncio.wait_for(
                        self.discovery.fetch_preview_audio(cfg, str(req.get("url") or "")), 20
                    )
                )
            if action == "delete":
                return await self._delete_library_item(req)
            if action == "clone":
                if self._clone_busy:
                    return error_response("已有云端音色正在创建，请等待结果，勿重复提交", status_code=409)
                self._clone_busy = True
                try:
                    # Keep slow file uploads outside the speech queue.
                    return json_response(await asyncio.wait_for(self._create_cloud_voice(req), 95))
                except ValueError:
                    raise
                except Exception:
                    return error_response("创建结果未知，请先检查语音服务后台，避免重复创建", status_code=502)
                finally:
                    self._clone_busy = False
            return json_response(await asyncio.to_thread(self.library.execute, req))
        except asyncio.TimeoutError:
            return error_response("在线请求超时，请检查网络连接或代理设置", status_code=504)
        except aiohttp.InvalidURL:
            return error_response("语音服务地址无效，请检查连接设置", status_code=400)
        except ValueError as exc:
            return error_response(str(exc), status_code=400)
        except (OSError, sqlite3.Error):
            return error_response("音色库读写失败，请检查插件数据目录", status_code=500)
