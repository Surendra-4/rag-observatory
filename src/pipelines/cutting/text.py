"""
A segment as the ways of cutting read it.

Each way finds *spans*: where a passage begins and ends, in characters of :attr:`Text.text`. :meth:`Text.pieces` makes
passages of them, with their places in the ink (:mod:`src.pipelines.contracts`) and the headings they stand under. So
places are worked out here, once, for every way, and none of them has to look for its passages in the text.
"""

from __future__ import annotations

import re
import unicodedata
from bisect import bisect_left, bisect_right
from itertools import accumulate, groupby
from typing import Iterable, List, NamedTuple, Set, Tuple

from src.pipelines.contracts import Piece, Refused, Segment
from src.pipelines.spec import Cutting

#: The most characters that are kept together as one letter. No real one is written with as many, and a text of nothing
#: but accents has to be cut too.
LETTER = 32

_INK = re.compile(r"\S")
#: The line of a heading, with the line of = or - that Markdown may have under it.
_HEADING_LINE = re.compile(r"[^\n]*(?:\n[ \t]*(?:=+|-{2,})[ \t\r]*(?![^\n]))?")
_JOINER = "\u200d"  # makes one sign of the two beside it, in emoji and in Indian scripts


def sizes(cutting: Cutting) -> Tuple[int, int]:
    """The size of a passage and the overlap, for the ways that have one. More than half of a passage would only repeat
    what the ones before it said."""
    most = cutting.size // 2
    if cutting.overlap > most:
        raise Refused(
            f"Choose an overlap from 0 to {most:,} characters. It can be at most half of the passage size.",
            code="overlap_too_large", details={"field": "cutting.overlap", "most": most},
        )
    return cutting.size, cutting.overlap


class Span(NamedTuple):
    start: int
    end: int
    own: int  # what stands before this is repeated from the passage before


class _Line(NamedTuple):
    """The line of a heading."""

    start: int  # its first character that is no white space
    end: int  # behind its last
    after: int  # the next one after it, or the end of the text
    level: int
    under: Tuple[str, ...]  # the headings that what follows stands under: this one is the last


class Text:
    def __init__(self, segment: Segment) -> None:
        #: Without NULs, which nobody can see and no database stores (as in src/chunker.py).
        self.text = segment.text.replace("\x00", "")
        #: How much ink stands before each character, and before the end.
        self.ink: List[int]
        #: The characters that belong to the letter before them, so that a cut there would tear it apart.
        self.joined: Set[int]
        self.ink, self.joined = ink_before(self.text)
        self.lines = self._lines_of(segment)
        self._starts = [line.start for line in self.lines]
        self._above = tuple(title for title in segment.headings if title)

    # ---- Headings ---- #

    def _lines_of(self, segment: Segment) -> List[_Line]:
        # What the segment begins under comes without levels. They were nested, so the first is taken for one of level 1,
        # the next for one of level 2, and so on.
        path = list(enumerate(segment.headings, 1))
        lines: List[_Line] = []
        nuls = before = 0
        for at, level, title in segment.inside:
            nuls += segment.text.count("\x00", before, at)
            before = at
            start = self.next_ink(at - nuls)
            found = _HEADING_LINE.match(self.text, start)
            end = start + len(found.group().rstrip()) if found else start
            path = [(above, name) for above, name in path if above < level] + [(level, title)]
            lines.append(_Line(start, end, self.next_ink(end), level, tuple(name for _, name in path if name)))
        return lines

    def _under(self, at: int, end: int) -> Tuple[str, ...]:
        """The headings that a passage up to ``end`` stands under, whose own text begins at ``at``. If that is a heading,
        with others right below it, they are all above what the passage says."""
        n = bisect_right(self._starts, at) - 1
        if n < 0:
            return self._above
        while at < self.lines[n].end and n + 1 < len(self.lines) and self.lines[n].after >= self.lines[n + 1].start < end:
            n += 1
            at = self.lines[n].start
        return self.lines[n].under

    def held(self, size: int) -> Set[int]:
        """Where no cut may be made: in a heading, and between it and what stands under it, so that no passage ends with the
        heading of the next. Of headings that follow each other without a word between them, as many as fit in half a passage."""
        held: Set[int] = set()
        n = 0
        while n < len(self.lines):
            last = n
            while last + 1 < len(self.lines) and self.lines[last].after >= self.lines[last + 1].start:
                last += 1
            body = self.lines[last].after
            for line in self.lines[n:last + 1]:
                if body - line.start <= size // 2:
                    held.update(range(line.start + 1, line.after + 1))
            n = last + 1
        return held

    # ---- Places ---- #

    def next_ink(self, at: int) -> int:
        """The first character from ``at`` on that is no white space, or the end of the text."""
        found = _INK.search(self.text, at)
        return found.start() if found else len(self.text)

    def span_of(self, piece: Piece) -> Tuple[int, int]:
        """The characters that ``piece`` of this text goes from and to."""
        end = bisect_left(self.ink, piece.end)
        while end < len(self.text) and self.ink[end + 1] == piece.end and not self.text[end].isspace():
            end += 1  # an accent that is one letter with what stands before it
        return bisect_right(self.ink, piece.start) - 1, end

    # ---- Passages ---- #

    def pieces(self, spans: Iterable[Span]) -> List[Piece]:
        """The passages. White space at their ends is left out, and so is one that holds nothing of its own."""
        pieces: List[Piece] = []
        for start, end, own in spans:
            text = self.text[start:end]
            first, last = start + len(text) - len(text.lstrip()), start + len(text.rstrip())
            own = max(own, first)
            if own < last and self.ink[own] < self.ink[last]:
                pieces.append(self.piece(text.strip(), first, last, own))
        return pieces

    def piece(self, text: str, start: int, end: int, own: int) -> Piece:
        """A passage that reads ``text`` and goes from the character ``start``, which is no white space, up to ``end``."""
        return Piece(text, self.ink[start], self.ink[end], self._under(self.next_ink(own), end))


