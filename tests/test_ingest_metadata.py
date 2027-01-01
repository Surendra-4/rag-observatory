"""What may be sent as metadata with a text, and what became of what was let in before.

Metadata is stored with every passage of its text and comes back with every list
and search, so one value that cannot be shown broke all of them, for everyone who
may read the text. Such a value is refused when it is sent, in words that say where
it is and what was expected. What is stored already is shown as well as it can be.
"""

from __future__ import annotations

import gc
import json
import math
import os
import secrets
import time
from typing import Any, Callable, Dict, Iterator, List, Optional

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from openpyxl import Workbook

from src.api.app import create_app
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.session import reset_engine
from src.metadata import check_metadata, readable_metadata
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

Headers = Dict[str, str]
Start = Callable[..., TestClient]


@pytest.fixture
def start(database_url: str, tmp_path, monkeypatch) -> Iterator[Start]:
    """Starts a server over this test's database and folder. Started again it is
    the same server after a restart."""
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

    def start(store: str, **env: str) -> TestClient:
        stop()
        for name, value in {**STORES[store], **env}.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        client = TestClient(create_app())
        client.__enter__()
        running.append(client)
        return client

    reset_engine()
    yield start
    stop()


def _join(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WAY_IN})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _read(r) -> Any:
    """An answer as a browser reads it, which knows no NaN."""
    assert r.status_code == 200, r.text
    return _parsed(r.text)


def _parsed(text: str) -> Any:
    def refuse(name: str) -> None:
        raise AssertionError(f"{name} is not JSON")

    return json.loads(text, parse_constant=refuse)


def _get(client: TestClient, who: Headers, path: str) -> Dict[str, Any]:
    return _read(client.get(f"{API}/{path}", headers=who))


def _send(client: TestClient, who: Headers, text: str, metadata: Dict[str, Any]) -> None:
    body = {"documents": [text], "metadatas": [metadata], "reset": False}
    _read(client.post(f"{API}/ingest/text", headers=who, json=body))


def _search(client: TestClient, who: Headers) -> List[Dict[str, Any]]:
    """Everything they may read."""
    return _read(client.post(f"{API}/search", headers=who, json={"query": "penguins", "k": 100}))["results"]


# --------------------------------------------------------------------------- #
# When it is sent
# --------------------------------------------------------------------------- #

NAME = "must be text or null."
PAGE = "must be a whole number or null."
FINITE = "must be a finite number."
PLAIN = "must be text, a number, true, false or null, not a list or an object."
HALF = "holds half of a character (a lone surrogate), which is not text."
# As JSON, the field that is wrong, and what the answer says about it.
REFUSED = {
    "a number for a name": ('{"document_name": 5}', ".document_name", NAME),
    "a list for a name": ('{"document_name": ["a"]}', ".document_name", NAME),
    "a number for a path": ('{"source_path": 5}', ".source_path", NAME),
    "a Roman page number": ('{"page_number": "iv"}', ".page_number", PAGE),
    "an empty page number": ('{"page_number": ""}', ".page_number", PAGE),
    "half a page": ('{"page_number": 3.5}', ".page_number", PAGE),
    "a yes for a page": ('{"page_number": true}', ".page_number", PAGE),
    "a list for a page": ('{"page_number": [1]}', ".page_number", PAGE),
    "a page that is no number": ('{"page_number": NaN}', ".page_number", PAGE),
    "a page past any book": ('{"page_number": 9223372036854775808}', ".page_number", PAGE),
    "no number": ('{"score": NaN}', ".score", FINITE),
    "more than any number": ('{"score": 1e999}', ".score", FINITE),
    "more than 64 bits": (
        '{"isbn": 9223372036854775808}', ".isbn", "must be a number of at most 64 bits. Send a longer one as text.",
    ),
    "a list": ('{"tags": ["a", "b"]}', ".tags", PLAIN),
    "an object": ('{"author": {"name": "Ada"}}', ".author", PLAIN),
    "half a character": ('{"note": "\\ud800"}', ".note", HALF),
    "half a character in a name": ('{"document_name": "caf\\udce9"}', ".document_name", HALF),
    "half a character in a field's own name": ('{"caf\\udce9": 1}', ".caf?", HALF),
    "a list under a long name": ('{"%s": []}' % ("k" * 5000), "." + "k" * 100, PLAIN),
    "a long note": (
        json.dumps({"note": "x" * 9989}), "",
        "takes 10,001 bytes as JSON. It is stored with every passage of the text, so at most 10,000 are taken.",
    ),
    "a long note in another script": (
        json.dumps({"note": "企" * 3330}), "",
        "takes 10,002 bytes as JSON. It is stored with every passage of the text, so at most 10,000 are taken.",
    ),
}


