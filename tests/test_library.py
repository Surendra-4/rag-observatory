"""A library people can rely on.

It survives a restart, a single file can be removed, and what someone adds
stays theirs: nobody else reads or removes it.
"""

from __future__ import annotations

import json
import re

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

import src.rag_pipeline as rag_pipeline
from src.api.app import create_app
from src.config import PROJECT_ROOT, Settings, reset_settings_cache
from src.db.models import Chunk
from src.db.session import init_db, reset_engine, resolve_database_url, session_scope
from src.identity import compute_doc_id
from src.prompting import messages
from src.providers import CutShort, reset_secret_store
from src.providers.base import join_answer
from src.rag_pipeline import RAGPipeline

API = "/api/v1"
PENGUINS = "Penguins live in Antarctica and eat fish."
CAMELS = "Camels live in deserts and store fat in their humps."
OTTERS = "Otters live in rivers and use stones as tools."


def _settings(backend: str) -> Settings:
    settings = Settings()
    settings.vector_store.backend = backend  # type: ignore[assignment]
    return settings


def _names(results):
    return [r["document_name"] for r in results]


# --------------------------------------------------------------------------- #
# Where things are kept, and that they are still there after a restart
# --------------------------------------------------------------------------- #


def test_the_library_is_kept_under_the_project_root_not_the_working_directory(tmp_path, monkeypatch):
    settings = Settings()
    settings.app.project_root = tmp_path / "project"
    monkeypatch.chdir(tmp_path)  # started from somewhere else entirely

    rag = RAGPipeline(settings=settings)
    assert rag.index_dir == str(tmp_path / "project" / "indices" / "rag_system")
    assert not (tmp_path / "indices").exists()


def test_the_accounts_file_is_kept_under_the_project_root_too(tmp_path, monkeypatch):
    monkeypatch.delenv("DATABASE_URL")
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(tmp_path / "project"))
    monkeypatch.chdir(tmp_path)
    reset_settings_cache()
    try:
        assert resolve_database_url() == f"sqlite:///{(tmp_path / 'project' / 'var' / 'app.db').resolve()}"
        monkeypatch.setenv("DATABASE_URL", "sqlite:////somewhere/else.db")  # an explicit one is left alone
        assert resolve_database_url() == "sqlite:////somewhere/else.db"
    finally:
        reset_settings_cache()


@pytest.mark.parametrize("backend", ["chromadb", "faiss"])
def test_a_restart_brings_the_library_back(tmp_path, backend):
    first = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))
    first.ingest_documents(
        [PENGUINS, CAMELS], metadatas=[{"document_name": "Penguins"}, {"document_name": "Camels"}], owner_id="ann",
    )
    fingerprint = first.corpus_fingerprint

    again = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))  # the server came back up
    assert (again.document_count, len(again.corpus), again.corpus_fingerprint) == (2, 2, fingerprint)
    assert _names(again.search("which animal eats fish", k=1)) == ["Penguins"]
    assert {d["owner_id"] for d in again.documents("ann")} == {"ann"}  # still theirs

    # Adding after the restart extends the same library instead of forking it.
    again.ingest_documents([OTTERS], metadatas=[{"document_name": "Otters"}], reset=False)
    assert again.document_count == 3
    assert _names(again.search("stones as tools", k=1)) == ["Otters"]
    assert _names(again.search("store fat in humps", k=1)) == ["Camels"]


# --------------------------------------------------------------------------- #
# A stored library that cannot be served is not served as an empty one
# --------------------------------------------------------------------------- #


def _locked(self):
    raise RuntimeError("database is locked")


class _OtherModel:
    """Another embedding model, configured before a restart."""

    model_name, dimension = "some-other-model", 768

    def __init__(self, *args, **kwargs):
        pass

    def encode(self, texts, show_progress=False, input_type=None, **kwargs):
        texts = [texts] if isinstance(texts, str) else list(texts)
        return np.ones((len(texts), self.dimension), dtype=np.float32) / np.sqrt(self.dimension)


@pytest.fixture
def database(tmp_path, monkeypatch):
    """Documents kept in the database, as on a hosted instance."""
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/library.db")
    reset_settings_cache()
    reset_engine()
    init_db()
    yield
    reset_engine()
    reset_settings_cache()


def test_a_library_that_lost_its_vectors_does_not_pass_for_an_empty_one(tmp_path):
    first = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings("faiss"))
    first.ingest_documents([PENGUINS], metadatas=[{"document_name": "Ann's penguins"}], owner_id="ann")
    [vectors] = (tmp_path / "idx").rglob("*.faiss")
    [texts] = (tmp_path / "idx").rglob("*.json")
    vectors.unlink()
    held = texts.read_bytes()

    halved = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings("faiss"))
    assert halved.library_problem and halved.library_problem.startswith("The stored library could not be read")
    with pytest.raises(ValueError, match="could not be opened"):
        halved.ingest_documents([CAMELS], reset=False, owner_id="bob")
    assert texts.read_bytes() == held  # what was added would have been written over Ann's file


