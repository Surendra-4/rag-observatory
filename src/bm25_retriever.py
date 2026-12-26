"""
Sparse keyword retrieval using BM25.

The corpus is a list of strings, or of dicts with ``"text"`` and optional
``"chunk_id"`` / ``"metadata"``. Text is NFC-normalized before tokenization.
``use_stemmer=False`` (multilingual profiles) drops the Snowball stemmer and
English stopwords, so no English morphology is applied to other languages.

A search limited to some documents is scored by an index of only their chunks.
BM25 scores depend on word statistics of the whole index, so scoring with the
library-wide index would let anyone tell, from how their own passages rank,
whether a word occurs in files they cannot read.
"""

from __future__ import annotations

import threading
import time
import unicodedata
from collections import OrderedDict
from typing import Any, Collection, Dict, FrozenSet, List, NamedTuple, Optional, Sequence, Tuple, Union

import bm25s
import Stemmer

from src.config import get_settings
from src.logging_setup import get_logger
from src.ranking import best_first

logger = get_logger(__name__)

CorpusEntry = Union[str, Dict[str, Any]]

# Scope indexes a retriever keeps; the least recently used goes first. One
# covering 1,000 chunks takes about 20 ms to build and under 1 MB to keep.
SCOPE_CACHE_SIZE = 32


def _nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


class _Scope(NamedTuple):
    """An index over some chunks, and the corpus row of each of its rows."""

    index: bm25s.BM25
    rows: Sequence[int]


def _indexed(ids: List[List[int]], vocab: Dict[str, int], rows: Sequence[int]) -> Optional[_Scope]:
    """Index the chunks at ``rows`` by the words in each. ``None`` when there is no
    word in any (only stopwords, say, or emoji): nothing can match, and bm25s
    cannot index that."""
    if not vocab:
        return None
    index = bm25s.BM25()
    index.index(bm25s.tokenization.Tokenized(ids=ids, vocab=vocab), show_progress=False)
    return _Scope(index, rows)


