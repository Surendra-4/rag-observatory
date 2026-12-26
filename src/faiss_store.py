"""
FAISS-backed vector store conforming to :class:`src.interfaces.VectorStoreProtocol`.

Default index type is HNSW (graph-based ANN) with cosine similarity via
inner product on normalized embeddings. Flat (exact) and IVF indexes are
also available via the ``index_type`` argument or ``RAG_VECTOR_STORE__FAISS_INDEX_TYPE``.
An IVF store holds its vectors in an exact Flat index until it has enough to
train its lists.

A search limited to some documents scores their own vectors, read back from the
index (approximations, where it compresses them): an approximate index returns
far fewer results than asked for, so filtering its ranking would miss a small
scope. Searches only read; anything a search needs is built when
vectors are written or loaded. Writes change the index in place, so they must
not overlap searches on the same object: the pipeline writes through a fresh
store and swaps it in.

Persistence layout::

    <persist_directory>/
      <collection>.faiss   -- binary FAISS index (faiss.write_index format)
      <collection>.json    -- sidecar: documents, metadatas, ids, dim, index_type

The sidecar is the source of truth for documents/metadata/ids; the FAISS
binary holds only embeddings + graph. Where only one of them is left, or one
cannot be read, the store opens with ``load_error`` set.

Internal state is **ID-first**: a string ID maps to a FAISS internal
position (0-indexed).
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any, Collection, Dict, List, Mapping, Optional, Sequence

import numpy as np

from src.config import get_settings
from src.interfaces import Embeddings
from src.logging_setup import get_logger, why_not
from src.ranking import best_first, products
from src.vector_store import rebuild_without

logger = get_logger(__name__)

SIDECAR_VERSION = 1

IVF_NLIST = 16
# FAISS warns when it trains on fewer than 39 points per list, and cannot train
# at all on fewer points than lists.
IVF_MIN_TRAINING_POINTS = 39 * IVF_NLIST


class FAISSVectorStore:
    """FAISS-backed vector store. Drop-in replacement for ``VectorStore``."""

    def __init__(
        self,
        persist_directory: Optional[str] = None,
        collection_name: Optional[str] = None,
        index_type: Optional[str] = None,
        hnsw_m: Optional[int] = None,
        hnsw_ef_construction: Optional[int] = None,
        hnsw_ef_search: Optional[int] = None,
        factory_string: Optional[str] = None,
        nprobe: Optional[int] = None,
        refine_k_factor: Optional[int] = None,
    ):
        # Lazy import — keeps `import src.*` cheap when FAISS isn't used.
        import faiss

        self._faiss = faiss

        cfg = get_settings().vector_store

        # Resolve persistence path. Tolerate Windows-style separators.
        if persist_directory is None:
            persist_directory = str(cfg.persist_directory.parent / "faiss")
        self.persist_directory: str = str(Path(str(persist_directory).replace("\\", "/")))
        Path(self.persist_directory).mkdir(parents=True, exist_ok=True)

        self.collection_name: str = collection_name or cfg.collection_name
        self.index_type: str = index_type or cfg.faiss_index_type

        self.hnsw_m: int = hnsw_m if hnsw_m is not None else cfg.faiss_hnsw_m
        self.hnsw_ef_construction: int = (
            hnsw_ef_construction if hnsw_ef_construction is not None else cfg.faiss_hnsw_ef_construction
        )
        self.hnsw_ef_search: int = (
            hnsw_ef_search if hnsw_ef_search is not None else cfg.faiss_hnsw_ef_search
        )

        # When set, the index is built via faiss.index_factory and the manual
        # hnsw/flat/ivf path is bypassed. ``nprobe`` is a search-time
        # tunable for IVF-family recipes, ``refine_k_factor`` for Refine ones.
        self.factory_string: Optional[str] = factory_string
        self.nprobe: Optional[int] = nprobe
        self.refine_k_factor: Optional[int] = refine_k_factor

        # Sidecar tables — ID-first.
        self.documents: List[str] = []
        self.metadatas: List[Dict[str, Any]] = []
        self.ids: List[str] = []
        self._id_to_pos: Dict[str, int] = {}
        # The positions of each document's chunks, so a scoped search costs the
        # same however much is stored for others.
        self._rows_of: Dict[Any, np.ndarray] = {}
        self.embedding_dim: int = 0
        self.index: Any = None  # built on first add or load
        self.build_seconds: float = 0.0  # what FAISS took for the last add, training included

        self._index_path = Path(self.persist_directory) / f"{self.collection_name}.faiss"
        self._sidecar_path = Path(self.persist_directory) / f"{self.collection_name}.json"
        # Only there while ``_persist`` puts new files in the place of these two.
        self._new_index_path = self._index_path.with_suffix(".faiss.tmp")
        self._new_sidecar_path = self._sidecar_path.with_suffix(".json.tmp")
        self._old_index_path = self._index_path.with_suffix(".faiss.old")
        self.settle()

        # Why the saved files could not be loaded, if they could not. They are
        # still on disk with people's passages in them, so the store must not
        # pass for an empty one: reading it says why, and adding to it is
        # refused, since that would write over them. Replacing or deleting the
        # collection is the way out.
        self.load_error: Optional[str] = None
        lost = [path.name for path in (self._index_path, self._sidecar_path) if not path.exists()]
        if not lost:
            try:
                self._load()
            except Exception as exc:
                logger.error("Failed to load FAISS index %s: %s", self._index_path, why_not(exc))
                self._reset_in_memory()
                self.load_error = f"{type(exc).__name__}: {exc}"
        elif len(lost) == 1:
            logger.error("Failed to load FAISS index %s: %s is missing", self._index_path, lost[0])
            self.load_error = f"its file {lost[0]} is missing"

    # ------------------------------------------------------------------ #
    # Internal helpers
    # ------------------------------------------------------------------ #

    def _reset_in_memory(self) -> None:
        self.documents = []
        self.metadatas = []
        self.ids = []
        self._id_to_pos = {}  # new objects, not cleared: replace_documents may restore the old ones
        self._rows_of = {}
        self.embedding_dim = 0
        self.index = None

    def _build_index(self, dim: int, n_vectors: int):
        """Construct a fresh FAISS index of the configured type, to hold
        ``n_vectors`` to start with.

        Recipes supply a ``factory_string`` for ``faiss.index_factory``;
        otherwise the plain hnsw/flat/ivf builders are used.
        """
        faiss = self._faiss

        if self.factory_string:
            idx = faiss.index_factory(dim, self.factory_string, faiss.METRIC_INNER_PRODUCT)
            if hasattr(idx, "hnsw"):
                idx.hnsw.efConstruction = self.hnsw_ef_construction
            self._apply_search_params(idx)
            return idx

        if self.index_type == "hnsw":
            idx = faiss.IndexHNSWFlat(dim, self.hnsw_m, faiss.METRIC_INNER_PRODUCT)
            idx.hnsw.efConstruction = self.hnsw_ef_construction
            idx.hnsw.efSearch = self.hnsw_ef_search
        elif self.index_type == "flat":
            idx = faiss.IndexFlatIP(dim)
        elif self.index_type == "ivf":
            if n_vectors < IVF_MIN_TRAINING_POINTS:
                # Too few vectors to train the lists, and few enough that an
                # exact search is cheap: add_documents switches to IVF later.
                return faiss.IndexFlatIP(dim)
            quantizer = faiss.IndexFlatIP(dim)
            idx = faiss.IndexIVFFlat(quantizer, dim, IVF_NLIST, faiss.METRIC_INNER_PRODUCT)
            # Lets vectors be read back by position. FAISS keeps it in step on
            # every add and saves it with the index, so a search never builds it.
            idx.make_direct_map()
        else:
            raise ValueError(f"Unsupported FAISS index_type: {self.index_type!r}")
        return idx

    def _apply_search_params(self, idx) -> None:
        """Apply efSearch / nprobe / k_factor to whatever sub-index supports
        them, and let an IVF give its vectors back by position.

        Composite factory indexes (e.g. IVF_HNSW, OPQ-IVF-PQ) hide their
        tunables behind wrappers; ``try_extract_index_ivf`` and the ``hnsw``
        attr let us reach them without knowing the exact topology."""
        faiss = self._faiss
        if hasattr(idx, "hnsw"):
            idx.hnsw.efSearch = self.hnsw_ef_search
        if self.refine_k_factor is not None and hasattr(idx, "k_factor"):
            idx.k_factor = self.refine_k_factor
        ivf = faiss.try_extract_index_ivf(idx)
        if ivf is None:
            return
        if self.nprobe is not None:
            ivf.nprobe = self.nprobe
        coarse = faiss.downcast_index(ivf.quantizer)
        if hasattr(coarse, "hnsw"):
            # A graph finds no more cells than it looks at, however many nprobe asks for.
            coarse.hnsw.efSearch = max(self.hnsw_ef_search, ivf.nprobe)
        ivf.make_direct_map()

    def _holds_exact_vectors(self) -> bool:
        """True when every stored vector reads back bit for bit: Flat, HNSW over
        Flat, IVF-Flat, and a compressed index refined with the full vectors.
        Not when the index disagrees with the sidecar."""
        faiss = self._faiss
        whole = (faiss.IndexFlat, faiss.IndexHNSWFlat, faiss.IndexIVFFlat, faiss.IndexRefineFlat)
        return isinstance(self.index, whole) and self.index.ntotal == len(self.ids)

    def _similarities(self, vectors: np.ndarray, query: np.ndarray) -> np.ndarray:
        """How close ``query`` is to each of ``vectors``, by the index's own measure."""
        if self.index.metric_type == self._faiss.METRIC_L2:
            return self._from_squared_distance(((vectors - query) ** 2).sum(axis=1))
        return products(vectors, query)

    @staticmethod
    def _from_squared_distance(distance: np.ndarray) -> np.ndarray:
        """The inner product of two unit vectors, from their squared L2 distance."""
        return 1 - distance / 2

    def _waiting_to_train_ivf(self) -> bool:
        """True for a plain IVF store whose vectors still sit in a Flat index."""
        return not self.factory_string and self.index_type == "ivf" and not isinstance(self.index, self._faiss.IndexIVF)

    def _note_rows(self, metadatas: Sequence[Dict[str, Any]], first: int) -> None:
        """Note which document each of these chunks is of; they start at position ``first``."""
        added: Dict[Any, List[int]] = {}
        for row, meta in enumerate(metadatas, start=first):
            doc = (meta or {}).get("document_id")
            if doc is not None:
                added.setdefault(doc, []).append(row)
        for doc, rows in added.items():
            new = np.array(rows, dtype=np.int64)
            self._rows_of[doc] = np.concatenate([self._rows_of[doc], new]) if doc in self._rows_of else new

    def _rows_in_scope(self, doc_ids: Collection[str]) -> np.ndarray:
        """Positions of the chunks of ``doc_ids``, in ingestion order."""
        rows = [self._rows_of[doc] for doc in set(doc_ids) if doc in self._rows_of]
        return np.sort(np.concatenate(rows)) if rows else np.zeros(0, dtype=np.int64)

    def _to_float32(self, embeddings: Embeddings) -> np.ndarray:
        """Coerce embeddings to a contiguous (n, d) float32 array."""
        arr = np.asarray(
            [e.tolist() if hasattr(e, "tolist") else list(e) for e in embeddings],
            dtype=np.float32,
        )
        if arr.ndim != 2:
            raise ValueError(f"embeddings must be 2D, got shape {arr.shape}")
        return np.ascontiguousarray(arr)

    def _persist(self) -> None:
        """Write both files beside the current ones, then put them in their place.
        A failure leaves the current ones, and so does a stop before the new
        sidecar is in its place (see :meth:`settle`)."""
        if self.index is None:
            return

        sidecar = {
            "version": SIDECAR_VERSION,
            "collection_name": self.collection_name,
            "dimension": self.embedding_dim,
            "index_type": self.index_type,
            "hnsw_m": self.hnsw_m,
            "hnsw_ef_construction": self.hnsw_ef_construction,
            "hnsw_ef_search": self.hnsw_ef_search,
            "factory_string": self.factory_string,
            "nprobe": self.nprobe,
            "refine_k_factor": self.refine_k_factor,
            "ids": self.ids,
            "documents": self.documents,
            "metadatas": self.metadatas,
        }
        try:
            self._faiss.write_index(self.index, str(self._new_index_path))
            with open(self._new_sidecar_path, "w", encoding="utf-8") as f:
                json.dump(sidecar, f, ensure_ascii=False)
            if self._index_path.exists():
                os.replace(self._index_path, self._old_index_path)
            else:
                self._sidecar_path.unlink(missing_ok=True)  # one that lost its index must not get this one
            os.replace(self._new_index_path, self._index_path)
            os.replace(self._new_sidecar_path, self._sidecar_path)
        finally:
            self.settle()

    def settle(self) -> bool:
        """Clear away what ``_persist`` left. The two files must belong together, so
        while the new sidecar is not in its place, the new index loses its own."""
        if self._new_sidecar_path.exists():
            if self._old_index_path.exists():
                os.replace(self._old_index_path, self._index_path)
            elif not self._sidecar_path.exists():  # they were to be the first
                self._index_path.unlink(missing_ok=True)
        cleaned = True
        for path in (self._new_sidecar_path, self._new_index_path, self._old_index_path):
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:  # nothing reads it, and the next change or start tries again
                logger.error("Could not remove %s, which holds what was deleted or replaced: %s", path, why_not(exc))
                cleaned = False
        return cleaned

    def holds(self, name: str) -> bool:
        """Whether anything is stored in this folder under ``name``, readable or not."""
        return any(file.name.startswith(f"{name}.") for file in Path(self.persist_directory).iterdir())

    def _load(self) -> None:
        """Restore index + sidecar from disk."""
        with open(self._sidecar_path, encoding="utf-8") as f:
            sidecar = json.load(f)

        if sidecar.get("version") != SIDECAR_VERSION:
            raise RuntimeError(f"Unsupported sidecar version: {sidecar.get('version')}")

        self.documents = sidecar["documents"]
        self.metadatas = sidecar["metadatas"]
        self.ids = sidecar["ids"]
        self._id_to_pos = {iid: i for i, iid in enumerate(self.ids)}
        self._note_rows(self.metadatas, first=0)
        self.embedding_dim = sidecar["dimension"]
        self.index_type = sidecar["index_type"]
        self.hnsw_m = sidecar.get("hnsw_m", self.hnsw_m)
        self.hnsw_ef_construction = sidecar.get("hnsw_ef_construction", self.hnsw_ef_construction)
        self.factory_string = sidecar.get("factory_string", self.factory_string)
        self.nprobe = sidecar.get("nprobe", self.nprobe)
        self.refine_k_factor = sidecar.get("refine_k_factor", self.refine_k_factor)

        self.index = self._faiss.read_index(str(self._index_path))
        # Re-apply current search-time tunables (not persisted as authoritative).
        if self.factory_string:
            self._apply_search_params(self.index)
        elif self.index_type == "hnsw" and hasattr(self.index, "hnsw"):
            self.index.hnsw.efSearch = self.hnsw_ef_search
        elif isinstance(self.index, self._faiss.IndexIVF):
            # A file saved before IVF stores kept a direct map has none. Build
            # it now, before any search can read it, never while one is reading.
            self.index.make_direct_map()

        logger.info(
            "Loaded FAISS index '%s' n=%d dim=%d type=%s",
            self.collection_name, len(self.documents), self.embedding_dim, self.index_type,
        )

    # ------------------------------------------------------------------ #
    # Public API (matches VectorStoreProtocol)
    # ------------------------------------------------------------------ #

    def add_documents(
        self,
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Optional[Sequence[Dict[str, Any]]] = None,
        ids: Optional[Sequence[str]] = None,
    ) -> None:
        if len(texts) == 0:
            return

        if self.load_error:
            raise RuntimeError(
                "The saved index could not be loaded, and adding to it would write over it. "
                f"Replace or delete it instead ({self.load_error})."
            )
        emb = self._to_float32(embeddings)
        n, dim = emb.shape

        if self.index is not None and self.embedding_dim != dim:
            raise ValueError(
                f"Embedding dimension mismatch: existing={self.embedding_dim}, new={dim}"
            )

        # Generate IDs / metadatas if absent.
        if ids is None:
            base = len(self.documents)
            ids_list = [f"id_{base + i}" for i in range(n)]
        else:
            ids_list = list(ids)
        if metadatas is None:
            meta_list = [{"source": "manual"} for _ in range(n)]
        else:
            meta_list = list(metadatas)

        if len(ids_list) != n or len(meta_list) != n or len(texts) != n:
            raise ValueError(
                f"Length mismatch: texts={len(texts)} ids={len(ids_list)} "
                f"metadatas={len(meta_list)} embeddings={n}"
            )

        index, batch = self.index, emb
        if index is None:
            index = self._build_index(dim, n)
        elif self._waiting_to_train_ivf() and index.ntotal + n >= IVF_MIN_TRAINING_POINTS:
            # Enough vectors to train the IVF lists now: build the index from
            # everything held so far, as if it had all come in one add.
            batch = np.vstack([index.reconstruct_n(0, index.ntotal), emb])
            index = self._build_index(dim, len(batch))

        started = time.perf_counter()
        # Trainable indexes (IVF / PQ / OPQ families, manual or factory-built)
        # must be trained before adds. Flat / HNSW report is_trained=True, so
        # this is a no-op for them.
        if not index.is_trained:
            index.train(batch)
            # Re-apply search params: training can rebuild internal sub-indexes.
            if self.factory_string:
                self._apply_search_params(index)

        index.add(batch)
        self.build_seconds = time.perf_counter() - started
        self.index = index
        self.embedding_dim = dim

        for text, meta, iid in zip(texts, meta_list, ids_list):
            self._id_to_pos[iid] = len(self.documents)
            self.documents.append(text)
            self.metadatas.append(meta)
            self.ids.append(iid)
        self._note_rows(meta_list, first=len(self.documents) - n)

        self._persist()
        logger.debug(
            "FAISS add: n=%d total=%d collection=%s", n, len(self.documents), self.collection_name
        )

    def replace_documents(
        self,
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Optional[Sequence[Dict[str, Any]]] = None,
        ids: Optional[Sequence[str]] = None,
    ) -> None:
        """Swap in new contents. The files on disk are only overwritten once the
        new index is built, and a failure restores the current one in memory."""
        current = dict(vars(self))
        self._reset_in_memory()
        self.load_error = None  # replacing is the way out of files that would not load
        try:
            self.add_documents(texts, embeddings, metadatas, ids)
        except Exception:
            vars(self).update(current)
            raise

    def search(
        self, query_embedding, n_results: int = 5, doc_ids: Optional[Collection[str]] = None,
    ) -> Dict[str, List[Any]]:
        if self.index is None or len(self.documents) == 0 or (doc_ids is not None and not doc_ids):
            return {"documents": [], "distances": [], "metadatas": [], "ids": []}

        q = query_embedding.tolist() if hasattr(query_embedding, "tolist") else list(query_embedding)
        q_arr = np.ascontiguousarray(np.asarray([q], dtype=np.float32))

        n_results = max(1, min(int(n_results), len(self.documents)))
        if doc_ids is not None and self.index.ntotal == len(self.ids):
            return self._search_scope(q_arr[0], n_results, doc_ids)
        # Otherwise a scoped search ranks everything and keeps what is in scope.
        # Only an index that disagrees with the sidecar gets here: it may not
        # hold every row of the scope, and an HNSW or IVF one may come back short.
        reach = len(self.documents) if doc_ids is not None else n_results
        sims, indices = self.index.search(q_arr, reach)
        if self.index.metric_type == self._faiss.METRIC_L2:
            # FAISS builds HNSW over PQ codes for L2 whatever it is asked for.
            sims = self._from_squared_distance(sims)

        documents: List[str] = []
        distances: List[float] = []
        metadatas: List[Dict[str, Any]] = []
        ids: List[str] = []
        for pos, sim in zip(indices[0], sims[0]):
            if pos < 0 or pos >= len(self.documents):
                # FAISS returns -1 for empty slots when fewer than n_results match.
                continue
            if doc_ids is not None and (self.metadatas[pos] or {}).get("document_id") not in doc_ids:
                continue
            if len(ids) == n_results:
                break
            documents.append(self.documents[pos])
            # Convert IP similarity → cosine distance for monotonicity parity
            # with downstream code that expects "smaller = closer".
            distances.append(float(1.0 - sim))
            metadatas.append(self.metadatas[pos])
            ids.append(self.ids[pos])

        return {"documents": documents, "distances": distances, "metadatas": metadatas, "ids": ids}

    def _search_scope(self, query: np.ndarray, n_results: int, doc_ids: Collection[str]) -> Dict[str, List[Any]]:
        """Score each of the scope's own vectors, as read back from the index:
        exact, unless the index compresses them.

        HNSW and IVF return far fewer results than asked for, so filtering
        their ranking can miss a small scope entirely. Reading back 10,000
        vectors takes about a millisecond.
        """
        rows = self._rows_in_scope(doc_ids)
        if not rows.size:
            return {"documents": [], "distances": [], "metadatas": [], "ids": []}
        index = self.index
        if isinstance(index, self._faiss.IndexPreTransform):
            # OPQ keeps its vectors rotated. Rotate the query once, as its own
            # search does: rotating each vector back takes 100 times as long.
            for i in range(index.chain.size()):
                query = index.chain.at(i).apply(query[None])[0]
            index = index.index
        # In blocks, so a scope of most of a large corpus never copies it all at once.
        sims = np.concatenate([
            self._similarities(index.reconstruct_batch(rows[start:start + 4096]), query)
            for start in range(0, rows.size, 4096)
        ])
        best = best_first(sims, n_results)  # rows come in ingestion order, so ties keep that order
        return {
            "documents": [self.documents[rows[i]] for i in best],
            "distances": [float(1.0 - sims[i]) for i in best],  # as in an unscoped search
            "metadatas": [self.metadatas[rows[i]] for i in best],
            "ids": [self.ids[rows[i]] for i in best],
        }

    def get_embeddings(self, ids: Sequence[str]) -> Optional[np.ndarray]:
        """Return stored embeddings for ``ids`` as a float32 ``(n, d)`` array,
        aligned positionally to ``ids``; ``None`` if any are missing or the
        index can't give vectors back losslessly.

        Flat, HNSW and IVF-Flat store whole vectors, and the default ingest-time
        store is one of those. So does an index refined with them. Any other that
        quantises (PQ, SQ) gives back only approximations, so it returns ``None``
        and the caller recomputes rather than seeding a new index with lossy
        vectors. Nothing is built here, so this is safe alongside concurrent
        searches.
        """
        ids = list(ids)
        if not ids or not self._holds_exact_vectors():
            return None
        try:
            positions: List[int] = []
            for iid in ids:
                pos = self._id_to_pos.get(iid)
                if pos is None:
                    return None
                positions.append(pos)
            arr = np.asarray(self.index.reconstruct_batch(np.asarray(positions, dtype=np.int64)), dtype=np.float32)
            return arr if arr.ndim == 2 else None
        except Exception as exc:
            logger.warning("FAISS get_embeddings failed (%s); caller will recompute", why_not(exc))
            return None

    def records(self) -> List[Dict[str, Any]]:
        """Every stored chunk, oldest first. Raises if the saved files could not
        be loaded: an empty list would say there is nothing, which is not known."""
        if self.load_error:
            raise RuntimeError(f"the saved index could not be loaded ({self.load_error})")
        return [
            {"text": text, "chunk_id": cid, "metadata": dict(meta or {})}
            for text, cid, meta in zip(self.documents, self.ids, self.metadatas)
        ]

    def delete(self, ids: Sequence[str], version: Optional[int] = None) -> bool:
        """See ``VectorStoreProtocol``. Rebuilds from the vectors that stay.

        Graph and inverted-file indexes cannot drop single vectors. Flat, HNSW
        and IVF-Flat hold the exact vectors, so nothing is lost, and the rebuild
        is a first add of only those vectors: a plain IVF store left with too
        few to train holds them in a Flat index, like any small IVF store. An
        index that holds only approximations of them refuses instead.
        """
        gone = set(ids) & set(self._id_to_pos)
        if not gone:
            return True
        if len(gone) == len(self._id_to_pos):
            return self.delete_collection()
        rebuild_without(self, gone, [], [], [], [])
        return self.settle()

    def exchange(
        self,
        gone: Optional[Collection[str]],
        texts: Sequence[str],
        embeddings: Embeddings,
        metadatas: Sequence[Dict[str, Any]],
        ids: Sequence[str],
        version: Optional[int] = None,
    ) -> None:
        """See ``VectorStoreProtocol``. Nothing goes without a rebuild (see :meth:`delete`)."""
        if gone is None:
            self.replace_documents(texts, embeddings, metadatas, ids)
        elif gone:
            rebuild_without(self, gone, texts, embeddings, metadatas, ids)
        else:
            self.add_documents(texts, embeddings, metadatas, ids)

    def annotate(self, notes: Mapping[str, Mapping[str, Any]], version: Optional[int] = None) -> None:
        """See ``VectorStoreProtocol``."""
        for iid, fields in notes.items():
            if iid in self._id_to_pos:
                pos = self._id_to_pos[iid]
                self.metadatas[pos] = {**(self.metadatas[pos] or {}), **fields}
        self._persist()

    def delete_collection(self, name: Optional[str] = None) -> bool:
        """Delete the files of a collection, if there are any. Raises if they stay."""
        target_name = name or self.collection_name
        for suffix in (".faiss", ".json"):
            (Path(self.persist_directory) / f"{target_name}{suffix}").unlink(missing_ok=True)
        self._reset_in_memory()
        self.load_error = None
        logger.info("FAISS collection '%s' deleted", target_name)
        return self.settle()

    def create_collection(self, reset: bool = False):
        """ChromaDB-style helper. Returns ``self`` for parity with ``VectorStore``."""
        if reset:
            self.delete_collection()
        return self

    def get_stats(self) -> Dict[str, Any]:
        return {
            "collection_name": self.collection_name,
            "num_documents": len(self.documents),
            "embedding_dim": self.embedding_dim,
            "total_documents": len(self.documents),
            "backend": "faiss",
            "index_type": self.index_type,
        }

    def __len__(self) -> int:
        return len(self.documents)
