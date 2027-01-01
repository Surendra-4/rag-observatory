"""A library without one word that word search can index.

"the", an emoji or a single Chinese character gives word search nothing to go by.
While no passage on the server does, such a file is still a file like any other:
listed, found by meaning, deleted, and nobody else's business. It once took the
server down for everyone: it was stored, every request after it failed, and the
server did not start again.
"""

from __future__ import annotations

import gc
import secrets
from typing import Any, Callable, Dict, Iterator, List

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.bm25_retriever import BM25Retriever
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.session import reset_engine
from src.providers import reset_secret_store

needs_the_model = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first",
)

API = "/api/v1"
WAY_IN = secrets.token_urlsafe(12)
STORES: Dict[str, Dict[str, str]] = {
    "chromadb": {"RAG_VECTOR_STORE__BACKEND": "chromadb"},
    "faiss": {"RAG_VECTOR_STORE__BACKEND": "faiss"},
    "database": {"RAG_STORAGE": "database"},
    "sealed": {"RAG_STORAGE": "database", "RAG_DATABASE__ENCRYPT_PASSAGES": "true"},
}
on_every_store = pytest.mark.parametrize("store", list(STORES))

SMILE = "🙂"
FACE = "a happy face"
PENGUINS = "Penguins live in Antarctica and eat fish."

Headers = Dict[str, str]
Start = Callable[..., TestClient]


# --------------------------------------------------------------------------- #
# Word search itself
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("use_stemmer", [True, False])
@pytest.mark.parametrize("text", ["x y z", "7", SMILE, "... --- !!!", "水", "น้ำ", ""])
def test_word_search_finds_nothing_in_text_without_a_word(text, use_stemmer):
    corpus = [{"text": text, "chunk_id": f"{doc}:0", "metadata": {"document_id": doc}} for doc in "ab"]
    words = BM25Retriever(corpus, use_stemmer=use_stemmer)
    for query in (text, "penguins", "the"):
        for doc_ids in (None, {"a"}, {"a", "b"}, {"nobody's"}):
            assert words.search(query, doc_ids=doc_ids) == []


def test_words_the_english_search_leaves_out_are_no_words():
    assert BM25Retriever(["the", "and of"], use_stemmer=True).search("the") == []
    [hit] = BM25Retriever(["the", "and of"], use_stemmer=False).search("the")
    assert hit["text"] == "the"


# --------------------------------------------------------------------------- #
# The server
# --------------------------------------------------------------------------- #


@pytest.fixture
def start(database_url: str, tmp_path, monkeypatch) -> Iterator[Start]:
    """Starts a server over this test's database and folder. Started again it is
    the same server after a restart, or with ``beside`` another instance next to
    those that run."""
    for name, value in {
        "DATABASE_URL": database_url,
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "server"),
        "RAG_EMBEDDER__ENGINE": "onnx",
        "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": secrets.token_hex(32),
        "RAG_SECRET_KEY": Fernet.generate_key().decode(),
    }.items():
        monkeypatch.setenv(name, value)
    running: List[TestClient] = []

    def stop() -> None:
        while running:
            running.pop().__exit__(None, None, None)
        gc.collect()  # each server has a model of its own, which stays in memory until then
        reset_engine()
        reset_settings_cache()
        reset_secret_store()

    def start(store: str, beside: bool = False) -> TestClient:
        if not beside:
            stop()
        for name, value in STORES[store].items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        client = TestClient(create_app())
        client.__enter__()
        running.append(client)
        return client

    reset_engine()
    yield start
    stop()


def _people(client: TestClient) -> Dict[str, Headers]:
    """The admin (the first account) and three members."""
    people = {}
    for name in ("admin", "ann", "bob", "cat"):
        r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WAY_IN})
        assert r.status_code == 201, r.text
        people[name] = {"Authorization": f"Bearer {r.json()['access_token']}"}
    return people


def _send(client: TestClient, who: Headers, name: str, text: str, reset: bool = False):
    body = {"documents": [text], "metadatas": [{"document_name": name}], "reset": reset}
    return client.post(f"{API}/ingest/text", headers=who, json=body)


def _add(client: TestClient, who: Headers, name: str, text: str, reset: bool = False) -> None:
    r = _send(client, who, name, text, reset)
    assert r.status_code == 200, r.text


def _get(client: TestClient, who: Headers, path: str) -> Dict[str, Any]:
    r = client.get(f"{API}/{path}", headers=who)
    assert r.status_code == 200, f"{path}: {r.text}"
    return r.json()


def _files(client: TestClient, who: Headers) -> Dict[str, str]:
    """The ids of the files they see, by name."""
    return {d["document_name"]: d["doc_id"] for d in _get(client, who, "documents")["documents"]}


def _delete(client: TestClient, who: Headers, name: str) -> None:
    r = client.delete(f"{API}/documents/{_files(client, who)[name]}", headers=who)
    assert r.status_code == 200, r.text


