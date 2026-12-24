"""Speech format and local async synthesis for Microsoft Edge TTS."""

from __future__ import annotations

from ..defaults import MAX_PREVIEW_AUDIO_BYTES
from .common import Encoded, SpeechInput, raw_audio

BASE_URL = "https://speech.platform.bing.com"
PATH = ""
DISPLAY_NAME = "Edge TTS (免费)"
SAMPLE_MODEL = None
NEEDS_TRANSCRIPT = False
SUPPORTS_PITCH = True
USES_V1_PREFIX = False
LOCAL_ASYNC = True


def supports_sample(model: str) -> bool:
    return False


def format_prosody(speed: float, volume: float, pitch: int) -> tuple[str, str, str]:
    rate_pct = max(-50, min(100, int(round((speed - 1.0) * 100))))
    vol_pct = max(-100, min(100, int(round((10.0 ** (volume / 20.0) - 1.0) * 100))))
    pitch_hz = max(-60, min(60, int(pitch) * 5))
    return f"{rate_pct:+d}%", f"{vol_pct:+d}%", f"{pitch_hz:+d}Hz"


def encode(req: SpeechInput, headers: dict[str, str]) -> Encoded:
    return Encoded(b"", "mp3")


decode = raw_audio


async def synthesize_local(req: SpeechInput) -> tuple[bytes, str]:
    try:
        import edge_tts
    except ImportError:
        raise ValueError(
            "使用 Edge TTS 需要先安装 edge-tts 依赖（请重新安装/重载插件自动安装，或在 AstrBot 环境执行 pip install edge-tts）"
        ) from None

    voice = req.voice or "zh-CN-XiaoxiaoNeural"
    rate, volume, pitch = format_prosody(req.speed, req.volume, req.pitch)
    extra = req.extra or {}
    kwargs = {
        "voice": voice,
        "rate": rate,
        "volume": volume,
        "pitch": pitch,
    }
    proxy = str(extra.get("proxy") or "").strip()
    if proxy:
        kwargs["proxy"] = proxy
    comm = edge_tts.Communicate(req.text, **kwargs)
    buf = bytearray()
    async for chunk in comm.stream():
        if isinstance(chunk, dict) and chunk.get("type") == "audio":
            data = chunk.get("data")
            if data:
                if len(buf) + len(data) > MAX_PREVIEW_AUDIO_BYTES:
                    raise RuntimeError("Edge TTS 返回音频体积超过上限")
                buf.extend(data)
    if not buf:
        raise RuntimeError("Edge TTS 未返回有效音频数据")
    return bytes(buf), "mp3"
