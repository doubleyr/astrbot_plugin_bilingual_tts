"""Read speech controls once. Markdown examples are ordinary body text."""

from __future__ import annotations

import re
from dataclasses import dataclass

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
    return trim_body(_CONTROL.sub("", text)) if isinstance(text, str) else ""


def trim_body(text: str) -> str:
    # Both the presenter and the speech filter need the first code line's indent.
    if may_have_code(text) and text[:1].isspace():
        first = text.rfind("\n", 0, len(text) - len(text.lstrip())) + 1
        if CODE_PATTERN.match(text, first):
            return text[first:].rstrip()
    return text.strip()


def _intact_examples(text: str):
    for match in CODE_PATTERN.finditer(text):
        if match["closed"] or match["ticks"]:
            yield match
        elif not match["fence"] and not _CONTROL.search(text, match.start(), match.end()):
            # Keep a split indented line intact. An appended control can
            # instead be a separate script following a literal example.
            yield match


def join_fragments(texts: list[str]) -> tuple[str, list[int]]:
    """Preserve Markdown block boundaries without inserting spaces inside controls."""
    compact = "".join(texts)
    markdown = may_have_code(compact)
    controls = _CONTROL.finditer(compact)
    examples = _intact_examples(compact) if markdown else iter(())
    control = next(controls, None)
    example = next(examples, None)
    # Use the original line boundaries for indentation. Do not manufacture
    # a code line in front of a closing control, even across several parts.
    last_open = -1
    parts, offsets = [], []
    pos = gaps = 0
    for text in texts:
        while control and control.end() <= pos:
            last_open = control.end() if control["name"] and not control["close"] else -1
            control = next(controls, None)
        while example and example.end() <= pos:
            example = next(examples, None)
        # A second newline would terminate a quoted fence. Empty Plain
        # components have no boundary of their own.
        if (pos and text and compact[pos - 1] not in "\r\n" and text[0] not in "\r\n"
                and not (control and control.start() < pos)
                and not (example and example.start() < pos)):
            # An inline example may itself be split across Plain components.
            end = pos + len(text)
            if example and example["ticks"] and example.start() < end < example.end():
                end = example.end()
            padding = (
                text.startswith(("    ", "\t")) and control and control["close"]
                and (last_open == pos or control.start() <= end)
                and "\n" not in text[:control.start() - pos]
            )
            parts.append("\n" if markdown and not padding else " ")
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
            # Horizontal padding after the opening tag is inline. Preserve
            # indentation after a real line break until Markdown filtering.
            line = trim_body(text[opening.end() : token.start()].lstrip(" \t"))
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
    separator = "\n" if any(map(may_have_code, lines)) else " "
    return ReplyText(trim_body("".join(body)), separator.join(lines), score, changed=True)