def test_a_damaged_faiss_file_is_not_served_as_an_empty_library(tmp_path):
    first = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings("faiss"))
    first.ingest_documents([PENGUINS], metadatas=[{"document_name": "Ann's penguins"}], owner_id="ann")
    [sidecar] = (tmp_path / "idx").rglob("*.json")
    good = sidecar.read_bytes()
    sidecar.write_bytes(good[: len(good) // 2])  # cut short, as after a full disk

    damaged = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings("faiss"))
    assert damaged.library_problem and damaged.library_problem.startswith("The stored library could not be read")
    assert damaged.search("penguins", k=3, viewer="ann") == []
    with pytest.raises(ValueError, match="could not be opened"):
        damaged.ingest_documents([CAMELS], reset=False, owner_id="bob")
    assert sidecar.read_bytes() == good[: len(good) // 2]  # nothing was written over it

    sidecar.write_bytes(good)
    back = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings("faiss"))
    assert back.library_problem is None and [d["document_name"] for d in back.documents("ann")] == ["Ann's penguins"]


@pytest.mark.parametrize("backend", ["chromadb", "faiss"])
def test_a_library_that_cannot_be_read_back_is_not_served_as_an_empty_one(tmp_path, backend, monkeypatch):
    first = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))
    first.ingest_documents([PENGUINS], metadatas=[{"document_name": "Ann's penguins"}], owner_id="ann")

    with monkeypatch.context() as m:
        m.setattr(type(first.vector_store), "records", _locked)
        again = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))  # it still starts

    assert again.library_problem == (
        "The stored library could not be read (database is locked). "
        "Restart once that is fixed, or delete all files and add them again."
    )
    assert (again.document_count, again.documents("ann"), again.hybrid_retriever) == (0, [], None)
    assert again.search("penguins", k=3) == [] and again.search("penguins", k=3, viewer="ann") == []
    # Nothing is added next to passages whose owners nobody knows any more.
    # The refusal is one anyone may read: it does not quote the store's error.
    with pytest.raises(ValueError, match="could not be opened") as refused:
        again.ingest_documents([CAMELS], reset=False, owner_id="bob")
    assert "locked" not in str(refused.value)
    (tmp_path / "camels.txt").write_text(CAMELS)
    with pytest.raises(ValueError, match="could not be opened"):
        again.ingest_files([tmp_path / "camels.txt"], reset=False, owner_id="bob")

    # So once the store reads again, the library is back as it was.
    back = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))
    assert back.library_problem is None
    assert [d["document_name"] for d in back.documents("ann")] == ["Ann's penguins"] and back.document_count == 1

    # Replacing the library is a way out.
    again.ingest_documents([OTTERS], metadatas=[{"document_name": "Otters"}], reset=True)
    assert again.library_problem is None and _names(again.search("stones as tools", k=1)) == ["Otters"]


@pytest.mark.parametrize("backend", ["chromadb", "faiss", "database"])
def test_a_library_made_with_another_embedding_model_is_not_served(tmp_path, backend, monkeypatch, request):
    if backend == "database":
        request.getfixturevalue("database")
    first = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))
    first.ingest_documents([PENGUINS], metadatas=[{"document_name": "Penguins"}])
    made_with = first.embedder.dimension

    monkeypatch.setattr(rag_pipeline, "Embedder", _OtherModel)
    again = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))
    assert again.library_problem == (
        f"The stored library was made with a different embedding model ({made_with} numbers per passage; "
        "the current one makes 768). Switch back, or delete all files and add them again."
    )
    assert again.search("penguins", k=1) == [] and again.document_count == 0
    with pytest.raises(ValueError, match="could not be opened"):
        again.ingest_documents([CAMELS], reset=False)

    # Wiping it is the other way out: the new model starts afresh.
    again.reset_index()
    assert again.library_problem is None
    again.ingest_documents([CAMELS], metadatas=[{"document_name": "Camels"}], reset=False)
    assert _names(again.search("camels", k=1)) == ["Camels"] and again.document_count == 1


# --------------------------------------------------------------------------- #
# Removing one document
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("backend", ["chromadb", "faiss"])
def test_one_document_can_be_removed(tmp_path, backend):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))
    rag.ingest_documents(
        [PENGUINS, CAMELS, OTTERS], metadatas=[{"document_name": n} for n in ("Penguins", "Camels", "Otters")],
    )
    before = rag.corpus_fingerprint
    camels = next(d["doc_id"] for d in rag.documents() if d["document_name"] == "Camels")

    assert rag.delete_documents([camels]) == 1
    assert rag.delete_documents([camels]) == 0  # already gone
    assert (rag.document_count, rag.corpus_fingerprint != before) == (2, True)
    assert "Camels" not in _names(rag.search("camels deserts humps", k=3))

    # Gone from disk as well, not only from memory.
    again = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))
    assert sorted(d["document_name"] for d in again.documents()) == ["Otters", "Penguins"]

    # Removing the last ones leaves a working, empty library.
    assert again.delete_documents([d["doc_id"] for d in again.documents()]) == 2
    assert (again.document_count, again.hybrid_retriever, again.corpus_fingerprint) == (0, None, None)
    again.ingest_documents([PENGUINS], reset=False)
    assert again.document_count == 1


