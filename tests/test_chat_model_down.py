"""What a person gets when the chat model’s provider fails, for each way it can.

The passages are found without the model. So whoever asked has them, with a sentence that says that the answer could not be
written and why, and can ask again: in Ask, for a first question and for a follow-up, and through a pipeline that asks the
model for more than the answer. A measurement keeps its place and says when it goes on. Nothing that a provider says to
whoever pays for the account reaches anybody else.

No request leaves the machine: a whole hosted server, with a stand-in for what the network brings back.
"""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, Iterator, List, NamedTuple, Optional, Tuple

import pytest
import requests
from urllib3.exceptions import ProtocolError

import src.chat_desk as chat_desk
from src.api.routes.conversations import PASSAGE_CHARS as SHOWN_CHARS
from src.evaluation import going
from src.prompting import PASSAGE_CHARS
from tests.test_chat_model_from_environment import ANTHROPIC, Provider, give, nothing_set, provider  # noqa: F401
from tests.test_study_api import API, People, _add, _people, start  # noqa: F401

DAY = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=20)
#: What a provider writes to whoever pays, or to whoever wrote the program that asks it.
NOT_FOR_THEM = ["organization", "your account", "credit balance", "billing", "sales", "tier", "quincebakery", "2,000,000", "req_", "x-api-key", "https://", "Traceback"]
FISH = "Penguins eat fish and krill, and a grown one takes about two kilos a day."


class Broken:
    """A body that breaks off: ``raw`` of a response, as requests reads it."""

    def __init__(self, sent: bytes) -> None:
        self.sent = sent

    def stream(self, *_: Any, **__: Any) -> Iterator[bytes]:
        yield self.sent
        raise ProtocolError("Connection broken: IncompleteRead(0 bytes read)")

    def close(self) -> None: ...

    release_conn = close


def _error(status: int, kind: str, message: str, **more: Any) -> Callable[[Provider, Any], Any]:
    return lambda there, request: (status, {"type": "error", "error": {"type": kind, "message": message, **more}, "request_id": "req_018E"})


def _raises(exc: Exception) -> Callable[[Provider, Any], Any]:
    def fails(there: Provider, request: Any) -> Any:
        raise exc

    return fails


def _breaks_off(there: Provider, request: Any) -> Any:
    if not there.body(request)["stream"]:
        raise requests.exceptions.ChunkedEncodingError("Connection broken")
    _, events = there.answers(request)
    return 200, Broken(_as_sent(events[:8]))


def _stops(there: Provider, request: Any) -> Any:
    """The words so far, and then nothing more: a proxy closed the connection."""
    status, events = there.answers(request)
    return (status, events[:8]) if isinstance(events, list) else (200, "{")


def _as_sent(events: List[Dict[str, Any]]) -> bytes:
    return "".join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in events).encode()


def _says_in_the_middle(there: Provider, request: Any) -> Any:
    status, events = there.answers(request)
    if not isinstance(events, list):
        return 529, {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}
    return status, [*events[:8], {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}]


def _ends(reason: str, text: str = "") -> Callable[[Provider, Any], Any]:
    def ends(there: Provider, request: Any) -> Any:
        status, reply = there.answers(request, text)
        if isinstance(reply, dict):
            return status, {**reply, "stop_reason": reason}
        reply[-2]["delta"]["stop_reason"] = reason
        return status, reply

    return ends


class Way(NamedTuple):
    fails: Callable[[Provider, Any], Any]
    #: What whoever asked reads. The page puts "The answer couldn't be written." before it.
    told: str
    #: Seconds until a measurement goes on. None: it is about the one question, which goes without an answer.
    waits: Optional[int]


