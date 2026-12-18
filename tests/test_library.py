"""A library people can rely on.

It survives a restart, a single file can be removed, and what someone adds
stays theirs unless the admin shares it with everyone.
"""

from __future__ import annotations

import json
import re

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.config import PROJECT_ROOT, Settings, reset_settings_cache
from src.db.session import reset_engine, resolve_database_url
from src.identity import compute_doc_id
from src.providers import reset_secret_store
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
    monkeypatch.setenv("VFR_APP__PROJECT_ROOT", str(tmp_path / "project"))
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
    monkeypatch.setenv("VFR_AUTH__REQUIRED", "true")
    monkeypatch.setenv("VFR_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("VFR_APP__PROJECT_ROOT", str(temp_dir))
    monkeypatch.setenv("VFR_INGESTION__MAX_CHUNKS_PER_USER", "2")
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
    assert _add(client, admin, OTTERS, "Handbook", share=True).status_code == 200

    assert set(_library(client, ann)) == {"Ann's penguins", "Handbook"}
    assert set(_library(client, bob)) == {"Bob's camels", "Handbook"}
    assert set(_library(client, admin)) == {"Handbook"}  # the admin cannot read private files either
    assert client.get(f"{API}/documents", headers=ann).json()["total_chunks"] == 2

    # Search and answers only ever read what the asker may see.
    assert set(_names(_search(client, ann, "which animal stores fat in humps"))) == {"Ann's penguins", "Handbook"}
    assert set(_names(_search(client, bob, "penguins Antarctica fish"))) == {"Bob's camels", "Handbook"}
    streamed = client.post(f"{API}/ask", headers=bob, json={"query": "penguins", "stream": True, "k_docs": 5}).text
    assert "Bob's camels" in streamed and "Ann's penguins" not in streamed and "Antarctica" not in streamed

    # Naming someone else's file gets nothing, exactly like an id that does not exist.
    anns = _library(client, ann)["Ann's penguins"]["doc_id"]
    assert _search(client, bob, "penguins", document_ids=[anns]) == []
    assert _search(client, bob, "penguins", document_ids=["doc_0000000000000000"]) == []
    assert _names(_search(client, ann, "penguins", document_ids=[anns])) == ["Ann's penguins"]


def test_only_the_admin_shares_with_everyone(client, people):
    admin, ann, _ = people
    refused = _add(client, ann, PENGUINS, "For everyone", share=True)
    assert (refused.status_code, refused.json()["code"]) == (403, "forbidden")
    upload = client.post(
        f"{API}/ingest/files", headers=ann, files={"files": ("a.txt", PENGUINS.encode())},
        data={"reset": "false", "share": "true"},
    )
    assert upload.status_code == 403
    assert _library(client, admin) == {}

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


def test_people_delete_their_own_files_and_the_admin_the_shared_ones(client, people):
    admin, ann, bob = people
    _add(client, ann, PENGUINS, "Ann's penguins")
    _add(client, admin, OTTERS, "Handbook", share=True)
    anns, shared = (_library(client, ann)[name] for name in ("Ann's penguins", "Handbook"))
    assert (anns["shared"], anns["can_delete"], shared["shared"], shared["can_delete"]) == (False, True, True, False)
    assert _library(client, admin)["Handbook"]["can_delete"] is True

    def delete(who, doc):
        return client.delete(f"{API}/documents/{doc['doc_id']}", headers=who)

    assert delete(bob, anns).status_code == 404  # cannot even tell that it exists
    assert delete(admin, anns).status_code == 404
    assert delete(ann, shared).status_code == 403
    assert client.delete(f"{API}/documents/doc_0000000000000000", headers=ann).status_code == 404
    assert set(_library(client, ann)) == {"Ann's penguins", "Handbook"}

    first = delete(ann, anns)
    assert (first.status_code, first.json()["deleted"], first.json()["chunks_removed"]) == (200, True, 1)
    assert delete(ann, anns).status_code == 404  # already gone
    assert set(_library(client, ann)) == {"Handbook"}
    assert delete(admin, shared).json()["chunks_removed"] == 1
    assert _library(client, ann) == {} and _search(client, ann, "otters") == []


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
    assert (answer["answer"], answer["sources"]) == ("No documents have been ingested yet.", [])
    streamed = client.post(f"{API}/ask", headers=bob, json={"query": "penguins", "stream": True}).text
    assert "No documents ingested" in streamed and "Antarctica" not in streamed


def test_replacing_the_library_stays_with_the_admin_and_clears_everything(client, people):
    admin, ann, _ = people
    _add(client, ann, PENGUINS, "Ann's penguins")
    assert _add(client, ann, CAMELS, "Mine", reset=True).status_code == 403
    assert _add(client, admin, OTTERS, "Fresh start", reset=True).status_code == 200
    assert _library(client, ann) == {} and set(_library(client, admin)) == {"Fresh start"}


# --------------------------------------------------------------------------- #
# Without required logins (an open local instance)
# --------------------------------------------------------------------------- #


def test_an_open_instance_shares_what_is_added_without_a_login(temp_dir, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{temp_dir}/accounts.db")
    monkeypatch.setenv("VFR_APP__PROJECT_ROOT", str(temp_dir))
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
        "VFR_STORAGE": "database",
        "VFR_EMBEDDER__ENGINE": "onnx",
        "VFR_AUTH__REQUIRED": "true",
        "VFR_AUTH__JWT_SECRET": "t" * 48,
        "VFR_SECRET_KEY": "0" * 43 + "=",
        "VFR_APP__PROJECT_ROOT": str(tmp_path / "read-only"),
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
    _add(one, admin, OTTERS, "Handbook", share=True)

    two = hosted()  # another instance, or the same one after a cold start
    assert set(_library(two, ann)) == {"Ann's penguins", "Handbook"}
    assert set(_names(_search(two, bob, "penguins Antarctica"))) == {"Bob's camels", "Handbook"}

    anns = _library(two, ann)["Ann's penguins"]["doc_id"]
    gone = two.delete(f"{API}/documents/{anns}", headers=ann)
    assert gone.json()["chunks_removed"] == 1
    assert set(_library(one, ann)) == {"Handbook"}  # the first instance notices
    assert set(_names(_search(one, ann, "penguins"))) == {"Handbook"}
    assert one.get(f"{API}/status", headers=admin).json()["documents_ingested"] == 2


# --------------------------------------------------------------------------- #
# Follow-up questions
# --------------------------------------------------------------------------- #


class _Scripted:
    """A chat model that says what it is told to and remembers what it was asked."""

    name, model, config = "scripted", "scripted", None

    def __init__(self, *replies):
        self.replies, self.prompts = list(replies), []

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7):
        self.prompts.append((prompt, context))
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        yield from re.findall(r"\S+\s*", reply)  # word by word, spaces kept

    def generate(self, prompt, context=None, max_tokens=512, temperature=0.7):
        return "".join(self.stream_generate(prompt, context, max_tokens, temperature))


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
    assert "Where do penguins live?" in rewrite and rewrite.endswith("Last question: And what do they eat?\nRewritten question:")
    assert no_context is None and passages == [PENGUINS]
    assert question.startswith("The conversation so far:") and question.endswith("follow-up question: And what do they eat?")
    # The old answer's "[1]" pointed at passages this turn no longer has.
    assert "Answer: In Antarctica." in rewrite and "Answer: In Antarctica." in question and "[1]" not in question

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

            # A first question is searched for as it is, with no extra model call.
            rag.llm = _Scripted("Fish [1].")
            assert c.post(f"{API}/ask", json={"query": "What do penguins eat?", "k_docs": 1}).json()["search_query"] == "What do penguins eat?"
            assert c.post(f"{API}/ask", json={**body, "history": [{"question": "x", "answer": "y"}] * 13}).status_code == 422
    finally:
        reset_engine()
        reset_settings_cache()
