"""Faults that reviewers found by running the server hard, in how the library is stored,
searched and deleted. Each of these failed before it was put right.

What is deleted for good, and when files are added again or the embedding model
changes, is in the tests named after those.
"""

from __future__ import annotations

import os
import shutil
import sqlite3
import threading
import time
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable, Dict, List, Sequence, Tuple

import numpy as np
import pytest

import src.api.sync as sync
import src.hybrid_retriever as hybrid_retriever
import tests.test_add_again as add_again
import tests.test_deleted_for_good as deleted_for_good
import tests.test_model_changed as model_changed
from src.api.app import create_app
from src.bm25_retriever import BM25Retriever
from src.cache.memory import MemoryCache
from src.cache.safe import SafeCache
from src.config import PROJECT_ROOT, Settings, reset_settings_cache
from src.db.session import reset_engine
from src.embedder import Embedder, as_far_as_read
from src.identity import compute_doc_id
from src.indexing import IndexManager, IndexProfile
from src.indexing.benchmark import LEFTOVER_AFTER_S, remove_leftovers
from src.indexing.registry import IndexRegistry
from src.providers import SecretsUnreadable
from src.rag_pipeline import NO_FILTER, RAGPipeline
from src.reranker import CrossEncoderReranker
from src.runtime_config import RuntimeConfigStore
from src.vector_store import VectorStore, release_chroma_folder
from tests.test_add_again import (
    BOOK,
    CAMELS,
    OTTERS,
    _add,
    _add_as_before,
    _cut,
    _cut_before,
    _everything,
    _fail,
    _kept,
    _Words,
    in_chroma,
    in_the_database,
    on_every_storage,
)
from tests.test_deleted_for_good import _left, _restarted, _untouched, _with_the_diary
from tests.test_model_changed import (
    NEW,
    QUESTION,
    _by_meaning,
    _ids,
    _made_by,
    _nearest,
    _OtherWords,
    _store_as_before,
    _words_only,
)

start, sqlite, use = add_again.start, deleted_for_good.sqlite, model_changed.use  # their fixtures

NOTES = model_changed.NOTES
FULL = sqlite3.OperationalError("database or disk is full")


@pytest.fixture
def embedded(monkeypatch) -> List[str]:
    """Every text that a stand-in embedding model is given."""
    texts: List[str] = []
    encode = _Words.encode

    def listening(self: _Words, given: Any, **how: Any) -> np.ndarray:
        texts.extend([given] if isinstance(given, str) else given)
        return encode(self, given, **how)

    monkeypatch.setattr(_Words, "encode", listening)
    return texts


def _with_an_index(rag: RAGPipeline, tmp_path: Path) -> IndexManager:
    """A named index of the whole library and an export of it."""
    manager = rag.index_manager = IndexManager(
        registry=IndexRegistry(tmp_path / "registry.json"), indices_root=tmp_path / "named", exports_root=tmp_path / "exports",
    )
    texts, ids, metadatas = rag.iter_chunk_records()
    profile = IndexProfile(name="all", backend="faiss", index_type="flat", embedding_model=rag.embedder.model_name)
    manager.create_index(profile, texts, rag.get_corpus_embeddings(ids), metadatas, ids)
    manager.export_index("all", tmp_path / "exports")
    return manager


# --------------------------------------------------------------------------- #
# Replacing everything
# --------------------------------------------------------------------------- #


@on_every_storage
def test_files_are_added_to_what_is_stored_unless_replacing_it_is_asked_for(start, tmp_path):
    """Whoever forgot to say so in the code replaced the files of every account."""
    rag = start()
    _add(rag, CAMELS, owner_id="ann")
    (tmp_path / "Otters.txt").write_text(OTTERS)
    rag.ingest_documents([BOOK], owner_id="bob")
    rag.ingest_files([tmp_path / "Otters.txt"])
    both = {CAMELS, OTTERS, *(text for _, text in _cut(BOOK, "bob"))}
    assert set(_everything(rag).values()) == set(_everything(start()).values()) == both
    assert rag.ingest_files([tmp_path / "Otters.txt"], reset=True)["replaced"] == len(both)
    assert set(_everything(start()).values()) == {OTTERS}


# --------------------------------------------------------------------------- #
# A clean-up that fails
# --------------------------------------------------------------------------- #


