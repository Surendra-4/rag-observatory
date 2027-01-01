"""What the server shows of its own work: what became of a file, how a text would
be cut with other sizes, and how the server is set up.

A file is opened by whoever finds it in their list and by nobody else, in every
form of storage. Trying a cut keeps nothing. The setup reads the same for
everyone, follows what the admin changes, and gives no secret away.
"""

from __future__ import annotations

import base64
import json
import logging
import time
import uuid
from types import SimpleNamespace
from typing import Dict, Iterator, List, NamedTuple, Optional, Tuple

import pytest
import requests
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import BaseModel
from sqlalchemy import select

import src.api.ratelimit as ratelimit
import src.api.routes.study as study
from src.api.app import create_app
from src.chunker import TextChunker
from src.config import ENGLISH_RERANKER_MODEL, PROJECT_ROOT, Settings, reset_settings_cache
from src.db.models import Base, Chunk
from src.db.session import get_engine, reset_engine, session_scope
from src.identity import compute_doc_id
from src.loaders import default_registry
from src.providers import reset_secret_store
from src.providers.openai_compat import GroqProvider
from src.rag_pipeline import CHAT_MODEL_NOT_IN_USE, LIBRARY_UNAVAILABLE
from tests.test_loaders_formats import _make_docx, _make_pdf, _make_sqlite, _make_xlsx

API = "/api/v1"
MINE = "-".join(["made", "up", "word"])  # what everyone here signs in with
MOST_SENT = 4_500_000  # bytes a serverless host sends in one answer
FORMS = {
    "chromadb": {"RAG_STORAGE": "local", "RAG_VECTOR_STORE__BACKEND": "chromadb"},
    "faiss": {"RAG_STORAGE": "local", "RAG_VECTOR_STORE__BACKEND": "faiss"},
    "hosted, sealed": {},
}
NOT_FOUND = (404, {"code": "not_found", "message": "No such document.", "details": None})


def _key() -> str:
    return Fernet.generate_key().decode()


@pytest.fixture
def start(tmp_path, monkeypatch, database_url):
    """Start a server: the hosted form, with sign-in and sealed passages, unless
    ``env`` says otherwise. Started again it is the same server after a restart,
    or with ``beside`` another instance next to the ones that run."""
    running: List[TestClient] = []
    usual = {
        "DATABASE_URL": database_url,
        "RAG_STORAGE": "database",
        "RAG_DATABASE__ENCRYPT_PASSAGES": "true",
        "RAG_EMBEDDER__ENGINE": "onnx",
        "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48,
        "RAG_SECRET_KEY": _key(),
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "server"),
    }

    def stop() -> None:
        while running:
            running.pop().__exit__(None, None, None)
        reset_settings_cache()
        reset_engine()
        reset_secret_store()

    def _start(beside: bool = False, pipeline: bool = True, **env: str) -> TestClient:
        if pipeline and not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists():
            pytest.skip("run scripts/fetch_models.py first")
        if not beside:
            stop()
        for name, value in {**usual, **env}.items():
            monkeypatch.setenv(name, value)
        running.append(TestClient(create_app(init_pipeline=pipeline)).__enter__())
        return running[-1]

    yield _start
    stop()


@pytest.fixture(autouse=True)
def installed(monkeypatch) -> List[str]:
    """What reading text in pictures needs, all of it there. A test takes away what it wants missing."""
    there = ["tesseract", "pytesseract", "PIL"]
    monkeypatch.setattr(study, "shutil", SimpleNamespace(which=lambda name: f"/usr/bin/{name}" if name in there else None))
    monkeypatch.setattr(study, "find_spec", lambda name: name if name in there else None)
    return there


@pytest.fixture(autouse=True)
def ollama(monkeypatch) -> SimpleNamespace:
    """An Ollama beside the server that has the model a new server starts with. A test stops it, or changes what it has."""
    local = SimpleNamespace(running=True, models=["tinyllama:latest"])

    def get(url: str, **_: object) -> SimpleNamespace:
        if not local.running:
            raise requests.ConnectionError(f"nothing answers at {url}")
        listed = {"models": [{"name": name} for name in local.models]}
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: listed)

    monkeypatch.setattr("src.providers.ollama.requests.get", get)
    return local


class People(NamedTuple):
    admin: Dict[str, str]
    ann: Dict[str, str]
    bob: Dict[str, str]


def _people(c) -> People:
    """The admin (first account) and two members."""
    tokens = []
    for name in People._fields:
        r = c.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": MINE})
        assert r.status_code == 201, r.text
        tokens.append({"Authorization": f"Bearer {r.json()['access_token']}"})
    return People(*tokens)


def _sentences(count: int, about: str = "penguins") -> str:
    return " ".join(f"Sentence number {n} says something about {about}." for n in range(count))


def _listed(c, who) -> Dict[str, dict]:
    return {d["doc_id"]: d for d in c.get(f"{API}/documents", headers=who).json()["documents"]}


def _stored_without_an_owner(c, name: str, text: str) -> str:
    """A file as it was stored before files had owners: its id."""
    c.app.state.pipeline.ingest_documents([text], metadatas=[{"document_name": name}])
    return compute_doc_id(text)


def _add(c, who, name: str, content, share: bool = False) -> str:
    """Add a file. Returns its id."""
    files = {"files": (name, content.encode() if isinstance(content, str) else content)}
    r = c.post(f"{API}/ingest/files", headers=who, files=files, data={"reset": "false", "share": str(share).lower()})
    assert r.status_code == 200 and r.json()["successes"] == [name], r.text
    return next(doc_id for doc_id, d in _listed(c, who).items() if d["document_name"] == name)


def _open(c, who, doc_id: str, path: str = "") -> Tuple[int, dict]:
    r = c.get(f"{API}/documents/{doc_id}{path}", headers=who)
    return r.status_code, {name: value for name, value in r.json().items() if name != "request_id"}


def _pages(c, who, doc_id: str, limit: int = 200) -> Iterator[List[dict]]:
    """All of a file's passages, as the web app reads them: each page starts where the one before ended."""
    offset = 0
    while True:
        r = c.get(f"{API}/documents/{doc_id}/passages", headers=who, params={"offset": offset, "limit": limit})
        assert r.status_code == 200 and len(r.content) < MOST_SENT
        body = r.json()
        assert body["offset"] == offset and body["passages"]  # an empty page would never end this
        yield body["passages"]
        offset += len(body["passages"])
        if offset >= body["total"]:
            return


