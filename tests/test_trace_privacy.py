"""The admin sees how other people's searches ran, never what they asked.

The dashboard lists recent searches with their timings. With sign-in required,
the admin reads their own searches in full; of anyone else's only counts and
timings: not the question, not a follow-up as it was restated (which can repeat
words of an earlier answer), not the other wordings or the imagined answer of
query expansion, and not the passages. Whose search it was is never sent. A
server without sign-in has one trusted user, who sees everything.
"""

from __future__ import annotations

import json
import re
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, Iterator, List, Tuple

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.config import reset_settings_cache
from src.db.session import reset_engine
from src.observability import reset_metrics
from src.providers.base import ProviderError
from src.query_expansion import HyDEExpander, MultiQueryExpander, QueryExpansionPipeline
from src.rag_pipeline import NO_FILTER, RAGPipeline
from src.retrieval_trace import RecordedTrace, RetrievalTrace

API = "/api/v1"
ANNS_FILE = "Ann's quince ledger"
ANNS_TEXT = "Ann sold forty jars of quince marmalade to the lighthouse keeper on Rottnest."
QUESTION = "How many jars of quince marmalade did Ann sell?"
EARLIER_ANSWER = "Ann sold forty jars to the lighthouse keeper [1]."
FOLLOW_UP = "And what did the zeppelin pilot pay?"
RESTATED = "What did the zeppelin pilot pay the lighthouse keeper for quince marmalade?"
VARIANTS = "Quokka tally of marmalade jars?\nHow much quince preserve went to the beacon warden?"
IMAGINED = "Imagined answer: Ann's quokka cooperative sold marmalade to the beacon."
# Every word of these is Ann's business, or the model's words about it.
ANNS_WORDS = {"ann", "quince", "marmalade", "lighthouse", "rottnest", "zeppelin", "pilot", "quokka", "beacon", "warden",
              "jars", "ledger", "imagined", "bad request"}

Headers = Dict[str, str]


class _Model:
    """Rewords, imagines an answer, restates follow-ups and answers, each with words of its own.

    Imagining an answer for the restated follow-up fails with an error that
    repeats the prompt, as some providers' errors do.
    """

    name, model, config = "scripted", "scripted", None

    def complete(self, prompt, context=None, max_tokens=512, temperature=0.7):
        if "alternative phrasings" in prompt:
            return VARIANTS
        if RESTATED in prompt:
            raise ProviderError(f"Bad request: {prompt}")
        return IMAGINED

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, **_):
        yield RESTATED if context is None else EARLIER_ANSWER

    def generate(self, prompt, context=None, max_tokens=512, temperature=0.7, **_):
        return "".join(self.stream_generate(prompt, context, max_tokens, temperature))


@contextmanager
def _server(root: Path, monkeypatch: pytest.MonkeyPatch, *, required: bool) -> Iterator[TestClient]:
    """A fresh server whose searches are reworded and imagined by ``_Model``."""
    root.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{root}/accounts.db")
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true" if required else "false")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(root))
    reset_settings_cache()
    reset_engine()
    reset_metrics()
    app = create_app(init_pipeline=False)
    try:
        with TestClient(app) as c:
            model = _Model()
            expansion = QueryExpansionPipeline([MultiQueryExpander(llm=model), HyDEExpander(llm=model)])
            pipeline = RAGPipeline(index_dir=str(root / "idx"), expansion_pipeline=expansion, enable_expansion=True)
            pipeline.llm = model
            app.state.pipeline = pipeline
            yield c
    finally:
        reset_engine()
        reset_settings_cache()


def _signup(client: TestClient, email: str) -> Tuple[Headers, str]:
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": "password1"})
    assert r.status_code == 201
    return {"Authorization": f"Bearer {r.json()['access_token']}"}, r.json()["user"]["id"]


def _add(client: TestClient, who: Headers, text: str, name: str) -> None:
    body = {"documents": [text], "metadatas": [{"document_name": name}], "reset": False}
    assert client.post(f"{API}/ingest/text", headers=who, json=body).status_code == 200


def _ask_a_question_and_a_follow_up(client: TestClient, who: Headers) -> None:
    """What a person does on the Ask page, and a search with its trace."""
    assert client.post(f"{API}/search", headers=who, json={"query": QUESTION, "k": 3, "return_trace": True}).status_code == 200
    first = client.post(f"{API}/ask", headers=who, json={"query": QUESTION, "k_docs": 3})
    assert first.status_code == 200 and first.json()["sources"]
    history = [{"question": QUESTION, "answer": EARLIER_ANSWER}]
    follow_up = client.post(f"{API}/ask", headers=who, json={"query": FOLLOW_UP, "k_docs": 3, "history": history})
    assert follow_up.json()["search_query"] == RESTATED
    streamed = client.post(f"{API}/ask", headers=who, json={"query": FOLLOW_UP, "k_docs": 3, "history": history, "stream": True})
    assert "event: done" in streamed.text


def _traces(client: TestClient, who: Headers) -> Tuple[str, List[Dict[str, Any]]]:
    r = client.get(f"{API}/traces/recent?limit=50", headers=who)
    assert r.status_code == 200, r.text
    return r.text, r.json()["traces"]


@pytest.fixture
def signed_in(tmp_path, monkeypatch):
    with _server(tmp_path, monkeypatch, required=True) as c:
        admin, admin_id = _signup(c, "admin@example.com")
        ann, ann_id = _signup(c, "ann@example.com")
        yield c, (admin, admin_id), (ann, ann_id)


