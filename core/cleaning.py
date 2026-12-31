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
from .tags import may_have_code


# Shortcuts are whole lines. An explicit "=>" still matches the literal text.
_SHORTCUTS = {
    "@跳过代码": ((CODE_PATTERN, " "),),
    "@跳过链接": ((MD_LINK_PATTERN, r"\1"), (URL_PATTERN, " ")),
    "@清理格式和动作": (
        (MD_BOLD_PATTERN, r"\1"),
        (STAR_ACTION_PATTERN, " "),
        (MD_HEADING_QUOTE_PATTERN, ""),
        (MD_EMPHASIS_PATTERN, ""),
    ),
}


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

    @classmethod
    def _compile_rules(cls, raw):
        """One grammar for saving and using a rule. Regex must be explicit."""
        rules = []
        for number, line in enumerate(raw.splitlines(), 1):
            value = line.strip()
            if not value or value.startswith("#"):
                continue
            if value in _SHORTCUTS:
                rules.append((_SHORTCUTS[value], None))
                continue
            source, _, replacement = value.partition("=>")
            source, replacement = source.strip(), replacement.strip()
            prefix = f"文本处理第 {number} 行"
            if not source or source == "//":
                raise ValueError(f"{prefix}缺少匹配内容")
            if not (source.startswith("/") and source.endswith("/") and len(source) > 2):
                rules.append((source, replacement))
                continue
            pattern = source[1:-1]
            critical, warnings = cls._detect_dangerous_regex(pattern)
            if critical:
                raise ValueError(f"{prefix}存在回溯风险，已拦截")
            if warnings:
                logger.warning(f"[{PLUGIN_DISPLAY_NAME}] {prefix}存在性能风险")
            try:
                regex = re.compile(pattern)
                regex.sub(replacement, "")
            except (ValueError, IndexError, re.error, OverflowError, RecursionError):
                raise ValueError(f"{prefix}正则或替换内容无效，请检查分组引用和转义") from None
            rules.append((regex, replacement))
        return tuple(rules)

    @classmethod
    def validate_custom_clean_rules(cls, raw_rules: str) -> str | None:
        try:
            cls._compile_rules(raw_rules)
        except ValueError as exc:
            return str(exc)
        return None

    def prepare_speech(self, text: str) -> str:
        """Only the lines in the editor change speech, in the order shown."""
        removed = False
        for source, replacement in self._rules(self.plans.get_custom_clean_rules()):
            if replacement is None:
                before = text
                for pattern, sub in source:
                    if pattern is CODE_PATTERN and not may_have_code(text):
                        continue
                    text = pattern.sub(sub, text)
                removed |= before != text
            elif isinstance(source, str):
                text = text.replace(source, replacement)
            else:
                text = source.sub(replacement, text)
        if removed:
            text = WHITESPACE_PATTERN.sub(" ", text).strip()
            text = re.sub(r"[，、,；; ]+(?=[，。！？、,!?；;]|$)", "", text).lstrip("，、,；; ")
        return text
