"""SQLite voice library. Keep file reads off the event loop."""

from __future__ import annotations

import asyncio
import base64
import sqlite3
import threading
import uuid
from contextlib import closing

from ..providers.common import compressed_audio_format, wav_has_frames
from .files import AudioFiles


class VoiceLibrary:
    def __init__(self, *, files: AudioFiles):
        self.files = files
        self.deleting_samples: set[str] = set()
        self.deletion_revision = 0
        self._sample_lock = threading.Lock()
        self.sample_reader = None
        self._reader_identity = None
        self.closing = False

    @staticmethod
    def decode_clip(encoded):
        if not isinstance(encoded, str) or len(encoded) > 5592408:
            raise ValueError("请上传不超过 4 MiB 的 MP3 或 WAV")
        try:
            raw = base64.b64decode(encoded, validate=True)
        except ValueError:
            raise ValueError("无法读取音频数据") from None
        if not 44 < len(raw) <= 4194304:
            raise ValueError("音频为空、过短或超过 4 MiB")
        if raw.startswith(b"RIFF") and raw[8:12] == b"WAVE":
            if not wav_has_frames(raw):
                raise ValueError("参考音频为空，请重新上传")
            return raw, "audio/wav"
        if compressed_audio_format(raw) == "mp3":
            return raw, "audio/mpeg"
        raise ValueError("仅支持 MP3 和 WAV 音频")

    def close_sample_reader(self):
        with self._sample_lock:
            if self.sample_reader is not None:
                self.sample_reader.close()
                self.sample_reader = None

    def read_clip(self, sample_id: str) -> tuple[str, str, bytes]:
        """Share one read-only connection, never keep audio or a read transaction."""
        if not isinstance(sample_id, str) or not sample_id or sample_id in self.deleting_samples:
            raise ValueError("参考音频不存在，请重新选择")
        path = self.files.get_plugin_data_dir() / "voice_library.sqlite3"
        with self._sample_lock:
            if self.closing:
                raise RuntimeError("插件已卸载")
            try:
                stat = path.stat()
            except FileNotFoundError:
                raise ValueError("参考音频不存在，请重新选择") from None
            identity = (path, stat.st_dev, stat.st_ino)
            if self.sample_reader is None or self._reader_identity != identity:
                if self.sample_reader is not None:
                    self.sample_reader.close()
                    self.sample_reader = None
                self.sample_reader = sqlite3.connect(
                    path.resolve().as_uri() + "?mode=ro",
                    uri=True,
                    timeout=3,
                    isolation_level=None,
                    check_same_thread=False,
                )
                self._reader_identity = identity
            with closing(self.sample_reader.execute(
                "SELECT name,mime,audio FROM library WHERE id=? AND audio IS NOT NULL", (sample_id,)
            )) as cursor:
                row = cursor.fetchone()
        if row is None:
            raise ValueError("参考音频不存在，请重新选择")
        if row[1] == "audio/wav" and not wav_has_frames(row[2]):
            raise ValueError("参考音频为空，请重新上传")
        if row[1] == "audio/mpeg" and compressed_audio_format(row[2]) != "mp3":
            raise ValueError("参考音频无效，请重新上传")
        return row

    def sample_ids(self) -> set[str]:
        """Fetch only keys for new bindings, without scanning audio or transcripts."""
        path = self.files.get_plugin_data_dir() / "voice_library.sqlite3"
        if not path.is_file():
            return set()
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)) as db:
            return {key for (key,) in db.execute("SELECT id FROM library WHERE mime<>''")}

    async def ensure_available(self, sample_id: str, revision: int):
        """Only recheck disk if a deletion overlapped reading or uploading this clip."""
        if revision != self.deletion_revision:
            revision = self.deletion_revision
            if sample_id not in await asyncio.to_thread(self.sample_ids):
                raise ValueError("参考音频不存在，请重新选择")
        if sample_id in self.deleting_samples or revision != self.deletion_revision:
            raise ValueError("参考音频正在变更，请重新选择")
        return revision

    @staticmethod
    def _tone_key(req):
        source, voice = req.get("source"), req.get("voice")
        if not isinstance(source, str) or not 1 <= len(source) <= 210:
            raise ValueError("请选择语音服务")
        if not isinstance(voice, str) or not 1 <= len(voice.strip()) <= 200:
            raise ValueError("请输入音色 ID，最多 200 字")
        return source, voice.strip()

    def _set_favorite(self, db, req, key, origin):
        # An empty source identifies a recording by its local ID. Provider
        # tones use the service + exact voice ID, including before import.
        enabled = req.get("favorite")
        if not isinstance(enabled, bool):
            raise ValueError("收藏状态无效")
        if key:
            source, voice, name = "", key, ""
            db.execute("BEGIN IMMEDIATE")
            if enabled and not db.execute(
                "SELECT 1 FROM library WHERE id=? AND mime<>''", (key,)
            ).fetchone():
                raise ValueError("录音不存在，请刷新")
        else:
            source, voice = self._tone_key(req)
            name = req.get("name", "")
            if not isinstance(name, str):
                raise ValueError("音色名称无效")
            name = name.strip()[:80]
        if enabled:
            db.execute("INSERT OR REPLACE INTO favorites VALUES (?,?,?)", (source, voice, name))
        else:
            db.execute("DELETE FROM favorites WHERE source=? AND voice=?", (source, voice))

        if source:
            db.execute("DELETE FROM favorite_origins WHERE source=? AND voice=?", (source, voice))
            if enabled and origin:
                db.execute("INSERT INTO favorite_origins VALUES (?,?,?)", (source, voice, origin))

    def execute(self, req, *, raw_audio=False, favorite_origin="", favorite_origins=None):
        """样本和预设独立于方案保存。索引查询不读取音频。"""
        action = req.get("action", "list")
        key = req.get("id", "")
        if not isinstance(key, str):
            raise ValueError("条目标识无效")
        path = self.files.get_plugin_data_dir() / "voice_library.sqlite3"
        if action == "read":
            name, mime, data = self.read_clip(key)
            if raw_audio:
                return data
            return {"name": name, "mime": mime, "audio": base64.b64encode(data).decode("ascii")}
        if action == "list" and not path.exists():
            return {"items": []}
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path, timeout=3)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA secure_delete=ON")
            db.execute("""CREATE TABLE IF NOT EXISTS library (
                id TEXT PRIMARY KEY, name TEXT, source TEXT, voice TEXT, mime TEXT, audio BLOB
            )""")
            db.execute("CREATE TABLE IF NOT EXISTS clip_names (id TEXT PRIMARY KEY, stem TEXT)")
            db.execute("CREATE TABLE IF NOT EXISTS clip_texts (id TEXT PRIMARY KEY, transcript TEXT)")
            db.execute("""CREATE TABLE IF NOT EXISTS favorites (
                source TEXT, voice TEXT, name TEXT, PRIMARY KEY (source,voice)
            )""")
            # Keep legacy bookmarks intact. Their original connection is unknown.
            db.execute("""CREATE TABLE IF NOT EXISTS favorite_origins (
                source TEXT, voice TEXT, identity TEXT, PRIMARY KEY (source,voice)
            )""")
            if action in ("upload", "preset", "rename"):
                name = req.get("name", "")
                if not isinstance(name, str) or len(name.strip()) > 80:
                    raise ValueError("名称最多 80 字")
                name = name.strip()
                if not name:
                    db.execute("BEGIN IMMEDIATE")
                    audio = action == "upload"
                    if action == "rename":
                        audio = bool(
                            db.execute(
                                "SELECT 1 FROM library WHERE id=? AND audio IS NOT NULL", (key,)
                            ).fetchone()
                        )
                    prefix = "音频" if audio else "音色"
                    taken = {r[0] for r in db.execute("SELECT name FROM library WHERE id<>?", (key,))}
                    n = 1
                    while f"{prefix}{n}" in taken:
                        n += 1
                    name = f"{prefix}{n}"
            if action == "upload":
                raw, mime = self.decode_clip(req.get("audio"))
                key = uuid.uuid4().hex
                db.execute("INSERT INTO library VALUES (?,?, '', '', ?,?)", (key, name, mime, raw))
            elif action == "favorite":
                self._set_favorite(db, req, key, favorite_origin)
            elif action == "transcript":
                value = req.get("text")
                if not isinstance(value, str) or len(value) > 2000:
                    raise ValueError("参考音频原文最多 2000 字")
                db.execute("BEGIN IMMEDIATE")
                if not db.execute(
                    "SELECT 1 FROM library WHERE id=? AND audio IS NOT NULL", (key,)
                ).fetchone():
                    raise ValueError("参考音频不存在，请重新选择")
                # An explicitly cleared transcript overrides the voice's saved text.
                db.execute("INSERT OR REPLACE INTO clip_texts VALUES (?,?)", (key, value.strip()))
            elif action == "preset":
                source, voice = self._tone_key(req)
                key = uuid.uuid4().hex
                db.execute(
                    "INSERT INTO library (id,name,source,voice,mime,audio) VALUES (?,?,?,?, '',NULL)",
                    (key, name, source, voice),
                )
            elif action == "rename":
                if not db.execute("UPDATE library SET name=? WHERE id=?", (name, key)).rowcount:
                    raise ValueError("条目不存在，请刷新")
            elif action == "delete":
                db.execute("DELETE FROM favorites WHERE source='' AND voice=?", (key,))
                db.execute("DELETE FROM library WHERE id=?", (key,))
                db.execute("DELETE FROM clip_names WHERE id=?", (key,))
                db.execute("DELETE FROM clip_texts WHERE id=?", (key,))
            elif action != "list":
                raise ValueError("未知的管理操作")
            rows = db.execute("""SELECT id,name,source,voice,mime,length(audio) AS size,
                              transcript FROM library LEFT JOIN clip_texts USING(id) ORDER BY library.rowid DESC""")
            items = [dict(row) for row in rows]
            favorites = {}
            for source, voice, name, origin in db.execute(
                "SELECT source,voice,name,identity FROM favorites "
                "LEFT JOIN favorite_origins USING(source,voice) ORDER BY favorites.rowid DESC"
            ):
                favorites[source, voice] = name
                # Connection identities stay server-side, outside the JSON result.
                if favorite_origins is not None and origin:
                    favorite_origins[source, voice] = origin
            # No second preset or duplicate recording. Only a standalone star
            # needs a label so that an online result survives a restart.
            for item in items:
                identity = ("", item["id"]) if item["mime"] else (item["source"], item["voice"])
                if identity in favorites:
                    item["favorite"] = True
                    del favorites[identity]
            items.extend(
                dict(source=source, voice=voice, name=name or voice, favorite=True)
                for (source, voice), name in favorites.items() if source
            )
            return {"items": items, "id": key}
