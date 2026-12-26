"""Cutting at whole sentences (*sentence splitter*), as the site cuts every file: exactly the passages of
:class:`src.chunker.TextChunker`, with their places and headings beside them."""

from __future__ import annotations

from bisect import bisect_left
from typing import List

from src.chunker import TextChunker
from src.pipelines.contracts import Piece, Segment, Vectorise
from src.pipelines.cutting.text import Text, sizes
from src.pipelines.spec import Cutting


def cut(segment: Segment, cutting: Cutting, vectorise: Vectorise) -> List[Piece]:
    """A sentence longer than a passage is cut between its lines, a line that is longer still between words, and a word at
    the size. No passage has more than size + overlap + 1 characters.

    This is the loop of ``TextChunker.cut``, which gives texts alone, and follows where it is in the text. The parts, and
    what is repeated of them, are its own. ``tests/test_pipelines_cuts.py`` holds the two together.
    """
    size, overlap = sizes(cutting)
    read, chunker = Text(segment), TextChunker(size, overlap)
    solid = [i for i, c in enumerate(read.text) if not c.isspace()]
    pieces: List[Piece] = []

    def add() -> int:
        """Adds ``curr`` as a passage, and says how much of ``solid`` is used up."""
        used = bisect_left(solid, end)
        pieces.append(read.piece(curr.strip(), solid[first], solid[used - 1] + 1, own))
        return used

    curr = ""
    first = own = end = 0  # the number in ``solid`` of its first character, where its own text begins, and where it ends
    for joint, part in chunker._pieces(read.text):
        at = read.text.index(part, end)  # right there, but for white space
        if len(curr) + len(part) > size and curr:
            used = add()
            curr, own = chunker._carried_over(curr), at
            first = used - sum(not c.isspace() for c in curr)
        curr += joint + part
        end = at + len(part)
    if curr.strip():
        add()
    return pieces
