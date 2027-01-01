"""What the index lab is given: a person's passages as vectors, and texts as vectors.

People build indexes in their own browser over the very vectors this server
searches with: those of the passages they may read and nobody else's, in an
order that holds still while they are read page by page. A text they try there
becomes the vector a search for it would use. What depends on where the library
is kept is checked on every kind of store the server has.
"""

from __future__ import annotations

import base64
import hashlib
import logging
import secrets
import time
from typing import Any, Callable, Dict, Iterator, List, Optional, Set, Tuple

import numpy as np
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import select

import src.onnx_models as onnx_models
import src.rag_pipeline as rag_pipeline
from src.api import ratelimit
from src.api.app import create_app
from src.chunker import TextChunker
from src.config import PROJECT_ROOT, reset_settings_cache
from src.database_store import DatabaseVectorStore
from src.db.models import Base, RateLimit
from src.db.session import reset_engine, session_scope
from src.identity import compute_doc_id
from src.metadata import EMBEDDED_BY
from src.observability import get_metrics
from src.providers import reset_secret_store
from src.rag_pipeline import LIBRARY_UNAVAILABLE

MODEL_IS_HERE = (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists()

API = "/api/v1"
VECTORS, EMBED = f"{API}/lab/vectors", f"{API}/lab/embed"
WAY_IN = secrets.token_urlsafe(12)
STORES: Dict[str, Dict[str, str]] = {
    "chromadb": {"RAG_VECTOR_STORE__BACKEND": "chromadb"},
    "faiss": {"RAG_VECTOR_STORE__BACKEND": "faiss"},
    "database": {"RAG_STORAGE": "database"},
    "sealed": {"RAG_STORAGE": "database", "RAG_DATABASE__ENCRYPT_PASSAGES": "true"},
}
on_every_store = pytest.mark.parametrize("store", list(STORES))

PENGUINS = "Penguins live in Antarctica and eat fish and krill."
CAMELS = "Camels live in deserts and store fat in their humps."
OTTERS = "Otters live in rivers and crack shells open with stones."
QUESTION = "Which bird lives in the cold and eats fish?"

Headers = Optional[Dict[str, str]]
Start = Callable[..., TestClient]


class _StandIn:
    """For the embedding model where its files are not here: a text always gets
    the same vector, which says nothing about its meaning."""

    def get_sentence_embedding_dimension(self) -> int:
        return 384

    def encode(self, texts: List[str], normalize_embeddings: bool = True, **_: Any) -> np.ndarray:
        seeds = [int.from_bytes(hashlib.sha256(text.encode()).digest(), "big") for text in texts]
        out = np.array([np.random.default_rng(seed).standard_normal(384) for seed in seeds], dtype=np.float32)
        return out / np.linalg.norm(out, axis=1, keepdims=True) if normalize_embeddings else out


@pytest.fixture
def start(database_url: str, tmp_path, monkeypatch) -> Iterator[Start]:
    """Starts a server over this test's database and folder: the first one, the
    same one after a restart, or another instance beside it."""
    for name, value in {
        "DATABASE_URL": database_url,
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "server"),
        "RAG_EMBEDDER__ENGINE": "onnx",
        "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": secrets.token_hex(32),
        "RAG_SECRET_KEY": Fernet.generate_key().decode(),
    }.items():
        monkeypatch.setenv(name, value)
    if not MODEL_IS_HERE:
        monkeypatch.setattr(onnx_models, "OnnxSentenceModel", lambda directory: _StandIn())
    running: List[TestClient] = []

    def start(store: str, **env: str) -> TestClient:
        for name, value in {**STORES[store], **env}.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_secret_store()
        client = TestClient(create_app())
        client.__enter__()
        running.append(client)
        return client

    reset_engine()
    yield start
    for client in running:
        client.__exit__(None, None, None)
    reset_engine()
    reset_settings_cache()
    reset_secret_store()


class _OneSecond:
    """The time module for the pipeline: all files are added in the same second."""

    def time(self) -> int:
        return 1_790_000_000

    def __getattr__(self, name: str) -> Any:
        return getattr(time, name)


@pytest.fixture
def in_one_second(monkeypatch) -> None:
    monkeypatch.setattr(rag_pipeline, "time", _OneSecond())