@needs_the_model
def test_what_could_not_be_shown_later_is_refused_when_it_is_sent(start):
    client = start("database")
    ann = _join(client, "ann")
    answers, expected = {}, {}
    for name, (sent, field, says) in REFUSED.items():
        body = '{"documents": ["One.", "Two."], "metadatas": [{"document_name": "Fine"}, %s], "reset": false}' % sent
        r = client.post(f"{API}/ingest/text", headers={**ann, "Content-Type": "application/json"}, content=body)
        answers[name] = (r.status_code, r.json().get("details"), r.json().get("message"))
        expected[name] = (400, {"field": f"metadatas[1]{field}"}, f"metadatas[1]{field} {says}")
    assert answers == expected
    assert _get(client, ann, "documents")["documents"] == []  # not the good one beside it either


KEPT = {
    "document_name": "Überblick 企鹅 🙂.pdf", "source_path": "C:\\Eigene Dateien\\Überblick.pdf", "page_number": 12,
    "author": "Ada", "year": -1843, "score": 0.5, "draft": False, "longest": 2**63 - 1, "": "a field without a name",
    "scanned": "with a \x00 in it",
}


@needs_the_model
@on_every_store
def test_what_is_taken_comes_back_as_it_was_sent_and_outlives_a_restart(start, store):
    client = start(store)
    ann = _join(client, "ann")
    _send(client, ann, "Penguins eat fish.", {**KEPT, "note": None})
    for _ in range(2):
        [hit] = _search(client, ann)
        assert json.dumps({key: hit["metadata"].get(key) for key in KEPT}) == json.dumps(KEPT)
        assert hit["metadata"].get("note") is None
        assert all(hit[key] == KEPT[key] for key in ("document_name", "source_path", "page_number"))
        client = start(store)


@needs_the_model
def test_the_most_that_is_taken_and_a_page_number_however_it_is_written(start):
    client = start("database")
    ann = _join(client, "ann")
    _send(client, ann, "Penguins eat krill.", {"note": "x" * 9988})  # 10,000 bytes as JSON
    for text, page in {"Penguins swim.": "12", "Penguins dive.": 12.0, "Penguins march.": None}.items():
        _send(client, ann, text, {"page_number": page})
    pages = {hit["text"]: hit["metadata"]["page_number"] for hit in _search(client, ann)}
    assert json.dumps(pages, sort_keys=True) == json.dumps(
        {"Penguins dive.": 12, "Penguins eat krill.": None, "Penguins march.": None, "Penguins swim.": 12}
    )


# --------------------------------------------------------------------------- #
# What an earlier release stored
# --------------------------------------------------------------------------- #

