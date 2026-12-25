"""What one account adds stays out of everyone else's reach.

Not in their results, even when it arrives in the middle of their request, and
not in the totals the server reports to them.
"""

from __future__ import annotations

import json
import re

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.config import Settings, reset_settings_cache
from src.db.session import reset_engine
from src.rag_pipeline import NO_FILTER, RAGPipeline

API = "/api/v1"
TEA = "Bob likes green tea in the morning."
PAYSLIP = "Ann's salary is 123456 dollars per year."
PENGUINS = "Penguins live in Antarctica and eat fish."
CAMELS = "Camels live in deserts and store fat in their humps."
OTTERS = "Otters live in rivers and use stones as tools."
FOLLOW_UP = [{"question": "What does Bob drink?", "answer": "Green tea [1]."}]


def _names(results):
    return [r["document_name"] for r in results]


# --------------------------------------------------------------------------- #
# Over HTTP, with accounts
# --------------------------------------------------------------------------- #


def _start(temp_dir, monkeypatch, **env):
    for name, value in {
        "DATABASE_URL": f"sqlite:///{temp_dir}/accounts.db",
        "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48,
        "RAG_APP__PROJECT_ROOT": str(temp_dir),
        **env,
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_engine()
    return create_app(init_pipeline=False)


@pytest.fixture
def client(temp_dir, monkeypatch):
    app = _start(temp_dir, monkeypatch)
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


class _AddsAFileWhileRestating:
    """A chat model that is slow to restate a follow-up. Meanwhile someone else
    adds their first private file, which until then left nothing to filter."""

    name, model, config = "scripted", "scripted", None

    def __init__(self, add):
        self.add, self.added, self.contexts = add, False, []

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, **_):
        if context is None:  # restating the follow-up
            self.add()
            self.added = True
            yield "What is the salary per year?"
        else:
            self.contexts.append(list(context))
            yield "An answer."

    def generate(self, prompt, context=None, max_tokens=512, temperature=0.7, **_):
        return "".join(self.stream_generate(prompt, context, max_tokens, temperature))


# --------------------------------------------------------------------------- #
# Who may read what is decided when the search runs
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("stream", [False, True])
def test_a_file_added_while_a_follow_up_is_restated_stays_private(client, people, stream):
    _, ann, bob = people
    assert _add(client, bob, TEA, "Bob's tea").status_code == 200
    rag = client.app.state.pipeline

    def ann_adds_her_payslip():
        assert _add(client, ann, PAYSLIP, "Ann's payslip").status_code == 200

    rag.llm = _AddsAFileWhileRestating(ann_adds_her_payslip)
    body = {"query": "and the salary?", "k_docs": 5, "history": FOLLOW_UP, "stream": stream}
    reply = client.post(f"{API}/ask", headers=bob, json=body)

    assert reply.status_code == 200 and rag.llm.added  # her file really did arrive mid-request
    assert "123456" not in reply.text and "Ann's payslip" not in reply.text
    assert rag.llm.contexts == [[TEA]]
    if stream:
        first = reply.text.split("\n\n")[0].split("\n")
        assert first[0] == "event: sources"
        assert _names(json.loads(first[1].removeprefix("data: "))["sources"]) == ["Bob's tea"]
    else:
        assert _names(reply.json()["sources"]) == ["Bob's tea"]
    assert set(_library(client, ann)) == {"Ann's payslip"} and set(_library(client, bob)) == {"Bob's tea"}


def test_the_library_decides_who_may_read_what_when_it_searches(tmp_path):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([TEA], metadatas=[{"document_name": "Bob's tea"}], owner_id="bob")
    rag.llm = _AddsAFileWhileRestating(lambda: rag.ingest_documents(
        [PAYSLIP], metadatas=[{"document_name": "Ann's payslip"}], reset=False, owner_id="ann",
    ))

    answer = rag.ask("and the salary?", k_docs=5, history=[("What does Bob drink?", "Green tea.")], viewer="bob")
    assert rag.llm.added and answer["search_query"] == "What is the salary per year?"
    assert _names(answer["sources"]) == ["Bob's tea"]
    assert rag.llm.contexts == [[TEA]]


