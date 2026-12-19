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
from typing import Any, Collection, Dict, FrozenSet, List, NamedTuple, Optional, Sequence, Union

import bm25s
import Stemmer

from src.config import get_settings
from src.logging_setup import get_logger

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


class BM25Retriever:
    def __init__(
        self,
        corpus: Sequence[CorpusEntry],
        language: Optional[str] = None,
        use_stemmer: Optional[bool] = None,
    ):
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

        # Index normalized text; keep the original for display.
        normalized = [_nfc(t) for t in texts]
        tokens = self._tokenize(normalized)
        # Kept so an index over any subset of chunks needs no second tokenization.
        # The word list is read before index() adds its empty token to the vocab.
        self._token_ids: List[List[int]] = tokens.ids
        self._words: List[str] = [""] * len(tokens.vocab)
        for word, token_id in tokens.vocab.items():
            self._words[token_id] = word
        self.retriever = bm25s.BM25()
        self.retriever.index(tokens, show_progress=False)

        self.corpus: List[str] = texts
        self._chunk_ids: List[Optional[str]] = chunk_ids
        self._metadatas: List[Optional[Dict[str, Any]]] = metadatas

        # Corpus rows of each document, in corpus order.
        self._rows_by_doc: Dict[str, List[int]] = {}
        for row, meta in enumerate(metadatas):
            doc_id = (meta or {}).get("document_id")
            if doc_id is not None:
                self._rows_by_doc.setdefault(doc_id, []).append(row)
        self._everything = _Scope(self.retriever, range(len(texts)))
        self._every_chunk_has_a_document = sum(map(len, self._rows_by_doc.values())) == len(texts)

        # The pipeline builds a new retriever whenever the corpus changes, so
        # cached scopes can never go stale. Requests arrive on a thread pool:
        # one lock guards the cache, another lets one build run at a time.
        self._scope_cache: "OrderedDict[FrozenSet[str], Optional[_Scope]]" = OrderedDict()
        self._scope_cache_size = SCOPE_CACHE_SIZE
        self._cache_lock = threading.Lock()
        self._build_lock = threading.Lock()

    def _tokenize(self, text_or_texts):
        if self.use_stemmer:
            return bm25s.tokenize(text_or_texts, stemmer=self.stemmer, show_progress=False)
        return bm25s.tokenize(
            text_or_texts, stemmer=None, stopwords=None, show_progress=False
        )

    def search(self, query: str, k: int = 5, doc_ids: Optional[Collection[str]] = None) -> List[Dict[str, Any]]:
        """
        Retrieve top-k matches.

        Each result dict includes ``text``, ``score``, ``rank``,
        ``chunk_id`` (or None) and ``metadata`` (or None).

        ``doc_ids`` keeps only chunks of those documents and scores them with
        an index of just those chunks: ranks and scores are exactly what a
        corpus of only those documents gives, and nothing about other chunks
        shows through. ``None`` searches the whole corpus.
        """
        scope = self._everything if doc_ids is None else self._scope(doc_ids)
        if scope is None or k <= 0:
            return []
        qt = self._tokenize(_nfc(query))
        docs, scores = scope.index.retrieve(qt, k=min(k, len(scope.rows)), show_progress=False)
        results: List[Dict[str, Any]] = []
        for i in range(docs.shape[1]):
            score = float(scores[0, i])
            if score <= 0:
                continue
            idx = scope.rows[int(docs[0, i])]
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
        if not local:
            return None  # only stopwords: nothing can match, and bm25s cannot index it
        vocab = {self._words[t]: i for t, i in local.items()}
        index = bm25s.BM25()
        index.index(bm25s.tokenization.Tokenized(ids=ids, vocab=vocab), show_progress=False)
        logger.debug(
            "BM25 scope index: documents=%d chunks=%d words=%d built in %.1f ms",
            len(key), len(rows), len(local), (time.perf_counter() - t0) * 1000,
        )
        return _Scope(index, rows)
