"""Members are not sent precise server timings.

A search takes longer on a larger library, so exact times would help a member
work out how much other people have stored. With sign-in required a member's
answer says how long it took only to the next 50 ms, and the trace of their own
search has no timings. The admin, and everyone on a server without sign-in,
get them exactly. No response carries the server's time in a header.
"""

from __future__ import annotations

import json
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, Iterator, List

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.config import reset_settings_cache
from src.db.session import reset_engine
from src.observability import reset_metrics
from src.rag_pipeline import RAGPipeline

API = "/api/v1"
TEXT = "Camels live in deserts and store fat in their humps."
QUESTION = "Where do camels live?"

Headers = Dict[str, str]


class _Model:
    name, model, config = "scripted", "scripted", None

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7):
        yield "In deserts [1]."

    def generate(self, prompt, context=None, max_tokens=512, temperature=0.7):
        return "".join(self.stream_generate(prompt, context))


@contextmanager
def _server(root: Path, monkeypatch: pytest.MonkeyPatch, *, required: bool) -> Iterator[TestClient]:
    root.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{root}/accounts.db")
    monkeypatch.setenv("VFR_AUTH__REQUIRED", "true" if required else "false")
    monkeypatch.setenv("VFR_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("VFR_APP__PROJECT_ROOT", str(root))
    reset_settings_cache()
    reset_engine()
    reset_metrics()
    app = create_app(init_pipeline=False)
    try:
        with TestClient(app) as c:
            pipeline = RAGPipeline(index_dir=str(root / "idx"))
            pipeline.llm = _Model()
            app.state.pipeline = pipeline
            yield c
    finally:
        reset_engine()
        reset_settings_cache()


def _signup(client: TestClient, email: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": "password1"})
    assert r.status_code == 201
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _timings(client: TestClient, who: Headers) -> List[Dict[str, Any]]:
    """The metrics of an answer, as JSON and as the stream's last event, after one of each."""
    assert client.post(f"{API}/ingest/text", headers=who, json={"documents": [TEXT], "reset": False}).status_code == 200
    answer = client.post(f"{API}/ask", headers=who, json={"query": QUESTION, "k_docs": 3})
    assert answer.status_code == 200
    streamed = client.post(f"{API}/ask", headers=who, json={"query": QUESTION, "k_docs": 3, "stream": True})
    done = streamed.text.split("event: done\ndata: ")[1].split("\n")[0]
    return [answer.json()["metrics"], json.loads(done)["metrics"]]


def _times(metrics: List[Dict[str, Any]]) -> List[float]:
    found = [v for m in metrics for k, v in m.items() if k.endswith("_ms")]
    assert len(found) == 6
    return found


def _trace(client: TestClient, who: Headers) -> Dict[str, Any]:
    r = client.post(f"{API}/search", headers=who, json={"query": QUESTION, "k": 3, "return_trace": True})
    assert r.status_code == 200
    assert not [h for h in r.headers if "time" in h.lower() or "timing" in h.lower()]
    trace: Dict[str, Any] = r.json()["trace"]
    return trace


def _has_timings(value: Any) -> bool:
    if isinstance(value, dict):
        return any(k.endswith("_ms") or _has_timings(v) for k, v in value.items())
    if isinstance(value, list):
        return any(_has_timings(v) for v in value)
    return False


def test_a_member_gets_times_to_the_next_50_ms_and_a_trace_without_them(tmp_path, monkeypatch):
    with _server(tmp_path, monkeypatch, required=True) as c:
        _signup(c, "admin@example.com")
        ann = _signup(c, "ann@example.com")

        metrics = _timings(c, ann)
        assert all(t % 50 == 0 for t in _times(metrics))
        assert metrics[0]["total_time_ms"] >= 50  # rounded up: it took some time, so never "0 ms"
        assert metrics[0]["num_context_docs"] == metrics[1]["num_context_docs"] == 1

        trace = _trace(c, ann)
        assert not _has_timings(trace)
        assert trace["original_query"] == QUESTION and trace["final_result_count"] == 1


def test_the_admin_gets_them_exactly(tmp_path, monkeypatch):
    with _server(tmp_path, monkeypatch, required=True) as c:
        admin = _signup(c, "admin@example.com")
        assert any(t % 50 for t in _times(_timings(c, admin)))
        assert _trace(c, admin)["total_latency_ms"] > 0


def test_everyone_gets_them_exactly_on_an_open_server(tmp_path, monkeypatch):
    with _server(tmp_path, monkeypatch, required=False) as c:
        for who in ({}, _signup(c, "ann@example.com")):
            assert any(t % 50 for t in _times(_timings(c, who)))
            assert _trace(c, who)["total_latency_ms"] > 0
