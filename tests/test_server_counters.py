"""Server-wide counters are for whoever may administer the server.

The cache and the metrics count what every account does. With the cache on, a
member who adds a guessed passage and reads the hit counter learns whether
someone else already has that passage. So with sign-in required only the admin
reads them, and the trace of one search describes that search only. An open
instance, where everyone may administer, stays open.
"""

from __future__ import annotations

import json
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, Iterator, Tuple

import pytest
import requests
from fastapi.testclient import TestClient

import src.providers.ollama as ollama
import src.providers.online_base as online_base
from src.api.app import create_app
from src.config import reset_settings_cache
from src.db.session import reset_engine
from src.observability import reset_metrics
from src.providers import ChatModelConfig
from src.providers.openai_compat import GroqProvider
from src.rag_pipeline import RAGPipeline
from tests.test_steps_api import _Says, _Wire

API = "/api/v1"
MADE_UP = "-".join(["made", "up"])
SERVER_COUNTERS = [
    "/cache/stats",
    "/metrics/snapshot",
    "/metrics/requests",
    "/metrics/cache",
    "/metrics/retrieval",
    "/metrics/ingestion",
    "/metrics/streams",
    "/metrics/models",
    "/metrics/indexes",
    "/metrics/prometheus",
]
SECRET = "Ann's salary is 123456 dollars per year."
OTHER = "Ann's salary is 222222 dollars per year."
CAMELS = "Camels live in deserts and store fat in their humps."
# What a cache counter is called, wherever it turns up.
COUNTER_NAMES = {"cache_stats", "hits", "misses", "sets", "deletes", "errors", "hit_ratio"}

Headers = Dict[str, str]


@contextmanager
def _server(root: Path, monkeypatch: pytest.MonkeyPatch, *, required: bool) -> Iterator[TestClient]:
    """A fresh server with the cache on, as the reviewer's script ran it."""
    root.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{root}/accounts.db")
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true" if required else "false")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(root))
    monkeypatch.setenv("RAG_CACHE__BACKEND", "memory")
    reset_settings_cache()
    reset_engine()
    reset_metrics()
    app = create_app(init_pipeline=False)
    try:
        with TestClient(app) as c:
            app.state.pipeline = RAGPipeline(index_dir=str(root / "idx"))
            yield c
    finally:
        reset_engine()
        reset_settings_cache()


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    with _server(tmp_path, monkeypatch, required=True) as c:
        yield c


