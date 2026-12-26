"""A question through a pipeline (``src/pipelines/run.py``): what the site gives where the pipeline is the site's own, and
what each choice changes where it is not.

The comparison with the site takes the real stages of the package ``search`` once they are there. Until then it stands on
the product's own searches. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import json
import re
from itertools import count
from types import SimpleNamespace
from typing import Any, Callable, Dict, Iterator, List, Sequence, Tuple

import numpy as np
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

import src.rag_pipeline as rag_pipeline
from src.api.app import create_app
from src.bm25_retriever import BM25Retriever
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.session import reset_engine
from src.hybrid_retriever import HybridRetriever
from src.pipelines import registry, run
from src.pipelines.contracts import (
    MEANING,
    WORDS,
    Asked,
    Enough,
    Found,
    Hit,
    NotNow,
    PassageSet,
    Refused,
    Rephrased,
    Round,
    Route,
    Sending,
)
from src.pipelines.question import rephrase
from src.pipelines.rereading import chat
from src.pipelines.spec import Pipeline, upgrade
from src.providers import ProviderError, reset_secret_store
from tests.pipelines.standins import CountedWords, ListDesk, nearest_in_order, put_in_place, sending, words_in_order
from tests.pipelines_run_parts import SHORT, Parts, WordEmbedder, library_alone, put_all_in_place, words

API = "/api/v1"
WORD = "-".join(["made", "up", "word"])
needs_models = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first",
)

QUESTIONS = [
    "Who may read a file that somebody else added?", "How is a password stored?", "What does the word search count?",
    "How long may one request take?", "What happens to the passages of a deleted file?", "Where are the vectors kept?",
    "Which colours does the site use?", "How large is a passage?", "What is reciprocal rank fusion?", "Can the server run without a login?",
    "Which models are installed?", "How do I start the server?", "What is a named index?", "Who is the admin?", "zzz qqq xxx",
]

Headers = Dict[str, str]


class Model:
    """A chat model that notes how it was asked and always answers the same."""

    name, model, config, trouble = "scripted", "scripted-1", None, None
    capabilities = SimpleNamespace(label="Scripted")

    def __init__(self) -> None:
        self.asked: List[Dict[str, Any]] = []

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, history=(), note=None):
        from src.prompting import messages

        self.asked.append(dict(prompt=prompt, context=context, max_tokens=max_tokens, temperature=temperature, history=history))
        if note is not None:
            system, user = messages(prompt, context, history)
            note.messages = [*([{"role": "system", "content": system}] if system else []), {"role": "user", "content": user}]
            note.settings = {"max_tokens": max_tokens, "temperature": temperature}
        yield "Rewritten: what about the lease?" if context is None else "It says so [1]."

    def generate(self, prompt, context=None, **how):
        return "".join(self.stream_generate(prompt, context, **how))


@pytest.fixture
def server(tmp_path, monkeypatch, database_url) -> Iterator[Callable[..., TestClient]]:
    clients: List[TestClient] = []

    def _start(real_model: bool = False, **env: str) -> TestClient:
        if not real_model:
            monkeypatch.setattr(rag_pipeline, "Embedder", WordEmbedder)
        for name, value in {
            "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_SECRET_KEY": Fernet.generate_key().decode(),
            "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"), "RAG_PIPELINES__ENABLED": "true", **env,
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_secret_store()
        client = TestClient(create_app())
        client.__enter__()
        clients.append(client)
        client.app.state.pipeline.llm = Model()  # type: ignore[attr-defined]
        return client

    reset_engine()
    yield _start
    for client in clients:
        client.__exit__(None, None, None)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _join(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WORD})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _add(client: TestClient, who: Headers, text: str, name: str) -> None:
    r = client.post(f"{API}/ingest/text", headers=who, json={"documents": [text], "metadatas": [{"document_name": name}]})
    assert r.status_code == 200, r.text


def _post(client: TestClient, who: Headers, path: str, **body: Any) -> Dict[str, Any]:
    r = client.post(f"{API}{path}", headers=who, json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _save(client: TestClient, who: Headers, pipeline: Any = None) -> str:
    r = client.post(f"{API}/pipelines", headers=who, json={"name": "Mine", "pipeline": pipeline or {}})
    assert r.status_code == 201, r.text
    return r.json()["entry"]["id"]


def _events(client: TestClient, who: Headers, **body: Any) -> List[Tuple[str, Dict[str, Any]]]:
    text = client.post(f"{API}/ask", headers=who, json={**body, "stream": True}).text
    return [(name, json.loads(data)) for name, data in re.findall(r"^event: (\w+)\ndata: (.*)$", text, re.M)]


# --------------------------------------------------------------------------- #
# As the site does it
# --------------------------------------------------------------------------- #


def _products_words(passages: PassageSet, question: str, vector: np.ndarray, rows: np.ndarray, searching: Any) -> List[Hit]:
    """The product's own word search, over the rows of the mask alone."""
    here = np.flatnonzero(rows)
    corpus = [{"text": passages.texts[row], "chunk_id": str(row), "metadata": {}} for row in here]
    found = BM25Retriever(corpus).search(question, k=min(searching.shortlist, len(here))) if corpus else []
    return [Hit(int(hit["chunk_id"]), hit["score"], {WORDS: rank}) for rank, hit in enumerate(found, 1)]


