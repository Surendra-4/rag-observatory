"""
Looking for passages by the words of a question, and by its meaning.

Both take the searched rows out of the set first and work on those alone, so that nothing about the other passages,
not even a rounding, shows in the places and scores of these.

**Equal scores have one order: that of the set.** So a question finds the same passages in the same order on every
processor, and a short list is the beginning of a longer one. The library's own search sorts equals in this way too, but
two things there still hang on the processor: ``bm25s`` picks the best words with an unstable sort, and a product of
vectors in single precision gives one and the same vector another last digit by where it stands (:func:`likeness`).
"""

from __future__ import annotations

import math
import unicodedata
from itertools import chain
from typing import List, Sequence

import bm25s
import numpy as np
import Stemmer

from src.config import get_settings
from src.pipelines.contracts import MEANING, WORDS, Hit, PassageSet
from src.pipelines.spec import Searching


class Words:
    """A ``contracts.WordIndex``: BM25 over the texts of a set, in the order of its rows.

    It keeps how often each word stands in each passage, and no scores. Those hang on which passages are searched
    (how many hold the word, how long they are) and on ``k1`` and ``b``, so they are worked out for each question. The
    words, the formula and its rounding are those of :class:`src.bm25_retriever.BM25Retriever`, and so are the scores,
    to the last bit.
    """

    def __init__(self, texts: Sequence[str]) -> None:
        settings = get_settings().bm25
        self._stemmer = Stemmer.Stemmer(settings.language) if settings.use_stemmer else None
        words = self._words_of(texts)
        self._number = words.vocab
        self._long = np.array([len(numbers) for numbers in words.ids], dtype=np.int64)  # in words
        # For each word the rows that hold it and how often each does, one word after the other: those of word ``n``
        # stand from ``_starts[n]`` up to ``_starts[n + 1]``.
        row_of = np.repeat(np.arange(len(texts)), self._long)
        word_of = np.fromiter(chain.from_iterable(words.ids), dtype=np.int64, count=len(row_of))
        pairs, times = np.unique(word_of * len(texts) + row_of, return_counts=True)
        self._rows = pairs % max(1, len(texts))
        self._times = times.astype(np.float32)
        self._starts = np.searchsorted(pairs, np.arange(len(self._number) + 1) * len(texts))

    def _words_of(self, texts: Sequence[str]) -> bm25s.tokenization.Tokenized:
        """As ``BM25Retriever`` reads them: without a stemmer there are no English words to skip either."""
        skipped = "english" if self._stemmer else None
        normal = [unicodedata.normalize("NFC", text) for text in texts]
        return bm25s.tokenize(normal, stopwords=skipped, stemmer=self._stemmer, show_progress=False)

    def scores(self, question: str, rows: np.ndarray, k1: float, b: float) -> np.ndarray:
        scores = np.zeros(len(self._long), dtype=np.float32)
        searched = self._long[rows]
        if not searched.any():
            return scores
        usual = searched.mean()
        asked = self._words_of([question])
        name = {number: word for word, number in asked.vocab.items()}
        for word in asked.ids[0]:  # one that is asked twice counts twice
            number = self._number.get(name[word])
            if number is None:
                continue
            here = slice(self._starts[number], self._starts[number + 1])
            may = rows[self._rows[here]]
            holding, times = self._rows[here][may], self._times[here][may]
            rare = np.float32(math.log(1 + (len(searched) - len(holding) + 0.5) / (len(holding) + 0.5)))
            length = (k1 * ((1 - b) + b * self._long[holding] / usual)).astype(np.float32)
            scores[holding] += rare * (times / (length + times))
        return scores


def likeness(vectors: np.ndarray, others: np.ndarray) -> np.ndarray:
    """The cosine of each of ``vectors`` with ``others``, one or several. It is worked out with twice the digits and then rounded. A
    product in single precision adds up in another order by the place of a row, the processor and the number of threads: of
    the same text in two files one would then be nearer than the other, and not the same one everywhere."""
    exact = np.asarray(vectors, dtype=np.float64) @ np.asarray(others, dtype=np.float64)
    return exact.astype(np.float32)


def _best(scores: np.ndarray, most: int) -> np.ndarray:
    """Where the highest scores are, the best first, and of equals the one that stands first."""
    return np.argsort(-scores, kind="stable")[:most]


def words(passages: PassageSet, question: str, vector: np.ndarray, rows: np.ndarray, searching: Searching) -> List[Hit]:
    """The passages that share words with the question, rare words counting more. One that shares none is not found."""
    searched = np.flatnonzero(rows)
    if not len(searched):
        return []
    scores = passages.words.scores(question, rows, searching.k1, searching.b)[searched]
    best = [at for at in _best(scores, searching.shortlist) if scores[at] > 0]
    return [Hit(int(searched[at]), float(scores[at]), {WORDS: place}) for place, at in enumerate(best, 1)]


def meaning(passages: PassageSet, question: str, vector: np.ndarray, rows: np.ndarray, searching: Searching) -> List[Hit]:
    """The passages whose vectors are nearest to that of the question. There are always some, even where nothing fits.
    The score is the cosine."""
    searched = np.flatnonzero(rows)
    if not len(searched):
        return []
    alike = likeness(passages.vectors[searched], vector)
    return [Hit(int(searched[at]), float(alike[at]), {MEANING: place}) for place, at in enumerate(_best(alike, searching.shortlist), 1)]
