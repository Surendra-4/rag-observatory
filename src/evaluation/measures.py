"""
Metrics of a search, against quoted words of the files. None of them asks a model.

A passage is right if it holds a whole mark at its place. **Each mark counts once**, for the first passage that holds
it: with overlap the same words can stand in two passages, and the second brings nothing new. A mark whose words are gone
from their file is left out. One that the cut took apart counts as not found.

The last paragraph of each metric, "It does not say", is what the Evaluate room prints under its card. No value of any of
them is good or bad by itself: they are for comparing two pipelines on the same questions.
"""

from __future__ import annotations

import math
from functools import lru_cache
from typing import Dict, FrozenSet, Iterator, NamedTuple, Optional, Sequence, Tuple

from src.evaluation.contracts import PROMPT_CHARS, Case, Mark, Score, Stretch

NO_MARKS = Score(None, "no marks")
MARKS_GONE = Score(None, "the marked words are no longer in their file")
NOTHING_SENT = Score(None, "nothing was sent")


class _Found(NamedTuple):
    """What of a question's marks stands in some passages, best first."""

    none: Optional[Score]  # why there is nothing to say; None: there is
    marks: Sequence[Mark]  # those whose words are in their file
    holds: Sequence[FrozenSet[int]]  # of each passage, the marks it holds whole, by their number in ``marks``
    first: Dict[int, int]  # of each mark that was found: the place, from 1, of the first passage that holds it


def _found(case: Case, among: Sequence[Stretch]) -> _Found:
    marks = [mark for mark in case.question.marks if mark.start is not None]
    none = None if marks else MARKS_GONE if case.question.marks else NO_MARKS
    holds = [frozenset(n for n, mark in enumerate(marks) if passage.holds(mark)) for passage in among]
    first: Dict[int, int] = {}
    for place, held in enumerate(holds, 1):
        for n in held:
            first.setdefault(n, place)
    return _Found(none, marks, holds, first)


def hit(case: Case, k: int) -> Score:
    """Found at all (hit rate, success@K): 1 if at least one of the first K passages is right, else 0.

    It does not say how much was found: one of five marks counts as much as all of them."""
    found = _found(case, case.found[:k])
    return found.none or Score(float(bool(found.first)))


def recall(case: Case, k: int) -> Score:
    """How much was found (recall@K): the marks that the first K passages hold, divided by all marks.

    It does not say how much else came with them, nor in which order. Large passages hold more marks by their size
    alone, so read it beside "Found within a prompt". It is not the recall of the Indexes room, which counts nearest
    vectors and not right passages."""
    found = _found(case, case.found[:k])
    return found.none or Score(len(found.first) / len(found.marks))


def precision(case: Case, k: int) -> Score:
    """How much of it is right (precision@K): the right ones among the first K passages, divided by K. Where fewer than K
    came back, the missing places count as wrong.

    It does not say whether something is missing. With one right passage for a question it cannot pass 1 divided by K,
    which is then the best there is."""
    found = _found(case, case.found[:k])
    return found.none or Score(sum(map(bool, found.holds)) / k)


def f1(case: Case, k: int) -> Score:
    """Both in one (F1@K): 2 x precision x recall, divided by precision + recall; 0 where both are 0.

    It does not say which of the two is low, so read it beside them."""
    found = _found(case, case.found[:k])
    share, right = len(found.first) / (len(found.marks) or 1), sum(map(bool, found.holds)) / k
    return found.none or Score(2 * right * share / (right + share) if right + share else 0.0)


def mrr(case: Case, k: int) -> Score:
    """Place of the first right one (reciprocal rank; its average is the MRR): 1 divided by the place of the first right
    passage, 0 if there is none among the first K.

    It does not say anything about the right passages after the first. An average of 0.5 can mean "always second" or
    "half of them first, the others not at all", so look at the places too."""
    found = _found(case, case.found[:k])
    return found.none or Score(1 / min(found.first.values()) if found.first else 0.0)


def average_precision(case: Case, k: int) -> Score:
    """Places of all right ones (average precision; its average is the MAP): for each mark found, the precision at the
    place of the first passage that holds it. Their sum, divided by all marks. The precision counts the passages that
    brought a mark not seen before.

    It does not say in one number whether marks are missing or stand late: both lower it. It takes every mark as equally
    important."""
    found = _found(case, case.found[:k])
    brought = sorted(set(found.first.values()))
    at = {place: n / place for n, place in enumerate(brought, 1)}
    return found.none or Score(sum(at[place] for place in found.first.values()) / len(found.marks))


