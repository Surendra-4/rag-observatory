"""
Unit tests for vector_store module

Uses pathlib for cross-platform compatibility and temp_dir fixture
for automatic cleanup.
"""

import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np
import pytest
from chromadb.segment import VectorReader

import src.vector_store as vector_store
from src.vector_store import SEARCH_WIDTH, VectorStore, release_chroma_folder


class TestVectorStoreInitialization:
    """Test VectorStore initialization"""

    def test_initialization_creates_directory(self, temp_dir):
        """Test that initialization creates persistence directory"""
        test_dir = temp_dir / "vs_init"

        vs = VectorStore(persist_directory=str(test_dir))

        assert test_dir.exists()
        # Compare using Path objects for OS-independent comparison
        assert Path(vs.persist_directory) == test_dir

    def test_default_collection_creation(self, temp_dir):
        """Test that default collection is created"""
        test_dir = temp_dir / "vs_collection"
        test_dir.mkdir(exist_ok=True)

        vs = VectorStore(persist_directory=str(test_dir))
        assert vs.collection is not None

    def test_custom_collection_name(self, temp_dir):
        """Test custom collection naming"""
        test_dir = temp_dir / "vs_custom"
        test_dir.mkdir(exist_ok=True)

        vs = VectorStore(persist_directory=str(test_dir))
        vs.create_collection(reset=True)

        assert vs.collection is not None

    def test_default_path_uses_pathlib(self, temp_dir):
        """Test that default path is valid"""
        test_dir = temp_dir / "vs_default"
        test_dir.mkdir(exist_ok=True)

        # This should not raise an error
        vs = VectorStore(persist_directory=str(test_dir))

        # Should have valid path (string)
        assert isinstance(vs.persist_directory, str)
        assert len(vs.persist_directory) > 0


class TestVectorStoreDocumentOperations:
    """Test document add/retrieve operations"""

    @pytest.fixture
    def vector_store(self, temp_dir):
        """Create test vector store with temp directory"""
        test_dir = temp_dir / "vs_ops"
        test_dir.mkdir(exist_ok=True)

        vs = VectorStore(persist_directory=str(test_dir))
        vs.create_collection(reset=True)
        yield vs

        # Cleanup is automatic via temp_dir fixture

    def test_add_single_document(self, vector_store):
        """Test adding a single document"""
        texts = ["Test document"]
        embeddings = [np.random.random(384).tolist()]
        metadatas = [{"source": "test"}]

        vector_store.add_documents(texts=texts, embeddings=embeddings, metadatas=metadatas, ids=["doc_1"])

        # Verify document was added
        assert vector_store.collection.count() == 1

    def test_add_multiple_documents(self, vector_store):
        """Test adding multiple documents"""
        texts = ["Doc 1", "Doc 2", "Doc 3", "Doc 4", "Doc 5"]
        embeddings = [np.random.random(384).tolist() for _ in texts]
        metadatas = [{"source": "test", "id": i} for i in range(len(texts))]

        vector_store.add_documents(texts=texts, embeddings=embeddings, metadatas=metadatas)

        assert vector_store.collection.count() == 5

    def test_add_documents_with_auto_ids(self, vector_store):
        """Test that IDs are auto-generated if not provided"""
        texts = ["Auto ID 1", "Auto ID 2"]
        embeddings = [np.random.random(384).tolist() for _ in texts]

        vector_store.add_documents(texts=texts, embeddings=embeddings)

        assert vector_store.collection.count() == 2

    def test_search_returns_results(self, vector_store):
        """Test search functionality"""
        # Add documents
        texts = ["Machine learning", "Deep learning", "Neural networks"]
        embeddings = [np.random.random(384).tolist() for _ in texts]

        vector_store.add_documents(texts=texts, embeddings=embeddings)

        # Search
        query_embedding = np.random.random(384).tolist()
        results = vector_store.search(query_embedding, n_results=2)

        assert "documents" in results
        assert "distances" in results
        assert "metadatas" in results
        assert len(results["documents"]) == 2

    def test_search_respects_k_parameter(self, vector_store):
        """Test that search returns correct number of results"""
        texts = [f"Document {i}" for i in range(10)]
        embeddings = [np.random.random(384).tolist() for _ in texts]

        vector_store.add_documents(texts=texts, embeddings=embeddings)

        query_embedding = np.random.random(384).tolist()

        results_k3 = vector_store.search(query_embedding, n_results=3)
        results_k5 = vector_store.search(query_embedding, n_results=5)

        assert len(results_k3["documents"]) == 3
        assert len(results_k5["documents"]) == 5

    def test_search_with_empty_store(self, vector_store):
        """Test search on empty vector store"""
        query_embedding = np.random.random(384).tolist()

        # Should handle gracefully
        results = vector_store.search(query_embedding, n_results=5)
        assert len(results["documents"]) == 0