def _by_the_vector(passages: PassageSet, question: str, vector: np.ndarray, rows: np.ndarray, searching: Any) -> List[Hit]:
    here = np.flatnonzero(rows)
    alike = passages.vectors[here] @ vector
    best = np.argsort(-alike, kind="stable")[:searching.shortlist]
    return [Hit(int(here[at]), float(alike[at]), {MEANING: rank}) for rank, at in enumerate(best, 1)]


@pytest.fixture
def real_stages(monkeypatch) -> None:
    """The stages of the question's side as they are, and simple ones where nobody has written them yet."""
    stand_ins = {
        **Parts().paths(), "src.pipelines.searching.look:words": _products_words, "src.pipelines.searching.look:meaning": _by_the_vector,
    }
    for path, part in stand_ins.items():
        if registry.load(path) is None:
            put_in_place(monkeypatch, path, part)


@pytest.fixture
def equals_in_order(monkeypatch) -> None:
    """In the library's own search too, which leaves it to the processor which of them comes first."""
    monkeypatch.setattr(BM25Retriever, "search", words_in_order)
    monkeypatch.setattr(HybridRetriever, "nearest", nearest_in_order)


def _library_of_docs(client: TestClient) -> Tuple[Headers, Headers]:
    """Two people with some files each: the project's own documents."""
    ann, bob = _join(client, "ann"), _join(client, "bob")
    docs = {name: (PROJECT_ROOT / name).read_text(encoding="utf-8") for name in ("README.md", "PRODUCT.md", "DESIGN.md", "DEPLOYMENT.md")}
    for who, names in ((ann, ("README.md", "DESIGN.md")), (bob, ("PRODUCT.md", "DEPLOYMENT.md")), (ann, ("PRODUCT.md",))):
        for name in names:
            _add(client, who, docs[name], name)
    return ann, bob


def _cosines_taken_out(steps: Dict[str, Any]) -> List[float]:
    return [passage.pop("score") for one in steps["meaning_search"]["lists"] for passage in one["passages"]]


def _but(answer: Dict[str, Any], *keys: str) -> Dict[str, Any]:
    return {key: value for key, value in answer.items() if key not in ("request_id", *keys)}


@pytest.mark.parametrize("real_model", [False, pytest.param(True, marks=needs_models)], ids=["vectors of words", "the real model"])
def test_a_pipeline_with_the_servers_settings_answers_as_the_site_does(server, real_stages, equals_in_order, real_model):
    """The same passages in the same order, with the same places and scores, the same steps, the same prompt. Two things can differ, both
    settled in src/pipelines/searching/look.py: which of two equals comes first, and the last digit of the cosines in the steps."""
    client = server(real_model, RAG_AUTH__ADMIN_EMAILS="ada@example.com")  # members are told no times, which differ
    ann, bob = _library_of_docs(client)
    model = client.app.state.pipeline.llm  # type: ignore[attr-defined]
    mine = {id(ann): _save(client, ann), id(bob): _save(client, bob)}
    for number, question in enumerate(QUESTIONS):
        for who in (ann, bob):
            body = {"query": question, "k": (5, 3, 12)[number % 3], "return_steps": True, "return_trace": True}
            site, own = _post(client, who, "/search", **body), _post(client, who, "/search", **body, pipeline=mine[id(who)])
            assert own["results"] == site["results"] and own["trace"] == site["trace"], question
            three = {name: own["steps"].pop(name) for name in ("narrowed", "chosen", "rounds")}
            assert _cosines_taken_out(own["steps"]) == pytest.approx(_cosines_taken_out(site["steps"]), abs=2e-7), question
            assert own["steps"] == site["steps"], question
            assert {step["ran"] for step in three.values()} == {False} and {step["reason"] for step in three.values()} == {"not_chosen"}

    history = [{"question": "What is a lease?", "answer": "A contract [1]."}]
    for earlier in ([], history):
        body = {"query": QUESTIONS[0], "k_docs": 3, "return_steps": True, "history": earlier}
        site, asked_by_site = _post(client, ann, "/ask", **body), model.asked[-1]
        own, asked_by_own = _post(client, ann, "/ask", **body, pipeline=mine[id(ann)]), model.asked[-1]
        assert asked_by_own == asked_by_site and asked_by_own["max_tokens"] == 512
        for name in ("narrowed", "chosen", "rounds"):
            own["steps"].pop(name)
        assert _cosines_taken_out(own["steps"]) == pytest.approx(_cosines_taken_out(site["steps"]), abs=2e-7)
        assert _but(own, "metrics", "spent") == _but(site, "metrics", "spent")  # both hold times
        streamed = [_events(client, ann, **body, **more) for more in ({}, {"pipeline": mine[id(ann)]})]
        assert model.asked[-1] == asked_by_site
        kinds = [[name for name, _ in events] for events in streamed]
        assert kinds[0] == kinds[1] == ["sources", "steps", "steps", "token", "steps", "done"]
        assert _but(dict(streamed[0])["sources"]) == _but(dict(streamed[1])["sources"])


def test_as_the_site_does_it_with_a_shortlist_and_a_constant_of_the_admins(server, real_stages, equals_in_order):
    client = server(RAG_RETRIEVAL__CANDIDATES_PER_MODALITY="6", RAG_RETRIEVAL__RRF_K="20", RAG_CHUNKER__CHUNK_SIZE="300")
    ann, _ = _library_of_docs(client)
    server_says = client.get(f"{API}/pipelines", headers=ann).json()["server"]
    assert (server_says["cutting"]["size"], server_says["searching"]["shortlist"]) == (300, 6)
    for question in QUESTIONS[:6]:
        site = _post(client, ann, "/search", query=question, k=8)
        assert _post(client, ann, "/search", query=question, k=8, draft=server_says)["results"] == site["results"]