def _join(client: TestClient, name: str) -> Dict[str, str]:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WAY_IN})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _add(client: TestClient, who: Headers, name: str, text: str, share: bool = False, **meta: Any) -> str:
    """Add ``text`` as a file called ``name``. Returns its document id."""
    body = {"documents": [text], "metadatas": [{"document_name": name, **meta}], "reset": False, "share": share}
    r = client.post(f"{API}/ingest/text", headers=who, json=body)
    assert r.status_code == 200, r.text
    documents = client.get(f"{API}/documents", headers=who).json()["documents"]
    return next(d["doc_id"] for d in documents if d["document_name"] == name)


def _add_without_an_owner(client: TestClient, name: str, text: str) -> None:
    """A file as it was stored before files had owners."""
    client.app.state.pipeline.ingest_documents([text], metadatas=[{"document_name": name}])  # type: ignore[attr-defined]


def _unpacked(body: Dict[str, Any], rows: int) -> np.ndarray:
    data = base64.b64decode(body["vectors_b64"], validate=True)
    assert len(data) == rows * body["dimension"] * 4  # exactly, or every number after a gap is another passage's
    return np.frombuffer(data, dtype="<f4").reshape(rows, body["dimension"])


def _read(client: TestClient, who: Headers, **params: Any) -> Tuple[Dict[str, Any], np.ndarray]:
    r = client.get(VECTORS, headers=who, params=params)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["count"] == len(body["passages"])
    return body, _unpacked(body, body["count"])


def _embed(client: TestClient, who: Headers, *texts: str) -> np.ndarray:
    r = client.post(EMBED, headers=who, json={"texts": texts})
    assert r.status_code == 200, r.text
    return _unpacked(r.json(), len(texts))


def _search(client: TestClient, who: Headers, query: str) -> List[Dict[str, Any]]:
    r = client.post(f"{API}/search", headers=who, json={"query": query, "k": 100})
    assert r.status_code == 200, r.text
    return r.json()["results"]


def _names(body: Dict[str, Any]) -> List[str]:
    """The files of these passages, in their order."""
    return list(dict.fromkeys(p["document_name"] for p in body["passages"]))


def _long(subject: str, sentences: int) -> str:
    """About seven sentences make a passage."""
    return " ".join(f"Sentence {i} about the {subject} says something of its own, {i * 37 % 101}." for i in range(sentences))


# --------------------------------------------------------------------------- #
# Whose passages
# --------------------------------------------------------------------------- #


@on_every_store
def test_a_person_gets_the_passages_they_can_search_and_nobody_elses(start, store):
    client = start(store)
    admin, ann, bob = (_join(client, name) for name in ("admin", "ann", "bob"))
    anns = _add(client, ann, "Ann's penguins", PENGUINS)
    bobs = _add(client, bob, "Bob's camels", CAMELS)
    _add_without_an_owner(client, "Old otters", OTTERS)

    for who, names in (
        (ann, ["Ann's penguins"]),
        (bob, ["Bob's camels"]),
        (admin, ["Old otters"]),  # a file without an owner is the admin's; running the server opens nobody else's
    ):
        body, vectors = _read(client, who)
        assert sorted(_names(body)) == names and body["total"] == len(vectors) == len(names)
        # A search with room for everything finds everything its caller may read.
        assert {p["chunk_id"] for p in body["passages"]} == {r["chunk_id"] for r in _search(client, who, "animals")}

    # Naming a file narrows what comes back and never widens it. Someone else's
    # answers as one that never existed.
    assert _names(_read(client, ann, document_ids=anns)[0]) == ["Ann's penguins"]
    assert _names(_read(client, ann, document_ids=f"{bobs}, {anns}, ,no-such-document")[0]) == ["Ann's penguins"]
    theirs, nobodys = (_read(client, ann, document_ids=doc_id)[0] for doc_id in (bobs, "no-such-document"))
    assert theirs == nobodys and (theirs["total"], theirs["passages"], theirs["vectors_b64"]) == (0, [], "")
    assert len(_names(_read(client, ann, document_ids="")[0])) == 1  # none chosen: all of hers, as in a search


def test_nobody_gets_vectors_without_signing_in_where_that_is_required(start):
    client = start("database")
    assert client.get(VECTORS).status_code == 401
    assert client.post(EMBED, json={"texts": [QUESTION]}).status_code == 401


@pytest.mark.parametrize("store", ["chromadb", "faiss"])
def test_a_server_without_sign_in_gives_everything_stored(start, store):
    client = start(store, RAG_AUTH__REQUIRED="false")
    _add(client, None, "Penguins", _long("penguin", 30))
    _add(client, None, "Camels", CAMELS)
    body, _ = _read(client, None)
    assert sorted(_names(body)) == ["Camels", "Penguins"]
    assert body["total"] == body["count"] == client.get(f"{API}/status").json()["chunks_indexed"] > 2
    assert _embed(client, None, QUESTION).shape == (1, body["dimension"])