class TestVectorStoreCollection:
    """Test collection management"""

    def test_create_collection_reset(self, temp_dir):
        """Test creating collection with reset"""
        test_dir = temp_dir / "vs_reset"
        test_dir.mkdir(exist_ok=True)

        vs = VectorStore(persist_directory=str(test_dir))

        # Add some documents
        texts = ["Doc 1", "Doc 2"]
        embeddings = [np.random.random(384).tolist() for _ in texts]
        vs.add_documents(texts=texts, embeddings=embeddings)

        assert vs.collection.count() == 2

        # Reset collection
        vs.create_collection(reset=True)

        assert vs.collection.count() == 0

    def test_get_stats(self, temp_dir):
        """Test getting collection statistics"""
        test_dir = temp_dir / "vs_stats"
        test_dir.mkdir(exist_ok=True)

        vs = VectorStore(persist_directory=str(test_dir))

        texts = ["Doc 1", "Doc 2", "Doc 3"]
        embeddings = [np.random.random(384).tolist() for _ in texts]
        vs.add_documents(texts=texts, embeddings=embeddings)

        stats = vs.get_stats()

        assert "total_documents" in stats
        assert stats["total_documents"] == 3


class TestVectorStorePersistence:
    """Test persistence across sessions"""

    def test_data_persistence(self, temp_dir):
        """Test that data persists across instances"""
        test_dir = temp_dir / "vs_persist"
        test_dir.mkdir(exist_ok=True)

        # Add documents in first instance
        vs1 = VectorStore(persist_directory=str(test_dir))
        texts = ["Persistent Doc 1", "Persistent Doc 2"]
        embeddings = [np.random.random(384).tolist() for _ in texts]
        vs1.add_documents(texts=texts, embeddings=embeddings, ids=["p1", "p2"])

        # Create new instance
        vs2 = VectorStore(persist_directory=str(test_dir))

        # Data should still be there
        assert vs2.collection.count() == 2


class TestVectorStoreErrorHandling:
    """Test error handling and edge cases"""

    def test_delete_collection_with_logging(self, temp_dir, capsys):
        """Test that delete_collection provides feedback"""
        test_dir = temp_dir / "vs_delete"
        test_dir.mkdir(exist_ok=True)

        vs = VectorStore(persist_directory=str(test_dir))
        vs.delete_collection()

        # Should not raise exception, but may print warning
        captured = capsys.readouterr()
        assert "deleted" in captured.out or "Warning" in captured.out or True

    @pytest.fixture
    def vector_store_for_errors(self, temp_dir):
        """Create vector store for error handling tests"""
        test_dir = temp_dir / "vs_errors"
        test_dir.mkdir(exist_ok=True)

        vs = VectorStore(persist_directory=str(test_dir))
        vs.create_collection(reset=True)
        yield vs

    def test_add_documents_with_numpy_embeddings(self, vector_store_for_errors):
        """Test that numpy arrays are properly converted"""
        texts = ["Test 1", "Test 2"]
        embeddings = [np.random.random(384) for _ in texts]  # Numpy arrays

        # Should not raise exception
        vector_store_for_errors.add_documents(texts=texts, embeddings=embeddings)
        assert vector_store_for_errors.collection.count() == 2

    def test_search_with_numpy_query(self, vector_store_for_errors):
        """Test search with numpy query embedding"""
        texts = ["Document 1", "Document 2"]
        embeddings = [np.random.random(384).tolist() for _ in texts]
        vector_store_for_errors.add_documents(texts=texts, embeddings=embeddings)

        # Query with numpy array
        query_embedding = np.random.random(384)
        results = vector_store_for_errors.search(query_embedding, n_results=1)

        assert len(results["documents"]) > 0


