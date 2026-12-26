"""What a pipeline does to a question, in a real server: the rules, one call for all other words, and the chat model that sorts
the passages, with the real searches and the real desk. Only the chat model behind the desk is scripted. Postgres with
``RAG_TEST_DATABASE_URL``."""

from __future__ import annotations

import json
from typing import Any, Callable, Dict, List, Tuple

import pytest
from fastapi.testclient import TestClient

from src.pipelines import run
from src.pipelines.question import rephrase
from src.pipelines.rereading import chat
from src.pipelines.spec import Question
from src.providers.base import ProviderError, ProviderUnavailableError
from tests.test_pipelines_run import Headers, Model, _add, _join, _post, _save, real_stages, server  # noqa: F401

FILES = {
    "lease.txt": "The lease begins on 1 March 2024 and runs for two years. The rent is 900 euros a month. Cats are allowed. "
                 "Dogs need the consent of the landlord.",
    "notes.txt": "Maria called about the dog on Monday and said yes. The boiler was repaired for 340 euros. Paid time off is 24 days a year.",
    "house-rules.txt": "Quiet hours are from ten in the evening to seven in the morning. The laundry room is open on weekdays.",
}
QUESTION = "How long does the lease run, and are dogs allowed?"
ALL = {"wordings": 2, "imagined": 1, "wider": True, "parts": 3, "route": "model"}
FITS = {
    "search": True,
    "wordings": ["What is the term of the rental contract, and may I keep a dog?", "When does the tenancy end, and can pets move in?"],
    "imagined": ["The tenancy runs for two years. Dogs need the consent of the landlord."],
    "wider": "What are the terms of the lease?",
    "parts": ["How long does the lease run?", "Are dogs allowed under the lease?"],
}
BOTH = {"question": ALL, "second_reading": {"by": "chat_model"}}


class Scripted(Model):
    """Answers what the desk asks from a list, and says how many tokens that took."""

    def __init__(self, *replies: Any) -> None:
        super().__init__()
        self.replies: List[Any] = list(replies)
        self.sent: List[Dict[str, Any]] = []

    def reply(self, system, user, *, form=None, max_tokens=512, temperature=0.2, note=None):
        self.sent.append({"system": system, "user": user, "form": form})
        note.messages, note.model = [{"role": "system", "content": system}, {"role": "user", "content": user}], self.model
        said = self.replies.pop(0)
        if isinstance(said, Exception):
            note.model = None
            raise said
        note.tokens = {"prompt": 111, "answer": 22}
        return said if isinstance(said, str) else json.dumps(said)


@pytest.fixture
def ann(server, real_stages) -> Callable[..., Tuple[TestClient, Headers, Scripted]]:  # noqa: F811
    def start(*replies: Any, **env: str) -> Tuple[TestClient, Headers, Scripted]:
        client = server(**env)
        who = _join(client, "ann")
        for name, text in FILES.items():
            _add(client, who, text, name)
        model = client.app.state.pipeline.llm = Scripted(*replies)
        return client, who, model

    return start


def _search(client: TestClient, who: Headers, pipeline: Dict[str, Any], question: str = QUESTION) -> Dict[str, Any]:
    return _post(client, who, "/search", query=question, draft=pipeline, return_steps=True)


def test_all_ways_and_the_second_reading_take_two_calls(ann):
    client, who, model = ann(FITS, {"order": [3, 1, 2]})
    found = _search(client, who, {**BOTH, "searching": {"shortlist": 5}, "sent": {"count": 3}})
    assert len(model.sent) == 2 and model.replies == []
    assert [one["label"] for one in found["steps"]["meaning_search"]["lists"]] == [f"vector:{name}" for name in (
        "original", "variant_1", "variant_2", "part_1", "part_2", "wider", "hyde_0")]
    assert found["steps"]["question"]["reworded"]["errors"] == [] and "problem" not in found["steps"]["second_reading"]
    merged = [passage["chunk_id"] for passage in found["steps"]["merge"]["passages"]]
    assert [result["chunk_id"] for result in found["results"]] == [merged[n - 1] for n in (3, 1, 2)]
    assert [round(result["rerank_score"], 3) for result in found["results"]] == [1.0, 0.667, 0.333]
    # The desk writes the form behind the rules: nothing that was typed or read is in there.
    for call, rules in zip(model.sent, (rephrase.messages("", Question(**ALL))[0], chat.RULES)):
        assert call["system"].startswith(rules)
        assert not {"dogs", "dog", "lease", "maria", "landlord"} & set(call["system"].lower().split())
    assert "Dogs need the consent" in model.sent[1]["user"]