def test_other_peoples_passages_are_not_even_looked_at(start):
    """How long it takes would otherwise say how much they have stored."""

    class Watched(list):
        def __init__(self, records):
            super().__init__(records)
            self.read: Set[int] = set()

        def __getitem__(self, row):
            self.read.add(row)
            return super().__getitem__(row)

        def __iter__(self):
            raise AssertionError("every passage on the server was gone through")

    client = start("database")
    admin, ann, bob = (_join(client, name) for name in ("admin", "ann", "bob"))
    _add(client, bob, "Bob's camels", _long("camel", 40))
    penguins = _add(client, ann, "Ann's penguins", _long("penguin", 40))
    _add_without_an_owner(client, "Old otters", OTTERS)
    library = client.app.state.pipeline._library
    rows: Dict[str, Set[int]] = {}
    for row, record in enumerate(library.records):
        rows.setdefault(record["metadata"]["document_name"], set()).add(row)
    object.__setattr__(library, "records", Watched(library.records))
    _read(client, ann)
    assert library.records.read == rows["Ann's penguins"]

    # Nor when a file is opened, the first time after the library changed or later.
    for path in (f"{API}/documents/{penguins}", f"{API}/documents/{penguins}/passages"):
        library.records.read.clear()
        assert client.get(path, headers=ann).status_code == 200
        assert library.records.read == rows["Ann's penguins"]


def test_whose_a_passage_is_does_not_rest_on_the_order_of_the_word_index(start, monkeypatch):
    word_index = rag_pipeline.BM25Retriever
    monkeypatch.setattr(rag_pipeline, "BM25Retriever", lambda corpus, **how: word_index(corpus=corpus[::-1], **how))
    client = start("database")
    ann, bob = _join(client, "ann"), _join(client, "bob")
    _add(client, ann, "Ann's penguins", PENGUINS)
    _add(client, bob, "Bob's camels", CAMELS)
    for who, name, text in ((ann, "Ann's penguins", PENGUINS), (bob, "Bob's camels", CAMELS)):
        body, vectors = _read(client, who)
        assert [(p["document_name"], p["preview"]) for p in body["passages"]] == [(name, text)]
        [stored] = client.app.state.pipeline.embedder.encode([text], show_progress=False, input_type="passage")
        assert vectors[0].tobytes() == stored.tobytes()


# --------------------------------------------------------------------------- #
# What comes with them, and that they are what a search uses
# --------------------------------------------------------------------------- #


@on_every_store
def test_each_passage_comes_with_the_vector_it_was_stored_with(start, store, monkeypatch):
    client = start(store)
    ann = _join(client, "ann")
    text = _long("penguin", 20)
    penguins = _add(client, ann, "Penguins.pdf", text, page_number=7)
    otters = _add(client, ann, "Otters.txt", OTTERS)
    pipeline = client.app.state.pipeline
    stored = {r["chunk_id"]: r["text"] for r in pipeline.chunk_records}
    made = {cid: pipeline.embedder.encode(t, show_progress=False, input_type="passage")[0] for cid, t in stored.items()}

    def never(*args, **how):
        raise AssertionError("a passage was embedded again")

    # They are read, not made again: for a thousand that takes most of a minute.
    monkeypatch.setattr(pipeline.embedder, "encode", never)
    body, vectors = _read(client, ann)
    assert set(body) == {"model", "dimension", "normalized", "total", "left_out", "offset", "count", "passages", "vectors_b64"}
    status = client.get(f"{API}/status", headers=ann).json()
    assert (body["model"], body["dimension"]) == (status["embedder_model"], status["embedder_dimension"])
    assert body["total"] == body["count"] == len(stored) and body["offset"] == 0
    assert vectors.tobytes() == np.vstack([made[p["chunk_id"]] for p in body["passages"]]).tobytes()  # bit for bit

    [short] = [p for p in body["passages"] if p["doc_id"] == otters]
    assert short == {
        "chunk_id": short["chunk_id"], "doc_id": otters, "document_name": "Otters.txt", "chunk_index": 0,
        "page_number": None, "chars": len(OTTERS), "preview": OTTERS,
    }
    pages = [p for p in body["passages"] if p["doc_id"] == penguins]
    assert [(p["chunk_index"], p["page_number"]) for p in pages] == [(i, 7) for i in range(len(stored) - 1)]
    assert pages[0]["preview"] == text[:160]
    for p in pages:
        assert (p["chars"], p["preview"]) == (len(stored[p["chunk_id"]]), stored[p["chunk_id"]][:160])


