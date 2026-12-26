"""
The ways to search in more than one step. Each is a ``contracts.Mode`` in a file of its own; here is what they share.

A mode gets its passages from the straight search, or picks rows of the mask for that search to look in. It makes none
itself, so what is sent went through every other stage of the pipeline. The chat model it asks through
:mod:`src.pipelines.modes.asking`, which holds it to the bounds of one question.

The rounds of a result are the searches that were made, in their order and no others. ``why`` says in a sentence or two
what each was made for, and that of the last one also why there was no other. The person who asked reads it.
"""

from __future__ import annotations

from typing import Iterable, Iterator, List, NamedTuple, Optional, Sequence, Set, Tuple, TypeVar

import numpy as np

from src.pipelines.contracts import NO_REPLY, Asked, Enough, Found, Hit, Refused, Round, Sending, Straight

#: Why the first search is made.
AS_ASKED = "The question as it was asked."
#: Why there is no other when each place in the prompt has a search of its own.
NO_PLACE = "No other search was made: there are no more passages to send than searches."

_Row = TypeVar("_Row", Hit, Sending)


def why_not(refusal: BaseException) -> str:
    """What the person who asked reads of one of ``contracts.NO_REPLY``."""
    if isinstance(refusal, Enough):
        return "This question had used all the calls to the chat model, or all the time, that one question may take."
    return refusal.message if isinstance(refusal, Refused) else "The chat model could not be asked."


class Again(NamedTuple):
    """A further search, or why there is none."""

    found: Optional[Found]
    problem: str = ""


def again(straight: Straight, question: str, rows: Optional[np.ndarray] = None) -> Again:
    """A search after the first one. If something keeps it from being made, what was found before stands. Of the first there is
    nothing to fall back on: what keeps that from being made goes on to whoever called the mode."""
    try:
        return Again(straight(question, rows))
    except NO_REPLY as refusal:
        return Again(None, why_not(refusal))


def no_search_needed(asked: Asked, found: Found) -> bool:
    """Whether the straight search found nothing because the chat model, asked by the pipeline, said that this is no question
    to the files."""
    return not found.hits and asked.pipeline.question.route == "model"


# --------------------------------------------------------------------------- #
# One result out of several searches
# --------------------------------------------------------------------------- #


def places(asked: Asked) -> int:
    """How many passages one search sends at most. ``run`` has put the number that the request asks for in the pipeline's place."""
    sent = asked.pipeline.sent
    return sent.count if sent.characters is None else len(asked.passages)


def best_first(asked: Asked, found: Found) -> List[Sending]:
    """What a search sends, before the pipeline put it in an order of its own."""
    if asked.pipeline.sent.order == "best_first":
        return found.sending
    place = {hit.row: at for at, hit in enumerate(found.hits)}
    return sorted(found.sending, key=lambda one: place.get(one.row, len(place)))


def _covers(one: _Row) -> Tuple[int, ...]:
    return (one.row, *one.rows) if isinstance(one, Sending) else (one.row,)


def by_turns(lists: Iterable[Sequence[_Row]]) -> Iterator[_Row]:
    """The best of each list, then the next of each, and so on. In its turn a list gives the best that is not there yet."""
    there: Set[int] = set()
    left = [iter(each) for each in lists]
    while left:
        for each in list(left):
            one = next((one for one in each if one.row not in there), None)
            if one is None:
                left.remove(each)
            else:
                there.update(_covers(one))
                yield one


def together(asked: Asked, sending: Iterable[Sending], hits: Iterable[Hit], most: int, rounds: Sequence[Round]) -> Found:
    """One result: of ``sending``, best first, no more than ``most`` and no more characters than the pipeline says, in the
    order it sends them in. In ``hits`` those come first, since that list is what the search is measured by."""
    room = asked.pipeline.sent.characters
    chosen: List[Sending] = []
    there: Set[int] = set()
    characters = 0
    for one in sending:
        if one.row in there:
            continue
        characters += len(one.text)
        if len(chosen) == most or (room is not None and chosen and characters > room):
            break
        chosen.append(one)
        there.update(_covers(one))
    ranked = {hit.row: hit for hit in hits}
    first = [ranked.pop(one.row) for one in chosen if one.row in ranked]
    return Found([*first, *ranked.values()], _as_the_pipeline_sends(asked, chosen), tuple(rounds))


def _as_the_pipeline_sends(asked: Asked, chosen: List[Sending]) -> List[Sending]:
    """The orders of ``src/pipelines/choosing.py``, which put each search in its order by itself."""
    order = asked.pipeline.sent.order
    if order == "both_ends":
        return chosen[::2] + chosen[1::2][::-1]
    if order == "as_in_the_file":
        documents, facts = asked.passages.documents, asked.passages.facts
        files = {doc: at for at, doc in reversed(list(enumerate(documents[one.row] for one in chosen)))}
        return sorted(chosen, key=lambda one: (files[documents[one.row]], facts[one.row].get("index", one.row)))
    return chosen


# --------------------------------------------------------------------------- #
# Telling it
# --------------------------------------------------------------------------- #


def new_in(found: Found, before: Iterable[Found] = ()) -> int:
    """How many of the passages a search sends none of those ``before`` had sent."""
    sent = {row for each in before for one in each.sending for row in _covers(one)}
    return sum(one.row not in sent for one in found.sending)


def ended(rounds: Sequence[Round], why: str) -> Tuple[Round, ...]:
    """``rounds``, the last of which says why there was no other."""
    return (*rounds[:-1], rounds[-1]._replace(why=f"{rounds[-1].why} {why}")) if rounds else ()


def listed(names: Sequence[str], most: int = 5) -> str:
    """ "a, b and c", or "a, b, c, d and 6 others"."""
    if len(names) > most:
        names = [*names[:most - 1], f"{len(names) - most + 1} others"]
    return " and ".join(filter(None, [", ".join(names[:-1]), *names[-1:]]))