def test_a_request_without_a_pipeline_goes_the_way_it_did(server, monkeypatch):
    client = server()
    ann, _ = _library_of_docs(client)
    monkeypatch.setattr(run, "_Search", lambda *_: pytest.fail("it went through a pipeline"))
    assert _post(client, ann, "/search", query=QUESTIONS[0])["results"] and _post(client, ann, "/ask", query=QUESTIONS[0])["answer"]


# --------------------------------------------------------------------------- #
# What a pipeline changes
# --------------------------------------------------------------------------- #

LEASE = "The lease begins on 1 March 2024. The rent is 900 euros. Cats are allowed."
NOTES = "Maria called about the dog. The boiler was repaired for 340 euros."


@pytest.fixture
def parts(monkeypatch) -> Parts:
    return put_all_in_place(monkeypatch)


class Two:
    """A server with two files of Ann's, and a way to ask it."""

    def __init__(self, client: TestClient) -> None:
        self.client, self.ann = client, _join(client, "ann")
        _add(client, self.ann, LEASE, "lease.txt")
        _add(client, self.ann, NOTES, "notes.txt")
        self.model: Model = client.app.state.pipeline.llm  # type: ignore[attr-defined]

    def search(self, draft: Dict[str, Any], query: str = "What is the rent?", **more: Any) -> Dict[str, Any]:
        return _post(self.client, self.ann, "/search", query=query, draft=draft, return_steps=True, **more)

    def refused(self, draft: Dict[str, Any]) -> Tuple[int, Dict[str, Any]]:
        r = self.client.post(f"{API}/search", headers=self.ann, json={"query": "rent", "draft": draft})
        return r.status_code, r.json()


@pytest.fixture
def two(server, parts) -> Two:
    return Two(server())


def _names(found: Dict[str, Any]) -> List[str]:
    return [result["document_name"] for result in found["results"]]


def test_the_pipeline_says_how_many_unless_the_request_does(two):
    assert len(two.search({"sent": {"count": 1}})["results"]) == 1
    assert len(two.search({"sent": {"count": 1}}, k=2)["results"]) == 2
    assert two.search({"sent": {"count": 1}})["steps"]["sent_on"]["k"] == 1


@pytest.mark.parametrize("by, ran, other", [("words", "word_search", "meaning_search"), ("meaning", "meaning_search", "word_search")])
def test_one_search_alone(two, by, ran, other):
    steps = two.search({"searching": {"by": by}})["steps"]
    assert steps[ran]["ran"] and steps["merge"]["passages"]
    assert (steps[other]["ran"], steps[other]["reason"]) == (False, "not_chosen")  # and not that there was nothing to read


def test_only_some_files_and_the_step_says_what_was_left_out(two):
    [notes] = {r["doc_id"] for r in two.search({})["results"] if r["document_name"] == "notes.txt"}
    found = two.search({"searching": {"only": {"documents": [notes]}}, "sent": {"count": 5}})
    assert _names(found) == ["notes.txt"]
    assert found["steps"]["narrowed"] == {
        "ran": True, "reason": None, "by": [{"setting": "searching.only.documents", "count": 1}], "searched": 1, "of": 2,
    }
    nothing = two.search({"searching": {"only": {"names_year": 1850}}})
    assert nothing["results"] == [] and nothing["steps"]["narrowed"]["searched"] == 0


def test_a_filter_that_leaves_nothing_says_so_and_asks_no_model(two):
    id_ = _save(two.client, two.ann, {"searching": {"only": {"names_year": 1850}}})
    answer = _post(two.client, two.ann, "/ask", query="What is the rent?", pipeline=id_)
    assert answer["answer"] == run.NOTHING_LEFT and two.model.asked == []
    assert dict(_events(two.client, two.ann, query="What is the rent?", pipeline=id_))["error"]["message"] == run.NOTHING_LEFT


def test_copies_are_left_out_of_what_may_be_read(two, monkeypatch):
    given: List[Tuple[int, int]] = []

    def exact(passages: PassageSet, rows: np.ndarray, per_cent: int) -> np.ndarray:
        given.append((int(rows.sum()), per_cent))
        return np.ones(len(rows), dtype=bool) & (np.arange(len(rows)) != 0)  # it cannot put a row in that was not there

    put_in_place(monkeypatch, "src.pipelines.copies:exact", exact)
    steps = two.search({"copies": {"exact": True}})["steps"]
    assert given == [(2, 100)] and steps["narrowed"]["by"] == [{"setting": "copies.exact", "count": 1}]


def test_the_question_is_tidied_by_rules_before_it_is_searched_for(two, monkeypatch):
    put_in_place(monkeypatch, "src.pipelines.question.rules:clean_up", lambda question, said: question.replace("um ", ""))
    put_in_place(monkeypatch, "src.pipelines.question.rules:abbreviations", lambda question, said: question.replace("rt", said.abbreviations["rt"]))
    steps = two.search({"question": {"clean_up": True, "abbreviations": {"rt": "rent"}}}, query="um the rt")["steps"]
    assert (steps["question"]["asked"], steps["question"]["searched"]) == ("um the rt", "the rent")
    assert steps["word_search"]["lists"][0]["query"] == "the rent"