@pytest.mark.skipif(not MODEL_IS_HERE, reason="run scripts/fetch_models.py first")
@on_every_store
def test_the_nearest_vectors_to_a_question_are_what_a_search_finds(start, store):
    client = start(store)
    admin, ann, bob = (_join(client, name) for name in ("admin", "ann", "bob"))
    for name, text in {
        "Penguins": PENGUINS, "Camels": CAMELS, "Gulls": "Gulls steal chips from people on the beach.",
        "Owls": "Owls hunt mice at night without a sound.", "Whales": "Whales sing to each other across whole oceans.",
        "Bees": "Bees dance to tell the others where the flowers are.",
    }.items():
        _add(client, ann, name, text)
    _add(client, ann, "Otters", OTTERS)
    _add(client, bob, "Bob's", QUESTION)  # nearer to the question than anything of Ann's
    body, vectors = _read(client, ann)

    firsts = []
    for question in (QUESTION, "Where do people get robbed of food?", "Who opens shells with a stone?", "музыка в море"):
        [asked] = _embed(client, ann, question)
        nearest = [body["passages"][i]["chunk_id"] for i in np.argsort(-(vectors @ asked), kind="stable")]
        found = sorted(_search(client, ann, question), key=lambda r: r["vector_rank"])
        assert [r["vector_rank"] for r in found] == list(range(1, 8))
        assert [r["chunk_id"] for r in found] == nearest
        firsts.append(found[0]["document_name"])
    assert firsts[:3] == ["Penguins", "Gulls", "Otters"]


def test_it_says_whether_the_vectors_have_length_1(start):
    for setting, normalized in (("true", True), ("false", False)):
        client = start("faiss", RAG_EMBEDDER__NORMALIZE=setting, RAG_AUTH__REQUIRED="false")
        added = _add(client, None, f"Penguins {setting}", f"{PENGUINS} {setting}")
        body, vectors = _read(client, None, document_ids=added)
        embedded = client.post(EMBED, json={"texts": [QUESTION]}).json()
        assert body["normalized"] is embedded["normalized"] is normalized
        lengths = np.linalg.norm(np.vstack([vectors, _unpacked(embedded, 1)]), axis=1)
        assert len(lengths) == 2 and np.allclose(lengths, 1, atol=1e-5) is normalized


def test_vectors_stay_exact_while_a_compressed_index_answers_searches(start, tmp_path):
    from src.faiss_store import FAISSVectorStore

    client = start("faiss")
    ann = _join(client, "ann")
    _add(client, ann, "Penguins", _long("penguin", 40))
    before, vectors = _read(client, ann)
    pipeline = client.app.state.pipeline
    texts, ids, metas = pipeline.iter_chunk_records()
    named = FAISSVectorStore(
        persist_directory=str(tmp_path / "named"), collection_name="lab", index_type="flat", factory_string="SQ8",
    )
    named.add_documents(texts, vectors, metas, ids)
    assert named.get_embeddings(ids) is None  # it cannot give the vectors back
    pipeline.activate_named_index("lab", named)
    assert client.get(f"{API}/status", headers=ann).json()["active_index_name"] == "lab"
    assert _read(client, ann)[0] == before


# --------------------------------------------------------------------------- #
# Page by page
# --------------------------------------------------------------------------- #


@on_every_store
def test_pages_follow_one_another_and_the_order_outlives_a_restart(start, store, in_one_second):
    client = start(store)
    ann = _join(client, "ann")
    sizes = {"Walrus": 100, "Heron": 3, "Badger": 40, "Zebra": 3, "Adder": 3, "Moth": 3}  # added in this order
    ids = {name: _add(client, ann, name, _long(name, size)) for name, size in sizes.items()}
    documents = client.get(f"{API}/documents", headers=ann).json()
    passages = {d["document_name"]: d["chunk_count"] for d in documents["documents"]}
    assert passages["Walrus"] > 10  # so that number 10 comes before number 2 in the order of their ids

    whole, vectors = _read(client, ann)
    total = documents["total_chunks"]
    assert (whole["total"], whole["count"]) == (total, total)
    assert [(p["document_name"], p["chunk_index"]) for p in whole["passages"]] == [
        (name, number) for name in sizes for number in range(passages[name])
    ]

    for limit in (1, 7, total - 1):
        pages = [_read(client, ann, offset=offset, limit=limit) for offset in range(0, total + limit, limit)]
        assert [p for body, _ in pages for p in body["passages"]] == whole["passages"]
        assert b"".join(rows.tobytes() for _, rows in pages) == vectors.tobytes()
        assert [(body["total"], body["offset"], body["count"]) for body, _ in pages] == [
            (total, offset, max(0, min(limit, total - offset))) for offset in range(0, total + limit, limit)
        ]
    some, _ = _read(client, ann, offset=2, limit=3, document_ids=f"{ids['Badger']},{ids['Heron']}")
    assert some["total"] == passages["Heron"] + passages["Badger"]
    assert some["passages"] == [p for p in whole["passages"] if p["doc_id"] in (ids["Heron"], ids["Badger"])][2:5]

    assert _read(start(store), ann)[0] == whole