@in_chroma
@pytest.mark.parametrize("empty", [
    lambda rag: rag.reset_index(),
    lambda rag: rag.ingest_documents([CAMELS], reset=True),
], ids=["wiped", "replaced"])
def test_everything_goes_on_a_full_disk_too_and_what_is_left_is_told(start, sqlite, empty, tmp_path):
    """It failed at both tries, and left the indexes, with the text of every file in them."""
    rag = start()
    _with_the_diary(rag)
    manager = _with_an_index(rag, tmp_path)
    sqlite.append(_fail(FULL))
    assert empty(rag).not_cleaned == 1  # the library's own files
    assert manager.registry.names() == [] and not any((tmp_path / "named").iterdir()) and not any((tmp_path / "exports").iterdir())
    kept = set(_everything(rag).values())
    assert kept <= {CAMELS}
    sqlite.clear()
    assert set(_everything(_restarted(start, rag)).values()) == kept and _left(tmp_path) == []


@in_chroma
def test_what_a_change_replaced_does_not_come_back_after_everything_was_deleted(start, sqlite):
    """It is kept beside the library for a moment, and a start that finds it alone takes it for the library."""
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    _add(rag, BOOK, owner_id="ann")
    sqlite.append(_fail(FULL))
    rag.reset_index()
    sqlite.clear()
    assert _everything(_restarted(start, rag)) == {}


def test_a_file_of_faiss_that_cannot_be_removed_is_told_and_removed_later(tmp_path, monkeypatch):
    from src.faiss_store import FAISSVectorStore

    store, unlink = FAISSVectorStore(str(tmp_path), "library", "flat"), Path.unlink
    store.add_documents(["one", "two"], np.eye(2, 8), None, ["a", "b"])

    def held_open(path: Path, **how: Any) -> None:
        if path.name.endswith(".old"):
            raise PermissionError("in use")
        unlink(path, **how)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "unlink", held_open)
        assert store.delete(["a"]) is False
    assert [r["text"] for r in store.records()] == ["two"] and (tmp_path / "library.faiss.old").exists()
    assert store.settle() is True and not (tmp_path / "library.faiss.old").exists()


@on_every_storage
def test_a_cache_that_could_not_be_emptied_is_told(start):
    """With Redis away, "deleted" was all that people read, while what they had asked lay there for a day."""
    rag = start()
    rag.cache = SafeCache(MemoryCache())
    _add(rag, CAMELS, owner_id="ann")
    assert rag.forget_account("ann").not_cleaned == rag.reset_index().not_cleaned == 0
    away = _raises(ConnectionError("Redis is away"))
    rag.cache = SafeCache(SimpleNamespace(clear=away, delete_prefix=away, backend_name="redis"))
    _add(rag, CAMELS, owner_id="bob")
    forgotten = rag.forget_account("bob")
    assert (forgotten, forgotten.not_cleaned) == (1, 1)
    assert rag.reset_index().not_cleaned == 1


def _raises(error: Exception) -> Callable[..., Any]:
    def fails(*args: Any, **kwargs: Any) -> Any:
        raise error
    return fails


@pytest.fixture
def manager(tmp_path) -> IndexManager:
    return IndexManager(registry=IndexRegistry(tmp_path / "registry.json"), indices_root=tmp_path / "named")


def _build(manager: IndexManager, name: str, *documents: str) -> None:
    metadatas = [{"document_id": doc} for doc in documents]
    profile = IndexProfile(name=name, backend="faiss", index_type="flat", embedding_model="m")
    manager.create_index(profile, [f"text of {d}" for d in documents], np.eye(len(documents), 8), metadatas, [f"{d}:0" for d in documents])


def _in_use(patch: pytest.MonkeyPatch, name: str) -> None:
    rmtree = shutil.rmtree
    patch.setattr(shutil, "rmtree", lambda path, *a, **k: None if Path(path).name == name else rmtree(path, *a, **k))


@pytest.mark.parametrize("delete", [
    lambda manager: manager.forget_documents(["a"]), lambda manager: manager.forget_all(), lambda manager: manager.delete_index("x"),
], ids=["a-file", "everything", "the-index"])
def test_an_index_folder_that_could_not_be_removed_is_removed_at_the_next_start(manager, monkeypatch, delete):
    _build(manager, "x", "a")
    with monkeypatch.context() as patch:
        _in_use(patch, "x")
        assert delete(manager).not_cleaned == 1
    again = IndexManager(registry=IndexRegistry(manager.registry.path), indices_root=manager.indices_root)
    assert again.remove_condemned_folders() == ["x"]
    assert list(manager.indices_root.iterdir()) == [] and again.remove_condemned_folders() == []


