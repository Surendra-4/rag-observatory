"""
From the pages of a file to what is cut of them: the pages are cleaned, and long ones divided into segments.

**Every place leads back to the file.** Beside a cleaned text goes the place that each character of its ink has in the
file (:class:`_Page`). Each edit is done to both, so any number of ways of cleaning can follow each other. What is left of
that in a :class:`~src.pipelines.contracts.Segment` is ``moved``, the few places where the two fall out of step.

**A small change moves few segments.** A long page is divided at a paragraph, a line or a sentence that is picked by the
words behind it and not by counting from the start. So words that are added at the beginning of a file do not shift every
segment after them, and what was made of those can be kept (``PassagePart.made_from``).

A file that was added before its text was kept is put together from its passages by :func:`put_together`.
"""

from __future__ import annotations

import os.path
import re
import unicodedata
import zlib
from itertools import chain
from typing import Any, Iterator, List, Mapping, NamedTuple, Optional, Sequence, Tuple

import numpy as np

from src.chunker import TextChunker
from src.pipelines.cleaning import chosen
from src.pipelines.contracts import SEGMENT_CHARS, Edit, Heading, Segment, ink
from src.pipelines.spec import Cleaning


class Page(NamedTuple):
    """A page as it was read. ``marks`` are the headings in it: [from, to, level] of the words of each."""

    number: Optional[int]
    text: str
    marks: Sequence[Sequence[int]] = ()


class _Page(NamedTuple):
    """A page on its way through the cleaning, in NFC."""

    text: str
    marks: List[Tuple[int, int, int]]
    #: For each character of the ink of ``text``, its place in the ink of the page as it was read; -1 for what cleaning put in.
    place: np.ndarray


_PUT_IN = -1


def segments(doc_id: str, pages: Sequence[Page], kind: str, cleaning: Cleaning) -> Tuple[Segment, ...]:
    """The pages of a file, cleaned as ``cleaning`` says, in segments of ``SEGMENT_CHARS`` at most. Together they hold
    all of the cleaned text; a page without any gives none."""
    ways = chosen(cleaning)
    cleaned = [_Page(page.text, [(start, end, level) for start, end, level in page.marks], _NO_PLACES) for page in pages]
    if ways:
        cleaned = [_in_nfc(page) for page in cleaned]
        for way in ways:
            edits = way([page.text for page in cleaned], cleaning)
            cleaned = [_edited(page, of_it) if of_it else page for page, of_it in zip(cleaned, edits)]
    found: List[Segment] = []
    under: List[Tuple[int, str]] = []
    before = 0  # the ink of the pages before
    for page, now in zip(pages, cleaned):
        headings = _headings(now)
        inked = 0
        for start, end in _stretches(now.text, [heading.at for heading in headings]):
            text = now.text[start:end]
            length = len(ink(text))
            if ways:
                first, moved = _out_of_step(now.place[inked:inked + length])
            else:
                first, moved = inked, []
            inside = tuple(heading._replace(at=heading.at - start) for heading in headings if start <= heading.at < end)
            if length:
                found.append(Segment(
                    doc_id, page.number, text, before + first, tuple(title for _, title in under), kind, inside,
                    tuple((at, before + file_at) for at, file_at in moved),
                ))
            for _, level, title in inside:
                while under and under[-1][0] >= level:
                    del under[-1]
                under.append((level, title))
            inked += length
        before += len(ink(page.text))
    return tuple(found)


def of_a_text(text: str, cleaning: Cleaning) -> Tuple[Segment, ...]:
    """A text that somebody pasted to try a cut, which belongs to no file: the very segments it would have as one."""
    text = text.replace("\x00", "")
    return segments("", [Page(None, text, marks_in_markdown(text))], "", cleaning)


# --------------------------------------------------------------------------- #
# Cleaning
# --------------------------------------------------------------------------- #

_NO_PLACES = np.zeros(0, dtype=np.int64)


def _inked(text: str) -> int:
    """How much ink there is in a text that is in NFC."""
    return len("".join(text.split()))


