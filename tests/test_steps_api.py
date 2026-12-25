"""Every step of a person's own search and answer, when they ask for it.

With ``return_steps`` a search, an answer and a streamed answer come with a
record of what each step did. It has to be the truth: the lists are the ones the
search went on with, the prompt is what the chat model was sent, and a step that
did not run says why. It holds nothing its reader may not read, it is kept
nowhere, and without ``return_steps`` nothing changes and nothing more is done.

The chat model is the real Groq provider over a network that is not there, so
that the prompt shown can be held against the request as it would have gone out.
How the other providers fill their notes in is tested with each of them. What a
member is told of the timings is in ``test_member_timings.py``.
"""

from __future__ import annotations

import base64
import copy
import itertools
import json
import logging
import re
from dataclasses import replace
from typing import Any, Dict, List, NamedTuple, Tuple

import numpy as np
import pytest
import requests
from fastapi.testclient import TestClient
from sqlalchemy import select

import src.providers.online_base as online_base
from src.api.app import create_app
from src.api.routes import ask
from src.bm25_retriever import BM25Retriever
from src.config import reset_settings_cache
from src.db.models import Base, UsageEvent, UserStats
from src.db.session import reset_engine, session_scope
from src.faiss_store import FAISSVectorStore
from src.observability import get_metrics, reset_metrics
from src.prompting import RULES
from src.providers import ChatModelConfig
from src.providers.openai_compat import GroqProvider
from src.query_expansion import ExpansionResult, QueryExpansionPipeline
from src.rag_pipeline import RAGPipeline
from src.retrieval_trace import STEP_PASSAGE_CHARS, STEPS_BYTES, Steps

API = "/api/v1"
MINE = "-".join(["made", "up", "word"])
MODEL, KEY = "openai/gpt-oss-120b", "gsk-test"
QUESTION = "What do penguins eat?"
FOLLOW_UP = "And what do they eat?"
HISTORY = [{"question": "Where do penguins live?", "answer": "In Antarctica [1]."}]

ANNS = {
    "Penguins": "Penguins live in Antarctica. Penguins eat fish, krill and squid, and they dive for them.",
    "Colonies": "A penguin colony can hold thousands of birds. They huddle together to keep warm.",
    "Camels": "Camels live in deserts and store fat in their humps. They eat thorny plants.",
    "Otters": "Otters float on their backs and crack shells open with a stone.",
}
# The best match for the question there is, and nobody's business but Bob's.
BOBS = {"Bob's penguins": "What do penguins eat? Penguins eat what Zebulon feeds them. What penguins eat is what Zebulon buys."}
ADMINS = {"Keepers": "Quentin feeds the penguins at noon, and writes down what they eat."}

Headers = Dict[str, str]
Events = List[Tuple[str, Dict[str, Any]]]


# --------------------------------------------------------------------------- #
# The stand-ins
# --------------------------------------------------------------------------- #


class _Says(NamedTuple):
    """A reply of the chat model, and why it stopped."""

    text: str
    why: str = "stop"


USAGE = {"prompt_tokens": 187, "completion_tokens": 64, "completion_tokens_details": {"reasoning_tokens": 41}}


class _Reply:
    """A reply the way Groq sends it, whole or as a stream."""

    status_code = 200

    def __init__(self, says: _Says):
        self.says = says

    def json(self) -> Dict[str, Any]:
        choice = {"index": 0, "message": {"role": "assistant", "content": self.says.text}, "finish_reason": self.says.why}
        return {"model": MODEL, "choices": [choice], "usage": USAGE}

    def iter_lines(self):
        def line(**chunk: Any) -> bytes:
            return f"data: {json.dumps({'model': MODEL, **chunk})}".encode()

        for word in re.findall(r"\S+\s*", self.says.text):
            yield line(choices=[{"index": 0, "delta": {"content": word}}])
        yield line(choices=[{"index": 0, "delta": {}, "finish_reason": self.says.why}], x_groq={"usage": USAGE})
        yield b"data: [DONE]"


class _Wire:
    """``requests``, as far as a chat provider uses it: keeps every body as it
    would have gone out and answers with the next reply."""

    exceptions = requests.exceptions

    def __init__(self, *replies: Any):
        self.replies = list(replies)
        self.bodies: List[Dict[str, Any]] = []

    def request(self, method, url, headers, json, stream, timeout):
        self.bodies.append(copy.deepcopy(json))
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return _Reply(reply if isinstance(reply, _Says) else _Says(reply))


class _OldModel:
    """A chat model from before there were steps: a call with anything new in it fails."""

    name, model, config = "scripted", "scripted", None

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7):
        yield "Fish [1]."

    def generate(self, prompt, context=None, max_tokens=512, temperature=0.7):
        return "Fish [1]."


class _Reranker:
    """Likes short passages, which puts them in an order no search does."""

    def __init__(self) -> None:
        self.asked: List[Tuple[str, int, Any]] = []

    def rerank(self, query, candidates, top_n=None):
        self.asked.append((query, len(candidates), top_n))
        scored = [{**c, "rerank_score": -float(len(c["text"]))} for c in candidates]
        return sorted(scored, key=lambda c: -c["rerank_score"])[:top_n]


VARIANT = "the diet of a penguin"
IMAGINED = "Penguins mostly eat small fish and krill, which they catch while diving in cold water, often at some depth."


class _Rewords:
    name = "multi_query"

    def expand(self, query):
        return ExpansionResult(strategy=self.name, queries=(VARIANT,))


class _Imagines:
    name = "hyde"

    def expand(self, query):
        return ExpansionResult(strategy=self.name, hyde_documents=(IMAGINED,))