def _passages(c, who, doc_id: str) -> List[dict]:
    return [passage for page in _pages(c, who, doc_id) for passage in page]


def _cut(text: str, chunk_size: int, overlap: int) -> List[str]:
    return [chunk["text"] for chunk in TextChunker(chunk_size, overlap).chunk_text(text)]


def _preview(c, who, text: str, chunk_size: int = 100, overlap: int = 10):
    cut = {"text": text, "chunk_size": chunk_size, "overlap": overlap}
    return c.post(f"{API}/study/chunk-preview", headers=who, json=cut)


def _setup(c, who) -> dict:
    r = c.get(f"{API}/study/setup", headers=who)
    assert r.status_code == 200, r.text
    return {name: value for name, value in r.json().items() if name != "request_id"}


def _left_out(c, who) -> Dict[str, str]:
    return {left["step"]: left["why"] for left in _setup(c, who)["left_out"]}


# --------------------------------------------------------------------------- #
# A file and its passages
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("form", FORMS)
def test_the_passages_of_a_file_are_read_whole_and_in_order_in_every_form_of_storage(start, form):
    text = _sentences(120)
    texts = _cut(text, 500, 50)
    assert len(texts) > 10  # by its id, the eleventh would come before the third
    c = start(**FORMS[form])
    ann = _people(c).ann
    doc_id = _add(c, ann, "Penguins.txt", text)
    _add(c, ann, "Camels.txt", _sentences(20, "camels"))

    read = _open(c, ann, doc_id, "/passages")
    ids = [p.pop("chunk_id") for p in read[1]["passages"]]
    assert len(set(ids)) == len(texts)
    assert read == (200, {
        "doc_id": doc_id, "document_name": "Penguins.txt", "total": len(texts), "offset": 0,
        "passages": [{"chunk_index": n, "page_number": None, "text": t, "chars": len(t)} for n, t in enumerate(texts)],
    })

    after = _open(start(**FORMS[form]), ann, doc_id, "/passages")  # a restart
    assert [p.pop("chunk_id") for p in after[1]["passages"]] == ids
    assert after == read


def test_a_file_that_an_earlier_version_stored_in_two_cuts_is_read_in_order_until_it_is_added_again(start):
    text = _sentences(30)
    c = start()
    ann = _people(c).ann
    doc_id = _add(c, ann, "Penguins.txt", text)
    rag = c.app.state.pipeline
    smaller = TextChunker(200, 20).chunk_text(text, rag.chunk_records[0]["metadata"], doc_id)
    rag._open_default_store().add_documents(
        [p["text"] for p in smaller], rag.embedder.encode([p["text"] for p in smaller]),
        [p["metadata"] for p in smaller], [p["chunk_id"] for p in smaller],
    )

    passages = _passages(c, ann, doc_id)
    assert sorted(p["text"] for p in passages) == sorted(_cut(text, 500, 50) + _cut(text, 200, 20))
    numbers = [p["chunk_index"] for p in passages]
    assert numbers == sorted(numbers) and len(set(numbers)) < len(numbers)

    c = start(RAG_CHUNKER__CHUNK_SIZE="200", RAG_CHUNKER__OVERLAP="20")
    assert _add(c, ann, "Penguins.txt", text) == doc_id
    assert [p["text"] for p in _passages(c, ann, doc_id)] == _cut(text, 200, 20)


def test_passages_come_a_page_at_a_time(start):
    text = _sentences(230)
    c = start(RAG_CHUNKER__CHUNK_SIZE="50", RAG_CHUNKER__OVERLAP="10")
    ann = _people(c).ann
    doc_id = _add(c, ann, "Penguins.txt", text)
    texts = _cut(text, 50, 10)
    assert len(texts) > 200

    def page(query: str = "") -> List[str]:
        status, body = _open(c, ann, doc_id, f"/passages{query}")
        assert (status, body["total"]) == (200, len(texts))
        return [p["text"] for p in body["passages"]]

    assert page() == texts[:50]
    assert page("?offset=3&limit=2") == texts[3:5]
    assert page("?limit=200") == texts[:200]
    assert page("?offset=200&limit=200") == texts[200:]
    assert page(f"?offset={len(texts)}") == []
    for wrong in ("limit=201", "limit=0", "offset=-1"):
        assert _open(c, ann, doc_id, f"/passages?{wrong}")[0] == 422, wrong


def test_long_passages_come_in_answers_a_serverless_host_can_send(start):
    """Before every passage was cut to size, one could be a whole file: sent like that, its page would never load."""
    whole = f"Penguins {'🐧' * 1_400_000}."  # 5.6 MB
    c = start(RAG_CHUNKER__CHUNK_SIZE="1500000")
    ann = _people(c).ann
    [passage] = _passages(c, ann, _add(c, ann, "One.txt", whole))
    assert (passage["text"], passage["chars"]) == (whole[:20_000], len(whole))

    # Forty of 20,000 characters are too much for one answer all the same.
    c = start(RAG_CHUNKER__CHUNK_SIZE="20000", RAG_CHUNKER__OVERLAP="0")
    doc_id = _add(c, ann, "Forty.txt", ("\x01" * 19_999 + ". ") * 40)  # six bytes a character
    assert [len(page) for page in _pages(c, ann, doc_id)] == [24, 16]


@pytest.mark.parametrize("form", FORMS)
@pytest.mark.parametrize("path", ["", "/passages"], ids=["the file", "its passages"])
def test_a_file_opens_for_whoever_finds_it_in_their_list_and_for_nobody_else(start, path, form):
    c = start(**FORMS[form])
    people = _people(c)
    anns = _add(c, people.ann, "Diary.txt", _sentences(3))
    bobs = _add(c, people.bob, "Notes.txt", _sentences(3, "camels"))
    old = _stored_without_an_owner(c, "Handbook.txt", _sentences(3, "otters"))  # the admin's

    for who, theirs in ((people.admin, {old}), (people.ann, {anns}), (people.bob, {bobs})):
        assert set(_listed(c, who)) == theirs
        assert {doc_id for doc_id in (anns, bobs, old) if _open(c, who, doc_id, path)[0] == 200} == theirs
        # Someone else's answers as one that never existed does.
        assert all(_open(c, who, other, path) == NOT_FOUND for other in {anns, bobs, old, "doc_0123456789abcdef"} - theirs)
    assert _open(c, {}, old, path)[0] == 401

    c.delete(f"{API}/documents/{anns}", headers=people.ann)
    assert _open(c, people.ann, anns, path) == NOT_FOUND


