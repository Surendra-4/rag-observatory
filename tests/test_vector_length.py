"""The database store takes no vector of another length than those it holds.

One such row stopped the hosted server for good: it was written, then all vectors could not be put into one table, and
so it was at the next start. ``test_what_one_such_row_did`` keeps what that was like.

Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

from typing import Callable, Iterator, List

import numpy as np
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import func, insert, select

from src.config import reset_settings_cache
from src.database_store import DatabaseVectorStore
from src.db.models import AppState, Chunk
from src.db.session import init_db, reset_engine, session_scope


@pytest.fixture(params=["plain", "sealed"])
def store(request, monkeypatch, database_url) -> Iterator[DatabaseVectorStore]:
    monkeypatch.setenv("DATABASE_URL", database_url)
    if request.param == "sealed":
        monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
        monkeypatch.setenv("RAG_DATABASE__ENCRYPT_PASSAGES", "true")
    reset_settings_cache()
    reset_engine()
    init_db()
    store = DatabaseVectorStore()
    store.add_documents(["camels", "otters"], _vectors(2, 8), [_of("a"), _of("b")], ["a:0", "b:0"])
    yield store
    reset_settings_cache()
    reset_engine()


def _vectors(n: int, numbers: int) -> np.ndarray:
    return np.eye(n, numbers, dtype=np.float32)


def _of(doc_id: str) -> dict:
    return {"document_id": doc_id}


def _kept() -> tuple:
    """How many passages the table holds, and the version of its contents."""
    with session_scope() as db:
        return db.scalar(select(func.count()).select_from(Chunk)), db.scalar(select(AppState.version).where(AppState.key == "corpus"))


def test_what_one_such_row_did(store):
    with session_scope() as db:
        db.execute(insert(Chunk).values(chunk_id="c:0", text="whales", details=_of("c"), embedding=_vectors(1, 5).tobytes()))
    for start in (store.reload, DatabaseVectorStore):
        with pytest.raises(ValueError, match="dimension"):
            start()


WAYS: List[Callable[[DatabaseVectorStore, np.ndarray], None]] = [
    lambda store, vectors: store.add_documents(["whales"], vectors, [_of("c")], ["c:0"]),
    lambda store, vectors: store.exchange([], ["whales"], vectors, [_of("c")], ["c:0"]),
    lambda store, vectors: store.exchange(["a:0"], ["whales"], vectors, [_of("a")], ["a:0"], version=store.version),
]


@pytest.mark.parametrize("numbers", [5, 16])
@pytest.mark.parametrize("write", WAYS, ids=["added", "exchanged", "in-the-place-of-one"])
def test_it_is_refused_before_anything_is_written(store, write, numbers):
    before = _kept()
    with pytest.raises(ValueError, match=f"have 8 numbers each, and the new ones {numbers}"):
        write(store, _vectors(1, numbers))
    assert _kept() == before == (2, 1)
    for each in (store, DatabaseVectorStore()):  # it goes on, and starts again
        assert each.search(_vectors(1, 8)[0], n_results=1)["documents"] == ["camels"]
    write(store, _vectors(1, 8))
    assert "whales" in store.documents


@pytest.mark.parametrize("replace", [
    lambda store, vectors: store.replace_documents(["whales"], vectors, [_of("c")], ["c:0"]),
    lambda store, vectors: store.exchange(None, ["whales"], vectors, [_of("c")], ["c:0"]),
    lambda store, vectors: store.exchange(["a:0", "b:0"], ["whales"], vectors, [_of("c")], ["c:0"]),
], ids=["replaced", "exchanged-for-everything", "in-the-place-of-each"])
def test_where_nothing_stays_another_length_is_no_harm(store, replace):
    replace(store, _vectors(1, 5))
    assert DatabaseVectorStore().get_embeddings(["c:0"]).shape == (1, 5)


def test_deleting_is_as_it_was_and_an_empty_store_takes_any_length(store):
    store.delete(["a:0"])
    assert store.documents == ["otters"]
    store.delete(["b:0"])
    store.add_documents(["whales"], _vectors(1, 5), [_of("c")], ["c:0"])
    assert store.documents == ["whales"]
