"""Measuring with the real parts: files over the API, pipelines of one's own, the real search with the real vectors, and the real desk
with the hosted site's bounds. Only the chat model behind the desk is a stand-in, and the clock is the test's.

It runs once the packages ``texts``, ``run`` and ``desk`` are there. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import json
from collections import Counter
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any, Dict, Iterator, List

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import select

from src.api import ratelimit
from src.api.app import create_app
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.models import SavedTestRun
from src.db.session import reset_engine, session_scope
from src.evaluation import going, runs
from src.pipelines import registry
from src.pipelines.contracts import Rephrased, ink
from src.providers import reset_secret_store
from tests.evaluation_run_parts import Clock, Person, asks, by_the_rules
from tests.pipelines.standins import put_in_place

PARTS = (registry.SEGMENTS_OF, registry.SEARCH, registry.FOR_MEASURING, registry.CUT_UP, registry.VECTORISE)
pytestmark = [
    pytest.mark.skipif(any(part.if_there() is None for part in PARTS), reason="the other packages are not there yet"),
    pytest.mark.skipif(not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first"),
]

LEASE = """# The lease

It begins on 1 March 2024 and runs for two years. Either side can end it with three months' notice, in writing.

## Rent

The rent is 900 euros. It is due on the first day of each month and goes to the account named below.

## Animals

Cats are allowed. Dogs need the consent of Maria Keller, who may not refuse it without a reason.

## Repairs