# What was sent with a text, and how the file is shown, besides a file that is as it should be.
FINE = {"document_name": "Fine", "source_path": None, "page_number": None, "added_at": 1}
VALUES: Dict[str, Any] = {
    "a number for a name": ({"document_name": 5}, {"document_name": "5"}),
    "a yes for a name": ({"document_name": True}, {"document_name": "true"}),
    "a number for a path": ({"source_path": 7}, {"source_path": "7"}),
    "a Roman page number": ({"page_number": "iv"}, {}),
    "half a page": ({"page_number": 3.5}, {}),
    "a page as text": ({"page_number": "12"}, {"page_number": 12}),
    "a date of their own": ({"added_at": "2024-05-01"}, {"added_at": None}),
    "nothing odd": ({}, {}),
}
# ChromaDB never took these.
LISTS: Dict[str, Any] = {
    "a list for a name": ({"document_name": ["a", 1]}, {"document_name": '["a", 1]'}),
    "a list for a page": ({"page_number": [1]}, {}),
    "a list and an object": ({"tags": ["a", "b"], "author": {"name": "Ada"}}, {}),
    "lists in lists": ({"tree": json.loads("[" * 300 + "]" * 300)}, {}),
}
# FAISS keeps its passages in a file of proper text, so it never took these either.
HALVES: Dict[str, Any] = {
    "half a character in a name": ({"document_name": "caf\udce9"}, {"document_name": "caf?"}),
    "half a character elsewhere": ({"note": "\ud800", "\udc00": ["\udc00"]}, {}),
}
# Nor did PostgreSQL take this in a column of JSON, but encrypted passages are not in one.
NO_NUMBER: Dict[str, Any] = {"a page that is no number": ({"page_number": math.nan, "score": math.inf}, {})}
STORED = {
    "chromadb": VALUES, "faiss": {**VALUES, **LISTS, **NO_NUMBER},
    "database": {**VALUES, **LISTS, **HALVES}, "sealed": {**VALUES, **LISTS, **HALVES, **NO_NUMBER},
}


def _as_an_earlier_release_stored(client: TestClient, owner: Any, text: str, metadata: Dict[str, Any]) -> None:
    """Straight into the store, as it was done before anyone looked at metadata."""
    pipeline = client.app.state.pipeline
    whole = {"document_name": "Fine", "added_at": 1, **({} if owner is None else {"owner_id": owner}), **metadata}
    [chunk] = pipeline.chunker.chunk_text(text, whole)
    pipeline._open_default_store().add_documents(
        [text], pipeline.embedder.encode([text], show_progress=False).tolist(), [chunk["metadata"]], [chunk["chunk_id"]],
    )


def _shown(client: TestClient, who: Headers) -> Dict[str, Dict[str, Any]]:
    """Every file they see, by its text: as the list shows it, and in the same
    way as every other request that reads it."""
    hits = {hit["doc_id"]: hit for hit in _search(client, who)}
    streamed = client.post(f"{API}/ask", headers=who, json={"query": "penguins", "k_docs": 20, "stream": True}).text
    [sources] = [_parsed(part.split("data: ", 1)[1]) for part in streamed.split("\n\n") if part.startswith("event: sources")]
    assert {source["doc_id"]: source for source in sources["sources"]} == hits
    vectors = {passage["doc_id"]: passage for passage in _get(client, who, "lab/vectors")["passages"]}
    shown = {}
    for listed in _get(client, who, "documents")["documents"]:
        doc_id = listed["doc_id"]
        hit, one = hits[doc_id], _get(client, who, f"documents/{doc_id}")
        whole = _get(client, who, f"documents/{doc_id}/passages")
        [passage] = whole["passages"]
        for other in (hit, vectors[doc_id], one, whole):
            assert other["document_name"] == listed["document_name"]
        for other in (vectors[doc_id], passage):
            assert other["page_number"] == hit["page_number"]
        assert hit["source_path"] == listed["source_path"]
        shown[passage["text"]] = {key: {**hit, **listed}[key] for key in FINE}
    assert len(shown) == len(hits) == len(vectors)
    return shown


@needs_the_model
@on_every_store
def test_what_an_earlier_release_stored_no_longer_breaks_anything(start, store):
    client = start(store)
    ann = _join(client, "ann")
    owner = _get(client, ann, "auth/me")["user"]["id"]
    for name, (metadata, _) in STORED[store].items():
        _as_an_earlier_release_stored(client, owner, f"Penguins, with {name}.", metadata)
    client = start(store)
    shown = _shown(client, ann)
    assert shown == {f"Penguins, with {name}.": {**FINE, **odd} for name, (_, odd) in STORED[store].items()}

    # Nor the conversations kept with the account, which show passages as they are now.
    sources = [
        {key: hit[key] for key in ("chunk_id", "doc_id", "hybrid_score", "rrf_score", "vector_rank", "bm25_rank")}
        for hit in _search(client, ann)
    ]
    turn = {"id": "t1", "question": "Penguins?", "mode": "answer", "answer": "Yes [1].", "state": "done", "sources": sources}
    talk = {"id": "c1", "at": 1000, "look_in": None, "turns": [turn]}
    for changed in ([talk], []):
        synced = _read(client.post(f"{API}/conversations/sync", headers=ann, json={"have": {}, "changed": changed}))
    kept = synced["conversations"][0]["turns"][0]["sources"]
    assert {p["text"]: (p["document_name"], p["page_number"]) for p in kept} == {
        text: (file["document_name"], file["page_number"]) for text, file in shown.items()
    }