def test_a_new_index_under_the_name_of_one_that_was_left_is_not_taken_for_it(manager, monkeypatch):
    _build(manager, "x", "a")
    with monkeypatch.context() as patch:
        _in_use(patch, "x")
        manager.delete_index("x")
    _build(manager, "x", "b")
    assert manager.remove_condemned_folders() == ["x"]  # what was left, which had gone aside
    assert [r["text"] for r in manager.load_index("x").records()] == ["text of b"]
    assert manager.remove_condemned_folders() == []


def _run(scratch: Path, name: str, last_change: float) -> Path:
    vectors = scratch / name / "bench_flat" / "bench.faiss"
    vectors.parent.mkdir(parents=True)
    vectors.write_bytes(b"vectors")
    for path in (vectors, vectors.parent, scratch / name):
        os.utime(path, (last_change, last_change))
    return scratch / name


def test_a_start_removes_what_a_killed_benchmark_left_and_not_one_that_is_running(tmp_path, monkeypatch):
    scratch, now = tmp_path / "var" / "benchmarks", time.time()
    killed, running = _run(scratch, "killed", now - LEFTOVER_AFTER_S - 60), _run(scratch, "running", now - LEFTOVER_AFTER_S - 60)
    os.utime(running / "bench_flat" / "bench.faiss", (now - 60, now - 60))
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(tmp_path))
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/accounts.db")
    reset_settings_cache()
    reset_engine()
    try:
        with add_again.TestClient(create_app(init_pipeline=False)):
            assert not killed.exists() and running.exists()
    finally:
        reset_engine()
        reset_settings_cache()
    assert remove_leftovers(tmp_path / "nothing-there") == 0


# --------------------------------------------------------------------------- #
# What a change costs
# --------------------------------------------------------------------------- #


def _log(rag: RAGPipeline) -> List[Tuple[int, str]]:
    with closing(sqlite3.connect(Path(rag._default_store_dir) / "chroma.sqlite3")) as db:
        return db.execute("SELECT operation, id FROM embeddings_queue").fetchall()


@in_chroma
@pytest.mark.parametrize("notes", [[], deleted_for_good.NOTES], ids=["small", "large"])
def test_chroma_keeps_no_log_of_what_its_indexes_have(start, notes):
    """Two thirds of its file, which a delete writes anew. A start still finds everything, and so does the one after the next change."""
    rag = start()
    rag.delete_documents([_with_the_diary(rag, *notes)])
    assert len(_log(rag)) == 1
    rag = _restarted(start, rag)
    _untouched(rag, *notes)
    more = [f"A remark on {chr(97 + i) * 6}." for i in range(20)]
    _add(rag, *more, owner_id="bob")
    assert len(_log(rag)) == 1 + len(more)
    everything = _everything(rag)
    rag = _restarted(start, rag)
    assert _everything(rag) == everything and set(more) < set(everything.values())
    ids, texts = zip(*everything.items())
    np.testing.assert_allclose(rag.get_corpus_embeddings(ids), _Words().encode(texts), rtol=1e-6)
    rag.delete_documents([compute_doc_id(text, owner="bob") for text in more])
    _untouched(_restarted(start, rag), *notes)


@in_chroma
def test_chroma_keeps_the_log_of_an_index_that_it_did_not_write_yet(start):
    """One vector is never written, so the next start makes the index of it from the log."""
    rag = start()
    _add(rag, CAMELS, owner_id="ann")
    release_chroma_folder(rag._default_store_dir)
    with closing(sqlite3.connect(Path(rag._default_store_dir) / "chroma.sqlite3")) as db:
        db.execute("PRAGMA user_version = 0")
    rag = _restarted(start, start())
    [chunk_id] = _everything(rag)
    np.testing.assert_allclose(rag.get_corpus_embeddings([chunk_id]), _Words().encode(CAMELS), rtol=1e-6)


