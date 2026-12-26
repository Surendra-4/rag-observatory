"""The modes with the real search, the real desk and the real choice of what is sent, over the API and with the limits of the
hosted site. The vectors are made from words and the chat model is a stand-in, so nothing outside is asked. It runs once the
packages ``run``, ``search`` and ``desk`` are there. Postgres with ``RAG_TEST_DATABASE_URL``."""

from __future__ import annotations

import json
import re
import threading
from types import SimpleNamespace
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence, Union

import numpy as np
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import select

import src.rag_pipeline as rag_pipeline
from src.api.app import create_app
from src.config import reset_settings_cache
from src.db.models import User
from src.db.session import reset_engine, session_scope
from src.pipelines import registry, run
from src.pipelines.modes import asking
from src.pipelines.modes.model_decides import AT_ONCE
from src.pipelines.spec import upgrade
from src.providers import ProviderUnavailableError, reset_secret_store
from tests.pipelines.standins import WordVectors

pytestmark = pytest.mark.skipif(
    any(part.if_there() is None for part in (registry.SEARCH, registry.THROUGH, registry.WORD_INDEX, registry.FOR_A_QUESTION)),
    reason="the other packages are not there yet",
)

API = "/api/v1"
WORD = "-".join(["made", "up", "word"])
MODES = ("files_first", "names", "look_again", "step_by_step", "model_decides")
ASK = ("look_again", "step_by_step", "model_decides")
WHERE = "In which town is the landlord of the house in Elm Street?"
ANNS = {
    "house.txt": "The landlord of the house in Elm Street is Tom Brown.",
    "people.txt": "Tom Brown moved to Vienna in 2021.",
    "rent.txt": "The rent is 900 euros and is due on the first day of each month.",
    "garden.txt": "The garden has a gate that does not close any more.",
    "pets.txt": "Cats are allowed. Dogs need the consent of the owner.",
}
BOBS = {"secret.txt": "Tom Brown moved to a town that nobody is to know: the landlord of the house in Elm Street hides in Graz."}


class Embedder:
    """Stands in for ``src.embedder.Embedder``."""

    device, dimension, query_prefix, passage_prefix = "cpu", WordVectors.numbers, "", ""

    def __init__(self, model_name: Optional[str] = None, **_: Any) -> None:
        self.model_name, self.normalize = model_name or "all-MiniLM-L6-v2", True

    def encode(self, texts: Union[str, Sequence[str]], **_: Any) -> np.ndarray:
        return WordVectors()([texts] if isinstance(texts, str) else list(texts))


class Model:
    """A chat model that says ``says(n)`` to the n-th call of a mode, and answers every question alike. ``calls`` is what it was
    asked in all, in order: "steps", "rereading", "follow_up" or "answer"."""

    name, model, config, trouble, lacks_key = "groq", "openai/gpt-oss-120b", None, None, False
    capabilities = SimpleNamespace(label="Groq")

    def __init__(self) -> None:
        self.says: Callable[[int], Any] = lambda n: {"searches": []}
        self.calls: List[str] = []
        self.read: List[str] = []  # what the calls of a mode were given

    def _noted(self, what: str, note: Any, user: str) -> None:
        self.calls.append(what)
        if note is not None:
            note.messages, note.model, note.tokens = [{"role": "user", "content": user}], self.model, {"prompt": 100, "answer": 10}

    def reply(self, system: str, user: str, *, form: Any = None, max_tokens: int = 512, temperature: float = 0.2, note: Any = None) -> str:
        if "order" in (form or {}).get("properties", {}):  # to sort what a search found: the other way round
            self._noted("rereading", note, user)
            return json.dumps({"order": list(range(len(re.findall(r"^\[\d+\] ", user, re.M)), 0, -1))})
        said = self.says(self.calls.count("steps"))
        self.read.append(user)
        self._noted("steps", note, user)
        if isinstance(said, Exception):
            raise said
        return said if isinstance(said, str) else json.dumps(said)

    def stream_generate(self, prompt: str, context: Any = None, *args: Any, note: Any = None, **how: Any) -> Iterator[str]:
        self._noted("follow_up" if context is None else "answer", note, prompt)
        yield WHERE if context is None else "It says so [1]."

    def generate(self, prompt: str, context: Any = None, *args: Any, **how: Any) -> str:
        return "".join(self.stream_generate(prompt, context, *args, **how))