@on_every_store
def test_files_come_in_the_order_they_were_added_in_whatever_their_ids_are(start, store, in_one_second):
    """Files of one request have the same time, and those of one second have. Their ids, which come from the text and the
    account, went between them: another order for each account."""
    client = start(store)
    ann = _join(client, "ann")
    owner = client.get(f"{API}/auth/me", headers=ann).json()["user"]["id"]
    texts = sorted((f"{PENGUINS} So says number {n}." for n in range(9)), key=lambda text: compute_doc_id(text, owner=owner), reverse=True)
    names = [f"File {n}" for n in range(9)]  # each with an id before that of the one added before it
    body = {"documents": texts[:6], "metadatas": [{"document_name": name} for name in names[:6]], "reset": False}
    assert client.post(f"{API}/ingest/text", headers=ann, json=body).status_code == 200
    for name, text in zip(names[6:], texts[6:]):
        _add(client, ann, name, text)
    assert _names(_read(client, ann)[0]) == names
    assert _names(_read(start(store), ann)[0]) == names


def test_a_file_added_between_two_pages_comes_after_them(start, in_one_second):
    client = start("database")
    ann = _join(client, "ann")
    for name in ("Walrus", "Heron", "Badger"):
        _add(client, ann, name, _long(name, 20))
    before, _ = _read(client, ann)
    for i in range(5):
        _add(client, ann, f"Late {i}", f"{PENGUINS} {i}")
    after, _ = _read(client, ann)
    assert after["passages"][:before["total"]] == before["passages"]
    assert after["total"] == before["total"] + 5  # which tells the reader to start again


def test_a_file_stored_before_names_and_times_were_kept_comes_first(start):
    client = start("database")
    ann = _join(client, "ann")
    old = {"document_id": "doc_z", "chunk_index": 0}
    vectors = client.app.state.pipeline.embedder.encode([PENGUINS], show_progress=False, input_type="passage")
    DatabaseVectorStore().add_documents([PENGUINS], vectors, [old], ["doc_z:0:0"])
    _add(client, ann, "Camels", CAMELS)
    body, _ = _read(client, ann)
    assert [(p["doc_id"], p["document_name"], p["page_number"]) for p in body["passages"]] == [
        ("doc_z", None, None), (body["passages"][1]["doc_id"], "Camels", None),
    ]


def test_a_file_cut_two_ways_keeps_one_order(start):
    """Earlier versions kept both cuts of a file that was added again after the
    passage size changed, so there it has two passages of each number."""
    ann = _join(client := start("chromadb"), "ann")
    text = _long("penguin", 60)
    doc_id = _add(client, ann, "Penguins", text)
    rag = client.app.state.pipeline
    other = TextChunker(chunk_size=300).chunk_text(text, rag.chunk_records[0]["metadata"], doc_id)
    rag._open_default_store().add_documents(
        [p["text"] for p in other], rag.embedder.encode([p["text"] for p in other]),
        [p["metadata"] for p in other], [p["chunk_id"] for p in other],
    )
    body, _ = _read(start("chromadb"), ann)
    numbers = [p["chunk_index"] for p in body["passages"]]
    assert numbers == sorted(numbers) and len(set(numbers)) < len(numbers)
    assert _read(start("chromadb"), ann)[0] == body


def test_a_page_outside_the_limits_is_refused(start):
    client = start("database", RAG_AUTH__REQUIRED="false")
    for params in ({"limit": 1001}, {"limit": 0}, {"offset": -1}, {"limit": "all"}):
        r = client.get(VECTORS, params=params)
        assert (r.status_code, r.json()["code"]) == (422, "validation_error"), params
    body, _ = _read(client, None, limit=1000)
    assert (body["total"], body["count"], body["passages"], body["vectors_b64"]) == (0, 0, [], "")


