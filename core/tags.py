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
_INTENT = re.compile(r"""\sintent\s*=\s*['"]?(request|refuse)['"]?(?=\s|$)""", re.I)
_SCORE = re.compile(r"""\sscore\s*=\s*['"]?([1-5])['"]?(?=\s|$)""", re.I)


@dataclass(frozen=True, slots=True)
class ReplyText:
    body: str
    script: str = ""
    score: int | None = None
    intent: str = "normal"
    marker: bool = False
    changed: bool = False

    @property
    def visible(self):
        return self.body or self.script or "这次没收到有效台词，请再试一次。"


def parse_reply(text: str, *, removed: list | None = None) -> ReplyText:
    if not text or ("<" not in text and "[" not in text):
        return ReplyText(text or "")
    body, lines = [], []
    marker = False
    score = None
    intent = "normal"
    opening = None
    start = 0
    pattern = _TOKEN if "`" in text or "~~~" in text else _CONTROL
    for token in pattern.finditer(text):
        if token.lastgroup == "example":
            continue
        if removed is not None:
            removed.append((token.start(), token.end()))
        body.append(text[start : token.start()])
        start = token.end()
        if token["marker"]:
            marker = True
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
            if match := _INTENT.search(attrs):
                if intent != "refuse":
                    intent = match[1].lower()
        else:
            opening = None
    if not start:
        return ReplyText(text)
    body.append(text[start:])
    return ReplyText("".join(body).strip(), " ".join(lines), score, intent, marker, True)
