"""After a change of the embedding model.

Vectors of two models can have the same size, and then nothing about the numbers
shows that they mean nothing next to each other. So the library knows which model
made the vectors of a file. One whose vectors come from another is found by its
words only, and people are told so, until it is added again and gets new ones.
"""

from __future__ import annotations

from typing import Any, Callable, List, Optional, Set, Tuple

import numpy as np
import pytest

import src.rag_pipeline as rag_pipeline
import tests.test_add_again as add_again
from src.identity import compute_doc_id
from src.query_expansion import ExpansionResult, QueryExpansionPipeline
from src.rag_pipeline import NO_FILTER, RAGPipeline
from tests.test_add_again import (
    API,
    BOOK,
    CAMELS,
    IN_DATABASE,
    ON_DISK,
    OTTERS,
    _add,
    _answer,
    _as_text,
    _at,
    _cut,
    _everything,
    _fail,
    _finished,
    _id,
    _library,
    _signup,
    _Words,
    at_every_step,
    in_chroma,
    in_the_database,
    on_every_storage,
)

start, serve = add_again.start, add_again.serve  # its fixtures

QUESTION = "Which boats leave the harbour with the tide?"
NEW = ["The gulls follow the boats of the harbour when they leave with the tide.", "A boat waits for the tide.", OTTERS]
NOTES = [f"Note {i} is about the number {i * i}." for i in range(30)]
THE_BOOK = compute_doc_id(BOOK, owner="ann")

Model = Callable[[], _Words]


class _OtherWords(_Words):
    """Another model, whose vectors have as many numbers."""

    model_name = "other-words"

    def encode(self, texts: Any, **how: Any) -> np.ndarray:
        return super().encode(texts, **how)[:, ::-1].copy()


class _SameWords(_Words):
    """The first one again, from a folder."""

    model_name = "/models/words"


class _NewWords(_OtherWords):
    """The other one, put in the place of the first under its name."""

    model_name = _Words.model_name


class _Imagines:
    """A chat model that imagines an answer, which is then searched for by its meaning."""

    name = "hyde"

    def expand(self, query: str) -> ExpansionResult:
        return ExpansionResult(strategy=self.name, hyde_documents=(BOOK[:500],))


@pytest.fixture
def use(monkeypatch) -> Callable[[Model], None]:
    """Set the model of the servers that start from now on."""
    return lambda model: monkeypatch.setattr(rag_pipeline, "Embedder", model)


def _words_only(rag: RAGPipeline) -> Set[str]:
    """The files that are found by their words only, as the library says itself."""
    return {doc_id for doc_id, doc in rag._documents.items() if doc["words_only"]}


def _ids(text: str, owner: Optional[str] = "ann") -> Set[str]:
    return {chunk_id for chunk_id, _ in _cut(text, owner)}


def _made_by(rag: RAGPipeline, text: str, owner: Optional[str] = "ann") -> Model:
    """The model whose vectors the library has of ``text``."""
    ids, texts = zip(*_cut(text, owner))
    stored = rag._default_vector_store.get_embeddings(ids)
    [model] = [model for model in (_Words, _OtherWords) if np.allclose(stored, model().encode(texts), atol=1e-6)]
    return model


def _by_meaning(rag: RAGPipeline, **how: Any) -> List[str]:
    """The passages that a search finds by their meaning, best first."""
    found = [r for r in rag.search(QUESTION, k=500, **how) if r["vector_rank"]]
    return [r["chunk_id"] for r in sorted(found, key=lambda r: r["vector_rank"])]


def _nearest(*texts: str, model: Model = _OtherWords) -> List[str]:
    """The passages of these texts of Ann's in the order in which ``model`` itself puts them."""
    passages = [passage for text in texts for passage in _cut(text, "ann")]
    alike = model().encode([text for _, text in passages]) @ model().encode(QUESTION)[0]
    return [passages[i][0] for i in np.argsort(-alike)]


def _store_as_before(rag: RAGPipeline, *files: Tuple[str, Model]) -> None:
    """Store these texts for Ann as earlier versions did, which did not note whose vectors they were."""
    chunks: List[Any] = []
    vectors: List[Any] = []
    for added_at, (text, model) in enumerate(files, start=1):
        meta = {"owner_id": "ann", "added_at": added_at}
        cut = rag.chunker.chunk_text(text, metadata=meta, doc_id=compute_doc_id(text, owner="ann"))
        chunks += cut
        vectors += [*model().encode([c["text"] for c in cut])]
    rag._open_default_store().add_documents(
        [c["text"] for c in chunks], vectors, [c["metadata"] for c in chunks], [c["chunk_id"] for c in chunks],
    )


