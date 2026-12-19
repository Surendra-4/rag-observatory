"""
FAISS-backed vector store conforming to :class:`src.interfaces.VectorStoreProtocol`.

Default index type is HNSW (graph-based ANN) with cosine similarity via
inner product on normalized embeddings. Flat (exact) and IVF indexes are
also available via the ``index_type`` argument or ``VFR_VECTOR_STORE__FAISS_INDEX_TYPE``.
An IVF store holds its vectors in an exact Flat index until it has enough to
train its lists.

A search limited to some documents scores their own vectors exactly when the
index can give them back unchanged (Flat, HNSW, plain IVF): an approximate
index returns far fewer results than asked for, so filtering its ranking would
miss a small scope. Searches only read; anything a search needs is built when
vectors are written or loaded. Writes change the index in place, so they must
not overlap searches on the same object: the pipeline writes through a fresh
store and swaps it in.

Persistence layout::

    <persist_directory>/
      <collection>.faiss   -- binary FAISS index (faiss.write_index format)
      <collection>.json    -- sidecar: documents, metadatas, ids, dim, index_type

The sidecar is the source of truth for documents/metadata/ids; the FAISS
binary holds only embeddings + graph. On reload, both files must be
present and consistent. Inconsistent state → fresh empty index.

Internal state is **ID-first**: a string ID maps to a FAISS internal
position (0-indexed). This positions us for the planned chunk-id /
document-id migration without restructuring later.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Collection, Dict, List, Optional, Sequence

import numpy as np

from src.config import get_settings
from src.interfaces import Embeddings
from src.logging_setup import get_logger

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
        # tunable for IVF-family recipes.
        self.factory_string: Optional[str] = factory_string
        self.nprobe: Optional[int] = nprobe

        # Sidecar tables — ID-first.
        self.documents: List[str] = []
        self.metadatas: List[Dict[str, Any]] = []
        self.ids: List[str] = []
        self._id_to_pos: Dict[str, int] = {}
        # Each document id gets a small integer code, so a scoped search picks
        # its rows with integer operations; -1 marks a chunk without one.
        self._doc_code: Dict[Any, int] = {}
        self._doc_codes: np.ndarray = np.zeros(0, dtype=np.int64)  # per position
        self.embedding_dim: int = 0
        self.index: Any = None  # built on first add or load

        self._index_path = Path(self.persist_directory) / f"{self.collection_name}.faiss"
        self._sidecar_path = Path(self.persist_directory) / f"{self.collection_name}.json"

        # Why the saved files could not be loaded, if they could not. They are
        # still on disk with people's passages in them, so the store must not
        # pass for an empty one: reading it says why, and adding to it is
        # refused, since that would write over them. Replacing or deleting the
        # collection is the way out.
        self.load_error: Optional[str] = None
        if self._index_path.exists() and self._sidecar_path.exists():
            try:
                self._load()
            except Exception as exc:
                logger.error("Failed to load FAISS index %s: %s", self._index_path, exc)
                self._reset_in_memory()
                self.load_error = f"{type(exc).__name__}: {exc}"

    # ------------------------------------------------------------------ #
    # Internal helpers
    # ------------------------------------------------------------------ #

    def _reset_in_memory(self) -> None:
        self.documents = []
        self.metadatas = []
        self.ids = []
        self._id_to_pos = {}
        self._doc_code = {}  # new objects, not cleared: replace_documents may restore the old ones
        self._doc_codes = np.zeros(0, dtype=np.int64)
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
        """Apply efSearch / nprobe to whatever sub-index supports them.

        Composite factory indexes (e.g. IVF_HNSW, OPQ-IVF-PQ) hide their
        tunables behind wrappers; ``extract_index_ivf`` and the ``hnsw`` attr
        let us reach them without knowing the exact topology."""
        faiss = self._faiss
        # HNSW depth (plain HNSW or HNSW coarse quantizer).
        if hasattr(idx, "hnsw"):
            try:
                idx.hnsw.efSearch = self.hnsw_ef_search
            except Exception:  # pragma: no cover - defensive
                pass
        # IVF nprobe.
        if self.nprobe is not None:
            try:
                ivf = faiss.extract_index_ivf(idx)
                ivf.nprobe = self.nprobe
            except Exception:
                # Not an IVF index, or extraction unsupported — ignore.
                pass

    def _holds_exact_vectors(self) -> bool:
        """True when every stored vector reads back bit for bit: Flat, HNSW
        (whose storage is Flat) and the plain IVF-Flat built here. An index
        built from a ``factory_string`` may quantise (PQ, SQ), so it never
        counts; nor does an index that disagrees with the sidecar."""
        return (
            self.index is not None
            and not self.factory_string
            and self.index_type in ("flat", "hnsw", "ivf")
            and self.index.ntotal == len(self.ids)
        )

    def _waiting_to_train_ivf(self) -> bool:
        """True for a plain IVF store whose vectors still sit in a Flat index."""
        return not self.factory_string and self.index_type == "ivf" and not isinstance(self.index, self._faiss.IndexIVF)

    def _code_documents(self, metadatas: Sequence[Dict[str, Any]]) -> np.ndarray:
        """The document code of each chunk, giving new document ids new codes."""
        return np.array([
            -1 if doc is None else self._doc_code.setdefault(doc, len(self._doc_code))
            for doc in ((meta or {}).get("document_id") for meta in metadatas)
        ], dtype=np.int64)

    def _rows_in_scope(self, doc_ids: Collection[str]) -> np.ndarray:
        """Positions of the chunks of ``doc_ids``, in ingestion order."""
        codes = [self._doc_code[doc] for doc in doc_ids if doc in self._doc_code]
        # One flag per code, plus a last one that stays False: code -1 reads it.
        wanted = np.zeros(len(self._doc_code) + 1, dtype=bool)
        wanted[codes] = True
        return np.flatnonzero(wanted[self._doc_codes])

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
        """Atomic-ish persist: write to .tmp then rename."""
        if self.index is None:
            return

        tmp_index = self._index_path.with_suffix(self._index_path.suffix + ".tmp")
        tmp_sidecar = self._sidecar_path.with_suffix(self._sidecar_path.suffix + ".tmp")

        self._faiss.write_index(self.index, str(tmp_index))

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
            "ids": self.ids,
            "documents": self.documents,
            "metadatas": self.metadatas,
        }
        with open(tmp_sidecar, "w", encoding="utf-8") as f:
            json.dump(sidecar, f, ensure_ascii=False)

        os.replace(tmp_index, self._index_path)
        os.replace(tmp_sidecar, self._sidecar_path)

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
        self._doc_code = {}
        self._doc_codes = self._code_documents(self.metadatas)
        self.embedding_dim = sidecar["dimension"]
        self.index_type = sidecar["index_type"]
        self.hnsw_m = sidecar.get("hnsw_m", self.hnsw_m)
        self.hnsw_ef_construction = sidecar.get("hnsw_ef_construction", self.hnsw_ef_construction)
        self.factory_string = sidecar.get("factory_string", self.factory_string)
        self.nprobe = sidecar.get("nprobe", self.nprobe)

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

        # Trainable indexes (IVF / PQ / OPQ families, manual or factory-built)
        # must be trained before adds. Flat / HNSW report is_trained=True, so
        # this is a no-op for them.
        if not index.is_trained:
            index.train(batch)
            # Re-apply search params: training can rebuild internal sub-indexes.
            if self.factory_string:
                self._apply_search_params(index)

        index.add(batch)
        self.index = index
        self.embedding_dim = dim

        for text, meta, iid in zip(texts, meta_list, ids_list):
            self._id_to_pos[iid] = len(self.documents)
            self.documents.append(text)
            self.metadatas.append(meta)
            self.ids.append(iid)
        self._doc_codes = np.concatenate([self._doc_codes, self._code_documents(meta_list)])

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
        if doc_ids is not None and self._holds_exact_vectors():
            return self._search_scope(q_arr[0], n_results, doc_ids)
        # Otherwise a scoped search ranks everything and keeps what is in scope.
        # Only indexes built from a factory_string get here: their vectors may
        # be quantised, so reading them back would not be exact either. This is
        # exact for a Flat recipe, but HNSW and IVF recipes return far fewer
        # results than asked for, so a small scope may come back short.
        reach = len(self.documents) if doc_ids is not None else n_results
        sims, indices = self.index.search(q_arr, reach)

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
        """Score the scope's own vectors, read back from the index, exactly.

        HNSW and IVF return far fewer results than asked for, so filtering
        their ranking can miss a small scope entirely. Reading back 10,000
        vectors takes about a millisecond.
        """
        rows = self._rows_in_scope(doc_ids)
        if not rows.size:
            return {"documents": [], "distances": [], "metadatas": [], "ids": []}
        # In blocks, so a scope of most of a large corpus never copies it all at once.
        sims = np.concatenate([
            self.index.reconstruct_batch(rows[start:start + 4096]) @ query for start in range(0, rows.size, 4096)
        ])
        # Rows come in ingestion order and the sort is stable, so ties keep that order.
        best = np.argsort(-sims, kind="stable")[:n_results]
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

        Flat, HNSW and the plain IVF-Flat built here store whole vectors, and
        the default ingest-time store is one of those. An index built from a
        ``factory_string`` may quantise (PQ, SQ) and give back only
        approximations, so it returns ``None`` and the caller recomputes rather
        than seeding a new index with lossy vectors. Nothing is built here, so
        this is safe alongside concurrent searches.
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
            logger.warning("FAISS get_embeddings failed (%s); caller will recompute", exc)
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

    def delete(self, ids: Sequence[str]) -> None:
        """Remove chunks by rebuilding from the vectors that stay.

        Graph and inverted-file indexes cannot drop single vectors. Flat, HNSW
        and plain IVF hold the exact vectors, so nothing is lost, and the
        rebuild is a first add of only those vectors: an IVF store left with
        too few to train holds them in a Flat index, like any small IVF store.
        An index built from a ``factory_string`` may only hold approximations
        and refuses instead.
        """
        gone = set(ids) & set(self._id_to_pos)
        if not gone:
            return
        keep = [i for i, cid in enumerate(self.ids) if cid not in gone]
        if not keep:
            self.delete_collection()
            return
        vectors = self.get_embeddings([self.ids[i] for i in keep])
        if vectors is None:
            raise RuntimeError("This index type cannot remove single vectors; rebuild it instead.")
        self.replace_documents(
            [self.documents[i] for i in keep], vectors,
            [self.metadatas[i] for i in keep], [self.ids[i] for i in keep],
        )

    def delete_collection(self, name: Optional[str] = None) -> None:
        target_name = name or self.collection_name
        self._reset_in_memory()
        self.load_error = None
        # Drop disk artifacts for the target collection.
        index_path = Path(self.persist_directory) / f"{target_name}.faiss"
        sidecar_path = Path(self.persist_directory) / f"{target_name}.json"
        try:
            if index_path.exists():
                index_path.unlink()
            if sidecar_path.exists():
                sidecar_path.unlink()
            logger.info("FAISS collection '%s' deleted", target_name)
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning("Could not delete FAISS collection '%s': %s", target_name, exc)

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