# --------------------------------------------------------------------------- #
# Searching within some documents
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("backend", ["chromadb", "faiss"])
def test_a_scoped_search_reads_nothing_else_and_ranks_within_the_scope(tmp_path, backend):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))
    rag.ingest_documents(
        [PENGUINS, CAMELS, OTTERS], metadatas=[{"document_name": n} for n in ("Penguins", "Camels", "Otters")],
    )
    ids = {d["document_name"]: d["doc_id"] for d in rag.documents()}

    everywhere = rag.search("which animal lives in Antarctica", k=3)
    assert _names(everywhere)[0] == "Penguins"

    scoped = rag.search("which animal lives in Antarctica", k=3, document_ids=[ids["Camels"], ids["Otters"]])
    assert sorted(_names(scoped)) == ["Camels", "Otters"]
    assert scoped[0]["vector_rank"] == 1  # first of what was searched, not third of everything

    assert rag.search("anything", k=3, document_ids=[]) == []  # nothing to read is not "read everything"
    assert rag.search("anything", k=3, document_ids=["doc_unknown"]) == []


def test_the_same_passage_in_two_files_is_found_in_both(tmp_path):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([PENGUINS], metadatas=[{"document_name": "Handbook"}])
    rag.ingest_documents([PENGUINS], metadatas=[{"document_name": "My copy"}], reset=False, owner_id="ann")
    assert sorted(_names(rag.search("penguins", k=5, viewer="ann"))) == ["Handbook", "My copy"]

    # Also by a question that shares no word with them, so that only their meaning finds them.
    found = rag.search("does a bird swim", k=5, viewer="ann")
    assert sorted(_names(found)) == ["Handbook", "My copy"]
    assert [(r["vector_rank"], r["bm25_rank"], r["rrf_score"]) for r in found] == [(1, None, 1 / 61), (2, None, 1 / 62)]


@pytest.mark.parametrize("backend", ["chromadb", "faiss"])
def test_the_steps_show_how_alike_the_meanings_are_whatever_the_store_calls_distance(tmp_path, backend):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings(backend))
    animals, question = [PENGUINS, CAMELS, OTTERS], "which animal eats fish"
    rag.ingest_documents(animals)
    asked = rag.embedder.encode(question, show_progress=False, input_type="query")[0]
    cosine = dict(zip(animals, rag.embedder.encode(animals, show_progress=False) @ asked))

    everything = [d["doc_id"] for d in rag.documents()]
    for document_ids, method in ((None, "index"), (everything, "scan")):
        steps = rag.new_steps(question, 3)
        rag.search(question, k=3, document_ids=document_ids, steps=steps)
        shown = steps.to_dict(timings=True)
        (found,) = shown["meaning_search"]["lists"]
        assert shown["meaning_search"]["method"] == method
        alike = {shown["passages"][p["chunk_id"]]["text"]: p["score"] for p in found["passages"]}
        assert alike == pytest.approx(cosine, abs=1e-5)


def test_the_owner_is_part_of_what_makes_a_document(tmp_path):
    assert compute_doc_id(PENGUINS) == compute_doc_id(PENGUINS, owner=None)
    assert len({compute_doc_id(PENGUINS), compute_doc_id(PENGUINS, owner="ann"), compute_doc_id(PENGUINS, owner="bob")}) == 3

    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([PENGUINS], owner_id="ann")
    # A client cannot plant a document in someone else's library, or make one shared, through metadata.
    rag.ingest_documents([CAMELS], metadatas=[{"owner_id": "ann", "added_at": 1}], reset=False, owner_id="bob")
    rag.ingest_documents([OTTERS], metadatas=[{"owner_id": "ann"}], reset=False)
    rag.ingest_documents([PENGUINS], reset=False, owner_id="bob")  # the same text, added by someone else

    owners = sorted((d["owner_id"] or "", d["chunk_count"]) for d in rag._documents.values())
    assert owners == [("", 1), ("ann", 1), ("bob", 1), ("bob", 1)]
    assert rag.visible_document_ids("ann") == {d["doc_id"] for d in rag.documents("ann")}
    assert len(rag.documents("ann")) == 2 and len(rag.documents("bob")) == 3 and len(rag.documents(None)) == 1
    assert all(d["added_at"] and d["added_at"] > 1 for d in rag.documents("bob"))


def test_nothing_is_filtered_when_everything_is_visible(tmp_path):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([PENGUINS, CAMELS])
    assert rag.visible_document_ids("anyone") is None and rag.visible_document_ids(None) is None
    rag.ingest_documents([OTTERS], reset=False, owner_id="ann")
    assert rag.visible_document_ids("ann") is None
    assert len(rag.visible_document_ids("bob") or ()) == 2


