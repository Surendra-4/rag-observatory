"""
Passages that say the same (*de-duplication*): all but the first of them are left out of a search.

:func:`exact` goes by the words, whatever the spaces between them. :func:`near` compares the groups of three words that follow
each other: how many two passages have in common, of all that are in either (*Jaccard*). In a passage of 80 words one
changed word takes that to 93 per cent, and two take it to 86.

**Two passages with other numbers in them are never near copies.** "The rent is 900 euros" and "The rent is 950 euros" share most of
their words, and leaving one out would hide the very thing that somebody asks for.

Only passages that the asker may search are compared (the mask), so nobody can tell from a passage that is missing that
somebody else has it too.
"""

from __future__ import annotations

import re
import threading
import unicodedata
import weakref
from collections import Counter, OrderedDict
from typing import Any, Callable, Dict, FrozenSet, Iterable, List, NamedTuple, Optional, Sequence, Tuple

import numpy as np

from src.identity import normalize_text
from src.pipelines.contracts import PassageSet

#: How many words in a row are one group.
GROUP = 3
# The scripts that put no spaces between words: there each character is taken by itself.
_NO_SPACES = r"\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003ffff"
_WORD, _IN_SUCH_A_SCRIPT = re.compile(r"\w+"), re.compile(f"[{_NO_SPACES}]")
_WORD_OR_CHARACTER = re.compile(rf"[{_NO_SPACES}]|[^\W{_NO_SPACES}]+")
_NUMBER = re.compile(r"\d+")


class Alike(NamedTuple):
    """Two passages, by their places in the list that was compared, and how alike they are, from 0 to 1."""

    first: int
    other: int
    share: float


class _Said(NamedTuple):
    """What a passage is compared by."""

    groups: FrozenSet[int]
    numbers: Tuple[str, ...]


def exact(passages: PassageSet, rows: np.ndarray, per_cent: int = 100) -> np.ndarray:
    """``contracts.WithoutCopies``: of the passages in ``rows`` with the very same words only the first is left."""
    def without() -> List[int]:
        searched = np.flatnonzero(rows)
        return [int(searched[pair.other]) for pair in same([passages.texts[row] for row in searched])]

    return _less(rows, _remembered(passages, "exact", rows, without))


def near(passages: PassageSet, rows: np.ndarray, per_cent: int) -> np.ndarray:
    """``contracts.WithoutCopies``: a passage is left out if one before it that stays is alike from ``per_cent`` on."""
    def without() -> List[int]:
        searched = np.flatnonzero(rows)
        return [int(searched[pair.other]) for pair in alike([passages.texts[row] for row in searched], per_cent / 100)]

    return _less(rows, _remembered(passages, f"near {per_cent}", rows, without))


def _less(rows: np.ndarray, without: Sequence[int]) -> np.ndarray:
    left = np.array(rows, dtype=bool)
    left[list(without)] = False
    return left


def same(texts: Iterable[str]) -> List[Alike]:
    """Each text that has the same words as one before it, with the first that has them."""
    first: Dict[str, int] = {}
    pairs = []
    for n, text in enumerate(texts):
        one = first.setdefault(normalize_text(text), n)
        if one != n:
            pairs.append(Alike(one, n, 1.0))
    return pairs


def alike(texts: Iterable[str], share: float) -> List[Alike]:
    """Each text that is alike to one before it from ``share`` on, with the one of those that it is most like. Only
    texts that are no copy themselves are compared with, so of three that say the same the first stands for all.

    Two sets of groups that have so much in common share at least one of the rarest groups of either, so each is looked
    up by those alone and not compared with every other."""
    said = [_said(text) for text in texts]
    often = Counter(group for one in said for group in one.groups)
    by_group: Dict[int, List[int]] = {}
    pairs = []
    for n, one in enumerate(said):
        rarest = sorted(one.groups, key=lambda group: (often[group], group))
        rarest = rarest[:len(rarest) - _least(share, len(rarest)) + 1]
        best: Optional[Alike] = None
        for other in sorted({m for group in rarest for m in by_group.get(group, ())}):
            if said[other].numbers == one.numbers:
                common = len(said[other].groups & one.groups)
                much = common / (len(said[other].groups) + len(one.groups) - common)
                if much >= share and (best is None or much > best.share):
                    best = Alike(other, n, much)
        if best is not None:
            pairs.append(best)
            continue
        for group in rarest:
            by_group.setdefault(group, []).append(n)
    return pairs


def _least(share: float, groups: int) -> int:
    """How many of its groups a set must have in common with another to be alike to it."""
    return max(int(np.ceil(share * groups - 1e-9)), 1)


def _said(text: str) -> _Said:
    text = unicodedata.normalize("NFC", text).casefold()
    words = (_WORD_OR_CHARACTER if _IN_SUCH_A_SCRIPT.search(text) else _WORD).findall(text)
    groups = zip(*(words[n:] for n in range(GROUP))) if len(words) >= GROUP else [tuple(words)]
    return _Said(frozenset(map(hash, groups)), tuple(sorted(_NUMBER.findall(text))))


# --------------------------------------------------------------------------- #
# Not worked out again for every question
# --------------------------------------------------------------------------- #

#: For so many masks of one set it is remembered what was left out.
REMEMBERED = 32

_known: Dict[int, "OrderedDict[Tuple[str, bytes], List[int]]"] = {}
_lock = threading.Lock()


def _remembered(passages: PassageSet, how: str, rows: np.ndarray, work_out: Callable[[], List[int]]) -> List[int]:
    """What ``work_out`` gives for this set and mask. A set never changes, so it holds as long as the set lives, and goes with it."""
    key, mask = id(passages), (how, np.packbits(np.asarray(rows, dtype=bool)).tobytes())
    with _lock:
        if key not in _known:
            _known[key] = OrderedDict()
            weakref.finalize(passages, _known.pop, key, None)
        known = _known[key]
        if mask in known:
            known.move_to_end(mask)
            return known[mask]
    found = work_out()
    with _lock:
        known[mask] = found
        while len(known) > REMEMBERED:
            known.popitem(last=False)
    return found


# --------------------------------------------------------------------------- #
# For the page that shows them
# --------------------------------------------------------------------------- #


def in_the_files(library: Any, viewer: Optional[str], per_cent: int) -> List[Tuple[Dict[str, Any], Dict[str, Any], float]]:
    """The passages of the library that ``viewer`` may read and that say the same as one before them, each behind that one
    and with how alike the two are; the most alike first, and of equals those whose files come first in the library. From 100
    per cent on only those with the very same words.

    "Before" goes by where the files stand in the library, which is the order they were added in (as in ``sets.files_of``).
    The time of adding does not tell it: that is in whole seconds, and of two files of one second the one that comes first
    decides which passage stands for the others, and so which pairs there are."""
    now = library._library  # once: what may be read is judged from what is read
    readable = now.readable(viewer)
    documents = [doc_id for doc_id in now.documents if readable is None or doc_id in readable]
    documents.sort(key=lambda doc_id: now._rows[doc_id][0])
    passages = [passage for doc_id in documents for passage in now.passages_of(doc_id)]
    texts = [passage["text"] for passage in passages]
    pairs = same(texts) if per_cent >= 100 else alike(texts, per_cent / 100)
    pairs.sort(key=lambda pair: (-pair.share, pair.first, pair.other))
    return [(passages[first], passages[other], share) for first, other, share in pairs]