def _signup(client: TestClient, email: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": "password1"})
    assert r.status_code == 201
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _people(client: TestClient) -> Tuple[Headers, Headers, Headers]:
    """The admin (first account) and two members."""
    return _signup(client, "admin@example.com"), _signup(client, "ann@example.com"), _signup(client, "bob@example.com")


def _add(client: TestClient, who: Headers, text: str, name: str) -> None:
    body = {"documents": [text], "metadatas": [{"document_name": name}], "reset": False}
    assert client.post(f"{API}/ingest/text", headers=who, json=body).status_code == 200


def _delete(client: TestClient, who: Headers, name: str) -> None:
    docs = client.get(f"{API}/documents", headers=who).json()["documents"]
    doc_id = next(d["doc_id"] for d in docs if d["document_name"] == name)
    assert client.delete(f"{API}/documents/{doc_id}", headers=who).status_code == 200


def _trace(client: TestClient, who: Headers, query: str) -> Dict[str, Any]:
    r = client.post(f"{API}/search", headers=who, json={"query": query, "k": 3, "return_trace": True})
    assert r.status_code == 200
    trace: Dict[str, Any] = r.json()["trace"]
    return trace


def _without(obj: Any, drop: Any) -> Any:
    """``obj`` with every key that ``drop(key)`` picks taken out, at any depth."""
    if isinstance(obj, dict):
        return {k: _without(v, drop) for k, v in obj.items() if not drop(k)}
    if isinstance(obj, list):
        return [_without(v, drop) for v in obj]
    return obj


def _keys(obj: Any) -> set:
    if isinstance(obj, dict):
        return set(obj) | set().union(*(_keys(v) for v in obj.values()))
    if isinstance(obj, list):
        return set().union(*(_keys(v) for v in obj))
    return set()


def _refusal(response: Any) -> Dict[str, Any]:
    return {k: v for k, v in response.json().items() if k != "request_id"}


# --------------------------------------------------------------------------- #
# Who may read them
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("path", SERVER_COUNTERS)
def test_members_are_refused_and_the_admin_is_not(client, path):
    admin, ann, _ = _people(client)
    admin_only = client.get(f"{API}/traces/recent", headers=ann)
    assert admin_only.status_code == 403

    r = client.get(API + path, headers=ann)
    assert r.status_code == 403, r.text
    assert _refusal(r) == _refusal(admin_only)  # the refusal every admin-only route gives
    assert client.get(API + path, headers=admin).status_code == 200
    assert client.get(API + path).status_code == 401


def test_the_list_covers_every_counter_route(client):
    """A counter route added later must be added to the list, so it is tested too."""
    published = {
        path[len(API):] for path, ops in client.app.openapi()["paths"].items()
        if "get" in ops and path.startswith((f"{API}/metrics/", f"{API}/cache/"))
    }
    assert published == set(SERVER_COUNTERS)


def test_an_open_instance_lets_everyone_read_them(tmp_path, monkeypatch):
    with _server(tmp_path, monkeypatch, required=False) as c:
        account = _signup(c, "ann@example.com")
        for path in SERVER_COUNTERS:
            assert c.get(API + path).status_code == 200, path
            assert c.get(API + path, headers=account).status_code == 200, path


# --------------------------------------------------------------------------- #
# Answers, and what went wrong with them
# --------------------------------------------------------------------------- #


class _LocalModel:
    """``requests``, as far as the local provider uses it: each reply is the lines it sends."""

    exceptions = requests.exceptions

    def __init__(self, *replies: Any):
        self.replies = list(replies)

    def post(self, url: str, **_: Any) -> SimpleNamespace:
        lines = [json.dumps(line).encode() for line in self.replies.pop(0)]
        return SimpleNamespace(raise_for_status=lambda: None, iter_lines=lambda: iter(lines))


def _count(rows: Any) -> Dict[Tuple[str, str], int]:
    return {tuple(value for name, value in row.items() if name != "value"): row["value"] for row in rows}


@pytest.mark.parametrize("streamed", [True, False], ids=["word by word", "whole"])
def test_answers_and_errors_are_counted_however_an_answer_is_sent(client, monkeypatch, streamed):
    admin, ann, bob = _people(client)
    _add(client, ann, CAMELS, "Camels")

    def asked(who: Headers, times: int) -> Tuple[Dict[Tuple[str, str], int], Dict[Tuple[str, str], int]]:
        reset_metrics()
        for _ in range(times):
            r = client.post(f"{API}/ask", headers=who, json={"query": "Where do camels live?", "stream": streamed})
            assert r.status_code == 200, r.text
        counted = client.get(f"{API}/metrics/models", headers=admin).json()
        return _count(counted["provider_chat_total"]), _count(counted["provider_errors_total"])

    monkeypatch.setattr(online_base, "requests", _Wire("In deserts [1].", requests.ConnectionError("no way through"), _Says("")))
    client.app.state.pipeline.llm = GroqProvider(ChatModelConfig(provider="groq", model="some-model"), api_key=MADE_UP)
    assert asked(ann, 3) == (
        {("groq", "success"): 1, ("groq", "failure"): 2},
        {("groq", "ProviderUnavailableError"): 1, ("groq", "NoAnswerError"): 1},
    )

    done = {"done": True, "done_reason": "stop"}
    monkeypatch.setattr(ollama, "requests", _LocalModel([{"response": "In deserts."}, done], [{"response": "In"}], [done]))
    client.app.state.pipeline.llm = ollama.OllamaProvider(ChatModelConfig())
    assert asked(ann, 3) == (
        {("ollama", "success"): 1, ("ollama", "failure"): 2},
        {("ollama", "ProviderUnavailableError"): 1, ("ollama", "NoAnswerError"): 1},
    )
    assert asked(bob, 1) == ({}, {})  # with nothing to read, no model is asked


@pytest.mark.parametrize("streamed", [True, False], ids=["word by word", "whole"])
def test_a_follow_up_that_could_not_be_restated_is_counted_as_an_error(client, monkeypatch, streamed):
    """The answer itself comes, so it is one of the answers; what went wrong before it is an error of the model."""
    admin, ann, _ = _people(client)
    _add(client, ann, CAMELS, "Camels")
    monkeypatch.setattr(online_base, "requests", _Wire(requests.ConnectionError("no way through"), "In deserts [1]."))
    client.app.state.pipeline.llm = GroqProvider(ChatModelConfig(provider="groq", model="some-model"), api_key=MADE_UP)
    reset_metrics()
    r = client.post(f"{API}/ask", headers=ann, json={
        "query": "And in winter?", "stream": streamed, "history": [{"question": "Where do camels live?", "answer": "In deserts."}],
    })
    assert r.status_code == 200 and "In deserts [1]." in r.text
    counted = client.get(f"{API}/metrics/models", headers=admin).json()
    assert _count(counted["provider_chat_total"]) == {("groq", "success"): 1}
    assert _count(counted["provider_errors_total"]) == {("groq", "ProviderUnavailableError"): 1}


# --------------------------------------------------------------------------- #
# One search, one trace
# --------------------------------------------------------------------------- #


def test_a_search_trace_holds_no_server_wide_counter(client):
    _, ann, bob = _people(client)
    _add(client, ann, SECRET, "Ann's payslip")
    _add(client, bob, CAMELS, "Bob's camels")

    first, again = _trace(client, bob, "camels"), _trace(client, bob, "camels")
    assert not _keys(first) & COUNTER_NAMES
    assert not _keys(again) & COUNTER_NAMES
    # What is about this search stays: the second one was answered from the cache.
    assert (first["from_cache"], again["from_cache"]) == (False, True)
    assert first["final_result_count"] == 1


# --------------------------------------------------------------------------- #
# The oracle the reviewer found
# --------------------------------------------------------------------------- #


def test_a_member_cannot_tell_whether_someone_else_has_a_passage(tmp_path, monkeypatch):
    """Bob guesses Ann's passage, adds it as a file of his own, deletes it again,
    and reads everything he may. What he sees must be the same whether Ann has
    that passage or not. Nor is there anything left to see: what is cached for
    one account is never read for another, so his guess is worked out afresh
    either way and even the server's own counters come out the same.
    """

    def world(name: str, anns_text: str) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        with _server(tmp_path / name, monkeypatch, required=True) as c:
            admin, ann, bob = _people(c)
            _add(c, ann, anns_text, "Ann's payslip")
            _add(c, bob, CAMELS, "Bob's camels")
            _add(c, bob, SECRET, "probe")
            _delete(c, bob, "probe")
            seen: Dict[str, Any] = {path: (r.status_code, _refusal(r) if r.status_code == 403 else r.text)
                                    for path in SERVER_COUNTERS for r in [c.get(API + path, headers=bob)]}
            # Timings are left out: they change from run to run whoever has what.
            seen["trace"] = _without(_trace(c, bob, "salary"), lambda key: "latency" in key)
            return seen, c.get(f"{API}/cache/stats", headers=admin).json()

    bob_when_held, admin_when_held = world("held", SECRET)
    bob_when_not, admin_when_not = world("not-held", OTHER)

    assert admin_when_held == admin_when_not | {"request_id": admin_when_held["request_id"]}
    assert admin_when_held["misses"] > 0  # the cache was on and in use
    assert bob_when_held == bob_when_not
    assert all(bob_when_held[path][0] == 403 for path in SERVER_COUNTERS)