def _corpus(texts: Sequence[str]) -> List[Dict[str, Any]]:
    return [{"text": t, "chunk_id": f"{t[:9]}:{n}", "metadata": {"document_id": f"d{n % 3}"}} for n, t in enumerate(texts)]


@pytest.mark.parametrize("stemmer", [True, False])
def test_a_word_index_made_from_the_one_before_is_as_good_as_new(stemmer):
    old = _corpus([*NOTES, BOOK[:900], "Zeppelins are named after a count.", "Ünïcode wörds, 企鹅 and the sea."])
    gone, changed = {old[31]["chunk_id"], old[4]["chunk_id"]}, {**old[7], "text": "Another text under the same id, on zebras."}
    new = [*(changed if r is old[7] else r for r in old if r["chunk_id"] not in gone), *_corpus([CAMELS, OTTERS, "The the of."])]
    before = BM25Retriever(old, use_stemmer=stemmer)
    fresh, made = BM25Retriever(new, use_stemmer=stemmer), BM25Retriever(new, use_stemmer=stemmer, before=before)
    for query in ("note about the number 49", "zebras", "camels and otters", "boats in the harbour", "wörds 企鹅", "zeppelins"):
        for scope in (None, ["d1"]):
            assert made.search(query, k=50, doc_ids=scope) == fresh.search(query, k=50, doc_ids=scope)
    assert sorted(made._words) == sorted(fresh._words) and not any("zeppelin" in word for word in made._words)


# --------------------------------------------------------------------------- #
# Files of another embedding model
# --------------------------------------------------------------------------- #


@on_every_storage
@pytest.mark.parametrize("viewer", ["ann", NO_FILTER], ids=["signed-in", "no-accounts"])
def test_one_file_of_another_model_does_not_make_every_search_read_every_vector(start, use, viewer, monkeypatch):
    rag = start()
    _add(rag, BOOK, owner_id="ann")
    use(_OtherWords)
    rag = start()
    _add(rag, *NEW, *NOTES, owner_id="ann")
    question = _OtherWords().encode(QUESTION)[0]
    nearest = _nearest(*NEW, *NOTES)[:3]  # after those, several are as near as each other
    found, asked = rag.hybrid_retriever.nearest(question, 3)
    assert asked and found["ids"] == nearest
    monkeypatch.setattr(hybrid_retriever, "PASSED_OVER_MOST", len(_ids(BOOK)) - 1)  # too many to ask for them on top
    found, asked = rag.hybrid_retriever.nearest(question, 3)
    assert not asked and found["ids"] == nearest
    rag.hybrid_retriever.scope_vector_bytes = 1_000  # but the vectors of the others could not be kept
    found, asked = rag.hybrid_retriever.nearest(question, 3)
    assert asked and found["ids"] == nearest
    assert set(_by_meaning(rag, viewer=viewer)) == {i for text in (*NEW, *NOTES) for i in _ids(text)}


@on_every_storage
def test_a_start_tries_a_few_files_when_all_are_of_another_model(start, use, embedded):
    _store_as_before(start(), *((note, _Words) for note in NOTES))
    use(_OtherWords)
    for _ in range(2):
        embedded.clear()
        assert len(_words_only(start())) == len(NOTES) and 0 < len(embedded) <= 8


@on_every_storage
def test_a_start_that_had_to_try_every_file_remembers_what_it_found(start, use, embedded):
    """With a library of thousands, that took minutes, at every start."""
    stored = start()
    _store_as_before(stored, *((note, _Words if i < 12 else _OtherWords) for i, note in enumerate(NOTES)))
    records = stored._open_default_store().records()
    old = {compute_doc_id(note, owner="ann") for note in NOTES[:12]}
    use(_OtherWords)
    embedded.clear()
    rag = start()
    assert _words_only(rag) == old and len(embedded) == 8 + len(NOTES)
    assert [{**r, "metadata": {k: v for k, v in r["metadata"].items() if k != "_embedded_by"}} for r in rag._open_default_store().records()] == records
    assert all("_embedded_by" not in r["metadata"] for r in rag.chunk_records)

    embedded.clear()
    rag = start()
    assert _words_only(rag) == old and len(embedded) <= 8
    rag.delete_documents([compute_doc_id(NOTES[0], owner="ann")])
    _add(rag, NOTES[1], owner_id="ann")
    embedded.clear()
    assert _words_only(start()) == old - {compute_doc_id(note, owner="ann") for note in NOTES[:2]} and len(embedded) <= 8
    use(_Words)  # back again
    assert _words_only(start()) == {compute_doc_id(note, owner="ann") for note in (NOTES[1], *NOTES[12:])}


