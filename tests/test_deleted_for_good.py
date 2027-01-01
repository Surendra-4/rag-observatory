"""What is deleted is gone from the disk too, once the delete has returned.

These tests look into every file the server keeps. Whether SQLite wipes what is
deleted depends on how it was built, so here it does not unless it is told to:
what is gone, this server took out itself.
"""

from __future__ import annotations

import logging
import os
import shutil
import sqlite3
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from typing import Any, Callable, Dict, List

import numpy as np
import pytest

import src.api.routes.uploads as upload_routes
import tests.test_add_again as add_again
from src.config import DEFAULT_COLLECTION, EARLIER_COLLECTION
from src.identity import compute_doc_id
from src.rag_pipeline import NO_FILTER, RAGPipeline
from src.vector_store import VectorStore, release_chroma_folder
from tests.test_add_again import (
    API,
    CAMELS,
    CHROMA,
    MINE,
    OTTERS,
    _add,
    _add_as_before,
    _answer,
    _as_a_file,
    _as_text,
    _at,
    _book,
    _everything,
    _fail,
    _in_parts,
    _in_the_background,
    _signup,
    _Words,
)

start, serve = add_again.start, add_again.serve  # its fixtures

pytestmark = pytest.mark.skipif(bool(os.environ.get("RAG_TEST_DATABASE_URL")), reason="Postgres keeps no file to look into")
on_every_disk = pytest.mark.parametrize("start", ["chromadb", "faiss", "database"], indirect=True)
in_chroma = pytest.mark.parametrize("start", ["chromadb"], indirect=True)

WHO = "Zephyrine Quillfeather"
LETTERS = "жщы"  # in no other text here, so whatever index holds them holds them for this one
DIARY = _book(WHO) + f" Her secret was {LETTERS}, and nobody ever learned it."
STAYS = {CAMELS: "bob", OTTERS: None, _book("Storms"): "bob"}
# Enough for ChromaDB to write its index of the vectors to files of its own, which it does at 1,000 passages.
NOTES = [f"Note {i} is about the number {i * i}." for i in range(1_000)]


@pytest.fixture(autouse=True)
def sqlite(monkeypatch) -> List[Callable[[], None]]:
    """Every SQLite file as most builds keep it. What is put in the list is called before a file is written anew."""
    connect, stops = sqlite3.connect, []

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, *args: Any) -> sqlite3.Cursor:
            if sql == "VACUUM":
                for stop in stops:
                    stop()
            return super().execute(sql, *args)

    def unwiped(*args: Any, **how: Any) -> sqlite3.Connection:
        db = connect(*args, factory=Connection, **how)
        db.execute("PRAGMA secure_delete = OFF")
        return db

    for module in (sqlite3, sqlite3.dbapi2):  # Chroma uses the one, SQLAlchemy the other
        monkeypatch.setattr(module, "connect", unwiped)
    return stops


def _traces(text: str) -> Dict[str, bytes]:
    """What a file would still show of ``text``: its words, the letters in an index of them (which leaves out
    the byte a term shares with the one before it), and the part of a passage's vector that is its own."""
    vector = _Words().encode(add_again._cut(text)[0][1])[0]
    peak = 4 * int(vector.argmax())
    return {"words": WHO.encode(), "letters": LETTERS.encode()[1:], "vector": vector.tobytes()[max(peak - 32, 0):peak + 32]}


def _left(folder: Path) -> List[str]:
    """Where under ``folder`` anything of the diary can still be read."""
    return sorted(
        f"{path.name}: {what}" for path in folder.rglob("*") if path.is_file()
        for what, trace in _traces(DIARY).items() if trace in path.read_bytes()
    )


def _with_the_diary(rag: RAGPipeline, *notes: str) -> str:
    """Store the diary, for Ann, among the files of others. Returns its id."""
    for text, owner in STAYS.items():
        _add(rag, text, owner_id=owner)
    _add(rag, DIARY, owner_id="ann")
    if notes:
        _add(rag, *notes, owner_id="bob")
    return compute_doc_id(DIARY, owner="ann")


def _restarted(start: add_again.Start, rag: RAGPipeline) -> RAGPipeline:
    """That server after a restart, which reads all of it from the disk."""
    release_chroma_folder(rag._default_store_dir)
    return start()