class _Fails:
    name = "broken"

    def expand(self, query):
        return ExpansionResult(strategy=self.name, error="timeout")


# --------------------------------------------------------------------------- #
# The server: sign-in required, and a file or more that only its owner may read for each
# --------------------------------------------------------------------------- #


class _Server(NamedTuple):
    client: TestClient
    pipeline: RAGPipeline
    admin: Headers
    ann: Headers
    bob: Headers

    def post(self, path: str, who: Headers, **body: Any):
        response = self.client.post(f"{API}{path}", headers=who, json=body)
        assert response.status_code == 200, response.text
        return response

    def search(self, who: Headers, query: str = QUESTION, **body: Any) -> Dict[str, Any]:
        found = self.post("/search", who, query=query, **{"k": 2, "return_steps": True, **body}).json()
        if "steps" in found:
            _check(found["steps"], answer=False)
        return found

    def ask(self, who: Headers, query: str = QUESTION, **body: Any) -> Dict[str, Any]:
        answer = self.post("/ask", who, query=query, **{"k_docs": 2, "return_steps": True, **body}).json()
        if "steps" in answer:
            _check(answer["steps"], answer=True)
        return answer

    def stream(self, who: Headers, query: str = QUESTION, **body: Any) -> Events:
        sent = self.post("/ask", who, query=query, stream=True, **{"k_docs": 2, "return_steps": True, **body}).text
        events = _events(sent)
        if any(name == "steps" for name, _ in events):
            _check(_put_together(events), answer=True)
        return events

    def answer_steps(self, streamed: bool, who: Headers, query: str = QUESTION, **body: Any) -> Dict[str, Any]:
        if streamed:
            return _put_together(self.stream(who, query, **body))
        return self.ask(who, query, **body)["steps"]


def _events(sent: str) -> Events:
    lines = [block.split("\n") for block in sent.strip().split("\n\n")]
    return [(name.removeprefix("event: "), json.loads(data.removeprefix("data: "))) for name, data in lines]


def _put_together(events: Events) -> Dict[str, Any]:
    """The parts of a stream's steps as a browser puts them together. No step may come twice."""
    steps: Dict[str, Any] = {}
    for name, data in events:
        if name == "steps":
            assert not steps.keys() & data["steps"].keys()
            steps.update(data["steps"])
    return steps


