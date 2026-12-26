"""What stands in for the parts of a pipeline that somebody else writes.

With these any package of ``src/pipelines`` and ``src/evaluation`` can be written and tested by itself: a small set of
passages, a desk that answers from a list, vectors without a model, and :func:`put_in_place`, which puts one of them, or
a function of the test's own, where the code looks for the real part (``src/pipelines/registry.py``).

    def test_a_poor_search_is_done_again():
        desk = ListDesk("How long is the lease?")
        found = look_again.find(asked("lease?", desk=desk), straight_over(SET))
        assert desk.purposes == ["steps"]

The vectors are made from the words of a text: two that share words are alike, and the same text always has the same
vector. That is enough to tell a right ranking from a wrong one, and says nothing about a real model.
"""

from __future__ import annotations

import hashlib
import importlib
import json
import re
import sys
from collections import Counter
from types import ModuleType
from typing import Any, Dict, FrozenSet, Iterator, List, Literal, Mapping, Optional, Sequence, Tuple, Union

import numpy as np
import pytest

from src.bm25_retriever import BM25Retriever
from src.hybrid_retriever import HybridRetriever
from src.pipelines.contracts import (
    MEANING,
    WORDS,
    Asked,
    Enough,
    Found,
    Hit,
    NotNow,
    PassageSet,
    Purpose,
    Reply,
    Sending,
    Straight,
    ink,
)
from src.pipelines.registry import load
from src.pipelines.spec import Pipeline

NUMBERS = 384  # as many as the real models give

_WORD = re.compile(r"\w+")


# --------------------------------------------------------------------------- #
# Vectors without a model
# --------------------------------------------------------------------------- #


class WordVectors:
    """A ``contracts.Vectorise``. Each word points in a direction of its own, and a text in that of its words together."""

    numbers = NUMBERS

    def __init__(self, model: str = "all-MiniLM-L6-v2") -> None:
        self.model = model
        self.made: List[str] = []  # every text it was given, to count what was made anew

    def __call__(self, texts: Sequence[str], *, of: Literal["passage", "question"] = "passage") -> np.ndarray:
        self.made += texts
        rows = np.zeros((len(texts), self.numbers), dtype=np.float32)
        for row, text in zip(rows, texts):
            for word in _WORD.findall(text.lower()) or [text]:
                row += _direction(word, self.numbers)
            row /= np.linalg.norm(row)
        return rows


def _direction(word: str, numbers: int) -> np.ndarray:
    seed = int.from_bytes(hashlib.sha256(word.encode("utf-8")).digest()[:8], "big")
    return np.random.default_rng(seed).standard_normal(numbers).astype(np.float32)


class CountedWords:
    """A ``contracts.WordIndex``: BM25 worked out anew from the texts each time, over the rows of the mask alone."""

    def __init__(self, texts: Sequence[str]) -> None:
        self._words = [Counter(_WORD.findall(text.lower())) for text in texts]

    def scores(self, question: str, rows: np.ndarray, k1: float, b: float) -> np.ndarray:
        scores = np.zeros(len(self._words))
        searched = [int(row) for row in np.flatnonzero(rows)]
        if not searched:
            return scores
        long = {row: sum(self._words[row].values()) for row in searched}
        usual = sum(long.values()) / len(searched) or 1.0
        for word in dict.fromkeys(_WORD.findall(question.lower())):  # in their order, so that the sum is the same each time
            holding = [row for row in searched if word in self._words[row]]
            rare = np.log(1 + (len(searched) - len(holding) + 0.5) / (len(holding) + 0.5))
            for row in holding:
                times = self._words[row][word]
                scores[row] += rare * times * (k1 + 1) / (times + k1 * (1 - b + b * long[row] / usual))
        return scores


# --------------------------------------------------------------------------- #
# A small set of passages
# --------------------------------------------------------------------------- #

LEASE, NOTES, SHARED = "doc_lease", "doc_notes", "doc_shared"
#: Three files. ``ann`` may read the first two and the shared one, ``bob`` only the shared one: see :data:`MAY_READ`.
FILES: Dict[str, Dict[str, Any]] = {
    LEASE: {"name": "lease.pdf", "kind": "pdf", "added_at": 1_700_000_000, "labels": ("contract",), "passages": [
        (1, ("The lease",), "The lease begins on 1 March 2024 and runs for two years."),
        (1, ("The lease", "Rent"), "The rent is 900 euros and is due on the first day of each month."),
        (2, ("The lease", "Repairs"), "Repairs up to 100 euros are paid by the tenant, all others by the landlord."),
        (2, ("The lease", "Pets"), "Cats are allowed. Dogs need the consent of Maria Keller."),
    ]},
    NOTES: {"name": "notes.md", "kind": "markdown", "added_at": 1_710_000_000, "labels": (), "passages": [
        (None, ("Monday",), "Maria Keller called about the dog and said yes."),
        (None, ("Tuesday",), "The boiler was repaired for 340 euros in 2025."),
        (None, ("Tuesday",), "The rent is 900 euros and is due on the first day of each month."),  # word for word as in the lease
    ]},
    SHARED: {"name": "house-rules.txt", "kind": "text", "added_at": 1_600_000_000, "labels": ("rules",), "passages": [
        (None, (), "Quiet hours are from ten in the evening to seven in the morning."),
        (None, (), "The laundry room is open on weekdays."),
    ]},
}
MAY_READ: Dict[str, FrozenSet[str]] = {"ann": frozenset(FILES), "bob": frozenset({SHARED})}