@on_every_storage
def test_a_start_goes_on_when_what_it_found_cannot_be_noted(start, use, monkeypatch, caplog):
    rag = start()
    _store_as_before(rag, *((note, _Words if i < 12 else _OtherWords) for i, note in enumerate(NOTES)))
    use(_OtherWords)
    monkeypatch.setattr(type(rag.vector_store), "annotate", _raises(OSError("read-only file system")))
    assert len(_words_only(start())) == 12 and "could not be noted" in caplog.text


@on_every_storage
def test_adding_many_stored_files_again_tries_a_few_of_them(start, embedded):
    rag = start()
    _add(rag, *NOTES, owner_id="ann")
    embedded.clear()
    assert _add(rag, *NOTES, owner_id="ann") == 0 and 0 < len(embedded) <= 8


@on_every_storage
def test_a_file_that_is_cut_anew_keeps_the_vectors_of_the_passages_that_stay_as_they_were(start, use, embedded):
    rag = start()
    opening = _cut(BOOK, "ann")
    _add_as_before(rag, BOOK, owner_id="ann")
    had = {text for _, text in _cut_before(BOOK, "ann")}
    moved = [text for _, text in opening if text in had]
    embedded.clear()
    assert _add(rag, BOOK, owner_id="ann") == len(opening)
    tried, new = embedded[0], embedded[1:]
    assert moved and tried in moved and sorted(new) == sorted(text for _, text in opening if text not in had)
    assert _kept(rag, BOOK, "ann") == opening and _made_by(rag, BOOK) is _Words

    _add_as_before(rag, BOOK, owner_id="ann")
    use(_OtherWords)  # whose vectors those are not
    rag = start()
    _add(rag, BOOK, owner_id="ann")
    assert _made_by(rag, BOOK) is _OtherWords and _words_only(rag) == set()


# --------------------------------------------------------------------------- #
# Passages of megabytes, which earlier versions made of a table or a log
# --------------------------------------------------------------------------- #

ROWS = "".join(f"{i},item {i % 97},2026-01-{i % 28 + 1:02d},{i * 37 % 1000}\n" for i in range(12_000))
PADDED = "".join(f"{i}{' ' * 180}item {i % 97}{' ' * 160}{i * 37 % 1000}\n" for i in range(900))


def test_no_more_of_a_text_is_taken_than_a_model_reads():
    assert as_far_as_read(ROWS, None) is ROWS and as_far_as_read(ROWS[:25_600], 256) == ROWS[:25_600]
    assert as_far_as_read(ROWS, 256).split() == ROWS.split()[:256]
    assert as_far_as_read(PADDED, 256).split() == PADDED.split()[:256]  # and not only as many as fit in so many characters
    assert len(as_far_as_read("x" * 3_000_000, 256)) == 25_600


@pytest.mark.parametrize("engine", ["torch", "onnx"])
def test_the_vector_of_a_long_text_is_that_of_all_of_it(engine):
    if engine == "onnx" and not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists():
        pytest.skip("run scripts/fetch_models.py first")
    embedder = Embedder(engine=engine, device="cpu")
    encode, given = embedder.model.encode, []

    def listening(texts: List[str], **how: Any) -> np.ndarray:
        given.extend(texts)
        return encode(texts, **how)

    whole = encode([ROWS, PADDED], batch_size=2, show_progress_bar=False, convert_to_numpy=True, normalize_embeddings=True)
    embedder.model.encode = listening
    np.testing.assert_allclose(embedder.encode([ROWS, PADDED], show_progress=False, input_type="passage"), whole, atol=1e-5)
    assert max(map(len, given)) <= 25_600


def test_the_second_reading_takes_no_more_of_a_passage_either():
    given: List[Tuple[str, str]] = []

    def predict(pairs: List[Tuple[str, str]], **how: Any) -> List[float]:
        given.extend(pairs)
        return [0.0] * len(pairs)

    reranker = CrossEncoderReranker()
    reranker._model = SimpleNamespace(max_length=512, predict=predict)  # type: ignore[assignment]
    [result] = reranker.rerank("Which item?", [{"text": ROWS}])
    assert given[0][1].split() == ROWS.split()[:512] and result["text"] is ROWS