def test_a_route_can_say_which_files_or_that_no_search_is_needed(two, monkeypatch):
    routes: List[Route] = []
    put_in_place(monkeypatch, "src.pipelines.question.rules:route", lambda question, passages, rows: routes[-1])
    [notes] = {r["doc_id"] for r in two.search({})["results"] if r["document_name"] == "notes.txt"}
    routes.append(Route(documents=frozenset({notes, "doc_of_somebody_else"})))
    assert _names(two.search({"question": {"route": "rules"}})) == ["notes.txt"]
    routes.append(Route(search=False))
    id_ = _save(two.client, two.ann, {"question": {"route": "rules"}})
    assert _post(two.client, two.ann, "/ask", query="Hello!", pipeline=id_)["answer"] == run.NO_SEARCH_NEEDED


# ---- The chat model in the search ---- #


def _desk(monkeypatch: pytest.MonkeyPatch, *replies: Any) -> ListDesk:
    desk = ListDesk(*replies)
    put_in_place(monkeypatch, registry.FOR_A_QUESTION.path, lambda library, user: desk)
    return desk


def _rephrase(question: str, said: Any, desk: Any) -> Rephrased:
    reply = desk.ask("question", "Reword.", question, form={"type": "object"})
    return Rephrased(**reply.form) if reply.form else Rephrased(problem="The reply did not fit.")


def test_other_wordings_parts_and_an_imagined_answer_are_searched_for_in_one_go(two, monkeypatch):
    put_in_place(monkeypatch, "src.pipelines.question.rephrase:rephrase", _rephrase)
    desk = _desk(monkeypatch, {"wordings": ("cost of the flat",), "parts": ("cats",), "wider": "housing", "imagined": ("It is 900 euros.",)})
    found = two.search({"question": {"wordings": 2, "parts": 2, "wider": True, "imagined": 1}, "sent": {"count": 5}})
    steps = found["steps"]
    assert desk.purposes == ["question"]
    assert [one["label"] for one in steps["meaning_search"]["lists"]] == [
        "vector:original", "vector:variant_1", "vector:part_1", "vector:wider", "vector:hyde_0"]
    assert [one["label"] for one in steps["word_search"]["lists"]] == ["bm25:original", "bm25:variant_1", "bm25:part_1", "bm25:wider"]
    assert steps["question"]["reworded"]["methods"] == ["multi_query", "hyde", "wider", "parts"]
    assert steps["question"]["reworded"]["imagined_answers"] == ["It is 900 euros."]
    best = steps["merge"]["passages"][0]
    assert best["score"] == pytest.approx(sum(1 / (60 + rank) for rank in best["ranks"].values()))  # as one merge of all lists


def test_a_reply_that_does_not_fit_leaves_the_question_as_it_was(two, monkeypatch):
    put_in_place(monkeypatch, "src.pipelines.question.rephrase:rephrase", _rephrase)
    _desk(monkeypatch, "nonsense")
    found = two.search({"question": {"wordings": 2}})
    assert found["results"] == two.search({})["results"]
    reworded = found["steps"]["question"]["reworded"]
    assert reworded["errors"] == ["The reply did not fit."] and reworded["methods"] == []  # only what worked is named


NO_CALL = {
    "none left": (NotNow(60, "The chat model is used up for now."), "The chat model is used up for now.", "not_now"),
    "no chat model": (Refused("There is no chat model.", code="no_chat_model", status=503), "There is no chat model.", "failed"),
    "it fails": (ProviderError("Groq did not answer."), None, "failed"),  # its own words can repeat the prompt
}


@pytest.mark.parametrize("why", NO_CALL)
def test_a_stage_that_gets_no_reply_ends_there_and_the_search_goes_on(two, monkeypatch, why):
    """Rewording and sorting as they are, and a mode that lets it through, each with a desk that has nothing for it."""
    raised, told, stopped = NO_CALL[why]

    def find(asked: Asked, straight: Any) -> Found:
        asked.desk.ask("steps", "", "")
        raise AssertionError("not reached")

    put_in_place(monkeypatch, "src.pipelines.modes.step_by_step:find", find)
    plain = two.search({})
    assert "problem" not in plain["steps"]["second_reading"]
    desk = _desk(monkeypatch, raised)
    reworded = two.search({"question": {"wordings": 2}})
    assert reworded["results"] == plain["results"] and desk.purposes == ["question"]
    said = reworded["steps"]["question"]["reworded"]
    assert said["errors"] == [told or rephrase.NOT_ASKED] and said["methods"] == []
    desk = _desk(monkeypatch, raised)
    read = two.search({"second_reading": {"by": "chat_model"}})
    assert read["results"] == plain["results"] and desk.purposes == ["rereading"]
    second = read["steps"]["second_reading"]
    assert (second["ran"], second["reason"], second["problem"]) == (False, "not_sent", told or chat.NOT_ASKED)
    _desk(monkeypatch, raised)
    step_by_step = two.search({"steps": {"mode": "step_by_step"}})
    assert step_by_step["results"] == plain["results"] and step_by_step["steps"]["rounds"]["stopped"] == stopped