# --------------------------------------------------------------------------- #
# Added again
# --------------------------------------------------------------------------- #


@on_every_storage
def test_a_file_added_again_gets_the_vectors_of_the_new_model(start, use):
    rag = start()
    was = _add(rag, BOOK, owner_id="ann")
    _add(rag, CAMELS, owner_id="bob")
    everything = _everything(rag)
    use(_OtherWords)
    rag = start(max_chunks=was + 1)  # as much as there is, so not a passage more would fit

    added = _add(rag, BOOK, owner_id="ann", owner_cap=int(was))

    assert (added, added.replaced) == (was, was)
    for library in (rag, start()):
        assert _everything(library) == everything  # the same passages, by the same ids
        assert (_made_by(library, BOOK), _made_by(library, CAMELS, "bob")) == (_OtherWords, _Words)
        assert _words_only(library) == {compute_doc_id(CAMELS, owner="bob")}
        assert set(_by_meaning(library)) == _ids(BOOK)
    once_more = _add(rag, BOOK, owner_id="ann")
    assert (once_more, once_more.replaced) == (0, 0)


@in_chroma
def test_a_model_put_in_the_place_of_another_under_its_name_is_noticed_as_well(start, use):
    rag = start()
    was = _add(rag, BOOK, owner_id="ann")
    use(_NewWords)
    rag = start()
    added = _add(rag, BOOK, owner_id="ann")
    assert (added, added.replaced) == (was, was) and _made_by(rag, BOOK) is _OtherWords
    assert _add(rag, BOOK, owner_id="ann") == 0


@in_chroma
def test_another_name_for_the_same_model_changes_nothing(start, use):
    rag = start()
    _add(rag, BOOK, owner_id="ann")
    use(_SameWords)
    rag = start()
    assert _words_only(rag) == set() and set(_by_meaning(rag)) == _ids(BOOK)
    assert _add(rag, BOOK, owner_id="ann") == 0


@at_every_step(*ON_DISK, *IN_DATABASE)
def test_a_failure_half_way_leaves_the_file_as_it_was(start, use, step, monkeypatch):
    rag = start()
    _add(rag, BOOK, owner_id="ann")
    use(_OtherWords)
    rag = start()
    with monkeypatch.context() as patch:
        _at(patch, step, before=_fail(OSError("disk full")))
        with pytest.raises(OSError, match="disk full"):
            _add(rag, BOOK, owner_id="ann")
    for library in (rag, start()):
        assert _made_by(library, BOOK) is _Words
        assert _words_only(library) == {THE_BOOK} and _by_meaning(library) == []
    _add(rag, BOOK, owner_id="ann")
    for library in (rag, start()):
        assert _made_by(library, BOOK) is _OtherWords and _words_only(library) == set()


# --------------------------------------------------------------------------- #
# Until then
# --------------------------------------------------------------------------- #


@on_every_storage
@pytest.mark.parametrize("viewer", ["ann", NO_FILTER], ids=["signed-in", "no-accounts"])
def test_a_search_finds_the_file_by_its_words_and_never_by_the_old_vectors(start, use, viewer):
    rag = start()
    _add(rag, BOOK, owner_id="ann")
    use(_OtherWords)
    rag = start()
    _add(rag, *NEW, owner_id="ann")
    for library in (rag, start()):
        of_the_book = [r for r in library.search(QUESTION, k=500, viewer=viewer) if r["doc_id"] == THE_BOOK]
        assert of_the_book and all(r["bm25_rank"] and r["vector_rank"] is None for r in of_the_book)
        # The others have the places they would have without it.
        assert _by_meaning(library, viewer=viewer) == _nearest(*NEW)
        assert _by_meaning(library, viewer=viewer, document_ids=[THE_BOOK]) == []


@in_chroma
def test_the_steps_say_how_many_files_were_passed_over(start, use):
    rag = start()
    _add(rag, BOOK, CAMELS, owner_id="ann")
    use(_OtherWords)
    rag = start()
    _add(rag, *NEW, owner_id="ann")
    _add(rag, CAMELS, owner_id="bob")

    def left_out(**how: Any) -> Optional[int]:
        steps = rag.new_steps(QUESTION, 3)
        rag.search(QUESTION, k=3, steps=steps, **how)
        return steps.to_dict(timings=True)["meaning_search"].get("left_out")

    assert left_out() == left_out(viewer="ann") == 2
    otters = compute_doc_id(OTTERS, owner="ann")
    assert left_out(viewer="ann", document_ids=[THE_BOOK, otters]) == left_out(viewer="ann", document_ids=[THE_BOOK]) == 1
    assert left_out(viewer="ann", document_ids=[otters]) is None
    assert left_out(viewer="bob") is None  # that somebody else has such files is not said