@pytest.mark.parametrize("viewer", ["bob", NO_FILTER], ids=["bob", "a server without accounts"])
@pytest.mark.parametrize("backend", ["chromadb", "faiss"])
def test_a_file_added_during_a_search_is_not_returned(tmp_path, backend, viewer):
    """A store on disk can take in new passages under a search that is already
    running: they belong to a library the search did not judge, so they stay out,
    of its steps too."""
    settings = Settings()
    settings.vector_store.backend = backend  # type: ignore[assignment]
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=settings)
    rag.ingest_documents([TEA], metadatas=[{"document_name": "Bob's tea"}], owner_id="bob")

    encode, added = rag.embedder.encode, []

    def ann_adds_her_payslip_first(texts, *args, input_type=None, **kwargs):
        if input_type == "query" and not added:
            added.append(True)
            rag.ingest_documents([PAYSLIP], metadatas=[{"document_name": "Ann's payslip"}], reset=False, owner_id="ann")
        return encode(texts, *args, input_type=input_type, **kwargs)

    rag.embedder.encode = ann_adds_her_payslip_first  # type: ignore[method-assign]
    steps = rag.new_steps("salary per year", 5)
    found = rag.search("salary per year", k=5, viewer=viewer, steps=steps)
    assert added and _names(found) == ["Bob's tea"]
    shown = steps.to_dict(timings=True)
    assert [passage["text"] for passage in shown["passages"].values()] == [TEA]
    assert "Ann's payslip" not in json.dumps(shown)
    assert _names(rag.search("salary per year", k=5, viewer="ann")) == ["Ann's payslip"]


def test_a_search_for_someone_reads_only_what_they_may_see(tmp_path):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([PENGUINS], metadatas=[{"document_name": "Shared penguins"}])
    rag.ingest_documents([CAMELS], metadatas=[{"document_name": "Ann's camels"}], reset=False, owner_id="ann")
    rag.ingest_documents([OTTERS], metadatas=[{"document_name": "Bob's otters"}], reset=False, owner_id="bob")
    ids = {d["document_name"]: d["doc_id"] for d in rag.documents("ann") + rag.documents("bob")}

    assert set(_names(rag.search("animals", k=5))) == {"Shared penguins", "Ann's camels", "Bob's otters"}  # no accounts
    assert set(_names(rag.search("animals", k=5, viewer="ann"))) == {"Shared penguins", "Ann's camels"}
    assert _names(rag.search("animals", k=5, viewer=None)) == ["Shared penguins"]  # not logged in
    assert _names(rag.search("animals", k=5, viewer="carol")) == ["Shared penguins"]

    # Narrowing to some files can never widen what someone may read.
    assert _names(rag.search("animals", k=5, viewer="ann", document_ids=[ids["Ann's camels"]])) == ["Ann's camels"]
    assert rag.search("animals", k=5, viewer="ann", document_ids=[ids["Bob's otters"]]) == []
    assert rag.search("animals", k=5, viewer="ann", document_ids=[]) == []

    rag.reset_index()
    assert rag.search("animals", k=5, viewer="ann") == []  # nothing to read is no error
    with pytest.raises(ValueError, match="No documents ingested"):
        rag.search("animals", k=5)


def test_nothing_works_out_who_may_read_what_ahead_of_the_search():
    import src.api.dependencies as dependencies

    assert not hasattr(dependencies, "search_scope")


# --------------------------------------------------------------------------- #
# Totals
# --------------------------------------------------------------------------- #


def _status(client, who):
    return client.get(f"{API}/status", headers=who).json()