def test_a_question_has_its_calls_and_no_more_whatever_the_desk_lets_through(server, parts, monkeypatch):
    """One beside that for the answer. A call that was refused is not one of them. The desk of a run has no bound of its own."""
    two = Two(server(RAG_PIPELINES__MOST_CALLS="2"))
    draft = {"question": {"wordings": 1}, "second_reading": {"by": "chat_model"}}
    desk = _desk(monkeypatch, NotNow(60, "None left."), {"order": [2, 1]})
    steps = two.search(draft)["steps"]
    assert desk.purposes == ["question", "rereading"] and steps["second_reading"]["ran"]
    put_in_place(monkeypatch, "src.pipelines.question.rephrase:rephrase", _rephrase)
    desk = _desk(monkeypatch, {"wordings": ("cost of the flat",)}, {"order": [2, 1]})
    steps = two.search(draft)["steps"]
    assert desk.purposes == ["question"] and steps["question"]["reworded"]["ran"]
    assert (steps["second_reading"]["ran"], steps["second_reading"]["problem"]) == (False, chat.NO_CALLS)


BOTH = {"vectors": {"model": "bge-small-en-v1.5"}, "second_reading": {"by": "reader"}}
ONE_FITS = "This pipeline needs two extra models in memory, and this site holds one. "


@pytest.mark.parametrize("own_reader, way_out", [
    (False, "Choose the site's own vectors, or do without a second reader."),
    (True, "Choose the site's own second reader, or the site's own vectors."),
])
def test_a_pipeline_with_more_models_than_the_server_holds_is_refused_wherever_one_with_a_problem_is(
    server, parts, monkeypatch, own_reader, way_out,
):
    put_in_place(monkeypatch, "src.pipelines.rereading.models:reader", lambda *_: pytest.fail("it was loaded"))
    put_in_place(monkeypatch, "src.pipelines.rereading.models:small_reader", lambda *_: pytest.fail("it was loaded"))
    put_in_place(monkeypatch, "src.pipelines.rereading.models:ready", lambda option: True)
    two = Two(server(RAG_PIPELINES__EXTRA_MODELS="1", RAG_RERANKER__ENABLED=str(own_reader).lower()))
    needs_two = {**BOTH, "second_reading": {"by": "small_reader"}}  # whether or not the site has its own reader on
    problem = {"field": "second_reading.by", "message": ONE_FITS + way_out}
    assert _post(two.client, two.ann, "/pipelines/check", pipeline=needs_two)["problems"] == [problem]
    id_ = _save(two.client, two.ann, needs_two)  # it can be kept, as any that cannot be used here
    status, said = two.refused(needs_two)
    assert (status, said["code"], said["message"], said["details"]) == (422, "cannot_be_used", problem["message"], {"field": problem["field"]})
    asked = two.client.post(f"{API}/ask", headers=two.ann, json={"query": "rent", "pipeline": id_})
    made = two.client.post(f"{API}/pipelines/{id_}/make", headers=two.ann)
    for r, code in ((asked, "cannot_be_used"), (made, "cannot_be_made")):
        assert (r.status_code, r.json()["code"], r.json()["message"]) == (422, code, problem["message"])
    assert two.model.asked == []
    for fits in ({**BOTH, "second_reading": {"by": "off"}}, {"second_reading": {"by": "small_reader"}}, *([BOTH] if own_reader else [])):
        assert _post(two.client, two.ann, "/pipelines/check", pipeline=fits)["problems"] == []


def test_a_copy_of_ones_own_holds_two(two, monkeypatch):
    put_in_place(monkeypatch, "src.pipelines.rereading.models:ready", lambda option: True)
    assert _post(two.client, two.ann, "/pipelines/check", pipeline=BOTH)["problems"] == []


def test_the_sites_own_reader_is_opened_before_a_pipeline_reads_with_it(two, monkeypatch):
    """Else a server that has answered no plain question yet would load it a second time, as an extra model."""
    done: List[str] = []
    monkeypatch.setattr(two.client.app.state.pipeline, "_get_reranker", lambda: done.append("opened"))
    put_in_place(monkeypatch, "src.pipelines.rereading.models:reader", lambda question, hits, *_: done.append("read") or hits)
    put_in_place(monkeypatch, "src.pipelines.rereading.models:ready", lambda option: True)
    two.search({"second_reading": {"by": "reader"}})
    assert done == ["opened", "read"]


def test_a_second_reader_that_does_not_load_is_said_and_not_passed_over(two, monkeypatch):
    def reader(*_: Any) -> None:
        raise Refused("The second reader does not load.", code="model_does_not_load", status=503)

    put_in_place(monkeypatch, "src.pipelines.rereading.models:reader", reader)
    put_in_place(monkeypatch, "src.pipelines.rereading.models:ready", lambda option: True)
    status, said = two.refused({"second_reading": {"by": "reader"}})
    assert (status, said["code"], said["message"]) == (503, "model_does_not_load", "The second reader does not load.")


def test_a_search_that_is_refused_says_why_to_a_program_too(two):
    """In a stream it comes as an event, since the answer has begun."""
    id_ = _save(two.client, two.ann, {"cutting": {"size": 200, "overlap": 0}})
    said = dict(_events(two.client, two.ann, query="What is the rent?", pipeline=id_))["error"]
    assert (said["code"], said["message"], said["details"]) == ("not_made", run.NOT_MADE, None)


