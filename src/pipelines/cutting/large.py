"""
Large pieces around small ones (*parent and child, small to big*): the small passages are searched, and the large piece
that one stands in is sent in its place.

The small ones are those of the same cut without large pieces. Neighbours are put together until a large piece is full, so
the large ones take no vector and no second cut, every small one stands in one whole, and it knows which
(``Piece.large``). When they are swapped, ``LargePieces.swap``, is settled once they are found (``src/pipelines/choosing.py``):
it changes nothing here.
"""

from __future__ import annotations

from typing import List, Tuple

from src.pipelines import registry
from src.pipelines.contracts import Cuts, Piece, Refused, Segment, Vectorise
from src.pipelines.cutting.text import Text
from src.pipelines.spec import Cutting


def cut_up(segment: Segment, cutting: Cutting, vectorise: Vectorise) -> Cuts:
    """A large piece has at most ``cutting.large.size`` characters, unless one small passage alone, with what it repeats,
    has more. Where the small ones overlap, so do the large ones."""
    most = size_of(cutting)
    small: List[Piece] = registry.BY_ID[f"cutting.{cutting.by}"].load()(segment, cutting, vectorise)
    read = Text(segment)
    pieces: List[Piece] = []
    spans: List[Tuple[int, int]] = []
    for piece in small:
        start, end = read.span_of(piece)
        if spans and end - spans[-1][0] <= most:
            spans[-1] = (spans[-1][0], end)  # there is room for this one too
        else:
            spans.append((start, end))
        pieces.append(piece._replace(large=len(spans) - 1))
    return Cuts(pieces, [read.piece(read.text[start:end], start, end, start) for start, end in spans])


def size_of(cutting: Cutting) -> int:
    """How long a large piece may be. Raises ``Refused`` for one that is no larger than the passages inside it."""
    assert cutting.large is not None
    if cutting.large.size <= cutting.size:
        raise Refused(
            f"The large pieces have to be larger than the passages inside them, which have up to {cutting.size:,} characters. "
            "Choose larger pieces, or smaller passages.",
            code="large_pieces_too_small", details={"field": "cutting.large.size", "more_than": cutting.size},
        )
    return cutting.large.size