UNAVAILABLE = "Anthropic temporarily unavailable (HTTP {})."
USED_UP = "Anthropic does not answer this server for now, because what its account may spend is used up."
BACK = f" It says it will answer again on {DAY.day} {DAY:%B %Y}, 00:00 UTC."
WAYS: Dict[str, Way] = {
    "no connection": Way(_raises(requests.exceptions.ConnectionError("no route to host")), "Anthropic cannot be reached right now.", going.FAILED_S),
    "too slow": Way(_raises(requests.exceptions.ReadTimeout("read timed out")), "Anthropic took too long to answer.", going.FAILED_S),
    "breaks off": Way(_breaks_off, "Anthropic stopped sending partway through the answer.", going.FAILED_S),
    "stops": Way(_stops, "Anthropic stopped sending partway through the answer.", None),
    "says so in the middle": Way(_says_in_the_middle, "Anthropic stopped partway through the answer: Overloaded", going.FAILED_S),
    "401": Way(_error(401, "authentication_error", "invalid x-api-key"), "Anthropic rejected the API key (HTTP 401).", going.FAILED_S),
    "402": Way(_error(402, "billing_error", "There is an issue with your billing or payment information."), USED_UP, 3600),
    "429": Way(_error(429, "rate_limit_error", (
        "This request would exceed your organization's rate limit of 2,000,000 input tokens per minute (org: quincebakery, model: claude-sonnet-5-6). For "
        "details, refer to: https://docs.claude.com/en/api/rate-limits. Please try again later. You may also contact sales at https://claude.com/contact-sales.")),
        "Anthropic refused the request (HTTP 429): Please try again later.", 60),
    "the cap of the month": Way(_error(429, "rate_limit_error", (
        "You have reached your API usage limits: your organization has crossed its monthly API usage threshold, set based on your organization's API "
        f"tier. You will regain access on {DAY:%Y-%m-%d} at 00:00 UTC."), details={"error_code": "enforced_spend_limit_reached"}), USED_UP + BACK, 24 * 3600),
    "a limit of its owner": Way(_error(400, "invalid_request_error", (
        f"You have reached your specified API usage limits. You will regain access on {DAY:%Y-%m-%d} at 00:00 UTC.")), USED_UP + BACK, 24 * 3600),
    "no credit": Way(_error(400, "invalid_request_error", (
        "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.")), USED_UP, 3600),
    "500": Way(_error(500, "api_error", "Internal server error"), UNAVAILABLE.format(500), going.FAILED_S),
    "504": Way(_error(504, "timeout_error", "The request timed out."), UNAVAILABLE.format(504), going.FAILED_S),
    "529": Way(_error(529, "overloaded_error", "Overloaded"), UNAVAILABLE.format(529), going.FAILED_S),
    "too long": Way(_error(400, "invalid_request_error", "prompt is too long: 1200000 tokens > 1000000 maximum"), (
        "Anthropic request failed (HTTP 400): prompt is too long: 1200000 tokens > 1000000 maximum. "
        "Try fewer passages, a shorter question or a new conversation."), None),
    "it declines": Way(_ends("refusal", "Step one is"), "Anthropic declined to answer this question.", None),
    "it writes nothing": Way(_ends("end_turn"), "Anthropic returned an empty answer.", None),
    "no room": Way(_ends("max_tokens"), "Anthropic ran out of room before it wrote an answer. Try a shorter question or fewer passages.", None),
}


@pytest.fixture
def site(start, give, provider, monkeypatch) -> Callable[..., Tuple[Any, People]]:  # noqa: F811
    """The server as the live site is, with a file of Ann's."""
    sent = Provider.send

    def send(self: Provider, adapter: Any, request: Any, **how: Any) -> Any:
        response = sent(self, adapter, request, **how) if not isinstance(self.says(request)[1], Broken) else None
        if response is None:
            broken = self.says(request)[1]
            response = requests.Response()
            response.status_code, response.request, response.url, response.raw = 200, request, request.url, broken
        return response

    monkeypatch.setattr(Provider, "send", send)

    def _site(**env: str) -> Tuple[Any, People]:
        give(**ANTHROPIC)
        c = start(RAG_LIMITS__ENABLED="false", **env)  # one person asks in a minute what others do in an hour
        people = _people(c)
        _add(c, people.ann, "Penguins.txt", FISH)
        return c, people

    return _site


def _events(answer: Any) -> List[Tuple[str, Any]]:
    assert answer.status_code == 200, answer.text
    blocks = [block.split("\n") for block in answer.text.strip().split("\n\n")]
    return [(name.removeprefix("event: "), json.loads(data.removeprefix("data: "))) for name, data in blocks]


HISTORY = [{"question": "What do penguins eat?", "answer": "Fish [1]."}]
PIPELINES = {"on": "true", "off": "false"}


def _pipeline(c: Any, who: Dict[str, str], body: Dict[str, Any]) -> str:
    saved = c.post(f"{API}/pipelines", headers=who, json={"name": "Mine", "pipeline": body})
    assert saved.status_code == 201, saved.text
    return saved.json()["entry"]["id"]


