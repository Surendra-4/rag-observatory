"""Structural contracts for the two swappable components the pipeline depends on."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Protocol, Sequence, Union, runtime_checkable

import numpy as np

Embedding = Union[np.ndarray, Sequence[float]]
Embeddings = Union[np.ndarray, Sequence[Sequence[float]]]


@runtime_checkable
class VectorStoreProtocol(Protocol):
    """Implemented by ``VectorStore`` (ChromaDB) and ``FAISSVectorStore``."""

    persist_directory: str
    collection_name: str

    def add_documents(
        self,
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Optional[Sequence[Dict[str, Any]]] = None,
        ids: Optional[Sequence[str]] = None,
    ) -> None: ...

    def replace_documents(
        self,
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Optional[Sequence[Dict[str, Any]]] = None,
        ids: Optional[Sequence[str]] = None,
    ) -> None:
        """Swap in new contents. If this fails, the old contents stay intact."""
        ...

    def search(self, query_embedding: Embedding, n_results: int = 5) -> Dict[str, List[Any]]:
        """Return positionally aligned ``documents``, ``distances`` (smaller =
        closer), ``metadatas`` and ``ids`` lists."""
        ...

    def get_embeddings(self, ids: Sequence[str]) -> Optional[np.ndarray]:
        """Return the exact stored vectors as a float32 ``(n, d)`` array aligned
        to ``ids``, or ``None`` if any can't be reproduced losslessly (callers
        then recompute). Never returns approximate or mis-ordered vectors."""
        ...

    def delete_collection(self, name: Optional[str] = None) -> None: ...

    def get_stats(self) -> Dict[str, Any]: ...


@runtime_checkable
class RerankerProtocol(Protocol):
    """Second-stage scorer over the fused candidate pool."""

    def rerank(
        self,
        query: str,
        candidates: List[Dict[str, Any]],
        top_n: Optional[int] = None,
    ) -> List[Dict[str, Any]]: ...