def test_looking_up_a_passage_goes_through_no_other_even_the_first_time(tmp_path):
    """The time of a member's request would otherwise follow how much everyone has stored."""
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([PENGUINS], owner_id="ann")
    rag.ingest_documents([CAMELS], reset=False, owner_id="bob")
    library = rag._library
    [anns] = [record["chunk_id"] for record in library.records if record["text"] == PENGUINS]

    class _Unread(list):
        def __iter__(self):
            raise AssertionError("every passage was gone through")

    object.__setattr__(library, "records", _Unread(library.records))
    assert [record["text"] for record in rag.passages("ann", [anns, "gone"]).values()] == [PENGUINS]
    assert rag.passages("bob", [anns]) == {}


def test_each_account_has_its_own_allowance(tmp_path):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([PENGUINS, CAMELS], owner_id="ann", owner_cap=2)
    with pytest.raises(ValueError, match="each account can hold 2"):
        rag.ingest_documents([OTTERS], reset=False, owner_id="ann", owner_cap=2)
    rag.ingest_documents([OTTERS], reset=False, owner_id="bob", owner_cap=2)  # someone else's allowance is untouched
    assert rag.document_count == 3


# --------------------------------------------------------------------------- #
# Over HTTP, with accounts
# --------------------------------------------------------------------------- #


@pytest.fixture
def client(temp_dir, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{temp_dir}/accounts.db")
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(temp_dir))
    monkeypatch.setenv("RAG_INGESTION__MAX_CHUNKS_PER_USER", "2")
    reset_settings_cache()
    reset_engine()
    app = create_app(init_pipeline=False)
    with TestClient(app) as c:
        app.state.pipeline = RAGPipeline(index_dir=str(temp_dir / "idx"))
        yield c
    reset_engine()
    reset_settings_cache()


def _signup(client, email):
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": "password1"})
    assert r.status_code == 201
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture
def people(client):
    """The admin (first account) and two members."""
    return _signup(client, "admin@example.com"), _signup(client, "ann@example.com"), _signup(client, "bob@example.com")


def _add(client, who, text, name, **more):
    body = {"documents": [text], "metadatas": [{"document_name": name}], "reset": False, **more}
    return client.post(f"{API}/ingest/text", headers=who, json=body)


def _library(client, who):
    return {d["document_name"]: d for d in client.get(f"{API}/documents", headers=who).json()["documents"]}


def _search(client, who, query, **more):
    return client.post(f"{API}/search", headers=who, json={"query": query, "k": 5, **more}).json()["results"]


def test_what_someone_adds_is_theirs_alone(client, people):
    admin, ann, bob = people
    assert _add(client, ann, PENGUINS, "Ann's penguins").json()["documents_ingested"] == 1
    assert _add(client, bob, CAMELS, "Bob's camels").status_code == 200
    assert _add(client, admin, OTTERS, "Handbook").status_code == 200

    assert set(_library(client, ann)) == {"Ann's penguins"}
    assert set(_library(client, bob)) == {"Bob's camels"}
    assert set(_library(client, admin)) == {"Handbook"}  # the admin cannot read members' files either
    assert client.get(f"{API}/documents", headers=ann).json()["total_chunks"] == 1

    # Search and answers only ever read what the asker may see.
    assert set(_names(_search(client, ann, "which animal stores fat in humps"))) == {"Ann's penguins"}
    assert set(_names(_search(client, bob, "penguins Antarctica fish"))) == {"Bob's camels"}
    streamed = client.post(f"{API}/ask", headers=bob, json={"query": "penguins", "stream": True, "k_docs": 5}).text
    assert "Bob's camels" in streamed and "Ann's penguins" not in streamed and "Antarctica" not in streamed

    # Naming someone else's file gets nothing, exactly like an id that does not exist.
    anns = _library(client, ann)["Ann's penguins"]["doc_id"]
    assert _search(client, bob, "penguins", document_ids=[anns]) == []
    assert _search(client, bob, "penguins", document_ids=["doc_0000000000000000"]) == []
    assert _names(_search(client, ann, "penguins", document_ids=[anns])) == ["Ann's penguins"]


def test_nobody_adds_a_file_for_everyone(client, people):
    admin, ann, _ = people
    for who in (ann, admin):
        refused = _add(client, who, PENGUINS, "For everyone", share=True)
        assert (refused.status_code, refused.json()["code"]) == (403, "forbidden")
        assert refused.json()["message"] == "Files belong to the account that adds them."
        upload = client.post(
            f"{API}/ingest/files", headers=who, files={"files": ("a.txt", PENGUINS.encode())},
            data={"reset": "false", "share": "true"},
        )
        assert upload.status_code == 403
    assert _library(client, admin) == {} and _library(client, ann) == {}

    # Claiming to be someone else in the metadata changes nothing.
    body = {"documents": [CAMELS], "metadatas": [{"document_name": "Sneaky", "owner_id": None}], "reset": False}
    assert client.post(f"{API}/ingest/text", headers=ann, json=body).status_code == 200
    assert set(_library(client, ann)) == {"Sneaky"} and _library(client, admin) == {}