def test_the_admin_reads_no_word_of_someone_elses_search(signed_in):
    c, (admin, admin_id), (ann, ann_id) = signed_in
    _add(c, ann, ANNS_TEXT, ANNS_FILE)
    _ask_a_question_and_a_follow_up(c, ann)

    raw, traces = _traces(c, admin)
    assert len(traces) == 4
    said = raw.lower()
    assert not [word for word in ANNS_WORDS if word in said]
    assert ann_id not in raw and admin_id not in raw  # whose search it was is never sent
    assert all(t["someone_else"] for t in traces)

    # What the admin needs to run the server is all there: how each search ran.
    for t in traces:
        assert t["total_latency_ms"] > 0 and t["expansion_latency_ms"] > 0
        assert t["final_result_count"] == 1 and t["fused_pool_size"] >= 1
        assert t["strategies_used"] and t["expanded_queries_count"] == 3
        assert {s["label"] for s in t["per_strategy"]} >= {"vector:original", "bm25:variant_1"}
        assert all(s["latency_ms"] >= 0 and s["candidate_count"] >= 0 for s in t["per_strategy"])
    # Imagining an answer to the restated follow-up failed: the admin sees that it did, not what it said.
    assert [t["expansion_errors_count"] for t in traces] == [0, 0, 1, 1]
    assert [t["hyde_documents_count"] for t in traces] == [1, 1, 0, 0]


def test_the_admin_reads_their_own_searches_in_full(signed_in):
    c, (admin, _), (ann, _) = signed_in
    _add(c, admin, ANNS_TEXT, ANNS_FILE)
    _ask_a_question_and_a_follow_up(c, admin)
    assert c.post(f"{API}/search", headers=ann, json={"query": QUESTION, "k": 3}).status_code == 200

    raw, traces = _traces(c, admin)
    *own, anns = traces
    assert [t["someone_else"] for t in traces] == [False, False, False, False, True]
    assert [t["original_query"] for t in own] == [QUESTION, QUESTION, RESTATED, RESTATED]
    assert VARIANTS.splitlines()[0] in own[0]["expanded_queries"]
    assert any(IMAGINED[:40] in s["source_query"] for s in own[0]["per_strategy"])
    assert own[2]["expansion_errors"] == ["hyde: ProviderError"]  # what kind it was: its text repeats the prompt
    assert "original_query" not in anns and "quince" not in json.dumps(anns)


def test_a_search_keeps_its_id_when_newer_ones_arrive(signed_in):
    """By its place in the list, an opened one would turn into another."""
    c, (admin, _), (ann, _) = signed_in
    _add(c, admin, ANNS_TEXT, ANNS_FILE)
    for who in (admin, ann, admin):
        assert c.post(f"{API}/search", headers=who, json={"query": QUESTION, "k": 3}).status_code == 200
    _, before = _traces(c, admin)
    assert c.post(f"{API}/search", headers=ann, json={"query": QUESTION, "k": 3}).status_code == 200
    _, after = _traces(c, admin)
    ids = [t["id"] for t in after]
    assert ids[:3] == [t["id"] for t in before] and len(set(ids)) == 4


def test_members_cannot_read_the_list_at_all(signed_in):
    c, (admin, _), (ann, _) = signed_in
    _add(c, ann, ANNS_TEXT, ANNS_FILE)
    _ask_a_question_and_a_follow_up(c, ann)
    assert c.get(f"{API}/traces/recent", headers=ann).status_code == 403
    assert c.get(f"{API}/traces/recent").status_code == 401


def test_a_search_made_without_an_account_is_nobodys_to_read(signed_in):
    """With sign-in required no route searches without an account, but code in
    the server can. A missing owner must hide the text, never show it to all."""
    c, (admin, _), _ = signed_in
    _add(c, admin, ANNS_TEXT, ANNS_FILE)
    c.app.state.pipeline.search(QUESTION, k=3, viewer=NO_FILTER)
    c.app.state.pipeline.search(QUESTION, k=3, viewer=None)

    raw, traces = _traces(c, admin)
    assert [t["someone_else"] for t in traces] == [True, True]
    assert "quince" not in raw.lower()

    nobodys = RecordedTrace(owner=None, trace=RetrievalTrace(original_query=QUESTION).to_dict())
    assert nobodys.seen_by(None, open_server=False)["someone_else"] is True
    assert "original_query" not in nobodys.seen_by(None, open_server=False)


def test_a_field_added_to_the_trace_later_stays_hidden():
    """What someone else's search shows is a list of what to keep."""
    entry = RecordedTrace(owner="ann", trace={**RetrievalTrace().to_dict(), "new_wording": QUESTION})
    assert "new_wording" not in entry.seen_by("admin", open_server=False)
    assert entry.seen_by("ann", open_server=False)["new_wording"] == QUESTION


def test_an_open_server_shows_everything(tmp_path, monkeypatch):
    with _server(tmp_path, monkeypatch, required=False) as c:
        anyone: Headers = {}
        ann, _ = _signup(c, "ann@example.com")
        _add(c, anyone, ANNS_TEXT, ANNS_FILE)
        assert c.post(f"{API}/search", json={"query": QUESTION, "k": 3}).status_code == 200
        assert c.post(f"{API}/search", headers=ann, json={"query": FOLLOW_UP, "k": 3}).status_code == 200

        for who in (anyone, ann):
            _, traces = _traces(c, who)
            assert [(t["original_query"], t["someone_else"]) for t in traces] == [(QUESTION, False), (FOLLOW_UP, False)]
            assert all(re.search("quokka", json.dumps(t), re.I) for t in traces)
