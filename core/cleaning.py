"""Validate user rules, filter and clean spoken text."""

from __future__ import annotations

from collections import OrderedDict
import re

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
    _MAX_RULE_CACHE = 32

    def __init__(self, *, plans: VoicePlans):
        self.plans = plans
        self._compiled_clean_cache: OrderedDict[str, tuple[tuple[re.Pattern[str] | None, str, str], ...]] = OrderedDict()
        self._compiled_skip_cache: OrderedDict[str, tuple[tuple[re.Pattern[str] | None, str], ...]] = OrderedDict()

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
    def validate_custom_clean_rules(cls, raw_rules: str) -> str | None:
        if not raw_rules:
            return None
        for idx, raw_line in enumerate(raw_rules.splitlines(), 1):
            rule = raw_line.strip()
            if not rule or rule.startswith("#"):
                continue
            pat = rule.split("=>", 1)[0].strip() if "=>" in rule else rule
            if not pat:
                continue
            has_critical, warnings = cls._detect_dangerous_regex(pat)
            if has_critical:
                names = "、".join(w[0] for w in warnings if w[0] in CRITICAL_DANGER_REGEX_NAMES)
                return f"自定义清洗规则第 {idx} 行存在回溯风险（{names}），可能导致卡顿，已拦截"
            if "=>" in rule:
                try:
                    regex = re.compile(pat)
                except re.error:
                    continue  # Legacy literal replacement.
                except (OverflowError, RecursionError):
                    return f"自定义清洗规则第 {idx} 行表达式过于复杂"
                try:
                    regex.sub(rule.partition("=>")[2].strip(), "")
                except (ValueError, IndexError, re.error, OverflowError):
                    return f"自定义清洗规则第 {idx} 行替换内容无效，请检查分组引用和转义"
        return None

    @classmethod
    def validate_skip_regex_rules(cls, raw_rules: str) -> str | None:
        if not raw_rules:
            return None
        for idx, raw_line in enumerate(raw_rules.splitlines(), 1):
            rule = raw_line.strip()
            if not rule or rule.startswith("#"):
                continue
            has_critical, warnings = cls._detect_dangerous_regex(rule)
            if has_critical:
                names = "、".join(w[0] for w in warnings if w[0] in CRITICAL_DANGER_REGEX_NAMES)
                return f"智能跳过正则第 {idx} 行存在回溯风险（{names}），可能导致卡顿，已拦截"
        return None

    def _get_compiled_clean_rules(
        self,
    ) -> tuple[tuple[re.Pattern[str] | None, str, str], ...]:
        raw_rules = self.plans.get_custom_clean_rules()
        cached = self._compiled_clean_cache.get(raw_rules)
        if cached is not None:
            self._compiled_clean_cache.move_to_end(raw_rules)
            return cached

        compiled: list[tuple[re.Pattern[str] | None, str, str]] = []
        for idx, line in enumerate(raw_rules.splitlines(), 1):
            rule = line.strip()
            if not rule or rule.startswith("#"):
                continue
            if "=>" in rule:
                pat, repl = rule.split("=>", 1)
                pat = pat.strip()
                repl = repl.strip()
            else:
                pat, repl = rule, ""
            if not pat:
                continue
            has_critical, warnings = self._detect_dangerous_regex(pat)
            if has_critical:
                names = "、".join(w[0] for w in warnings if w[0] in CRITICAL_DANGER_REGEX_NAMES)
                logger.warning(
                    f"[{PLUGIN_DISPLAY_NAME}] 自定义清洗规则第 {idx} 行命中危险正则 ({names})，已降级为普通文本匹配以避免 ReDoS。"
                )
                compiled.append((None, pat, repl))
                continue
            if warnings:
                logger.warning(
                    f"[{PLUGIN_DISPLAY_NAME}] 自定义清洗规则第 {idx} 行存在潜在性能风险: "
                    + "; ".join(f"{n}({d})" for n, d in warnings)
                )
            try:
                compiled.append((re.compile(pat), pat, repl))
            except re.error:
                compiled.append((None, pat, repl))

        result = tuple(compiled)
        self._compiled_clean_cache[raw_rules] = result
        while len(self._compiled_clean_cache) > self._MAX_RULE_CACHE:
            self._compiled_clean_cache.popitem(last=False)
        return result

    @staticmethod
    def _remove_code_and_links(text: str) -> str:
        text = CODE_PATTERN.sub(" ", text)
        text = MD_LINK_PATTERN.sub(r"\1", text)
        return URL_PATTERN.sub(" ", text)

    def clean_speech_text(self, text: str) -> str:
        if not text:
            return ""
        cleaned = text

        for regex, raw_pat, repl in self._get_compiled_clean_rules():
            if regex is not None:
                cleaned = regex.sub(repl, cleaned)
            else:
                cleaned = cleaned.replace(raw_pat, repl)

        if self.plans.get_enable_text_clean():
            cleaned = self._remove_code_and_links(cleaned)
            cleaned = MD_BOLD_PATTERN.sub(r"\1", cleaned)
            cleaned = STAR_ACTION_PATTERN.sub(" ", cleaned)
            cleaned = MD_HEADING_QUOTE_PATTERN.sub("", cleaned)
            cleaned = MD_EMPHASIS_PATTERN.sub("", cleaned)

        return WHITESPACE_PATTERN.sub(" ", cleaned).strip()

    def _get_compiled_skip_rules(self) -> tuple[tuple[re.Pattern[str] | None, str], ...]:
        raw_rules = self.plans.get_skip_regex_rules()
        cached = self._compiled_skip_cache.get(raw_rules)
        if cached is not None:
            self._compiled_skip_cache.move_to_end(raw_rules)
            return cached
        compiled: list[tuple[re.Pattern[str] | None, str]] = []
        for idx, line in enumerate(raw_rules.splitlines(), 1):
            rule = line.strip()
            if not rule or rule.startswith("#"):
                continue
            has_critical, warnings = self._detect_dangerous_regex(rule)
            if has_critical:
                names = "、".join(w[0] for w in warnings if w[0] in CRITICAL_DANGER_REGEX_NAMES)
                logger.warning(
                    f"[{PLUGIN_DISPLAY_NAME}] 智能跳过正则第 {idx} 行命中危险正则 ({names})，已降级为普通子串匹配以避免 ReDoS。"
                )
                compiled.append((None, rule))
                continue
            if warnings:
                logger.warning(
                    f"[{PLUGIN_DISPLAY_NAME}] 智能跳过正则第 {idx} 行存在潜在性能风险: "
                    + "; ".join(f"{n}({d})" for n, d in warnings)
                )
            try:
                compiled.append((re.compile(rule), rule))
            except re.error:
                compiled.append((None, rule))
        result = tuple(compiled)
        self._compiled_skip_cache[raw_rules] = result
        while len(self._compiled_skip_cache) > self._MAX_RULE_CACHE:
            self._compiled_skip_cache.popitem(last=False)
        return result

    def prepare_speech(self, text: str) -> str:
        """只处理本轮选出的台词，保留未命中的部分。"""
        if self.plans.get_skip_code_and_url():
            text = self._remove_code_and_links(text)
        for regex, raw_pat in self._get_compiled_skip_rules():
            text = regex.sub(" ", text) if regex is not None else text.replace(raw_pat, " ")
        if self.plans.get_enable_text_clean():
            text = self.clean_speech_text(text)
        text = WHITESPACE_PATTERN.sub(" ", text).strip()
        return re.sub(r"[，、,；; ]+(?=[，。！？、,!?；;]|$)", "", text).lstrip("，、,；; ")