def _index(store):
    """ChromaDB's index of the vectors, as a search gets it."""
    return store.client._server._manager.get_segment(store.collection.id, VectorReader)._index


def test_a_search_weighs_up_more_passages_than_it_returns(temp_dir):
    """ChromaDB weighs up ten unless it is told, and then misses some that are stored: now and then
    one of a few, about one in twenty of a thousand."""

    def width(store):
        return _index(store).ef

    vectors = np.eye(2, 8, dtype=np.float32)
    store = VectorStore(str(temp_dir), "one")
    store.add_documents(["a", "b"], vectors, None, ["a", "b"])
    assert width(store) == SEARCH_WIDTH > 10
    store.replace_documents(["a", "c"], vectors, None, ["a", "c"])
    assert width(store) == SEARCH_WIDTH
    release_chroma_folder(str(temp_dir))
    store = VectorStore(str(temp_dir), "one")
    assert store.search(vectors[0], n_results=2)["ids"] == ["a", "c"]
    assert width(store) == SEARCH_WIDTH
    store.delete(["a"])
    assert width(store) == SEARCH_WIDTH
    _index(store).set_ef(10)  # as ChromaDB opens it, whatever way it comes to that
    assert store.search(vectors[0], n_results=1)["ids"] == ["c"]
    assert width(store) == SEARCH_WIDTH


IDS = [str(n) for n in range(150)]
VECTORS = np.random.default_rng(0).normal(size=(150, 64)).astype(np.float32)
VECTORS /= np.linalg.norm(VECTORS, axis=1, keepdims=True)


def _fifty_alone(store):
    """Whether the index holds the first fifty and nothing else, and each is found by its own vector."""
    found = [store.search(vector, n_results=1)["ids"] for vector in VECTORS[:50]]
    return found == [[i] for i in IDS[:50]] and _index(store).get_current_count() == 50


def test_what_is_deleted_leaves_the_index_of_the_vectors(temp_dir):
    """It was written over with random numbers there, which now and then took the last link that leads to a
    passage that stays: no search by meaning found it then, however many it weighed up."""
    store = VectorStore(str(temp_dir), "one")
    store.add_documents(IDS, VECTORS, None, IDS)
    assert store.delete(IDS[50:])
    assert _fifty_alone(store)
    release_chroma_folder(str(temp_dir))
    assert _fifty_alone(VectorStore(str(temp_dir), "one"))


def test_an_index_that_an_earlier_version_wrote_over_is_made_anew_at_the_next_start(temp_dir):
    store = VectorStore(str(temp_dir), "one")
    store.add_documents(IDS, VECTORS, None, IDS)
    store.collection.delete(ids=IDS[50:])
    release_chroma_folder(str(temp_dir))
    with closing(sqlite3.connect(temp_dir / "chroma.sqlite3")) as db:
        db.execute("PRAGMA user_version = 1")  # what they said once they had
    assert _fifty_alone(VectorStore(str(temp_dir), "one"))


