"""
Unit tests for the FAISS-backed vector store.

Covers CRUD, multiple index types, persistence/reload, deletion, error
paths, and protocol conformance. Recall and latency comparisons against
ChromaDB live in tests/test_vector_store_parity.py.
"""

from __future__ import annotations

import tracemalloc
from pathlib import Path

import numpy as np
import pytest

from src.config import reset_settings_cache
from src.faiss_store import FAISSVectorStore
from src.interfaces import VectorStoreProtocol
from src.vector_store import make_vector_store

# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def _normalize(arr: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    return arr / norms


def _random_embeddings(n: int, dim: int = 384, seed: int = 0) -> np.ndarray:
    rng = np.random.RandomState(seed)
    return _normalize(rng.randn(n, dim).astype(np.float32))


# --------------------------------------------------------------------------- #
# Initialization
# --------------------------------------------------------------------------- #


class TestFAISSInitialization:
    def test_creates_persist_directory(self, tmp_path):
        target = tmp_path / "faiss_init"
        fs = FAISSVectorStore(persist_directory=str(target))
        assert target.exists()
        assert Path(fs.persist_directory) == target

    def test_default_index_type_is_hnsw(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        assert fs.index_type == "hnsw"

    def test_protocol_conformance(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        assert isinstance(fs, VectorStoreProtocol)

    def test_explicit_kwargs_override_settings(self, tmp_path):
        fs = FAISSVectorStore(
            persist_directory=str(tmp_path),
            index_type="flat",
            hnsw_m=8,
            hnsw_ef_construction=64,
            hnsw_ef_search=16,
        )
        assert fs.index_type == "flat"
        assert fs.hnsw_m == 8
        assert fs.hnsw_ef_construction == 64
        assert fs.hnsw_ef_search == 16

    def test_collection_name_default_from_settings(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        assert fs.collection_name == "documents"

    def test_windows_path_normalized(self, tmp_path):
        target = tmp_path / "win_path"
        fs = FAISSVectorStore(persist_directory=f"{tmp_path}\\win_path")
        # Either native or cleaned form should produce the same target.
        assert Path(fs.persist_directory).resolve() == target.resolve()


# --------------------------------------------------------------------------- #
# Document add / search
# --------------------------------------------------------------------------- #


class TestFAISSDocumentOps:
    @pytest.fixture
    def store(self, tmp_path):
        return FAISSVectorStore(persist_directory=str(tmp_path / "faiss_ops"))

    def test_add_single_document(self, store):
        embs = _random_embeddings(1)
        store.add_documents(["hello"], embs.tolist())
        assert store.get_stats()["total_documents"] == 1

    def test_add_multiple(self, store):
        embs = _random_embeddings(5)
        store.add_documents([f"d{i}" for i in range(5)], embs.tolist())
        assert store.get_stats()["total_documents"] == 5

    def test_add_with_explicit_ids_and_metadata(self, store):
        embs = _random_embeddings(3)
        store.add_documents(
            texts=["a", "b", "c"],
            embeddings=embs.tolist(),
            metadatas=[{"src": "x"}, {"src": "y"}, {"src": "z"}],
            ids=["doc-1", "doc-2", "doc-3"],
        )
        assert store.ids == ["doc-1", "doc-2", "doc-3"]
        assert store.metadatas[0]["src"] == "x"

    def test_auto_id_generation(self, store):
        embs = _random_embeddings(2)
        store.add_documents(["foo", "bar"], embs.tolist())
        assert store.ids[0].startswith("id_")
        assert len(set(store.ids)) == 2

    def test_default_metadata_when_omitted(self, store):
        embs = _random_embeddings(2)
        store.add_documents(["foo", "bar"], embs.tolist())
        assert all(m == {"source": "manual"} for m in store.metadatas)

    def test_numpy_array_inputs_accepted(self, store):
        embs = _random_embeddings(3)
        store.add_documents(["a", "b", "c"], embs)  # raw numpy, not list
        assert store.get_stats()["total_documents"] == 3

    def test_dim_mismatch_raises(self, store):
        store.add_documents(["a"], _random_embeddings(1, dim=384).tolist())
        with pytest.raises(ValueError):
            store.add_documents(["b"], _random_embeddings(1, dim=256).tolist())

    def test_length_mismatch_raises(self, store):
        embs = _random_embeddings(3)
        with pytest.raises(ValueError):
            store.add_documents(texts=["a", "b"], embeddings=embs.tolist())

    def test_search_returns_expected_shape(self, store):
        embs = _random_embeddings(5)
        store.add_documents([f"d{i}" for i in range(5)], embs.tolist())
        res = store.search(embs[0], n_results=3)
        # Phase 3.5+: ids field added alongside the original three.
        assert {"documents", "distances", "metadatas", "ids"}.issubset(res.keys())
        assert len(res["documents"]) == 3
        assert len(res["distances"]) == 3
        assert len(res["metadatas"]) == 3
        assert len(res["ids"]) == 3

    def test_search_returns_self_first(self, store):
        # A normalized vector queried against itself in a Flat index
        # should return itself at rank 1 with cosine similarity 1.
        store.index_type = "flat"
        embs = _random_embeddings(8)
        store.add_documents([f"doc_{i}" for i in range(8)], embs.tolist())
        res = store.search(embs[3], n_results=1)
        assert res["documents"][0] == "doc_3"
        # Distance = 1 - cos_sim → close to 0 for self-match.
        assert res["distances"][0] == pytest.approx(0.0, abs=1e-3)

    def test_search_empty_store_returns_empty(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path / "empty"))
        res = fs.search(np.zeros(384, dtype=np.float32), n_results=5)
        assert res["documents"] == []
        assert res["distances"] == []
        assert res["metadatas"] == []
        assert res["ids"] == []

    def test_search_n_results_clamped_to_corpus_size(self, store):
        embs = _random_embeddings(3)
        store.add_documents(["a", "b", "c"], embs.tolist())
        res = store.search(embs[0], n_results=100)
        assert len(res["documents"]) == 3


# --------------------------------------------------------------------------- #
# Persistence / reload
# --------------------------------------------------------------------------- #


class TestScopes:
    def test_finding_the_passages_of_a_document_does_not_look_at_everyone_elses(self, tmp_path):
        """How long a member's search takes would tell how much others have stored."""
        n = 50_000
        store = FAISSVectorStore(persist_directory=str(tmp_path), index_type="flat")
        store.add_documents(["words"] * n, np.ones((n, 2), dtype=np.float32), [
            {"document_id": "mine" if i % 10_000 == 7 else "also mine" if i % 10_000 == 3 else "theirs"} for i in range(n)
        ])
        tracemalloc.start()
        try:
            rows = store._rows_in_scope({"mine", "also mine", "nobody's"})
            _, most = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        assert rows.tolist() == [3, 7, 10_003, 10_007, 20_003, 20_007, 30_003, 30_007, 40_003, 40_007]  # ingestion order
        assert most < 5_000  # bytes: one for every passage stored would be 50,000

    def test_passages_added_later_are_found_under_their_own_document(self, tmp_path):
        """Counted from the first one again, a member would be shown somebody else's."""
        store = FAISSVectorStore(persist_directory=str(tmp_path), index_type="flat")
        for docs in (["mine", "theirs"], ["theirs", "mine", "new"]):
            store.add_documents([f"of {doc}" for doc in docs], _random_embeddings(len(docs)), [{"document_id": doc} for doc in docs])
        for doc, rows in {"mine": [0, 3], "theirs": [1, 2], "new": [4]}.items():
            assert store._rows_in_scope({doc}).tolist() == rows
            found = store.search(_random_embeddings(1)[0], n_results=5, doc_ids={doc})
            assert found["documents"] == [f"of {doc}"] * len(rows)


class TestFAISSPersistence:
    def test_index_and_sidecar_written(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        embs = _random_embeddings(4)
        fs.add_documents(["a", "b", "c", "d"], embs.tolist())
        assert (tmp_path / f"{fs.collection_name}.faiss").exists()
        assert (tmp_path / f"{fs.collection_name}.json").exists()

    def test_reload_restores_state(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        embs = _random_embeddings(6)
        fs.add_documents([f"d{i}" for i in range(6)], embs.tolist(), ids=[f"x{i}" for i in range(6)])

        del fs
        fs2 = FAISSVectorStore(persist_directory=str(tmp_path))
        assert len(fs2) == 6
        assert fs2.ids == [f"x{i}" for i in range(6)]
        assert fs2.documents == [f"d{i}" for i in range(6)]

    def test_reload_search_consistent(self, tmp_path):
        fs1 = FAISSVectorStore(persist_directory=str(tmp_path))
        embs = _random_embeddings(20)
        fs1.add_documents([f"d{i}" for i in range(20)], embs.tolist())
        before = fs1.search(embs[5], n_results=5)["documents"]

        fs2 = FAISSVectorStore(persist_directory=str(tmp_path))
        after = fs2.search(embs[5], n_results=5)["documents"]
        assert before == after

    def test_files_that_will_not_load_are_not_taken_for_an_empty_store(self, tmp_path):
        embs = _random_embeddings(3)
        first = FAISSVectorStore(persist_directory=str(tmp_path))
        first.add_documents(["a", "b", "c"], embs)
        sidecar = tmp_path / f"{first.collection_name}.json"
        good = sidecar.read_bytes()
        sidecar.write_text("{not valid json")
        saved = {p.name: p.read_bytes() for p in tmp_path.iterdir()}

        store = FAISSVectorStore(persist_directory=str(tmp_path))  # it still opens
        assert store.load_error and len(store) == 0
        # Reading it says why rather than "nothing here", and adding is refused:
        # it would write over files that still hold people's passages.
        with pytest.raises(RuntimeError, match="could not be loaded"):
            store.records()
        with pytest.raises(RuntimeError, match="could not be loaded"):
            store.add_documents(["d"], _random_embeddings(1, seed=1))
        assert {p.name: p.read_bytes() for p in tmp_path.iterdir()} == saved

        # Once the file is whole again, so is the store.
        sidecar.write_bytes(good)
        again = FAISSVectorStore(persist_directory=str(tmp_path))
        assert again.load_error is None and [r["text"] for r in again.records()] == ["a", "b", "c"]

    @pytest.mark.parametrize("lost", ["faiss", "json"])
    def test_a_store_that_lost_one_of_its_files_is_not_taken_for_an_empty_one(self, tmp_path, lost):
        first = FAISSVectorStore(persist_directory=str(tmp_path))
        first.add_documents(["a", "b", "c"], _random_embeddings(3))
        (tmp_path / f"{first.collection_name}.{lost}").unlink()
        [left] = tmp_path.iterdir()
        held = left.read_bytes()

        store = FAISSVectorStore(persist_directory=str(tmp_path))
        assert store.load_error and str(tmp_path) not in store.load_error
        with pytest.raises(RuntimeError, match="could not be loaded"):
            store.records()
        with pytest.raises(RuntimeError, match="could not be loaded"):
            store.add_documents(["d"], _random_embeddings(1, seed=1))
        assert left.read_bytes() == held  # the texts, where the vectors were lost

        store.replace_documents(["x"], _random_embeddings(1, seed=2))
        assert [r["text"] for r in FAISSVectorStore(persist_directory=str(tmp_path)).records()] == ["x"]

    def test_replacing_or_deleting_is_the_way_out_of_files_that_will_not_load(self, tmp_path):
        for way_out in ("replace", "delete"):
            folder = tmp_path / way_out
            first = FAISSVectorStore(persist_directory=str(folder))
            first.add_documents(["a", "b"], _random_embeddings(2))
            (folder / f"{first.collection_name}.json").write_text("{not valid json")
            store = FAISSVectorStore(persist_directory=str(folder))
            assert store.load_error
            if way_out == "replace":
                store.replace_documents(["x"], _random_embeddings(1, seed=2))
            else:
                store.delete_collection()
                store.add_documents(["x"], _random_embeddings(1, seed=2))
            assert store.load_error is None
            assert [r["text"] for r in FAISSVectorStore(persist_directory=str(folder)).records()] == ["x"]


class TestFAISSDeletion:
    def test_delete_clears_in_memory(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        fs.add_documents(["a", "b"], _random_embeddings(2).tolist())
        fs.delete_collection()
        assert len(fs) == 0
        assert fs.index is None

    def test_delete_removes_disk_artifacts(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        fs.add_documents(["a"], _random_embeddings(1).tolist())
        fs.delete_collection()
        assert not (tmp_path / f"{fs.collection_name}.faiss").exists()
        assert not (tmp_path / f"{fs.collection_name}.json").exists()

    def test_create_collection_with_reset(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        fs.add_documents(["a", "b"], _random_embeddings(2).tolist())
        fs.create_collection(reset=True)
        assert len(fs) == 0

    def test_search_after_delete_returns_empty(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        fs.add_documents(["a"], _random_embeddings(1).tolist())
        fs.delete_collection()
        res = fs.search(np.zeros(384, dtype=np.float32), n_results=5)
        assert res["documents"] == []


# --------------------------------------------------------------------------- #
# Multiple index types
# --------------------------------------------------------------------------- #


class TestIndexTypes:
    def test_flat_index_works(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path), index_type="flat")
        embs = _random_embeddings(10)
        fs.add_documents([f"d{i}" for i in range(10)], embs.tolist())
        res = fs.search(embs[2], n_results=3)
        assert res["documents"][0] == "d2"

    def test_hnsw_index_works(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path), index_type="hnsw")
        embs = _random_embeddings(50, seed=42)
        fs.add_documents([f"d{i}" for i in range(50)], embs.tolist())
        res = fs.search(embs[10], n_results=3)
        # Self should appear in the top-3 even at HNSW recall.
        assert "d10" in res["documents"]

    def test_ivf_index_works(self, tmp_path):
        # IVF requires more vectors to train sensibly; provide enough.
        fs = FAISSVectorStore(persist_directory=str(tmp_path), index_type="ivf")
        embs = _random_embeddings(100, seed=1)
        fs.add_documents([f"d{i}" for i in range(100)], embs.tolist())
        res = fs.search(embs[7], n_results=5)
        assert len(res["documents"]) > 0

    def test_ivf_reads_vectors_back_after_reload(self, tmp_path):
        # Enough vectors to train real IVF lists.
        fs = FAISSVectorStore(persist_directory=str(tmp_path), index_type="ivf")
        embs = _random_embeddings(700, dim=32, seed=3)
        ids = [f"c{i}" for i in range(700)]
        fs.add_documents([f"d{i}" for i in range(700)], embs, ids=ids)
        assert type(fs.index).__name__ == "IndexIVFFlat"
        # A file saved before IVF stores kept a direct map has none.
        fs.index.make_direct_map(False)
        fs._persist()

        reloaded = FAISSVectorStore(persist_directory=str(tmp_path))
        got = reloaded.get_embeddings(ids[::-7])
        assert got is not None and np.array_equal(got, embs[::-7])

    def test_quantising_factory_index_gives_no_vectors_back(self, tmp_path):
        # SQ8 keeps 8-bit approximations: never hand them out as the vectors.
        fs = FAISSVectorStore(persist_directory=str(tmp_path), factory_string="SQ8")
        embs = _random_embeddings(50, dim=32)
        fs.add_documents([f"d{i}" for i in range(50)], embs, ids=[f"c{i}" for i in range(50)])
        assert fs.get_embeddings(["c0", "c1"]) is None
        with pytest.raises(RuntimeError):
            fs.delete(["c0"])
        assert len(fs) == 50

    def test_unknown_index_type_raises(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path), index_type="bogus")
        with pytest.raises(ValueError):
            fs.add_documents(["a"], _random_embeddings(1).tolist())

# --------------------------------------------------------------------------- #
# Factory / config integration
# --------------------------------------------------------------------------- #


class TestFactoryDispatch:
    def test_factory_returns_chroma_by_default(self, tmp_path):
        from src.vector_store import VectorStore

        store = make_vector_store(persist_directory=str(tmp_path / "f1"), backend="chromadb")
        assert isinstance(store, VectorStore)

    def test_factory_returns_faiss_when_selected(self, tmp_path):
        store = make_vector_store(persist_directory=str(tmp_path / "f2"), backend="faiss")
        assert isinstance(store, FAISSVectorStore)

    def test_factory_picks_backend_from_settings(self, tmp_path, monkeypatch):
        monkeypatch.setenv("RAG_VECTOR_STORE__BACKEND", "faiss")
        reset_settings_cache()
        try:
            store = make_vector_store(persist_directory=str(tmp_path / "f3"))
            assert isinstance(store, FAISSVectorStore)
        finally:
            reset_settings_cache()

    def test_factory_unknown_backend_raises(self):
        with pytest.raises(ValueError):
            make_vector_store(backend="lucene")

    def test_factory_forwards_kwargs_to_faiss(self, tmp_path):
        store = make_vector_store(
            persist_directory=str(tmp_path / "f4"),
            backend="faiss",
            index_type="flat",
        )
        assert isinstance(store, FAISSVectorStore)
        assert store.index_type == "flat"


# --------------------------------------------------------------------------- #
# Stats
# --------------------------------------------------------------------------- #


class TestStats:
    def test_stats_after_add(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        fs.add_documents(["a", "b", "c"], _random_embeddings(3).tolist())
        stats = fs.get_stats()
        assert stats["total_documents"] == 3
        assert stats["embedding_dim"] == 384
        assert stats["backend"] == "faiss"
        assert stats["index_type"] == "hnsw"

    def test_stats_after_delete(self, tmp_path):
        fs = FAISSVectorStore(persist_directory=str(tmp_path))
        fs.add_documents(["a"], _random_embeddings(1).tolist())
        fs.delete_collection()
        stats = fs.get_stats()
        assert stats["total_documents"] == 0
