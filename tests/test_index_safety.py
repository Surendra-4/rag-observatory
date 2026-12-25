"""Ingestion and index management must never lose documents that were searchable."""

from __future__ import annotations

from pathlib import Path

import pytest

from src.indexing import IndexManager, IndexProfile, IndexRegistry
from src.rag_pipeline import RAGPipeline

PENGUINS = "Penguins live in Antarctica."
CAMELS = "Camels live in deserts."


@pytest.fixture(params=["chromadb", "faiss"])
def rag(request, tmp_path, monkeypatch):
    from src.config import Settings

    settings = Settings()
    settings.vector_store.backend = request.param
    pipeline = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=settings)
    pipeline.ingest_documents([PENGUINS])
    return pipeline


def _top(rag, query):
    return rag.search(query, k=1)[0]["text"]


def test_duplicate_documents_in_one_batch(rag):
    rag.ingest_documents([CAMELS, CAMELS, PENGUINS], reset=True)
    assert _top(rag, "camels") == CAMELS
    assert _top(rag, "penguins") == PENGUINS
    assert len(rag.corpus) == 2


def test_failed_ingest_keeps_the_old_index(rag, monkeypatch):
    """A failure while writing vectors must not take the live corpus with it."""
    monkeypatch.setattr(type(rag.vector_store), "add_documents", _boom)
    with pytest.raises(RuntimeError, match="disk full"):
        rag.ingest_documents([CAMELS], reset=True)
    assert _top(rag, "penguins") == PENGUINS

    reloaded = RAGPipeline(index_dir=rag.index_dir, settings=rag.settings)
    stored = reloaded.vector_store.search(rag.embedder.encode(["penguins"])[0], n_results=5)
    assert stored["documents"] == [PENGUINS]


def _boom(*args, **kwargs):
    raise RuntimeError("disk full")


def test_unsupported_metadata_keeps_the_old_index(tmp_path):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([PENGUINS])
    with pytest.raises(ValueError):
        rag.ingest_documents([CAMELS], metadatas=[{"tags": ["a", "b"]}], reset=True)
    assert _top(rag, "penguins") == PENGUINS


def test_append_keeps_earlier_documents_fully_searchable(rag):
    assert rag.ingest_documents([CAMELS], reset=False) == 1
    hit = rag.search("penguins", k=1)[0]
    assert hit["text"] == PENGUINS
    assert hit["bm25_rank"] == 1 and hit["vector_rank"] == 1
    assert rag.document_count == 2

    assert rag.ingest_documents([PENGUINS], reset=False) == 0  # already indexed
    assert len(rag.corpus) == 2


def _activate_named_index(rag, tmp_path):
    manager = IndexManager(
        registry=IndexRegistry(path=tmp_path / "registry.json"), indices_root=tmp_path / "named",
    )
    texts, ids, metas = rag.iter_chunk_records()
    profile = IndexProfile(
        name="mine", backend="faiss", index_type="flat", embedding_model=rag.embedder.model_name,
    )
    manager.create_index(profile, texts, rag.get_corpus_embeddings(ids), metas, ids)
    rag.activate_named_index("mine", manager.load_index("mine"))
    return manager


def test_reingest_never_writes_into_a_named_index(rag, tmp_path):
    default_dir = Path(rag.vector_store.persist_directory)
    manager = _activate_named_index(rag, tmp_path)

    rag.ingest_documents([CAMELS], reset=True)
    assert Path(rag.vector_store.persist_directory) == default_dir
    assert len(manager.load_index("mine")) == 1  # untouched

    manager.delete_index("mine")
    assert _top(rag, "camels") == CAMELS


def test_reset_index_clears_the_default_store_only(rag, tmp_path):
    manager = _activate_named_index(rag, tmp_path)
    assert rag.reset_index() == 1

    assert rag.active_index_name is None
    assert rag.iter_chunk_records() == ([], [], [])
    assert rag.vector_store.search(rag.embedder.encode(["penguins"])[0])["documents"] == []
    assert len(manager.load_index("mine")) == 1
