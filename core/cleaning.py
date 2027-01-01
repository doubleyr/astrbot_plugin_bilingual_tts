"""Validate user rules, filter and clean spoken text."""

from __future__ import annotations

import re
from functools import lru_cache

from astrbot.api import logger

from ..defaults import (
    BLOCKED_REGEX_PATTERN,
    CODE_PATTERN,
    MD_BOLD_PATTERN,
    MD_EMPHASIS_PATTERN,
    MD_HEADING_QUOTE_PATTERN,
    MD_LINK_PATTERN,
    PLUGIN_DISPLAY_NAME,
    REGEX_QUANTIFIER_PATTERN,
    REGEX_WARNING_PATTERN,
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
    def _compile_rules(raw):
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
            if BLOCKED_REGEX_PATTERN.search(pattern):
                raise ValueError(f"{prefix}存在回溯风险，已拦截")
            if (len(pattern) > 500 or len(REGEX_QUANTIFIER_PATTERN.findall(pattern)) > 10
                    or REGEX_WARNING_PATTERN.search(pattern)):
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
