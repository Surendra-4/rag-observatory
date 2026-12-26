"""
Vector Store module using ChromaDB for efficient vector storage and retrieval.

Conforms to :class:`src.interfaces.VectorStoreProtocol`. The FAISS HNSW
backend (``src.faiss_store.FAISSVectorStore``) plugs into the same protocol.

Use :func:`make_vector_store` to construct a backend-specific store from
the active configuration. Direct ``VectorStore(...)`` calls always return
the ChromaDB-backed implementation for backward compatibility.
"""

from __future__ import annotations

import math
import os
import shutil
import sqlite3
import struct
import sys
import time
from contextlib import closing
from pathlib import Path
from typing import Any, Collection, Dict, List, Mapping, Optional, Sequence

import numpy as np

from src.config import get_settings
from src.interfaces import Embeddings, VectorStoreProtocol
from src.logging_setup import get_logger, why_not

logger = get_logger(__name__)

# Beside the folder of an index of Chroma's: the one that is to take its place, and the one that had it.
_NEW, _OLD = ".new", ".old"

# How many passages a search of Chroma's index weighs up on its way to the nearest, as many as FAISS does here.
# With Chroma's own 10 a passage that is stored was at times not found by its own words: in a small library where
# several threads had filled the index at once (they do not see what the others are adding), in a large one often.
SEARCH_WIDTH = 64
# How many others each passage is linked to where this server makes the index, again as in FAISS here. Chroma's 16 take as
# long, and where many passages are much alike they leave a few without any link that leads to them.
LINKS = 32

# What the database of a folder says of itself (``user_version``, which Chroma does not use) once nothing deleted is
# left there. Earlier versions said 1, and wrote random numbers over deleted vectors in the index: that took away the
# links to some of the others, which no search by meaning found then. Such an index is made anew at the next start.
CLEARED = 2

# Whether the log says already that Chroma's table could not be asked for the order: see ``VectorStore._in_order``.
_no_order_said = False


def rebuild_without(
    store: VectorStoreProtocol,
    gone: Collection[str],
    texts: Sequence[str],
    embeddings: Embeddings,
    metadatas: Sequence[Dict[str, Any]],
    ids: Sequence[str],
) -> None:
    """``exchange`` for a store that cannot do it in place: give it new contents,
    made of the stored chunks that stay, with the vectors they have, and these."""
    stay = [record for record in store.records() if record["chunk_id"] not in gone]
    vectors: Optional[Embeddings] = store.get_embeddings([r["chunk_id"] for r in stay]) if stay else []
    if vectors is None:
        raise RuntimeError("The vectors of the other passages could not be read back, so nothing was changed.")
    store.replace_documents(
        [*(r["text"] for r in stay), *texts],
        [*vectors, *embeddings],
        [*(r["metadata"] for r in stay), *metadatas],
        [*(r["chunk_id"] for r in stay), *ids],
    )


def _to_the_disk(folder: Path) -> None:
    for path in folder.iterdir():
        with open(path, "r+b") as file:
            os.fsync(file.fileno())


