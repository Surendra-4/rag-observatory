"""A library that an earlier version stored is still there after an update.

On the disk of a server a library is stored under a name, and the default was another
one before. A server that went by today's alone would open an empty library beside the
one that holds people's files.
"""

from __future__ import annotations

import logging
import sqlite3
from pathlib import Path
from string import ascii_lowercase
from typing import Any, Callable, Iterator, Set

import numpy as np
import pytest
from chromadb import Collection

import src.rag_pipeline as rag_pipeline
from src.config import Settings, VectorStoreSettings
from src.rag_pipeline import RAGPipeline

BEFORE, NOW = "vectorflow_docs", "documents"
PENGUINS = "Penguins live in Antarctica and eat fish."
CAMELS = "Camels live in deserts and store fat in their humps."

Open = Callable[..., RAGPipeline]
in_chroma = pytest.mark.parametrize("start", ["chromadb"], indirect=True)
in_faiss = pytest.mark.parametrize("start", ["faiss"], indirect=True)


class _Letters:
    """An embedding model that counts letters: quick, and it tells these texts apart."""

    model_name, dimension = "letters", len(ascii_lowercase)

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        pass

    def encode(self, texts: Any, show_progress: bool = False, input_type: Any = None, **kwargs: Any) -> np.ndarray:
        texts = [texts] if isinstance(texts, str) else list(texts)
        counts = np.array([[1 + text.lower().count(letter) for letter in ascii_lowercase] for text in texts], dtype=np.float32)
        return counts / np.linalg.norm(counts, axis=1, keepdims=True)


@pytest.fixture(params=["chromadb", "faiss"])
def start(request, tmp_path, monkeypatch) -> Iterator[Open]:
    """Start a server on this disk. ``collection_name=BEFORE`` makes it one of an earlier version."""
    monkeypatch.setattr(rag_pipeline, "Embedder", _Letters)

    def _start(**named: str) -> RAGPipeline:
        settings = Settings(vector_store=VectorStoreSettings(backend=request.param, **named))
        return RAGPipeline(index_dir=str(tmp_path), settings=settings, enable_reranker=False, enable_expansion=False)

    yield _start


def _stored(rag: RAGPipeline) -> Set[str]:
    """The names there are passages under."""
    if hasattr(rag.vector_store, "client"):
        return {collection.name for collection in rag.vector_store.client.list_collections() if collection.count()}
    return {file.stem for file in Path(rag._default_store_dir).iterdir()}


def test_an_update_finds_the_library_and_goes_on_with_it(start, caplog):
    with caplog.at_level(logging.INFO):
        start(collection_name=BEFORE).ingest_documents([PENGUINS])
        updated = start()
        assert updated.corpus == [PENGUINS]
        assert [found["text"] for found in updated.search("penguins", k=1)] == [PENGUINS]
        updated.ingest_documents([CAMELS], reset=False)
    said = "The library on this disk was stored by an earlier version, under the name vectorflow_docs. It stays there and is used as before."
    assert [record.getMessage() for record in caplog.records].count(said) == 1

    assert _stored(updated) == {BEFORE}
    assert set(start().corpus) == {PENGUINS, CAMELS}
    assert set(start(collection_name=BEFORE).corpus) == {PENGUINS, CAMELS}  # for someone who goes back to that version


def test_the_next_library_has_the_new_name(start, caplog):
    start(collection_name=BEFORE).ingest_documents([PENGUINS])
    rag = start()
    rag.reset_index()
    caplog.clear()
    with caplog.at_level(logging.INFO):
        rag.ingest_documents([CAMELS], reset=False)
        assert start().corpus == [CAMELS]
    assert _stored(rag) == {NOW}
    assert BEFORE not in caplog.text


def test_of_two_libraries_the_one_with_the_new_name_counts_and_deleting_everything_takes_both(start):
    start().ingest_documents([CAMELS])
    start(collection_name=BEFORE).ingest_documents([PENGUINS])  # someone went back to an earlier version for a while
    rag = start()
    assert rag.corpus == [CAMELS]
    rag.reset_index()
    assert _stored(rag) == set() and start().corpus == []


def test_a_name_someone_chose_is_taken_at_its_word(start):
    start(collection_name=BEFORE).ingest_documents([PENGUINS])
    assert start(collection_name="ours").corpus == []


@in_faiss
def test_an_earlier_library_that_cannot_be_read_does_not_pass_for_none(start):
    first = start(collection_name=BEFORE)
    first.ingest_documents([PENGUINS])
    (Path(first._default_store_dir) / f"{BEFORE}.json").unlink()
    assert "could not be read" in (start().library_problem or "")


@in_chroma
def test_an_earlier_library_that_cannot_be_counted_is_opened(start, monkeypatch):
    start(collection_name=BEFORE).ingest_documents([PENGUINS])
    count = Collection.count

    def damaged(self: Collection) -> int:
        if self.name == BEFORE:
            raise sqlite3.DatabaseError("database disk image is malformed")
        return count(self)

    monkeypatch.setattr(Collection, "count", damaged)
    assert start().corpus == [PENGUINS]


@in_chroma
def test_an_earlier_library_whose_replacement_was_cut_short_is_found(start):
    first = start(collection_name=BEFORE)
    first.ingest_documents([PENGUINS])
    first.vector_store.collection.modify(name=f"{BEFORE}_old")  # where ``replace_documents`` leaves it for a moment
    assert start().corpus == [PENGUINS]