def set_of(files: Mapping[str, Mapping[str, Any]] = FILES, *, larges: bool = False, model: str = "all-MiniLM-L6-v2") -> PassageSet:
    """A set of the passages in ``files``. With ``larges`` two neighbours each come from one large piece."""
    texts: List[str] = []
    places: List[Tuple[int, int]] = []
    documents: List[str] = []
    pages: List[Optional[int]] = []
    headings: List[Tuple[str, ...]] = []
    facts: List[Dict[str, Any]] = []
    large_texts: List[str] = []
    large_of: List[int] = []
    for doc_id, file in files.items():
        start = 0
        for index, (page, under, text) in enumerate(file["passages"]):
            end = start + len(ink(text))
            texts.append(text)
            places.append((start, end))
            documents.append(doc_id)
            pages.append(page)
            headings.append(under)
            facts.append({
                "name": file["name"], "kind": file["kind"], "added_at": file["added_at"], "labels": file["labels"], "index": index,
                "years": tuple(int(year) for year in re.findall(r"\b(?:19|20)\d\d\b", text)), "chunk_id": f"{doc_id}:{index}:0",
            })
            if larges and index % 2 == 0:
                large_texts.append(text)
            elif larges:
                large_texts[-1] += " " + text
            large_of.append(len(large_texts) - 1 if larges else -1)
            start = end
    return PassageSet(
        texts=texts, vectors=WordVectors(model)(texts), places=np.array(places).reshape(-1, 2), documents=np.array(documents, dtype=object),
        pages=pages, headings=headings, facts=facts, larges=large_texts, large_of=np.array(large_of, dtype=int),
        words=CountedWords(texts), model=model,
    )


SET = set_of()


# --------------------------------------------------------------------------- #
# A desk that answers from a list
# --------------------------------------------------------------------------- #