class VectorStore:
    """ChromaDB-backed vector store."""

    def __init__(
        self,
        persist_directory: Optional[str] = None,
        collection_name: Optional[str] = None,
    ):
        from chromadb import PersistentClient
        from chromadb.config import Settings as ChromaSettings

        cfg = get_settings().vector_store

        # Resolve persistence path. Accept ``None``, str, or Path; normalize
        # legacy Windows-style separators so paths created on Windows still
        # work when the project is checked out on macOS/Linux.
        raw = persist_directory if persist_directory is not None else cfg.persist_directory
        self.persist_directory = str(Path(str(raw).replace("\\", "/")))

        Path(self.persist_directory).mkdir(parents=True, exist_ok=True)

        try:
            # anonymized_telemetry=False silences ChromaDB's posthog telemetry,
            # which both leaks usage data and (on some posthog/chromadb version
            # combos) spams "capture() takes 1 positional argument" ERROR logs.
            self.client = PersistentClient(
                path=self.persist_directory,
                settings=ChromaSettings(anonymized_telemetry=False),
            )
        except Exception as exc:
            raise RuntimeError(f"Could not initialize chromadb client: {exc}") from exc

        self.collection_name = collection_name or cfg.collection_name
        # What is being built, and what was just replaced: see ``replace_documents``.
        self._staging_name, self._replaced_name = f"{self.collection_name}_staging", f"{self.collection_name}_old"
        self.settle()
        self.collection = self._get_or_create_collection(self.collection_name)
        self.documents: list[str] = []
        self.embedding_dim = 0

    def _get_or_create_collection(self, name: str):
        try:
            return self.client.get_or_create_collection(name=name, metadata={"desc": "docs"})
        except Exception:
            try:
                return self.client.create_collection(name=name, metadata={"desc": "docs"})
            except Exception as exc:
                raise RuntimeError(f"Unable to create or retrieve collection '{name}': {exc}") from exc

    def create_collection(self, reset: bool = False):
        if reset:
            self.delete_collection(self.collection_name)
        self.collection = self._get_or_create_collection(self.collection_name)
        return self.collection

    def holds(self, name: str) -> bool:
        """Whether anything is stored in this folder under ``name``: also what cannot be
        counted, and what is still where ``replace_documents`` puts it for a moment."""
        for collection in self.client.list_collections():
            if collection.name in (name, f"{name}_staging", f"{name}_old"):
                try:
                    if collection.count():
                        return True
                except Exception:
                    return True
        return False

    def delete_collection(self, name: Optional[str] = None) -> bool:
        """See ``VectorStoreProtocol``. What a change left beside the collection goes
        first: it would take its place at the next start, if that found it alone."""
        found = self._collections()
        for stored in (self._staging_name, self._replaced_name, name or self.collection_name):
            if stored in found:
                self._drop(stored)
        return self._cleared()

    def _collections(self) -> Dict[str, Any]:
        return {collection.name: collection for collection in self.client.list_collections()}

    def _drop(self, name: str) -> None:
        """Delete a collection. Until :meth:`_clear` its text can still be read in the folder."""
        self._sql("PRAGMA user_version = 0")
        try:  # Chroma only clears what this process has read from
            self.client.get_collection(name).get(limit=1, include=["embeddings"])
        except Exception as exc:  # it can be deleted all the same
            logger.warning("Collection '%s' could not be read before it was deleted (%s)", name, type(exc).__name__)
        self.client.delete_collection(name)
        logger.info("Collection '%s' deleted", name)

    def add_documents(
        self,
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Optional[Sequence[Dict[str, Any]]] = None,
        ids: Optional[Sequence[str]] = None,
    ):
        texts, embeddings = list(texts), list(embeddings)
        ids = list(ids) if ids else [f"id_{i}" for i in range(len(texts))]
        raw_metadatas = list(metadatas) if metadatas is not None else [{"source": "manual"} for _ in texts]

        # ChromaDB's metadata schema only accepts str/int/float/bool values —
        # ``None`` (e.g. placeholder ``page_number``) is rejected. Strip None
        # keys here at the backend boundary so callers can use ``None`` freely
        # as a provenance placeholder.
        sanitized: List[Dict[str, Any]] = []
        for meta in raw_metadatas:
            if not meta:
                sanitized.append({"source": "manual"})
                continue
            cleaned = {k: v for k, v in meta.items() if v is not None}
            # ChromaDB also rejects empty metadata dicts in some versions —
            # ensure at least one key is present.
            if not cleaned:
                cleaned = {"source": "manual"}
            sanitized.append(cleaned)

        most = self.client.get_max_batch_size()  # rows in one call: 5,461 with the usual SQLite
        for start in range(0, len(ids), most):
            part = slice(start, start + most)
            self.collection.add(
                documents=texts[part],
                embeddings=[e.tolist() if hasattr(e, "tolist") else list(e) for e in embeddings[part]],
                metadatas=sanitized[part],
                ids=ids[part],
            )
        vectors = self._vector_index(self.collection)
        self._blank_unset(Path(vectors._get_storage_folder()), vectors._params.space)

        self.documents.extend(texts)
        self.embedding_dim = len(embeddings[0]) if embeddings else 0

    def replace_documents(
        self,
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Optional[Sequence[Dict[str, Any]]] = None,
        ids: Optional[Sequence[str]] = None,
    ) -> None:
        """Swap in new contents, built in a staging collection first so that a
        failure leaves the current ones intact.

        Those only give up their name: a search under way goes on reading the
        collection it started with. They go when the store is next opened, which
        is at the next change or restart, or earlier (:meth:`settle`).
        """
        self.settle()
        staging = VectorStore(self.persist_directory, self._staging_name)
        try:
            staging.add_documents(texts, embeddings, metadatas, ids)
            # Chroma logs rows it could not write, and carries on without them.
            if staging.collection.count() != len(texts):
                raise RuntimeError("Not every passage could be stored, so nothing was changed.")
            self.collection.modify(name=self._replaced_name)
            staging.collection.modify(name=self.collection_name)
        except Exception:
            self.settle()
            raise
        self.collection = staging.collection
        self.documents, self.embedding_dim = staging.documents, staging.embedding_dim

    def settle(self) -> bool:
        """Clear away what ``replace_documents`` left: the contents it replaced or, if
        it was cut short, those it was building. And what is left of deleted chunks,
        where a delete was cut short or an earlier version made it."""
        found = self._collections()
        if self._replaced_name in found and self.collection_name not in found:
            # Cut short between the two new names: the old contents take theirs back.
            found[self._replaced_name].modify(name=self.collection_name)
        return self._cleared()

    def _cleared(self) -> bool:
        """Run :meth:`_clear`. False if that failed, as on a full disk: no search finds
        any of what is left, and the next change or start tries again."""
        try:
            self._clear()
        except Exception as exc:
            logger.error(
                "What was deleted could not all be cleared out of the files in %s, so its text may still be "
                "read there. The next change or restart tries again: %s", self.persist_directory, why_not(exc),
            )
            return False
        return True

    def _clear(self) -> None:
        """Leave nothing in the folder but the chunks of this collection.

        Chroma forgets a deleted chunk, but its text and vector stay in the files.
        Whether any may be left there, the database says itself: see ``CLEARED``.
        """
        self._finish_exchanges()
        found = self._collections()
        for name in (self._staging_name, self._replaced_name):
            if name in found:
                self._drop(name)
                del found[name]
        collection = found.get(self.collection_name)
        vectors = self._vector_index(collection) if collection is not None else None
        if self._sql("PRAGMA user_version") < CLEARED:
            # The number is for the whole folder, and a library that an earlier version
            # stored is in it under another name: see ``RAGPipeline._open_library``.
            taken_in: List[str] = []
            for name, other in found.items():
                try:
                    other.count()  # Chroma catches up with its log, if it was stopped before it had
                    self._leave_out_deleted(self._vector_index(other))
                    taken_in.append(f"(topic LIKE '%{other.id}' AND seq_id <= {self._taken_in(other)})")
                except Exception as exc:
                    if name == self.collection_name:
                        raise
                    logger.warning("Could not clear away what was deleted from '%s': %s", name, why_not(exc))
            self._sql(
                # The log of all Chroma was ever given. It never reads again what its indexes have on the
                # disk, which was two thirds of the file, to be written anew each time. The last line stays:
                # new ones are numbered from it.
                "DELETE FROM embeddings_queue WHERE seq_id < (SELECT max(seq_id) FROM embeddings_queue) "
                f"AND ({' OR '.join(taken_in) or '0'})",
                # In what stays of it, the text and vector of a chunk from before it was deleted (operation 3).
                "DELETE FROM embeddings_queue WHERE seq_id IN (SELECT given.seq_id FROM embeddings_queue AS given "
                "JOIN embeddings_queue AS deleted ON deleted.operation = 3 AND deleted.topic = given.topic "
                "AND deleted.id = given.id AND deleted.seq_id > given.seq_id WHERE given.operation != 3)",
                # The index of the words, which keeps those of a deleted text, marked as deleted. Merging it
                # ("optimize") is quicker but at times leaves them in, so it is made anew.
                "INSERT INTO embedding_fulltext_search(embedding_fulltext_search) VALUES ('rebuild')",
                # What SQLite deletes stays in the file until that is written anew.
                "VACUUM",
                f"PRAGMA user_version = {CLEARED}",
            )
        if vectors is not None:
            self._blank_unset(Path(vectors._get_storage_folder()), vectors._params.space)

    def _sql(self, *statements: str) -> Any:
        """Run these on the file in which Chroma keeps all but its index of the vectors,
        and return what the last one says. A search can hold the file for a moment."""
        file = Path(self.persist_directory) / "chroma.sqlite3"
        with closing(sqlite3.connect(file, timeout=60, isolation_level=None)) as db:
            answers = [db.execute(statement).fetchone() for statement in statements]
        return answers[-1][0] if answers[-1] else None

    def _vector_index(self, collection: Any) -> Any:
        """Chroma's index of the vectors. Nothing in Chroma's own interface leads to it."""
        from chromadb.segment import VectorReader

        client: Any = self.client
        vectors = client._server._manager.get_segment(collection.id, VectorReader)
        vectors._params.search_ef = SEARCH_WIDTH  # for when it is read from the disk
        if vectors._index is not None:  # there is a vector
            vectors._index.set_ef(SEARCH_WIDTH)
        return vectors

    def _taken_in(self, collection: Any) -> int:
        """The last line of Chroma's log that both of its indexes of this collection, that of
        the vectors and that of the rest, have on the disk. A start reads the log from there."""
        from chromadb.segment import MetadataReader

        client: Any = self.client
        rest = client._server._manager.get_segment(collection.id, MetadataReader)
        return min(int(self._vector_index(collection)._persist_data.max_seq_id), int(rest.max_seqid()))

    def _leave_out_deleted(self, vectors: Any) -> None:
        """Have the index of the vectors hold those that are stored and no others, and all of it
        on the disk. From the vector of a text one can guess at the text, and Chroma only marks
        it as deleted.

        With anything deleted in it the index is made anew, beside the one in use, which
        searches go on reading meanwhile, and takes its place whole.
        """
        from chromadb.segment.impl.vector.batch import Batch
        from chromadb.utils.read_write_lock import WriteRWLock

        with WriteRWLock(vectors._lock):
            if not vectors._index_initialized:
                return  # there never was a vector
            if len(vectors._curr_batch):  # what the index has yet to take in, deletes among it
                vectors._apply_batch(vectors._curr_batch)
                vectors._curr_batch = Batch()
                vectors._brute_force_index.clear()
        place = Path(vectors._get_storage_folder())
        if vectors._index.get_current_count() == len(vectors._label_to_id):
            # An index of one vector is never written whole, and then could not be read back.
            # Without it on the disk, Chroma makes it from its log at the next start.
            if vectors._index.get_current_count() > 1:
                with WriteRWLock(vectors._lock):
                    vectors._persist()
                _to_the_disk(place)
            return

        new, old = place.with_name(place.name + _NEW), place.with_name(place.name + _OLD)
        new.mkdir()
        try:
            self._index_of_the_stored(vectors, new)
            self._blank_unset(new, vectors._params.space)
            with WriteRWLock(vectors._lock):
                vectors._persist()  # what Chroma notes beside an index: which passage has which place in it
                shutil.copyfile(vectors._get_metadata_file(), new / Path(vectors._get_metadata_file()).name)
                # The log is about to lose what is in these files, so a power cut must not take them.
                _to_the_disk(new)
                vectors.close_persistent_index()
                try:
                    os.replace(place, old)
                    os.replace(new, place)
                finally:
                    if not place.exists():
                        os.replace(old, place)
                    vectors._init_index(vectors._dimensionality)  # reads the one that is there
        finally:
            shutil.rmtree(new, ignore_errors=True)  # gone already, if all went well
        shutil.rmtree(old)

    @staticmethod
    def _index_of_the_stored(vectors: Any, folder: Path) -> None:
        """Write an index of what ``vectors`` has stored, without what is deleted, to ``folder``."""
        import hnswlib

        labels = list(vectors._label_to_id)
        index = hnswlib.Index(space=vectors._params.space, dim=vectors._dimensionality)
        index.init_index(
            max_elements=max(1000, int(len(labels) * vectors._params.resize_factor)), M=LINKS,
            ef_construction=vectors._params.construction_ef, is_persistent_index=True, persistence_location=str(folder),
        )
        index.set_num_threads(vectors._params.num_threads)
        if labels:
            index.add_items(np.array(vectors._index.get_items(labels), dtype=np.float32), labels)
        # One of fewer than two would not be written whole: random numbers fill it up, marked as deleted.
        # Chroma counts its places from 1, and there was a deleted one.
        unused = sorted({0, *vectors._index.get_ids_list()} - vectors._label_to_id.keys())
        for label in unused[:max(2 - len(labels), 0)]:
            index.add_items(np.random.default_rng().random((1, vectors._dimensionality), dtype=np.float32), [label])
            index.mark_deleted(label)
        index.persist_dirty()
        index.close_file_handles()

    def _finish_exchanges(self) -> None:
        """Where :meth:`_leave_out_deleted` was cut short, put the index in its place, or away what is not one."""
        for new in Path(self.persist_directory).glob(f"*{_NEW}"):
            place = new.with_name(new.name[:-len(_NEW)])
            if place.exists():  # it was still being made
                shutil.rmtree(new)
            else:
                os.replace(new, place)
        for old in Path(self.persist_directory).glob(f"*{_OLD}"):
            shutil.rmtree(old)

    @staticmethod
    def _blank_unset(folder: Path, space: str) -> None:
        """Zero what the index of the vectors wrote to its files in ``folder`` without having set it.

        It makes room for 1,000 vectors at once and writes that out as it got it from
        the system: over a megabyte of what this process had in memory before, which
        can be anyone's text.
        """
        header = folder / "header.bin"
        if not header.exists():
            return  # there never was a vector
        _, _, _, stored, size = struct.unpack("<i4Q", header.read_bytes()[:36])
        # A length for each vector, which is only ever set where they are made one long.
        lengths = 4 * stored if space == "cosine" else 0
        for name, used in (("data_level0.bin", stored * size), ("length.bin", lengths)):
            with open(header.with_name(name), "r+b") as file:
                file.seek(used)
                unset = len(file.read())
                file.seek(used)
                file.write(bytes(unset))

    def exchange(
        self,
        gone: Optional[Collection[str]],
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Sequence[Dict[str, Any]],
        ids: Sequence[str],
        version: Optional[int] = None,
    ) -> None:
        """See ``VectorStoreProtocol``. One call to Chroma is one transaction, so
        chunks that only come in are added in one, and anything else is a rebuild."""
        if gone is None:
            self.replace_documents(texts, embeddings, metadatas, ids)
        elif gone or len(ids) > self.client.get_max_batch_size():
            rebuild_without(self, gone, texts, embeddings, metadatas, ids)
        else:
            self.add_documents(texts, embeddings, metadatas, ids)

    def search(self, query_embedding, n_results=5, doc_ids: Optional[Collection[str]] = None):
        # Empty-store guard checks the COLLECTION, not the in-memory shadow.
        # A freshly reloaded VectorStore has self.documents=[] even when the
        # persisted collection holds data; the old shadow check would
        # short-circuit and silently break persistence.
        empty: Dict[str, List[Any]] = {"documents": [], "distances": [], "metadatas": [], "ids": []}
        try:
            total = self.collection.count()
        except Exception:  # the query below says what is wrong, if anything is: the collection can just have been replaced
            total = None
        if total == 0 or (doc_ids is not None and not doc_ids):
            return empty

        q_emb = query_embedding.tolist() if hasattr(query_embedding, "tolist") else list(query_embedding)
        n_results = max(1, int(n_results))
        if total is not None:
            n_results = min(n_results, total)  # asking for more than exists is an error in Chroma

        where = {"document_id": {"$in": sorted(doc_ids)}} if doc_ids is not None else None
        try:
            self._vector_index(self.collection)  # with the width of a search, whoever opened it
            res = self.collection.query(query_embeddings=[q_emb], n_results=n_results, where=where)
        except Exception as exc:
            if self.collection.id not in {collection.id for collection in self.client.list_collections()}:
                return empty  # replaced, and the store changed once more, while the caller was searching
            if not isinstance(exc, RuntimeError):
                raise
            return self._search_exactly(np.asarray(q_emb, dtype=np.float32), n_results, where)
        hits = {key: res.get(key, [[]])[0] for key in empty}
        # Chroma looks up the texts last: one that was deleted meanwhile comes back as null.
        there = [place for place, text in enumerate(hits["documents"]) if text is not None]
        return {key: [values[place] for place in there] for key, values in hits.items()}

    def _search_exactly(self, query: np.ndarray, n_results: int, where: Any) -> Dict[str, List[Any]]:
        """The nearest passages, by every vector there is.

        Chroma's index raises an error where it finds fewer than it is asked for. After a
        delete it can have no way left to some passages, and then every such search fails
        until something else changes. It takes a library so small that nearly all of it is
        asked for, so this is quick.
        """
        for _ in range(20):
            stored = self.collection.get(where=where, include=["documents", "metadatas"])
            if not stored["ids"]:
                return {"documents": [], "distances": [], "metadatas": [], "ids": []}
            vectors = self.get_embeddings(stored["ids"])
            if vectors is not None:
                break
            time.sleep(0.05)  # some of them are being deleted this moment
        else:
            raise RuntimeError("The stored vectors could not be read.")
        distances = ((vectors - query) ** 2).sum(axis=1)  # as Chroma measures: no collection here says otherwise
        nearest = np.argsort(distances, kind="stable")[:n_results].tolist()
        columns = {"documents": stored["documents"], "metadatas": stored["metadatas"], "ids": stored["ids"]}
        return {"distances": distances[nearest].tolist(), **{key: [column[i] for i in nearest] for key, column in columns.items()}}

    def get_embeddings(self, ids: Sequence[str]) -> Optional[np.ndarray]:
        """Return stored embeddings for ``ids`` as a float32 ``(n, d)`` array,
        aligned positionally to ``ids``; ``None`` if any are missing.

        ChromaDB's ``.get()`` neither preserves the requested order nor errors
        on unknown ids (it silently omits them), so we index the result by id
        and re-emit in the requested order, returning ``None`` on the first
        gap. Reads are batched to stay clear of backend per-query id limits on
        large corpora.
        """
        ids = list(ids)
        if not ids:
            return None
        try:
            by_id: Dict[str, Any] = {}
            batch = 1000
            for start in range(0, len(ids), batch):
                chunk = ids[start:start + batch]
                res = self.collection.get(ids=chunk, include=["embeddings"])
                got_ids = res.get("ids") or []
                got_embs = res.get("embeddings")
                if got_embs is None or len(got_embs) != len(got_ids):
                    return None
                for iid, emb in zip(got_ids, got_embs):
                    by_id[iid] = emb

            ordered = []
            for iid in ids:
                emb = by_id.get(iid)
                if emb is None:
                    return None
                ordered.append(emb)
            arr = np.asarray(ordered, dtype=np.float32)
            return arr if arr.ndim == 2 else None
        except Exception as exc:
            logger.warning("get_embeddings failed (%s); caller will recompute", why_not(exc))
            return None

    def records(self) -> List[Dict[str, Any]]:
        """Every stored chunk, oldest first, read back from disk. Where an earlier version replaced the passages of a file, it
        wrote the whole library anew by the ids, and that order stays."""
        out: List[Dict[str, Any]] = []
        batch = 2000
        while True:
            res = self.collection.get(include=["documents", "metadatas"], limit=batch, offset=len(out))
            ids = res.get("ids") or []
            texts = res.get("documents") or []
            metas = res.get("metadatas") or []
            out.extend(
                {"text": text, "chunk_id": cid, "metadata": dict(meta or {})}
                for cid, text, meta in zip(ids, texts, metas)
            )
            if len(ids) < batch:
                return self._in_order(out)

    def _in_order(self, records: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """``records`` in the order they were added in. Chroma sorts by the id, which is made of hashes, and its own interface
        does not say which came first. Its table does: the numbers of the rows go up. Should another version keep them in
        some other way, they stay as Chroma gave them, and the log says so once."""
        global _no_order_said
        file = Path(self.persist_directory).resolve() / "chroma.sqlite3"
        try:
            with closing(sqlite3.connect(f"{file.as_uri()}?mode=ro", timeout=60, uri=True)) as db:
                number = {str(chunk_id): int(row) for chunk_id, row in db.execute(
                    "SELECT embedding_id, id FROM embeddings WHERE segment_id IN (SELECT id FROM segments WHERE collection = ?)",
                    (str(self.collection.id),),
                )}
            return sorted(records, key=lambda record: number.get(record["chunk_id"], math.inf))
        except Exception as exc:
            if not _no_order_said:
                _no_order_said = True
                logger.warning("Chroma's table does not say in which order the passages were added, so they go by their ids: %s", why_not(exc))
            return records

    def delete(self, ids: Sequence[str], version: Optional[int] = None) -> bool:
        """See ``VectorStoreProtocol``. Nothing of these chunks is left in the folder
        afterwards, which takes most of the time, and the more the more is stored."""
        ids = list(ids)
        if not ids:
            return True
        self._sql("PRAGMA user_version = 0")
        for start in range(0, len(ids), 1000):
            part = ids[start:start + 1000]
            self.collection.delete(ids=part)
            # Chroma logs what it could not delete, and carries on.
            if self.collection.get(ids=part, include=[])["ids"]:
                raise RuntimeError("Not every passage could be deleted.")
        return self._cleared()

    def annotate(self, notes: Mapping[str, Mapping[str, Any]], version: Optional[int] = None) -> None:
        """See ``VectorStoreProtocol``. Chroma adds to the metadata it has."""
        ids = list(notes)
        for start in range(0, len(ids), 1000):
            part = ids[start:start + 1000]
            self.collection.update(ids=part, metadatas=[dict(notes[i]) for i in part])

    def get_stats(self):
        try:
            total = self.collection.count()
        except Exception as exc:
            total = len(self.documents)
            logger.warning(
                "The passages in %s could not be counted (%s); taken for the %d added since it was opened",
                self.persist_directory, why_not(exc), total,
            )
        return {
            "collection_name": self.collection_name,
            "num_documents": total,
            "embedding_dim": self.embedding_dim,
            "total_documents": total,
            "backend": "chromadb",
        }

    def close(self) -> None:
        """Close the files, so that the folder can be moved. The store is of no use after this."""
        system = release_chroma_folder(self.persist_directory)
        if system is not None:
            system.stop()


def release_chroma_folder(persist_directory: str) -> Any:
    """Make the next store on this folder open the files that are there then.

    ChromaDB keeps one client per folder for as long as the process lives. After
    the folder was removed or replaced, a new store would still be on the files
    that are gone, and fail ("attempt to write a readonly database"). Returns
    what had the folder open, if anything did: it stays open, so a search
    running on it can finish.
    """
    clients = sys.modules.get("chromadb.api.shared_system_client")  # not loaded: nothing is open
    return clients.SharedSystemClient._identifier_to_system.pop(persist_directory, None) if clients else None


# --------------------------------------------------------------------------- #
# Backend factory
# --------------------------------------------------------------------------- #


def make_vector_store(
    persist_directory: Optional[str] = None,
    collection_name: Optional[str] = None,
    backend: Optional[str] = None,
    **kwargs: Any,
) -> VectorStoreProtocol:
    """
    Construct a vector store using the configured backend.

    Args:
        persist_directory: Where to persist the index. Backend-specific defaults
            apply when omitted (ChromaDB → ``indices/chroma_db``; FAISS →
            ``indices/faiss``).
        collection_name: Logical collection name (matches ``settings.vector_store.collection_name``).
        backend: ``"chromadb"``, ``"faiss"`` or ``"database"`` (which uses none of the
            other arguments). Defaults to ``settings.vector_store.backend``.
        **kwargs: Backend-specific options forwarded to the implementation
            (e.g. ``index_type`` for FAISS).

    Returns:
        An object implementing :class:`src.interfaces.VectorStoreProtocol`.
    """
    cfg = get_settings().vector_store
    chosen = (backend or cfg.backend).lower()

    if chosen == "chromadb":
        return VectorStore(persist_directory=persist_directory, collection_name=collection_name)
    if chosen == "faiss":
        # Local import — FAISS only loaded when actually selected.
        from src.faiss_store import FAISSVectorStore

        return FAISSVectorStore(
            persist_directory=persist_directory,
            collection_name=collection_name,
            **kwargs,
        )
    if chosen == "database":
        from src.database_store import DatabaseVectorStore

        return DatabaseVectorStore()
    raise ValueError(f"Unknown vector store backend: {chosen!r}")
