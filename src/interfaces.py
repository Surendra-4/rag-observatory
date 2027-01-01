"""Structural contracts for the two swappable components the pipeline depends on."""

from __future__ import annotations

from typing import Any, Collection, Dict, List, Mapping, Optional, Protocol, Sequence, Union, runtime_checkable

import numpy as np

Embedding = Union[np.ndarray, Sequence[float]]
Embeddings = Union[np.ndarray, Sequence[Sequence[float]]]


class StoreChanged(Exception):
    """Another instance changed what is stored since the caller read it, so nothing was written."""


def another_model_made(stored: int, new: int) -> str:
    """The words for new vectors that do not fit those that stay stored beside them."""
    return (
        f"The vectors stored here have {stored} numbers each, and the new ones {new}: "
        "another embedding model made them. Nothing was stored."
    )


@runtime_checkable
class VectorStoreProtocol(Protocol):
    """Implemented by ``VectorStore`` (ChromaDB), ``FAISSVectorStore`` and
    ``DatabaseVectorStore``."""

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

    def exchange(
        self,
        gone: Optional[Collection[str]],
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Sequence[Dict[str, Any]],
        ids: Sequence[str],
        version: Optional[int] = None,
    ) -> None:
        """Put these chunks in the place of the stored ones with the ids ``gone``
        (``None``: of everything), as one change: a failure half way leaves the old
        ones, and a search under way never finds a mixture. An id may be in both.

        ``version`` is that of the contents the caller went by, for a store that
        other instances write to as well. If they have changed since, nothing is
        written and :class:`StoreChanged` is raised.
        """
        ...

    def settle(self) -> bool:
        """Clear away what a change replaced and this store may have kept, for the
        searches that had begun before it. Opening the store does so too. Returns
        what :meth:`delete` does."""
        ...

    def search(
        self, query_embedding: Embedding, n_results: int = 5, doc_ids: Optional[Collection[str]] = None,
    ) -> Dict[str, List[Any]]:
        """Return positionally aligned ``documents``, ``distances`` (smaller =
        closer), ``metadatas`` and ``ids`` lists.

        ``doc_ids`` limits the search to chunks of those documents (matched on
        the ``document_id`` metadata); ``None`` searches everything.
        """
        ...

    def records(self) -> List[Dict[str, Any]]:
        """Every stored chunk as ``{"text", "chunk_id", "metadata"}``, oldest
        first. This is what lets a restarted process serve the same corpus."""
        ...

    def delete(self, ids: Sequence[str], version: Optional[int] = None) -> bool:
        """Remove the chunks with these ids. Unknown ids are ignored. ``version`` is as
        in :meth:`exchange`.

        Raises if they may still be stored. Returns whether nothing of them is left in
        the files either: False if they are gone, but the files could not be cleaned,
        which the next change or start tries again."""
        ...

    def annotate(self, notes: Mapping[str, Mapping[str, Any]], version: Optional[int] = None) -> None:
        """Add fields to the metadata of the chunks with these ids, and change nothing
        else. ``version`` is as in :meth:`exchange`."""
        ...

    def get_embeddings(self, ids: Sequence[str]) -> Optional[np.ndarray]:
        """Return the exact stored vectors as a float32 ``(n, d)`` array aligned
        to ``ids``, or ``None`` if any can't be reproduced losslessly (callers
        then recompute). Never returns approximate or mis-ordered vectors."""
        ...

    def delete_collection(self, name: Optional[str] = None) -> bool:
        """Remove everything. Raises and returns as :meth:`delete` does."""
        ...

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