@pytest.mark.parametrize("path", ["", "/passages"], ids=["the file", "its passages"])
@pytest.mark.parametrize("wrong", ["another key", "a changed row"])
def test_passages_that_do_not_open_are_not_taken_for_a_missing_file(start, path, wrong):
    c = start()
    people = _people(c)
    doc_id = _add(c, people.ann, "Penguins.txt", _sentences(30))
    with session_scope() as db:
        first, second, *_ = db.execute(select(Chunk).order_by(Chunk.position)).scalars()
        assert "penguins" not in first.text + second.text  # sealed: the table shows none of it
        if wrong == "a changed row":
            first.text = second.text

    c = start(**({"RAG_SECRET_KEY": _key()} if wrong == "another key" else {}))
    for who in (people.ann, people.admin):  # the reason is on the admin's own pages
        status, body = _open(c, who, doc_id, path)
        assert (status, body["message"]) == (503, LIBRARY_UNAVAILABLE)


def test_a_file_in_numbers(start, tmp_path):
    pages = [_sentences(6), "", _sentences(9, "camels and what they carry through the desert")]  # the second is blank
    c = start(RAG_CHUNKER__CHUNK_SIZE="120", RAG_CHUNKER__OVERLAP="20")
    ann = _people(c).ann
    doc_id = _add(c, ann, "Report.pdf", _make_pdf(tmp_path / "Report.pdf", pages).read_bytes())
    passages = _passages(c, ann, doc_id)
    lengths = [len(p["text"]) for p in passages]
    assert min(lengths) < max(lengths) and {p["page_number"] for p in passages} == {1, 3}
    expected = {
        "doc_id": doc_id, "document_name": "Report.pdf", "visibility": "private",
        "added_at": _listed(c, ann)[doc_id]["added_at"], "format": "pdf", "pages": 2,
        "passages": len(lengths), "characters": sum(lengths),
        "shortest_passage": min(lengths), "longest_passage": max(lengths),
        "cut": {"chunk_size": 120, "overlap": 20, "note": study.SIZES_NOW}, "words_only": False,
    }
    assert abs(expected["added_at"] - time.time()) < 600
    assert _open(c, ann, doc_id) == (200, expected)

    c = start(RAG_CHUNKER__CHUNK_SIZE="300", RAG_CHUNKER__OVERLAP="30")  # the file stays as it was cut
    expected["cut"].update(chunk_size=300, overlap=30)
    assert _open(c, ann, doc_id) == (200, expected)


def test_a_file_says_what_read_it(start, tmp_path):
    read_by = {
        "a.md": "markdown", "a.txt": "text", "a.json": "json", "a.csv": "csv",
        "a.pdf": "pdf", "a.docx": "docx", "a.xlsx": "xlsx", "a.db": "sqlite",
    }
    assert set(read_by.values()) == {loader.name for loader in default_registry()._loaders} - {"image_ocr"}
    # No two say the same: the same words would be the same document.
    (tmp_path / "a.md").write_text("# Penguins\n\nThey live in Antarctica.")
    (tmp_path / "a.txt").write_text("Camels live in deserts.")
    (tmp_path / "a.json").write_text('{"otters": "rivers"}')
    (tmp_path / "a.csv").write_text("animal,home\nmoles,tunnels\n")
    _make_pdf(tmp_path / "a.pdf", ["Eagles live in the mountains."])
    _make_docx(tmp_path / "a.docx", ["Whales live in the sea."])
    _make_xlsx(tmp_path / "a.xlsx", {"One": [["animal"], ["squirrels"]], "Two": [["home"], ["trees"]]})
    _make_sqlite(tmp_path / "a.db", {"animals": [("bees", "hives")]})

    c = start()
    admin = _people(c).admin
    opened = {}
    for name in read_by:
        doc_id = _add(c, admin, name, (tmp_path / name).read_bytes())
        opened[name] = _open(c, admin, doc_id)[1]
    assert {name: body["format"] for name, body in opened.items()} == read_by
    assert {name: body["pages"] for name, body in opened.items() if body["pages"]} == {"a.pdf": 1, "a.xlsx": 2, "a.db": 1}
    assert {body["visibility"] for body in opened.values()} == {"private"}

    # No loader read a text that was sent as text, whatever comes with it.
    claims = {"document_name": "typed.pdf", "loader": "PDFLoader", "mime_type": "application/pdf", "tag": "mine"}
    c.post(f"{API}/ingest/text", headers=admin, json={"documents": ["Typed by hand."], "metadatas": [claims], "reset": False})
    typed = next(d for d in _listed(c, admin).values() if d["document_name"] == "typed.pdf")
    body = _open(c, admin, typed["doc_id"])[1]
    assert (body["format"], body["pages"], body["passages"]) == (None, None, 1)
    [stored] = [r["metadata"] for r in c.app.state.pipeline.chunk_records if r["metadata"]["document_id"] == typed["doc_id"]]
    assert stored["tag"] == "mine" and not stored.keys() & {"loader", "mime_type"}


# --------------------------------------------------------------------------- #
# Trying another cut
# --------------------------------------------------------------------------- #


def test_a_preview_shows_what_adding_the_text_would_give(start):
    text = _sentences(40).replace("number 7", "number\x00 7")  # whatever becomes of such a character, it does in both
    c = start(RAG_CHUNKER__CHUNK_SIZE="120", RAG_CHUNKER__OVERLAP="20")
    ann = _people(c).ann
    stored = _passages(c, ann, _add(c, ann, "Penguins.txt", text))

    body = _preview(c, ann, text, 120, 20).json()
    assert body.pop("request_id")
    assert body == {
        "chunk_size": 120, "overlap": 20, "count": len(stored),
        "passages": [{"index": p["chunk_index"], "text": p["text"], "chars": p["chars"]} for p in stored],
    }
    larger = _preview(c, ann, text, 400, 150).json()  # not the server's own sizes
    assert [p["text"] for p in larger["passages"]] == _cut(text, 400, 150) != _cut(text, 120, 20)
    assert (larger["chunk_size"], larger["overlap"]) == (400, 150)

    blank = _preview(c, ann, " \n ").json()
    assert (blank["count"], blank["passages"]) == (0, [])