def _in_nfc(page: _Page) -> _Page:
    """The page as it is counted (``contracts.ink``). Where it is written so already, as nearly every text is, its
    headings stay where they are; in any other they are looked for by the length of what is before them."""
    text = unicodedata.normalize("NFC", page.text)
    marks = page.marks
    if text != page.text and marks:
        moved, length, at = {}, 0, 0
        for place in sorted({place for start, end, _ in marks for place in (start, end)}):
            length += len(unicodedata.normalize("NFC", page.text[at:place]))
            moved[place], at = length, place
        marks = [(moved[start], moved[end], level) for start, end, level in marks]
    return _Page(text, marks, np.arange(_inked(text), dtype=np.int64))


def _edited(page: _Page, edits: Sequence[Edit]) -> _Page:
    text, places = page.text, []
    pieces: List[str] = []
    at = inked = 0
    for start, end, instead in edits:
        gap = text[at:start]
        length, gone = _inked(gap), _inked(text[start:end])
        places.append(page.place[inked:inked + length])
        if instead and not instead.isspace():
            places.append(_led_back(page.place[inked + length:inked + length + gone], _inked(instead)))
        pieces += [gap, instead]
        inked += length + gone
        at = end
    now = "".join([*pieces, text[at:]])
    marks = _marks_after(page.marks, edits)
    changed = _Page(now, marks, np.concatenate([*places, page.place[inked:]]))
    # Taking something out can bring two characters together that are one: "e", nothing any more, and an accent.
    return changed if unicodedata.is_normalized("NFC", now) else _edited(changed, _to_nfc(now))


def _to_nfc(text: str) -> List[Edit]:
    """What brings ``text`` into NFC. Nothing joins across a character of ASCII, so it is looked at from one to the next."""
    found = []
    for run in re.finditer(r"[\x00-\x7f]?[^\x00-\x7f]+", text):
        old, new = run[0], unicodedata.normalize("NFC", run[0])
        if old != new:
            same = len(os.path.commonprefix([old, new]))
            also = min(len(os.path.commonprefix([old[::-1], new[::-1]])), min(len(old), len(new)) - same)
            found.append(Edit(run.start() + same, run.end() - also, new[same:len(new) - also]))
    return found


def _led_back(gone: np.ndarray, coming: int) -> np.ndarray:
    """The places of the ``coming`` characters that stand where those of ``gone`` stood."""
    if coming == len(gone) or (coming == 1 and gone[:1].tolist() not in ([], [_PUT_IN])):
        return gone[:coming]
    known = gone[gone != _PUT_IN]
    if not len(known):
        return np.full(coming, _PUT_IN, dtype=np.int64)
    first, end = int(known[0]), int(known[-1]) + 1
    # The first one stands for where it began, and the last for where it ended. What is more than that has no place.
    own = min(coming, end - first)
    places = np.full(coming, _PUT_IN, dtype=np.int64)
    places[:own] = np.arange(end - own, end)
    places[0] = first
    return places


def _marks_after(marks: Sequence[Tuple[int, int, int]], edits: Sequence[Edit]) -> List[Tuple[int, int, int]]:
    """Where the words of the headings are once the edits are done. One that is gone is left out."""
    ends = np.array([edit.end for edit in edits])
    grown = np.cumsum([0, *(len(edit.instead) - (edit.end - edit.start) for edit in edits)])

    def moved(at: int, closing: bool) -> int:
        n = int(np.searchsorted(ends, at, side="right"))  # so many are over before it
        if closing:
            while n and edits[n - 1].start >= at:  # put in right behind the words, so not one of them
                n -= 1
        if n < len(edits) and edits[n].start < at:  # in the midst of one
            return edits[n].start + int(grown[n]) + (0 if closing else len(edits[n].instead))
        return at + int(grown[n])

    now = [(moved(start, False), moved(end, True), level) for start, end, level in marks]
    return [mark for mark in now if mark[0] < mark[1]]


def _out_of_step(place: np.ndarray) -> Tuple[int, List[Tuple[int, int]]]:
    """Where a stretch begins, and the places in it from which on another one follows than the next: ``Segment.moved``."""
    known = np.flatnonzero(place != _PUT_IN)
    if not len(known):
        return 0, []
    ahead = place[known] - known
    steps = np.flatnonzero(np.diff(ahead)) + 1
    first = int(place[known[0]])
    moved = [(int(known[step]), int(place[known[step]])) for step in ([0] if known[0] else []) + steps.tolist()]
    here, there = moved[-1] if moved else (0, first)
    end = int(place[known[-1]]) + 1
    if there + len(place) - here > end:  # it ends with something that was put in
        moved.append((len(place), end))
    return first, moved