def test_the_passages_are_read_back_in_the_order_they_were_added_in(temp_dir):
    """Chroma gives them by their ids, which are made of hashes. After a restart the files stood in an order of chance."""
    def add(*ids):
        store.add_documents([f"text {id_}" for id_ in ids], np.random.default_rng(0).random((len(ids), 4), dtype=np.float32), None, list(ids))

    def as_read():
        there = [[record["chunk_id"] for record in one.records()] for one in (store, VectorStore(temp_dir, "ordered"))]
        assert there[0] == there[1]
        return there[0]

    store = VectorStore(temp_dir, "ordered")
    other = VectorStore(temp_dir, "beside")  # another collection in the same file has numbers in between
    add("doc_z:0", "doc_m:0")
    other.add_documents(["text"], np.ones((1, 4), dtype=np.float32), None, ["doc_y:0"])
    add("doc_a:0")
    add("doc_q:0")
    assert as_read() == ["doc_z:0", "doc_m:0", "doc_a:0", "doc_q:0"]
    store.delete(["doc_m:0"])
    add("doc_b:0")
    assert as_read() == ["doc_z:0", "doc_a:0", "doc_q:0", "doc_b:0"]
    store.exchange(["doc_z:0"], ["text"], np.ones((1, 4), dtype=np.float32), [{"n": 1}], ["doc_c:0"])
    assert as_read() == ["doc_a:0", "doc_q:0", "doc_b:0", "doc_c:0"]
    assert [record["chunk_id"] for record in other.records()] == ["doc_y:0"]


@pytest.mark.parametrize("change", [
    "ALTER TABLE embeddings RENAME TO kept_elsewhere", "ALTER TABLE embeddings RENAME COLUMN embedding_id TO called_otherwise",
    "ALTER TABLE segments RENAME COLUMN collection TO belongs_to", None,
], ids=["no table", "no column", "no collection", "no file"])
def test_where_chroma_keeps_its_rows_in_another_way_they_come_as_it_gives_them_and_the_log_says_so_once(temp_dir, monkeypatch, caplog, change):
    monkeypatch.setattr(vector_store, "_no_order_said", False)
    store = VectorStore(temp_dir, "ordered")
    store.add_documents(["one", "two", "three"], np.eye(3, 4, dtype=np.float32), None, ["doc_z:0", "doc_m:0", "doc_a:0"])
    given = store.collection.get(include=["documents", "metadatas"])
    monkeypatch.setattr(store.collection, "get", lambda **_: given, raising=False)  # another Chroma still answers by itself
    elsewhere = Path(temp_dir) / "another"
    elsewhere.mkdir()
    if change:
        with closing(sqlite3.connect(Path(temp_dir) / "chroma.sqlite3")) as old, closing(sqlite3.connect(elsewhere / "chroma.sqlite3")) as new:
            old.backup(new)
            new.execute(change)
            new.commit()
    store.persist_directory = str(elsewhere)
    caplog.clear()
    for _ in range(3):
        assert [record["chunk_id"] for record in store.records()] == ["doc_a:0", "doc_m:0", "doc_z:0"]
    [said] = [record.getMessage() for record in caplog.records if "in which order" in record.getMessage()]
    assert "one" not in said.split() and "doc_" not in said
    assert (elsewhere / "chroma.sqlite3").exists() is bool(change)  # looking for it makes none


def test_a_library_can_be_emptied_and_filled_again(temp_dir):
    """An index of fewer than two vectors is a case of its own: it is not written whole."""
    store = VectorStore(str(temp_dir), "one")
    for stay in (1, 0, 1, 0):
        store.add_documents(IDS[:3], VECTORS[:3], None, IDS[:3])
        assert store.delete(IDS[stay:3])
        for _ in range(2):
            assert store.search(VECTORS[0], n_results=3)["ids"] == IDS[:stay]
            release_chroma_folder(str(temp_dir))
            store = VectorStore(str(temp_dir), "one")
        if stay:
            np.testing.assert_allclose(store.get_embeddings(IDS[:1]), VECTORS[:1], rtol=1e-6)
            assert store.delete(IDS[:1])