@pytest.mark.parametrize("letters, name", [
    ("Penguins live in Antarctica, eat fish and krill, and huddle together to keep warm. ", "Field notes.pdf"),
    ("\N{PENGUIN}", "\N{PENGUIN}" * 300),  # four bytes a character, and a name longer than a file's can be
    ("\x01\x02\x03\n", "\x01" * 255),  # six bytes a character as JSON
], ids=["ordinary", "emoji", "control"])
def test_a_thousand_passages_stay_under_3_mb(start, letters, name):
    client = start("sealed")
    ann = _join(client, "ann")
    embedder = client.app.state.pipeline.embedder
    vectors = np.random.default_rng(1).standard_normal((1001, embedder.dimension)).astype(np.float32)
    ids = [f"doc_{'0' * 16}:{i}:{i:08x}" for i in range(1001)]
    text = (letters * 500)[:500]
    meta = {"document_id": f"doc_{'0' * 16}", "document_name": name, "added_at": 1, EMBEDDED_BY: embedder.model_name}
    DatabaseVectorStore().add_documents(
        [text] * 1000 + [PENGUINS], vectors,  # word search needs a word somewhere
        [{**meta, "chunk_index": i} for i in range(1001)], ids,
    )
    r = client.get(VECTORS, headers=ann)
    body = r.json()
    assert (body["total"], body["count"]) == (1001, 1000)
    assert _unpacked(body, 1000).tobytes() == vectors[:1000].tobytes()
    assert len(r.content) < 3_000_000
    if name == "Field notes.pdf":
        assert body["passages"][0]["preview"] == text[:160] and body["passages"][0]["document_name"] == name


def test_a_page_has_fewer_passages_where_a_vector_has_more_numbers(start, monkeypatch):
    """1,000 vectors of 768 numbers would take 4.1 MB, and more with what comes with them than a serverless host sends."""
    client = start("database")
    ann = _join(client, "ann")
    embedder = client.app.state.pipeline.embedder
    monkeypatch.setattr(embedder, "dimension", 768)
    vectors = np.random.default_rng(1).standard_normal((600, 768)).astype(np.float32)
    metas = [{"document_id": "doc_a", "chunk_index": i, EMBEDDED_BY: embedder.model_name} for i in range(600)]
    DatabaseVectorStore().add_documents([PENGUINS] * 600, vectors, metas, [f"doc_a:{i}" for i in range(600)])
    # A reader asks for 1,000 and goes on from where the page ended.
    first, last = _read(client, ann, limit=1000), _read(client, ann, limit=1000, offset=500)
    assert [(body["total"], body["count"]) for body, _ in (first, last)] == [(600, 500), (600, 100)]
    assert first[1].tobytes() + last[1].tobytes() == vectors.tobytes()


# --------------------------------------------------------------------------- #
# Several instances, and a library that cannot be read
# --------------------------------------------------------------------------- #


def test_each_instance_gives_what_the_others_added_and_deleted(start, in_one_second):
    one, two = start("sealed"), start("sealed")
    ann = _join(one, "ann")
    penguins = _add(one, ann, "Penguins", _long("penguin", 30))
    assert _read(two, ann)[0] == _read(one, ann)[0]
    _add(two, ann, "Camels", CAMELS)
    body = _read(one, ann)[0]
    assert _names(body) == ["Penguins", "Camels"] and _read(two, ann)[0] == body
    assert one.delete(f"{API}/documents/{penguins}", headers=ann).status_code == 200
    assert _names(_read(two, ann)[0]) == ["Camels"]


def test_a_library_that_cannot_be_opened_does_not_pass_for_an_empty_one(start, monkeypatch):
    client = start("sealed")
    admin, ann = _join(client, "admin"), _join(client, "ann")
    _add(client, ann, "Penguins", PENGUINS)
    monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
    client = start("sealed")  # comes back with another key
    # Whoever asks is told of the library they were refused, also when it is mended before the answer is written.
    monkeypatch.setattr(rag_pipeline.RAGPipeline, "library_notice", None)
    for who in (ann, admin):
        r = client.get(VECTORS, headers=who)
        # Never the reason, which can quote the server's own error.
        assert (r.status_code, r.json()["code"], r.json()["message"]) == (503, "service_unavailable", LIBRARY_UNAVAILABLE)
    assert len(_embed(client, ann, QUESTION)) == 1  # needs none of the files