def test_the_same_file_from_two_people_is_two_files(client, people):
    _, ann, bob = people
    assert _add(client, ann, PENGUINS, "Mine").json()["chunks"] == 1
    assert _add(client, bob, PENGUINS, "Also mine").json()["chunks"] == 1  # not "already there"
    assert set(_library(client, ann)) == {"Mine"} and set(_library(client, bob)) == {"Also mine"}

    upload = client.post(
        f"{API}/ingest/files", headers=bob, files={"files": ("Notes.txt", CAMELS.encode())}, data={"reset": "false"},
    )
    assert upload.status_code == 200 and set(_library(client, bob)) == {"Also mine", "Notes.txt"}
    assert "Notes.txt" not in _library(client, ann)


def test_people_delete_their_own_files_and_the_admin_also_those_without_an_owner(client, people):
    admin, ann, bob = people
    _add(client, ann, PENGUINS, "Ann's penguins")
    # stored before files had owners: the admin's own now
    client.app.state.pipeline.ingest_documents([OTTERS], metadatas=[{"document_name": "Handbook"}])
    anns, old = _library(client, ann)["Ann's penguins"], _library(client, admin)["Handbook"]
    assert (anns["shared"], anns["can_delete"], old["shared"], old["can_delete"]) == (False, True, False, True)
    assert "Handbook" not in _library(client, ann)

    def delete(who, doc):
        return client.delete(f"{API}/documents/{doc['doc_id']}", headers=who)

    assert delete(bob, anns).status_code == 404  # cannot even tell that it exists
    assert delete(admin, anns).status_code == 404
    assert delete(ann, old).status_code == 404
    assert client.delete(f"{API}/documents/doc_0000000000000000", headers=ann).status_code == 404
    assert set(_library(client, ann)) == {"Ann's penguins"} and set(_library(client, admin)) == {"Handbook"}

    first = delete(ann, anns)
    assert (first.status_code, first.json()["deleted"], first.json()["chunks_removed"]) == (200, True, 1)
    assert delete(ann, anns).status_code == 404  # already gone
    assert _library(client, ann) == {}
    assert delete(admin, old).json()["chunks_removed"] == 1
    assert _library(client, admin) == {} and _search(client, admin, "otters") == []


def test_members_have_an_allowance_and_the_admin_does_not(client, people):
    admin, ann, bob = people
    assert _add(client, ann, PENGUINS, "One").status_code == 200
    assert _add(client, ann, CAMELS, "Two").status_code == 200
    full = _add(client, ann, OTTERS, "Three")
    assert full.status_code == 400 and "each account can hold 2" in full.json()["message"]
    assert _add(client, bob, OTTERS, "Bob's").status_code == 200
    for n, text in enumerate((PENGUINS, CAMELS, OTTERS)):
        assert _add(client, admin, text, f"Admin {n}").status_code == 200


def test_someone_with_nothing_to_read_gets_nothing(client, people):
    _, ann, bob = people
    _add(client, ann, PENGUINS, "Ann's penguins")
    assert _search(client, bob, "penguins") == []
    answer = client.post(f"{API}/ask", headers=bob, json={"query": "penguins"}).json()
    nothing = "There is nothing to search. Add a file first."
    assert (answer["answer"], answer["sources"]) == (nothing, [])
    streamed = client.post(f"{API}/ask", headers=bob, json={"query": "penguins", "stream": True}).text
    assert nothing in streamed and "Antarctica" not in streamed


def test_the_admin_is_told_why_the_library_is_not_there(client, people, temp_dir, monkeypatch):
    admin, ann, bob = people
    _add(client, ann, PENGUINS, "Ann's penguins")
    with monkeypatch.context() as m:
        m.setattr(type(client.app.state.pipeline.vector_store), "records", _locked)
        client.app.state.pipeline = RAGPipeline(index_dir=str(temp_dir / "idx"))  # the server restarts

    problem = client.get(f"{API}/status", headers=admin).json()["library_problem"]
    assert problem.startswith("The stored library could not be read (database is locked).")
    # A member is told that it is so, not why: the reason can quote the store's error.
    notice = client.get(f"{API}/status", headers=ann).json()["library_problem"]
    assert "could not be opened" in notice and "locked" not in notice
    assert _library(client, ann) == {} and _search(client, ann, "penguins") == []
    asked = client.post(f"{API}/ask", headers=ann, json={"query": "penguins"}).json()
    assert asked["answer"] == notice  # not that there is nothing to search: hers are still there
    streamed = client.post(f"{API}/ask", headers=ann, json={"query": "penguins", "stream": True}).text
    assert "could not be opened" in streamed and "locked" not in streamed

    refused = _add(client, bob, CAMELS, "Bob's camels")
    assert (refused.status_code, refused.json()["message"]) == (400, notice)

    # The admin replaces what is theirs, and the library works again, for everyone and with what members had.
    assert _add(client, admin, OTTERS, "Handbook", reset=True).status_code == 200
    assert client.get(f"{API}/status", headers=admin).json()["library_problem"] is None
    assert _add(client, bob, CAMELS, "Bob's camels").status_code == 200
    assert set(_library(client, bob)) == {"Bob's camels"} and set(_library(client, ann)) == {"Ann's penguins"}


