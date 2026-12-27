"""Read speech controls once. Markdown examples are ordinary body text."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

from ..defaults import CODE_PATTERN, URL_PATTERN

# Scan individual controls, never retry a search for a closing tag from every
# opening tag. Incomplete pairs lose the markup but keep their text visible.
# The host may emit [Voice] as an attachment placeholder. It is never a script.
_CONTROL = re.compile(
    r"(?P<marker>\[voice\])|<(?P<close>/)?voice(?P<attrs>\s[^<>]*)?>",
    re.IGNORECASE,
)
_TOKEN = re.compile(rf"(?P<example>{CODE_PATTERN.pattern})|{_CONTROL.pattern}", re.I | re.M)
_SCORE = re.compile(r"""\s+score\s*=\s*(["']?)([1-5])\1\s*""", re.I)


def may_have_code(text):
    """Fast path for ordinary prose, shared with the speech cleaner."""
    return "`" in text or "~~~" in text or "    " in text or "\t" in text


# Enclosed digits, dingbats and CJK numerals, including double and dark circles.
_CIRCLED_NUMBER = re.compile(r"[①-⑳⓪-⓿❶-➓㉈-㉏㉑-㉟㊀-㊉㊱-㊿🄋🄌]")
_LIST_ITEM = re.compile(r"^[\s>]*(?:[-*+]\s+|[•‣◦▪●]|\(?[0-9一二三四五六七八九十]+[)、]|\d+\.(?!\d))")


def _normalize(text: str) -> str:
    # Preserve the marker before NFKC turns e.g. ① into a bare digit.
    return unicodedata.normalize("NFKC", _CIRCLED_NUMBER.sub("•", text))


def requires_text(body: str) -> bool:
    """Keep material that needs to be copied or read as a structure."""
    normalized = _normalize(body)
    return bool(URL_PATTERN.search(normalized)
                or (may_have_code(normalized) and CODE_PATTERN.search(normalized))
                or has_rows(body))


def has_rows(body: str) -> bool:
    rows = _normalize(body).splitlines()
    return (sum(bool(_LIST_ITEM.match(row)) for row in rows) >= 2
            or sum("|" in row for row in rows) >= 2)


def _starts_row(text: str) -> bool:
    # A component may contain just the marker and get its space from the join.
    first = _normalize(text.partition("\n")[0] + " ")
    return bool(_LIST_ITEM.match(first)) or "|" in first


def tool_script(text: str) -> str:
    """Tool text is already the script. Keep the words, never the control tokens."""
    return trim_body(_CONTROL.sub("", text)) if isinstance(text, str) else ""


def trim_body(text: str) -> str:
    # Both the presenter and the speech filter need the first code line's indent.
    if may_have_code(text) and text[:1].isspace():
        first = text.rfind("\n", 0, len(text) - len(text.lstrip())) + 1
        if CODE_PATTERN.match(text, first):
            return text[first:].rstrip()
    return text.strip()


def _opens(token):
    return not token["marker"] and not token["close"]


def _pair(opening, closing):
    return opening and _opens(opening) and closing and closing["close"]


def _control_spans(text: str):
    """Yield disjoint spans. Only a matched pair owns the text between tags."""
    opening = None
    pattern = _TOKEN if may_have_code(text) else _CONTROL
    for token in pattern.finditer(text):
        example = token.lastgroup == "example"
        if example:
            # An indented line can delimit only an already open script.
            # Quotes, fences, inline code and lines with other content stay literal.
            if not opening or token["quote"] or not token["indent"]:
                continue
            control = _CONTROL.match(text, token.end("indent"), token.end())
            if not control or text[control.end():token.end()].strip():
                continue
            token = control
        if _pair(opening, token):
            yield opening, token
            opening = None
        elif not example:
            if opening:
                yield opening, None
            opening = token if _opens(token) else None
            if not opening:
                yield token, None
    if opening:
        yield opening, None


def _intact_examples(text: str):
    scripts = ((first.end(), closing.start()) for first, closing in _control_spans(text) if closing)
    left = right = 0
    for match in CODE_PATTERN.finditer(text):
        if match["fence"] and not match["closed"]:
            continue
        end = match.end()
        if match["indent"]:
            # Keep the indentation together with a literal control or pair,
            # without absorbing a separate script in the next component.
            controls = _CONTROL.finditer(text, match.end("indent"), end)
            first = next(controls, None)
            if first:
                # Inside an already complete script a component boundary
                # cannot promote any part of a code sample to a closing tag.
                while right < end:
                    left, right = next(scripts, (len(text), len(text)))
                if left <= match.start():
                    yield match, end
                    continue
                if first.start() != match.end("indent"):
                    continue
                second = next(controls, None)
                end = second.end() if _pair(first, second) else first.end()
        yield match, end


def join_fragments(texts: list[str]) -> tuple[str, list[int]]:
    """Preserve Markdown block boundaries without inserting spaces inside controls."""
    compact = "".join(texts)
    markdown = may_have_code(compact)
    controls = _CONTROL.finditer(compact)
    examples = _intact_examples(compact) if markdown else iter(())
    control = next(controls, None)
    example, example_end = next(examples, (None, 0))
    # Use the original line boundaries for indentation. Do not manufacture
    # a code line in front of a closing control, even across several parts.
    last_open = -1
    parts, offsets = [], []
    pos = gaps = 0
    for text in texts:
        while control and control.end() <= pos:
            last_open = control.end() if _opens(control) else -1
            control = next(controls, None)
        while example and example_end <= pos:
            example, example_end = next(examples, (None, 0))
        # A second newline would terminate a quoted fence. Empty Plain
        # components have no boundary of their own.
        if (pos and text and compact[pos - 1] not in "\r\n" and text[0] not in "\r\n"
                and not (control and control.start() < pos)
                and not (example and example.start() < pos)):
            # An inline example may itself be split across Plain components.
            end = pos + len(text)
            if example and example["ticks"] and example.start() < end < example_end:
                end = example_end
            padding = (
                text.startswith(("    ", "\t")) and control and control["close"]
                and (last_open == pos or control.start() <= end)
                and "\n" not in text[:control.start() - pos]
            )
            new_row = (markdown and not padding) or (last_open < 0 and _starts_row(text))
            if new_row or not (compact[pos - 1].isspace() or text[0].isspace()):
                parts.append("\n" if new_row else " ")
                gaps += 1
        offsets.append(pos + gaps)
        parts.append(text)
        pos += len(text)
    return "".join(parts), offsets


@dataclass(frozen=True, slots=True)
class ReplyText:
    body: str
    script: str = ""
    score: int | None = None
    changed: bool = False

    @property
    def visible(self):
        return self.body or self.script or "这次没收到有效台词，请再试一次。"


def parse_reply(text: str, *, removed: list | None = None) -> ReplyText:
    if not text or ("<" not in text and "[" not in text):
        return ReplyText(text or "")
    body, lines = [], []
    scores = set()
    start = 0
    for first, closing in _control_spans(text):
        body.append(text[start : first.start()])
        start = (closing or first).end()
        if removed is not None:
            removed.append((first.start(), start))
        if closing:
            # Horizontal padding after the opening tag is inline. Preserve
            # indentation after a real line break until Markdown filtering.
            line = trim_body(text[first.end() : closing.start()].lstrip(" \t"))
            if not line:
                continue
            lines.append(line)
            attr = _SCORE.fullmatch(first["attrs"] or "")
            scores.add(int(attr[2]) if attr else None)
    if not start:
        return ReplyText(text)
    body.append(text[start:])
    # These fragments share one speech attempt. A high score cannot lend
    # permission to a missing or differently scored fragment.
    score = scores.pop() if len(scores) == 1 else None
    separator = "\n" if any(map(may_have_code, lines)) else " "
    return ReplyText(trim_body("".join(body)), separator.join(lines), score, changed=True)
