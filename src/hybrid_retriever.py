"""
Hybrid retrieval: BM25 + dense vectors fused with Reciprocal Rank Fusion.

Fusion joins on the stable ``chunk_id`` when both modalities expose IDs, so
identical text in different documents keeps separate attribution. Plain-string
corpora without IDs fall back to joining on text.

A search limited to some documents scores their vectors itself, exactly,
instead of asking the store to filter its whole index: how long a member's
search takes then depends only on what that member may read, not on how much
other people have stored. See ``HybridRetriever.nearest``.
"""

from __future__ import annotations

import threading
import time
from collections import OrderedDict
from functools import cached_property
from typing import AbstractSet, Any, Callable, Collection, Dict, FrozenSet, List, NamedTuple, Optional, Tuple

import numpy as np

from src.config import get_settings
from src.logging_setup import get_logger
from src.metadata import readable_metadata
from src.ranking import DECIMALS, best_first, products
from src.rrf import rrf_with_ranks

logger = get_logger(__name__)

# Provenance keys lifted from chunk metadata to the top level of each result.
_PROVENANCE_KEYS = ("document_name", "source_path", "page_number", "chunk_index")

#: Bytes of scope vectors a retriever keeps between searches, least recently
#: used out first. A member with 1,000 passages takes 1.5 MB (384 numbers each).
SCOPE_VECTOR_BYTES = 64 * 2**20
#: How many passages of another embedding model a search of everything asks the store for
#: on top, to leave them out: with ChromaDB that takes about 75 ms. Where there are more,
#: it scores the others itself. Reading their vectors takes seconds, but only once.
PASSED_OVER_MOST = 1_000
#: Two passages that a store says are no further apart than this can have one and the same vector: a store that counts in
#: single precision can be off by a few ten-millionths.
AS_NEAR = 1e-6


class _ScopeVectors(NamedTuple):
    """The vectors of one scope's chunks, row for row with ``rows``."""

    rows: np.ndarray  # the chunks' rows in the library, in ingestion order
    matrix: np.ndarray
    squared_norms: Optional[np.ndarray]  # only for a store that measures squared L2
    nbytes: int


class HybridSearch(NamedTuple):
    """One search, with everything it looked at on the way to ``results``."""

    results: List[Dict[str, Any]]  # the first of ``fused``, as many as were asked for
    fused: List[Dict[str, Any]]  # the whole merged ranking: see ``rrf_with_ranks``
    rrf_k: int
    candidates: int  # the most passages each of the two searches could return
    embedding: np.ndarray  # the question as the vector that passages were compared with
    dense: Dict[str, List[Any]]  # what the vector search found: see ``nearest``
    asked_store: bool
    sparse: List[Dict[str, Any]]  # what BM25 found
    dense_ms: float  # includes turning the question into a vector
    sparse_ms: float
    fusion_ms: float


def _distance_space(store: Any) -> str:
    """How ``store`` reports distance: ``"ip"`` (1 - inner product), as FAISS and
    the database store do, or what a ChromaDB collection was made with: squared
    ``"l2"`` unless it says otherwise."""
    collection = getattr(store, "collection", None)
    if collection is None:
        return "ip"
    return str((getattr(collection, "metadata", None) or {}).get("hnsw:space", "l2"))


def build_result(
    text: str,
    chunk_id: Optional[str],
    metadata: Optional[Dict[str, Any]],
    *,
    score: Optional[float] = None,
    vector_rank: Optional[int] = None,
    bm25_rank: Optional[int] = None,
) -> Dict[str, Any]:
    """The one result shape every retrieval path returns."""
    meta = metadata or {}
    return {
        "text": text,
        "chunk_id": chunk_id,
        "doc_id": meta.get("document_id"),
        "hybrid_score": score,
        "rrf_score": score,
        "vector_rank": vector_rank,
        "bm25_rank": bm25_rank,
        "metadata": meta,
        **{key: meta.get(key) for key in _PROVENANCE_KEYS},
    }