def test_replacing_stays_with_the_admin_and_takes_their_own_files_alone(client, people):
    admin, ann, _ = people
    _add(client, ann, PENGUINS, "Ann's penguins")
    _add(client, admin, CAMELS, "Old")
    assert _add(client, ann, CAMELS, "Mine", reset=True).status_code == 403
    assert _add(client, admin, OTTERS, "Fresh start", reset=True).status_code == 200
    assert set(_library(client, ann)) == {"Ann's penguins"} and set(_library(client, admin)) == {"Fresh start"}


# --------------------------------------------------------------------------- #
# Without required logins (an open local instance)
# --------------------------------------------------------------------------- #


def test_an_open_instance_shares_what_is_added_without_a_login(temp_dir, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{temp_dir}/accounts.db")
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(temp_dir))
    reset_settings_cache()
    reset_engine()
    app = create_app(init_pipeline=False)
    try:
        with TestClient(app) as c:
            app.state.pipeline = RAGPipeline(index_dir=str(temp_dir / "idx"))
            ann = _signup(c, "ann@example.com")
            assert _add(c, {}, PENGUINS, "Nobody's").status_code == 200
            assert _add(c, ann, CAMELS, "Ann's camels").status_code == 200
            assert set(_library(c, {})) == {"Nobody's"}  # no login: the shared ones only
            assert set(_library(c, ann)) == {"Nobody's", "Ann's camels"}
            assert _names(_search(c, {}, "camels deserts")) == ["Nobody's"]
            # Everyone manages an open instance, so anyone may share and delete shared files.
            assert _add(c, ann, OTTERS, "For all", share=True).status_code == 200
            assert c.delete(f"{API}/documents/{_library(c, {})['For all']['doc_id']}").status_code == 200
    finally:
        reset_engine()
        reset_settings_cache()


# --------------------------------------------------------------------------- #
# Hosted mode: the same rules with everything in the database
# --------------------------------------------------------------------------- #

needs_models = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(),
    reason="run scripts/fetch_models.py first",
)


@pytest.fixture
def hosted(tmp_path, monkeypatch):
    for name, value in {
        "DATABASE_URL": f"sqlite:///{tmp_path}/hosted.db",
        "RAG_STORAGE": "database",
        "RAG_EMBEDDER__ENGINE": "onnx",
        "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48,
        "RAG_SECRET_KEY": "0" * 43 + "=",
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "read-only"),
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()
    clients = []

    def start() -> TestClient:
        c = TestClient(create_app())
        c.__enter__()
        clients.append(c)
        return c

    yield start
    for c in clients:
        c.__exit__(None, None, None)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


@needs_models
def test_hosted_files_stay_private_across_instances_and_restarts(hosted):
    one = hosted()
    admin, ann, bob = _signup(one, "admin@example.com"), _signup(one, "ann@example.com"), _signup(one, "bob@example.com")
    _add(one, ann, PENGUINS, "Ann's penguins")
    _add(one, bob, CAMELS, "Bob's camels")
    _add(one, admin, OTTERS, "Handbook")

    two = hosted()  # another instance, or the same one after a cold start
    assert set(_library(two, ann)) == {"Ann's penguins"}
    assert set(_names(_search(two, bob, "penguins Antarctica"))) == {"Bob's camels"}

    anns = _library(two, ann)["Ann's penguins"]["doc_id"]
    gone = two.delete(f"{API}/documents/{anns}", headers=ann)
    assert gone.json()["chunks_removed"] == 1
    assert _library(one, ann) == {}  # the first instance notices
    assert _search(one, ann, "penguins") == []
    assert one.get(f"{API}/status", headers=admin).json()["documents_ingested"] == 2


