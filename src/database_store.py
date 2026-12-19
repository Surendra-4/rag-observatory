"""
Vector store backed by the SQL database, for hosts without a lasting disk.

Chunks, metadata and vectors live in the ``chunks`` table and are mirrored in
memory, where search is an exact matrix product: under a millisecond at 10,000
chunks, so an approximate index would only add size. Each write is a single
transaction, so a failed ingest changes nothing.

With ``database.encrypt_passages`` on, each row's text, metadata and vector are
sealed (:mod:`src.sealing`) as they are written, and rows stored before are
sealed when a store first finds them. A sealed row's ``chunk_id`` column holds
a keyed stand-in for its id (``Sealer.row_id``), and the real id is sealed with
its metadata, so the id says nothing about the text. Plain and sealed rows are
read side by side whether the option is on or off; only a sealed row needs the
key. Everyone outside this module sees real ids only.
"""

from __future__ import annotations

import json
from base64 import b64decode, b64encode
from typing import Any, Collection, Dict, List, Literal, Optional, Sequence, Tuple

import numpy as np
from sqlalchemy import bindparam, delete, insert, select, update

from src.config import get_settings
from src.db.models import AppState, Chunk
from src.db.session import session_scope
from src.interfaces import Embeddings
from src.logging_setup import get_logger
from src.sealing import OtherKey, Unsealable, passage_sealer
from src.state import CORPUS, bump_version

logger = get_logger(__name__)

#: The one key in the ``details`` of a sealed row.
SEALED = "_vfr_sealed"

# Why stored rows could not be opened. For the admin only (``library_problem``).
NO_KEY = (
    "The stored files are encrypted, and this server has no key to read them (VFR_SECRET_KEY is not set). "
    "Set it to the key they were encrypted with and restart, or delete all files and add them again."
)
OTHER_KEY = (
    "The stored files are encrypted with a different key than this server has (VFR_SECRET_KEY). "
    "Set it back to the key they were encrypted with and restart, or delete all files and add them again."
)
CHANGED = (
    "Some stored files could not be decrypted: they were changed or damaged in the database. "
    "Restore the database from a backup, or delete all files and add them again."
)


def _is_sealed(details: Any) -> bool:
    """Whether a row's details are exactly what a sealed row's are: the one key
    :data:`SEALED`, holding a string. Anything else is a plain row, whatever keys
    it carries.

    Callers' metadata loses :data:`SEALED` on the way in (``_from_caller``), but
    releases before this one stored it as it came, so an old row may carry it.
    Never alone, though: rows are only written through the pipeline, which
    gives every chunk the stamps of ``TextChunker.chunk_text`` (``document_id``,
    ``chunk_id``, ``chunk_index``, ``document_name``, ``source_path``,
    ``page_number``) and, in ``_stamped`` (``src/rag_pipeline.py``), ``added_at``.
    """
    return isinstance(details, dict) and len(details) == 1 and isinstance(details.get(SEALED), str)


def _from_caller(meta: Any) -> Any:
    """Caller metadata without :data:`SEALED`."""
    return {k: v for k, v in meta.items() if k != SEALED} if isinstance(meta, dict) and SEALED in meta else meta


class _Unreadable(Exception):
    """A stored row that does not open. The message says why, for the admin."""