class Site:
    """A server with the files of two people on it."""

    def __init__(self, client: TestClient) -> None:
        self.client = client
        self.model = client.app.state.pipeline.llm = Model()  # type: ignore[attr-defined]
        self.who = {name: self._join(name, files) for name, files in (("bob", BOBS), ("ann", ANNS))}

    def _join(self, name: str, files: Dict[str, str]) -> Dict[str, str]:
        r = self.client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WORD})
        who = {"Authorization": f"Bearer {r.json()['access_token']}"}
        for file, text in files.items():
            r = self.client.post(f"{API}/ingest/text", headers=who, json={"documents": [text], "metadatas": [{"document_name": file}]})
            assert r.status_code == 200, r.text
        return who

    def checked(self, pipeline: Dict[str, Any]) -> Dict[str, Any]:
        r = self.client.post(f"{API}/pipelines/check", headers=self.who["ann"], json={"pipeline": pipeline})
        assert r.status_code == 200, r.text
        return r.json()

    def left(self) -> int:
        """How many calls there are today, for everyone together."""
        return self.client.get(f"{API}/budget", headers=self.who["ann"]).json()["calls"]["left"]

    def id_of(self, name: str) -> str:
        with session_scope() as db:
            return db.scalars(select(User.id).where(User.email == f"{name}@example.com")).one()

    def ask(self, mode: str, *, who: str = "ann", more: Any = None, steps: Any = None, **body: Any) -> Dict[str, Any]:
        self.model.calls.clear()
        self.model.read.clear()
        pipeline = {"steps": {"mode": mode, **(steps or {})}, **(more or {})}
        r = self.client.post(f"{API}/pipelines", headers=self.who[who], json={"name": mode, "pipeline": pipeline})
        assert r.status_code == 201, r.text
        body = {"query": WHERE, "pipeline": r.json()["entry"]["id"], "return_steps": True, **body}
        r = self.client.post(f"{API}/ask", headers=self.who[who], json=body)
        assert r.status_code == 200, r.text
        return r.json()


