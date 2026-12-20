"""Pure protocol codecs. No host, credential store, file or network access."""

from __future__ import annotations

import json
from typing import Any, Callable, NamedTuple


class SpeechInput(NamedTuple):
    text: str
    model: str
    voice: str
    format: str
    speed: float
    volume: float
    emotion: str
    pitch: int
    transcript: str
    sample: Callable[..., Any] | None


class Encoded(NamedTuple):
    payload: bytes
    extension: str
    wire_format: str = ""


def encode_json(body, extension, wire_format=""):
    return Encoded(json.dumps(body, ensure_ascii=False).encode("utf-8"), extension, wire_format)


def raw_audio(data, wire_format):
    return data, "", False