@pytest.mark.parametrize("why", ["deleted meanwhile", "the store cannot say"])
def test_vectors_that_do_not_come_are_an_error_and_not_a_gap(start, monkeypatch, why):
    client = start("chromadb")
    ann = _join(client, "ann")
    _add(client, ann, "Penguins", PENGUINS)
    _add(client, ann, "Camels", CAMELS)
    store = client.app.state.pipeline._library.default_store
    if why == "deleted meanwhile":  # off the disk, and not yet out of the library
        store.delete([client.app.state.pipeline.chunk_records[0]["chunk_id"]])
    else:
        monkeypatch.setattr(store, "get_embeddings", lambda ids: None)
    r = client.get(VECTORS, headers=ann)
    # True of both: nothing here can tell which it was.
    assert (r.status_code, r.json()["message"]) == (503, (
        "The vectors of your passages could not be read. If files are being added or deleted right now, try again in a moment."
    ))


# --------------------------------------------------------------------------- #
# Texts as vectors
# --------------------------------------------------------------------------- #


def test_a_text_becomes_the_vector_a_search_for_it_uses(start, monkeypatch):
    client = start(
        "database", RAG_AUTH__REQUIRED="false",  # so that every search goes to the store
        RAG_EMBEDDER__QUERY_PREFIX="query: ", RAG_EMBEDDER__PASSAGE_PREFIX="passage: ",
    )
    _add(client, None, "Penguins", PENGUINS)
    embedder = client.app.state.pipeline.embedder
    encode, search = embedder.encode, DatabaseVectorStore.search
    searched: List[bytes] = []

    def padded(texts, **how):
        """As PyTorch does it: next to a longer text, one comes out different in the last digits."""
        vectors = encode(texts, **how)
        return vectors if len(vectors) == 1 else vectors * np.float32(1 + 1e-6)

    def listening(self, embedding, *args, **how):
        searched.append(np.asarray(embedding, dtype="<f4").tobytes())
        return search(self, embedding, *args, **how)

    monkeypatch.setattr(embedder, "encode", padded)
    monkeypatch.setattr(DatabaseVectorStore, "search", listening)
    texts = [QUESTION, "Где живут пингвины?", "企鹅吃什么？", " two  spaces\n", "why " * 500, "x"]
    for text in texts:
        _search(client, None, text)
    assert [row.tobytes() for row in _embed(client, None, *texts)] == searched
    for other in ({}, {"input_type": "passage"}):  # so the prefix of a question went in
        assert encode(QUESTION, show_progress=False, **other)[0].tobytes() != searched[0]


def test_too_many_texts_or_one_too_long_is_refused(start):
    client = start("database", RAG_AUTH__REQUIRED="false")
    for texts in ([], ["x"] * 17, [""], ["fine", "x" * 2001], "not a list", None):
        r = client.post(EMBED, json={"texts": texts})
        assert (r.status_code, r.json()["code"]) == (422, "validation_error"), texts
    told = client.post(EMBED, json={"texts": ["fine", "x" * 2001]}).json()["message"]
    assert told == "A question can have at most 2,000 characters, and this one has 2,001. Shorten it, then ask again."
    assert len(_embed(client, None, *["ü" * 2000] * 16)) == 16


def test_embedding_uses_up_searches_and_reading_does_not(start, monkeypatch):
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_790_000_000)
    client = start("database", RAG_LIMITS__SEARCHES="[3, 600]")
    admin, ann, bob = (_join(client, name) for name in ("admin", "ann", "bob"))

    def ask(who: Headers, path: str) -> int:
        body = {"texts": [QUESTION]} if path == EMBED else {"query": QUESTION}
        return client.post(path, headers=who, json=body).status_code

    assert [ask(ann, path) for path in (EMBED, f"{API}/search", EMBED, EMBED, f"{API}/search")] == [200, 200, 200, 429, 429]
    refused = client.post(EMBED, headers=ann, json={"texts": [QUESTION]})
    assert refused.json()["code"] == "too_many_requests" and int(refused.headers["Retry-After"]) > 0
    assert _read(client, ann)[0]["total"] == 0
    assert ask(bob, EMBED) == 200
    assert [ask(admin, EMBED) for _ in range(5)] == [200] * 5