# --------------------------------------------------------------------------- #
# Several instances
# --------------------------------------------------------------------------- #


@in_the_database
def test_a_file_deleted_on_one_instance_while_it_is_cut_anew_on_another_goes_whole(start):
    """The one that deletes went by the passages it knew, and those of the new cut stayed: part of a file."""
    one = start()
    _add(one, CAMELS, owner_id="bob")
    _add_as_before(one, BOOK, owner_id="ann")
    two = start()
    _add(two, BOOK, owner_id="ann")
    now = len(_cut(BOOK, "ann"))
    assert one.delete_documents([compute_doc_id(BOOK, owner="ann")]) == now
    assert _everything(one) == _everything(start()) == dict(_cut(CAMELS, "bob"))

    _add_as_before(one, BOOK, owner_id="ann")
    two.reload_corpus()
    changed_elsewhere, looked = one._changed_elsewhere, []

    def overtaken() -> bool:  # just after it has looked
        found = changed_elsewhere()
        if not looked:
            looked.append(_add(two, BOOK, owner_id="ann"))
        return found

    one._changed_elsewhere = overtaken  # type: ignore[method-assign]
    assert one.delete_documents_of("ann") == now and looked == [now]
    assert _everything(start()) == dict(_cut(CAMELS, "bob"))


@in_the_database
def test_a_file_added_elsewhere_while_everything_is_deleted_is_served_at_once(start):
    one, two = start(), start()
    _add(one, CAMELS)
    open_library = one._open_library

    def overtaken() -> None:
        _add(two, OTTERS)
        open_library()

    one._open_library = overtaken  # type: ignore[method-assign]
    assert one.reset_index() == 1
    assert _everything(one) == _everything(start()) == dict(_cut(OTTERS))
    assert not one._changed_elsewhere()


def test_requests_do_not_wait_for_an_ingest_only_to_try_the_keys_again(tmp_path, monkeypatch):
    versions, lock, tried = {"corpus": 3, "secrets": 1}, threading.Lock(), []

    def keys_away(chat: Any) -> None:
        tried.append(chat)
        raise SecretsUnreadable("Not just now.")

    monkeypatch.setattr(sync, "versions", lambda: dict(versions))
    pipeline = SimpleNamespace(
        corpus_version=3, llm=SimpleNamespace(config=None), set_chat_provider=keys_away, apply_live_settings=lambda live: None,
        reload_corpus=lambda: setattr(pipeline, "corpus_version", versions["corpus"]),
    )
    instance = sync.InstanceSync(pipeline, RuntimeConfigStore(Settings(), path=tmp_path / "live.json"), lock, settings_taken=False)

    def a_request() -> threading.Thread:
        request = threading.Thread(target=instance, daemon=True)
        request.start()
        request.join(timeout=0.5)
        return request

    a_request()
    assert len(tried) == 1
    with lock:  # a file is being added
        assert not a_request().is_alive() and len(tried) == 1
        versions["corpus"] = 4  # what another instance changed is worth the wait
        waiting = a_request()
        assert waiting.is_alive()
    waiting.join(timeout=10)
    assert pipeline.corpus_version == 4 and len(tried) == 2 and not lock.locked()
    pipeline.set_chat_provider = lambda chat: setattr(pipeline, "llm", SimpleNamespace(config=chat))
    a_request()
    assert pipeline.chat_model_problem is None and instance._unread == {}


# --------------------------------------------------------------------------- #
# Saved conversations
# --------------------------------------------------------------------------- #


@on_every_storage
def test_a_passage_of_a_file_that_was_cut_anew_is_the_one_at_its_place_now(start):
    rag = start()
    _add_as_before(rag, BOOK, owner_id="ann")
    before = _cut_before(BOOK, "ann")
    _add(rag, BOOK, owner_id="ann")
    now = _cut(BOOK, "ann")
    by_place = {chunk_id.split(":")[1]: (chunk_id, text) for chunk_id, text in now}
    by_text = {text: chunk_id for chunk_id, text in now}
    cited = [chunk_id for chunk_id, _ in before]
    found = rag.passages("ann", [*cited, "made-up", f"{cited[0].split(':')[0]}:99999:00000000"])
    assert set(found) == set(cited)
    for chunk_id, text in before:
        is_now = (found[chunk_id]["chunk_id"], found[chunk_id]["text"])
        assert is_now == ((by_text[text], text) if text in by_text else by_place[chunk_id.split(":")[1]])
    assert rag.passages("bob", cited) == {} and set(rag.passages(NO_FILTER, cited)) == set(cited)


