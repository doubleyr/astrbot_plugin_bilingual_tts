"""Only registry for speech codecs. Unknown saved protocols must be reviewed before use."""

from . import fish_audio, mimo, minimax, openai
from .common import SpeechInput as SpeechInput

_CODECS = {"fish_audio": fish_audio, "minimax": minimax, "openai": openai, "mimo": mimo}


def codec(protocol):
    try:
        return _CODECS["mimo" if protocol == "nimo" else protocol]
    except KeyError:
        raise ValueError("不支持的语音协议，请重新选择连接") from None


def endpoint(base_url: str, protocol: str) -> str:
    provider = codec(protocol)
    url = (base_url or "").strip().rstrip("/") or provider.BASE_URL
    if "://" not in url:
        url = "https://" + url
    if not url.lower().startswith(("http://", "https://")):
        raise ValueError("自定义 TTS 接口地址仅支持 http:// 或 https:// 协议")
    if url.endswith(provider.PATH):
        return url
    if provider.PATH.startswith("/v1/"):
        return url.removesuffix("/v1") + provider.PATH
    return url + ("" if url.endswith("/v1") else "/v1") + provider.PATH
