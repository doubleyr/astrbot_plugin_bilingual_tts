"""Validate user rules, filter and clean spoken text."""

from __future__ import annotations

import re
from functools import lru_cache

from astrbot.api import logger

from ..defaults import (
    CODE_PATTERN,
    CRITICAL_DANGER_REGEX_NAMES,
    DANGEROUS_REGEX_PATTERNS,
    MD_BOLD_PATTERN,
    MD_EMPHASIS_PATTERN,
    MD_HEADING_QUOTE_PATTERN,
    MD_LINK_PATTERN,
    PLUGIN_DISPLAY_NAME,
    REGEX_QUANTIFIER_PATTERN,
    STAR_ACTION_PATTERN,
    URL_PATTERN,
    WHITESPACE_PATTERN,
)
from .plans import VoicePlans


class SpeechCleaner:
    def __init__(self, *, plans: VoicePlans):
        self.plans = plans
        # Bounded per plugin instance. Never cache speech or audio.
        self._rules = lru_cache(maxsize=64)(self._compile_rules)

    @staticmethod
    def _detect_dangerous_regex(pat: str) -> tuple[bool, list[tuple[str, str]]]:
        if not pat:
            return False, []
        warnings: list[tuple[str, str]] = []
        for check_re, name, desc in DANGEROUS_REGEX_PATTERNS:
            if check_re.search(pat):
                warnings.append((name, desc))
        if len(pat) > 500:
            warnings.append(("过长正则", f"长度 {len(pat)} 字符，可能影响匹配性能"))
        q_count = len(REGEX_QUANTIFIER_PATTERN.findall(pat))
        if q_count > 10:
            warnings.append(("过多量词", f"包含 {q_count} 个量词，可能引发回溯开销"))
        has_critical = any(name in CRITICAL_DANGER_REGEX_NAMES for name, _ in warnings)
        return has_critical, warnings

    @staticmethod
    def _lines(raw, skip):
        for number, line in enumerate(raw.splitlines(), 1):
            rule = line.strip()
            if not rule or rule.startswith("#"):
                continue
            pattern, _, replacement = (rule, "", " ") if skip else rule.partition("=>")
            if pattern.strip():
                yield number, pattern.strip(), " " if skip else replacement.strip()

    @classmethod
    def _validate(cls, raw, *, skip):
        label = "智能跳过正则" if skip else "自定义清洗规则"
        for number, pattern, replacement in cls._lines(raw, skip):
            prefix = f"{label}第 {number} 行"
            critical, warnings = cls._detect_dangerous_regex(pattern)
            if critical:
                names = "、".join(w[0] for w in warnings if w[0] in CRITICAL_DANGER_REGEX_NAMES)
                return f"{prefix}存在回溯风险（{names}），可能导致卡顿，已拦截"
            try:
                regex = re.compile(pattern)
            except re.error:
                continue  # Legacy rules also accept literal text.
            except (OverflowError, RecursionError):
                return f"{prefix}表达式过于复杂"
            if not skip and replacement:
                try:
                    regex.sub(replacement, "")
                except (ValueError, IndexError, re.error, OverflowError, RecursionError):
                    return f"{prefix}替换内容无效，请检查分组引用和转义"
        return None

    @classmethod
    def validate_custom_clean_rules(cls, raw_rules: str) -> str | None:
        return cls._validate(raw_rules, skip=False)

    @classmethod
    def validate_skip_regex_rules(cls, raw_rules: str) -> str | None:
        return cls._validate(raw_rules, skip=True)

    @classmethod
    def _compile_rules(cls, raw, skip):
        rules = []
        for number, pattern, replacement in cls._lines(raw, skip):
            critical, warnings = cls._detect_dangerous_regex(pattern)
            if warnings:
                label = "跳过" if skip else "清洗"
                names = "、".join(name for name, _ in warnings)
                action = "，已按普通文本匹配" if critical else ""
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] {label}规则第 {number} 行存在性能风险（{names}）{action}")
            try:
                regex = None if critical else re.compile(pattern)
            except re.error:
                regex = None
            rules.append((regex, pattern, replacement))
        return tuple(rules)

    def _apply(self, text, raw, *, skip=False):
        if raw:
            for regex, pattern, replacement in self._rules(raw, skip):
                text = regex.sub(replacement, text) if regex else text.replace(pattern, replacement)
        return text

    @staticmethod
    def _remove_code_and_links(text: str) -> str:
        if "`" in text or "~~~" in text:
            text = CODE_PATTERN.sub(" ", text)
        if "](" in text:
            text = MD_LINK_PATTERN.sub(r"\1", text)
        return URL_PATTERN.sub(" ", text)

    def clean_speech_text(self, text: str, *, filtered=False) -> str:
        """Shared cleanup for chat and preview, including the master switch."""
        if text and self.plans.get_enable_text_clean():
            rules = self.plans.get_custom_clean_rules()
            text = self._apply(text, rules)
            if not filtered or rules:
                text = self._remove_code_and_links(text)
            text = MD_BOLD_PATTERN.sub(r"\1", text)
            text = STAR_ACTION_PATTERN.sub(" ", text)
            text = MD_HEADING_QUOTE_PATTERN.sub("", text)
            text = MD_EMPHASIS_PATTERN.sub("", text)
        return WHITESPACE_PATTERN.sub(" ", text).strip()

    def prepare_speech(self, text: str) -> str:
        """只处理本轮选出的台词，保留未命中的部分。"""
        filtered = self.plans.get_skip_code_and_url()
        if filtered:
            text = self._remove_code_and_links(text)
        text = self._apply(text, self.plans.get_skip_regex_rules(), skip=True)
        text = self.clean_speech_text(text, filtered=filtered)
        return re.sub(r"[，、,；; ]+(?=[，。！？、,!?；;]|$)", "", text).lstrip("，、,；; ")