def _signup(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": MINE})
    assert r.status_code == 201
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture(scope="module")
def server(tmp_path_factory):
    root = tmp_path_factory.mktemp("steps")
    with pytest.MonkeyPatch.context() as env:
        for name, value in {
            "DATABASE_URL": f"sqlite:///{root}/accounts.db",
            "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_SECRET_KEY": "",  # so that these tests can read what the database holds
            "RAG_LIMITS__ENABLED": "false",  # these tests ask more than 20 questions a minute
            "RAG_APP__PROJECT_ROOT": str(root),
        }.items():
            env.setenv(name, value)
        reset_settings_cache()
        reset_engine()
        reset_metrics()
        app = create_app(init_pipeline=False)
        try:
            with TestClient(app) as client:
                app.state.pipeline = RAGPipeline(index_dir=str(root / "idx"))
                served = _Server(client, app.state.pipeline, *(_signup(client, name) for name in ("admin", "ann", "bob")))
                for who, files in ((served.admin, ADMINS), (served.ann, ANNS), (served.bob, BOBS)):
                    metadatas = [{"document_name": name, "page_number": 7} for name in files]
                    served.post("/ingest/text", who, documents=list(files.values()), metadatas=metadatas, reset=False)
                yield served
        finally:
            reset_engine()
            reset_settings_cache()


@pytest.fixture
def says(server, monkeypatch):
    """Sets what the chat model says next. Returns what it is sent."""

    def set_up(*replies: Any, key: Any = KEY) -> _Wire:
        wire = _Wire(*replies)
        monkeypatch.setattr(online_base, "requests", wire)
        monkeypatch.setattr(server.pipeline, "llm", GroqProvider(ChatModelConfig(provider="groq", model=MODEL), api_key=key))
        return wire

    return set_up


@pytest.fixture
def reranker(server, monkeypatch) -> _Reranker:
    reranker = _Reranker()
    monkeypatch.setattr(server.pipeline, "enable_reranker", True)
    monkeypatch.setattr(server.pipeline, "_reranker", reranker)
    return reranker


@pytest.fixture
def rewording(server, monkeypatch) -> None:
    monkeypatch.setattr(server.pipeline, "enable_expansion", True)
    monkeypatch.setattr(server.pipeline, "_expansion_pipeline", QueryExpansionPipeline([_Rewords(), _Imagines(), _Fails()]))


# --------------------------------------------------------------------------- #
# What always holds
# --------------------------------------------------------------------------- #

# Every step, and what it holds besides ``ran`` and ``reason``, whether or not it
# ran. The browser is written against this list. The meaning search also says how many
# files it passed over (``left_out``), but only if there are any: see test_model_changed.py.
HOLDS = {
    "restated": {"method", "problem", "model", "messages", "reply"},
    "reworded": {"methods", "model", "phrasings", "imagined_answers", "errors"},
    "word_search": {"candidates", "lists"},
    "meaning_search": {"candidates", "model", "method", "index_name", "question_vector", "lists"},
    "merge": {"rrf_k", "passages", "kept"},
    "second_reading": {"model", "query", "passages", "kept"},
    "sent_on": {"k", "passages"},
    "prompt": {"provider", "provider_label", "model", "messages", "settings"},
    "answer": {"ended", "message", "stop_reason", "model", "tokens"},
}
TIMED = {"restated", "reworded", "merge", "second_reading"}
REASONS = {None, "switched_off", "not_installed", "first_question", "no_chat_model", "chat_model_not_in_use", "nothing_to_read",
           "nothing_found", "not_sent"}
SEARCH = {"timings", "question", "word_search", "meaning_search", "merge", "second_reading", "sent_on", "passages"}


def _check(steps: Dict[str, Any], *, answer: bool) -> None:
    """Every step and every key is there, every passage named is held once, and the merge adds up."""
    exact = steps["timings"] == "exact"
    assert exact or steps["timings"] == "withheld"
    took = {"latency_ms"} if exact else set()
    assert set(steps) == SEARCH | ({"total_latency_ms"} if exact else set()) | ({"prompt", "answer"} if answer else set())
    assert set(steps["question"]) == {"asked", "searched", "restated", "reworded"}

    for name, step in {**steps, **steps["question"]}.items():
        if name in HOLDS:
            assert set(step) == {"ran", "reason"} | HOLDS[name] | (took if name in TIMED else set()), name
            assert step["reason"] in REASONS and step["ran"] is (step["reason"] is None), name
    assert steps["meaning_search"]["ran"] is (steps["meaning_search"]["question_vector"] is not None)

    lists = [*steps["word_search"]["lists"], *steps["meaning_search"]["lists"]]
    assert all(set(found) == {"label", "query", "passages"} | took for found in lists)
    rankings = [found["passages"] for found in lists]
    rankings += [steps[name]["passages"] for name in ("merge", "second_reading")]
    for ranking in rankings:
        assert [p["rank"] for p in ranking] == list(range(1, len(ranking) + 1))
        assert [p["score"] for p in ranking] == sorted((p["score"] for p in ranking), reverse=True)
    assert {p["chunk_id"] for ranking in [*rankings, steps["sent_on"]["passages"]] for p in ranking} == set(steps["passages"])

    for p in steps["merge"]["passages"]:
        assert p["score"] == pytest.approx(sum(1 / (steps["merge"]["rrf_k"] + rank) for rank in p["ranks"].values()))


def _ids(ranking: List[Dict[str, Any]]) -> List[str]:
    return [p["chunk_id"] for p in ranking]


def _rows(packed: Dict[str, Any]) -> np.ndarray:
    """The vectors in an answer, as a browser unpacks them."""
    return np.frombuffer(base64.b64decode(packed["vectors_b64"], validate=True), dtype="<f4").reshape(-1, packed["dimension"])


def _but_for_ids_and_times(shown: Any) -> str:
    """What was sent, without the two things that differ each time."""
    return re.sub(r'"(request_id|\w+_ms)": ("[^"]*"|[\d.e-]+)', "", json.dumps(shown))


# --------------------------------------------------------------------------- #
# Nothing changes for someone who does not ask
# --------------------------------------------------------------------------- #


# A passage as a search returns it and an answer names it: what the API documents, and nothing on top.
RESULT = [
    "text", "chars", "chunk_id", "doc_id", "document_name", "source_path", "page_number", "chunk_index",
    "hybrid_score", "rrf_score", "vector_rank", "bm25_rank", "rerank_score", "metadata", "begins_mid_word",
]
METADATA = {"document_id", "document_name", "source_path", "page_number", "chunk_id", "chunk_index", "owner_id", "added_at"}
METRICS = ["retrieval_time_ms", "generation_time_ms", "total_time_ms", "num_context_docs"]


@pytest.mark.parametrize("body", [{}, {"return_steps": False}])
def test_without_asking_nothing_is_added_and_nothing_more_is_done(server, reranker, monkeypatch, body):
    monkeypatch.setattr(server.pipeline, "llm", _OldModel())
    monkeypatch.setattr(server.pipeline, "new_steps", None)  # calling it would fail
    monkeypatch.setattr(server.pipeline, "packed", None)

    found = server.post("/search", server.ann, query=QUESTION, k=2, **body).json()
    assert list(found) == ["query", "results", "trace", "request_id"]
    answer = server.post("/ask", server.ann, query=QUESTION, k_docs=2, **body).json()
    assert list(answer) == ["question", "search_query", "answer", "cut_short", "sources", "metrics", "request_id"]
    streamed = _events(server.post("/ask", server.ann, query=QUESTION, k_docs=2, stream=True, **body).text)
    assert [(name, list(data)) for name, data in streamed] == [
        ("sources", ["request_id", "search_query", "sources"]), ("token", ["token"]),
        ("done", ["request_id", "answer", "cut_short", "metrics"]),
    ]
    for passages in (found["results"], answer["sources"], streamed[0][1]["sources"]):
        assert [list(passage) for passage in passages] == [RESULT] * 2
        assert {key for passage in passages for key in passage["metadata"]} == METADATA
    assert list(answer["metrics"]) == list(streamed[-1][1]["metrics"]) == METRICS
    assert reranker.asked == [(QUESTION, 4, 2)] * 3  # only the two best are wanted back


def test_asking_changes_neither_the_request_to_the_chat_model_nor_what_else_is_sent(server, says):
    for stream in (False, True):
        wire = says("Fish [1].", "Fish [1].")
        plain, asked = (server.post("/ask", server.ann, query=QUESTION, k_docs=2, stream=stream, return_steps=steps)
                        for steps in (False, True))
        assert wire.bodies[0] == wire.bodies[1] and wire.bodies[0]["stream"] is stream
        if stream:
            beside = [event for event in _events(asked.text) if event[0] != "steps"]
            assert _but_for_ids_and_times(beside) == _but_for_ids_and_times(_events(plain.text))
        else:
            beside = {key: value for key, value in asked.json().items() if key != "steps"}
            assert _but_for_ids_and_times(beside) == _but_for_ids_and_times(plain.json())
    plain, asked = (server.post("/search", server.ann, query=QUESTION, k=2, return_steps=steps).json() for steps in (False, True))
    del asked["steps"]
    assert _but_for_ids_and_times(asked) == _but_for_ids_and_times(plain)


def test_the_api_still_documents_what_a_response_holds(server):
    described = server.client.get("/openapi.json").json()["components"]["schemas"]
    assert {"query", "results", "trace", "steps", "request_id"} == set(described["SearchResponse"]["properties"])
    assert {"answer", "sources", "metrics", "steps"} <= set(described["AskResponse"]["properties"])


# --------------------------------------------------------------------------- #
# The search
# --------------------------------------------------------------------------- #


def test_a_search_shows_both_rankings_and_how_they_were_merged(server):
    found = server.search(server.ann)
    steps, pipeline = found["steps"], server.pipeline
    anns = [record for record in pipeline.chunk_records if record["text"] in ANNS.values()]

    # Word search scores as it would with only Ann's files on the server.
    (words,) = steps["word_search"]["lists"]
    alone = BM25Retriever(corpus=anns).search(QUESTION, k=10)
    assert [(p["chunk_id"], p["score"]) for p in words["passages"]] == [(hit["chunk_id"], hit["score"]) for hit in alone]
    assert 0 < len(alone) < len(anns)  # it leaves out a passage that shares no word with the question

    # Meaning search compares the question with each of her passages.
    (meaning,) = steps["meaning_search"]["lists"]
    question = pipeline.embedder.encode(QUESTION, show_progress=False, input_type="query")[0]
    cosine = pipeline.embedder.encode([record["text"] for record in anns], show_progress=False) @ question
    expected = {record["chunk_id"]: pytest.approx(float(score), abs=1e-5) for record, score in zip(anns, cosine)}
    assert {p["chunk_id"]: p["score"] for p in meaning["passages"]} == expected

    assert (words["label"], meaning["label"]) == ("bm25:original", "vector:original")
    assert words["query"] == meaning["query"] == QUESTION
    assert steps["word_search"]["candidates"] == steps["meaning_search"]["candidates"] == 10
    assert steps["meaning_search"]["model"] == pipeline.embedder.model_name

    # The merge holds every passage of either list, at the rank it has there, and the first two went on.
    merge, ranks = steps["merge"], {found["label"]: {p["chunk_id"]: p["rank"] for p in found["passages"]} for found in (words, meaning)}
    assert merge["rrf_k"] == 60 and set(_ids(merge["passages"])) == set(ranks["vector:original"])
    for p in merge["passages"]:
        assert p["ranks"] == {label: rank[p["chunk_id"]] for label, rank in ranks.items() if p["chunk_id"] in rank}
    assert merge["kept"] == steps["sent_on"]["k"] == 2
    assert _ids(merge["passages"])[:2] == _ids(steps["sent_on"]["passages"]) == _ids(found["results"])
    assert [p["score"] for p in merge["passages"]][:2] == [r["rrf_score"] for r in found["results"]]

    # Each passage as its owner knows it.
    best = steps["passages"][found["results"][0]["chunk_id"]]
    assert best == {
        "doc_id": found["results"][0]["doc_id"], "document_name": "Penguins", "chunk_index": 0, "page_number": 7,
        "text": ANNS["Penguins"], "chars": len(ANNS["Penguins"]),
    }

    question_step = steps["question"]
    assert question_step["asked"] == question_step["searched"] == QUESTION
    assert question_step["restated"]["reason"] == "first_question"  # a search has no conversation before it
    assert question_step["reworded"]["reason"] == steps["second_reading"]["reason"] == "switched_off"
    assert steps["second_reading"]["model"] == pipeline.settings.reranker.model_name  # what it would be


def test_the_question_comes_as_the_vector_it_was_searched_with(server):
    """In the form the lab gets its vectors in, so that a page can place the question among the passages on its map."""
    meaning = server.search(server.ann)["steps"]["meaning_search"]
    sent = meaning["question_vector"]
    assert sent == {"text": QUESTION, **server.post("/lab/embed", server.ann, texts=[QUESTION]).json()}
    assert sent["model"] == meaning["model"]

    lab = server.client.get(f"{API}/lab/vectors", headers=server.ann).json()
    (question,), passages = _rows(sent), _rows(lab)
    closeness = dict(zip([p["chunk_id"] for p in lab["passages"]], (passages @ question).tolist()))
    (ranking,) = [found["passages"] for found in meaning["lists"]]
    assert {p["chunk_id"]: pytest.approx(p["score"], abs=1e-5) for p in ranking} == closeness and len(ranking) == len(ANNS)


def test_a_long_passage_is_cut_and_says_how_long_it_is():
    steps = Steps(QUESTION, {})
    steps.found("bm25:original", QUESTION, [("a", "x" * 5000, None, 1.0)], 0.1)
    passage = steps.to_dict(timings=True)["passages"]["a"]
    assert (len(passage["text"]), passage["chars"]) == (STEP_PASSAGE_CHARS, 5000)


def test_the_steps_of_the_widest_search_can_still_be_sent():
    """Ten rewordings, searched for in both ways, and five imagined answers, each finding a hundred other passages."""
    steps, longest = Steps(QUESTION, {}), "\U0001f427" * 5000  # four bytes a character
    for n in range(27):
        meta = {"document_id": f"doc_{n:020}", "document_name": "Penguins.txt", "chunk_index": n, "page_number": n}
        steps.found(f"vector:{n}", QUESTION, [(f"{n:040}:{i}", longest, meta, 1 / (i + 1)) for i in range(100)], 0.1)
    shown = steps.to_dict(timings=True)
    assert len(json.dumps(shown, ensure_ascii=False).encode()) <= STEPS_BYTES < 4_500_000
    assert len(shown["passages"]) == 2700 and len(shown["meaning_search"]["lists"]) == 27  # all of them are there
    ((text, chars),) = {(passage["text"], passage["chars"]) for passage in shown["passages"].values()}
    assert longest.startswith(text) and 100 < len(text) < STEP_PASSAGE_CHARS and chars == 5000


def test_the_last_merge_is_the_one_shown_and_its_time_is_that_of_all_of_them():
    steps = Steps(QUESTION, {})
    for chunk_id, rrf_k, took in (("a", 60, 1.5), ("b", 60, 2.0), ("c", 42, 0.25)):
        steps.merged([{"item": chunk_id, "score": 1 / (rrf_k + 1), "ranks": {"bm25:original": 1}}], rrf_k, took)
    merge = steps.to_dict(timings=True)["merge"]
    assert (_ids(merge["passages"]), merge["rrf_k"], merge["latency_ms"]) == (["c"], 42, 3.75)


def test_the_second_reading_shows_every_passage_it_read(server, reranker):
    plain = server.search(server.ann, return_steps=False)
    found = server.search(server.ann)
    steps, reading = found["steps"], found["steps"]["second_reading"]

    shortest_first = sorted(ANNS.values(), key=len)
    assert [steps["passages"][chunk_id]["text"] for chunk_id in _ids(reading["passages"])] == shortest_first
    assert [p["score"] for p in reading["passages"]] == [-len(text) for text in shortest_first]
    assert reading["query"] == QUESTION
    # All four went to it, and its first two were sent on.
    assert (steps["merge"]["kept"], reading["kept"]) == (4, 2)
    assert _ids(reading["passages"])[:2] == _ids(steps["sent_on"]["passages"])

    # Seeing it costs no second run and changes no result.
    assert [asked[:2] for asked in reranker.asked] == [(QUESTION, 4)] * 2
    assert found["results"] == plain["results"]


def test_rewording_shows_what_else_was_searched_for(server, rewording, says):
    says()  # names the model
    plain = server.search(server.ann, return_steps=False)
    found = server.search(server.ann)
    steps, reworded = found["steps"], found["steps"]["question"]["reworded"]

    assert reworded["methods"] == ["multi_query", "hyde"] and reworded["errors"] == ["broken: timeout"]
    assert reworded["phrasings"] == [QUESTION, VARIANT] and reworded["model"] == MODEL
    assert reworded["imagined_answers"] == [IMAGINED]  # in full: the trace cuts it at 80 characters
    assert [(f["label"], f["query"]) for f in steps["word_search"]["lists"]] == [
        ("bm25:original", QUESTION), ("bm25:variant_1", VARIANT),
    ]
    assert [(f["label"], f["query"]) for f in steps["meaning_search"]["lists"]] == [
        ("vector:original", QUESTION), ("vector:variant_1", VARIANT), ("vector:hyde_0", IMAGINED),
    ]
    # Of all that was compared with the passages, the question itself is what comes as a vector.
    vector = steps["meaning_search"]["question_vector"]
    question = server.pipeline.embedder.encode(QUESTION, show_progress=False, input_type="query")
    assert vector["text"] == QUESTION and _rows(vector).tobytes() == question.tobytes()
    # One merge of all five lists.
    labels = {f["label"] for name in ("word_search", "meaning_search") for f in steps[name]["lists"]}
    assert {label for p in steps["merge"]["passages"] for label in p["ranks"]} == labels
    assert [p["score"] for p in steps["merge"]["passages"]][:2] == [r["rrf_score"] for r in found["results"]]
    assert found["results"] == plain["results"]


def test_a_reranker_this_server_does_not_have_is_not_just_switched_off(server, monkeypatch, tmp_path):
    monkeypatch.setattr(server.pipeline.settings.embedder, "engine", "onnx")
    monkeypatch.setattr("src.reranker.PROJECT_ROOT", tmp_path)
    assert server.search(server.ann)["steps"]["second_reading"]["reason"] == "not_installed"
    model = tmp_path / "models" / "reranker" / "model.onnx"
    model.parent.mkdir(parents=True)
    model.touch()
    assert server.search(server.ann)["steps"]["second_reading"]["reason"] == "switched_off"


def test_the_steps_say_whether_an_index_was_asked(server, monkeypatch):
    pipeline = server.pipeline
    monkeypatch.setattr(pipeline, "_library", replace(pipeline._library, index_name="mine"))

    # A member's own passages are compared one by one, whichever index is live.
    member = server.search(server.ann)["steps"]["meaning_search"]
    assert (member["method"], member["index_name"]) == ("scan", None)

    everything = pipeline.new_steps(QUESTION, 2)
    pipeline.search(QUESTION, k=2, steps=everything)
    asked = everything.to_dict(timings=True)
    _check(asked, answer=False)
    assert (asked["meaning_search"]["method"], asked["meaning_search"]["index_name"]) == ("index", "mine")


def test_a_member_asks_a_compressed_index_that_is_live(server, monkeypatch, tmp_path):
    """It cannot give the vectors of their passages back to compare one by one: the steps have its own scores for them."""
    pipeline = server.pipeline
    monkeypatch.setattr(pipeline, "_library", pipeline._library)  # as it was, afterwards
    texts, chunk_ids, metadatas = pipeline.iter_chunk_records()
    compressed = FAISSVectorStore(persist_directory=str(tmp_path), collection_name="small", factory_string="PQ48x2np")
    compressed.add_documents(texts, pipeline.embedder.encode(texts, show_progress=False), metadatas, chunk_ids)
    pipeline.activate_named_index("small", compressed)
    anns = {meta["document_id"] for text, meta in zip(texts, metadatas) if text in ANNS.values()}
    question = pipeline.embedder.encode(QUESTION, show_progress=False, input_type="query")[0]
    expected = compressed.search(question, n_results=10, doc_ids=anns)

    steps = server.search(server.ann)["steps"]
    meaning = steps["meaning_search"]
    assert (meaning["method"], meaning["index_name"]) == ("index", "small")
    ((ranking,), scores) = [found["passages"] for found in meaning["lists"]], pipeline.hybrid_retriever.similarities(expected)
    assert [(p["chunk_id"], p["score"]) for p in ranking] == list(zip(expected["ids"], scores))
    assert {passage["text"] for passage in steps["passages"].values()} == set(ANNS.values())


def test_a_search_that_finds_nothing_says_so(server, reranker, monkeypatch):
    # Passages the library does not know of are left out, so with none known nothing is found.
    monkeypatch.setattr(server.pipeline.hybrid_retriever, "chunk_ids", frozenset())
    steps = server.pipeline.new_steps("zzz", 2)
    assert server.pipeline.search("zzz", k=2, steps=steps) == []
    found = steps.to_dict(timings=True)
    _check({**found, **steps.part("prompt", "answer")}, answer=True)
    assert [found[name]["ran"] for name in ("word_search", "meaning_search")] == [True, True]
    assert {step["reason"] for step in (found["merge"], found["second_reading"], found["sent_on"], *steps.part("prompt", "answer").values())
            } == {"nothing_found"}
    # Nor do the steps show what the store came up with, and the search then left out.
    assert [searched["passages"] for name in ("word_search", "meaning_search") for searched in found[name]["lists"]] == [[], []]
    assert found["passages"] == {}


# --------------------------------------------------------------------------- #
# The answer
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("streamed", [False, True])
def test_the_prompt_is_the_one_the_chat_model_was_sent(server, says, streamed):
    wire = says("What do penguins eat?", "Fish and krill [1].")
    steps = server.answer_steps(streamed, server.ann, FOLLOW_UP, history=HISTORY)
    prompt = steps["prompt"]

    assert (prompt["provider"], prompt["provider_label"]) == ("groq", "Groq")
    assert {**prompt["settings"], "model": prompt["model"], "messages": prompt["messages"]} == wire.bodies[-1]
    system, question = prompt["messages"]
    assert (system["role"], question["role"]) == ("system", "user")
    # The passages it was given are the ones that were sent on, numbered as an answer cites them.
    for sent in steps["sent_on"]["passages"]:
        assert f"[{sent['rank']}] {steps['passages'][sent['chunk_id']]['text']}" in question["content"]
    assert system["content"] == RULES and question["content"].endswith(f"Question: {FOLLOW_UP}")
    assert all(f"Question: {asked}\nAnswer: " in question["content"].split("passages begin")[0] for asked in (turn["question"] for turn in HISTORY))

    assert steps["answer"] == {
        "ran": True, "reason": None, "ended": "complete", "message": None, "stop_reason": "stop", "model": MODEL,
        "tokens": {"prompt": 187, "answer": 64, "thinking": 41},
    }


def test_a_stream_gives_the_steps_of_the_whole_answer_as_they_happen(server, says):
    says("Fish and krill.", "Fish and krill.")
    events = server.stream(server.ann)
    assert [name for name, _ in events] == ["sources", "steps", "steps", "token", "token", "token", "steps", "done"]
    search, prompt, answer = (set(data["steps"]) for name, data in events if name == "steps")
    assert (search, prompt, answer) == (SEARCH, {"prompt"}, {"answer"})
    assert len({data["request_id"] for name, data in events if name != "token"}) == 1

    streamed, whole = _put_together(events), server.ask(server.ann)["steps"]
    assert (streamed["prompt"]["settings"].pop("stream"), whole["prompt"]["settings"].pop("stream")) == (True, False)
    assert streamed == whole

    says("Fish and krill.")
    assert [name for name, _ in server.stream(server.ann, return_sources=False)][:3] == ["steps", "steps", "token"]


def test_a_stream_shows_the_prompt_while_the_model_is_still_thinking(server, says, monkeypatch):
    happened: List[str] = []
    send, lines = ask._sse_event, _Reply.iter_lines
    monkeypatch.setattr(ask, "_sse_event", lambda name, data: happened.append(name) or send(name, data))
    monkeypatch.setattr(_Reply, "iter_lines", lambda reply: happened.append("reading the reply") or lines(reply))
    says("Fish [1].")
    server.stream(server.ann)
    assert happened[:5] == ["sources", "steps", "steps", "reading the reply", "token"]


@pytest.mark.parametrize("code", ["no_chat_model", "chat_model_not_in_use"])
@pytest.mark.parametrize("history", [[], HISTORY])
def test_without_a_chat_model_the_search_is_shown_all_the_same(server, monkeypatch, history, code):
    monkeypatch.setattr(RAGPipeline, "chat_model_missing", (code, "There is none to ask."))
    events = server.stream(server.ann, FOLLOW_UP, history=history)
    assert [name for name, _ in events] == ["sources", "steps", "error", "steps", "done"]
    assert events[2][1]["message"] == "There is none to ask."
    steps = _put_together(events)
    assert steps["sent_on"]["ran"] and steps["question"]["restated"]["reason"] == (code if history else "first_question")
    assert (steps["prompt"]["reason"], steps["answer"]["reason"]) == (code, code)


PREVIOUS = "Where do penguins live? And what do they eat?"


@pytest.mark.parametrize("streamed", [False, True])
@pytest.mark.parametrize("reply, searched, method, problem", [
    ("Sure! What do penguins eat?", QUESTION, "chat_model", None),
    ("I'm sorry, I can't help with that.", PREVIOUS, "previous_question", "no_usable_question"),
    (requests.exceptions.ConnectionError("refused"), PREVIOUS, "previous_question", "model_failed"),
])
def test_a_follow_up_shows_how_it_was_restated(server, says, streamed, reply, searched, method, problem):
    wire = says(reply, "Fish [1].")
    steps = server.answer_steps(streamed, server.ann, FOLLOW_UP, history=HISTORY)
    question, restated = steps["question"], steps["question"]["restated"]
    assert (question["asked"], question["searched"]) == (FOLLOW_UP, searched)
    assert (restated["method"], restated["problem"], restated["model"]) == (method, problem, MODEL)
    assert restated["messages"] == wire.bodies[0]["messages"] != wire.bodies[1]["messages"]
    assert restated["reply"] == (reply if isinstance(reply, str) else None)
    assert {f["query"] for name in ("word_search", "meaning_search") for f in steps[name]["lists"]} == {searched}
    assert steps["meaning_search"]["question_vector"]["text"] == searched


@pytest.mark.parametrize("streamed", [False, True])
@pytest.mark.parametrize("reply, ended, message", [
    (_Says("Fish [1]."), "complete", None),
    (_Says("Fish, krill and", "length"), "cut_short", None),
    (_Says("", "content_filter"), "declined", "Groq declined to answer this question."),
    (_Says("", "length"), "empty", "Groq ran out of room before it wrote an answer. Try a shorter question or fewer passages."),
    (_Says(""), "empty", "Groq returned an empty answer."),
    (requests.exceptions.ConnectionError("refused"), "failed", "Groq cannot be reached right now."),
])
def test_an_answer_says_how_it_ended(server, says, streamed, reply, ended, message):
    wire = says(reply)
    steps = server.answer_steps(streamed, server.ann)
    assert (steps["answer"]["ended"], steps["answer"]["message"]) == (ended, message)
    assert steps["answer"]["stop_reason"] == (reply.why if isinstance(reply, _Says) else None)
    assert (steps["answer"]["tokens"] is None) is (ended == "failed")
    assert steps["prompt"]["messages"] == wire.bodies[0]["messages"]  # it went out, whatever became of it


def test_a_stream_shows_the_prompt_before_it_says_that_the_model_failed(server, says):
    says(requests.exceptions.ConnectionError("refused"))
    events = server.stream(server.ann)
    assert [name for name, _ in events] == ["sources", "steps", "steps", "error", "steps", "done"]
    assert set(events[2][1]["steps"]) == {"prompt"} and set(events[4][1]["steps"]) == {"answer"}


def test_a_stream_that_breaks_off_keeps_its_words_and_says_why(server, says, monkeypatch):
    whole = _Reply.iter_lines

    def breaks_off(reply):
        yield from itertools.islice(whole(reply), 2)
        raise requests.exceptions.ConnectionError("reset by peer")

    monkeypatch.setattr(_Reply, "iter_lines", breaks_off)
    says("Fish, krill and squid [1].")
    events = server.stream(server.ann)
    assert [name for name, _ in events] == ["sources", "steps", "steps", "token", "token", "error", "steps", "done"]
    why = "Groq stopped sending partway through the answer."
    steps = _put_together(events)
    assert steps["prompt"]["ran"] and events[5][1]["message"] == why
    assert steps["answer"] == {
        "ran": True, "reason": None, "ended": "failed", "message": why, "stop_reason": None, "model": MODEL, "tokens": None,
    }
    assert events[-1][1]["answer"] == "Fish, krill "


@pytest.mark.parametrize("streamed", [False, True])
def test_a_prompt_that_could_not_be_sent_is_not_shown_as_sent(server, says, monkeypatch, streamed):
    wire = says(key=None)
    monkeypatch.setattr(RAGPipeline, "chat_model_missing", None)  # the key was there a moment ago
    steps = server.answer_steps(streamed, server.ann)
    assert wire.bodies == []
    assert (steps["prompt"]["reason"], steps["prompt"]["messages"], steps["prompt"]["model"]) == ("not_sent", [], MODEL)
    assert (steps["answer"]["reason"], steps["answer"]["ended"]) == ("not_sent", None)
    assert steps["answer"]["message"] == "Groq requires an API key but none is configured."
    assert steps["sent_on"]["ran"]  # the search did its part


def test_with_nothing_to_read_no_step_runs(server, says):
    """And nothing tells someone else's file from one that is not there."""
    (bobs,) = server.client.get(f"{API}/documents", headers=server.bob).json()["documents"]
    wire, told = says(), []
    for doc_id in ("doc_that_is_not_there", bobs["doc_id"]):
        nobodys = {"document_ids": [doc_id], "history": HISTORY}
        events = server.stream(server.ann, FOLLOW_UP, **nobodys)
        assert [name for name, _ in events] == ["steps", "error", "done"]
        answer = server.ask(server.ann, FOLLOW_UP, **nobodys)
        for steps in (_put_together(events), answer["steps"]):
            reasons = {step["reason"] for name, step in {**steps, **steps["question"]}.items() if name in HOLDS}
            assert reasons == {"nothing_to_read"} and steps["passages"] == {}
            # What there is to say about them all the same.
            assert (steps["merge"]["rrf_k"], steps["word_search"]["candidates"], steps["sent_on"]["k"]) == (60, 10, 2)
            assert steps["meaning_search"]["model"] == server.pipeline.embedder.model_name
        found = server.search(server.ann, document_ids=[doc_id])
        search = found["steps"]
        assert (search["word_search"]["reason"], search["question"]["restated"]["reason"]) == ("nothing_to_read", "first_question")
        told.append([_but_for_ids_and_times(shown) for shown in (events, answer, found)])
    assert wire.bodies == [] and told[0] == told[1]


# --------------------------------------------------------------------------- #
# Whose passages, and what is kept
# --------------------------------------------------------------------------- #


def test_nobody_sees_a_passage_they_may_not_read(server, reranker, rewording, says):
    """Nor does the admin. Each has something to find, so each search runs."""
    whose = ((server.ann, {"squid", "Colonies"}), (server.bob, {"Zebulon", "Bob's"}), (server.admin, {"Quentin", "Keepers"}))
    marks = {mark for _, own in whose for mark in own}
    for who, own in whose:
        says("Fish [1].", "Fish [1].")
        shown = json.dumps([server.search(who, k=20), server.ask(who, k_docs=20), server.stream(who, k_docs=20)])
        assert {mark for mark in marks if mark in shown} == own


def test_the_providers_key_is_in_none_of_it(server, says):
    for reply in ("Fish [1].", requests.exceptions.ConnectionError(f"Invalid header value: 'Bearer {KEY}'")):
        for streamed in (False, True):
            says(reply)
            steps = server.answer_steps(streamed, server.ann)
            assert steps["prompt"]["ran"] and KEY not in json.dumps(steps)


# Words that only one part of the steps has: the passages, the names of their files, the prompt, a rewording,
# and the end of an imagined answer (the list of recent searches holds its first 80 characters).
PASSAGE_WORDS = ("squid", "huddle", "thorny", "crack shells")
NAMES = ("Penguins", "Colonies", "Camels", "Otters")
PROMPT_WORDS = "using only the numbered passages"
IMAGINED_END = "often at some depth"


def _tables() -> Dict[str, List[Any]]:
    """Every row in the database, except those that count that each person asked (tests/test_usage.py reads those)."""
    with session_scope() as db:
        return {
            table.name: [tuple(row) for row in db.execute(select(table))]
            for table in Base.metadata.sorted_tables if table.name not in (UserStats.__tablename__, UsageEvent.__tablename__)
        }


@pytest.mark.parametrize("streamed", [False, True])
def test_the_server_keeps_and_logs_no_more_than_before(server, reranker, rewording, says, caplog, streamed):
    def kept() -> str:
        """The last search in the list of recent ones, as the server holds it."""
        (search,) = get_metrics().recent_traces.snapshot(limit=1)
        return _but_for_ids_and_times(search.trace)

    says("Fish [1].", "Fish [1].")
    server.post("/ask", server.ann, query=QUESTION, k_docs=2, stream=streamed)
    before, tables = kept(), _tables()
    with caplog.at_level(logging.DEBUG):
        steps = server.answer_steps(streamed, server.ann)
    vector = steps["meaning_search"]["question_vector"]["vectors_b64"]
    shown = json.dumps(steps)
    assert all(words in shown for words in (*PASSAGE_WORDS, *NAMES, PROMPT_WORDS, VARIANT, IMAGINED_END, vector))
    assert kept() == before and _tables() == tables
    assert not [words for words in (*PASSAGE_WORDS, "Colonies", PROMPT_WORDS, IMAGINED_END, vector) if words in before]
    log = "\n".join(record.getMessage() for record in caplog.records)
    assert "path=/api/v1/ask status=200" in log  # it is being read
    assert not [words for words in (*PASSAGE_WORDS, *NAMES, PROMPT_WORDS, VARIANT, IMAGINED_END, vector, QUESTION) if words in log]


def test_a_conversation_is_saved_without_the_steps(server, says):
    """What a browser hands in is taken over field by field, so a turn it did not take the steps out of loses them."""
    says("Fish [1].")
    answer = server.ask(server.ann)
    steps = {"steps": answer["steps"]}
    turn = {"id": "first", "question": QUESTION, "mode": "answer", "answer": answer["answer"], "state": "done",
            "sources": [{**source, **steps} for source in answer["sources"]], **steps}
    server.post("/conversations/sync", server.ann, changed=[{"id": "one", "at": 1, "turns": [turn], **steps}])
    try:
        (stored,) = _tables()["conversations"]
        (told,) = server.post("/conversations/sync", server.ann).json()["conversations"]
        assert QUESTION.encode() in stored[-1] and QUESTION in json.dumps(told)  # this server has no key to seal it with
        for words in ("word_search", PROMPT_WORDS, "question_vector"):
            assert words.encode() not in stored[-1] and words not in json.dumps(told)
    finally:
        server.client.delete(f"{API}/conversations", headers=server.ann)


def test_the_trace_is_the_same_with_the_steps_next_to_it(server):
    alone = server.search(server.ann, return_steps=False, return_trace=True)["trace"]
    beside = server.search(server.ann, return_trace=True)["trace"]
    assert beside == alone and "steps" not in alone