def test_a_preview_works_out_no_ids(start, monkeypatch):
    """They take the whole text through Unicode normalization. A Python without the fix for CVE-2026-3276 is busy
    with these accents for the better part of a minute, and one person may try many cuts in that time."""
    normalized: List[str] = []
    monkeypatch.setattr("src.identity.normalize_text", lambda text: normalized.append(text) or "")
    c = start(pipeline=False)
    r = _preview(c, _people(c).ann, "e" + "\u0301\u0316" * 99_999)
    assert r.status_code == 200 and r.json()["count"] > 1 and normalized == []


SIZE = "Choose a passage size from 50 to 4,000 characters."
OVERLAP = "Choose an overlap from 0 to {} characters. It can be at most half of the passage size."


@pytest.mark.parametrize("chars, chunk_size, overlap, refusal", [
    (200_000, 4000, 2000, None),
    (200_001, 4000, 2000, "This text has 200,001 characters. A preview takes up to 200,000, so try a part of it."),
    (100, 50, 25, None),
    (100, 49, 10, SIZE),
    (100, 4001, 10, SIZE),
    (100, 100, 0, None),
    (100, 100, -1, OVERLAP.format("50")),
    (100, 100, 51, OVERLAP.format("50")),
    (100, 101, 50, None),
    (100, 101, 51, OVERLAP.format("50")),
    (100, 4000, 2001, OVERLAP.format("2,000")),
])
def test_a_preview_past_its_bounds_is_refused_with_what_would_do(start, chars, chunk_size, overlap, refusal):
    c = start(pipeline=False)
    r = _preview(c, _people(c).ann, "a" * chars, chunk_size, overlap)
    assert (r.status_code, r.json().get("message")) == ((422, refusal) if refusal else (200, None))


def test_a_preview_keeps_nothing(start, tmp_path, caplog):
    c = start(RAG_CACHE__BACKEND="memory", RAG_LOGGING__LEVEL="DEBUG")
    ann = _people(c).ann
    _add(c, ann, "Penguins.txt", _sentences(3))

    def kept():
        with get_engine().connect() as db:
            rows = {t.name: db.execute(select(t)).all() for t in Base.metadata.sorted_tables if t.name not in ("rate_limits", "usage_events")}
        return rows, len(c.app.state.pipeline.cache), sorted(tmp_path.glob("server/**/*"))

    before = kept()
    with caplog.at_level(logging.DEBUG):
        text = "Zanzibar is where the treasure is buried. " * 20
        answers = [
            _preview(c, ann, text),
            _preview(c, ann, text * 300),
            _preview(c, ann, text, overlap=90),
            c.post(f"{API}/study/chunk-preview", headers=ann, json={"text": text}),
        ]
    assert [r.status_code for r in answers] == [200, 422, 422, 422]
    assert kept() == before
    assert "chunk-preview" in caplog.text and "Zanzibar" not in caplog.text
    assert not any("Zanzibar" in r.text for r in answers[1:])


@pytest.mark.parametrize("sentence", [
    "\x01" * 24 + ". ",  # six bytes a character
    "\x01" * 12 + "。",  # and nearly every one of them comes in two passages
    "🐧" * 24 + ". ",
    "a. ",
], ids=["control characters", "most control characters", "emoji", "short sentences"])
def test_the_longest_text_is_cut_in_time_and_fits_in_one_answer(start, sentence):
    """The smallest passages with the most overlap: the longest answer there is."""
    c = start(pipeline=False)
    ann = _people(c).ann
    text = (sentence * 200_000)[:200_000]
    begun = time.perf_counter()
    r = _preview(c, ann, text, 50, 25)
    assert time.perf_counter() - begun < 20  # a hosted request may take 300 seconds; this is under one
    assert r.status_code == 200 and r.json()["count"] > 4000
    assert len(r.content) < MOST_SENT


def test_previews_have_a_limit_of_their_own_that_lets_a_slider_move(start, monkeypatch):
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_800_000_000)  # the first second of a minute, for as long as this takes
    monkeypatch.setattr(ratelimit, "_next_sweep", 0)
    c = start(pipeline=False)
    people = _people(c)
    text = _sentences(20)
    assert {_preview(c, people.ann, text, size).status_code for size in range(100, 200)} == {200}

    c = start(pipeline=False, RAG_LIMITS__PREVIEWS="[1, 60]", RAG_LIMITS__SEARCHES="[1, 60]")
    assert _preview(c, people.bob, text).status_code == 200
    refused = _preview(c, people.bob, text)
    assert (refused.status_code, refused.json()["message"]) == (429, "Too many previews. Try again in 1 minute.")
    assert c.post(f"{API}/search", headers=people.bob, json={"query": "penguins"}).status_code != 429
    assert {_preview(c, people.admin, text).status_code for _ in range(3)} == {200}

    c = start(pipeline=False, RAG_AUTH__REQUIRED="false", RAG_LIMITS__PREVIEWS="[1, 60]")  # one trusted user
    assert {_preview(c, {}, text).status_code for _ in range(3)} == {200}