@needs_models
def test_a_table_with_no_room_is_refused_whole_and_its_owner_is_told_how_much_fits(hosted, monkeypatch):
    """Earlier versions stored a table of any size as two or three passages, so people have some that are large."""
    monkeypatch.setenv("RAG_INGESTION__MAX_CHUNKS_PER_USER", "10")
    server = hosted()
    _signup(server, "admin@example.com")
    ann = _signup(server, "ann@example.com")
    _add(server, ann, PENGUINS, "Ann's penguins")
    rows = [f"{n},station {n % 7},2026-01-{n % 28 + 1:02d},The gauge was read at noon. It was found dry." for n in range(100, 200)]

    def add(lines):
        sent = [("files", ("Readings.csv", "\n".join(lines).encode()))]
        return server.post(f"{API}/ingest/files", headers=ann, files=sent, data={"reset": "false"}).json()

    def stored():
        with session_scope() as db:
            return sorted(row.chunk_id for row in db.query(Chunk))

    before = stored()
    refused = add(rows)
    # Said of the request, or of the file where each is answered for on its own.
    assert (refused.get("message") or refused["failures"][0]["reason"]) == (
        "There is not enough room for this table. It would add 19 passages (roughly 500 characters each), and your account has "
        "room for 9 more: each account can hold 10 passages on this server, or fewer while the server is full. None of it was added. "
        "Add a smaller part of the table (about 46% of it fits), or delete a file first."
    )
    assert stored() == before and set(_library(server, ann)) == {"Ann's penguins"}
    assert _names(_search(server, ann, "penguins")) == ["Ann's penguins"]

    assert add(rows[:46])["chunks"] == 9  # as it was told


def test_files_that_go_in_together_or_not_at_all_are_told_which_is_the_largest(tmp_path):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    for name, lines in ("a.csv", 3), ("Readings.csv", 100):
        (tmp_path / name).write_text("\n".join(f"{n},The gauge was read at noon and found dry." for n in range(lines)), encoding="utf-8")
    with pytest.raises(ValueError) as refused:
        rag.ingest_files([tmp_path / "a.csv", tmp_path / "Readings.csv"], fail_fast=True, owner_id="ann", owner_cap=5)
    count = len(rag.chunker.cut("\n".join(f"{n} | The gauge was read at noon and found dry." for n in range(100))))
    assert str(refused.value) == (
        f"There is not enough room for these 2 files. Together they would add {count + 1} passages (roughly 500 characters each), "
        f"{count} of them from Readings.csv, and your account has room for 5 more: each account can hold 5 passages on this server, or "
        "fewer while the server is full. Nothing was added. Add fewer files, or smaller parts of them, or delete a file first."
    )
    assert rag.document_count == 0


@needs_models
def test_hosted_steps_are_the_same_and_say_that_there_is_no_chat_model(hosted, monkeypatch):
    monkeypatch.setenv("RAG_DATABASE__ENCRYPT_PASSAGES", "true")  # as on the live site
    server = hosted()
    admin, ann, bob = (_signup(server, f"{name}@example.com") for name in ("admin", "ann", "bob"))
    _add(server, ann, PENGUINS, "Ann's penguins")
    _add(server, bob, CAMELS, "Bob's camels")
    _add(server, admin, OTTERS, "Handbook")

    asked = {"query": "And what do they eat?", "k_docs": 1, "stream": True, "return_steps": True,
             "history": [{"question": "Where do penguins live?", "answer": "In Antarctica [1]."}]}
    events = server.post(f"{API}/ask", headers=ann, json=asked).text.strip().split("\n\n")
    assert [event.split("\n")[0] for event in events] == [f"event: {n}" for n in ("sources", "steps", "error", "steps", "done")]
    search, answer = (json.loads(events[i].split("data: ")[1])["steps"] for i in (1, 3))

    assert {p["document_name"]: p["text"] for p in search["passages"].values()} == {"Ann's penguins": PENGUINS}
    with session_scope() as db:
        rows = "".join(repr(tuple(row)) for row in db.execute(select(Chunk.__table__)))
    assert PENGUINS not in rows and "Handbook" not in rows  # the steps came from what is sealed
    assert search["timings"] == "withheld" and search["meaning_search"]["method"] == "scan"
    assert [search[step]["ran"] for step in ("word_search", "meaning_search", "merge", "sent_on")] == [True] * 4
    assert search["question"]["restated"]["reason"] == "no_chat_model"
    assert {step: did["reason"] for step, did in answer.items()} == {"prompt": "no_chat_model", "answer": "no_chat_model"}


# --------------------------------------------------------------------------- #
# Follow-up questions
# --------------------------------------------------------------------------- #


class _Scripted:
    """A chat model that says what it is told to and remembers what it was asked."""

    name, model, config = "scripted", "scripted", None

    def __init__(self, *replies):
        self.replies, self.prompts = list(replies), []

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, history=()):
        self.prompts.append((messages(prompt, context, history)[1], context))
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        yield from re.findall(r"\S+\s*", reply)  # word by word, spaces kept
        if isinstance(reply, CutShort):
            yield CutShort()

    def generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, history=()):
        return join_answer(self.stream_generate(prompt, context, max_tokens, temperature, history=history))


HISTORY = [("Where do penguins live?", "In Antarctica [1].")]


