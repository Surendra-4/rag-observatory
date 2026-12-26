"""
Quoted words of a file: where they stand in it, and which passages hold them, however the file was cut.

Places are counted in ink (:func:`src.pipelines.contracts.ink`). No way of cutting moves them, so one test set judges
every pipeline. A passage is right if it holds all the words of a mark at their place (``Stretch.holds``). A mark that
no passage holds whole has been *cut apart*: no search can find it in one passage. It counts as not found, and
:func:`cut_apart` names it, because that is a finding about the cut.
"""

from __future__ import annotations

from bisect import bisect_right
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np

from src.evaluation.contracts import Case, Mark, MarkedQuestion, Stretch
from src.pipelines.contracts import Outcome, PassageSet, Segment, ink

Place = Tuple[int, int]  # from where up to where, in ink

#: In place of a passage whose words are not in its file as they are: it can hold no mark.
NOWHERE: Place = (-1, -1)


class FileText:
    """A file to look for quoted words in: the ink of all its pages, one after the other."""

    def __init__(self, segments: Sequence[Segment]) -> None:
        self._starts: List[int] = []
        self._pages: List[Optional[int]] = []
        parts, end = [], 0
        for segment in segments:
            own = ink(segment.text)
            parts += ["\x00" * (segment.start - end), own]  # ink holds no NUL, so no quote is found across a gap
            end = segment.start + len(own)
            self._starts.append(segment.start)
            self._pages.append(segment.page)
        self.ink = "".join(parts)

    def places(self, quote: str, most: int) -> List[Place]:
        """Where ``quote`` stands: the first ``most`` places. White space is not looked at, anything else is."""
        found: List[Place] = []
        wanted, at = ink(quote), -1
        while wanted and len(found) < most and (at := self.ink.find(wanted, at + 1)) >= 0:
            found.append((at, at + len(wanted)))
        return found

    def place(self, quote: str, near: Optional[int] = None) -> Optional[Place]:
        """The place of ``quote``; of several the one closest to ``near``, or else the first. None: it is not there."""
        wanted, near = ink(quote), near or 0
        if not wanted:
            return None
        after = self.ink.find(wanted, near)
        # The last one before: looked for backwards, since ``rfind`` can take the length of the file times that of the quote.
        backwards = self.ink[: near + len(wanted)][::-1].find(wanted[::-1]) if near else -1
        before = min(near + len(wanted), len(self.ink)) - backwards - len(wanted) if backwards >= 0 else -1
        starts = [at for at in (before, after) if at >= 0]
        if not starts:
            return None
        start = min(starts, key=lambda at: abs(at - near))
        return start, start + len(wanted)

    def page(self, place: int) -> Optional[int]:
        """The page that ``place`` is on; None where the file has none."""
        return self._pages[bisect_right(self._starts, place) - 1]


def places_of(passages: Sequence[str], of_file: str, overlap: int) -> List[Place]:
    """Where each passage of a file stands in its ink, for passages that were stored without their places.

    They are given in their order, and each begins at most ``overlap`` characters before the end of the one before. Where
    a file repeats itself close by, that leaves several ways through it: all of them are followed, and the one that
    reaches furthest is taken. A passage whose words are not there is :data:`NOWHERE`, and the next one may stand
    anywhere after the last that was found."""
    ways: List[Dict[int, Tuple[int, int]]] = [{0: (0, 0)}]  # by where a passage can end: its start, and the end before it
    lost = False
    for passage in passages:
        own = ink(passage)
        ends: Dict[int, Tuple[int, int]] = {}
        for before in ways[-1]:
            until = len(of_file) if lost else before + len(own)
            start = of_file.find(own, max(0, before - overlap), until)
            while start >= 0:
                if start + len(own) > before:
                    ends.setdefault(start + len(own), (start, before))
                start = -1 if lost else of_file.find(own, start + 1, until)
        lost = not ends
        ways.append(ends or {before: (-1, before) for before in ways[-1]})
    found: List[Place] = []
    end = max(ways[-1])
    for ends in reversed(ways[1:]):
        start, before = ends[end]
        found.append((start, end) if start >= 0 else NOWHERE)
        end = before
    return found[::-1]


def cut_apart(marks: Sequence[Mark], passages: PassageSet) -> Tuple[int, ...]:
    """The marks, by their number from 0, that no passage of the whole set holds. One whose words are gone from their
    file is not among them: that is no fault of the cut."""
    starts, ends = passages.places.reshape(-1, 2).T
    return tuple(
        n for n, mark in enumerate(marks)
        if mark.start is not None and mark.end is not None
        and not np.any((passages.documents == mark.doc_id) & (starts >= 0) & (starts <= mark.start) & (mark.end <= ends))
    )


def case_of(question: MarkedQuestion, outcome: Outcome) -> Case:
    """What the metrics look at, of a question that went through a pipeline. An answer, and what is known of it, is
    added with ``dataclasses.replace``."""
    passages = outcome.passages

    def stretch(row: int, place: Sequence[int], text: str) -> Stretch:
        return Stretch(
            doc_id=str(passages.documents[row]), start=int(place[0]), end=int(place[1]), chars=len(text), page=passages.pages[row],
        )

    return Case(
        question=question,
        found=tuple(stretch(hit.row, passages.places[hit.row], passages.texts[hit.row]) for hit in outcome.found.hits),
        sent=tuple(stretch(sending.row, (sending.start, sending.end), sending.text) for sending in outcome.found.sending),
        cut_apart=cut_apart(question.marks, passages),
        ms=dict(outcome.stages),
    )
