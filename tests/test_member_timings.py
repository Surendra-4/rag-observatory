"""Members are not sent precise server timings.

A search takes longer on a larger library, so exact times would help a member
work out how much other people have stored. With sign-in required a member's
answer says how long it took only to the next 50 ms, and the trace and the steps
of their own search have no timings. The admin, and everyone on a server without
sign-in, get them exactly. No response carries the server's time in a header.
"""

from __future__ import annotations

import json
import time
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, Iterator, List

import pytest
from fastapi.testclient import TestClient

import src.hybrid_retriever as hybrid_retriever
import src.rag_pipeline as rag_pipeline
from src.api.app import create_app
from src.bm25_retriever import BM25Retriever
from src.config import reset_settings_cache
from src.db.session import reset_engine
from src.hybrid_retriever import HybridRetriever
from src.observability import reset_metrics
from src.query_expansion import ExpansionResult, QueryExpansionPipeline
from src.rag_pipeline import RAGPipeline

API = "/api/v1"
TEXT = "Camels live in deserts and store fat in their humps."
QUESTION = "Where do camels live?"

Headers = Dict[str, str]


class _Model:
    name, model, config = "scripted", "scripted", None
    capabilities = SimpleNamespace(label="Scripted")

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, history=(), note=None):
        if note is not None:
            note.messages = [{"role": "user", "content": prompt}]
            yield ""
        yield "In deserts [1]."

    def generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, history=(), note=None):
        return "".join(self.stream_generate(prompt, context, note=note))


class _Rewords:
    name = "multi_query"

    def expand(self, query):
        return ExpansionResult(strategy=self.name, queries=("the home of the camel",), hyde_documents=("Camels live in sand.",))


class _Reranker:
    def rerank(self, query, candidates, top_n=None):
        return [{**candidate, "rerank_score": 1.0} for candidate in candidates][:top_n]


@contextmanager
def _server(root: Path, monkeypatch: pytest.MonkeyPatch, *, required: bool) -> Iterator[TestClient]:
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


def _steps(client: TestClient, who: Headers, **told: Any) -> List[Dict[str, Any]]:
    """Every step of a search, of an answer and of a streamed answer. The chat model is ``told`` more."""
    asked = {"query": QUESTION, "return_steps": True}
    search, answer, streamed = (
        client.post(f"{API}{path}", headers=who, json={**asked, **more})
        for path, more in (("/search", {}), ("/ask", told), ("/ask", {"stream": True, **told}))
    )
    parts = [json.loads(event.split("\n")[0])["steps"] for event in streamed.text.split("event: steps\ndata: ")[1:]]
    return [search.json()["steps"], answer.json()["steps"], {step: did for part in parts for step, did in part.items()}]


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


def test_a_member_gets_the_steps_without_any_timing_and_is_told_so(tmp_path, monkeypatch):
    with _server(tmp_path, monkeypatch, required=True) as c:
        _signup(c, "admin@example.com")
        ann = _signup(c, "ann@example.com")
        _timings(c, ann)  # adds her file
        for steps in _steps(c, ann):
            assert steps["timings"] == "withheld" and steps["sent_on"]["ran"]
            assert not _has_timings(steps)


def test_restating_rewording_and_a_second_reading_are_timed_for_the_admin_alone(tmp_path, monkeypatch):
    """Not every answer has them, and each keeps its time in a place of its own."""
    timed = ("restated", "reworded", "merge", "second_reading")
    history = [{"question": "What is a camel?", "answer": "An animal [1]."}]
    with _server(tmp_path, monkeypatch, required=True) as c:
        admin, ann = _signup(c, "admin@example.com"), _signup(c, "ann@example.com")
        pipeline = c.app.state.pipeline
        pipeline.enable_expansion, pipeline._expansion_pipeline = True, QueryExpansionPipeline([_Rewords()])
        pipeline.enable_reranker, pipeline._reranker = True, _Reranker()
        for who in (admin, ann):
            _timings(c, who)  # adds a file of their own
            for steps in _steps(c, who, history=history)[1:]:
                every = {**steps, **steps["question"]}
                assert [every[step]["ran"] for step in timed] == [True] * 4
                if who is ann:
                    assert not _has_timings(steps)
                    continue
                times = [every[step]["latency_ms"] for step in timed]
                assert all(0 < t < steps["total_latency_ms"] for t in times[1:]) and times[0] > 0
                assert any(t % 50 for t in times)


@pytest.fixture
def clock(monkeypatch) -> None:
    """Time passes only in the parts of a search: 30 ms by meaning, 7 ms by words and 2 ms for a merge."""
    now = [0.0]

    def takes(ms, part):
        def timed(*args, **kwargs):
            now[0] += ms / 1000
            return part(*args, **kwargs)

        return timed

    for module in (hybrid_retriever, rag_pipeline):
        monkeypatch.setattr(module, "time", SimpleNamespace(**{**vars(time), "perf_counter": lambda: now[0]}))
        monkeypatch.setattr(module, "rrf_with_ranks", takes(2, module.rrf_with_ranks))
    monkeypatch.setattr(HybridRetriever, "nearest", takes(30, HybridRetriever.nearest))
    monkeypatch.setattr(BM25Retriever, "search", takes(7, BM25Retriever.search))