def test_an_answer_says_what_both_calls_took(ann):
    client, who, _ = ann(FITS, {"order": [2, 1, 3]})
    answer = _post(client, who, "/ask", query=QUESTION, pipeline=_save(client, who, BOTH))
    calls = answer["spent"]["calls"]
    assert [call["for"] for call in calls][:2] == ["question", "rereading"]
    assert {(call["read"], call["wrote"]) for call in calls[:2]} == {(111, 22)} and answer["answer"] == "It says so [1]."


BAD = {
    "a sentence": "Here you are!", "too many parts": {**FITS, "parts": ["How long?", "Which dogs?", "Which cats?", "Which birds?"]},
    "another language": {**FITS, "wider": "Was sind die Bedingungen und wie lange ist der Vertrag?"}, "nothing": "",
    "a failure": ProviderError("dogs"), "away": ProviderUnavailableError("dogs"),
}


@pytest.mark.parametrize("bad", BAD.values(), ids=BAD)
def test_whatever_goes_wrong_the_search_is_that_of_the_question_as_it_was_typed_and_says_why(ann, bad):
    client, who, model = ann(bad, bad)
    found, plain = _search(client, who, BOTH), _search(client, who, {})
    assert found["results"] == plain["results"] and len(model.sent) == 2
    [problem] = found["steps"]["question"]["reworded"]["errors"]
    second = found["steps"]["second_reading"]
    assert (second["ran"], second["reason"]) == (False, "not_sent")
    assert all(said.endswith(".") and "dogs" not in said for said in (problem, second["problem"]))


@pytest.mark.parametrize("calls, sent", [("1", 0), ("2", 1), ("3", 2)])
def test_a_day_that_is_used_up_is_said_and_costs_nobody_the_search(ann, calls, sent):
    """The day's last call is kept for an answer."""
    client, who, model = ann(*[FITS] * 9, RAG_CHAT_BUDGET__CALLS_PER_DAY=calls)
    plain = _search(client, who, {})
    for _ in range(3):
        found = _search(client, who, BOTH)
    assert found["results"] == plain["results"] and len(model.sent) == sent
    assert "Try again in" in found["steps"]["question"]["reworded"]["errors"][0]
    assert "Try again in" in found["steps"]["second_reading"]["problem"]
    assert _post(client, who, "/ask", query=QUESTION)["answer"] == "It says so [1]."


def test_the_rules_go_first_and_need_no_model(ann):
    client, who, model = ann()
    rules = {"question": {"clean_up": True, "abbreviations": {"PTO": "paid time off"}, "route": "rules"}}
    found = _search(client, who, rules, "Hi, can you please tell me how much PTO I get?")
    assert found["steps"]["question"]["searched"] == "how much PTO I get? (paid time off)" and "24 days" in found["results"][0]["text"]
    found = _search(client, who, rules, "What does lease.txt say about dogs, please?")
    assert {result["document_name"] for result in found["results"]} == {"lease.txt"}
    assert found["steps"]["question"]["searched"] == "What does lease.txt say about dogs?"
    answer = _post(client, who, "/ask", query="Hello, how are you?", pipeline=_save(client, who, rules))
    assert answer["answer"] == run.NO_SEARCH_NEEDED and model.sent == []


def test_a_greeting_by_the_model(ann):
    client, who, model = ann({"search": False, "wordings": [], "imagined": [], "wider": "", "parts": []})
    answer = _post(client, who, "/ask", query="Good day to you, dear machine!", pipeline=_save(client, who, BOTH))
    assert answer["answer"] == run.NO_SEARCH_NEEDED and len(model.sent) == 1
