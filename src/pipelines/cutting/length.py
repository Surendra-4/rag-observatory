"""Cutting by length alone (*fixed size*): after so many characters, wherever that is. Only a letter is never cut apart
from its accents."""

from __future__ import annotations

from typing import Iterator, List

from src.pipelines.contracts import Piece, Segment, Vectorise
from src.pipelines.cutting.text import LETTER, Span, Text, sizes
from src.pipelines.spec import Cutting


def cut(segment: Segment, cutting: Cutting, vectorise: Vectorise) -> List[Piece]:
    read = Text(segment)
    return read.pieces(_spans(read, *sizes(cutting)))


def _spans(read: Text, size: int, overlap: int) -> Iterator[Span]:
    start = own = 0
    while own < len(read.text):
        end = min(start + size, len(read.text))
        least = end - min(LETTER, size // 4)
        whole = end
        while whole in read.joined and whole > least:
            whole -= 1
        end = end if whole in read.joined else whole
        yield Span(start, end, own)
        own, start = end, end - overlap
        while start in read.joined and start < end:
            start += 1  # a shorter overlap, and not a longer one