@pytest.fixture
def site(tmp_path, monkeypatch, database_url) -> Iterator[Site]:
    monkeypatch.setattr(rag_pipeline, "Embedder", Embedder)
    for name, value in {
        "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_SECRET_KEY": Fernet.generate_key().decode(),
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"), "RAG_PIPELINES__ENABLED": "true", "RAG_PIPELINES__MOST_CALLS": "3",
        "RAG_CHAT_BUDGET__CALLS_PER_DAY": "1000", "RAG_CHAT_BUDGET__MEASURING_PER_ACCOUNT_PER_DAY": "30",
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_secret_store()
    reset_engine()
    with TestClient(create_app()) as client:
        yield Site(client)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _sources(answer: Dict[str, Any]) -> List[str]:
    return [source["document_name"] for source in answer["sources"]]


def test_every_mode_answers_from_ones_own_files_and_tells_its_rounds(site):
    site.model.says = lambda n: {"searches": [["Tom Brown moved to", "Tom Brown town Graz"][n]]} if n < 2 else {"searches": []}
    for mode in MODES:
        answer = site.ask(mode, steps={"files": 2, "good_enough": 0.99})
        rounds = answer["steps"]["rounds"]
        assert rounds["ran"] and rounds["mode"] == mode and rounds["rounds"] and rounds["calls"] == site.model.calls.count("steps"), mode
        assert all(each["why"].endswith(".") and each["new"] >= 0 for each in rounds["rounds"])
        assert set(_sources(answer)) <= set(ANNS) and "Graz" not in json.dumps([*answer["steps"]["passages"].values(), *site.model.read])
        assert answer["sources"] or mode == "look_again"
    # Bob's question goes the same way, and finds what is his.
    assert set(_sources(site.ask("names", who="bob"))) <= set(BOBS)


def test_two_facts_in_a_row_and_what_the_answer_took(site):
    site.model.says = lambda n: {"searches": ["Tom Brown moved to"] if n == 0 else []}
    answer = site.ask("step_by_step", more={"sent": {"count": 2}})
    assert _sources(answer) == ["house.txt", "people.txt"]
    assert [each["question"] for each in answer["steps"]["rounds"]["rounds"]] == [WHERE, "Tom Brown moved to"]
    # Two passages are sent and two searches were made: the model is not asked what a third could find.
    assert [call["for"] for call in answer["spent"]["calls"]] == ["steps", "answer"] == site.model.calls
    assert answer["spent"]["under_way"] == 0


def test_never_more_than_three_calls_for_one_question(site):
    """Whatever the model says, and also where one of the three went into restating a follow-up."""
    for mode in ASK:
        for says in (
            lambda n: {"searches": [f"what about number {n}"]}, lambda n: "I would search for the garden.",
            lambda n: ProviderUnavailableError("It is away."),
        ):
            for history in ([], [{"question": "Who owns the house?", "answer": "Tom Brown."}]):
                site.model.says = says
                answer = site.ask(mode, steps={"rounds": 2, "good_enough": 0.99}, history=history, k_docs=5)
                calls = site.model.calls
                assert len(calls) <= 3 and answer["answer"] and calls.count("follow_up") == len(history), (mode, calls)
                assert calls.count("steps") == 1 or not history
                assert calls[-1] == "answer" or (mode == "look_again" and not answer["sources"])


def test_when_the_share_for_extra_steps_is_used_up_the_question_is_answered_all_the_same(site, monkeypatch):
    monkeypatch.setattr(rag_pipeline.get_settings().chat_budget, "measuring_per_account_per_day", 1)
    site.model.says = lambda n: {"searches": ["Tom Brown moved to"]}
    for mode in ASK:
        answer = site.ask(mode, steps={"good_enough": 0.99})
        assert site.model.calls[-1] == "answer" or not answer["sources"]
    assert site.model.calls == ["answer"] and "today" in answer["steps"]["rounds"]["rounds"][-1]["why"]


def test_poor_twice_and_the_answer_says_that_nothing_is_near(site):
    site.model.says = lambda n: {"searches": ["the price of tea in the harbour"]}
    answer = site.ask("look_again", steps={"good_enough": 0.99})
    assert answer["sources"] == [] and "close enough" in answer["answer"] and site.model.calls == ["steps"]
    assert "So nothing is sent." in answer["steps"]["rounds"]["rounds"][-1]["why"]


@pytest.mark.parametrize("sent", [{}, {"nothing_below": 0.0}, {"nothing_below": 0.05}, {"characters": 1000}, {"count": 1}], ids=str)
@pytest.mark.parametrize("count", [1, 2, 4])
def test_the_number_of_passages_is_the_one_the_person_asked_for(site, count, sent):
    """Whatever the pipeline says: another number, a threshold, or as many as fit into so many characters."""
    site.model.says = lambda n: {"searches": ["Tom Brown moved to"]}
    for mode in ("files_first", "names", "step_by_step", "model_decides"):
        answer = site.ask(mode, k_docs=count, steps={"files": 4}, more={"sent": sent})
        assert len(answer["sources"]) == count or (sent.get("nothing_below") and len(answer["sources"]) < count), mode
        assert len(answer["steps"]["rounds"]["rounds"]) <= count  # no more searches than places


def test_a_limit_in_characters_holds_for_all_the_searches_together(site):
    """The five files of Ann's have 268 characters. All of them fit, so a second search is made, and each stands once."""
    site.model.says = lambda n: {"searches": ["Tom Brown moved to"] if n == 0 else []}
    answer = site.ask("step_by_step", more={"sent": {"characters": 1000}})
    assert sorted(_sources(answer)) == sorted(ANNS) and len(answer["steps"]["rounds"]["rounds"]) == 2


# ---- What the steps say of more than one search ---- #


def test_no_two_lists_have_one_name_and_the_merge_says_of_which_search_it_is(site):
    site.model.says = lambda n: {"searches": [["Tom Brown moved to", "the gate of the garden"][n]]} if n < 2 else {"searches": []}
    for mode, last, count in (("names", 2, 2), ("look_again", 2, 3), ("step_by_step", 3, 3), ("model_decides", 2, 3)):
        steps = site.ask(mode, steps={"good_enough": 0.99}, more={"sent": {"count": count}})["steps"]
        for step in ("meaning_search", "word_search"):
            labels = [one["label"].partition(":")[2] for one in steps[step]["lists"]]
            assert labels == [("round_1" if mode == "model_decides" else "original"), "round_2", "round_3"][:last], (mode, labels)
        assert steps["meaning_search"]["question_vector"]["text"] == steps["rounds"]["rounds"][0]["question"]
        merge, found = steps["merge"], [name for step in ("meaning_search", "word_search") for name in steps[step]["lists"]]
        assert merge["ran"] and merge["reason"] is None and merge["of_search"] == len(steps["rounds"]["rounds"]) == last
        ranked = {passage["chunk_id"] for one in found if one["label"].endswith(f"round_{last}") for passage in one["passages"]}
        assert {passage["chunk_id"] for passage in merge["passages"]} == ranked and 0 < merge["kept"] <= len(ranked)
    for mode in ("straight", "files_first"):  # one search, and nothing to say about which
        assert "of_search" not in site.ask(mode)["steps"]["merge"]


def test_a_last_search_that_finds_nothing_leaves_the_merge_of_the_one_before(site):
    site.model.says = lambda n: {"searches": ["xylophone"] if n == 0 else []}
    more = {"searching": {"by": "words"}, "second_reading": {"by": "chat_model"}}
    steps = site.ask("step_by_step", more=more, query="The rent, the garden, and Tom Brown?")["steps"]
    assert [each["new"] for each in steps["rounds"]["rounds"]][1:] == [0] and steps["word_search"]["lists"][1]["passages"] == []
    for step in ("merge", "second_reading"):
        assert (steps[step]["ran"], steps[step]["reason"], steps[step]["of_search"]) == (True, None, 1) and steps[step]["passages"]
    assert (steps["meaning_search"]["ran"], steps["meaning_search"]["reason"]) == (False, "not_chosen")


def test_a_call_that_is_not_waited_for_is_counted_and_not_done(site, monkeypatch):
    """The step, what the answer took and the budget say the same."""
    late, over = threading.Event(), threading.Event()

    def within(seconds: float, call: Callable[[], Any]) -> Any:
        def ask() -> None:
            call()
            over.set()

        threading.Thread(target=ask, daemon=True).start()
        assert late.wait(30)  # the call is under way
        raise asking.TookTooLong()

    def says(n: int) -> Any:
        late.set()
        assert answered.wait(30)
        return {"searches": ["Tom Brown moved to"]}

    answered = threading.Event()
    monkeypatch.setattr(asking, "_within", within)
    site.model.says = says
    before = site.left()
    answer = site.ask("step_by_step")
    rounds, spent = answer["steps"]["rounds"], answer["spent"]
    assert (rounds["calls"], rounds["stopped"]) == (1, "seconds") and "too long" in rounds["rounds"][-1]["why"]
    assert (len(spent["calls"]), spent["under_way"], spent["cost"]) == (1, 1, None) and before - site.left() == 2
    answered.set()
    assert over.wait(30)


def test_it_does_not_say_done_where_the_calls_ran_out(site):
    """Three calls for one question, one of them for the answer and one to restate it: the model can say once what to look for."""
    site.model.says = lambda n: {"searches": [["Tom Brown moved to", "the gate of the garden"][n]]}
    history = [{"question": "Who owns the house?", "answer": "Tom Brown."}]
    rounds = site.ask("step_by_step", history=history, k_docs=3)["steps"]["rounds"]
    assert (rounds["calls"], rounds["stopped"]) == (1, "calls")
    assert site.ask("step_by_step", steps={"rounds": 1})["steps"]["rounds"]["stopped"] == "done"  # as often as it may
    site.model.says = lambda n: "I would search for the garden."
    assert site.ask("step_by_step")["steps"]["rounds"]["stopped"] == "no_fit"
    # A call for something else that comes after it does not change what is said of it.
    site.model.says = lambda n: ProviderUnavailableError("It is away.")
    rounds = site.ask("model_decides", more={"second_reading": {"by": "chat_model"}})["steps"]["rounds"]
    assert rounds["stopped"] == "failed" and site.model.calls == ["steps", "rereading", "answer"]


# ---- How many calls a pipeline says that it takes ---- #


@pytest.mark.parametrize("bound", [3, 6, 40])
@pytest.mark.parametrize("mode, rounds", [("straight", 1), *((mode, rounds) for mode in MODES for rounds in ((1, 2, 5) if mode in ASK[1:] else (1,)))])
def test_a_model_that_never_has_enough_is_asked_as_often_as_the_pipeline_says_and_no_more(site, monkeypatch, mode, rounds, bound):
    """At home too, where it may ask five times. As a question in Ask, and as one of a run, whose desk has no bound of its own."""
    library = site.client.app.state.pipeline
    for settings in (rag_pipeline.get_settings(), library.settings):
        monkeypatch.setattr(settings.pipelines, "most_calls", bound)
    monkeypatch.setattr(rag_pipeline.get_settings().chat_budget, "calls_per_day", None)
    monkeypatch.setattr(run.store, "is_hosted", lambda library: False)
    words = iter(f"{one} {other}" for one in ("gate", "Vienna", "euros", "cats", "landlord") for other in ("Tom", "rent", "garden", "dogs", "month"))
    says = {"searches": []}

    def always_more(n: int) -> Any:
        says["searches"] = [next(words) for _ in range(AT_ONCE if mode == "model_decides" else 1)]
        return says

    monkeypatch.setattr("src.pipelines.modes.asking.new_in", lambda found, before=(): 1)  # as in a library where each brings something
    site.model.says = always_more
    draft = {
        "steps": {"mode": mode, "rounds": rounds, "good_enough": 0.99}, "second_reading": {"by": "chat_model"},
        "sent": {"count": 2 if mode == "names" else 20}, "question": {"follow_up_turns": 0},
    }
    least, most = site.checked(draft)["calls_a_question"]
    assert most <= bound
    if mode == "names":  # which finds one passage more, and one is not sorted
        most -= 1
    answer = site.ask(mode, steps=draft["steps"], more={**{key: value for key, value in draft.items() if key != "steps"}})
    # Where nothing is near enough no answer is written, and its call is not spent.
    assert len(site.model.calls) == most - (not answer["sources"]) and ("answer" in site.model.calls) is bool(answer["sources"])
    site.model.calls.clear()
    desk = registry.FOR_MEASURING()(library, None)
    run.search(library, upgrade(draft), WHERE, viewer=site.id_of("ann"), desk=desk)
    assert len(site.model.calls) == most - 1


def test_with_a_scale_that_calls_all_good_the_check_says_what_that_means(site):
    for pipeline, notes in (
        ({"steps": {"mode": "look_again"}}, [{"field": "steps.good_enough", "message": run.store.ANY_IS_GOOD}]),
        ({"steps": {"mode": "look_again", "good_enough": 0.4}}, []), ({"steps": {"mode": "names"}}, []), ({}, []),
    ):
        checked = site.checked(pipeline)
        assert checked["notes"] == notes and checked["problems"] == []
    # And it is so: whatever is found is good, and only where nothing is found the question is put in other words.
    site.model.says = lambda n: {"searches": ["landlord"]}
    assert site.ask("look_again")["sources"] and site.model.calls == ["answer"]
    by_words = {"searching": {"by": "words"}}
    assert site.ask("look_again", more=by_words, query="xylophone")["sources"] and site.model.calls == ["steps", "answer"]
    for wrong in (1.01, -0.1):
        r = site.client.post(f"{API}/pipelines/check", headers=site.who["ann"], json={"pipeline": {"steps": {"good_enough": wrong}}})
        assert (r.status_code, r.json()["code"]) == (422, "validation_error") and "good_enough" in json.dumps(r.json())


def test_a_pipeline_without_a_mode_claims_no_rounds(site):
    rounds = site.ask("straight")["steps"]["rounds"]
    assert not rounds["ran"] and rounds["rounds"] == [] and rounds["calls"] == 0 and site.model.calls == ["answer"]


def test_the_answer_is_written_from_what_all_the_searches_found(site):
    site.model.says = lambda n: {"searches": ["Tom Brown moved to"] if n == 0 else []}
    read = [source["text"] for source in site.ask("step_by_step")["sources"]]
    assert read[:2] == [ANNS["house.txt"], ANNS["people.txt"]] and len(read) == 3