def test_reading_passages_has_a_limit_of_its_own_that_lets_a_person_go_through_a_file(start, monkeypatch):
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_800_000_000)  # the first second of a minute, for as long as this takes
    monkeypatch.setattr(ratelimit, "_next_sweep", 0)
    c = start()
    people = _people(c)
    # Each reads a file of their own.
    anns, bobs, admins = (
        _add(c, who, "penguins.txt", _sentences(20, animal))
        for who, animal in ((people.ann, "penguins"), (people.bob, "camels"), (people.admin, "otters"))
    )
    doc_id = bobs

    def read(who, path: str = f"/documents/{bobs}/passages"):
        return c.get(f"{API}{path}", headers=who)

    one_vector = f"/lab/vectors?document_ids={bobs}&limit=1"
    theirs = f"/lab/vectors?document_ids={anns}&limit=1"
    assert {read(people.ann, theirs).status_code for _ in range(100)} == {200}  # as fast as "next" can be pressed

    c = start(RAG_LIMITS__READINGS="[2, 60]", RAG_LIMITS__SEARCHES="[1, 60]")
    assert [read(people.bob).status_code, read(people.bob, one_vector).status_code] == [200, 200]
    for refused in (read(people.bob), read(people.bob, one_vector)):  # they count together
        assert (refused.status_code, refused.json()["message"]) == (
            429, "Too many passages were asked for. Try again in 1 minute.",
        )
    assert _open(c, people.bob, doc_id)[0] == 200  # its numbers are not its passages
    assert c.post(f"{API}/search", headers=people.bob, json={"query": "penguins"}).status_code == 200
    assert {read(people.admin, f"/documents/{admins}/passages").status_code for _ in range(5)} == {200}


# --------------------------------------------------------------------------- #
# How the server is set up
# --------------------------------------------------------------------------- #

SWITCHED_OFF = "It is turned off. The admin can turn it on in Settings."
NO_CHAT_MODEL = "No chat model is set up yet. The admin can choose a provider and add its API key in Settings."


def test_the_setup_of_a_new_hosted_server(start):
    c = start(RAG_INGESTION__MAX_UPLOAD_BYTES="33554432", RAG_INGESTION__MAX_CHUNKS="3000",
              RAG_INGESTION__MAX_CHUNKS_PER_USER="1000")
    ann = _people(c).ann
    assert _setup(c, ann) == {
        "hosted": True,
        "cut": {"chunk_size": 500, "overlap": 50},
        "embedding": {"model": "all-MiniLM-L6-v2", "dimension": 384, "normalized": True},
        "search": {
            "passages_fetched": 10,
            "merge_constant": 60,
            "question_rewriting": {"on": False, "methods": ["multi_query"], "follow_ups": False},
            "second_reading": {"on": False, "model": ENGLISH_RERANKER_MODEL},
            "passages_sent": 3,
        },
        "chat_model": None,
        "limits": {"largest_file_bytes": 33554432, "passages_per_account": 1000, "passages_in_all": 3000},
        "left_out": [
            {"step": "question_rewriting", "reason": "switched_off", "why": SWITCHED_OFF},
            {"step": "second_reading", "reason": "switched_off", "why": SWITCHED_OFF},
            {"step": "answer", "reason": "no_chat_model", "why": NO_CHAT_MODEL},
            {"step": "server_indexes", "reason": "no_disk", "why": study.NO_DISK},
        ],
    }
    assert c.get(f"{API}/study/setup").status_code == 401

    # What it says is left out is.
    _add(c, ann, "Penguins.txt", _sentences(3))
    asked = c.post(f"{API}/ask", headers=ann, json={"query": "penguins"})
    assert (asked.status_code, asked.json()["message"]) == (503, NO_CHAT_MODEL)
    assert c.get(f"{API}/indexes", headers=ann).status_code == 404


def _reasons(c, who) -> Dict[str, str]:
    return {left["step"]: left["reason"] for left in _setup(c, who)["left_out"]}


@pytest.mark.parametrize("problem, no_answer, why", [
    (None, "no_chat_model", NO_CHAT_MODEL),
    ("The saved API keys could not be read.", "chat_model_not_in_use", CHAT_MODEL_NOT_IN_USE),
], ids=["none-chosen", "not-in-use"])
@pytest.mark.parametrize("on, second_reading", [("false", "switched_off"), ("true", "not_installed")])
def test_a_step_is_left_out_for_the_same_reason_in_the_setup_as_in_an_answer(
    start, monkeypatch, tmp_path, on, second_reading, problem, no_answer, why,
):
    """Nobody chose a chat model, or the chosen one cannot be used: the pages go by the code, and say something else for each."""
    monkeypatch.setattr("src.reranker.PROJECT_ROOT", tmp_path if on == "true" else PROJECT_ROOT)
    c = start(RAG_QUERY_EXPANSION__ENABLED=on, RAG_RERANKER__ENABLED=on)
    monkeypatch.setattr(c.app.state.pipeline, "chat_model_problem", problem)
    rewriting = no_answer if on == "true" else "switched_off"
    ann = _people(c).ann
    _add(c, ann, "Penguins.txt", _sentences(3))
    asked = c.post(f"{API}/ask", headers=ann, json={
        "query": "And what do they eat?", "history": [{"question": "Where do penguins live?", "answer": "In Antarctica [1]."}],
        "stream": True, "return_steps": True,
    }).text
    parts = [json.loads(event.split("\n")[0])["steps"] for event in asked.split("event: steps\ndata: ")[1:]]
    steps = {name: step for part in parts for name, step in part.items()}
    left_out = {
        "question_rewriting": steps["question"]["reworded"]["reason"],
        "second_reading": steps["second_reading"]["reason"],
        "answer": steps["answer"]["reason"],
    }
    assert left_out == {"question_rewriting": rewriting, "second_reading": second_reading, "answer": no_answer}
    assert _reasons(c, ann) == {**left_out, "server_indexes": "no_disk"}
    assert (steps["question"]["restated"]["reason"], steps["prompt"]["reason"]) == (no_answer, no_answer)

    # The sentence, where the Ask page reads it and in the setup. What is wrong is the admin's to read.
    assert json.loads(asked.split("event: error\ndata: ")[1].split("\n")[0])["message"] == why
    setup = _setup(c, ann)
    assert setup["chat_model"] is None and {left["why"] for left in setup["left_out"] if left["reason"] == no_answer} == {why}
    assert problem is None or (problem not in json.dumps(setup) and problem not in asked)


def _choose_a_chat_model(c, admin, key: str = "made-up", **choice) -> None:
    assert c.put(f"{API}/models/online/groq/key", headers=admin, json={"api_key": key}).status_code == 200
    chosen = c.post(f"{API}/models/select", headers=admin, json={"provider": "groq", "model": "some-model", **choice})
    assert chosen.status_code == 200, chosen.text


