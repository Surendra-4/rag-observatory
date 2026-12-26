"""
Follow the names (*graph-assisted retrieval*).

Two passages that share a rare name have something to do with each other, also where they share no other word and say
nothing alike: a small graph, made by rules and without a chat model. From the passages that the straight search sends, a
short walk along their names finds others, and a second search among those alone says which of them fit the question best.

**What is a name** is told by how it is written: capital letters, abbreviations, and names in code. So this works badly for
German, which writes every noun with a capital, and not at all for a script that has none (Chinese, Arabic, Hindi). A word
that has its capital only where a sentence begins is no name.

**Which names count** hangs on the passages that may be searched and on no others: a name has to stand in two of them, and
in no more than a tenth. The names in each passage are read once for a set, and kept in memory as long as the set is. What
links what is worked out for each question from the rows of its mask, so nothing of it is shared between two people.
"""

from __future__ import annotations

import re
import unicodedata
import weakref
from functools import partial
from typing import Dict, List, Mapping, NamedTuple, Sequence, Set, Tuple

import numpy as np

from src.pipelines.contracts import Asked, Found, PassageSet, Round, Straight
from src.pipelines.modes import AS_ASKED, NO_PLACE, again, best_first, by_turns, ended, listed, new_in, places, together

#: One place in so many is for what the names bring, and at least one: it was found by a name and not by the question.
ONE_IN = 3
#: A name is no longer than this. What is longer is a line of code or of data.
LONGEST_NAME = 80


