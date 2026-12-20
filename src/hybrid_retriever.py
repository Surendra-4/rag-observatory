"""
Hybrid retrieval: BM25 + dense vectors fused with Reciprocal Rank Fusion.

Fusion joins on the stable ``chunk_id`` when both modalities expose IDs, so
identical text in different documents keeps separate attribution. Plain-string
corpora without IDs fall back to joining on text.

A search limited to some documents scores their vectors itself, exactly,
instead of asking the store to filter its whole index: how long a member's
search takes then depends only on what that member may read, not on how much
other people have stored. See ``HybridRetriever.vector_search``.
"""

from __future__ import annotations

import threading
from collections import OrderedDict
from typing import AbstractSet, Any, Callable, Collection, Dict, FrozenSet, List, NamedTuple, Optional

import numpy as np

from src.config import get_settings
from src.logging_setup import get_logger
from src.rrf import rrf_with_ranks

logger = get_logger(__name__)

# Provenance keys lifted from chunk metadata to the top level of each result.
_PROVENANCE_KEYS = ("document_name", "source_path", "page_number", "chunk_index")

#: Bytes of scope vectors a retriever keeps between searches, least recently
#: used out first. A member with 1,000 passages takes 1.5 MB (384 numbers each).
SCOPE_VECTOR_BYTES = 64 * 2**20


class _ScopeVectors(NamedTuple):
    """The vectors of one scope's chunks, row for row with ``rows``."""

    rows: np.ndarray  # the chunks' rows in the library, in ingestion order
    matrix: np.ndarray
    squared_norms: Optional[np.ndarray]  # only for a store that measures squared L2
    nbytes: int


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
    ):
        """``chunk_ids``, when given, are the passages this retriever was built
        for. A store on disk can take in new passages while a search runs (another
        request adding a file); those belong to a library nobody judged for this
        search, so vector hits outside ``chunk_ids`` are left out.

        ``candidates_per_modality`` and ``rrf_k`` fix those two for this
        retriever. Left out, they are read at each search from
        ``retrieval_settings()`` (by default the global settings), so a change
        made while the server runs takes effect without rebuilding anything.
        """
        self.embedder = embedder
        self.vector_store = vector_store
        self.bm25 = bm25_retriever
        self.chunk_ids = chunk_ids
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

    def vector_search(
        self, embedding: Any, n_results: int, doc_ids: Optional[Collection[str]] = None,
    ) -> Dict[str, List[Any]]:
        """The store's nearest passages to ``embedding``, within ``doc_ids`` and
        among the passages this retriever was built for.

        Within ``doc_ids`` the scope's own vectors are scored here, exactly, in
        the store's measure of distance, ties in ingestion order: what an exact
        search over only those documents returns. The store is asked only when
        it cannot give the vectors back (an index that keeps them compressed).
        """
        if doc_ids is not None:
            found = self._scoped_search(embedding, n_results, doc_ids)
            if found is not None:
                return found
        # Only passed on when set, so a store without scoping keeps working.
        scope: Dict[str, Any] = {} if doc_ids is None else {"doc_ids": doc_ids}
        found = self.vector_store.search(embedding, n_results=n_results, **scope)
        if self.chunk_ids is None:
            return found
        keep = [i for i, cid in enumerate(found.get("ids") or []) if cid in self.chunk_ids]
        columns = {key: list(values) for key, values in found.items()}
        return {key: [values[i] for i in keep] for key, values in columns.items()}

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
        query = np.asarray(embedding, dtype=np.float32)
        similarity = scope.matrix @ query
        distances = None if scope.squared_norms is None else scope.squared_norms - 2 * similarity + query @ query
        # Stable, and the rows are in ingestion order: ties keep that order, as in the stores.
        order = np.argsort(-similarity if distances is None else distances, kind="stable")[:max(1, int(n_results))]
        rows = scope.rows[order].tolist()
        texts, chunk_ids, metadatas = self.bm25.corpus, self.bm25._chunk_ids, self.bm25._metadatas
        return {
            "documents": [texts[r] for r in rows],
            "distances": [float(1.0 - similarity[i] if distances is None else distances[i]) for i in order],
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
        squared_norms = np.einsum("ij,ij->i", matrix, matrix) if self._space == "l2" else None
        extra = 0 if squared_norms is None else squared_norms.nbytes
        return _ScopeVectors(rows, matrix, squared_norms, rows.nbytes + matrix.nbytes + extra)

    def search(
        self, query: str, k: Optional[int] = None, doc_ids: Optional[Collection[str]] = None,
    ) -> List[Dict[str, Any]]:
        """Return the top-``k`` fused results for ``query``.

        ``doc_ids`` limits both searches to those documents before fusion, so
        ranks and scores are the ones a corpus of only those documents gives.
        ``None`` searches everything.
        """
        k_final = k or self.candidates_per_modality
        pool_size = max(self.candidates_per_modality, k_final)
        # Only passed on when set, so a store without scoping keeps working.
        scope: Dict[str, Any] = {} if doc_ids is None else {"doc_ids": doc_ids}

        # input_type="query" lets asymmetric embedders (e5) apply their prefix.
        query_emb = self.embedder.encode(query, show_progress=False, input_type="query")[0]
        dense = self.vector_search(query_emb, pool_size, doc_ids)
        dense_docs = list(dense.get("documents", []))
        dense_ids = list(dense.get("ids") or [])
        dense_metas = list(dense.get("metadatas") or [])

        bm25_pool = min(pool_size, len(self.bm25.corpus))
        sparse = self.bm25.search(query, k=bm25_pool, **scope) if bm25_pool > 0 else []
        sparse_docs = [r["text"] for r in sparse]
        sparse_ids = [r.get("chunk_id") for r in sparse]
        sparse_metas = [r.get("metadata") for r in sparse]

        # Join on IDs only when both modalities provided complete ID lists.
        use_ids = all(ids and None not in ids for ids in (dense_ids, sparse_ids))
        vector_ranked = dense_ids if use_ids else dense_docs
        bm25_ranked = sparse_ids if use_ids else sparse_docs

        lookup: Dict[Any, tuple] = {}
        for keys, docs, metas in (
            (vector_ranked, dense_docs, dense_metas),
            (bm25_ranked, sparse_docs, sparse_metas),
        ):
            for key, doc, meta in zip(keys, docs, metas):
                lookup.setdefault(key, (doc, meta or {}))

        fused = rrf_with_ranks({"vector": vector_ranked, "bm25": bm25_ranked}, k=self.rrf_k)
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
        return results