class ListDesk:
    """A ``contracts.Spending``, and so a ``Desk``. It gives the replies it was made with, one after the other: a text, a
    dictionary for a reply that fits its form, or an exception to raise. When they are used up it raises ``Enough``.
    ``wait_s``: how long a question is told to wait for its turn, before each wait."""

    def __init__(self, *replies: Union[str, Dict[str, Any], Exception], left: Optional[int] = None, wait_s: Sequence[int] = ()) -> None:
        self.replies = list(replies)
        self.asked: List[Dict[str, Any]] = []  # what each call was given
        self.told_of: List[Tuple[str, str]] = []  # ("turn", "answer"), ("noted", "answer"), ...
        self.gave: List[str] = []  # what the calls that got a reply were for
        self.reads: List[Tuple[str, int]] = []  # how much each turn was said to read, in characters
        self._left, self._wait_s = left, wait_s

    @property
    def purposes(self) -> List[str]:
        return [call["purpose"] for call in self.asked]

    def ask(
        self, purpose: Purpose, system: str, user: str, *, form: Optional[Mapping[str, Any]] = None,
        max_tokens: int = 512, temperature: float = 0.2,
    ) -> Reply:
        self.asked.append({"purpose": purpose, "system": system, "user": user, "form": form, "max_tokens": max_tokens,
                           "temperature": temperature})
        if not self.replies:
            raise Enough()
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        self.gave.append(purpose)
        text = reply if isinstance(reply, str) else json.dumps(reply)
        fits = reply if form is not None and isinstance(reply, dict) else None
        return Reply(text, fits, read=len(user) // 4, wrote=len(text) // 4, model="a-stand-in")

    def left(self, purpose: Purpose) -> Optional[int]:
        return self._left

    def counted(self, purpose: Purpose) -> int:
        return self.gave.count(purpose)

    def waits(self, purpose: Purpose, reads: int = 0) -> Iterator[int]:
        yield from self._wait_s
        self.turn(purpose, reads)

    def turn(self, purpose: Purpose, reads: int = 0) -> None:
        self.told_of.append(("turn", purpose))
        self.reads.append((purpose, reads))
        if self._left == 0:
            raise NotNow(60, "The chat model is used up for now.")

    def noted(self, purpose: Purpose, llm: Any, note: Any) -> None:
        self.told_of.append(("noted", purpose))

    def told(self, stages: Mapping[str, float], *, exact: bool) -> Dict[str, Any]:
        calls = [{"for": purpose, "model": "a-stand-in", "read": 100, "wrote": 10} for what, purpose in self.told_of if what == "noted"]
        return {
            "calls": calls, "read": 100 * len(calls), "wrote": 10 * len(calls), "cost": None, "left_today": self._left, "under_way": 0,
            "stages": [{"stage": stage, "ms": ms if exact else 50 * -(-ms // 50)} for stage, ms in stages.items()],
        }


# --------------------------------------------------------------------------- #
# The library's own search, with equals in the order of the library
# --------------------------------------------------------------------------- #
#
# Which of several passages with the same score comes first it leaves to the processor: ``bm25s`` picks the best with an unstable
# sort, and equal vectors come out of a product in single precision with unlike last digits. A pipeline settles that
# (src/pipelines/searching/look.py). A test that holds the two together puts these in the place of the library's.

_found_by_words, _found_nearest = BM25Retriever.search, HybridRetriever.nearest


def words_in_order(self: Any, query: str, k: int = 5, doc_ids: Any = None) -> List[Dict[str, Any]]:
    """In the place of ``BM25Retriever.search``."""
    found = _found_by_words(self, query, k=len(self.corpus), doc_ids=doc_ids)
    row = {chunk_id: n for n, chunk_id in enumerate(self._chunk_ids)}
    best = sorted(found, key=lambda hit: (-hit["score"], row[hit["chunk_id"]]))[:k]
    return [{**hit, "rank": rank} for rank, hit in enumerate(best, 1)]


def nearest_in_order(self: Any, embedding: Any, n_results: int, doc_ids: Any = None) -> Any:
    """In the place of ``HybridRetriever.nearest``."""
    found, asked_store = _found_nearest(self, embedding, len(self.bm25.corpus), doc_ids)
    if not found["ids"]:
        return found, asked_store
    row = {chunk_id: n for n, chunk_id in enumerate(self.bm25._chunk_ids)}
    vectors = np.asarray(self.vector_store.get_embeddings(found["ids"]), dtype=np.float64)
    near = (vectors @ np.asarray(embedding, dtype=np.float64)).astype(np.float32).tolist()
    order = sorted(range(len(near)), key=lambda at: (-near[at], row[found["ids"][at]]))[:n_results]
    return {name: [column[at] for at in order] for name, column in found.items()}, asked_store


# --------------------------------------------------------------------------- #
# A question on its way
# --------------------------------------------------------------------------- #


def asked(
    question: str, *, pipeline: Pipeline = Pipeline(), passages: PassageSet = SET, who: str = "ann", desk: Optional[ListDesk] = None,
    hosted: bool = False,
) -> Asked:
    """A question as a mode gets it."""
    return Asked(
        question=question, pipeline=pipeline, passages=passages, rows=passages.rows(MAY_READ[who], pipeline.searching.only),
        vectorise=WordVectors(passages.model), desk=desk or ListDesk(), hosted=hosted,
    )


def straight_over(passages: PassageSet, who: str = "ann", count: int = 3) -> Straight:
    """A straight search for a mode to call: by meaning alone. ``straight.questions`` is what it was asked."""

    class _Straight:
        def __init__(self) -> None:
            self.questions: List[str] = []

        def __call__(self, question: str, rows: Optional[np.ndarray] = None) -> Found:
            self.questions.append(question)
            mask = passages.rows(MAY_READ[who])
            hits = by_meaning(passages, question, mask if rows is None else mask & rows)[:count]
            return Found(hits, [sending(passages, hit.row) for hit in hits])

    return _Straight()


def by_meaning(passages: PassageSet, question: str, rows: np.ndarray) -> List[Hit]:
    alike = passages.vectors @ WordVectors(passages.model)([question])[0]
    best = [int(row) for row in np.argsort(-alike, kind="stable") if rows[row]]
    return [Hit(row, float(alike[row]), {MEANING: rank}) for rank, row in enumerate(best, 1)]


def by_words(passages: PassageSet, question: str, rows: np.ndarray, k1: float = 1.5, b: float = 0.75) -> List[Hit]:
    scores = passages.words.scores(question, rows, k1, b)
    best = [int(row) for row in np.argsort(-scores, kind="stable") if scores[row] > 0]
    return [Hit(row, float(scores[row]), {WORDS: rank}) for rank, row in enumerate(best, 1)]


def sending(passages: PassageSet, row: int) -> Sending:
    start, end = (int(place) for place in passages.places[row])
    return Sending(row, passages.texts[row], (row,), start, end)


# --------------------------------------------------------------------------- #
# Putting something where the code looks for it
# --------------------------------------------------------------------------- #


def put_in_place(monkeypatch: pytest.MonkeyPatch, path: str, part: Any) -> None:
    """Have ``path`` ("src.pipelines.sources:segments_of", or ``registry.SEGMENTS_OF.path``) name ``part`` for one test,
    whether or not its file is there yet."""
    module, _, name = path.partition(":")
    if load(f"{module}:__name__") is None:
        holder = ModuleType(module)
        monkeypatch.setitem(sys.modules, module, holder)
    monkeypatch.setattr(importlib.import_module(module), name, part, raising=False)
