"""Adding a file that is stored already.

A document is the same one when its whole text and its owner are. Added again
and cut the same way, nothing changes. Cut another way (earlier versions left
text without sentence ends whole, and the passage size can be changed), its
passages are replaced by the new ones, in one step: never both, never neither.

On every kind of storage. Postgres too with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import itertools
import os
import pkgutil
import re
import shutil
import sqlite3
import threading
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional, Tuple

import numpy as np
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

import src.api.routes.uploads as upload_routes
import src.rag_pipeline as rag_pipeline
from src.api.app import create_app
from src.chunker import TextChunker
from src.config import Settings, reset_settings_cache
from src.db.session import init_db, reset_engine
from src.faiss_store import FAISSVectorStore
from src.identity import compute_doc_id
from src.interfaces import StoreChanged
from src.providers import reset_secret_store
from src.rag_pipeline import NO_FILTER, RAGPipeline

API = "/api/v1"
MINE = "-".join(["made", "up", "word"])  # what everyone here signs up with
ON_DISK, IN_DATABASE = ["chromadb", "faiss"], ["database", "sealed"]
on_every_storage = pytest.mark.parametrize("start", ON_DISK + IN_DATABASE, indirect=True)
in_the_database = pytest.mark.parametrize("start", IN_DATABASE, indirect=True)
in_chroma = pytest.mark.parametrize("start", ["chromadb"], indirect=True)

# How each kind of storage replaces passages, step by step: what is called, and which call of it.
CHROMA = "chromadb.api.models.Collection:Collection"
STEPS = {
    "chromadb": [(CHROMA, "add", 1), (CHROMA, "modify", 1), (CHROMA, "modify", 2)],
    "faiss": [("json", "dump", 1), ("os", "replace", 1), ("os", "replace", 2), ("os", "replace", 3)],
    "database": [("src.database_store", "bump_version", 1)],
    "sealed": [("src.database_store", "bump_version", 1)],
}


def at_every_step(*storages: str) -> Any:
    return pytest.mark.parametrize(
        "start, step",
        [pytest.param(name, step, id=f"{name}-{step[1]}-{step[2]}") for name in storages for step in STEPS[name]],
        indirect=["start"],
    )


Headers = Dict[str, str]
Passages = List[Tuple[str, str]]
Start = Callable[..., RAGPipeline]
Step = Tuple[str, str, int]


def _book(name: str) -> str:
    """Prose, a list of contents without one sentence end in it, and prose again."""
    opening = " ".join(f"In part {i} of {name} the boats leave the harbour with the tide." for i in range(30))
    contents = "\n".join(f"Chapter {i} of {name} on page {7 * i}" for i in range(1, 121))
    ending = " ".join(f"In part {i} of {name} the keeper lights the lamp of the lighthouse." for i in range(30, 90))
    return f"{opening}\n\n{contents}\n\n{ending}"


BOOK = _book("Tides")
CAMELS = "Camels live in deserts and store fat in their humps."
OTTERS = "Otters live in rivers and use stones as tools."


class _EarlierCut(TextChunker):
    """Cuts as earlier versions did: what has no sentence end in it stays one passage, however long."""

    def _pieces(self, text: str) -> Iterator[Tuple[str, str]]:
        return ((" ", sentence) for sentence in re.split(r"(?<=[.!?])\s+|(?<=[。！？])\s*", text) if sentence)


class _Words:
    """An embedding model that counts words: quick, and texts that share words are close."""

    model_name, dimension = "words", 256

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        pass

    def encode(self, texts: Any, show_progress: bool = False, input_type: Optional[str] = None, **kwargs: Any) -> np.ndarray:
        texts = [texts] if isinstance(texts, str) else list(texts)
        counts = np.full((len(texts), self.dimension), 0.01, dtype=np.float32)
        for row, text in zip(counts, texts):
            for word in re.findall(r"\w+", text.lower()):
                row[zlib.crc32(word.encode()) % self.dimension] += 1
        return counts / np.linalg.norm(counts, axis=1, keepdims=True)


@pytest.fixture
def start(request, tmp_path, monkeypatch) -> Iterator[Start]:
    """Open the library of a server with one kind of storage, on the disk in ``folder``.
    Opened once more it is that server restarted or, in the database, another instance."""
    storage = request.param
    if storage in ON_DISK and os.environ.get("RAG_TEST_DATABASE_URL"):
        pytest.skip("not kept in the database")
    monkeypatch.setattr(rag_pipeline, "Embedder", _Words)
    if storage in IN_DATABASE:
        monkeypatch.setenv("DATABASE_URL", request.getfixturevalue("database_url"))
        monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
        monkeypatch.setenv("RAG_DATABASE__ENCRYPT_PASSAGES", str(storage == "sealed").lower())
        reset_settings_cache()
        reset_engine()
        init_db()

    def _start(folder: str = "idx", **ingestion: Any) -> RAGPipeline:
        settings = Settings()
        settings.vector_store.backend = "database" if storage in IN_DATABASE else storage
        settings.ingestion = settings.ingestion.model_copy(update=ingestion)
        return RAGPipeline(index_dir=str(tmp_path / folder), settings=settings, enable_reranker=False, enable_expansion=False)

    yield _start
    reset_engine()
    reset_settings_cache()


def _add(rag: RAGPipeline, *texts: str, **how: Any) -> Any:
    return rag.ingest_documents(list(texts), reset=False, **how)


def _add_as_before(rag: RAGPipeline, *texts: str, **how: Any) -> int:
    """Add ``texts`` cut the way an earlier version cut them. Returns how many passages they became."""
    chunker, rag.chunker = rag.chunker, _EarlierCut()
    try:
        return int(_add(rag, *texts, **how))
    finally:
        rag.chunker = chunker


def _cut(text: str, owner: Optional[str] = None, chunker: Optional[TextChunker] = None) -> Passages:
    """The passages ``text`` is cut into, with their ids."""
    cut = (chunker or TextChunker()).chunk_text(text, doc_id=compute_doc_id(text, owner=owner))
    return [(passage["chunk_id"], passage["text"]) for passage in cut]


def _cut_before(text: str, owner: Optional[str] = None) -> Passages:
    return _cut(text, owner, _EarlierCut())


def _kept(rag: RAGPipeline, text: str, owner: Optional[str] = None) -> Passages:
    """The passages the library has of ``text``, in the order of the text."""
    mine = [r for r in rag.chunk_records if r["metadata"]["document_id"] == compute_doc_id(text, owner=owner)]
    return [(r["chunk_id"], r["text"]) for r in sorted(mine, key=lambda r: (r["metadata"]["chunk_index"], r["chunk_id"]))]


def _everything(rag: RAGPipeline) -> Dict[str, str]:
    return {r["chunk_id"]: r["text"] for r in rag.chunk_records}


def _found(rag: RAGPipeline, viewer: Any = NO_FILTER) -> Dict[str, str]:
    """All that a search finds when it may find everything (each passage of the book has its name in it)."""
    results = rag.search("Tides", k=500, viewer=viewer)
    assert len(results) == len({r["chunk_id"] for r in results})
    return {r["chunk_id"]: r["text"] for r in results}


def _on_disk(rag: RAGPipeline) -> List[str]:
    """The collections in Chroma, or the files of FAISS."""
    if hasattr(rag.vector_store, "client"):
        return sorted(collection.name for collection in rag.vector_store.client.list_collections())
    return sorted(path.name for path in Path(rag._default_store_dir).glob("*"))


def _at(patch: pytest.MonkeyPatch, step: Step, before: Callable[[], None] = lambda: None, after: Callable[[], None] = lambda: None):
    """Do something right before and after one step of what a store does."""
    where, name, nth = step
    owner = pkgutil.resolve_name(where)
    real, calls = getattr(owner, name), itertools.count(1)

    def stepped(*args: Any, **kwargs: Any) -> Any:
        if next(calls) != nth:
            return real(*args, **kwargs)
        before()
        result = real(*args, **kwargs)
        after()
        return result

    patch.setattr(owner, name, stepped)


def _fail(error: BaseException) -> Callable[[], None]:
    def fail() -> None:
        raise error

    return fail


# --------------------------------------------------------------------------- #
# What is stored afterwards
# --------------------------------------------------------------------------- #


def test_the_book_shows_what_this_is_about():
    before, now = _cut_before(BOOK), _cut(BOOK)
    assert max(len(text) for _, text in before) > 3_000  # the list of contents, in one piece
    assert max(len(text) for _, text in now) <= 551
    # The same start under the same ids. After the list every passage has another number, so another id.
    same = set(before) & set(now)
    assert 0 < len(same) < 10 < len(set(before) - same) < len(set(now) - same)


@on_every_storage
def test_a_file_cut_by_an_earlier_version_is_cut_anew_and_not_stored_twice(start):
    rag = start()
    _add(rag, CAMELS, owner_id="bob")
    _add(rag, OTTERS)
    others = _everything(rag)
    was = _add_as_before(rag, BOOK, owner_id="ann")

    added = _add(rag, BOOK, owner_id="ann", metadatas=[{"document_name": "Tides, second copy"}])

    assert len(_kept(rag, BOOK, "ann")) == len(_cut(BOOK, "ann"))
    for library in (rag, start()):  # as it is now, and as a restart finds it
        assert _kept(library, BOOK, "ann") == _cut(BOOK, "ann")
        assert _everything(library) == {**others, **dict(_cut(BOOK, "ann"))}
        # The passages both cuts have in common came with the file just added, too.
        assert {r["metadata"]["document_name"] for r in library.chunk_records if r["metadata"].get("owner_id") == "ann"} == {
            "Tides, second copy"}
    assert (added, added.replaced) == (len(_cut(BOOK, "ann")), was)


@on_every_storage
def test_a_file_added_after_the_passage_size_was_changed_is_replaced_as_well(start):
    rag = start()
    was = _add(rag, BOOK, owner_id="ann")
    rag.chunker = TextChunker(chunk_size=250, overlap=20)
    added = _add(rag, BOOK, owner_id="ann")
    assert _everything(start()) == dict(_cut(BOOK, "ann", rag.chunker))
    assert (added, added.replaced) == (len(rag.corpus), was)


@on_every_storage
@pytest.mark.parametrize("viewer", ["ann", NO_FILTER], ids=["signed-in", "no-accounts"])
def test_searches_find_the_new_passages_by_word_and_by_meaning(start, viewer):
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    question = "chapter 100 of tides on page 700"
    assert len(rag.search(question, k=1, viewer=viewer)[0]["text"]) > 3_000

    _add(rag, BOOK, owner_id="ann")

    for library in (rag, start()):
        results = library.search(question, k=500, viewer=viewer)
        assert sorted((r["chunk_id"], r["text"]) for r in results) == sorted(_cut(BOOK, "ann"))
        assert all(r["vector_rank"] and r["bm25_rank"] for r in results)
        assert "Chapter 100 of Tides on page 700" in results[0]["text"]


@on_every_storage
def test_the_library_stands_in_the_order_it_was_added_in_also_after_a_restart(start):
    """``records()`` of every store says "oldest first". Each file here has an id before that of the one added before it, and
    Chroma gives what it holds by the ids: after a restart the library stood the other way round."""
    def there(library: RAGPipeline) -> List[str]:
        return [record["text"] for record in library.chunk_records]

    texts = sorted((f"Note {n} is about the tide." for n in range(12)), key=compute_doc_id, reverse=True)
    rag = start()
    _add(rag, *texts[:6])
    for text in texts[6:9]:
        _add(rag, text)
    assert there(rag) == there(start()) == texts[:9]
    rag = start()
    rag.delete_documents([compute_doc_id(texts[2])])  # with the files on the disk the others are written anew
    _add(rag, *texts[9:])
    assert there(rag) == there(start()) == texts[:2] + texts[3:]


@on_every_storage
def test_added_once_more_nothing_changes(start):
    rag = start()
    _add(rag, BOOK, owner_id="ann", metadatas=[{"document_name": "Tides"}])
    library, version, documents = rag._library, rag.corpus_version, rag.documents("ann")
    added = _add(rag, BOOK, owner_id="ann", metadatas=[{"document_name": "Another name"}])
    assert (added, added.replaced) == (0, 0)
    assert rag._library is library and rag.corpus_version == version
    assert start().documents("ann") == documents


@on_every_storage
def test_a_file_that_got_stored_in_both_cuts_is_there_once_afterwards(start):
    rag = start()
    was = _add_as_before(rag, BOOK, owner_id="ann")
    chunks = rag.chunker.chunk_text(BOOK, metadata={"owner_id": "ann"}, doc_id=compute_doc_id(BOOK, owner="ann"))
    beside = [c for c in chunks if c["chunk_id"] not in _everything(rag)]  # what the version before this one added
    rag._open_default_store().add_documents(
        [c["text"] for c in beside], rag.embedder.encode([c["text"] for c in beside]),
        [c["metadata"] for c in beside], [c["chunk_id"] for c in beside],
    )
    rag = start()
    assert len(_kept(rag, BOOK, "ann")) == was + len(beside)

    added = _add(rag, BOOK, owner_id="ann")

    assert (added, added.replaced) == (len(chunks), was + len(beside))
    assert _everything(rag) == _everything(start()) == dict(_cut(BOOK, "ann"))


@on_every_storage
def test_the_same_text_of_somebody_else_and_of_everyone_stays_as_it_is(start):
    rag = start()
    for owner in ("ann", "bob", None):  # None: shared with everyone
        _add_as_before(rag, BOOK, owner_id=owner)
    _add(rag, BOOK, owner_id="ann")
    assert _kept(rag, BOOK, "ann") == _cut(BOOK, "ann")
    assert _kept(rag, BOOK, "bob") == _cut_before(BOOK, "bob")
    assert _kept(rag, BOOK) == _cut_before(BOOK)
    _add(rag, BOOK)
    for library in (rag, start()):
        assert _kept(library, BOOK) == _cut(BOOK)
        assert _kept(library, BOOK, "bob") == _cut_before(BOOK, "bob")


@on_every_storage
def test_of_several_files_only_the_ones_cut_differently_are_replaced(start):
    rag = start()
    storms = _book("Storms")
    was = _add_as_before(rag, BOOK, owner_id="ann")
    _add(rag, CAMELS, storms, owner_id="ann")
    added = _add(rag, CAMELS, BOOK, OTTERS, storms, owner_id="ann")
    assert (added, added.replaced) == (len(_cut(BOOK, "ann")) + 1, was)
    for library in (rag, start()):
        assert _everything(library) == {i: t for text in (CAMELS, storms, BOOK, OTTERS) for i, t in _cut(text, "ann")}


@on_every_storage
def test_a_text_that_comes_twice_in_one_go_is_stored_once(start):
    in_one_line = BOOK.replace("\n", " ")  # the same document, by its id, but cut at other places
    assert compute_doc_id(in_one_line) == compute_doc_id(BOOK) and set(_cut(in_one_line)) != set(_cut(BOOK))
    rag = start()
    added = _add(rag, BOOK, CAMELS, in_one_line)
    assert _everything(rag) == dict(_cut(in_one_line) + _cut(CAMELS))
    assert (added, added.replaced) == (len(rag.corpus), 0)


@on_every_storage
def test_replacing_everything_says_how_much_went(start):
    rag = start()
    was = _add_as_before(rag, BOOK, owner_id="ann") + _add(rag, CAMELS, owner_id="bob")
    disk = _on_disk(rag)
    added = rag.ingest_documents([BOOK, OTTERS], reset=True, owner_id="ann")
    assert (added, added.replaced) == (len(_cut(BOOK, "ann")) + 1, was)
    assert _on_disk(rag) == disk  # what Bob had is not kept anywhere
    for library in (rag, start()):
        assert _everything(library) == dict(_cut(BOOK, "ann") + _cut(OTTERS, "ann"))


# --------------------------------------------------------------------------- #
# Limits
# --------------------------------------------------------------------------- #


@on_every_storage
def test_room_is_counted_on_what_is_there_afterwards(start):
    now = len(_cut(BOOK, "ann"))
    rag = start(max_chunks=now + 1)
    _add(rag, CAMELS, owner_id="bob")
    was = _add_as_before(rag, BOOK, owner_id="ann")
    before = _everything(rag)

    with pytest.raises(ValueError, match="each account can hold"):
        _add(rag, BOOK, owner_id="ann", owner_cap=now - 1)
    with pytest.raises(ValueError, match="not enough room on this server"):
        _add(start(max_chunks=now), BOOK, owner_id="ann")
    assert _everything(rag) == _everything(start()) == before

    # Exactly enough, for the account and for the server, without the passages that go.
    added = _add(rag, BOOK, owner_id="ann", owner_cap=now)
    assert (added, added.replaced) == (now, was)
    assert len(rag.corpus) == now + 1


# --------------------------------------------------------------------------- #
# When something goes wrong half way
# --------------------------------------------------------------------------- #


@at_every_step(*ON_DISK, *IN_DATABASE)
def test_a_failure_half_way_leaves_the_file_as_it_was(start, step, monkeypatch):
    rag = start()
    _add(rag, CAMELS, owner_id="bob")
    _add_as_before(rag, BOOK, owner_id="ann")
    before, disk = _everything(rag), _on_disk(rag)
    with monkeypatch.context() as patch:
        _at(patch, step, before=_fail(OSError("disk full")))
        with pytest.raises(OSError, match="disk full"):
            _add(rag, BOOK, owner_id="ann")
    assert _on_disk(rag) == disk
    for library in (rag, start()):
        assert _everything(library) == _found(library) == before
        assert _found(library, "ann") == dict(_cut_before(BOOK, "ann"))
    _add(rag, BOOK, owner_id="ann")
    assert _everything(rag) == _everything(start()) == dict(_cut(CAMELS, "bob") + _cut(BOOK, "ann"))


@on_every_storage
def test_an_embedding_model_that_fails_leaves_the_file_as_it_was(start, monkeypatch):
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    with monkeypatch.context() as patch:
        patch.setattr(_Words, "encode", lambda *args, **kwargs: _fail(MemoryError("no room"))())
        with pytest.raises(MemoryError):
            _add(rag, BOOK, owner_id="ann")
    assert _everything(rag) == _everything(start()) == dict(_cut_before(BOOK, "ann"))


@pytest.mark.parametrize("start", ON_DISK, indirect=True)
def test_a_word_index_that_cannot_be_made_leaves_the_file_as_it_was(start, monkeypatch):
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    with monkeypatch.context() as patch:
        patch.setattr(rag_pipeline, "BM25Retriever", lambda *args, **kwargs: _fail(MemoryError("no room"))())
        with pytest.raises(MemoryError):
            _add(rag, BOOK, owner_id="ann")
    assert _everything(rag) == _everything(start()) == dict(_cut_before(BOOK, "ann"))


@at_every_step(*ON_DISK)
@pytest.mark.parametrize("moment", ["before", "after"])
def test_a_server_stopped_half_way_has_the_file_once_when_it_is_back(start, step, moment, tmp_path, monkeypatch):
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    with monkeypatch.context() as patch:
        # What is on the disk at that moment is what a server that stops there finds when it is back.
        _at(patch, step, **{moment: lambda: shutil.copytree(tmp_path / "idx", tmp_path / "stopped")})
        _add(rag, BOOK, owner_id="ann")

    back = start("stopped")
    assert _everything(back) in (dict(_cut_before(BOOK, "ann")), dict(_cut(BOOK, "ann")))
    assert _found(back) == _everything(back)
    assert _on_disk(back) == _on_disk(start())  # nothing is left of the other cut
    if hasattr(back.vector_store, "client"):
        with closing(sqlite3.connect(tmp_path / "stopped" / "chromadb" / "chroma.sqlite3")) as db:
            assert db.execute("SELECT count(*) FROM embeddings").fetchone() == (len(back.corpus),)
    _add(back, BOOK, owner_id="ann")
    assert _everything(back) == _everything(start("stopped")) == dict(_cut(BOOK, "ann"))


@pytest.mark.parametrize("before", ["nothing", "texts-without-their-index"])
def test_a_faiss_store_stopped_while_it_writes_its_first_files_is_empty(before, tmp_path, monkeypatch):
    now, stopped = tmp_path / "now", tmp_path / "stopped"
    if before != "nothing":
        FAISSVectorStore(str(now)).add_documents(["zero"], [[0.0, 1.0]], [{"document_id": "c"}], ["c:0"])
        for index_file in now.glob("*.faiss"):
            index_file.unlink()
    _at(monkeypatch, ("os", "replace", 1), after=lambda: shutil.copytree(now, stopped))
    FAISSVectorStore(str(now)).replace_documents(["one"], [[1.0, 0.0]], [{"document_id": "d"}], ["d:0"])
    assert FAISSVectorStore(str(stopped)).records() == [] and not list(stopped.iterdir())


@in_chroma
def test_a_passage_chroma_loses_without_a_word_changes_nothing(start, monkeypatch):
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    collection = pkgutil.resolve_name(CHROMA)
    add = collection.add

    def all_but_one(self, **rows: Any) -> None:
        add(self, **{column: values[1:] for column, values in rows.items()})

    with monkeypatch.context() as patch:
        patch.setattr(collection, "add", all_but_one)
        with pytest.raises(RuntimeError, match="nothing was changed"):
            _add(rag, BOOK, owner_id="ann")
    assert _everything(rag) == _everything(start()) == dict(_cut_before(BOOK, "ann"))


@in_chroma
def test_more_passages_than_chroma_takes_in_one_go_come_in_whole_or_not_at_all(start, monkeypatch):
    rag = start()
    monkeypatch.setattr(type(rag.vector_store.client), "get_max_batch_size", lambda self: 10)
    with monkeypatch.context() as patch:
        _at(patch, (CHROMA, "add", 3), before=_fail(OSError("disk full")))
        with pytest.raises(OSError):
            _add(rag, BOOK, owner_id="ann")
    assert _everything(start()) == {}
    _add(rag, BOOK, owner_id="ann")
    assert _found(rag, "ann") == _everything(start()) == dict(_cut(BOOK, "ann"))


# --------------------------------------------------------------------------- #
# While others search
# --------------------------------------------------------------------------- #


@on_every_storage
@pytest.mark.parametrize("reset", [False, True], ids=["added", "everything-replaced"])
@pytest.mark.parametrize("viewer", ["ann", NO_FILTER], ids=["signed-in", "no-accounts"])
def test_a_search_overtaken_by_the_change_finds_the_file_as_it_was(start, viewer, reset, monkeypatch):
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    encode = rag.embedder.encode

    def overtaken(texts: Any, **how: Any) -> np.ndarray:
        if how.get("input_type") == "query":
            monkeypatch.setattr(rag.embedder, "encode", encode)
            rag.ingest_documents([BOOK], owner_id="ann", reset=reset)
        return encode(texts, **how)

    monkeypatch.setattr(rag.embedder, "encode", overtaken)
    results = rag.search("Tides", k=500, viewer=viewer)
    assert {r["chunk_id"]: r["text"] for r in results} == dict(_cut_before(BOOK, "ann"))
    if not reset:  # Chroma's old vectors go at once when everything is replaced, and the words are left
        assert all(r["vector_rank"] and r["bm25_rank"] for r in results)
    assert _found(rag, viewer) == dict(_cut(BOOK, "ann"))


@at_every_step(*ON_DISK, *IN_DATABASE)
def test_at_every_step_searches_find_the_file_as_it_was(start, step, monkeypatch):
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    looked: List[Dict[str, str]] = []

    def look() -> None:
        looked.extend([_found(rag, "ann"), _found(rag)])
        if rag.corpus_version is not None:  # another instance that starts right now
            looked.append(_found(start(), "ann"))

    with monkeypatch.context() as patch:
        _at(patch, step, before=look, after=look)
        _add(rag, BOOK, owner_id="ann")
    assert len(looked) >= 4 and all(found == dict(_cut_before(BOOK, "ann")) for found in looked)
    assert _found(rag, "ann") == _found(rag) == dict(_cut(BOOK, "ann"))


@on_every_storage
def test_searches_all_the_while_find_one_cut_or_the_other_and_all_of_it(start):
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    cuts = [dict(_cut_before(BOOK, "ann")), dict(_cut(BOOK, "ann"))]
    seen: List[int] = []
    done = threading.Event()

    def read(viewer: Any) -> None:
        while not done.is_set():
            seen.append(cuts.index(_found(rag, viewer)))

    with ThreadPoolExecutor(2) as pool:
        readers = [pool.submit(read, viewer) for viewer in ("ann", NO_FILTER)]
        try:
            for change in (_add, _add_as_before, _add):
                change(rag, BOOK, owner_id="ann")
                so_far, deadline = len(seen), time.monotonic() + 60
                while len(seen) < so_far + 4 and time.monotonic() < deadline and not any(r.done() for r in readers):
                    time.sleep(0.01)
        finally:
            done.set()
    for reader in readers:
        reader.result()  # raises what went wrong in it
    assert set(seen) == {0, 1}


# --------------------------------------------------------------------------- #
# Several instances at once
# --------------------------------------------------------------------------- #


@pytest.fixture
def at_once(monkeypatch):
    """Do these at the same moment: each has worked out what to store before any of them stores it."""

    def _at_once(*adds: Callable[[], Any]) -> List[Any]:
        encode, worked_out = _Words.encode, threading.Barrier(len(adds), timeout=60)

        def wait_for_the_others(self: _Words, texts: Any, **how: Any) -> np.ndarray:
            if how.get("show_progress"):  # what is to be stored, not a stored passage that is looked at
                worked_out.wait()  # once: whoever comes second starts over, but not with this
            return encode(self, texts, **how)

        with monkeypatch.context() as patch, ThreadPoolExecutor(len(adds)) as pool:
            patch.setattr(_Words, "encode", wait_for_the_others)
            outcomes = [pool.submit(add) for add in adds]
            return [outcome.exception() or outcome.result() for outcome in outcomes]

    return _at_once


@in_the_database
@pytest.mark.parametrize("stored_before", [True, False], ids=["cut-anew", "new"])
def test_the_same_file_added_in_two_tabs_at_once_is_stored_once(start, at_once, stored_before):
    one, two = start(), start()
    was = _add_as_before(one, BOOK, owner_id="ann") if stored_before else 0
    added = at_once(*(lambda rag=rag: _add(rag, BOOK, owner_id="ann") for rag in (one, two)))
    assert sorted((int(a), a.replaced) for a in added) == [(0, 0), (len(_cut(BOOK, "ann")), was)]
    assert _everything(start()) == dict(_cut(BOOK, "ann"))


@in_the_database
def test_what_two_people_add_at_once_is_all_kept(start, at_once):
    one, two = start(), start()
    _add_as_before(one, BOOK, owner_id="ann")
    _add_as_before(one, BOOK, owner_id="bob")
    at_once(lambda: _add(one, BOOK, owner_id="ann"), lambda: _add(two, BOOK, owner_id="bob"))
    assert _everything(start()) == dict(_cut(BOOK, "ann") + _cut(BOOK, "bob"))


@in_the_database
@pytest.mark.parametrize("server, account, whose", [(1, None, ("ann", "bob")), (None, 1, ("ann", "ann"))], ids=["server", "account"])
def test_two_at_once_do_not_get_past_a_limit_together(start, at_once, server, account, whose):
    adds = [
        lambda rag=start(max_chunks=server), text=text, owner=owner: _add(rag, text, owner_id=owner, owner_cap=account)
        for text, owner in zip((CAMELS, OTTERS), whose)
    ]
    outcomes = at_once(*adds)
    assert sorted(type(o).__name__ for o in outcomes) == ["Added", "ValueError"]
    assert any("not enough room" in str(o) for o in outcomes)
    assert len(_everything(start())) == 1


# --------------------------------------------------------------------------- #
# The stores themselves
# --------------------------------------------------------------------------- #


@on_every_storage
def test_a_store_puts_passages_in_the_place_of_others(start):
    store = start()._open_default_store()
    vectors = np.eye(5, 8, dtype=np.float32)
    store.exchange(set(), ["one", "two", "three"], vectors[:3], [{"document_id": "d", "n": n} for n in range(3)], ["d:0", "d:1", "d:2"])
    store.exchange({"d:0", "d:1"}, ["one", "four"], vectors[3:], [{"document_id": "d", "new": n} for n in range(2)], ["d:0", "d:3"])
    for opened in (store, start()._open_default_store()):
        assert sorted(opened.records(), key=lambda r: r["chunk_id"]) == [  # Chroma always gives them in this order
            {"chunk_id": "d:0", "text": "one", "metadata": {"document_id": "d", "new": 0}},
            {"chunk_id": "d:2", "text": "three", "metadata": {"document_id": "d", "n": 2}},
            {"chunk_id": "d:3", "text": "four", "metadata": {"document_id": "d", "new": 1}},
        ]
        np.testing.assert_array_equal(opened.get_embeddings(["d:2", "d:0", "d:3"]), vectors[2:])
        assert opened.search(vectors[3], n_results=1)["ids"] == ["d:0"]
    store = start()._open_default_store()
    store.exchange(None, ["five"], vectors[:1], [{"document_id": "e"}], ["e:0"])
    assert [r["text"] for r in start()._open_default_store().records()] == ["five"]


@in_the_database
def test_a_store_writes_nothing_when_another_instance_was_first(start):
    one, two = start()._open_default_store(), start()._open_default_store()
    planned_from = two.version
    one.exchange(set(), ["one"], [[1.0]], [{"document_id": "d"}], ["d:0"])
    with pytest.raises(StoreChanged):
        two.exchange(None, ["two"], [[1.0]], [{"document_id": "e"}], ["e:0"], version=planned_from)
    assert [r["text"] for r in start()._open_default_store().records()] == ["one"]


@in_chroma
@pytest.mark.parametrize("viewer", ["ann", NO_FILTER], ids=["signed-in", "no-accounts"])
def test_a_search_that_outlives_two_changes_still_finds_the_file_by_its_words(start, viewer, monkeypatch):
    """What a change replaces stays until the next one, for searches under way. After that only the words are left."""
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    encode = rag.embedder.encode

    def overtaken_twice(texts: Any, **how: Any) -> np.ndarray:
        if how.get("input_type") == "query":
            monkeypatch.setattr(rag.embedder, "encode", encode)
            _add(rag, BOOK, owner_id="ann")
            _add(rag, CAMELS, owner_id="bob")
        return encode(texts, **how)

    monkeypatch.setattr(rag.embedder, "encode", overtaken_twice)
    assert _found(rag, viewer) == dict(_cut_before(BOOK, "ann"))
    assert _on_disk(rag) == [rag.vector_store.collection_name]


# --------------------------------------------------------------------------- #
# What hangs on the passages
# --------------------------------------------------------------------------- #


@on_every_storage
def test_a_remembered_search_is_not_answered_from_passages_that_are_gone(start, monkeypatch):
    monkeypatch.setenv("RAG_CACHE__BACKEND", "memory")
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    _found(rag, "ann")
    assert rag.search("Tides", k=500, viewer="ann", return_trace=True)[1].from_cache
    _add(rag, BOOK, owner_id="ann")
    assert _found(rag, "ann") == dict(_cut(BOOK, "ann"))


@pytest.fixture
def serve(tmp_path, monkeypatch, database_url) -> Iterator[Callable[[str], TestClient]]:
    """Start a server people sign in to: a hosted one (``database``), or one that keeps files on its own disk."""
    clients: List[TestClient] = []
    monkeypatch.setattr(rag_pipeline, "Embedder", _Words)

    def _serve(storage: str) -> TestClient:
        for name, value in {
            "DATABASE_URL": database_url,
            "RAG_STORAGE": storage,
            "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_LIMITS__ENABLED": "false",
            "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"),
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_secret_store()
        client = TestClient(create_app())
        client.__enter__()
        clients.append(client)
        return client

    reset_engine()
    yield _serve
    for client in clients:
        client.__exit__(None, None, None)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _signup(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": MINE})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _id(client: TestClient, who: Headers) -> str:
    return client.get(f"{API}/auth/me", headers=who).json()["user"]["id"]


def _library(client: TestClient) -> RAGPipeline:
    return client.app.state.pipeline  # type: ignore[attr-defined]


def _finished(client: TestClient, who: Headers, url: str) -> Dict[str, Any]:
    """The job at ``url``, once it is over."""
    deadline = time.monotonic() + 60
    while (job := client.get(url, headers=who).json()["job"])["status"] in ("pending", "running"):
        assert time.monotonic() < deadline, job
        time.sleep(0.02)
    assert job["status"] == "succeeded", job
    return job


Answer = Dict[str, Any]


def _answer(r: Any) -> Answer:
    assert r.status_code in (200, 201, 202), r.text
    return r.json()


def _as_text(client: TestClient, who: Headers, text: str, **more: Any) -> Answer:
    return _answer(client.post(f"{API}/ingest/text", headers=who, json={"documents": [text], "reset": False, **more}))


def _again_without_an_owner(client: TestClient, who: Headers, text: str) -> Answer:
    """Pasted again by the admin, of a file stored before files had owners: it is that file, not a second one."""
    return _as_text(client, who, text)


def _pasted_in_parts(client: TestClient, who: Headers, text: str) -> Answer:
    return _as_text(client, who, text, documents=text.split("\n\n"))


def _as_a_file(client: TestClient, who: Headers, text: str, **more: str) -> Answer:
    return _answer(client.post(f"{API}/ingest/files", headers=who, data={"reset": "false", **more},
                               files=[("files", ("Tides.txt", text.encode(), "text/plain"))]))


def _in_the_background(client: TestClient, who: Headers, text: str) -> Answer:
    answer = _as_a_file(client, who, text, background="true")  # the hosted site has no background, and adds it now
    return _finished(client, who, f"{API}/ingest/jobs/{answer['job']['job_id']}")["result"] if "job" in answer else answer


def _in_parts(client: TestClient, who: Headers, text: str) -> Answer:
    data, url = text.encode(), f"{API}/ingest/uploads"
    upload = _answer(client.post(url, headers=who, json={"filename": "Tides.txt", "size": len(data)}))
    assert upload["parts"] > 1
    for n in range(upload["parts"]):
        part = data[n * upload["part_size"]:(n + 1) * upload["part_size"]]
        _answer(client.put(f"{url}/{upload['upload_id']}/parts/{n}", headers=who, content=part))
    return _answer(client.post(f"{url}/{upload['upload_id']}/finish", headers=who, json={"reset": False}))


@pytest.mark.parametrize("storage", ["database", "local"])
def test_every_way_of_adding_replaces_the_old_passages_and_says_how_many(serve, storage, tmp_path, monkeypatch):
    monkeypatch.setattr(upload_routes, "PART_BYTES", 3_000)
    client = serve(storage)
    admin, ann = _signup(client, "admin"), _signup(client, "ann")

    def from_the_server(client: TestClient, who: Headers, text: str) -> Answer:
        path = tmp_path / "Tides.txt"
        path.write_text(text, encoding="utf-8")
        return _answer(client.post(f"{API}/ingest/paths", headers=who, json={"paths": [str(path)], "reset": False}))

    for add in (_as_text, _again_without_an_owner, _pasted_in_parts, _as_a_file, _in_the_background, _in_parts, from_the_server):
        who = admin if add in (_again_without_an_owner, from_the_server) else ann
        owner = None if add is _again_without_an_owner else _id(client, who)
        book = _book(add.__name__.strip("_"))
        documents = book.split("\n\n") if add is _pasted_in_parts else [book]
        _add_as_before(_library(client), *documents, owner_id=owner)
        cuts = [(_cut(document, owner), _cut_before(document, owner)) for document in documents]
        now, was = (sum(len(cut[side]) for cut in cuts if cut[0] != cut[1]) for side in (0, 1))
        for expected in ((now, was), (0, 0)):  # added again, and once more
            answer = add(client, who, book)
            assert (answer["chunks"], answer["chunks_replaced"]) == expected, add.__name__
            assert (len(answer["successes"]), answer["failures"]) == (len(documents), []), add.__name__
            for document in documents:
                assert _kept(_library(client), document, owner) == _cut(document, owner), add.__name__


@pytest.mark.parametrize("storage", ["database", "local"])
def test_sent_from_two_tabs_at_once_one_replaces_and_the_other_finds_it_done(serve, storage):
    client = serve(storage)
    _, ann = _signup(client, "admin"), _signup(client, "ann")
    owner = _id(client, ann)
    was = _add_as_before(_library(client), BOOK, owner_id=owner)
    with ThreadPoolExecutor(2) as tabs:
        answers = list(tabs.map(lambda _: _as_text(client, ann, BOOK), range(2)))
    assert sorted((a["chunks"], a["chunks_replaced"]) for a in answers) == [(0, 0), (len(_cut(BOOK)), was)]
    assert _everything(_library(client)) == dict(_cut(BOOK, owner))


@pytest.mark.parametrize("storage", ["database", "local"])
def test_the_admin_who_replaces_their_files_is_told_how_much_went_and_a_members_stay(serve, storage):
    client = serve(storage)
    admin, ann = _signup(client, "admin"), _signup(client, "ann")
    was = _add_as_before(_library(client), BOOK, owner_id=_id(client, admin))
    _as_text(client, ann, CAMELS)
    answer = _as_text(client, admin, BOOK, reset=True)
    assert (answer["chunks"], answer["chunks_replaced"]) == (len(_cut(BOOK)), was)
    assert _everything(_library(client)) == {**dict(_cut(BOOK, _id(client, admin))), **dict(_cut(CAMELS, _id(client, ann)))}


@pytest.mark.parametrize("storage", ["database", "local"])
def test_a_saved_conversation_shows_what_is_there_now_in_place_of_a_passage_that_is_gone(serve, storage):
    client = serve(storage)
    _, ann = _signup(client, "admin"), _signup(client, "ann")
    owner = _id(client, ann)
    _add_as_before(_library(client), BOOK, owner_id=owner)
    before = _cut_before(BOOK, owner)
    sources = [{"chunk_id": chunk_id, "doc_id": compute_doc_id(BOOK, owner=owner), "hybrid_score": 0.03} for chunk_id, _ in before]
    turn = {"id": "t1", "question": "When?", "mode": "answer", "answer": "With the tide [1].", "state": "done", "sources": sources}

    def sync(**sent: Any) -> Answer:
        return _answer(client.post(f"{API}/conversations/sync", headers=ann, json=sent))

    sync(changed=[{"id": "c1", "at": 1, "turns": [turn]}])
    assert _as_text(client, ann, BOOK)["chunks_replaced"] == len(before)

    [talk] = sync()["conversations"]
    now = [text for _, text in _cut(BOOK, owner)]
    shown = [(p["chunk_id"], p["text"], p["cut_since"]) for p in talk["turns"][0]["sources"]]
    # One that both cuts have as it was, and in place of the others what is there now.
    assert shown == [
        (chunk_id, text, False) if text in now else (chunk_id, now[place], True) for place, (chunk_id, text) in enumerate(before)
    ]
    assert {cut_since for _, _, cut_since in shown} == {True, False}

    _answer(client.delete(f"{API}/documents/{compute_doc_id(BOOK, owner=owner)}", headers=ann))
    [talk] = sync()["conversations"]
    assert [(p["text"], p["cut_since"]) for p in talk["turns"][0]["sources"]] == [("", False)] * len(before)


def test_an_index_made_from_the_old_passages_no_longer_counts_as_current(serve):
    client = serve("local")
    admin = _signup(client, "admin")
    rag = _library(client)
    _add_as_before(rag, BOOK, owner_id=_id(client, admin))
    made = _answer(client.post(f"{API}/indexes", headers=admin, json={"name": "mine", "index_type": "flat", "make_active": True}))
    _finished(client, admin, f"{API}/jobs/{made['job_id']}")

    def fits() -> bool:
        return _answer(client.get(f"{API}/indexes/mine/compatibility", headers=admin))["report"]["compatible"]

    assert rag.active_index_name == "mine" and fits()
    _as_text(client, admin, BOOK)
    assert rag.active_index_name is None and not fits()
    assert client.post(f"{API}/indexes/mine/switch", headers=admin).status_code == 409
    assert _found(rag) == dict(_cut(BOOK, _id(client, admin)))
