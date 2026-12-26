"""
Cutting by headings (*structure-aware*): each section is a passage and begins with its heading. A section longer than a
passage is cut further, between its paragraphs and else between its sentences.

Where the headings are is told by the segment (``Segment.inside``). One without any is cut as one long section: it may be a
page in the middle of one, or belong to one of several files that has none. Whether there is a heading anywhere is for the
caller to ask (:func:`any_in`), who has all the segments.
"""

from __future__ import annotations

from typing import Iterable, List

from src.pipelines.contracts import Piece, Segment, Vectorise
from src.pipelines.cutting.breaks import in_whole_sentences
from src.pipelines.cutting.text import Span, Text, sizes
from src.pipelines.spec import Cutting


def cut(segment: Segment, cutting: Cutting, vectorise: Vectorise) -> List[Piece]:
    """Headings deeper than ``deepest_heading`` begin no passage, and neither does one right below another: they stand
    together. None is the last line of a passage while what it is the heading of begins the next."""
    size, overlap = sizes(cutting)
    read = Text(segment)
    held, lines = read.held(size), read.lines
    starts = [line.start for before, line in zip([None, *lines], lines)
              if line.level <= cutting.deepest_heading and not (before and before.after >= line.start)]
    found: List[Span] = []
    for start, end in zip([0, *starts], [*starts, len(read.text)]):
        if len(read.text[start:end].strip()) <= size:
            found.append(Span(start, end, start))
        else:
            found += in_whole_sentences(read, start, end, size, overlap, held)
    return read.pieces(found)


def any_in(segments: Iterable[Segment]) -> bool:
    """Whether there is a heading to cut by."""
    return any(segment.headings or segment.inside for segment in segments)