def _taken_in(rag: RAGPipeline) -> None:
    """Have ChromaDB's index of the vectors take in what waits beside it until there are a hundred. A clean-up does that."""
    rag.vector_store._sql("PRAGMA user_version = 0")
    assert rag.vector_store.settle()


def _untouched(rag: RAGPipeline, *notes: str) -> None:
    """Everything but the diary is there, and is found by its words and by its meaning."""
    others = [*STAYS.items(), *((note, "bob") for note in notes)]
    stays = {i: t for text, owner in others for i, t in add_again._cut(text, owner)}
    assert _everything(rag) == stays
    ids = sorted(stays)
    vectors = rag.get_corpus_embeddings(ids)
    np.testing.assert_allclose(vectors, _Words().encode([stays[i] for i in ids]), rtol=1e-6)
    sample = list(stays.values())[::max(len(stays) // 40, 1)]
    for viewer in (NO_FILTER, "bob"):
        by_meaning = 0
        for text in sample:
            [found] = [r for r in rag.search(text, k=10, viewer=viewer) if r["text"] == text]
            assert found["bm25_rank"] == 1
            by_meaning += found["vector_rank"] == 1
        # Among many, ChromaDB's index can miss one, and a few of these notes have the same vector as another.
        assert by_meaning >= (0.75 if notes else 1) * len(sample)


def _delete_as_before(rag: RAGPipeline, doc_id: str) -> None:
    """All that earlier versions did, in a folder that was theirs."""
    rag.vector_store.collection.delete(ids=[r["chunk_id"] for r in rag.chunk_records if r["metadata"]["document_id"] == doc_id])
    with closing(sqlite3.connect(Path(rag._default_store_dir) / "chroma.sqlite3")) as db:
        db.execute("PRAGMA user_version = 0")


# --------------------------------------------------------------------------- #
# The library
# --------------------------------------------------------------------------- #


@on_every_disk
@pytest.mark.parametrize("delete", [
    lambda rag, doc_id: rag.delete_documents([doc_id]),
    lambda rag, doc_id: rag.delete_documents_of("ann"),
], ids=["a-file", "the-files-of-an-account"])
def test_nothing_of_a_deleted_file_is_left_on_the_disk(start, delete, tmp_path):
    rag = start()
    doc_id = _with_the_diary(rag)
    assert {where.split(": ")[1] for where in _left(tmp_path)} >= {"words", "vector"}
    assert delete(rag, doc_id) == len(add_again._cut(DIARY))
    assert _left(tmp_path) == []
    _untouched(rag)
    _untouched(_restarted(start, rag))
    assert _left(tmp_path) == []


@on_every_disk
@pytest.mark.parametrize("delete", [
    lambda rag: rag.reset_index(),
    lambda rag: rag.ingest_documents([CAMELS], reset=True),
    lambda rag: rag.delete_documents(list(rag._documents)),
], ids=["wiped", "replaced", "one-by-one"])
def test_nothing_is_left_when_everything_goes(start, delete, tmp_path):
    rag = start()
    _with_the_diary(rag)
    delete(rag)
    assert _left(tmp_path) == []
    assert set(_everything(rag).values()) == set(_everything(_restarted(start, rag)).values()) <= {CAMELS}
    rag = start()
    _add(rag, CAMELS, OTTERS)  # and the library can be used again
    for library in (rag, _restarted(start, rag)):
        best = library.search(OTTERS, k=1)[0]
        assert (best["text"], best["vector_rank"]) == (OTTERS, 1) and len(library.corpus) == 2


@on_every_disk
def test_nothing_is_left_of_a_file_that_was_cut_anew_before_it_was_deleted(start, tmp_path):
    rag = start()
    doc_id = _with_the_diary(rag)
    rag.delete_documents([doc_id])
    _add_as_before(rag, DIARY, owner_id="ann")
    _add(rag, DIARY, owner_id="ann")
    rag.delete_documents([doc_id])
    assert _left(tmp_path) == []
    _untouched(_restarted(start, rag))


@in_chroma
def test_nothing_is_left_of_a_file_in_a_large_library(start, tmp_path):
    rag = start()
    doc_id = _with_the_diary(rag, *NOTES)
    assert _left(tmp_path) == [
        "chroma.sqlite3: letters", "chroma.sqlite3: vector", "chroma.sqlite3: words", "data_level0.bin: vector"]
    rag.delete_documents([doc_id])
    assert _left(tmp_path) == []
    _untouched(rag, *NOTES)
    _untouched(_restarted(start, rag), *NOTES)
    assert _left(tmp_path) == []


@in_chroma
def test_what_the_server_had_in_memory_does_not_get_into_the_files(start, sqlite, tmp_path):
    """ChromaDB's index of the vectors makes room for 1,000 and writes that out as it is, with what was there before."""

    def read() -> None:
        kept = [bytearray(WHO.encode() * n) for n in (5, 20, 50, 100, 200, 300, 400, 600, 800, 1_100) for _ in range(400)]
        del kept

    rag = start()
    read()
    _add(rag, CAMELS)
    assert _left(tmp_path) == []
    again = _restarted(start, rag)
    np.testing.assert_allclose(again.get_corpus_embeddings(list(_everything(rag))), _Words().encode(CAMELS))
    assert _left(tmp_path) == []

    _add(again, OTTERS, _book("Storms"))
    _taken_in(again)
    sqlite.append(_fail(sqlite3.OperationalError("database or disk is full")))
    read()
    assert again.delete_documents([compute_doc_id(OTTERS)]).not_cleaned == 1  # but the index was made anew
    assert _left(tmp_path) == []


def test_a_delete_leaves_the_other_collections_in_the_folder_as_they_are(tmp_path):
    one, two = (VectorStore(str(tmp_path), name) for name in ("one", "two"))
    vectors = np.eye(2, 8, dtype=np.float32)
    for store in (one, two):
        store.add_documents(["first", "second"], vectors, None, ["a", "b"])
    one.delete(["a"])
    release_chroma_folder(str(tmp_path))
    for name, stored in (("one", ["b"]), ("two", ["a", "b"])):
        store = VectorStore(str(tmp_path), name)
        assert sorted(store.search(vectors[0], n_results=2)["ids"]) == stored


# --------------------------------------------------------------------------- #
# When it does not go smoothly
# --------------------------------------------------------------------------- #


@in_chroma
@pytest.mark.parametrize("name", [DEFAULT_COLLECTION, EARLIER_COLLECTION])
@pytest.mark.parametrize("notes", [[], NOTES], ids=["small", "large"])
def test_what_a_delete_by_an_earlier_version_left_goes_at_the_next_start(start, notes, name, tmp_path, monkeypatch):
    with monkeypatch.context() as patch:
        patch.setenv("RAG_VECTOR_STORE__COLLECTION_NAME", name)  # what earlier versions called a library
        rag = start()
    _delete_as_before(rag, _with_the_diary(rag, *notes))
    assert ("data_level0.bin: vector" in _left(tmp_path)) is bool(notes) and "chroma.sqlite3: words" in _left(tmp_path)
    rag = _restarted(start, rag)
    assert rag.vector_store.collection_name == name
    assert _left(tmp_path) == []
    _untouched(rag, *notes)


@in_chroma
@pytest.mark.parametrize("moment", ["passages-gone", "index-made", "old-index-away", "new-index-in", "log-cleaned"])
def test_a_delete_cut_short_is_finished_at_the_next_start(start, moment, sqlite, tmp_path, monkeypatch):
    rag = start()
    doc_id = _with_the_diary(rag)
    if "index" in moment:
        _taken_in(rag)
    stopped = tmp_path / "stopped"

    def stop() -> None:  # what is on the disk now is what a server that stops here finds when it is back
        if not stopped.exists():
            shutil.copytree(tmp_path / "idx", stopped)

    with monkeypatch.context() as patch:
        if moment == "passages-gone":
            _at(patch, (CHROMA, "delete", 1), after=stop)
        elif moment == "index-made":
            _at(patch, ("os", "replace", 1), before=stop)
        elif moment == "old-index-away":
            _at(patch, ("os", "replace", 1), after=stop)
        elif moment == "new-index-in":
            _at(patch, ("os", "replace", 2), after=stop)
        else:
            sqlite.append(stop)
        rag.delete_documents([doc_id])
        sqlite.clear()
    assert _left(stopped) != []
    _untouched(start("stopped"))
    assert _left(stopped) == []
    assert [path.name for path in stopped.rglob("*") if path.suffix in (".new", ".old")] == []


@in_chroma
def test_a_delete_whose_files_cannot_be_cleaned_takes_the_file_away_and_says_what_is_left(start, sqlite, tmp_path):
    """SQLite needs room for a second copy of its file. The file was still listed and found, though the
    store held nothing of it, and adding it again stored nothing: a restart later it was gone."""
    rag = start()
    doc_id, passages = _with_the_diary(rag), len(add_again._cut(DIARY))
    sqlite.append(_fail(sqlite3.OperationalError("database or disk is full")))
    removed = rag.delete_documents([doc_id])
    assert (removed, removed.not_cleaned) == (passages, 1) and _left(tmp_path) != []
    _untouched(rag)
    assert _add(rag, DIARY, owner_id="ann") == passages
    assert rag.delete_documents([doc_id]).not_cleaned == 1
    _untouched(rag)
    sqlite.clear()
    _add(rag, "Any change tries again.", owner_id="ann")
    assert _left(tmp_path) == []
    rag.delete_documents([compute_doc_id("Any change tries again.", owner="ann")])
    _untouched(_restarted(start, rag))


@in_chroma
@pytest.mark.parametrize("step", [1, 2], ids=["old-away", "new-in"])
def test_a_library_goes_on_with_the_index_it_had_when_a_new_one_cannot_take_its_place(start, step, tmp_path, monkeypatch):
    rag = start()
    doc_id = _with_the_diary(rag)
    _taken_in(rag)
    with monkeypatch.context() as patch:
        _at(patch, ("os", "replace", step), before=_fail(OSError("disk full")))
        assert rag.delete_documents([doc_id]).not_cleaned == 1
    _untouched(rag)
    assert rag.vector_store.settle()
    assert _left(tmp_path) == []
    _untouched(rag)
    _untouched(_restarted(start, rag))


@in_chroma
def test_a_file_that_chroma_did_not_delete_is_not_reported_as_deleted(start, tmp_path, monkeypatch):
    """It logs what went wrong, and carries on."""
    rag = start()
    doc_id = _with_the_diary(rag)
    with monkeypatch.context() as patch:
        segment = "chromadb.segment.impl.metadata.sqlite.SqliteMetadataSegment"
        patch.setattr(f"{segment}._delete_record", lambda *args: _fail(OSError("disk full"))())
        with pytest.raises(RuntimeError, match="could be deleted"):
            rag.delete_documents([doc_id])
    assert rag.document(doc_id) is not None
    assert rag.delete_documents([doc_id]) > 0
    assert _left(tmp_path) == []
    _untouched(rag)
    _untouched(_restarted(start, rag))


@pytest.mark.parametrize("start", ["chromadb", "faiss"], indirect=True)
def test_a_library_that_cannot_be_deleted_is_not_reported_as_deleted(start, monkeypatch):
    rag = start()
    _with_the_diary(rag)
    before = _everything(rag)
    unlink = Path.unlink

    def stays(path: Path, **how: Any) -> None:
        if path.suffix == ".faiss":
            raise OSError("read-only")
        unlink(path, **how)

    with monkeypatch.context() as patch:
        if hasattr(rag.vector_store, "client"):
            patch.setattr(type(rag.vector_store.client), "delete_collection", lambda *args: _fail(OSError("disk full"))())
        else:
            patch.setattr(Path, "unlink", stays)
        with pytest.raises(OSError):
            rag.reset_index()
    assert _everything(rag) == _everything(_restarted(start, rag)) == before
    rag.reset_index()
    assert _everything(rag) == _everything(_restarted(start, rag)) == {}


@in_chroma
def test_a_start_goes_on_when_what_was_left_cannot_be_cleared(start, sqlite, tmp_path):
    rag = start()
    _delete_as_before(rag, _with_the_diary(rag))
    sqlite.append(_fail(sqlite3.OperationalError("database or disk is full")))
    rag = _restarted(start, rag)
    _untouched(rag)
    sqlite.clear()
    _untouched(_restarted(start, rag))
    assert _left(tmp_path) == []


@on_every_disk
def test_searches_go_on_while_files_are_deleted(start):
    rag = start()
    _with_the_diary(rag)
    extra = [_book(f"Volume {i}") for i in range(6)]
    _add(rag, *extra, owner_id="bob")
    known = set(_everything(rag).values())
    done = threading.Event()

    def read(viewer: Any) -> int:
        searches = 0
        while not done.is_set() or not searches:
            found = {r["text"] for r in rag.search("Camels in deserts and the tide", k=500, viewer=viewer)}
            assert CAMELS in found and found <= known
            searches += 1
        return searches

    with ThreadPoolExecutor(3) as pool:
        readers = [pool.submit(read, viewer) for viewer in ("bob", NO_FILTER, "bob")]
        try:
            for text in extra:
                rag.delete_documents([compute_doc_id(text, owner="bob")])
        finally:
            done.set()
        assert all(reader.result() for reader in readers)  # raises what went wrong in it


@in_chroma
def test_a_start_after_a_delete_writes_nothing_anew_and_finds_nothing_amiss(start, sqlite, caplog):
    """Writing the file anew takes seconds for a large library, and every change opens it."""
    rag = start()
    rag.delete_documents([_with_the_diary(rag)])
    written: List[bool] = []
    sqlite.append(lambda: written.append(True))
    caplog.clear()
    rag = _restarted(start, rag)
    _untouched(rag)
    _add(rag, CAMELS, owner_id="ann")
    assert written == []
    assert [record.getMessage() for record in caplog.records if record.levelno >= logging.WARNING] == []


# --------------------------------------------------------------------------- #
# The whole server
# --------------------------------------------------------------------------- #


@pytest.fixture
def client(serve, tmp_path, monkeypatch):
    """A server that keeps files on its own disk, and lets no upload wait anywhere else."""
    waiting = tmp_path / "waiting"
    waiting.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(waiting))
    monkeypatch.setattr(upload_routes, "PART_BYTES", 3_000)
    return serve("local")


@pytest.mark.parametrize("add", [_as_text, _as_a_file, _in_the_background, _in_parts], ids=lambda add: add.__name__.strip("_"))
def test_however_a_file_came_in_nothing_of_it_is_left_once_it_is_deleted(client, add, tmp_path):
    _, ann = _signup(client, "admin"), _signup(client, "ann")
    _as_text(client, ann, OTTERS)
    add(client, ann, DIARY)
    [doc_id] = [d["doc_id"] for d in _answer(client.get(f"{API}/documents", headers=ann))["documents"] if d["chunk_count"] > 1]
    assert _left(tmp_path) != []
    assert _answer(client.delete(f"{API}/documents/{doc_id}", headers=ann))["deleted"]
    assert _left(tmp_path) == []


def test_nothing_of_an_account_is_left_once_it_is_deleted(client, tmp_path):
    _, ann = _signup(client, "admin"), _signup(client, "ann")
    _in_parts(client, ann, DIARY)
    turn = {"id": "t1", "question": "Whose secret?", "mode": "answer", "answer": f"{WHO}'s.", "state": "done", "sources": []}
    _answer(client.post(f"{API}/conversations/sync", headers=ann, json={"changed": [{"id": "c1", "at": 1, "turns": [turn]}]}))
    assert _left(tmp_path) != []
    _answer(client.post(f"{API}/auth/delete", headers=ann, json={"password": MINE}))
    assert _left(tmp_path) == []


def test_nothing_is_left_once_the_admin_deletes_their_files(client, tmp_path):
    admin, ann = _signup(client, "admin"), _signup(client, "ann")
    _as_text(client, admin, DIARY)
    _as_text(client, ann, OTTERS)
    hers = _everything(client.app.state.pipeline)
    assert _left(tmp_path) != []
    assert _answer(client.delete(f"{API}/index", headers=admin, params={"confirm": "true"}))["cleared"]
    left = _everything(client.app.state.pipeline)
    assert _left(tmp_path) == [] and list(left.values()) == [OTTERS] and left.items() <= hers.items()  # a member's stays