class BM25Retriever:
    def __init__(
        self,
        corpus: Sequence[CorpusEntry],
        language: Optional[str] = None,
        use_stemmer: Optional[bool] = None,
        before: Optional["BM25Retriever"] = None,
    ):
        """``before`` is the retriever of the library as it was before a change. The words
        of the passages it has too are taken from it; the result is the same."""
        cfg = get_settings().bm25
        self.language = language or cfg.language
        self.use_stemmer = cfg.use_stemmer if use_stemmer is None else use_stemmer

        texts: List[str] = []
        chunk_ids: List[Optional[str]] = []
        metadatas: List[Optional[Dict[str, Any]]] = []

        for entry in corpus:
            if isinstance(entry, str):
                texts.append(entry)
                chunk_ids.append(None)
                metadatas.append(None)
            elif isinstance(entry, dict):
                if "text" not in entry:
                    raise ValueError("Corpus dict entries must include a 'text' key")
                texts.append(entry["text"])
                chunk_ids.append(entry.get("chunk_id"))
                metadatas.append(entry.get("metadata"))
            else:
                raise TypeError(f"Unsupported corpus entry type: {type(entry).__name__}")

        if not texts:
            raise ValueError("BM25 needs at least one document to index.")

        logger.debug(
            "Initializing BM25Retriever lang=%s use_stemmer=%s docs=%d",
            self.language, self.use_stemmer, len(texts),
        )

        self.stemmer = Stemmer.Stemmer(self.language) if self.use_stemmer else None

        # Kept so an index over any subset of chunks needs no second tokenization.
        # The word list is read before index() adds its empty token to the vocab.
        self._token_ids, vocab = self._words_of(texts, chunk_ids, before)
        self._words: List[str] = [""] * len(vocab)
        for word, token_id in vocab.items():
            self._words[token_id] = word
        self._everything = _indexed(self._token_ids, vocab, range(len(texts)))

        self.corpus: List[str] = texts
        self._chunk_ids: List[Optional[str]] = chunk_ids
        self._metadatas: List[Optional[Dict[str, Any]]] = metadatas

        # Corpus rows of each document, in corpus order.
        self._rows_by_doc: Dict[str, List[int]] = {}
        for row, meta in enumerate(metadatas):
            doc_id = (meta or {}).get("document_id")
            if doc_id is not None:
                self._rows_by_doc.setdefault(doc_id, []).append(row)
        self._every_chunk_has_a_document = sum(map(len, self._rows_by_doc.values())) == len(texts)

        # The pipeline builds a new retriever whenever the corpus changes, so
        # cached scopes can never go stale. Requests arrive on a thread pool:
        # one lock guards the cache, another lets one build run at a time.
        self._scope_cache: "OrderedDict[FrozenSet[str], Optional[_Scope]]" = OrderedDict()
        self._scope_cache_size = SCOPE_CACHE_SIZE
        self._cache_lock = threading.Lock()
        self._build_lock = threading.Lock()

    def _words_of(
        self, texts: List[str], chunk_ids: List[Optional[str]], before: Optional["BM25Retriever"],
    ) -> Tuple[List[List[int]], Dict[str, int]]:
        """The words of each text, as numbers, and the number of each word.

        Finding them is more than half of the work, and a change of the library leaves
        nearly every passage as it was. A word that is in none of these texts gets no
        number: nothing may show that another passage had it.
        """
        ids: List[List[int]] = [[]] * len(texts)
        vocab: Dict[str, int] = {}
        new = list(range(len(texts)))
        if before is not None and (before.language, before.use_stemmer) == (self.language, self.use_stemmer):
            rows = {chunk_id: row for row, chunk_id in enumerate(before._chunk_ids) if chunk_id is not None}
            numbers: Dict[int, int] = {}  # the number of a word in ``before`` -> the one it gets here
            new = []
            for row, (text, chunk_id) in enumerate(zip(texts, chunk_ids)):
                was = None if chunk_id is None else rows.get(chunk_id)
                if was is None or before.corpus[was] != text:
                    new.append(row)
                else:
                    ids[row] = [numbers.setdefault(word, len(numbers)) for word in before._token_ids[was]]
            vocab = {before._words[was]: number for was, number in numbers.items()}
        if new:  # normalized to be indexed; the original is kept for display
            tokens = self._tokenize([_nfc(texts[row]) for row in new])
            here = {number: vocab.setdefault(word, len(vocab)) for word, number in tokens.vocab.items()}
            for row, words in zip(new, tokens.ids):
                ids[row] = [here[word] for word in words]
        return ids, vocab

    def _tokenize(self, text_or_texts, return_ids: bool = True):
        if self.use_stemmer:
            return bm25s.tokenize(text_or_texts, stemmer=self.stemmer, show_progress=False, return_ids=return_ids)
        return bm25s.tokenize(
            text_or_texts, stemmer=None, stopwords=None, show_progress=False, return_ids=return_ids
        )

    def search(self, query: str, k: int = 5, doc_ids: Optional[Collection[str]] = None) -> List[Dict[str, Any]]:
        """
        Retrieve top-k matches.

        Each result dict includes ``text``, ``score``, ``rank``,
        ``chunk_id`` (or None) and ``metadata`` (or None).

        ``doc_ids`` keeps only chunks of those documents and scores them with
        an index of just those chunks: ranks and scores are exactly what a
        corpus of only those documents gives, and nothing about other chunks
        shows through. ``None`` searches the whole corpus. Of chunks with the same
        score the one that comes first in the corpus comes first.
        """
        scope = self._everything if doc_ids is None else self._scope(doc_ids)
        if scope is None or k <= 0:
            return []
        words = self._tokenize(_nfc(query), return_ids=False)[0]
        if not words:
            return []
        # What ``retrieve`` does, but for the choice of the best: that is ours, so that ties keep corpus order.
        scores = scope.index.get_scores(words)
        results: List[Dict[str, Any]] = []
        for i in best_first(scores, k).tolist():
            score = float(scores[i])
            if score <= 0:
                break
            idx = scope.rows[i]
            results.append(
                {
                    "text": self.corpus[idx],
                    "score": score,
                    "rank": len(results) + 1,
                    "chunk_id": self._chunk_ids[idx],
                    "metadata": self._metadatas[idx],
                }
            )
        return results

    def _scope(self, doc_ids: Collection[str]) -> Optional[_Scope]:
        """The index for these documents, or None when they hold nothing to match."""
        # Ids with no chunks here change nothing, so they do not make another scope.
        key = frozenset(d for d in doc_ids if d in self._rows_by_doc)
        if not key:
            return None
        if self._every_chunk_has_a_document and len(key) == len(self._rows_by_doc):
            return self._everything  # every chunk: the whole-corpus index is that index

        with self._cache_lock:
            if key in self._scope_cache:
                self._scope_cache.move_to_end(key)
                return self._scope_cache[key]
        # Builds are CPU-bound Python, so running two at once gains nothing;
        # one at a time also means two requests for a new scope build it once.
        # Searches of cached scopes only take the cache lock and never wait here.
        with self._build_lock:
            with self._cache_lock:
                if key in self._scope_cache:
                    self._scope_cache.move_to_end(key)
                    return self._scope_cache[key]
            scope = self._build_scope(key)
            with self._cache_lock:
                self._scope_cache[key] = scope
                while len(self._scope_cache) > self._scope_cache_size:
                    self._scope_cache.popitem(last=False)
        return scope

    def _build_scope(self, key: FrozenSet[str]) -> Optional[_Scope]:
        """Index only the chunks of these documents, from the kept tokens."""
        t0 = time.perf_counter()
        # Corpus order, so ties break as in a corpus of only these chunks.
        rows = sorted(row for doc_id in key for row in self._rows_by_doc[doc_id])
        # Number the words these chunks use from 0. The index needs dense ids,
        # and a word found only in other chunks must not exist in it at all.
        local: Dict[int, int] = {}
        ids = [[local.setdefault(t, len(local)) for t in self._token_ids[row]] for row in rows]
        scope = _indexed(ids, {self._words[t]: i for t, i in local.items()}, rows)
        logger.debug(
            "BM25 scope index: documents=%d chunks=%d words=%d built in %.1f ms",
            len(key), len(rows), len(local), (time.perf_counter() - t0) * 1000,
        )
        return scope