@pytest.mark.parametrize("pipelines", PIPELINES)
def test_whoever_asks_has_the_passages_and_the_reason_and_can_ask_again(site, provider, pipelines):  # noqa: F811
    c, people = site(RAG_PIPELINES__ENABLED=PIPELINES[pipelines])
    asks: List[Dict[str, Any]] = [{"query": "How much do penguins eat?"}, {"query": "And how much?", "history": HISTORY}]
    if pipelines == "on":  # one that asks the model for other words, for the order, and for what to search next
        everything = {"question": {"wordings": 2}, "second_reading": {"by": "chat_model"}, "steps": {"mode": "step_by_step"}}
        asks.append({"query": "How much do penguins eat?", "pipeline": _pipeline(c, people.ann, everything)})
    for way, (fails, told, _) in WAYS.items():
        for ask in asks:
            provider.says = lambda request, fails=fails: fails(provider, request)
            answer = c.post(f"{API}/ask", headers=people.ann, json={**ask, "stream": True, "return_steps": True})
            events = _events(answer)
            names = [name for name, _ in events]
            assert names.index("sources") < names.index("error") and names[-1] == "done", (way, names)
            said = dict(events)
            assert [source["text"] for source in said["sources"]["sources"]] == [FISH], way
            assert said["error"]["message"] == told, way
            assert [word for word in NOT_FOR_THEM if word.lower() in answer.text.lower()] == [], way
            # The words of a half answer are in no way told from a whole one, but by the error that came before.
            assert not said["done"]["answer"] or way in ("breaks off", "stops", "says so in the middle", "it declines"), way
            # The same question once more, once it answers again: nothing of it is stuck.
            provider.says = provider.answers
            again = _events(c.post(f"{API}/ask", headers=people.ann, json={**ask, "stream": True}))
            assert dict(again)["done"]["answer"] == "Fish [1]." and "error" not in dict(again), way


#: What the admin reads in Settings after it, where it says anything of the next question.
FOR_THE_ADMIN = {
    "401": "Anthropic rejected the API key (HTTP 401). Whoever runs this server can put that right in its environment, where the chat model and its key are set.",
    "529": "Anthropic temporarily unavailable (HTTP 529). The next question tries it again.",
    "no credit": f"{USED_UP} Add credit, or raise the limit, in the account of its key.",
    "a limit of its owner": f"{USED_UP}{BACK} Add credit, or raise the limit, in the account of its key.",
    "429": None, "too long": None,
}


def test_an_answer_in_one_piece_has_the_same_and_the_admin_is_told_what_to_do(site, provider):  # noqa: F811
    c, people = site()
    for way, for_admin in FOR_THE_ADMIN.items():
        provider.says = lambda request, fails=WAYS[way].fails: fails(provider, request)
        whole = c.post(f"{API}/ask", headers=people.ann, json={"query": "How much do penguins eat?"}).json()
        assert whole["answer"] == f"[Error communicating with Anthropic: {WAYS[way].told}]"
        assert [source["text"] for source in whole["sources"]] == [FISH]
        assert c.get(f"{API}/models/active", headers=people.admin).json()["cannot_answer"] == for_admin, way


# --------------------------------------------------------------------------- #
# The day's calls are used up
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("ask", [{"query": "How much do penguins eat?"}, {"query": "And how much?", "history": HISTORY}], ids=["a question", "a follow-up"])
def test_a_day_whose_calls_are_used_up_still_brings_the_passages(site, provider, ask):  # noqa: F811
    c, people = site(RAG_PIPELINES__ENABLED="true", RAG_CHAT_BUDGET__CALLS_PER_DAY="1", RAG_CHAT_BUDGET__QUESTIONS_PER_ACCOUNT_PER_DAY="30")
    first = _events(c.post(f"{API}/ask", headers=people.ann, json={"query": "How much do penguins eat?", "stream": True}))
    assert dict(first)["done"]["answer"] == "Fish [1]." and len(provider.asked) == 1
    said = dict(_events(c.post(f"{API}/ask", headers=people.ann, json={**ask, "stream": True, "return_steps": True})))
    assert [source["text"] for source in said["sources"]["sources"]] == [FISH] and len(provider.asked) == 1
    assert said["error"]["code"] == "not_now" and said["error"]["details"]["retry_after_s"] > 0
    assert said["error"]["message"].startswith(chat_desk.QUESTIONS.gone) and "Try again in" in said["error"]["message"]
    assert said["done"]["answer"] == ""