def _stands(c, people: People) -> Tuple[Optional[dict], Optional[Tuple[str, str]], Optional[str]]:
    """What a member reads of the chat model, and what the admin reads of it in Settings."""
    setup = _setup(c, people.ann)
    assert setup == _setup(c, people.admin)
    left = next(((left["reason"], left["why"]) for left in setup["left_out"] if left["step"] == "answer"), None)
    return setup["chat_model"], left, c.get(f"{API}/models/active", headers=people.admin).json()["cannot_answer"]


GROQ = {"provider": "groq", "provider_label": "Groq", "model": "some-model", "fixed": False}
NOT_IN_USE = ("chat_model_not_in_use", CHAT_MODEL_NOT_IN_USE)


@pytest.mark.parametrize("form", ["hosted, sealed", "faiss"])
def test_a_chosen_model_whose_key_is_removed_is_not_said_to_answer(start, monkeypatch, form):
    """The setup went on naming it as the one that writes every answer, while no question got one."""
    monkeypatch.setattr(GroqProvider, "generate", lambda self, *_, **__: "Fish [1].")
    c = start(**FORMS[form])
    people = _people(c)
    _add(c, people.ann, "Penguins.txt", _sentences(3))
    _choose_a_chat_model(c, people.admin)
    assert _stands(c, people) == (GROQ, None, None)

    assert c.delete(f"{API}/models/online/groq/key", headers=people.admin).status_code == 200
    assert _stands(c, people) == (GROQ, NOT_IN_USE, "No API key for Groq is saved. Enter one, or choose another model.")
    asked = c.post(f"{API}/ask", headers=people.ann, json={"query": "penguins"})
    assert (asked.status_code, asked.json()["message"]) == (503, CHAT_MODEL_NOT_IN_USE)
    streamed = c.post(f"{API}/ask", headers=people.ann, json={"query": "penguins", "stream": True, "return_steps": True}).text
    assert CHAT_MODEL_NOT_IN_USE in streamed and "API key" not in streamed
    last = json.loads(streamed.split("event: steps\ndata: ")[-1].split("\n")[0])["steps"]
    assert {step: did["reason"] for step, did in last.items()} == {"prompt": NOT_IN_USE[0], "answer": NOT_IN_USE[0]}

    c.put(f"{API}/models/online/groq/key", headers=people.admin, json={"api_key": MINE})
    assert _stands(c, people) == (GROQ, None, None)
    assert c.post(f"{API}/ask", headers=people.ann, json={"query": "penguins"}).json()["answer"] == "Fish [1]."


def test_a_provider_that_refused_the_last_question_is_not_said_to_answer(start, monkeypatch):
    """Nothing is asked to find out how it stands: that would be a request for every page somebody opens."""
    calls: List[str] = []
    says = [401]

    def request(method: str, url: str, **_: object) -> SimpleNamespace:
        calls.append(url)
        reply = {"choices": [{"message": {"content": "Fish [1]."}, "finish_reason": "stop"}]}
        return SimpleNamespace(status_code=says[0], text="{}", json=lambda: reply)

    monkeypatch.setattr("src.providers.online_base.requests.request", request)
    c = start()
    people = _people(c)
    _add(c, people.ann, "Penguins.txt", _sentences(3))
    _choose_a_chat_model(c, people.admin)

    def ask() -> str:
        return c.post(f"{API}/ask", headers=people.ann, json={"query": "penguins"}).json()["answer"]

    assert "Groq rejected the API key (HTTP 401)." in ask()
    assert _stands(c, people) == (
        GROQ, NOT_IN_USE, "Groq rejected the API key (HTTP 401). Remove the key and save another one, or choose another model.",
    )
    assert _setup(c, people.ann)["search"]["question_rewriting"]["follow_ups"] is False
    assert len(calls) == 1

    says[0] = 200  # it is asked all the same, and answers again
    assert ask() == "Fish [1]." and len(calls) == 2
    assert _stands(c, people) == (GROQ, None, None)


def test_a_model_beside_the_server_that_does_not_run_is_not_said_to_answer(start, ollama):
    c = start(**FORMS["faiss"])
    people = _people(c)
    assert _stands(c, people)[1:] == (None, None)
    ollama.running = False
    assert _stands(c, people)[1:] == (("not_running", study.NO_OLLAMA), study.NO_OLLAMA)


def test_the_setup_follows_what_the_admin_changes_on_every_instance(start):
    c = start()
    people = _people(c)
    beside = start(beside=True)
    _choose_a_chat_model(c, people.admin)
    changed = c.patch(f"{API}/config/runtime/live", headers=people.admin, json={
        "retrieval_rrf_k": 42, "retrieval_candidates_per_modality": 25, "reranker_enabled": True,
        "expansion_enabled": True, "expansion_strategies": ["hyde", "multi_query"],
    })
    assert changed.status_code == 200, changed.text
    for server in (c, beside):
        setup = _setup(server, people.ann)
        assert setup["search"] == {
            "passages_fetched": 25,
            "merge_constant": 42,
            "question_rewriting": {"on": True, "methods": ["hyde", "multi_query"], "follow_ups": True},
            "second_reading": {"on": True, "model": ENGLISH_RERANKER_MODEL},
            "passages_sent": 3,
        }
        assert setup["chat_model"] == GROQ
        assert [left["step"] for left in setup["left_out"]] == ["server_indexes"]


def test_rewriting_that_is_on_without_a_chat_model_is_left_out_for_want_of_one(start, monkeypatch):
    monkeypatch.setattr(GroqProvider, "complete", lambda self, **asked: "What do the birds eat?")
    c = start(RAG_QUERY_EXPANSION__ENABLED="true", RAG_CACHE__BACKEND="memory")
    people = _people(c)
    left_out = _left_out(c, people.ann)
    assert left_out["question_rewriting"] == left_out["answer"] == NO_CHAT_MODEL

    # So it is: a search asks nobody for other words and says why.
    _add(c, people.ann, "Penguins.txt", _sentences(3))
    reworded = _search(c, people.ann)["steps"]["question"]["reworded"]
    assert (reworded["ran"], reworded["reason"], reworded["errors"]) == (False, "no_chat_model", [])

    # What was found without them is kept, and not given out as found with them once there is a chat model.
    question = {"query": "penguins", "k": 3, "return_trace": True}
    traces = [c.post(f"{API}/search", headers=people.ann, json=question).json()["trace"] for _ in range(2)]
    assert [(trace["from_cache"], trace["strategies_used"]) for trace in traces] == [(True, []), (True, [])]
    _choose_a_chat_model(c, people.admin)
    trace = c.post(f"{API}/search", headers=people.ann, json=question).json()["trace"]
    assert (trace["from_cache"], trace["strategies_used"]) == (False, ["multi_query"])


