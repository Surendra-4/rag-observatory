"""
Vector store backed by the SQL database, for hosts without a lasting disk.

Chunks, metadata and vectors live in the ``chunks`` table and are mirrored in
memory, where search is an exact matrix product: under a millisecond at 10,000
chunks, so an approximate index would only add size. Each write is a single
transaction, so a failed ingest changes nothing.
"""

from __future__ import annotations

from typing import Any, Collection, Dict, List, Optional, Sequence

import numpy as np
from sqlalchemy import delete, insert, select

from src.db.models import AppState, Chunk
from src.db.session import session_scope
from src.interfaces import Embeddings
from src.state import CORPUS, bump_version


class DatabaseVectorStore:
    persist_directory = ""
    collection_name = "chunks"

    def __init__(self) -> None:
        self.reload()

    def reload(self) -> None:
        """Mirror the table. ``version`` identifies the contents that were read."""
        with session_scope() as db:
            state = db.get(AppState, CORPUS)
            rows = db.execute(
                select(Chunk.chunk_id, Chunk.text, Chunk.details, Chunk.embedding).order_by(Chunk.position)
            ).all()
        self.version = state.version if state else 0
        self.ids: List[str] = [r[0] for r in rows]
        self.documents: List[str] = [r[1] for r in rows]
        self.metadatas: List[Dict[str, Any]] = [r[2] for r in rows]
        vectors = [np.frombuffer(r[3], dtype=np.float32) for r in rows]
        self._matrix = np.vstack(vectors) if vectors else np.zeros((0, 0), dtype=np.float32)
        # A scoped search picks its rows by comparing small integers, not
        # strings: each document id gets a code, and -1 marks a chunk without
        # one, which no scope can select.
        self._doc_code: Dict[Any, int] = {}
        self._doc_codes = np.array([
            -1 if doc is None else self._doc_code.setdefault(doc, len(self._doc_code))
            for doc in ((m or {}).get("document_id") for m in self.metadatas)
        ], dtype=np.int64)

    def records(self) -> List[Dict[str, Any]]:
        """Every stored chunk, in ingestion order."""
        return [
            {"text": text, "chunk_id": cid, "metadata": meta}
            for text, cid, meta in zip(self.documents, self.ids, self.metadatas)
        ]

    def _write(self, texts, embeddings, metadatas, ids, *, replace: bool) -> None:
        vectors = np.asarray(embeddings, dtype=np.float32)
        metas = list(metadatas) if metadatas is not None else [{} for _ in texts]
        keys = list(ids) if ids is not None else [f"id_{len(self.ids) + i}" for i in range(len(texts))]
        if not len(texts) == len(vectors) == len(metas) == len(keys):
            raise ValueError("texts, embeddings, metadatas and ids must have the same length")
        with session_scope() as db:
            if replace:
                db.execute(delete(Chunk))
            db.execute(insert(Chunk), [
                {"chunk_id": key, "text": text, "details": meta, "embedding": vector.tobytes()}
                for key, text, meta, vector in zip(keys, texts, metas, vectors)
            ])
            bump_version(db, CORPUS)
        self.reload()  # also picks up anything another instance added meanwhile

    def add_documents(
        self,
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Optional[Sequence[Dict[str, Any]]] = None,
        ids: Optional[Sequence[str]] = None,
    ) -> None:
        self._write(texts, embeddings, metadatas, ids, replace=False)

    def replace_documents(
        self,
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Optional[Sequence[Dict[str, Any]]] = None,
        ids: Optional[Sequence[str]] = None,
    ) -> None:
        self._write(texts, embeddings, metadatas, ids, replace=True)

    def search(
        self, query_embedding, n_results: int = 5, doc_ids: Optional[Collection[str]] = None,
    ) -> Dict[str, List[Any]]:
        if not self.ids or (doc_ids is not None and not doc_ids):
            return {"documents": [], "distances": [], "metadatas": [], "ids": []}
        similarity = self._matrix @ np.asarray(query_embedding, dtype=np.float32)
        if doc_ids is None:
            order = np.argsort(-similarity, kind="stable")
        else:
            rows = self._rows_in_scope(doc_ids)
            # Rows come in ingestion order and the sort is stable, so ties keep
            # that order, as they do in an unscoped search.
            order = rows[np.argsort(-similarity[rows], kind="stable")]
        top = order[:max(1, int(n_results))]
        return {
            "documents": [self.documents[i] for i in top],
            "distances": [float(1.0 - similarity[i]) for i in top],
            "metadatas": [self.metadatas[i] for i in top],
            "ids": [self.ids[i] for i in top],
        }

    def _rows_in_scope(self, doc_ids: Collection[str]) -> np.ndarray:
        """Rows of the chunks of ``doc_ids``, in ingestion order."""
        codes = [self._doc_code[doc] for doc in doc_ids if doc in self._doc_code]
        # One flag per code, plus a last one that stays False: code -1 reads it.
        wanted = np.zeros(len(self._doc_code) + 1, dtype=bool)
        wanted[codes] = True
        return np.flatnonzero(wanted[self._doc_codes])

    def get_embeddings(self, ids: Sequence[str]) -> Optional[np.ndarray]:
        position = {cid: i for i, cid in enumerate(self.ids)}
        if not ids or any(cid not in position for cid in ids):
            return None
        return self._matrix[[position[cid] for cid in ids]]

    def delete(self, ids: Sequence[str]) -> None:
        keys = list(ids)
        if not keys:
            return
        with session_scope() as db:
            for start in range(0, len(keys), 500):  # stay under the driver's parameter limit
                db.execute(delete(Chunk).where(Chunk.chunk_id.in_(keys[start:start + 500])))
            bump_version(db, CORPUS)
        self.reload()

    def delete_collection(self, name: Optional[str] = None) -> None:
        with session_scope() as db:
            db.execute(delete(Chunk))
            bump_version(db, CORPUS)
        self.reload()

    def get_stats(self) -> Dict[str, Any]:
        return {"backend": "database", "total_documents": len(self.ids)}