class HybridRetriever:
    """Reciprocal Rank Fusion over a vector store and a BM25 index."""

    def __init__(
        self,
        embedder,
        vector_store,
        bm25_retriever,
        candidates_per_modality: Optional[int] = None,
        rrf_k: Optional[int] = None,
        chunk_ids: Optional[AbstractSet[str]] = None,
        retrieval_settings: Optional[Callable[[], Any]] = None,
        words_only: AbstractSet[str] = frozenset(),
    ):
        """``chunk_ids``, when given, are the passages this retriever was built
        for. A store on disk can take in new passages while a search runs (another
        request adding a file); those belong to a library nobody judged for this
        search, so vector hits outside ``chunk_ids`` are left out.

        ``words_only`` are documents that another embedding model made the vectors
        of. Next to the vector of a question those mean nothing, though the numbers
        would not show it: the vector search passes them over, and only their words
        are searched.

        ``candidates_per_modality`` and ``rrf_k`` fix those two for this
        retriever. Left out, they are read at each search from
        ``retrieval_settings()`` (by default the global settings), so a change
        made while the server runs takes effect without rebuilding anything.
        """
        self.embedder = embedder
        self.vector_store = vector_store
        self.bm25 = bm25_retriever
        self.chunk_ids = chunk_ids
        self.words_only = words_only
        # The ids of their passages.
        self._passed_over: FrozenSet[Optional[str]] = frozenset(
            bm25_retriever._chunk_ids[row] for doc_id in words_only for row in bm25_retriever._rows_by_doc.get(doc_id, ())
        )
        self._retrieval_settings = retrieval_settings or (lambda: get_settings().retrieval)
        self._candidates_per_modality = candidates_per_modality
        self._rrf_k = rrf_k
        self._space = _distance_space(vector_store)

        # The vectors of recent scopes. A retriever serves one library and is
        # replaced with it, so nothing kept here outlives the passages it holds.
        # Searches run on a thread pool: one lock guards the cache, and a lock
        # per scope being read lets two searches of a new scope read it once.
        self.scope_vector_bytes = SCOPE_VECTOR_BYTES
        self._scopes: "OrderedDict[FrozenSet[str], _ScopeVectors]" = OrderedDict()
        self._scope_bytes = 0
        self._reading: Dict[FrozenSet[str], threading.Lock] = {}
        self._scopes_lock = threading.Lock()

    @property
    def candidates_per_modality(self) -> int:
        fixed = self._candidates_per_modality
        return self._retrieval_settings().candidates_per_modality if fixed is None else fixed

    @candidates_per_modality.setter
    def candidates_per_modality(self, value: Optional[int]) -> None:
        self._candidates_per_modality = value

    @property
    def rrf_k(self) -> int:
        return self._retrieval_settings().rrf_k if self._rrf_k is None else self._rrf_k

    @rrf_k.setter
    def rrf_k(self, value: Optional[int]) -> None:
        self._rrf_k = value

    def nearest(
        self, embedding: Any, n_results: int, doc_ids: Optional[Collection[str]] = None,
    ) -> Tuple[Dict[str, List[Any]], bool]:
        """The store's nearest passages to ``embedding``, within ``doc_ids`` and
        among the passages this retriever was built for, and whether the store
        was asked for them.

        Within ``doc_ids`` the scope's own vectors are scored here, exactly, in
        the store's measure of distance, ties in ingestion order: what an exact
        search over only those documents returns. The store is asked only when
        it cannot give the vectors back (an index that keeps them compressed).

        Without ``doc_ids`` the store is asked, and for as many more as there are
        passages of ``words_only``, since those may be among the nearest. If they are
        many, the others are scored here, unless their vectors are too many to be kept
        and would be read again for every search. What the store finds is put in the
        same order, though an index that looks at only some of its vectors can still
        miss one of several ties.
        """
        on_top, others = 0, len(self.bm25.corpus) - len(self._passed_over)
        if doc_ids is None and self._passed_over and (
            len(self._passed_over) <= PASSED_OVER_MOST or others * 4 * len(embedding) > self.scope_vector_bytes
        ):
            on_top = len(self._passed_over)
        elif self.words_only:
            doc_ids = frozenset(self.bm25._rows_by_doc if doc_ids is None else doc_ids) - self.words_only
        if doc_ids is not None:
            found = self._scoped_search(embedding, n_results, doc_ids)
            if found is not None:
                return found, False
        wanted = max(1, int(n_results))
        found = self._ask_store(embedding, wanted + on_top, doc_ids)
        found = {**found, "metadatas": [readable_metadata(meta) for meta in found.get("metadatas") or []]}
        ids = found.get("ids") or [None] * len(found["documents"])
        keep = [
            i for i, cid in enumerate(ids) if (self.chunk_ids is None or cid in self.chunk_ids) and cid not in self._passed_over
        ]
        distances = found["distances"]
        keep = keep[:wanted] + [i for i in keep[wanted:] if distances[i] - distances[keep[wanted - 1]] <= AS_NEAR]
        return self._in_order({key: [values[i] for i in keep] for key, values in found.items()}, embedding, wanted), True

    def _ask_store(self, embedding: Any, wanted: int, doc_ids: Optional[Collection[str]]) -> Dict[str, List[Any]]:
        """The ``wanted`` nearest passages by the store's own search, and behind them all that are as near as the last
        of these: which of those it would leave out hangs on how its index lies."""
        # Only passed on when set, so a store without scoping keeps working.
        scope: Dict[str, Any] = {} if doc_ids is None else {"doc_ids": doc_ids}
        reach = wanted
        while True:
            found = self.vector_store.search(embedding, n_results=reach + 1, **scope)
            distances = found["distances"]
            if len(distances) <= reach or distances[-1] - distances[wanted - 1] > AS_NEAR:
                return found
            reach *= 2

    def _in_order(self, found: Dict[str, List[Any]], embedding: Any, most: int) -> Dict[str, List[Any]]:
        """The first ``most`` of what a store found, ties in the order of the library. The distances are worked out from
        the vectors, as for a scope, where the store gives them back."""
        ids = found.get("ids") or [None] * len(found["documents"])
        vectors = self.vector_store.get_embeddings(ids) if None not in ids and self._space in ("ip", "l2") else None
        distances = found["distances"]
        if vectors is not None and len(vectors):
            matrix = np.asarray(vectors, dtype=np.float32)
            distances = self._distances(matrix, self._squared_norms(matrix), embedding).tolist()
        behind = len(self._row_of)
        order = sorted(range(len(ids)), key=lambda i: (distances[i], self._row_of.get(ids[i], behind), i))[:most]
        return {key: [values[i] for i in order] for key, values in {**found, "distances": distances}.items()}

    @cached_property
    def _row_of(self) -> Dict[Optional[str], int]:
        """Where each passage stands in the library, by its id."""
        return {chunk_id: row for row, chunk_id in enumerate(self.bm25._chunk_ids) if chunk_id is not None}

    def _squared_norms(self, matrix: np.ndarray) -> Optional[np.ndarray]:
        """Only for a store that measures squared L2."""
        return np.einsum("ij,ij->i", matrix, matrix, dtype=np.float64) if self._space == "l2" else None

    @staticmethod
    def _distances(matrix: np.ndarray, squared_norms: Optional[np.ndarray], embedding: Any) -> np.ndarray:
        """How far each row is from ``embedding``: the same for equal rows, wherever they stand (src/ranking.py)."""
        near = products(matrix, embedding)
        if squared_norms is None:
            return 1.0 - near
        query = np.asarray(embedding, dtype=np.float64)
        return np.round(squared_norms - 2 * near + query @ query, DECIMALS)

    def similarities(self, found: Dict[str, List[Any]]) -> List[float]:
        """The cosine similarity behind each distance that :meth:`nearest` gives.
        The vectors have length 1, which makes a squared L2 distance
        ``2 - 2 * cosine``."""
        scale = 2.0 if self._space == "l2" else 1.0
        return [round(1.0 - distance / scale, DECIMALS) for distance in found["distances"]]

    def _scoped_search(self, embedding: Any, n_results: int, doc_ids: Collection[str]) -> Optional[Dict[str, List[Any]]]:
        """The nearest passages of ``doc_ids``, from their own vectors; ``None``
        when those cannot be read back."""
        # The BM25 index holds this library's passages row for row, in ingestion
        # order, with the rows of each document: the same view the scope is read from.
        rows_by_doc = getattr(self.bm25, "_rows_by_doc", None)
        if rows_by_doc is None or self._space not in ("ip", "l2"):
            return None
        # Ids with no chunks in this library change nothing, so they do not make another scope.
        key = frozenset(d for d in doc_ids if d in rows_by_doc)
        if not key:
            return {"documents": [], "distances": [], "metadatas": [], "ids": []}
        scope = self._scope_vectors(key)
        if scope is None:
            return None
        distances = self._distances(scope.matrix, scope.squared_norms, embedding)
        order = best_first(-distances, max(1, int(n_results)))  # the rows are in ingestion order: ties keep that order
        rows = scope.rows[order].tolist()
        texts, chunk_ids, metadatas = self.bm25.corpus, self.bm25._chunk_ids, self.bm25._metadatas
        return {
            "documents": [texts[r] for r in rows],
            "distances": distances[order].tolist(),
            "metadatas": [metadatas[r] for r in rows],
            "ids": [chunk_ids[r] for r in rows],
        }

    def _scope_vectors(self, key: FrozenSet[str]) -> Optional[_ScopeVectors]:
        """The vectors of the chunks of ``key``: kept from an earlier search, or
        read from the store now and kept if they fit."""
        with self._scopes_lock:
            kept = self._scopes.get(key)
            if kept is not None:
                self._scopes.move_to_end(key)
                return kept
            reading = self._reading.setdefault(key, threading.Lock())
        with reading:
            with self._scopes_lock:
                kept = self._scopes.get(key)
                if kept is not None:
                    self._scopes.move_to_end(key)
                    return kept
            scope = self._read_scope(key)
            with self._scopes_lock:
                if self._reading.get(key) is reading:
                    del self._reading[key]
                # One that does not fit is used for this search only: handing it
                # to the store instead would let its size show in the time again.
                # Another search may have kept the same scope meanwhile (it read
                # it under a newer lock, after this one was taken).
                if scope is not None and key not in self._scopes and scope.nbytes <= self.scope_vector_bytes:
                    self._scopes[key] = scope
                    self._scope_bytes += scope.nbytes
                    while self._scope_bytes > self.scope_vector_bytes:
                        self._scope_bytes -= self._scopes.popitem(last=False)[1].nbytes
            return scope

    def _read_scope(self, key: FrozenSet[str]) -> Optional[_ScopeVectors]:
        rows = np.array(sorted(r for doc in key for r in self.bm25._rows_by_doc[doc]), dtype=np.int64)
        ids = [self.bm25._chunk_ids[r] for r in rows.tolist()]
        if None in ids:
            return None
        found = self.vector_store.get_embeddings(ids)
        if found is None:
            return None
        matrix = np.ascontiguousarray(found, dtype=np.float32)
        if matrix.ndim != 2 or len(matrix) != len(ids):
            return None
        squared_norms = self._squared_norms(matrix)
        extra = 0 if squared_norms is None else squared_norms.nbytes
        return _ScopeVectors(rows, matrix, squared_norms, rows.nbytes + matrix.nbytes + extra)

    def search_in_full(
        self, query: str, k: Optional[int] = None, doc_ids: Optional[Collection[str]] = None,
    ) -> HybridSearch:
        """The top-``k`` fused results for ``query``, and what was looked at on the
        way to them, for someone who wants to see it.

        ``doc_ids`` limits both searches to those documents before fusion, so
        ranks and scores are the ones a corpus of only those documents gives.
        ``None`` searches everything.
        """
        k_final = k or self.candidates_per_modality
        pool_size = max(self.candidates_per_modality, k_final)
        # Only passed on when set, so a store without scoping keeps working.
        scope: Dict[str, Any] = {} if doc_ids is None else {"doc_ids": doc_ids}

        t0 = time.perf_counter()
        # input_type="query" lets asymmetric embedders (e5) apply their prefix.
        query_emb = self.embedder.encode(query, show_progress=False, input_type="query")[0]
        dense, asked_store = self.nearest(query_emb, pool_size, doc_ids)
        t1 = time.perf_counter()
        dense_docs = list(dense.get("documents", []))
        dense_ids = list(dense.get("ids") or [])
        dense_metas = list(dense.get("metadatas") or [])

        bm25_pool = min(pool_size, len(self.bm25.corpus))
        sparse = self.bm25.search(query, k=bm25_pool, **scope) if bm25_pool > 0 else []
        t2 = time.perf_counter()
        sparse_docs = [r["text"] for r in sparse]
        sparse_ids = [r.get("chunk_id") for r in sparse]
        sparse_metas = [r.get("metadata") for r in sparse]

        # Join on IDs unless a passage came without one. A search that found
        # nothing has none missing: joining on text then would take the same
        # passage in two files for one, and count it twice.
        use_ids = len(dense_ids) == len(dense_docs) and None not in dense_ids and None not in sparse_ids
        vector_ranked = dense_ids if use_ids else dense_docs
        bm25_ranked = sparse_ids if use_ids else sparse_docs

        lookup: Dict[Any, tuple] = {}
        for keys, docs, metas in (
            (vector_ranked, dense_docs, dense_metas),
            (bm25_ranked, sparse_docs, sparse_metas),
        ):
            for key, doc, meta in zip(keys, docs, metas):
                lookup.setdefault(key, (doc, meta or {}))

        rrf_k = self.rrf_k
        fused = rrf_with_ranks({"vector": vector_ranked, "bm25": bm25_ranked}, k=rrf_k)
        results: List[Dict[str, Any]] = []
        for entry in fused[:k_final]:
            key, ranks = entry["item"], entry["ranks"]
            text, meta = lookup.get(key, ("", {}))
            results.append(build_result(
                text,
                key if use_ids else meta.get("chunk_id"),
                meta,
                score=float(entry["score"]),
                vector_rank=ranks.get("vector"),
                bm25_rank=ranks.get("bm25"),
            ))

        logger.debug(
            "Hybrid RRF: chars=%d pool=%d vec=%d bm25=%d returned=%d join=%s",
            len(query), pool_size, len(vector_ranked), len(bm25_ranked),
            len(results), "ids" if use_ids else "text",
        )
        return HybridSearch(
            results, fused, rrf_k, pool_size, query_emb, dense, asked_store, sparse,
            dense_ms=(t1 - t0) * 1000, sparse_ms=(t2 - t1) * 1000, fusion_ms=(time.perf_counter() - t2) * 1000,
        )
