"""Consistent and redacted error messages for chat and preview."""

from __future__ import annotations

import re
from typing import Literal


class SpeechQueueError(RuntimeError):
    """Queue admission failed before contacting any provider."""

    def __init__(self, status: Literal["busy", "expired"]):
        super().__init__("排队已满" if status == "busy" else "排队超时")
        self.status = status


def preview_error(exc, sample=False):
    """Classify upstream errors without echoing request data or provider responses."""
    if isinstance(exc, SpeechQueueError):
        return "语音服务繁忙，请稍后再试。"
    reason = str(exc).lower()
    match = re.search(r"\bhttp (\d{3})\b", reason)
    code = int(match[1]) if match else None
    if (
        isinstance(exc, TimeoutError)
        or isinstance(exc.__cause__, TimeoutError)
        or code in (408, 504)
        or re.search(r"timed? ?out|超时", reason)
    ):
        return "试听超时，请检查网络和语音服务响应速度。"
    if code and 300 <= code < 400:
        return "语音服务要求跳转。为保护密钥，请直接填写服务商提供的最终接口地址。"
    if code in (401, 403):
        return "鉴权失败或权限不足，请检查密钥、模型和音色权限。"
    if code == 429:
        return "请求受限，请稍后再试。"
    if "realtime 不支持这个旧音色" in reason:
        return "OpenAI Realtime 不支持 fable、nova、onyx，请重新选择音色。"
    if "realtime 服务的 api 根地址" in reason:
        return "请填写 Realtime 服务的 API 根地址。"
    if "realtime" in reason:
        return "Realtime 合成未完成，请检查模型、音色和中转服务的 WebSocket 支持。"
    if "参考音频不存在" in reason:
        return "参考音频已不可用，请重新选择音色。"
    if "参考音频原文" in reason:
        return "请在音色管理补充录音原文，再重新选用。"
    if "安装 msgpack" in reason:
        return "Fish Audio 即时克隆需要安装 msgpack 依赖。"
    if "安装 edge-tts" in reason:
        return "使用 Edge TTS 需要先安装 edge-tts 依赖（请重装/重载插件自动安装，或在 AstrBot 环境执行 pip install edge-tts）。"
    if "超过 10000 字符" in reason or "超过 64 kib" in reason:
        return "文本超出 DeepSeek TTS 单次长度限制，请缩短后重试。"
    if "服务端本地" in reason or "服务端参考音频路径" in reason:
        return "GPT-SoVITS 需在音色 ID 填写服务端参考音频路径（仅本机部署可直接选用参考音频）。"
    if "内容过滤" in reason:
        return "语音服务拦截了试听内容，请更换台词。"
    if code == 413:
        return "请求过大，请缩短录音或减小文件。"
    if code == 415:
        return "接口不接受当前请求格式，请检查音频格式及中转协议。"
    if "请重新选择参考音频或使用已创建的音色" in reason or (
        re.search(r"不支持|unsupported|not support|doesn't support|unknown (field|parameter)", reason)
        and re.search(r"克隆|参考音频|clon|reference|custom.voice", reason)
    ):
        return "当前模型或接口不支持此克隆方式，请更换模型或使用可用的音色 ID。"
    if code in (400, 422):
        return f"语音服务拒绝了合成参数（HTTP {code}），请检查模型、音色 ID、语速和输出格式。"
    if code == 404:
        return "找不到接口或模型，请检查地址和模型名称。"
    if code and code >= 500:
        return f"语音服务异常（HTTP {code}），请稍后再试。"
    if re.search(r"proxy|tunnel connection failed|代理", reason):
        return "代理连接失败，请检查代理地址、端口与网络是否可用。"
    if "网络请求失败" in reason:
        return "无法连接语音服务，请检查网络、代理或接口地址。"
    if "未返回有效音频" in reason or "空音频" in reason or "未找到音频" in reason:
        return "语音服务未返回有效音频，请检查模型和输出格式。"
    if sample:
        return "参考音频合成失败，请核对模型的克隆能力、录音格式及权限。"
    return "合成失败，请检查连接、模型和音色 ID。"
