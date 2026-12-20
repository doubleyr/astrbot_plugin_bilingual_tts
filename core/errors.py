"""Consistent and redacted error messages for chat and preview."""

from __future__ import annotations

import re


class SpeechQueueFull(RuntimeError):
    """Queue admission failed before contacting any provider."""


def preview_error(exc, sample=False):
    """Classify upstream errors without echoing request data or provider responses."""
    if isinstance(exc, SpeechQueueFull):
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
        return "试听超时，请检查网络和供应商响应速度。"
    if code in (401, 403):
        return "鉴权失败或权限不足，请检查密钥、模型和音色权限。"
    if code == 429:
        return "请求受限，请检查额度或稍后再试。"
    if "参考音频不存在" in reason:
        return "参考音频已不可用，请重新选择音色。"
    if "参考音频原文" in reason:
        return "请在音色管理补充录音原文，再重新选用。"
    if "安装 msgpack" in reason:
        return "Fish Audio 即时克隆需要安装 msgpack 依赖。"
    if "内容过滤" in reason:
        return "供应商拦截了试听内容，请更换台词。"
    if code == 413:
        return "请求过大，请缩短录音或减小文件。"
    if code == 415:
        return "接口不接受当前请求格式，请检查音频格式及中转协议。"
    if "请重新选择参考音频或使用已创建的音色" in reason or (
        re.search(r"不支持|unsupported|not support|doesn't support|unknown (field|parameter)", reason)
        and re.search(r"克隆|参考音频|clon|reference|custom.voice", reason)
    ):
        return "当前模型或接口不支持此克隆方式，请更换模型或使用可用的音色 ID。"
    if code == 404:
        return "找不到接口或模型，请检查地址和模型名称。"
    if code and code >= 500:
        return f"供应商服务异常（HTTP {code}），请稍后再试。"
    if "网络请求失败" in reason:
        return "无法连接语音服务，请检查网络和接口地址。"
    if "未返回有效音频" in reason or "空音频" in reason or "未找到音频" in reason:
        return "供应商未返回有效音频，请检查模型和输出格式。"
    if sample:
        return "参考音频合成失败，请核对模型的克隆能力、录音格式及权限。"
    return "合成失败，请检查连接、模型和音色 ID。"