def test_a_follow_up_is_restated_before_it_is_searched_for(tmp_path):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([PENGUINS, CAMELS], metadatas=[{"document_name": "Penguins"}, {"document_name": "Camels"}])

    assert rag.standalone_question("Where do camels live?", []) == "Where do camels live?"  # nothing to restate

    rag.llm = _Scripted('"What do penguins eat?"\nHere is why I rewrote it.', "Fish [1].")
    answer = rag.ask("And what do they eat?", k_docs=1, history=HISTORY)
    assert answer["search_query"] == "What do penguins eat?"
    assert _names(answer["sources"]) == ["Penguins"] and answer["answer"] == "Fish [1]."
    (rewrite, no_context), (question, passages) = rag.llm.prompts
    assert "Where do penguins live?" in rewrite and re.search(
        r"\n=== (\w+) last question begin ===\nAnd what do they eat\?\n=== \1 last question end ===\n\nRewritten question:$", rewrite)
    assert no_context is None and passages == [PENGUINS]
    turns, now = question.split("passages begin")
    assert "Question: Where do penguins live?" in turns and now.endswith("\n\nQuestion: And what do they eat?")
    # The old answer's "[1]" pointed at passages this turn no longer has.
    assert "Answer: In Antarctica." in rewrite and "Answer: In Antarctica." in turns and "[1]" not in turns

    # If the model cannot be reached, the previous question still carries the topic along.
    rag.llm = _Scripted(RuntimeError("provider down"))
    assert rag.standalone_question("And what do they eat?", HISTORY) == "Where do penguins live? And what do they eat?"
    rag.llm = _Scripted("")  # or says nothing useful
    assert rag.standalone_question("And what do they eat?", HISTORY) == "Where do penguins live? And what do they eat?"


def test_the_api_takes_the_conversation_and_reports_what_it_searched_for(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/accounts.db")
    reset_settings_cache()
    reset_engine()
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([PENGUINS, CAMELS], metadatas=[{"document_name": "Penguins"}, {"document_name": "Camels"}])
    app = create_app(init_pipeline=False)
    body = {"query": "And what do they eat?", "k_docs": 1, "history": [{"question": q, "answer": a} for q, a in HISTORY]}
    try:
        with TestClient(app) as c:
            app.state.pipeline = rag
            rag.llm = _Scripted("What do penguins eat?", "Fish [1].")
            plain = c.post(f"{API}/ask", json=body).json()
            assert (plain["search_query"], plain["answer"], _names(plain["sources"])) == ("What do penguins eat?", "Fish [1].", ["Penguins"])

            rag.llm = _Scripted("What do penguins eat?", "Fish [1].")
            events = [
                (block.split("\n")[0].removeprefix("event: "), json.loads(block.split("\n")[1].removeprefix("data: ")))
                for block in c.post(f"{API}/ask", json={**body, "stream": True}).text.strip().split("\n\n")
            ]
            assert [name for name, _ in events] == ["sources", "token", "token", "done"]
            assert events[0][1]["search_query"] == "What do penguins eat?" and _names(events[0][1]["sources"]) == ["Penguins"]
            assert events[-1][1]["answer"] == "Fish [1]."
            assert plain["cut_short"] is events[-1][1]["cut_short"] is False

            # An answer that ran out of room reads like a whole one, so both ways of asking say so.
            rag.llm = _Scripted(CutShort("Fish, krill and"), CutShort("Fish, krill and"))
            first = {"query": "What do penguins eat?", "k_docs": 1}
            plain = c.post(f"{API}/ask", json=first).json()
            assert (plain["answer"], plain["cut_short"]) == ("Fish, krill and", True)
            streamed = c.post(f"{API}/ask", json={**first, "stream": True}).text
            assert streamed.count("event: token") == 3  # the mark itself is not sent as a word
            done = json.loads(streamed.split("event: done\ndata: ")[1])
            assert (done["answer"], done["cut_short"]) == ("Fish, krill and", True)

            # A first question is searched for as it is, with no extra model call.
            rag.llm = _Scripted("Fish [1].")
            assert c.post(f"{API}/ask", json={"query": "What do penguins eat?", "k_docs": 1}).json()["search_query"] == "What do penguins eat?"
            # More turns than are read: the oldest are dropped, not refused (more in test_follow_ups.py).
            rag.llm = _Scripted("What do penguins eat?", "Fish [1].")
            assert c.post(f"{API}/ask", json={**body, "history": [{"question": "x", "answer": "y"}] * 13}).status_code == 200
    finally:
        reset_engine()
        reset_settings_cache()


def test_changing_the_search_settings_while_running_reaches_plain_searches(tmp_path):
    """They used to stay at their startup values until the next ingest."""
    from src.runtime_config import LiveQuerySettings

    rag = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=_settings("faiss"))
    rag.ingest_documents([PENGUINS, CAMELS, OTTERS])
    before = rag.search("where do penguins live", k=1)[0]["rrf_score"]

    live = LiveQuerySettings.from_settings(rag.settings)
    live.retrieval_rrf_k, live.retrieval_candidates_per_modality = 1, 2
    rag.apply_live_settings(live)

    assert (rag.hybrid_retriever.rrf_k, rag.hybrid_retriever.candidates_per_modality) == (1, 2)
    # Fused scores are sums of 1 / (rrf_k + rank): far larger with 1 than with 60.
    assert rag.search("where do penguins live", k=1)[0]["rrf_score"] > before * 10