# --------------------------------------------------------------------------- #
# Headings
# --------------------------------------------------------------------------- #

_AROUND_WORDS = " \t*_`"
_HASHES = re.compile(r" {0,3}(#{1,6})[ \t]+(\S.*?)(?:[ \t]+#+)?[ \t]*$")
# The lines about the file (YAML) that can stand before its text.
_ABOUT = re.compile(r"---\n(?:[^\n]*\n){0,200}?(?:---|\.\.\.)[ \t]*(?:\n|$)")
_FENCE = re.compile(r" {0,3}(`{3,}|~{3,})")
_UNDERLINED = re.compile(r" {0,3}(=+|-{2,})[ \t]*$")
_NO_PARAGRAPH = re.compile(r"\s*(?:[-*+>|#]|\d{1,9}[.)]\s|$)|\s{4}")
#: A heading is a line and not a paragraph: a longer line than this is none, and so much of one is kept.
_LINE_CHARS, _TITLE_CHARS = 1000, 255


def marks_in_markdown(text: str) -> List[Tuple[int, int, int]]:
    """The headings of a Markdown text: lines with "#" in front, and lines that are underlined. Not in a block of code,
    where "#" begins a remark, nor in the lines about the file that can stand at its beginning."""
    found: List[Tuple[int, int, int]] = []
    about = _ABOUT.match(text)
    at = about.end() if about else 0
    fence = ""  # what ends the block of code that this is in
    paragraph: Optional[Tuple[int, str]] = None  # the line before, if it can be underlined
    for line in text[at:].split("\n"):
        start, at, line = at, at + len(line) + 1, line.rstrip()
        before, paragraph = paragraph, None
        if len(line) > _LINE_CHARS:
            continue
        opened, hashes, under = _FENCE.match(line), _HASHES.match(line), _UNDERLINED.match(line)
        if fence:
            if opened and opened[1].startswith(fence) and not line.strip(" `~"):
                fence = ""
        elif opened:
            fence = opened[1]
        elif hashes:
            found.append((start + hashes.start(2), start + hashes.end(2), len(hashes[1])))
        elif under and before:
            words = before[1].lstrip()
            found.append((before[0] + len(before[1]) - len(words), before[0] + len(before[1]), 1 if under[1][0] == "=" else 2))
        elif not _NO_PARAGRAPH.match(line):
            paragraph = (start, line)
    return found


def _headings(page: _Page) -> List[Heading]:
    found = []
    for start, end, level in page.marks:
        title = " ".join(page.text[start:end].split()).strip(_AROUND_WORDS)[:_TITLE_CHARS]
        if title:
            found.append(Heading(page.text.rfind("\n", 0, start) + 1, level, title))
    return found


# --------------------------------------------------------------------------- #
# Dividing a long page
# --------------------------------------------------------------------------- #

# Where a page is divided, the best first: behind an empty line, a line, a sentence, a word.
_BREAKS = tuple(re.compile(pattern) for pattern in (r"\n[^\S\n]*\n\s*", r"\n\s*", r"(?<=[.!?])\s+|(?<=[。！？])\s*", r"\s+"))
#: How many of the characters behind a break it is picked by.
_PICKED_BY = 40


def _stretches(text: str, headings: Sequence[int]) -> Iterator[Tuple[int, int]]:
    """From where to where each segment of a page goes: at most ``SEGMENT_CHARS``, and at least half of that but for the last."""
    start = 0
    while len(text) - start > SEGMENT_CHARS:
        least, most = start + SEGMENT_CHARS // 2, start + SEGMENT_CHARS
        end = _break(text, [at for at in headings if least <= at <= most], least, most)
        yield start, end
        start = end
    if start < len(text) or not text:
        yield start, len(text)


def _break(text: str, headings: List[int], least: int, most: int) -> int:
    window = text[least:most]
    kinds = ([least + found.end() for found in kind.finditer(window) if found.end() < len(window)] for kind in _BREAKS)
    for places in chain([headings], kinds):
        if places:
            return min(places, key=lambda at: (zlib.crc32(text[at:at + _PICKED_BY].encode("utf-8", "surrogatepass")), at))
    # One word without an end, or a script that has no spaces: not between a letter and its mark.
    while most > least and unicodedata.combining(text[most]):
        most -= 1
    return most