@pytest.mark.parametrize("engine, model", [("torch", "some/other-reranker"), ("onnx", ENGLISH_RERANKER_MODEL)])
def test_a_server_with_a_disk_names_the_model_that_would_read_a_second_time(start, engine, model):
    """The onnx engine has the one it ships with, whatever the setting says."""
    c = start(**FORMS["faiss"], RAG_EMBEDDER__ENGINE=engine, RAG_RERANKER__MODEL_NAME="some/other-reranker",
              RAG_LLM__MODEL="tinyllama")
    setup = _setup(c, _people(c).ann)
    assert setup["search"]["second_reading"] == {"on": False, "model": model}
    chat_model = {"provider": "ollama", "provider_label": "Ollama (local)", "model": "tinyllama", "fixed": False}
    assert (setup["hosted"], setup["chat_model"]) == (False, chat_model)
    assert setup["limits"] == {"largest_file_bytes": 100 * 1024 * 1024, "passages_per_account": None, "passages_in_all": None}
    assert [left["step"] for left in setup["left_out"]] == ["question_rewriting", "second_reading"]


@pytest.mark.parametrize("model, has, reason, why", [
    ("tinyllama", ["mistral:latest", "tinyllama:latest"], None, None),
    ("Llama3.2:3b", ["llama3.2:3b"], None, None),  # Ollama does not mind the case
    ("llama3.2:3b", ["llama3.2:1b"], "not_installed", "does not have this model"),
    ("tinyllama", [], "not_installed", "does not have this model"),
    ("tinyllama", None, "not_running", "cannot be reached"),
])
def test_a_server_with_a_disk_says_whether_its_chat_model_can_answer(start, ollama, model, has, reason, why):
    c = start(**FORMS["faiss"], RAG_LLM__MODEL=model, RAG_QUERY_EXPANSION__ENABLED="true")
    ann = _people(c).ann
    ollama.running, ollama.models = has is not None, has or []
    setup = _setup(c, ann)
    assert setup["chat_model"] == {"provider": "ollama", "provider_label": "Ollama (local)", "model": model, "fixed": False}  # chosen, running or not
    left_out, reasons = _left_out(c, ann), _reasons(c, ann)
    said = [left_out.get(step, "") for step in ("answer", "question_rewriting")]
    assert all(why in sentence for sentence in said) if why else said == ["", ""]
    assert [reasons.get(step) for step in ("answer", "question_rewriting")] == [reason] * 2
    assert setup["search"]["question_rewriting"]["follow_ups"] is (why is None)


def test_a_model_for_the_second_reading_that_is_still_to_be_downloaded_is_not_said_to_be_there(start, monkeypatch, tmp_path):
    c = start(**FORMS["faiss"], RAG_EMBEDDER__ENGINE="torch", RAG_RERANKER__MODEL_NAME="some/other-reranker")
    people = _people(c)
    monkeypatch.setattr("huggingface_hub.constants.HF_HUB_CACHE", str(tmp_path / "hub"))
    assert "not on this server yet" in _left_out(c, people.ann)["second_reading"]
    assert _reasons(c, people.ann)["second_reading"] == "not_downloaded"

    downloaded = tmp_path / "hub" / "models--some--other-reranker" / "snapshots" / "main"
    downloaded.mkdir(parents=True)
    (downloaded / "config.json").write_text("{}")
    assert _left_out(c, people.ann)["second_reading"] == SWITCHED_OFF

    for name, why in ((str(tmp_path), SWITCHED_OFF), ("no name / of a model", study.NOT_DOWNLOADED)):  # a folder will do
        chosen = c.patch(f"{API}/config/runtime/live", headers=people.admin, json={"reranker": {"model": name}})
        assert chosen.status_code == 200, chosen.text
        assert _left_out(c, people.ann)["second_reading"] == why


def _search(c, who, query: str = "penguins") -> dict:
    r = c.post(f"{API}/search", headers=who, json={"query": query, "k": 3, "return_steps": True})
    assert r.status_code == 200, r.text
    return r.json()


def test_the_model_that_reads_a_second_time_goes_by_one_name_everywhere(start):
    c = start(RAG_RERANKER__MODEL_NAME="some/other-reranker", RAG_RERANKER__ENABLED="true")
    people = _people(c)
    _add(c, people.ann, "Penguins.txt", _sentences(3))
    reading = _search(c, people.ann)["steps"]["second_reading"]
    assert reading["ran"]  # with the one model the onnx engine ships with
    assert {
        reading["model"],
        c.get(f"{API}/status", headers=people.ann).json()["reranker_model"],
        _setup(c, people.ann)["search"]["second_reading"]["model"],
        c.get(f"{API}/config/runtime", headers=people.admin).json()["live"]["reranker"]["model"],
    } == {ENGLISH_RERANKER_MODEL}


def test_a_server_without_a_model_for_the_second_reading_refuses_to_switch_it_on(start, monkeypatch, tmp_path):
    monkeypatch.setattr("src.reranker.PROJECT_ROOT", tmp_path)
    c = start()
    people = _people(c)
    assert _left_out(c, people.ann)["second_reading"] == study.NO_RERANKER  # not that the admin can turn it on

    refused = c.patch(f"{API}/config/runtime/live", headers=people.admin, json={"reranker_enabled": True})
    assert (refused.status_code, refused.json()["details"]) == (400, {"field": "reranker_enabled"})
    assert "not installed on this server" in refused.json()["message"] and str(tmp_path) not in refused.text
    _add(c, people.ann, "Penguins.txt", _sentences(3))
    assert _search(c, people.ann)["steps"]["second_reading"]["reason"] == "not_installed"


