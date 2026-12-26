"""
Cutting at the largest break (*recursive*): between paragraphs where that is enough, else between lines, else between
words, and inside a word only where nothing else is left.

The passages are those of LangChain's ``RecursiveCharacterTextSplitter`` with its own four separators, counted in
characters. So a pipeline that is taken there cuts as it does here. Two things differ, both in texts that hardly
anybody has: a passage that would only repeat the end of the one before is left out, and a letter keeps its accents.

:func:`in_whole_sentences` is for the ways that need a long stretch cut further, and need not do as LangChain does. That
one leaves crumbs: the last words of a long paragraph are a passage of their own, however few they are.
"""

from __future__ import annotations

import re
from typing import AbstractSet, Iterator, List, Optional, Pattern, Sequence, Tuple

from src.pipelines.contracts import Piece, Segment, Vectorise
from src.pipelines.cutting.text import LETTER, Span, Text, sizes
from src.pipelines.spec import Cutting

Breaks = Sequence[Optional[Pattern[str]]]

_PARAGRAPH, _LINE, _WORD = re.compile("\n\n"), re.compile("\n"), re.compile(" ")
_SENTENCE = re.compile(r"(?<=[.!?])(?<!\n\d\.)(?<!\n\d\d\.)\s|(?<=[。！？])")  # as in src/chunker.py, but not behind the number in a list
#: The largest first; None is between any two letters. A break stays with what comes after it, and goes when the ends of a
#: passage are cleaned of white space.
BREAKS: Breaks = (_PARAGRAPH, _LINE, _WORD, None)
WITH_SENTENCES: Breaks = (_PARAGRAPH, _SENTENCE, _LINE, _WORD, None)


def cut(segment: Segment, cutting: Cutting, vectorise: Vectorise) -> List[Piece]:
    read = Text(segment)
    return read.pieces(_as_langchain(read, 0, len(read.text), *sizes(cutting), BREAKS))


def _as_langchain(read: Text, start: int, end: int, size: int, overlap: int, breaks: Breaks) -> Iterator[Span]:
    fitting: List[Span] = []  # to be filled into passages together
    for part, smaller in _parts(read, start, end, breaks):
        if part.end - part.start < size:
            fitting.append(part)
            continue
        yield from _filled(fitting, size, overlap)
        fitting = []
        if smaller:
            yield from _as_langchain(read, part.start, part.end, size, overlap, smaller)
        else:
            yield part
    yield from _filled(fitting, size, overlap)


def in_whole_sentences(read: Text, start: int, end: int, size: int, overlap: int, held: AbstractSet[int] = frozenset()) -> Iterator[Span]:
    """The stretch from ``start`` to ``end`` in passages of at most ``size``, each as full as it can be. A paragraph that
    fits into one is not cut, a sentence only if it is longer than a passage. No cut is made at a place in ``held``."""

    def parts(start: int, end: int, breaks: Breaks) -> Iterator[Span]:
        for part, smaller in _parts(read, start, end, breaks, held):
            if part.end - part.start <= size or not smaller:
                yield part
            else:
                yield from parts(part.start, part.end, smaller)

    return _filled(list(parts(start, end, WITH_SENTENCES)), size, overlap)


def _parts(read: Text, start: int, end: int, breaks: Breaks, held: AbstractSet[int] = frozenset()) -> Iterator[Tuple[Span, Breaks]]:
    """What lies between the largest breaks there are in this stretch, and the smaller ones."""
    n = next(n for n, each in enumerate(breaks) if each is None or each.search(read.text, start, end))
    at = start
    for place in _places(read, start, end, breaks[n], held):
        if place > at:
            yield Span(at, place, at), breaks[n + 1:]
            at = place
    if end > at:
        yield Span(at, end, at), breaks[n + 1:]


def _places(read: Text, start: int, end: int, each: Optional[Pattern[str]], held: AbstractSet[int]) -> Iterator[int]:
    if each is not None:
        yield from (match.start() for match in each.finditer(read.text, start, end) if match.start() not in held)
        return
    last = start
    for at in range(start + 1, end):
        if at not in held and (at not in read.joined or at - last >= LETTER):
            yield at
            last = at


def _filled(parts: Sequence[Span], size: int, overlap: int) -> Iterator[Span]:
    """Passages of as many ``parts`` as fit, each beginning with the last of the one before, as far as ``overlap`` goes."""
    first = length = own = 0
    for n, (start, end, _) in enumerate(parts):
        if length + end - start > size:
            yield Span(parts[first].start, start, parts[own].start)
            own = n
            while length > overlap or (length + end - start > size and length > 0):
                length -= parts[first].end - parts[first].start
                first += 1
        length += end - start
    if parts:
        yield Span(parts[first].start, parts[-1].end, parts[own].start)