# --------------------------------------------------------------------------- #
# A file whose text was never kept
# --------------------------------------------------------------------------- #

#: The longest repeat that is looked for between two passages, and the shortest that cannot be there by chance.
_LONGEST, _ENOUGH = 1000, 8
#: From so many pairs of passages it is found out how much was repeated when they were cut.
_SAMPLE = 12


def put_together(passages: Sequence[Mapping[str, Any]], cutter: TextChunker) -> List[Page]:
    """The pages of a file from its passages in their order, each of which begins with the end of the one before.

    Nothing between the first and the last is lost, and nothing is there twice, if they were cut by the server's own way
    (``src/chunker.py``) with one overlap, whichever that was: it is found out from the passages, unless the
    text does nothing but repeat itself. Between two sentences there is
    one space, whatever was there in the file, so line breaks are missing, and with them most headings.
    """
    pages: List[Tuple[Optional[int], List[str]]] = []
    for passage in passages:
        number = (passage.get("metadata") or {}).get("page_number")
        if not pages or pages[-1][0] != number:
            pages.append((number if isinstance(number, int) else None, []))
        pages[-1][1].append(passage["text"])
    cutter = _with_their_overlap([pair for _, texts in pages for pair in zip(texts, texts[1:])], cutter)
    return [Page(number, _one_text(texts, cutter)) for number, texts in pages]


def _one_text(texts: List[str], cutter: TextChunker) -> str:
    """The text of a page. Where a text goes on repeating itself, more than one repeat fits: it is then the one that is
    cut into these passages again or, where neither is, the one with nothing left out."""
    first = _joined(texts, cutter, longest=True)
    return first if len(texts) < 2 or cutter.cut(first) == texts else _joined(texts, cutter, longest=False)


def _joined(texts: List[str], cutter: TextChunker, longest: bool) -> str:
    pieces = texts[:1]
    for before, text in zip(texts, texts[1:]):
        fits = _repeats(before, text, cutter)
        if fits:
            repeated = max(fits) if longest else min(fits)
        else:  # cut in some other way
            repeated = next((n for n in _in_common(before, text) if n >= _ENOUGH), 0)
        pieces.append(text[repeated:] if repeated else " " + text)
    return "".join(pieces)


def _in_common(before: str, text: str, most: int = _LONGEST) -> List[int]:
    """How much of the start of ``text`` can be the end of the passage ``before``: every length that fits, the longest first."""
    return [n for n in range(min(len(before), len(text), most), 0, -1) if before.endswith(text[:n])]


def _repeats(before: str, text: str, cutter: TextChunker, common: Optional[List[int]] = None) -> List[int]:
    """The same, but only what the cutter would have carried over from the one to the next.

    It takes that from the passage before its ends were trimmed: with the white space behind it if both are parts of one
    long sentence, which is then in ``text`` too, and without it between two sentences."""
    fits = []
    for n in [*(_in_common(before, text, cutter.overlap) if common is None else common), 0]:
        blank = len(text) - n - len(text[n:].lstrip())
        for behind in {0, blank}:
            if cutter._carried_over(before + text[n:n + behind]).lstrip() == text[:n + behind]:
                fits.append(n)
                break
    return fits


def _with_their_overlap(pairs: Sequence[Tuple[str, str]], cutter: TextChunker) -> TextChunker:
    """``cutter``, or one with the overlap that these pairs of passages were cut with, if that was another one."""
    if all(_repeats(before, text, cutter) for before, text in pairs):
        return cutter
    each = [(before, text, _in_common(before, text)) for before, text in pairs]
    sample = each[:: max(len(each) // _SAMPLE, 1)][:_SAMPLE]
    best, most = cutter, (sum(bool(_repeats(*pair, cutter)) for pair in pairs), 0)
    for overlap in range(_LONGEST + 1):
        other = TextChunker(cutter.chunk_size, overlap)
        if all(_repeats(before, text, other, common) for before, text, common in sample):
            fits = [_repeats(before, text, other, common) for before, text, common in each]
            # That nothing was repeated is never wrong by this alone. So of those that fit as well, the one that explains more.
            explained = (sum(map(bool, fits)), sum(min(fit) for fit in fits if fit))
            if explained > most:
                best, most = other, explained
    return best