class DatabaseVectorStore:
    persist_directory = ""
    collection_name = "chunks"

    def __init__(self) -> None:
        self._sealer = passage_sealer()
        self._sealing = get_settings().database.encrypt_passages
        if self._sealing and self._sealer is None:
            raise RuntimeError(
                "VFR_DATABASE__ENCRYPT_PASSAGES is on, but VFR_SECRET_KEY is not set, so stored files cannot be "
                "encrypted. Set VFR_SECRET_KEY, or turn the option off."
            )
        self.reload()
        # Never while some rows do not open: sealing the rest would change rows
        # that may yet be read with the right key.
        if self._sealing and self._plain_rows and self.load_error is None and self._seal_stored_rows():
            self.reload()

    def reload(self) -> None:
        """Mirror the table. ``version`` identifies the contents that were read.

        Rows that do not open leave the mirror empty and ``load_error`` saying
        why. They are still in the table, so the store must not pass for an
        empty one: ``records()`` raises. Replacing or deleting everything is the
        way out.
        """
        with session_scope() as db:
            state = db.get(AppState, CORPUS)
            # A row is a sequence on every SQLAlchemy 2.x, a tuple only from 2.1.
            rows: Sequence[Sequence[Any]] = db.execute(
                select(Chunk.chunk_id, Chunk.text, Chunk.details, Chunk.embedding).order_by(Chunk.position)
            ).all()
        self.version = state.version if state else 0
        self._sealed_rows = sum(_is_sealed(r[2]) for r in rows)
        self._plain_rows = len(rows) - self._sealed_rows
        self.load_error: Optional[str] = None
        if self._sealed_rows:
            try:
                rows = [self._open(*r) for r in rows]
            except _Unreadable as exc:
                self.load_error, rows = str(exc), []
        self.ids: List[str] = [r[0] for r in rows]
        # Where each id sits, worked out once: reading a few vectors back must
        # not cost more the more everyone else has stored.
        self._position: Dict[str, int] = {cid: i for i, cid in enumerate(self.ids)}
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

    @property
    def encrypted(self) -> Literal["all", "some", "none"]:
        """How many stored passages are encrypted. With none stored, how many
        will be: all while the option is on."""
        if not self._plain_rows and (self._sealed_rows or self._sealing):
            return "all"
        return "some" if self._sealed_rows else "none"

    def _sealed_row(self, chunk_id: str, text: str, details: Any, embedding: bytes) -> Dict[str, Any]:
        """The columns of a sealed row. Each value is bound to the id the row is
        stored under, and the real id travels with the metadata."""
        assert self._sealer is not None
        row, seal = self._sealer.row_id(chunk_id), self._sealer.seal
        meta = json.dumps({"chunk_id": chunk_id, "metadata": details}).encode("utf-8")
        return {
            "chunk_id": row,
            "text": b64encode(seal(text.encode("utf-8"), row, "text")).decode("ascii"),
            "details": {SEALED: b64encode(seal(meta, row, "details")).decode("ascii")},
            "embedding": seal(embedding, row, "embedding"),
        }

    def _open(self, row: str, text: str, details: Any, embedding: bytes) -> Tuple[str, str, Any, bytes]:
        """A row as it was written, with its real id: opened if it was sealed."""
        if not _is_sealed(details):
            return row, text, details, embedding
        if self._sealer is None:
            raise _Unreadable(NO_KEY)
        unseal = self._sealer.open
        try:
            meta = json.loads(unseal(b64decode(details[SEALED], validate=True), row, "details"))
            return (
                meta["chunk_id"],
                unseal(b64decode(text, validate=True), row, "text").decode("utf-8"),
                meta["metadata"],
                unseal(bytes(embedding), row, "embedding"),
            )
        except OtherKey:
            raise _Unreadable(OTHER_KEY) from None
        except (Unsealable, ValueError, TypeError):  # changed, or not what was sealed
            raise _Unreadable(CHANGED) from None

    def _stored_ids(self, ids: List[str]) -> List[str]:
        """What ``ids`` may be stored under: themselves, and their keyed stand-ins
        while sealed rows may be stored."""
        if self._sealer is None or not (self._sealing or self._sealed_rows):
            return ids
        return ids + [self._sealer.row_id(cid) for cid in ids]

    def _seal_stored_rows(self) -> int:
        """Seal the rows stored while the option was off, in one transaction.
        Returns how many this store sealed.

        Instances may start together. On Postgres each locks the rows it reads
        and skips those another holds, so none waits for another, and a locked
        row is sealed only if it is still plain. SQLite has no row locks, but
        an update only matches a row that still has the id it was read with,
        so a row another process sealed meanwhile is left as that one left it.

        A plain row whose sealed twin is already stored (both added at once by
        instances on either side of the option) is dropped rather than sealed
        under the same id. The ids other instances must delete by change, so
        the corpus version goes up and they read the table again.
        """
        assert self._sealer is not None
        with session_scope() as db:
            rows = db.execute(
                select(Chunk.position, Chunk.chunk_id, Chunk.text, Chunk.details, Chunk.embedding)
                .order_by(Chunk.position)
                .with_for_update(skip_locked=True)
            ).all()
            stored = {r.chunk_id for r in rows}
            plain = [r for r in rows if not _is_sealed(r.details)]
            twins = {r.position for r in plain if self._sealer.row_id(r.chunk_id) in stored}
            if twins:
                db.execute(delete(Chunk).where(Chunk.position.in_(sorted(twins))))
            sealing = [r for r in plain if r.position not in twins]
            if sealing:
                # One UPDATE per row, matched by position and by the id it had.
                # (The session would match by primary key alone, so the
                # statement goes to its connection.)
                db.connection().execute(
                    update(Chunk).where(Chunk.position == bindparam("at"), Chunk.chunk_id == bindparam("was")),
                    [{"at": r.position, "was": r.chunk_id, **self._sealed_row(*r[1:])} for r in sealing],
                )
            if plain:
                bump_version(db, CORPUS)
        if sealing:
            logger.info("Encrypted %d passages stored before encryption was turned on", len(sealing))
        if twins:
            logger.warning("Dropped %d unencrypted passages that were also stored encrypted", len(twins))
        return len(plain)

    def records(self) -> List[Dict[str, Any]]:
        """Every stored chunk, in ingestion order. Raises while some rows do not
        open: an empty list would say there is nothing, which is not so."""
        if self.load_error:
            raise RuntimeError(self.load_error)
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
                self._row(key, text, _from_caller(meta), vector.tobytes())
                for key, text, meta, vector in zip(keys, texts, metas, vectors)
            ])
            bump_version(db, CORPUS)
        self.reload()  # also picks up anything another instance added meanwhile

    def _row(self, chunk_id: str, text: str, details: Any, embedding: bytes) -> Dict[str, Any]:
        if self._sealing:
            return self._sealed_row(chunk_id, text, details, embedding)
        return {"chunk_id": chunk_id, "text": text, "details": details, "embedding": embedding}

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
        if not ids or any(cid not in self._position for cid in ids):
            return None
        return self._matrix[[self._position[cid] for cid in ids]]

    def delete(self, ids: Sequence[str]) -> None:
        keys = self._stored_ids(list(ids))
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