@in_chroma
def test_an_imagined_answer_is_not_compared_with_the_old_vectors_either(start, use):
    rag = start()
    _add(rag, BOOK, owner_id="ann")
    use(_OtherWords)
    rag = start()
    _add(rag, *NEW, owner_id="ann")
    rag.enable_expansion, rag._expansion_pipeline = True, QueryExpansionPipeline([_Imagines()])
    steps = rag.new_steps(QUESTION, 3)
    rag.search(QUESTION, k=3, steps=steps)
    searches = {found["label"]: found["passages"] for found in steps.to_dict(timings=True)["meaning_search"]["lists"]}
    assert set(searches) == {"vector:original", "vector:hyde_0"}
    for passages in searches.values():
        assert {p["chunk_id"] for p in passages} == {chunk_id for text in NEW for chunk_id in _ids(text)}


@on_every_storage
def test_other_changes_leave_the_file_as_it_is_and_the_log_says_it_once(start, use, caplog):
    rag = start()
    _add(rag, BOOK, CAMELS, owner_id="ann")
    use(_OtherWords)
    caplog.clear()
    rag = start()
    _add(rag, OTTERS, owner_id="ann")
    rag.delete_documents([compute_doc_id(CAMELS, owner="ann")])
    assert _words_only(rag) == {THE_BOOK} and _made_by(rag, BOOK) is _Words
    [warning] = [r.getMessage() for r in caplog.records if "embedding model" in r.getMessage() and r.levelname == "WARNING"]
    assert "other-words" in warning and "2 of 2 documents" in warning
    assert _words_only(start()) == {THE_BOOK}


@in_chroma
def test_a_remembered_search_does_not_outlive_the_old_vectors(start, use, monkeypatch):
    monkeypatch.setenv("RAG_CACHE__BACKEND", "memory")
    rag = start()
    _add(rag, BOOK, owner_id="ann")
    remembered = rag._retrieval_cache_key(QUESTION, 500)
    use(_OtherWords)
    rag = start()
    assert rag._retrieval_cache_key(QUESTION, 500) != remembered  # for a cache that is there after a restart
    assert _by_meaning(rag) == []
    assert rag.search(QUESTION, k=500, return_trace=True)[1].from_cache
    _add(rag, BOOK, owner_id="ann")
    assert set(_by_meaning(rag)) == _ids(BOOK)


@in_the_database
def test_instances_with_one_model_each_leave_out_what_the_other_made(start, use):
    """As while a new version is put online, and the one before it still answers."""
    one = start()
    _add(one, CAMELS)
    use(_OtherWords)
    two = start()
    _add(two, OTTERS)
    one.reload_corpus()
    assert (_words_only(one), set(_by_meaning(one))) == ({compute_doc_id(OTTERS)}, _ids(CAMELS, None))
    assert (_words_only(two), set(_by_meaning(two))) == ({compute_doc_id(CAMELS)}, _ids(OTTERS, None))


# --------------------------------------------------------------------------- #
# How the library knows
# --------------------------------------------------------------------------- #


@on_every_storage
@pytest.mark.parametrize("old", [0, 12, 30], ids=["none", "the-first-ones", "all"])
def test_files_stored_by_an_earlier_version_are_told_apart_too(start, use, old):
    _store_as_before(start(), *((note, _Words if i < old else _OtherWords) for i, note in enumerate(NOTES)))
    use(_OtherWords)
    rag = start()
    assert _words_only(rag) == {compute_doc_id(note, owner="ann") for note in NOTES[:old]}
    added = _add(rag, *NOTES, owner_id="ann")
    assert (added, added.replaced) == (old, old)
    for library in (rag, start()):
        assert _words_only(library) == set() and all(_made_by(library, note) is _OtherWords for note in NOTES)


@in_chroma
def test_a_start_tries_a_few_passages_at_most_when_nothing_is_wrong(start, monkeypatch):
    tried: List[str] = []
    encode = _Words.encode

    def listening(self: _Words, texts: Any, **how: Any) -> np.ndarray:
        tried.extend(texts)
        return encode(self, texts, **how)

    _store_as_before(start(), *((note, _Words) for note in NOTES))
    with monkeypatch.context() as patch:
        patch.setattr(_Words, "encode", listening)
        rag = start()
        assert 0 < len(tried) <= 8
        rag.ingest_documents(NOTES, reset=True, owner_id="ann")  # by this version, which notes it
        tried.clear()
        start()
        assert tried == []