def test_texts_use_up_as_many_searches_as_a_search_for_that_much_text(start, monkeypatch):
    """The model's work goes by the length of what it reads, and a question has at most 2,000 characters."""
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_790_000_000)
    client = start("database", RAG_LIMITS__SEARCHES="[20, 600]", RAG_LIMITS__SEARCHES_PER_DAY="[0, 86400]")
    _, ann = _join(client, "admin"), _join(client, "ann")

    def used_up_by(*texts: str, **params: int) -> int:
        def used() -> int:
            with session_scope() as db:
                return sum(n for key, n in db.execute(select(RateLimit.key, RateLimit.count)) if key.startswith("searches:"))

        before = used()
        assert client.post(EMBED, headers=ann, params=params, json={"texts": texts}).status_code == 200
        return used() - before

    assert used_up_by(QUESTION) == used_up_by(*[QUESTION] * 16) == used_up_by("x" * 2000) == 1
    assert (used_up_by("x" * 2000, "x"), used_up_by(*["ü" * 1500] * 4)) == (2, 3)
    assert used_up_by(QUESTION, counts_as=0) == 1  # not for the caller to say

    # 9 of 20 are used. The most that one request holds is 16 more: refused, and before the model reads any of it.
    monkeypatch.setattr(client.app.state.pipeline.embedder, "encode", None)
    r = client.post(EMBED, headers=ann, json={"texts": ["x" * 2000] * 16})
    assert (r.status_code, r.json()["code"]) == (429, "too_many_requests")


def _count_texts(monkeypatch, client: TestClient) -> List[str]:
    """The texts the model is given from now on: those that no cache had."""
    model, given = client.app.state.pipeline.embedder._inner, []
    encode = model.encode

    def counting(texts, **how):
        given.extend([texts] if isinstance(texts, str) else texts)
        return encode(texts, **how)

    monkeypatch.setattr(model, "encode", counting)
    return given


def test_what_is_cached_for_one_person_is_never_used_for_another(start, monkeypatch):
    """How fast the answer came would tell Bob that somebody had tried the same question."""
    client = start("database", RAG_CACHE__BACKEND="memory")
    ann, bob = _join(client, "ann"), _join(client, "bob")
    _add(client, ann, "Penguins", PENGUINS)
    given = _count_texts(monkeypatch, client)
    first = _embed(client, ann, QUESTION)
    assert _embed(client, ann, QUESTION).tobytes() == first.tobytes()
    _search(client, ann, QUESTION)
    assert given == [QUESTION]  # Ann's own searches share it
    assert _embed(client, bob, QUESTION).tobytes() == first.tobytes()
    assert given == [QUESTION] * 2


def test_nothing_stays_cached_for_an_account_deleted_meanwhile(start, monkeypatch):
    client = start("database", RAG_CACHE__BACKEND="memory")
    ann = _join(client, "ann")
    account = client.get(f"{API}/auth/me", headers=ann).json()["user"]["id"]
    pipeline = client.app.state.pipeline
    encode = pipeline.embedder._inner.encode

    def slowly(texts, **how):
        pipeline.forget_account(account)  # on another thread, as the account is deleted
        return encode(texts, **how)

    monkeypatch.setattr(pipeline.embedder._inner, "encode", slowly)
    _embed(client, ann, QUESTION)
    assert len(pipeline.cache) == 0


# --------------------------------------------------------------------------- #
# Nothing kept, nothing written down
# --------------------------------------------------------------------------- #


def _tables() -> Dict[str, List[Any]]:
    """Every row in the database, except how much was counted for the limits."""
    with session_scope() as db:
        return {
            table.name: [tuple(row) for row in db.execute(select(table))]
            for table in Base.metadata.sorted_tables if table.name != RateLimit.__tablename__
        }


def test_nothing_is_kept_and_the_log_names_no_file_and_no_question(start, caplog):
    client = start("sealed")
    ann = _join(client, "ann")
    ledger = _add(client, ann, "Ann's quince ledger.txt", "Ann sold forty jars of marmalade to the lighthouse keeper.")
    kept, searches = _tables(), get_metrics().recent_traces.snapshot()
    caplog.set_level(logging.DEBUG)
    caplog.clear()

    assert _read(client, ann, document_ids=ledger)[0]["total"] == 1
    _embed(client, ann, "Who bought the marmalade?", "Is there a zeppelin?")
    assert client.post(EMBED, headers=ann, json={"texts": ["zeppelin"] * 17}).status_code == 422

    assert _tables() == kept and get_metrics().recent_traces.snapshot() == searches
    log = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx")).lower()  # httpx is the caller
    assert VECTORS in log and EMBED in log
    for word in ("quince", "ledger", "jars", "marmalade", "lighthouse", "zeppelin", "ann@", ledger):
        assert word not in log, word