@pytest.mark.parametrize("rewords, parts, merging", [
    (False, {"vector:original": 30, "bm25:original": 7}, 2),
    (True, {"vector:original": 30, "bm25:original": 7, "vector:variant_1": 30, "bm25:variant_1": 7, "vector:hyde_0": 30}, 6),
], ids=["as it was asked", "in other words too"])
def test_each_part_of_a_search_has_its_own_time_in_the_list_of_recent_ones(tmp_path, monkeypatch, clock, rewords, parts, merging):
    """So the parts add up to the whole, and are what the steps say. The admin reads that list; whoever searched gets
    no time with their own trace."""
    with _server(tmp_path, monkeypatch, required=True) as c:
        admin, ann = _signup(c, "admin@example.com"), _signup(c, "ann@example.com")
        pipeline = c.app.state.pipeline
        pipeline.enable_expansion, pipeline._expansion_pipeline = rewords, QueryExpansionPipeline([_Rewords()])
        for who in (admin, ann):
            _timings(c, who)  # adds a file of their own
        steps, *_ = _steps(c, admin)
        anns = _trace(c, ann)
        (recent,) = c.get(f"{API}/traces/recent?limit=1", headers=admin).json()["traces"]
    assert {part["label"]: part["candidate_count"] for part in anns["per_strategy"]} == dict.fromkeys(parts, 1)
    assert not _has_timings(anns)
    for lists in (recent["per_strategy"], steps["meaning_search"]["lists"] + steps["word_search"]["lists"]):
        assert {part["label"]: part["latency_ms"] for part in lists} == pytest.approx(parts)
    assert recent["fusion_latency_ms"] == pytest.approx(merging) == steps["merge"]["latency_ms"]
    assert recent["total_latency_ms"] == pytest.approx(sum(parts.values()) + merging)


def _search_times(client: TestClient, who: Headers) -> List[float]:
    """How long searches took, by their traces and their steps."""
    times = [_trace(client, who)["total_latency_ms"]]
    for steps in _steps(client, who):
        assert steps["timings"] == "exact"
        times.append(steps["total_latency_ms"])
        times += [found["latency_ms"] for name in ("word_search", "meaning_search") for found in steps[name]["lists"]]
    return times


def test_the_admin_gets_them_exactly(tmp_path, monkeypatch):
    with _server(tmp_path, monkeypatch, required=True) as c:
        admin = _signup(c, "admin@example.com")
        assert any(t % 50 for t in _times(_timings(c, admin)))
        assert all(t > 0 for t in _search_times(c, admin))


def _stage_times(client: TestClient, who: Headers) -> List[float]:
    """How long each stage of an answer took, by what goes with it as JSON and with the stream's last event."""
    assert client.post(f"{API}/ingest/text", headers=who, json={"documents": [TEXT], "reset": False}).status_code == 200
    asked = {"query": QUESTION, "k_docs": 3}
    whole = client.post(f"{API}/ask", headers=who, json=asked).json()
    streamed = client.post(f"{API}/ask", headers=who, json={**asked, "stream": True})
    done = json.loads(streamed.text.split("event: done\ndata: ")[1].split("\n")[0])
    stages = whole["spent"]["stages"] + done["spent"]["stages"]
    assert [stage["stage"] for stage in stages] == ["searching", "writing"] * 2
    return [stage["ms"] for stage in stages]


def test_the_stages_of_what_an_answer_took_keep_to_the_same_rule(tmp_path, monkeypatch):
    """On a server with pipelines (src/chat_desk.py)."""
    monkeypatch.setenv("RAG_PIPELINES__ENABLED", "true")
    with _server(tmp_path / "required", monkeypatch, required=True) as c:
        admin, ann = _signup(c, "admin@example.com"), _signup(c, "ann@example.com")
        assert any(t % 50 for t in _stage_times(c, admin))
        times = _stage_times(c, ann)
        assert all(t % 50 == 0 for t in times) and times[0] >= 50  # up, so never "0 ms" for a search
    with _server(tmp_path / "open", monkeypatch, required=False) as c:
        assert any(t % 50 for t in _stage_times(c, {}))


def test_everyone_gets_them_exactly_on_an_open_server(tmp_path, monkeypatch):
    with _server(tmp_path, monkeypatch, required=False) as c:
        for who in ({}, _signup(c, "ann@example.com")):
            assert any(t % 50 for t in _times(_timings(c, who)))
            assert all(t > 0 for t in _search_times(c, who))