def test_a_second_reading_switched_on_in_the_environment_does_not_stop_searches(start, monkeypatch, tmp_path):
    monkeypatch.setattr("src.reranker.PROJECT_ROOT", tmp_path)
    c = start(RAG_RERANKER__ENABLED="true")
    people = _people(c)
    _add(c, people.ann, "Penguins.txt", _sentences(3))
    found = _search(c, people.ann)
    assert found["results"] and found["steps"]["second_reading"]["reason"] == "not_installed"
    assert _left_out(c, people.ann)["second_reading"] == study.NO_RERANKER
    assert c.get(f"{API}/status", headers=people.ann).json()["reranker_enabled"] is False
    # Only switching it on is refused: sent as it already is, it stops no other setting.
    settings = {"reranker_enabled": True, "retrieval_rrf_k": 42}
    assert c.patch(f"{API}/config/runtime/live", headers=people.admin, json=settings).status_code == 200


@pytest.mark.parametrize("missing", ["tesseract", "pytesseract", "PIL"])
def test_a_server_that_cannot_read_pictures_says_so(start, installed, missing):
    c = start()
    ann = _people(c).ann
    assert "text_in_pictures" not in _left_out(c, ann)
    installed.remove(missing)
    assert "Tesseract" in _left_out(c, ann)["text_in_pictures"]
    assert _reasons(c, ann)["text_in_pictures"] == "not_installed"


def test_the_setup_says_how_many_passages_an_answer_is_written_from(start, monkeypatch):
    # On the class, as the server makes a new one whenever its settings change: nothing may leave this test.
    monkeypatch.setattr(GroqProvider, "generate", lambda self, prompt, context, **_: f"{len(context)} passages")
    c = start()
    people = _people(c)
    _add(c, people.ann, "Penguins.txt", _sentences(60))
    _choose_a_chat_model(c, people.admin)
    asked = c.post(f"{API}/ask", headers=people.ann, json={"query": "penguins"}).json()
    assert asked["answer"] == f"{_setup(c, people.ann)['search']['passages_sent']} passages"


def test_the_setup_is_the_same_for_everyone_and_says_nothing_about_what_is_stored(start):
    c = start(RAG_INGESTION__MAX_CHUNKS="50", RAG_INGESTION__MAX_CHUNKS_PER_USER="20")
    people = _people(c)
    empty = _setup(c, people.ann)
    _add(c, people.bob, "Camels.txt", _sentences(60, "camels"))
    _add(c, people.admin, "Handbook.txt", _sentences(30, "otters"))
    assert [_setup(c, who) for who in people] == [empty] * 3


def _text_settings(model: type = Settings, path: Tuple[str, ...] = ()) -> Iterator[str]:
    """The variable of every setting that is a text, those added later included."""
    for name, setting in model.model_fields.items():
        if isinstance(setting.annotation, type) and issubclass(setting.annotation, BaseModel):
            yield from _text_settings(setting.annotation, (*path, name))
        elif setting.annotation in (str, Optional[str]):
            yield f"RAG_{'__'.join((*path, name))}".upper()


# Shown on purpose (the models), a name the server has to know, or codes of countries and regions, which have a form of
# their own and stop the server otherwise. None is a secret or an address.
KNOWN = {
    "RAG_EMBEDDER__MODEL_NAME", "RAG_RERANKER__MODEL_NAME", "RAG_LLM__MODEL", "RAG_EMBEDDER__DEVICE",
    "RAG_BM25__LANGUAGE", "RAG_LOGGING__LEVEL", "RAG_LLM__PROVIDER", "RAG_AUTH__JWT_ALGORITHM", "RAG_DATABASE__SCHEMA_NAME",
    "RAG_LLM__COUNTRIES", "RAG_LLM__REGIONS_LEFT_OUT",
}


def _made_up() -> str:
    return f"fake{uuid.uuid4().hex}"


def test_the_setup_gives_no_secret_and_no_address_away(start, database_url, tmp_path):
    _people(start())  # before there is a mail server, which would have to send them a code

    words = {name: _made_up() for name in _text_settings() if name not in KNOWN}
    assert {
        "RAG_AUTH__JWT_SECRET", "RAG_AUTH__SMTP_PASSWORD", "RAG_AUTH__GOOGLE_CLIENT_SECRET", "RAG_AUTH__GITHUB_CLIENT_SECRET",
        "RAG_LLM__BASE_URL", "RAG_CACHE__REDIS_URL", "RAG_DATABASE__URL", "RAG_AUTH__ADMIN_EMAILS",
        "RAG_NEWSLETTER__EVENTS_SECRET",
    } <= set(words)
    # A signing secret has to be base64 of some bytes, made up like the rest: it is looked for in the answers too.
    words["RAG_NEWSLETTER__EVENTS_SECRET"] = base64.b64encode(uuid.uuid4().bytes * 2).decode()
    model_server, provider_key, secret_key = _made_up(), f"{_made_up()}QZXW", _key()
    c = start(**{
        **{name: f"http://{word}.internal:8080" if name.endswith("URL") else word for name, word in words.items()},
        "RAG_AUTH__ADMIN_EMAILS": f"admin@example.com,{words['RAG_AUTH__ADMIN_EMAILS']}@example.com",
        "RAG_ALERTS__TO": f"{words['RAG_ALERTS__TO']}@example.com",
        "RAG_NEWSLETTER__SENDER": f"{words['RAG_NEWSLETTER__SENDER']}@example.com",  # a sender has to be an address
        "RAG_LLM__ALLOWED_BASE_URLS": f'["http://{model_server}.internal/v1"]',
        "RAG_SECRET_KEY": secret_key,
    })

    def sign_in(name: str) -> Dict[str, str]:
        r = c.post(f"{API}/auth/login", json={"email": f"{name}@example.com", "password": MINE})
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    admin, ann = sign_in("admin"), sign_in("ann")
    _choose_a_chat_model(c, admin, provider_key, base_url=f"http://{model_server}.internal/v1")
    assert model_server in c.app.state.pipeline.llm.config.base_url
    hidden = {
        **words, "the model's address": model_server, "its key": provider_key, "the hint of its key": provider_key[-4:],
        "the secret key": secret_key, "the database": database_url, "a folder on the server": str(tmp_path),
    }
    for who in (admin, ann):
        shown = c.get(f"{API}/study/setup", headers=who)
        assert shown.json()["chat_model"] == GROQ
        assert [name for name, word in hidden.items() if word in shown.text] == []