# --------------------------------------------------------------------------- #
# Ink
# --------------------------------------------------------------------------- #


def ink_before(text: str) -> Tuple[List[int], Set[int]]:
    """How much ink of ``text`` stands before each of its characters and before its end, as ``contracts.ink`` counts it,
    and which characters belong to the letter before them.

    Ink is counted in NFC, where "e" and an accent of its own are one character: a place between the two is behind it.
    The text has no NULs.
    """
    if text.isascii():
        return list(accumulate((not c.isspace() for c in text), initial=0)), set()
    joined = {i for i, c in enumerate(text) if not c.isascii() and (c == _JOINER or unicodedata.category(c)[0] == "M")}
    joined |= {i + 1 for i in joined if text[i] == _JOINER and i + 1 < len(text) and not text[i + 1].isspace()}
    if unicodedata.is_normalized("NFC", text):
        return list(accumulate((not c.isspace() for c in text), initial=0)), joined

    before = [0] * (len(text) + 1)
    count = start = 0
    while start < len(text):
        before[start] = count
        end = start + 1
        if not text[start].isspace():
            while end < len(text) and _goes_with(text, start, end):
                end += 1
            letter = 1 if end == start + 1 and text[start].isascii() else len(_nfc(text[start:end]))
            for inside in range(start + 1, end):
                before[inside] = count + min(inside - start, letter)
                joined.add(inside)
            count += letter
        start = end
    before[-1] = count
    return before, joined


def _goes_with(text: str, start: int, at: int) -> bool:
    """Whether NFC may write the character ``at`` into one with the letter that begins at ``start``, or move it there."""
    c = text[at]
    if c.isascii() or c.isspace():
        return False
    if unicodedata.combining(unicodedata.normalize("NFD", c)[0]):
        return True
    letter = text[start:at]
    return _nfc(letter + c) != _nfc(letter) + _nfc(c)  # the parts of a Korean syllable, some Indian vowels


def _nfc(text: str) -> str:
    """NFC, in a time that grows with the length alone. A Python without the fix for CVE-2026-3276 sorts the accents of one
    letter in a time that grows with the square of their number, but not if they are in order already."""
    if len(text) <= LETTER:
        return unicodedata.normalize("NFC", text)
    apart = "".join(unicodedata.normalize("NFD", c) for c in text)
    in_order: List[str] = []
    for accents, run in groupby(apart, key=lambda c: unicodedata.combining(c) > 0):
        in_order += sorted(run, key=unicodedata.combining) if accents else run
    return unicodedata.normalize("NFC", "".join(in_order))