def find(asked: Asked, straight: Straight) -> Found:
    first = straight(asked.question)
    rounds = [Round(asked.question, AS_ASKED, new_in(first))]
    sent, most = best_first(asked, first), places(asked)
    if not sent:
        return first._replace(rounds=tuple(rounds))
    if most < 2:
        return first._replace(rounds=ended(rounds, NO_PLACE))
    reached = _walk(asked, [one.row for one in sent])
    if not reached:
        return first._replace(rounds=ended(rounds, "None of the best passages shares a rare name with another one."))
    rows = np.zeros(len(asked.passages), dtype=bool)
    rows[list(reached)] = True
    second, problem = again(straight, asked.question, asked.rows & rows)
    if second is None:
        return first._replace(rounds=ended(rounds, problem))
    room = len(sent) if asked.pipeline.sent.characters is not None else most
    brought = best_first(asked, second)[:max(1, room // ONE_IN)]
    by_name = list(dict.fromkeys(reached[one.row] for one in (brought or second.sending)))
    why = "Passages that share a name with the best ones" + (f": {listed(by_name)}." if by_name else ".")
    rounds.append(Round(asked.question, why, new_in(second, [first])))
    # Those the question found stand first. Should one of the others be a part of them already, the next takes its place.
    sending = [*sent[:max(1, room - len(brought))], *brought, *sent]
    return together(asked, sending, by_turns([first.hits, second.hits]), most, rounds)


# --------------------------------------------------------------------------- #
# The walk
# --------------------------------------------------------------------------- #


def _walk(asked: Asked, starts: Sequence[int]) -> Dict[int, str]:
    """The passages that names lead to from ``starts``, in as many steps as the pipeline says, each with the name that led
    there. No more than a search ranks, those with the most points: the first of ``starts`` has one, the second a half, the
    third a third. A passage hands all it has to each of its names, and a name shares it out among its passages, so a
    rare one brings more."""
    names = _names_of(asked.passages)
    linked = _links(names, np.flatnonzero(asked.rows).tolist())
    most = asked.pipeline.searching.shortlist
    at = {row: 1 / place for place, row in enumerate(starts, 1)}
    been: Set[int] = set(starts)
    reached: Dict[int, _Reached] = {}
    for _ in range(asked.pipeline.steps.hops):
        come: Dict[int, _Reached] = {}
        for row, points in at.items():
            for name, (shown, _) in names[row].items():
                holding = linked.get(name, ())
                for other in holding:
                    if other not in been:
                        so_far, best, by = come.get(other, _Reached(0.0, 0.0, ""))
                        share = points / len(holding)
                        come[other] = _Reached(so_far + share, *((share, shown) if share > best else (best, by)))
        step = dict(sorted(come.items(), key=lambda each: (-each[1].points, each[0]))[:most])
        reached.update(step)
        been.update(step)
        at = {row: each.points for row, each in step.items()}
    return {row: each.by for row, each in sorted(reached.items(), key=lambda each: (-each[1].points, each[0]))[:most]}


class _Reached(NamedTuple):
    points: float
    best: float  # the most points that one name brought,
    by: str  # and that name


def _links(names: Sequence[Mapping[str, Tuple[str, bool]]], rows: List[int]) -> Dict[str, List[int]]:
    """The names that link passages, each with the ones that hold it. Of ``rows`` alone: how often a name stands in the
    others, or that it is written there in the middle of a sentence, shows nowhere."""
    sure = {name for row in rows for name, (_, is_one) in names[row].items() if is_one}
    holding: Dict[str, List[int]] = {}
    for row in rows:
        for name in names[row]:
            if name in sure:
                holding.setdefault(name, []).append(row)
    most = max(2, len(rows) // 10)  # of fewer than twenty passages a tenth is one, and one links nothing
    return {name: found for name, found in holding.items() if 2 <= len(found) <= most}


# The names in the passages of a set, by the set. A set cannot be a key, so its id is, and goes when the set goes.
_names_read: Dict[int, Tuple[weakref.ref[PassageSet], List[Dict[str, Tuple[str, bool]]]]] = {}


def _names_of(passages: PassageSet) -> List[Dict[str, Tuple[str, bool]]]:
    known = _names_read.get(id(passages))
    if known is not None and known[0]() is passages:
        return known[1]
    names = [names_in(text) for text in passages.texts]
    _names_read[id(passages)] = weakref.ref(passages, partial(_forget, id(passages))), names
    return names


def _forget(which: int, gone: weakref.ref[PassageSet]) -> None:
    if which in _names_read and _names_read[which][0] is gone:
        del _names_read[which]


# --------------------------------------------------------------------------- #
# What is a name
# --------------------------------------------------------------------------- #

_CAPITALS = "".join(char for char in map(chr, range(0x2000)) if char.isupper())  # Latin, Greek, Cyrillic, Armenian
_WORD = rf"[{_CAPITALS}][\w-]*\w"
_INSIDE = ("of", "the", "de", "del", "della", "di", "du", "la", "le", "van", "von", "der", "den")  # "Bank of England"
_SPACE = r"[^\S\n]+"
_NAME = re.compile(rf"{_WORD}(?:{_SPACE}(?:(?:{'|'.join(_INSIDE)}){_SPACE}){{0,2}}{_WORD}){{0,3}}")
#: ``load_set()`` and ``most_calls``. Each is looked for only in a text that has its sign: it takes far longer than the names.
_CODE = {"()": re.compile(r"\w[\w.]*\(\)"), "_": re.compile(r"\b_*[^\W_]+_\w+")}
#: Words that are written with a capital and name nothing that would link two passages. English: the first word of a
#: sentence in another language is left out by its place alone.
_NO_NAMES = frozenset((
    *_INSIDE,
    *"a an and are as at be because before both but by can could did do does during each every few for from had has have he her".split(),
    *"here his how however i if in into is it its many may more most my no not note now on one only or other our over see she".split(),
    *"should since so some such than that their then there these they this those three to two under was we were what when where".split(),
    *"whether which while who why will with would yes you your after all also although any mr mrs ms dr prof".split(),
    *"monday tuesday wednesday thursday friday saturday sunday january february march april june july august september".split(),
    *"october november december".split(),
))
_OPENS, _ENDS = " \t\"'“”‘’«„([", ".!?:;…•|*#>\n–—"


def names_in(text: str) -> Dict[str, Tuple[str, bool]]:
    """The names in ``text``: each as it is compared, with how it is written, and whether it is sure to be one. A single
    word at the start of a sentence is not: it counts if another passage has it in the middle of one."""
    if not text.isascii():
        text = unicodedata.normalize("NFC", text)
    found: Dict[str, Tuple[str, bool]] = {}

    def add(shown: str, sure: bool = True) -> None:
        name = shown.casefold()
        if 0 < len(name) <= LONGEST_NAME and (sure or name not in found):
            found[name] = shown, sure

    def code(match: re.Match[str]) -> str:
        add(match.group())
        return "x" * len(match.group())  # a word like any other for what follows

    for sign, pattern in _CODE.items():
        if sign in text:
            text = pattern.sub(code, text)
    for match in _NAME.finditer(text):
        at, shown = match.start(), match.group()
        if at and text[at - 1].isalnum():  # a capital inside a word: ``useSteps``
            first = at - 1
            while first and text[first - 1].isalnum():
                first -= 1
            if text[first:at].isascii():
                add(text[first:at] + shown.split()[0])
            continue
        if " " not in shown and shown.isalnum():  # most are of one word, and this has to be quick
            if shown.casefold() not in _NO_NAMES:
                add(shown, sure=not shown[1:].islower() or not _begins_a_sentence(text, at))
            continue
        whole = shown.split()
        words = _without_first(whole)
        begins = len(words) == len(whole) and _begins_a_sentence(text, at)
        add(" ".join(words), sure=not begins or len(words) > 1 or not words[0][1:].islower())
        if begins:  # "Yesterday Maria": it may be the start of the sentence and then a name
            add(" ".join(_without_first(words[1:])))
    return found


def _without_first(words: List[str]) -> List[str]:
    """``words`` without those in front that are no part of a name: "The University of Vienna"."""
    first = next((at for at, word in enumerate(words) if word.casefold() not in _NO_NAMES), len(words))
    return words[first:]


def _begins_a_sentence(text: str, at: int) -> bool:
    before = text[max(0, at - 4):at].rstrip(_OPENS)
    return not before or before[-1] in _ENDS
