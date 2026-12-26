"""
What goes to the chat model, out of the passages that were found.

In this order: what is too unlike the question goes; the others are put in an order that repeats less; they are taken
from the top, each with its neighbours or with the large piece it was cut from in its place, until there are enough;
and these are put in the order they are sent in. No passage outside the mask is in any text that is sent.
"""

from __future__ import annotations

from typing import Callable, Dict, Iterator, List, Optional, Set, Tuple

import numpy as np

from src.pipelines.contracts import Hit, NotThereYet, PassageSet, Sending, ink
from src.pipelines.searching.look import likeness
from src.pipelines.spec import Cutting, Sent

#: Fewer characters than this at the start of a passage can be the end of the one before by chance.
_ENOUGH = 8


def choose(
    hits: List[Hit], passages: PassageSet, rows: np.ndarray, sent: Sent, cutting: Cutting, vector: Optional[np.ndarray] = None,
) -> List[Sending]:
    """``vector`` is that of the question. ``nothing_below`` needs it: what a merged or re-read ranking has for a score
    does not say how much a passage is like the question. The other settings do without."""
    ranking = [hit for hit in hits if rows[hit.row]]
    if sent.nothing_below and ranking:  # 0 is off, as for the list of options
        if vector is None:
            raise NotThereYet("Leaving out what is too unlike the question")
        alike = likeness(passages.vectors[[hit.row for hit in ranking]], vector)
        ranking = [hit for hit, near in zip(ranking, alike) if near >= sent.nothing_below]
    found = {hit.row for hit in ranking}
    if sent.variety is not None:
        ranking = _varied(ranking[:sent.variety_among], passages, sent.variety) + ranking[sent.variety_among:]

    places = _in_their_files(passages, rows) if sent.neighbours else {}
    chosen: List[Sending] = []
    said: Set[int] = set()  # nothing is sent twice
    characters = 0
    for hit in ranking:
        if hit.row in said:
            continue
        if sent.characters is None and len(chosen) == sent.count:
            break
        sending = (
            _large(hit.row, passages, rows, cutting, found, said)
            or _with_neighbours(hit.row, passages, places, sent.neighbours, said)
        )
        characters += len(sending.text)
        # Whole passages only, but never none: a first one that is longer than all there is room for goes alone.
        if sent.characters is not None and chosen and characters > sent.characters:
            break
        chosen.append(sending)
        said.update(sending.rows)
    return _ORDERS[sent.order](chosen, passages)


def _varied(hits: List[Hit], passages: PassageSet, variety: float) -> List[Hit]:
    """Always next the one that fits the question best and repeats least of those before it (MMR). How well one fits is
    its score, with the best of ``hits`` at 1 and the last at 0; how much it repeats is the cosine to the nearest of
    those that were taken. Of equals the one that stands first in ``hits`` is taken."""
    if len(hits) < 2:
        return hits
    scores = np.array([hit.score for hit in hits])
    span = scores.max() - scores.min()
    fits = (scores - scores.min()) / span if span else np.ones(len(hits))
    vectors = passages.vectors[[hit.row for hit in hits]]
    alike = likeness(vectors, vectors.T)
    taken = [int(np.argmax(fits))]
    repeats = alike[taken[0]]
    while len(taken) < len(hits):
        worth = variety * fits - (1 - variety) * repeats
        worth[taken] = -np.inf
        taken.append(int(np.argmax(worth)))
        repeats = np.maximum(repeats, alike[taken[-1]])
    return [hits[at] for at in taken]


def _large(
    row: int, passages: PassageSet, rows: np.ndarray, cutting: Cutting, found: Set[int], said: Set[int],
) -> Optional[Sending]:
    """The large piece that ``row`` was cut from, if the pipeline sends it. Its text is that of all passages cut from it,
    so every one of them has to be in the mask, and none may be sent already, as a neighbour."""
    large = int(passages.large_of[row])
    if cutting.large is None or large < 0:
        return None
    cut_from_it = np.flatnonzero(passages.large_of == large)
    together = tuple(cut_from_it.tolist())
    if not rows[cut_from_it].all() or not said.isdisjoint(together):
        return None
    if cutting.large.swap == "most" and 2 * len(found.intersection(together)) <= len(together):
        return None
    starts, ends = passages.places[cut_from_it].T
    return Sending(row, passages.larges[large], together, int(starts.min()), int(ends.max()))


#: The row of a passage by its file and its place among the passages of that file.
_Places = Dict[Tuple[str, Optional[int]], int]


def _in_their_files(passages: PassageSet, rows: np.ndarray) -> _Places:
    """Of the passages in the mask alone, so that no other can be found as a neighbour."""
    return {(passages.documents[row], passages.facts[row].get("index")): row for row in np.flatnonzero(rows).tolist()}


def _with_neighbours(row: int, passages: PassageSet, places: _Places, most: int, said: Set[int]) -> Sending:
    """The passage with up to ``most`` before and after it in its file. They have to follow each other: where one is
    outside the mask, or is sent already, those behind it stay out too."""
    together = [row]
    index = passages.facts[row].get("index")
    if most and index is not None:
        for step in (-1, 1):
            for away in range(1, most + 1):
                other = places.get((passages.documents[row], index + step * away))
                if other is None or other in said:
                    break
                together.insert(0 if step < 0 else len(together), other)
    text = passages.texts[together[0]]
    for before, after in zip(together, together[1:]):
        text += _what_follows(passages, before, after)
    return Sending(row, text, tuple(together), int(passages.places[together[0]][0]), int(passages.places[together[-1]][1]))


def _what_follows(passages: PassageSet, before: int, after: int) -> str:
    """The text of ``after`` as it goes on from ``before``: without what it repeats of the end of that one, or on a new
    line where it repeats nothing."""
    end, text = passages.texts[before], passages.texts[after]
    repeated = _shared(end, text)
    (_, stops), (starts, _) = passages.places[before], passages.places[after]
    if stops < 0 or starts < 0:  # not known
        n = next((n for n in repeated if n >= _ENOUGH), 0)
    elif starts >= stops:
        n = 0
    else:  # cleaning may have moved the ink a little
        n = min(repeated, key=lambda n: abs(len(ink(text[:n])) - (stops - starts)), default=0)
    return text[n:] if n else "\n" + text


def _shared(end: str, text: str) -> Iterator[int]:
    """How many characters ``text`` can begin with that ``end`` ends with, the most first."""
    n = min(len(end), len(text))
    while n and (n := text.rfind(end[-1], 0, n) + 1):  # the last of them is the last of ``end``
        if end.endswith(text[:n]):
            yield n
        n -= 1


def _best_first(chosen: List[Sending], passages: PassageSet) -> List[Sending]:
    return chosen


def _both_ends(chosen: List[Sending], passages: PassageSet) -> List[Sending]:
    """The best at the start, the second at the end, and so on: what is least sure stands in the middle."""
    return chosen[::2] + chosen[1::2][::-1]


def _as_in_the_file(chosen: List[Sending], passages: PassageSet) -> List[Sending]:
    """The files in the order of their best passage, and in each its passages as they follow each other."""
    files: Dict[str, int] = {}
    for sending in chosen:
        files.setdefault(passages.documents[sending.row], len(files))
    return sorted(chosen, key=lambda sending: (
        files[passages.documents[sending.row]], passages.facts[sending.rows[0]].get("index", sending.rows[0]),
    ))


_ORDERS: Dict[str, Callable[[List[Sending], PassageSet], List[Sending]]] = {
    "best_first": _best_first, "both_ends": _both_ends, "as_in_the_file": _as_in_the_file,
}