def test_a_second_reading_sorts_the_best_again_and_only_what_it_read_is_sent(two, monkeypatch):
    given: List[Any] = []

    def reader(question: str, hits: List[Hit], passages: PassageSet, chosen: Any, desk: Any) -> List[Hit]:
        given.append(chosen.reads)
        return [hit._replace(score=float(place)) for place, hit in enumerate(hits[:chosen.reads])][::-1]

    put_in_place(monkeypatch, "src.pipelines.rereading.models:reader", reader)
    put_in_place(monkeypatch, "src.pipelines.rereading.models:ready", lambda option: True)
    plain, again = two.search({}), two.search({"second_reading": {"by": "reader"}})
    assert [r["chunk_id"] for r in again["results"]] == [r["chunk_id"] for r in plain["results"]][::-1]
    assert [r["rerank_score"] for r in again["results"]] == [1.0, 0.0]
    assert again["results"][0]["hybrid_score"] == plain["results"][1]["hybrid_score"]
    assert again["steps"]["second_reading"]["ran"] and again["steps"]["merge"]["kept"] == 2
    two.search({"second_reading": {"by": "reader"}}, k=15)
    two.search({"second_reading": {"by": "reader"}}, k=50)
    assert given == [10, 15, 20]  # as many as are sent, and no more than the host may read
    status, said = two.refused({"second_reading": {"by": "reader", "reads": 30}})
    assert (status, said["code"], said["details"]) == (422, "cannot_be_used", {"field": "second_reading.reads"})


# ---- What is sent, and what the model is told ---- #


def test_the_step_says_what_became_of_the_best_passages(two, monkeypatch):
    def last_first(hits: List[Hit], passages: PassageSet, rows: np.ndarray, sent: Any, cutting: Any, vector: Any) -> List[Sending]:
        first = sending(passages, hits[0].row)._replace(text=f"{passages.texts[hits[0].row]} And more.", rows=(0, 1))
        return [sending(passages, hits[1].row), first]

    put_in_place(monkeypatch, "src.pipelines.choosing:choose", last_first)
    found = two.search({"sent": {"order": "both_ends", "neighbours": 1}})
    chosen = found["steps"]["chosen"]
    assert chosen["by"] == [{"setting": "sent.neighbours", "count": 1}, {"setting": "sent.order", "count": 2}]
    assert [passage["sent"] for passage in chosen["passages"]] == ["passage", "neighbours"]
    assert chosen["characters"] == sum(len(result["text"]) for result in found["results"])
    assert found["results"][1]["text"].endswith("And more.")  # what is shown is what is sent


def test_how_near_a_passage_is_goes_by_the_vector_of_the_question_and_nothing_near_asks_no_model(two, monkeypatch):
    given: List[np.ndarray] = []

    def choose(hits, passages, rows, sent, cutting, vector=None):
        given.append(vector)
        return []

    put_in_place(monkeypatch, "src.pipelines.choosing:choose", choose)
    id_ = _save(two.client, two.ann, {"sent": {"nothing_below": 0.9}, "searching": {"by": "words"}})
    assert _post(two.client, two.ann, "/ask", query="What is the rent?", pipeline=id_)["answer"] == run.NOTHING_NEAR
    assert two.model.asked == [] and np.linalg.norm(given[0]) == pytest.approx(1)


def test_the_answers_settings_reach_the_model_and_the_sources_stay_the_words_of_the_file(two):
    id_ = _save(two.client, two.ann, {
        "answer": {"add": "Answer in one line.", "say_where_from": True, "temperature": 0.2, "max_tokens": 200}, "sent": {"count": 1},
    })
    whole = _post(two.client, two.ann, "/ask", query="What is the rent?", pipeline=id_, return_steps=True)
    streamed = _events(two.client, two.ann, query="What is the rent?", pipeline=id_)
    for asked in two.model.asked:
        assert (asked["temperature"], asked["max_tokens"]) == (0.2, 200)
        assert asked["prompt"] == "What is the rent?\n\nAbout the answer, whoever asks adds this: Answer in one line."
        [passage] = asked["context"]
        assert re.fullmatch(r"\(from lease\.txt, added on \d{4}-\d\d-\d\d\)\n" + re.escape(LEASE), passage)
    assert len(two.model.asked) == 2 and whole["sources"][0]["text"] == LEASE == dict(streamed)["sources"]["sources"][0]["text"]
    assert whole["steps"]["prompt"]["settings"] == {"max_tokens": 200, "temperature": 0.2}
    assert whole["question"] == "What is the rent?"


def test_a_follow_up_is_restated_by_as_many_turns_as_the_pipeline_says(two):
    history = [{"question": f"Question {n}?", "answer": f"Answer {n}."} for n in range(4)]
    told = {}
    for turns in (0, 1, 4):
        two.model.asked.clear()
        id_ = _save(two.client, two.ann, {"question": {"follow_up_turns": turns}})
        answer = _post(two.client, two.ann, "/ask", query="And cats?", history=history, pipeline=id_)
        told[turns] = [asked["prompt"].count("Answer ") for asked in two.model.asked if asked["context"] is None]
        assert answer["search_query"] == ("And cats?" if turns == 0 else "what about the lease?")
        assert [len(asked["history"]) for asked in two.model.asked if asked["context"]] == [4]  # the answer has all of it, as ever
    assert told == {0: [], 1: [1], 4: [4]}


# ---- Modes ---- #