Small repairs up to 100 euros are paid by the tenant. All others are for the landlord to pay.
"""
QUESTIONS = [
    ("How much is the rent?", "The rent is 900 euros."), ("Are cats allowed?", "Cats are allowed."),
    ("When does the lease begin?", "It begins on 1 March 2024 and runs for two years."),
    ("Who pays for small repairs?", "Small repairs up to 100 euros are paid by the tenant."),
    ("What do dogs need?", "Dogs need the consent of Maria Keller"), ("When is the rent due?", "It is due on the first day of each month"),
]
METRICS = ["hit", "recall", "within_a_prompt", "mrr", "faithfulness", "answer_correctness", "context_recall", "answer_relevancy", "tokens"]


class Model:
    """The chat model behind the desk: it answers with the first sentences of the first passage, and judges by rules."""

    name, model, config, trouble, allowed = "scripted", "scripted-1", None, None, None
    base_url = DEFAULT_BASE_URL = "https://scripted.example"
    capabilities = SimpleNamespace(label="Scripted")

    def __init__(self) -> None:
        self.asked: List[Any] = []

    def reply(self, system: str, user: str, *, form: Any = None, max_tokens: int = 512, temperature: float = 0.2, note: Any = None) -> str:
        self.asked.append(("judging" if form else "answer", user))
        said = json.dumps(by_the_rules(user)) if form else user.split("[1] ")[1].split("\n\n[2] ")[0].split("\n\n===")[0].replace("#", "").strip() + " [1]"
        if note is not None:
            note.messages, note.model, note.tokens = [{"role": "user", "content": user}], self.model, {"prompt": len(user) // 4, "answer": len(said) // 4}
        return said


@pytest.fixture
def site(tmp_path, monkeypatch, database_url) -> Iterator[SimpleNamespace]:
    for name, value in {
        "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_SECRET_KEY": Fernet.generate_key().decode(), "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"),
        "RAG_PIPELINES__ENABLED": "true", "RAG_CHAT_BUDGET__CALLS_PER_DAY": "100", "RAG_CHAT_BUDGET__TOKENS_PER_DAY": "200000",
        "RAG_CHAT_BUDGET__CALLS_PER_MINUTE": "10", "RAG_CHAT_BUDGET__TOKENS_PER_MINUTE": "8000",
        "RAG_CHAT_BUDGET__QUESTIONS_PER_ACCOUNT_PER_DAY": "30", "RAG_CHAT_BUDGET__MEASURING_PER_ACCOUNT_PER_DAY": "10",
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_secret_store()
    reset_engine()
    from src import chat_desk, spent

    clock = Clock()
    monkeypatch.setattr(runs, "now", lambda: int(clock.at))
    monkeypatch.setattr(going, "_clock", lambda: clock.at)
    monkeypatch.setattr(ratelimit, "_now", lambda: int(clock.at))
    monkeypatch.setattr(chat_desk, "_now", lambda: clock.at)
    monkeypatch.setattr(spent, "_today", lambda: datetime.fromtimestamp(clock.at, timezone.utc).date())
    with TestClient(create_app()) as client:
        model = client.app.state.pipeline.llm = Model()  # type: ignore[attr-defined]
        Person(client, "admin")
        yield SimpleNamespace(client=client, clock=clock, model=model, ann=Person(client, "ann"), bob=Person(client, "bob"))
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _add(who: Person, name: str, text: str) -> str:
    r = who.client.post("/api/v1/ingest/files", headers=who.headers, files=[("files", (name, text.encode()))])
    assert r.status_code == 200, r.text
    documents = who.client.get("/api/v1/documents", headers=who.headers).json()["documents"]
    return next(document["doc_id"] for document in documents if document["document_name"] == name)


def _build(who: Person, pipeline: Dict[str, Any]) -> str:
    r = who.client.post("/api/v1/pipelines", headers=who.headers, json={"name": "Small", "pipeline": pipeline})
    assert r.status_code == 201, r.text
    id_ = r.json()["entry"]["id"]
    for _ in range(50):
        if who.client.post(f"/api/v1/pipelines/{id_}/make", headers=who.headers).json()["state"] == "ready":
            return id_
    raise AssertionError("its passages are never ready")


def _measure(site: SimpleNamespace, who: Person, run: str) -> List[int]:
    """To the end, waiting as long as the run says each time. The waits."""
    waits = []
    for _ in range(60):
        went = who.go(run)
        if went["entry"]["state"] == "done":
            return waits
        assert went["wait_s"] > 0 and went["why"], went
        waits.append(went["wait_s"])
        site.clock.passes(went["wait_s"])
    raise AssertionError("it does not come to an end")


def test_the_whole_way_with_the_bounds_of_the_hosted_site(site):
    ann, bob = site.ann, site.bob
    lease = _add(ann, "lease.md", LEASE)
    test_set = ann.make_set(*(asks(question, right, (lease, right), id=f"q{n}") for n, (question, right) in enumerate(QUESTIONS)))
    small = _build(ann, {"cutting": {"by": "sentences", "size": 200, "overlap": 0}})
    body = {"test_set": test_set, "metrics": METRICS, "judged": 6}

    told = ann.told("POST", "/runs/check", body)
    assert (told["calls"], told["calls_left"], told["days"]) == (12, 10, 2) and told["why"]
    as_the_site_does_it = ann.told("POST", "/runs", body)["id"]
    waits = _measure(site, ann, as_the_site_does_it)
    assert max(waits) > 3600 and sum(wait > 60 for wait in waits) == 1  # once for the day, and else for the minute
    assert Counter(what for what, _ in site.model.asked) == {"answer": 6, "judging": 6}
    assert len(set(site.model.asked)) == 12  # nothing twice

    whole = ann.told("GET", f"/runs/{as_the_site_does_it}")
    assert [result["question_id"] for result in whole["results"]] == [f"q{n}" for n in range(6)]
    assert all(result["verdict"] and result["scores"]["hit"] is not None for result in whole["results"])
    assert whole["entry"]["averages"]["hit"] == 1 and 0 < whole["entry"]["averages"]["answer_relevancy"] <= 1.000001
    for result in whole["results"]:
        for passage in result["found"]:  # the words that are shown are those of the passage
            text = whole["texts"][f"{passage['doc_id']}:{passage['start']}:{passage['end']}"]["text"]
            assert ink(LEASE)[passage["start"]:passage["end"]] == ink(text)

    site.clock.passes(24 * 3600)
    in_small_passages = ann.told("POST", "/runs", {**body, "pipeline": small, "judged": 2})["id"]
    _measure(site, ann, in_small_passages)
    compared = ann.told("GET", f"/compare?a={as_the_site_does_it}&b={in_small_passages}")
    assert compared["questions"] == 6 and {metric["id"] for metric in compared["metrics"]} == set(METRICS)

    his = bob.make_set(asks("How much is the rent?"))
    for method, path, sent in (
        ("GET", f"/runs/{in_small_passages}", None), ("POST", f"/runs/{in_small_passages}/go", None), ("DELETE", f"/runs/{in_small_passages}", None),
        ("POST", "/runs", {**body, "test_set": his, "pipeline": small}), ("POST", "/runs", body),
        ("POST", f"/test-sets/{his}/suggest", {"doc_ids": [lease]}),
    ):
        assert bob.ask(method, path, sent).status_code == 404, path
    _measure(site, bob, bob.begin(his, ["time_to_find"]))

    ann.told("DELETE", f"/test-sets/{test_set}")
    assert ann.told("GET", "/runs")["runs"] == []
    with session_scope() as db:
        assert set(db.scalars(select(SavedTestRun.user_id))) == {bob.id}


def test_questions_are_suggested_from_the_real_files(site):
    lease = _add(site.ann, "lease.md", LEASE)

    def reply(system: str, user: str, *, form: Any = None, max_tokens: int = 512, temperature: float = 0.2, note: Any = None) -> str:
        note.messages, note.model, note.tokens = [{"role": "user", "content": user}], "scripted-1", {"prompt": 500, "answer": 100}
        return json.dumps({"questions": [
            {"passage": 1, "question": "How much is the rent?", "answer": "900 euros.", "quote": "The rent is 900 euros."},
            {"passage": 1, "question": "How high is the deposit?", "answer": "Two months.", "quote": "The deposit is two months' rent."},
        ]})

    site.model.reply = reply
    [question] = site.ann.told("POST", f"/test-sets/{site.ann.make_set()}/suggest", {})["questions"]
    [mark] = question["marks"]
    assert (mark["doc_id"], ink(LEASE)[mark["start"]:mark["end"]]) == (lease, ink("The rent is 900 euros."))


def test_a_search_that_finds_no_call_is_measured_later_and_not_without_its_other_words(site, monkeypatch):
    """The pipeline has every question reworded: eleven calls, of which four fit into a minute and ten into a day. In Ask the real
    search goes on without a reply. A run waits for it."""
    lease = _add(site.ann, "lease.md", LEASE)

    def rephrase(question: str, said: Any, desk: Any) -> Rephrased:
        return Rephrased(wordings=(desk.ask("question", "Say it in other words.", question, max_tokens=50).text,))

    put_in_place(monkeypatch, "src.pipelines.question.rephrase:rephrase", rephrase)
    questions = [asks(f"How much is the rent, for the {n}. time?", None, (lease, "The rent is 900 euros."), id=f"q{n}") for n in range(11)]
    reworded = _build(site.ann, {"question": {"wordings": 1}})
    body = {"test_set": site.ann.make_set(*questions), "metrics": ["hit"], "pipeline": reworded}
    assert site.ann.told("POST", "/runs/check", body)["calls"] == 11
    monkeypatch.setattr(Model, "reply", _rewording)
    run = site.ann.told("POST", "/runs", body)["id"]
    waits = _measure(site, site.ann, run)
    assert len(waits) == 3 and max(waits) > 3600  # for two minutes and for the day
    assert len(site.model.asked) == len(set(site.model.asked)) == 11
    assert all(result["read"] == 20 for result in site.ann.told("GET", f"/runs/{run}")["results"])  # none went without


def _rewording(self: Model, system: str, user: str, *, form: Any = None, max_tokens: int = 512, temperature: float = 0.2, note: Any = None) -> str:
    self.asked.append(("question", user))
    note.messages, note.model, note.tokens = [{"role": "user", "content": user}], self.model, {"prompt": 20, "answer": 10}
    return "What does the flat cost each month?"
