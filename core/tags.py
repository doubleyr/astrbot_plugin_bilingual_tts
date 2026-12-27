"""Read speech controls once. Markdown examples are ordinary body text."""

from __future__ import annotations

import re
from dataclasses import dataclass
from heapq import merge

from ..defaults import CODE_PATTERN

# Scan individual controls, never retry a search for a closing tag from every
# opening tag. Incomplete pairs lose the markup but keep their text visible.
_CONTROL = re.compile(
    r"(?P<marker>\[voice\])|<(?P<close>/)?(?P<name>voice|jp)(?P<attrs>\s[^<>]*)?>",
    re.IGNORECASE,
)
_TOKEN = re.compile(rf"(?P<example>{CODE_PATTERN.pattern})|{_CONTROL.pattern}", re.I | re.M)
_SCORE = re.compile(r"""\sscore\s*=\s*['"]?([1-5])['"]?(?=\s|$)""", re.I)


def may_have_code(text):
    """Fast path for ordinary prose, shared with the speech cleaner."""
    return "`" in text or "~~~" in text or "    " in text or "\t" in text


def tool_script(text: str) -> str:
    """Tool text is already the script. Keep the words, never the control tokens."""
    return _CONTROL.sub("", text).strip() if isinstance(text, str) else ""


def trim_body(text: str) -> str:
    # The presenter can parse the same body again. Do not turn the first
    # indented code example into a live control by removing its indentation.
    if may_have_code(text) and text[:1].isspace():
        first = text.rfind("\n", 0, len(text) - len(text.lstrip())) + 1
        if CODE_PATTERN.match(text, first):
            return text[first:].rstrip()
    return text.strip()


def join_fragments(texts: list[str]) -> tuple[str, list[int]]:
    """Preserve Markdown block boundaries without inserting spaces inside controls."""
    compact = "".join(texts)
    markdown = may_have_code(compact)
    # Keep complete examples intact, including a quote marker separated
    # from its text. A fence that looks unclosed in the compact form can
    # still close at a component boundary once line breaks are restored.
    spans = (m.span() for m in _CONTROL.finditer(compact))
    if markdown:
        examples = (m.span() for m in CODE_PATTERN.finditer(compact) if m["closed"] or m["ticks"])
        spans = merge(spans, examples)
    span = next(spans, None)
    separator = "\n" if markdown else " "
    parts, offsets = [], []
    pos = gaps = 0
    for text in texts:
        while span and span[1] <= pos:
            span = next(spans, None)
        # A second newline would terminate a quoted fence. Empty Plain
        # components have no boundary of their own.
        if (pos and text and compact[pos - 1] not in "\r\n" and text[0] not in "\r\n"
                and not (span and span[0] < pos < span[1])):
            parts.append(separator)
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
    score = None
    opening = None
    start = 0
    pattern = _TOKEN if may_have_code(text) else _CONTROL
    for token in pattern.finditer(text):
        if token.lastgroup == "example":
            continue
        if removed is not None:
            removed.append((token.start(), token.end()))
        body.append(text[start : token.start()])
        start = token.end()
        if token["marker"]:
            opening = None
        elif not token["close"]:
            opening = token
        elif opening and opening["name"].lower() == token["name"].lower():
            line = text[opening.end() : token.start()].strip()
            attrs = opening["attrs"] or ""
            opening = None
            body.pop()
            if removed is not None:
                removed.pop()
                removed[-1] = (removed[-1][0], start)
            if not line:
                continue
            lines.append(line)
            if match := _SCORE.search(attrs):
                score = max(score or 0, int(match[1]))
        else:
            opening = None
    if not start:
        return ReplyText(text)
    body.append(text[start:])
    return ReplyText(trim_body("".join(body)), " ".join(lines), score, changed=True)