def _search(client: TestClient, who: Headers, query: str) -> List[Dict[str, Any]]:
    r = client.post(f"{API}/search", headers=who, json={"query": query})
    assert r.status_code == 200, r.text
    return r.json()["results"]


def _the_smile_is_a_file_like_any_other(client: TestClient, owner: Headers, other: Headers) -> None:
    """While it is all there is on the server, everything that reads the library
    answers: for its owner, who finds it, and for someone who has nothing."""
    files = _files(client, owner)
    assert list(files) == ["Smile"] and _files(client, other) == {}
    for query in (FACE, SMILE, "the"):
        [hit] = _search(client, owner, query)
        assert (hit["text"], hit["vector_rank"], hit["bm25_rank"]) == (SMILE, 1, None)  # by meaning alone
        assert _search(client, other, query) == []
    asked = client.post(f"{API}/ask", headers=owner, json={"query": FACE, "stream": True})
    assert asked.status_code == 200 and '"document_name": "Smile"' in asked.text
    assert _get(client, owner, f"documents/{files['Smile']}")["passages"] == 1
    assert _get(client, owner, f"documents/{files['Smile']}/passages")["passages"][0]["text"] == SMILE
    assert _get(client, owner, "lab/vectors")["count"] == 1
    assert _get(client, other, "lab/vectors")["count"] == 0
    assert _get(client, owner, "status")["chunks_indexed"] == 1


@needs_the_model
@on_every_store
def test_a_first_file_without_a_word_is_a_file_like_any_other(start, store):
    client = start(store)
    people = _people(client)
    ann, bob = people["ann"], people["bob"]
    _add(client, ann, "Smile", SMILE)
    _the_smile_is_a_file_like_any_other(client, ann, bob)
    client = start(store)
    _the_smile_is_a_file_like_any_other(client, ann, bob)

    # Bob's file has words. Word search finds them for him, and still nothing for Ann.
    _add(client, bob, "Penguins", PENGUINS)
    [his], [hers] = _search(client, bob, "penguins"), _search(client, ann, "penguins")
    assert (his["text"], his["bm25_rank"], hers["text"], hers["bm25_rank"]) == (PENGUINS, 1, SMILE, None)
    _delete(client, ann, "Smile")
    assert _files(client, ann) == {} and list(_files(client, bob)) == ["Penguins"]


@needs_the_model
@on_every_store
def test_a_server_that_such_a_file_took_down_starts_again_by_itself(start, store):
    client = start(store)
    people = _people(client)
    _send(client, people["ann"], "Smile", SMILE)  # answered 400 at the time, with the passage already stored
    client = start(store)
    _the_smile_is_a_file_like_any_other(client, people["ann"], people["bob"])
    assert client.delete(f"{API}/index?confirm=true", headers=people["admin"]).status_code == 200
    assert list(_files(client, people["ann"])) == ["Smile"]  # hers: the admin's wipe does not take it
    _delete(client, people["ann"], "Smile")
    assert _files(client, people["ann"]) == {}


def _everything_replaced(client: TestClient, people: Dict[str, Headers]) -> str:
    _add(client, people["admin"], "Penguins", PENGUINS)
    _add(client, people["admin"], "Smile", SMILE, reset=True)
    return "admin"


def _the_other_file_deleted(client: TestClient, people: Dict[str, Headers]) -> str:
    _add(client, people["ann"], "Penguins", PENGUINS)
    _add(client, people["ann"], "Smile", SMILE)
    _delete(client, people["ann"], "Penguins")
    return "ann"


def _the_other_account_deleted(client: TestClient, people: Dict[str, Headers]) -> str:
    _add(client, people["ann"], "Smile", SMILE)
    _add(client, people["bob"], "Penguins", PENGUINS)
    r = client.post(f"{API}/auth/delete", headers=people["bob"], json={"password": WAY_IN})
    assert r.status_code == 200, r.text
    return "ann"


@needs_the_model
@pytest.mark.parametrize("store", ["chromadb", "database"])  # a change is taken up in one of two ways
@pytest.mark.parametrize("change", [_everything_replaced, _the_other_file_deleted, _the_other_account_deleted])
def test_the_server_works_when_a_change_leaves_only_such_files(start, store, change):
    client = start(store)
    people = _people(client)
    owner = change(client, people)
    _the_smile_is_a_file_like_any_other(client, people[owner], people["cat"])
    client = start(store)
    _the_smile_is_a_file_like_any_other(client, people[owner], people["cat"])
    _delete(client, people[owner], "Smile")
    assert _files(client, people[owner]) == {}


@needs_the_model
@pytest.mark.parametrize("store", ["database", "sealed"])
def test_instances_beside_the_one_it_was_added_on_go_on(start, store):
    here = start(store)
    there = start(store, beside=True)
    people = _people(here)
    _add(here, people["ann"], "Smile", SMILE)
    _the_smile_is_a_file_like_any_other(there, people["ann"], people["bob"])
    _delete(there, people["ann"], "Smile")
    assert _files(here, people["ann"]) == {}