@needs_the_model
@on_every_store
def test_nor_a_search_that_nothing_is_kept_from(start, store):
    """Where nobody signs in, what is found comes straight from the store."""
    client = start(store, RAG_AUTH__REQUIRED="false")
    for name, (metadata, _) in STORED[store].items():
        _as_an_earlier_release_stored(client, None, f"Penguins, with {name}.", metadata)
    client = start(store)
    assert _shown(client, {}) == {
        f"Penguins, with {name}.": {**FINE, **odd} for name, (_, odd) in STORED[store].items()
    }


@needs_the_model
def test_nor_an_index_built_on_chromadb(start):
    """That takes no list, so one such file made every build fail, for the whole library."""
    client = start("faiss", RAG_AUTH__REQUIRED="false")
    _as_an_earlier_release_stored(client, None, "Penguins, with a list.", {"tags": ["a", "b"]})
    client = start("faiss")
    build = client.post(f"{API}/indexes", json={"name": "other", "backend": "chromadb", "index_type": "hnsw"}).json()
    until = time.monotonic() + 60
    while (job := _get(client, {}, f"jobs/{build['job_id']}")["job"])["status"] not in ("succeeded", "failed"):
        assert time.monotonic() < until, job
        time.sleep(0.05)
    assert (job["status"], job["error"]) == ("succeeded", None)


@needs_the_model
@pytest.mark.parametrize("store", ["faiss", "sealed"])
def test_an_owner_that_is_no_account_hides_the_file_and_stops_nothing(start, store):
    """Releases without private files stored that field, too, as it was sent. Only
    a file without an owner is for everyone, so none of these may read as null."""
    client = start(store)
    admin, ann = _join(client, "admin"), _join(client, "ann")
    for owner in (17, math.nan, ["ann"], {"id": 1}):
        _as_an_earlier_release_stored(client, owner, f"Penguins of {owner}.", {})
    client = start(store)
    _send(client, ann, "Penguins eat fish.", {"document_name": "Hers"})
    assert list(_shown(client, ann)) == ["Penguins eat fish."]
    assert _search(client, admin) == _get(client, admin, "documents")["documents"] == []


# --------------------------------------------------------------------------- #
# Files, whose metadata the server makes
# --------------------------------------------------------------------------- #


@needs_the_model
@on_every_store
def test_a_file_whose_name_is_not_text_is_added_without_breaking_anything(start, store, tmp_path):
    """On Linux a file's name is any bytes. One such file broke the list and the searches of whoever had it."""
    def linked(name: bytes, content: str) -> str:
        """A file with this name, by way of a link whose own name can be sent."""
        path = os.path.join(os.fsencode(tmp_path), name)
        try:
            with open(path, "wb") as out:
                out.write(content.encode())
        except OSError:
            pytest.skip("names that are not text do not exist on this file system")
        link = tmp_path / f"link to {len(content)}.txt"
        link.symlink_to(os.fsdecode(path))
        return str(link)

    client = start(store, RAG_INGESTION__MAX_FILE_SIZE_BYTES="100")
    admin, ann = _join(client, "admin"), _join(client, "ann")
    paths = [linked(b"caf\xe9.txt", "Penguins eat fish."), linked(b"na\xefve.txt", "Penguins. " * 20)]
    added = _read(client.post(f"{API}/ingest/paths", headers=admin, json={"paths": paths, "reset": False}))
    assert added["successes"] == [str(tmp_path / "caf?.txt")]
    assert [failure["reason"].split(" is ")[0] for failure in added["failures"]] == ["na?ve.txt"]  # too large
    for _ in range(2):
        [file] = _shown(client, admin).values()
        assert (file["document_name"], file["source_path"]) == ("caf?.txt", str(tmp_path / "caf?.txt"))
        assert _get(client, ann, "documents")["documents"] == [] == _search(client, ann)
        client = start(store)