def ndcg(case: Case, k: int) -> Score:
    """Order, by degree (nDCG@K): each mark gives its degree (3 answers the question, 2 helps, 1 touches it) to the first
    passage that holds it, divided by log2(place + 1). The sum is divided by that of the best possible order: of the
    passages this search ranked, and with a passage of its own for each mark that is in none of them. The gain is the
    degree itself. Tools that take 2^degree - 1 come to other numbers for the same order.

    It does not say how much was found: one mark missing and all marks late can give the same value. It depends on the
    degrees, which are a person's judgement."""
    found = _found(case, case.found[:k])
    degrees = [mark.degree for mark in found.marks]
    gained = sum(degrees[n] / math.log2(place + 1) for n, place in found.first.items())
    return found.none or Score(min(1.0, gained / _best_order(_found(case, case.found), k)))  # 1.0: the last digit of a float


def _best_order(ranked: _Found, k: int) -> float:
    """The most that ``k`` passages can gain in any order."""
    alone = [frozenset({n}) for n in range(len(ranked.marks)) if n not in ranked.first]
    held = {*ranked.holds, *alone} - {frozenset()}
    held = {one for one in held if not any(one < other for other in held)}  # what holds more is never the worse choice

    def gain(marks: FrozenSet[int], place: int) -> float:
        return sum(ranked.marks[n].degree for n in marks) / math.log2(place + 1)

    if sum(map(len, held)) == len(ranked.marks):  # no mark is in two of them: then the one that is worth most goes first
        by_worth = sorted(held, key=lambda one: gain(one, 1), reverse=True)
        return sum(gain(one, place) for place, one in enumerate(by_worth[:k], 1))

    @lru_cache(maxsize=None)
    def best(place: int, before: FrozenSet[int]) -> float:
        if place > k:
            return 0.0
        return max((gain(one - before, place) + best(place + 1, before | one) for one in held if one - before), default=0.0)

    return best(1, frozenset())


def within_a_prompt(case: Case, k: int) -> Score:
    """Found within a prompt (recall at a character budget): as recall, but the passages are taken in their order until
    1,500 characters are full, and the last one is cut off there. So small and large passages have the same room. A run
    keeps no words of a file, so where the last passage is cut off is worked out from its length, as if its
    white space were spread evenly: a mark right at that spot can fall on the wrong side.

    It does not say what this pipeline sends, which can be more or less than that. Where the search ranked fewer
    characters, all it ranked is counted."""
    found = _found(case, list(_filling(case.found, PROMPT_CHARS)))
    return found.none or Score(len(found.first) / len(found.marks))


def _filling(passages: Sequence[Stretch], chars: int) -> Iterator[Stretch]:
    left = chars
    for passage in passages:
        if passage.chars > left:
            end = passage.start + (passage.end - passage.start) * left // passage.chars
            yield passage.model_copy(update={"end": end, "chars": left})
            return
        yield passage
        left -= passage.chars


def prompt_precision(case: Case, k: int) -> Score:
    """How much of the prompt is needed (token precision): the marked characters that were sent, divided by all that were
    sent, white space not counted. What was sent twice counts twice as sent and once as marked.

    It does not say that a low value is bad. Most of a passage is what stands around the answer, so it is always low, and
    only good for comparing two pipelines."""
    sent, _, both = _characters(case)
    return _found(case, ()).none or (Score(both / sent) if sent else NOTHING_SENT)


def prompt_iou(case: Case, k: int) -> Score:
    """How well the prompt and the marks cover each other (intersection over union): the marked characters that were sent,
    divided by all that were sent or marked, white space not counted. Unlike the precision it also falls when marked
    words are missing.

    It does not say which of the two it was, too much sent or too little found. Like the precision it is always low."""
    sent, marked, both = _characters(case)
    return _found(case, ()).none or Score(both / (sent + marked - both))


def _characters(case: Case) -> Tuple[int, int, int]:
    """How many characters were sent, how many are marked, and how many of the marked ones were sent, in ink. Of a passage
    whose place is not known the length is taken as it is, and none of it as marked."""
    marked = [(mark.doc_id, mark.start, mark.end) for mark in case.question.marks if mark.start is not None and mark.end is not None]
    placed = [(passage.doc_id, passage.start, passage.end) for passage in case.sent if passage.start >= 0]
    sent = sum(passage.end - passage.start if passage.start >= 0 else passage.chars for passage in case.sent)
    return sent, _covered(marked), _covered(marked) + _covered(placed) - _covered(marked + placed)


def _covered(places: Sequence[Tuple[str, int, int]]) -> int:
    """How many characters lie in at least one of these places."""
    covered, file, until = 0, "", 0
    for doc_id, start, end in sorted(places):
        if doc_id != file:
            file, until = doc_id, 0
        covered += max(0, end - max(start, until))
        until = max(until, end)
    return covered