# --------------------------------------------------------------------------- #
# How much everyone has stored
# --------------------------------------------------------------------------- #


@on_every_storage
def test_a_member_is_not_told_whether_the_server_or_their_account_is_full(start):
    """Between the two sentences lay how much everyone has stored: 13 tries were enough to find it."""
    rag = start(max_chunks=4)
    _add(rag, *NOTES[:2], owner_id="bob")
    _add(rag, NOTES[2], owner_id="ann", owner_cap=3)

    def refusal(*texts: str, cap: Any = 3) -> str:
        with pytest.raises(ValueError) as refused:
            _add(rag, *texts, owner_id="ann", owner_cap=cap)
        return str(refused.value)

    # Each names what would be added, and the room and the limit of the account alone.
    for texts, cap, room in ((NOTES[3:5], 3, "has room for 2 more"), (NOTES[3:5], 2, "has room for 1 more"), (NOTES[3:9], 3, "has room for 2 more")):
        assert refusal(*texts, cap=cap) == (
            f"There is not enough room for these {len(texts)} texts. Together they would add {len(texts)} passages (roughly 500 characters "
            f"each), and your account {room}: each account can hold {cap} passages on this server, or fewer while the server is full. "
            "Nothing was added. Add fewer texts, or smaller parts of them, or delete a file first."
        )
    assert "your account has no room left: each account can hold 1 passages" in refusal(NOTES[3], cap=1)
    assert "up to 4 passages in all" in refusal(*NOTES[3:5], cap=None)  # the admin, whom no account limit holds
    assert _add(rag, NOTES[3], owner_id="ann", owner_cap=3) == 1


@pytest.mark.parametrize("scope", [None, {"d0", "d2"}])
def test_a_search_finds_everything_when_the_index_of_chroma_cannot(tmp_path, monkeypatch, scope):
    """After a delete it now and then has no way left to some of the passages. Asked for all of a small
    library it fails then, at every search: one run in twenty of the test that searches during deletes."""
    vectors = _Words().encode(NOTES)
    store = VectorStore(str(tmp_path), "library")
    store.add_documents(NOTES, vectors, [{"document_id": f"d{i % 3}"} for i in range(30)], [f"n:{i}" for i in range(30)])
    asked = _Words().encode("the number 49")[0]
    found = store.search(asked, n_results=30, doc_ids=scope)
    away = "Cannot return the results in a contigious 2D array. Probably ef or M is too small"
    monkeypatch.setattr("chromadb.api.models.Collection.Collection.query", _raises(RuntimeError(away)))
    exactly = store.search(asked, n_results=30, doc_ids=scope)
    np.testing.assert_allclose(exactly["distances"], found["distances"], atol=1e-5)
    rows = [{key: dict(zip(result["ids"], result[key])) for key in ("documents", "metadatas")} for result in (found, exactly)]
    assert rows[0] == rows[1] and len(exactly["ids"]) == (20 if scope else 30)
    assert store.search(asked, n_results=1)["ids"] == found["ids"][:1] or scope
    store.delete([f"n:{i}" for i in range(30)])
    assert store.search(asked, n_results=5)["ids"] == []


def test_a_store_that_is_opened_twice_finds_what_was_noted(tmp_path):
    store = VectorStore(str(tmp_path), "library")
    store.add_documents(["one", "two"], np.eye(2, 8), [{"document_id": "a", "n": 1}, {"document_id": "b"}], ["a:0", "b:0"])
    store.annotate({"a:0": {"note": "x"}, "gone": {"note": "y"}})
    release_chroma_folder(str(tmp_path))
    again = VectorStore(str(tmp_path), "library")
    assert [r["metadata"] for r in again.records()] == [{"document_id": "a", "n": 1, "note": "x"}, {"document_id": "b"}]
    np.testing.assert_allclose(again.get_embeddings(["a:0", "b:0"]), np.eye(2, 8))