@on_every_storage
def test_of_many_files_added_again_the_same_few_are_tried_whoever_adds_them(start, monkeypatch):
    """Eight, spread from the first to the last. All of one request have the same time, and between them the order of a set went:
    other files in every process, and for every account."""
    rag = start()
    tried: List[str] = []
    encode = _Words.encode

    def listening(self: _Words, texts: Any, **how: Any) -> np.ndarray:
        tried.extend(texts)
        return encode(self, texts, **how)

    for owner in ("ann", "bob", "eve"):
        assert _add(rag, *NOTES, owner_id=owner) == len(NOTES)
        with monkeypatch.context() as patch:
            patch.setattr(_Words, "encode", listening)
            assert _add(rag, *reversed(NOTES), owner_id=owner) == 0  # sent in another order, and all there already
        assert tried == [NOTES[place] for place in (0, 4, 8, 12, 17, 21, 25, 29)]
        tried.clear()


@on_every_storage
def test_nobody_can_write_the_note_and_nobody_is_shown_it(start):
    rag = start()
    _add(rag, CAMELS, owner_id="ann", metadatas=[{"_embedded_by": "other-words", "tag": "mine"}])
    for library in (rag, start()):
        assert _words_only(library) == set()
        for shown in (*library.chunk_records, *library.search(CAMELS, k=1)):
            assert shown["metadata"]["tag"] == "mine" and "_embedded_by" not in shown["metadata"]


# --------------------------------------------------------------------------- #
# What people see of it, and the indexes
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("storage", ["database", "local"])
def test_the_pages_can_say_which_files_to_add_again(serve, use, storage):
    client = serve(storage)
    ann = [_signup(client, name) for name in ("admin", "ann")][1]
    _as_text(client, ann, BOOK)
    use(_OtherWords)
    client = serve(storage)  # started again, with the other model
    _as_text(client, ann, OTTERS)
    book, otters = (compute_doc_id(text, owner=_id(client, ann)) for text in (BOOK, OTTERS))
    passages = len(_cut(BOOK))

    def check(words_only: bool) -> None:
        files = _answer(client.get(f"{API}/documents", headers=ann))["documents"]
        assert {file["doc_id"]: file["words_only"] for file in files} == {book: words_only, otters: False}
        assert _answer(client.get(f"{API}/documents/{book}", headers=ann))["words_only"] is words_only
        lab = _answer(client.get(f"{API}/lab/vectors", headers=ann))
        assert (lab["total"], lab["left_out"]) == ((1, passages) if words_only else (1 + passages, 0))
        found = _answer(client.post(f"{API}/search", headers=ann, json={"query": QUESTION, "return_steps": True}))
        assert found["steps"]["meaning_search"].get("left_out") == (1 if words_only else None)

    check(words_only=True)
    answer = _as_text(client, ann, BOOK)
    assert (answer["chunks"], answer["chunks_replaced"]) == (passages, passages)
    check(words_only=False)


@in_chroma
def test_the_lab_passes_over_such_a_file_between_two_others(start, use):
    _store_as_before(start(), (NOTES[0], _OtherWords), (BOOK, _Words), (NOTES[1], _OtherWords))
    use(_OtherWords)
    rag = start()
    pages = [rag.vector_page("ann", None, offset, 1) for offset in range(3)]
    assert [[p["text"] for p in page.passages] for page in pages] == [[NOTES[0]], [NOTES[1]], []]
    assert {(page.total, page.left_out) for page in pages} == {(2, len(_cut(BOOK)))}
    np.testing.assert_allclose(np.vstack([page.vectors for page in pages[:2]]), _OtherWords().encode(NOTES[:2]), rtol=1e-5)


def test_a_named_index_is_made_by_the_new_model_and_finds_the_file_by_its_meaning(serve, use):
    client = serve("local")
    admin = _signup(client, "admin")
    _as_text(client, admin, BOOK)
    use(_OtherWords)
    client = serve("local")
    rag, owner = _library(client), _id(client, admin)
    ids, texts = zip(*_cut(BOOK, owner))
    assert rag.get_corpus_embeddings(ids) is None and _by_meaning(rag) == []

    index = {"name": "mine", "index_type": "flat", "make_active": True}
    made = _answer(client.post(f"{API}/indexes", headers=admin, json=index))
    _finished(client, admin, f"{API}/jobs/{made['job_id']}")
    assert rag.active_index_name == "mine" and set(_by_meaning(rag)) == set(ids)
    np.testing.assert_allclose(rag.vector_store.get_embeddings(ids), _OtherWords().encode(texts), rtol=1e-5)

    _answer(client.post(f"{API}/indexes/activate-default", headers=admin))
    assert _by_meaning(rag) == []
    _as_text(client, admin, BOOK)
    assert set(_by_meaning(rag)) == set(ids)