def test_a_mode_gets_the_straight_search_and_its_rounds_are_told(two, monkeypatch):
    def find(asked: Asked, straight: Any) -> Found:
        first = straight(asked.question)
        asked.desk.ask("steps", "What is missing?", asked.question)
        second = straight("Cats", rows=asked.passages.documents == asked.passages.documents[0])
        return second._replace(rounds=(Round(asked.question, "the question itself", len(first.hits)), Round("Cats", "what is missing", 0)))

    put_in_place(monkeypatch, "src.pipelines.modes.look_again:find", find)
    desk = _desk(monkeypatch, "cats")
    found = two.search({"steps": {"mode": "look_again"}})
    rounds = found["steps"]["rounds"]
    assert (rounds["mode"], rounds["calls"], rounds["stopped"]) == ("look_again", 1, "done") and desk.purposes == ["steps"]
    assert [each["why"] for each in rounds["rounds"]] == ["the question itself", "what is missing"]
    assert [one["label"] for one in found["steps"]["word_search"]["lists"]] == ["bm25:original", "bm25:round_2"]
    assert len({result["doc_id"] for result in found["results"]}) == 1
    assert "latency_ms" in rounds or found["steps"]["timings"] == "withheld"


def test_a_mode_that_runs_out_of_calls_still_gives_what_the_straight_search_finds(two, monkeypatch):
    def find(asked: Asked, straight: Any) -> Found:
        asked.desk.ask("steps", "", "")
        raise AssertionError("not reached")

    put_in_place(monkeypatch, "src.pipelines.modes.step_by_step:find", find)
    _desk(monkeypatch)  # a desk without a reply raises Enough
    found = two.search({"steps": {"mode": "step_by_step"}})
    assert found["results"] and found["steps"]["rounds"]["stopped"] == "calls"


def test_whatever_a_mode_gives_back_nothing_unreadable_comes_out(server, parts, monkeypatch):
    """The set of a person holds only what they may read. This is for a mask that the request itself makes smaller."""
    two = Two(server())

    def find(asked: Asked, straight: Any) -> Found:
        rows = range(len(asked.passages))
        return Found([Hit(row, 1.0, {}) for row in rows], [sending(asked.passages, row) for row in rows])

    put_in_place(monkeypatch, "src.pipelines.modes.names:find", find)
    [notes] = {r["doc_id"] for r in two.search({})["results"] if r["document_name"] == "notes.txt"}
    assert _names(two.search({"steps": {"mode": "names"}}, document_ids=[notes])) == ["notes.txt"]


# --------------------------------------------------------------------------- #
# A set of its own
# --------------------------------------------------------------------------- #


def test_a_pipeline_that_cuts_in_its_own_way_is_refused_until_its_passages_are_made_and_then_searches_those(two, parts):
    _add(two.client, two.ann, words(120), "long.txt")
    status, said = two.refused(SHORT)
    assert (status, said["code"], said["message"]) == (409, "not_made", run.NOT_MADE)
    id_ = _save(two.client, two.ann, SHORT)
    r = two.client.post(f"{API}/ask", headers=two.ann, json={"query": "rent", "pipeline": id_})
    assert (r.status_code, r.json()["code"]) == (409, "not_made")
    while _post(two.client, two.ann, f"/pipelines/{id_}/make")["state"] == "making":
        pass
    found = _post(two.client, two.ann, "/search", query="w0000100", pipeline=id_, return_steps=True)
    best = found["results"][0]
    assert "w0000100" in best["text"] and len(best["text"]) <= 200 and best["document_name"] == "long.txt"
    assert best["metadata"]["chunk_index"] == best["chunk_index"] > 0 and best["page_number"] is not None
    # Its id is that of no passage of the library: a conversation that is opened later shows none of the wrong words.
    assert two.client.app.state.pipeline.passages(best["metadata"].get("owner_id"), [best["chunk_id"]]) == {}  # type: ignore[attr-defined]
    assert two.search(SHORT, query="w0000100")["results"] == found["results"]  # a draft that cuts the same


_TALKS = count()


def _on_another_device(two: Two, who: Headers, *chunk_ids: str) -> List[str]:
    """The words of the passages of a saved conversation, as a browser gets them that has none of it."""
    sources = [{"chunk_id": id_, "doc_id": id_.partition(":")[0], "hybrid_score": 0.03} for id_ in chunk_ids]
    turn = {"id": "t1", "question": "Where?", "mode": "answer", "answer": "There [1].", "state": "done", "sources": sources}
    talk_id = f"c{next(_TALKS)}"  # one that is deleted does not come back
    _post(two.client, who, "/conversations/sync", changed=[{"id": talk_id, "at": 1_000, "turns": [turn]}])
    [talk] = _post(two.client, who, "/conversations/sync")["conversations"]
    r = two.client.delete(f"{API}/conversations/{talk_id}", headers=who)
    assert r.status_code == 200
    assert all(one["cut_since"] is False and one["begins_mid_word"] is False for one in talk["turns"][0]["sources"])
    return [one["text"] for one in talk["turns"][0]["sources"]]


def _ready(two: Two, who: Headers, pipeline: Any) -> str:
    id_ = _save(two.client, who, pipeline)
    while _post(two.client, who, f"/pipelines/{id_}/make")["state"] == "making":
        pass
    return id_