def test_a_follow_up_without_a_call_to_restate_it_is_searched_for_with_the_question_before_it(site, provider):  # noqa: F811
    c, people = site(RAG_PIPELINES__ENABLED="true", RAG_CHAT_BUDGET__CALLS_PER_DAY="1")
    c.post(f"{API}/ask", headers=people.ann, json={"query": "How much do penguins eat?"})
    events = _events(c.post(f"{API}/ask", headers=people.ann, json={"query": "And how much?", "history": HISTORY, "stream": True, "return_steps": True}))
    assert dict(events)["sources"]["search_query"] == "What do penguins eat? And how much?"
    restated = next(data["steps"]["question"]["restated"] for name, data in events if name == "steps" and "question" in data["steps"])
    assert (restated["ran"], restated["method"], restated["problem"], restated["messages"]) == (True, "previous_question", "no_call_left", [])


# --------------------------------------------------------------------------- #
# A measurement
# --------------------------------------------------------------------------- #


def test_a_measurement_keeps_its_place_and_says_when_it_goes_on(site, provider):  # noqa: F811
    c, people = site(RAG_PIPELINES__ENABLED="true")
    doc_id = c.get(f"{API}/documents", headers=people.ann).json()["documents"][0]["doc_id"]
    question = {"id": "q1", "question": "How much do penguins eat?", "answer": "Two kilos.", "marks": [{"doc_id": doc_id, "quote": "two kilos a day"}]}

    def post(path: str, body: Any = None) -> Dict[str, Any]:
        answer = c.post(f"{API}/evaluate{path}", headers=people.ann, json=body)
        assert answer.status_code in (200, 201), answer.text
        return answer.json()

    set_id = post("/test-sets", {"name": "Mine", "questions": [question]})["entry"]["id"]
    for way, (fails, told, waits) in WAYS.items():
        provider.says = lambda request, fails=fails: fails(provider, request)
        run = post("/runs", {"test_set": set_id, "metrics": ["recall", "faithfulness"], "judged": 1})["id"]
        went = post(f"/runs/{run}/go")
        if waits is None:  # it is about this one question: the run is over, and says why there is no answer
            while went["entry"]["state"] != "done":
                went = post(f"/runs/{run}/go")
            [result] = went["results"]
            assert result["scores"]["recall"] == 1 and result["answer"] is None and result["no_answer"], way
        else:
            assert went["entry"]["state"] == "waiting" and waits - 2 <= went["wait_s"] <= waits, (way, went["wait_s"])
            told = {"breaks off": "Anthropic cannot be reached right now.", "says so in the middle": UNAVAILABLE.format(529)}.get(way, told)  # not streamed here
            assert went["why"].startswith(told) and went["entry"]["goes_on_at"], (way, went["why"])
            again = c.get(f"{API}/evaluate/runs/{run}", headers=people.ann).json()
            assert again["results"][0]["scores"]["recall"] == 1, way  # what needs no model is there
        assert [word for word in NOT_FOR_THEM if word.lower() in json.dumps(went).lower()] == [], way
        # An answer that is written once is kept for every other run, so none may be here yet.
        assert c.delete(f"{API}/evaluate/runs/{run}", headers=people.ann).status_code == 200


def test_suggesting_questions_says_why_and_signs_nobody_out(site, provider):  # noqa: F811
    """Here the failure is the whole answer. A key that the provider refuses is the server's: a 401 would have the browser
    forget who is signed in, and all that it keeps for them."""
    c, people = site(RAG_PIPELINES__ENABLED="true")
    set_id = c.post(f"{API}/evaluate/test-sets", headers=people.ann, json={"name": "Mine"}).json()["entry"]["id"]
    for way, (fails, _, waits) in WAYS.items():
        provider.says = lambda request, fails=fails: fails(provider, request)
        answer = c.post(f"{API}/evaluate/test-sets/{set_id}/suggest", headers=people.ann, json={})
        assert answer.status_code in (429, 502, 503), (way, answer.status_code)
        assert (answer.status_code == 429) is (way in ("429", "402", "no credit", "the cap of the month", "a limit of its owner")), way
        assert waits is None or answer.status_code != 429 or answer.json()["details"]["retry_after_s"] >= waits - 2, way
        assert answer.json()["message"] and [word for word in NOT_FOR_THEM if word.lower() in answer.text.lower()] == [], way
        assert c.get(f"{API}/auth/me", headers=people.ann).status_code == 200


# --------------------------------------------------------------------------- #
# How much of a passage goes out
# --------------------------------------------------------------------------- #


def test_no_more_of_a_passage_is_sent_than_a_page_shows_of_it():
    assert PASSAGE_CHARS == SHOWN_CHARS