def test_members_see_totals_of_only_what_they_can_read(client, people):
    admin, ann, bob = people
    added = _add(client, ann, PAYSLIP, "Ann's payslip").json()
    assert added["documents_ingested"] == 1 and added["corpus_fingerprint"] is None

    seen = _status(client, bob)
    assert (seen["documents_ingested"], seen["chunks_indexed"], seen["corpus_fingerprint"]) == (0, 0, None)
    assert client.get(f"{API}/documents", headers=bob).json()["corpus_fingerprint"] is None

    _add(client, bob, TEA, "Bob's tea")
    _add(client, admin, PENGUINS, "Handbook", share=True)
    seen = _status(client, bob)
    assert (seen["documents_ingested"], seen["chunks_indexed"], seen["corpus_fingerprint"]) == (2, 2, None)
    assert seen["library_problem"] is None

    # The admin pages show the whole server.
    whole = _status(client, admin)
    assert (whole["documents_ingested"], whole["chunks_indexed"]) == (3, 3) and whole["corpus_fingerprint"]
    assert client.get(f"{API}/documents", headers=admin).json()["corpus_fingerprint"] == whole["corpus_fingerprint"]
    assert _add(client, admin, OTTERS, "Admin's otters").json()["corpus_fingerprint"]


def test_a_full_server_does_not_say_how_much_it_holds(temp_dir, monkeypatch):
    app = _start(temp_dir, monkeypatch, RAG_INGESTION__MAX_CHUNKS="3", RAG_INGESTION__MAX_CHUNKS_PER_USER="2")
    try:
        with TestClient(app) as c:
            app.state.pipeline = RAGPipeline(index_dir=str(temp_dir / "idx"))
            _, ann, bob = _signup(c, "admin@example.com"), _signup(c, "ann@example.com"), _signup(c, "bob@example.com")
            assert _add(c, ann, PENGUINS, "One").status_code == 200
            assert _add(c, ann, CAMELS, "Two").status_code == 200
            assert _add(c, bob, OTTERS, "Three").status_code == 200

            # What it would add, how long a passage is, and the account's own room and limit: no count
            # of what everyone has stored, nor which of the two is full.
            for refused, room in (_add(c, bob, TEA, "Four"), ["1"]), (_add(c, ann, OTTERS, "Three"), []):
                message = refused.json()["message"]
                assert refused.status_code == 400 and "each account can hold 2 passages" in message
                assert re.findall(r"\d+", message) == ["1", "500", *room, "2"] and not re.search("chunk|index", message)
                assert message.endswith("or fewer while the server is full. None of it was added. Add a smaller part of the text, or delete a file first.")
    finally:
        reset_engine()
        reset_settings_cache()


# --------------------------------------------------------------------------- #
# The optional cache: what is kept for one account is never read for another
# --------------------------------------------------------------------------- #


def _cached_pipeline(tmp_path) -> RAGPipeline:
    settings = Settings()
    settings.cache.backend = "memory"  # type: ignore[assignment]
    return RAGPipeline(index_dir=str(tmp_path / "idx"), settings=settings)


def test_a_passage_someone_else_already_added_is_worked_out_afresh(tmp_path):
    """Otherwise a cache hit, or just a faster answer, would tell Bob that
    someone already holds the passage he guessed."""
    rag = _cached_pipeline(tmp_path)
    rag.ingest_documents([PENGUINS], reset=False, owner_id="ann")
    before = rag.cache.stats.snapshot()

    rag.ingest_documents([PENGUINS], reset=False, owner_id="bob")  # the same words, his own file
    after_bob = rag.cache.stats.snapshot()
    assert after_bob["hits"] == before["hits"] and after_bob["misses"] > before["misses"]

    # His own work is still remembered for him.
    rag.delete_documents([d["doc_id"] for d in rag.documents("bob") if d["owner_id"] == "bob"])
    rag.ingest_documents([PENGUINS], reset=False, owner_id="bob")
    assert rag.cache.stats.snapshot()["hits"] > after_bob["hits"]


def test_a_search_someone_else_already_ran_is_not_answered_from_their_cache(tmp_path):
    """Two people who can read the same files must not learn, from an answer
    that came out of the cache, that the other asked the same thing."""
    rag = _cached_pipeline(tmp_path)
    rag.ingest_documents([PENGUINS, CAMELS], reset=False)  # shared with everyone

    def from_cache(viewer):
        return rag.search("where do penguins live", k=1, return_trace=True, viewer=viewer)[1].from_cache

    assert [from_cache("ann"), from_cache("ann")] == [False, True]
    assert from_cache("bob") is False  # the same question, the same files: still his own search
    assert from_cache("bob") is True
    assert from_cache(None) is False  # nor for someone not signed in
