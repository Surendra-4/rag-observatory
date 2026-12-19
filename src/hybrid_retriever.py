"""
Hybrid retrieval: BM25 + dense vectors fused with Reciprocal Rank Fusion.

Fusion joins on the stable ``chunk_id`` when both modalities expose IDs, so
identical text in different documents keeps separate attribution. Plain-string
corpora without IDs fall back to joining on text.
"""

from __future__ import annotations

from typing import AbstractSet, Any, Callable, Collection, Dict, List, Optional

from src.config import get_settings
from src.logging_setup import get_logger
from src.rrf import rrf_with_ranks

logger = get_logger(__name__)

# Provenance keys lifted from chunk metadata to the top level of each result.
_PROVENANCE_KEYS = ("document_name", "source_path", "page_number", "chunk_index")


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
        among the passages this retriever was built for."""
        # Only passed on when set, so a store without scoping keeps working.
        scope: Dict[str, Any] = {} if doc_ids is None else {"doc_ids": doc_ids}
        found = self.vector_store.search(embedding, n_results=n_results, **scope)
        if self.chunk_ids is None:
            return found
        keep = [i for i, cid in enumerate(found.get("ids") or []) if cid in self.chunk_ids]
        columns = {key: list(values) for key, values in found.items()}
        return {key: [values[i] for i in keep] for key, values in columns.items()}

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
            "Hybrid RRF: query=%r pool=%d vec=%d bm25=%d returned=%d join=%s",
            query, pool_size, len(vector_ranked), len(bm25_ranked),
            len(results), "ids" if use_ids else "text",
        )
        return results