@needs_the_model
def test_a_long_name_inside_a_file_is_cut_short(start, tmp_path):
    """A sheet's name is stored with every passage of the sheet, so a small file could fill the database."""
    book = Workbook()
    book.active.append(["Penguins eat fish."])
    book.active._WorkbookChild__title = "x" * 50_000  # the property warns past the 31 that Excel takes
    book.save(tmp_path / "book.xlsx")
    client = start("database")
    ann = _join(client, "ann")
    with open(tmp_path / "book.xlsx", "rb") as file:
        _read(client.post(f"{API}/ingest/files", headers=ann, files={"files": file}, data={"reset": "false"}))
    [hit] = _search(client, ann)
    assert hit["metadata"]["sheet_name"] == "x" * 255


# --------------------------------------------------------------------------- #
# The text itself
# --------------------------------------------------------------------------- #


@needs_the_model
@on_every_store
def test_a_character_nobody_can_see_is_left_out_however_a_text_is_sent(start, store, tmp_path):
    """A PDF, or a file of UTF-16, can be full of NULs. PostgreSQL stores no text that
    holds one, and elsewhere the word it stood in was lost to the word search."""
    client = start(store)
    ann = _join(client, "ann")

    def file(how: str) -> bytes:
        return f"Pen\x00guins eat krill, {how}.".encode()

    typed = {"documents": [file("typed").decode(), "\x00 \x00"], "reset": False}
    _read(client.post(f"{API}/ingest/text", headers=ann, json=typed))
    sent = {"files": ("one.txt", file("sent"))}
    _read(client.post(f"{API}/ingest/files", headers=ann, files=sent, data={"reset": "false"}))
    (tmp_path / "two.txt").write_bytes(file("on the server"))
    _read(client.post(f"{API}/ingest/paths", headers=ann, json={"paths": [str(tmp_path / "two.txt")], "reset": False}))
    parts = file("in parts")
    upload = client.post(f"{API}/ingest/uploads", headers=ann, json={"filename": "three.txt", "size": len(parts)}).json()
    client.put(f"{API}/ingest/uploads/{upload['upload_id']}/parts/0", headers=ann, content=parts)
    _read(client.post(f"{API}/ingest/uploads/{upload['upload_id']}/finish", headers=ann, json={}))

    found = _read(client.post(f"{API}/search", headers=ann, json={"query": "penguins", "k": 100, "return_steps": True}))
    texts = {hit["chunk_id"]: hit["text"] for hit in found["results"]}
    [by_word] = found["steps"]["word_search"]["lists"]
    assert sorted(texts[passage["chunk_id"]] for passage in by_word["passages"]) == [
        f"Penguins eat krill, {how}." for how in ("in parts", "on the server", "sent", "typed")
    ]


# --------------------------------------------------------------------------- #
# Both sides
# --------------------------------------------------------------------------- #


def test_what_stored_metadata_is_read_as_could_have_been_sent():
    """The two sides follow one set of rules: what is shown is never something
    that is refused, and reading changes nothing that is as it should be."""
    odd = [metadata for group in (VALUES, LISTS, HALVES, NO_NUMBER) for metadata, _ in group.values()]
    odd += [json.loads(sent) for name, (sent, _, _) in REFUSED.items() if name != "more than 64 bits" and "long" not in name]
    for metadata in odd:
        once = readable_metadata(metadata)
        check_metadata(once, "metadata")
        assert readable_metadata(once) == once
    assert json.dumps(readable_metadata(KEPT)) == json.dumps(KEPT)
    empty: Optional[Dict[str, Any]] = None  # a passage from before there was metadata
    assert readable_metadata(empty) == {}


def test_the_name_of_a_file_that_could_not_be_added_can_always_be_sent():
    """On Linux a file's name can hold half a character. The answer that names the file must still be text."""
    from src.api.routes.ingest import _to_failures

    [failure] = _to_failures([{"path": "caf\udce9.txt", "reason": "could not be read"}])
    assert failure.path.encode("utf-8").decode("utf-8") == failure.path  # raises on half a character
    assert failure.path.startswith("caf") and failure.path.endswith(".txt")