def test_a_saved_conversation_has_the_words_of_passages_that_a_pipeline_cut_for_whoever_may_read_them(two, parts):
    _add(two.client, two.ann, words(120), "long.txt")
    id_ = _ready(two, two.ann, SHORT)
    found = _post(two.client, two.ann, "/search", query="w0000100 rent", pipeline=id_, k=20)["results"]
    ids = [one["chunk_id"] for one in found]
    assert len(ids) > 5 and all(id_.count(":") == 3 for id_ in ids)
    assert _on_another_device(two, two.ann, *ids) == [one["text"] for one in found]
    # Of an id that names no passage as it is now there are no words, and not those of another.
    doc_id, place, text, key = ids[0].split(":")
    wrong = [f"{doc_id}:{place}:{'0' * 8}:{key}", f"{doc_id}:9999:{text}:{key}", f"{doc_id}:{place}:{text}:{'0' * 8}", f"nobody:0:{text}:{key}"]
    assert _on_another_device(two, two.ann, *wrong) == [""] * 4

    bob = _join(two.client, "bob")
    _add(two.client, bob, "Bob's own.", "his.txt")
    assert _on_another_device(two, bob, *ids) == [""] * len(ids)
    _ready(two, bob, SHORT)  # nor with the same way of cutting
    assert _on_another_device(two, bob, *ids) == [""] * len(ids)

    lease = {one["document_name"]: one["doc_id"] for one in found}["lease.txt"]
    assert two.client.delete(f"{API}/documents/{lease}", headers=two.ann).status_code == 200
    assert _on_another_device(two, two.ann, *ids) == ["" if one["doc_id"] == lease else one["text"] for one in found]
    r = two.client.delete(f"{API}/pipelines/{id_}", headers=two.ann)
    assert r.status_code == 200 and _on_another_device(two, two.ann, *ids) == [""] * len(ids)  # its passages went with it


def test_files_that_are_not_made_yet_are_told_and_the_others_are_searched(two):
    id_ = _save(two.client, two.ann, SHORT)
    while _post(two.client, two.ann, f"/pipelines/{id_}/make")["state"] == "making":
        pass
    assert "not_made" not in _post(two.client, two.ann, "/search", query="rent", pipeline=id_, return_steps=True)["steps"]["narrowed"]
    _add(two.client, two.ann, "A third file about rent.", "third.txt")
    found = _post(two.client, two.ann, "/search", query="rent", pipeline=id_, return_steps=True, k=9)
    assert "third.txt" not in _names(found) and found["steps"]["narrowed"]["not_made"] == 1


# --------------------------------------------------------------------------- #
# For the other packages: run.search
# --------------------------------------------------------------------------- #


def test_the_search_for_measuring_gives_places_everything_that_was_ranked_and_the_times(server, parts, monkeypatch):
    client = server()
    ann = _join(client, "ann")
    _add(client, ann, f"{LEASE} {words(100)}", "lease.txt")
    library = client.app.state.pipeline  # type: ignore[attr-defined]
    [user_id] = library._library.owned
    outcome = registry.SEARCH()(library, Pipeline(), "What is the rent?", viewer=user_id, desk=ListDesk(), k=1)
    assert len(outcome.results) == 1 < len(outcome.found.hits)
    starts, ends = outcome.passages.places.T
    assert starts[0] == 0 and (ends > starts).all() and (np.diff(starts) > 0).all()  # each found after the one before it
    assert set(outcome.stages) >= {"question", "searching", "sent"} and all(ms >= 0 for ms in outcome.stages.values())
    nobody = registry.SEARCH()(library, Pipeline(), "What is the rent?", viewer=None, desk=ListDesk())
    assert nobody.results == [] and len(nobody.passages) == 0


def test_a_choice_that_is_not_there_yet_is_refused_before_anything_is_done(server, parts, monkeypatch):
    client = server()
    _add(client, _join(client, "ann"), LEASE, "lease.txt")
    monkeypatch.setattr(registry.Option, "there", lambda option: option.id not in ("sent.variety", "cutting.sentences"))
    library = client.app.state.pipeline  # type: ignore[attr-defined]
    with pytest.raises(Refused) as refused:
        run.search(library, upgrade({"sent": {"variety": 0.7}}), "rent", viewer=None, desk=ListDesk())
    assert (refused.value.code, refused.value.details) == ("cannot_be_used", {"field": "sent.variety"})
    run.search(library, Pipeline(), "rent", viewer=None, desk=ListDesk())  # how the library was cut is the server's affair


def test_the_library_as_a_set_is_put_together_once_and_again_only_when_ones_own_files_change(server, parts, monkeypatch):
    client = server()
    ann, bob = _join(client, "ann"), _join(client, "bob")
    _add(client, ann, LEASE, "lease.txt")
    made: List[Sequence[str]] = []
    put_in_place(monkeypatch, registry.WORD_INDEX.path, lambda texts: made.append(texts) or CountedWords(texts))
    for _ in range(3):
        _post(client, ann, "/search", query="rent", draft={})
    assert made == [[LEASE]]
    _add(client, bob, NOTES, "notes.txt")
    _post(client, ann, "/search", query="rent", draft={})
    assert len(made) == 1  # what somebody else adds costs her nothing, and her time does not tell of it
    _add(client, ann, NOTES, "notes.txt")
    _post(client, ann, "/search", query="rent", draft={})
    assert made[1:] == [[LEASE, NOTES]]


def test_enough_from_the_first_call_leaves_the_question_as_it_is(two, monkeypatch):
    _desk(monkeypatch, Enough())
    steps = two.search({"question": {"wordings": 1}})["steps"]
    assert steps["question"]["reworded"]["errors"] and steps["merge"]["ran"]


def test_a_library_of_a_server_of_its_own_gives_the_same(server, parts, monkeypatch):
    client = server()
    ann = _join(client, "ann")
    _add(client, ann, LEASE, "lease.txt")
    other = library_alone(monkeypatch)
    [user_id] = other._library.owned
    here = client.app.state.pipeline  # type: ignore[attr-defined]
    results = [run.search(library, Pipeline(), "rent", viewer=user_id, desk=ListDesk()).results for library in (here, other)]
    assert results[0] == results[1] != []
