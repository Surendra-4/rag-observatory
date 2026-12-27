"""Runs of a test set: whose they are, how one is stopped and gone on with, that nothing is asked twice, and what is told of it.

The search, the chat model and the clock are stand-ins (``evaluation_run_parts.py``); the test sets, the metrics and the tables are the
real ones. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import uuid
from types import SimpleNamespace
from typing import Any, Dict, Iterable, Iterator, List

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import select

from src.api.app import create_app
from src.auth.service import delete_account
from src.config import get_settings, reset_settings_cache
from src.db.models import SavedTestRun, UsageEvent
from src.db.session import reset_engine, session_scope
from src.evaluation import going, judge, runs, written
from src.pipelines.contracts import Refused
from src.pipelines.spec import Pipeline, Sent
from src.providers import ProviderError, reset_secret_store
from src.providers.base import Trouble
from tests.evaluation_run_parts import CATS, DOGS, QUINCE, RENT, asks, furnished, three_questions

NO_RUN = (404, "not_found", "There is no such run.")
NO_SET = (404, "not_found", "There is no such test set.")
JUDGED = ["recall", "faithfulness", "answer_correctness"]


@pytest.fixture
def start(tmp_path, monkeypatch, database_url) -> Iterator[Any]:
    clients: List[TestClient] = []

    def begin(**env: str) -> SimpleNamespace:
        for name, value in {
            "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"), "RAG_PIPELINES__ENABLED": "true",
            "RAG_SECRET_KEY": Fernet.generate_key().decode(), "RAG_AUTH__RESET_MAIL_BEFORE_RESPONSE": "true", **env,
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_secret_store()
        reset_engine()
        client = TestClient(create_app(init_pipeline=False))
        client.__enter__()
        clients.append(client)
        return next(furnished(client, monkeypatch))

    yield begin
    for client in clients:
        client.__exit__(None, None, None)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


@pytest.fixture
def room(start) -> SimpleNamespace:
    return start()


def _refused(r: Any) -> Any:
    return r.status_code, r.json()["code"], r.json()["message"]


def _as_it_is_stored() -> List[Any]:
    with session_scope() as db:
        return [tuple(row) for row in db.execute(select(SavedTestRun.id, SavedTestRun.rev, SavedTestRun.state, SavedTestRun.head, SavedTestRun.body))]


def _scores(whole: Dict[str, Any]) -> List[Dict[str, Any]]:
    return [result["scores"] for result in whole["results"]]


# --------------------------------------------------------------------------- #
# Whose it is
# --------------------------------------------------------------------------- #


def test_somebody_elses_run_answers_as_one_that_never_was(room):
    hers, his = room.ann.begin(room.ann.make_set(three_questions()[0])), room.bob.begin(room.bob.make_set(asks("Who?")))
    room.ann.go(hers)
    before = _as_it_is_stored()
    for method, path in (
        ("GET", "/runs/{}"), ("POST", "/runs/{}/go"), ("DELETE", "/runs/{}"), ("GET", f"/compare?a={{}}&b={his}"), ("GET", f"/compare?a={his}&b={{}}"),
    ):
        for who in (room.bob, room.admin) if his not in path else (room.bob,):
            real, made_up = (who.ask(method, path.format(id_)) for id_ in (hers, "never-was"))
            assert _refused(real) == _refused(made_up) == NO_RUN, (method, path)
            assert {**real.json(), "request_id": ""} == {**made_up.json(), "request_id": ""}
    assert _as_it_is_stored() == before
    assert [run["id"] for run in room.bob.told("GET", "/runs")["runs"]] == [his]
    assert room.admin.told("GET", "/runs")["runs"] == []


def test_a_run_is_made_only_with_ones_own_test_set_and_pipeline(room):
    hers, his = room.ann.make_set(*three_questions()), room.bob.make_set(asks("Who keeps quince?"))
    room.save(room.ann, "p1", name="Hers")
    for path in ("/runs", "/runs/check"):
        for test_set in (hers, "never-was"):
            assert _refused(room.bob.ask("POST", path, {"test_set": test_set, "metrics": ["recall"]})) == NO_SET
        for pipeline in ("p1", "never-was"):
            r = room.bob.ask("POST", path, {"test_set": his, "pipeline": pipeline, "metrics": ["recall"]})
            assert _refused(r) == (404, "not_found", "There is no such pipeline.")
    assert _as_it_is_stored() == []


def test_nobody_measures_without_signing_in(room):
    run = room.ann.begin(room.ann.make_set(*three_questions()))
    for method, path, body in (
        ("GET", "/runs", None), ("POST", "/runs", {"test_set": "t", "metrics": ["recall"]}), ("POST", "/runs/check", {"test_set": "t", "metrics": ["recall"]}),
        ("GET", f"/runs/{run}", None), ("POST", f"/runs/{run}/go", None), ("DELETE", f"/runs/{run}", None), ("GET", f"/compare?a={run}&b={run}", None),
    ):
        assert room.client.request(method, f"/api/v1/evaluate{path}", json=body).status_code == 401, path


def test_a_search_is_made_for_whoever_the_run_belongs_to(room):
    """Bob asks for what stands in Ann's file: it is not found, and no word of it comes back."""
    run = room.bob.begin(room.bob.make_set(asks("How much is the rent?", RENT)), ["time_to_find"])
    whole = room.bob.to_the_end(run)
    assert room.search.asked == [(room.bob.id, "How much is the rent?")]
    assert {place["doc_id"] for place in whole["results"][0]["found"]} == {"house_rules", "bob_diary"}
    assert RENT not in str(whole["texts"]) and set(room.library.read_for) <= {room.bob.id}


@pytest.mark.parametrize("key", ["a key", ""])
def test_what_was_judged_for_one_account_is_never_looked_up_for_another(start, key):
    """Both ask the same of the same shared file. The second one's answer and verdict are asked for anew.
    Without a key too, where nothing is sealed and only the question to the table keeps the two apart."""
    room = start(**({} if key else {"RAG_SECRET_KEY": ""}))
    question = asks("When do quiet hours begin?", "Quiet hours begin at ten in the evening.", ("house_rules", "Quiet hours begin at ten"))
    room.library.files = {"house_rules": room.library.files["house_rules"]}  # so that both are sent the same
    for who in (room.ann, room.bob):
        room.chat.asked.clear()
        who.to_the_end(who.begin(who.make_set(question), JUDGED, judged=1))
        assert [one["purpose"] for one in room.chat.asked] == ["answer", "judging"]
    room.chat.asked.clear()
    room.bob.to_the_end(room.bob.begin(room.bob.make_set(question), JUDGED, judged=1))
    assert room.chat.asked == []  # his own he has


# --------------------------------------------------------------------------- #
# From the first search to the last verdict
# --------------------------------------------------------------------------- #


def test_a_run_from_its_beginning_to_its_end(room):
    test_set = room.ann.make_set(*three_questions())
    room.save(room.ann, "p1", Pipeline(sent=Sent(count=2)), name="Two passages")
    run = room.ann.begin(test_set, ["recall", "faithfulness", "answer_correctness", "citation_recall", "tokens"], pipeline="p1", judged=2, k=1)
    entry = room.ann.told("GET", f"/runs/{run}")["entry"]
    assert (entry["state"], entry["done"], entry["of"], entry["averages"]["recall"]) == ("going", 0, 3, None)
    assert (entry["metrics"], entry["judged"]) == (["recall", "faithfulness", "answer_correctness", "citation_recall", "tokens"], 2)
    went = room.ann.go(run)
    assert (went["entry"]["state"], went["entry"]["done"], went["wait_s"], went["why"]) == ("done", 3, 0, None)
    whole = room.ann.told("GET", f"/runs/{run}")
    assert whole["entry"] == went["entry"] and whole["results"] == went["results"]
    assert [result["question_id"] for result in whole["results"]] == ["q1", "q2", "q3"]
    assert (whole["entry"]["pipeline_name"], whole["entry"]["test_set_name"], whole["pipeline"]["sent"]["count"]) == ("Two passages", "Lease", 2)
    one = whole["results"][0]
    assert (one["answer"], one["cited"], one["declined"], len(one["sent"])) == (f"{RENT} [1]", [1], False, 2)
    assert one["scores"] == {"recall": 1, "faithfulness": 1, "answer_correctness": 1, "citation_recall": 1, "tokens": 110}
    assert (one["verdict"]["model"], one["verdict"]["prompt"], one["verdict"]["claims"][0]["cites"]) == ("judge-1", judge.PROMPT, [1])
    assert whole["results"][2]["answer"] is None and whole["results"][2]["scores"]["recall"] == 1
    assert whole["entry"]["averages"] == {"recall": 1, "faithfulness": 1, "answer_correctness": 1, "citation_recall": 1, "tokens": 110}
    assert len(room.chat.of("answer")) == len(room.chat.of("judging")) == 2 and not room.chat.twice()
    again = room.ann.go(run)  # one that is done stays as it is
    assert (again["entry"], again["results"]) == (went["entry"], [])


def test_the_answer_is_asked_for_in_the_words_that_ask_sends(room):
    from src.prompting import RULES, messages

    room.save(room.ann, "p1", Pipeline(sent=Sent(count=2)).model_copy(update={"answer": Pipeline().answer.model_copy(update={"temperature": 0.1, "max_tokens": 200})}))
    whole = room.ann.to_the_end(room.ann.begin(room.ann.make_set(three_questions()[0]), ["exact_match"], pipeline="p1"))
    [asked] = room.chat.asked
    assert (asked["system"], asked["temperature"], asked["max_tokens"]) == (RULES, 0.1, 200)
    sent = [whole["texts"][f"{one['doc_id']}:{one['start']}:{one['end']}"]["text"] for one in whole["results"][0]["sent"]]
    assert len(sent) == 2 and messages("How much is the rent?", sent) == (asked["system"], asked["user"])


def test_a_run_of_searches_alone_opens_no_desk(room):
    run = room.ann.begin(room.ann.make_set(*three_questions()), ["hit", "recall", "mrr", "time_to_find"])
    assert _scores(room.ann.to_the_end(run))[0]["hit"] == 1
    assert room.chat.opened_for == [] == room.chat.asked


def test_a_slice_ends_when_its_time_is_up(room):
    """Searches of 4 seconds: the fifth would begin after 16, and a slice has 15."""
    questions = [asks(f"How much is the rent, {n}?", None, ("ann_lease", RENT), id=f"q{n}") for n in range(10)]
    run = room.ann.begin(room.ann.make_set(*questions))
    room.search.takes_s = 4.0
    done = [room.ann.go(run)["entry"]["done"] for _ in range(3)]
    assert done == [4, 8, 10] and len(room.search.asked) == 10
    assert room.ann.told("GET", f"/runs/{run}")["entry"]["state"] == "done"


def test_one_piece_of_work_is_always_begun(room):
    room.search.takes_s = 100.0
    run = room.ann.begin(room.ann.make_set(*three_questions()))
    assert [room.ann.go(run)["entry"]["done"] for _ in range(3)] == [1, 2, 3]


# --------------------------------------------------------------------------- #
# Stopped, and gone on with
# --------------------------------------------------------------------------- #


def test_an_empty_budget_keeps_the_searches_and_the_place(room):
    """Three questions, three calls: all searches, one judged answer, and one that waits for its verdict."""
    run = room.ann.begin(room.ann.make_set(*three_questions()), JUDGED, judged=3)
    room.chat.calls = 3
    went = room.ann.go(run)
    assert went["why"] == (
        "Measuring has used its share of the chat model for today. The search results are complete. The 2 judged answers that are missing follow then."
    )
    assert went["wait_s"] == 3600 and (went["entry"]["state"], went["entry"]["done"], went["entry"]["of"]) == ("waiting", 1, 3)
    [listed] = room.ann.told("GET", "/runs")["runs"]
    assert (listed["goes_on_at"], listed["why"]) == (int(room.clock.at) + 3600, went["why"])
    whole = room.ann.told("GET", f"/runs/{run}")
    assert [scores["recall"] for scores in _scores(whole)] == [1, 1, 1] and [scores["faithfulness"] for scores in _scores(whole)] == [1, None, None]
    assert [result["why_none"].get("faithfulness") for result in whole["results"]] == [None, "waits for the judge", "waits for the chat model"]
    assert whole["entry"]["averages"]["faithfulness"] == 1  # of those that have a value

    room.clock.passes(24 * 3600)
    room.chat.calls = 10
    went = room.ann.go(run)
    assert (went["entry"]["state"], went["entry"]["goes_on_at"], went["entry"]["why"]) == ("done", None, None)
    assert [result["question_id"] for result in went["results"]] == ["q2", "q3"]
    assert len(room.chat.asked) == 6 and room.chat.calls == 7 and not room.chat.twice()


def test_one_missing_answer_is_spoken_of_as_one(room):
    run = room.ann.begin(room.ann.make_set(three_questions()[0]), JUDGED, judged=1)
    room.chat.calls = 0
    assert room.ann.go(run)["why"].endswith("The judged answer that is missing follows then.")


@pytest.mark.parametrize("calls", range(1, 7))
def test_stopped_by_an_error_after_any_call_nothing_is_lost_and_nothing_asked_twice(room, calls):
    """The next call fails for a reason nobody planned for."""
    run = room.ann.begin(room.ann.make_set(*three_questions()), JUDGED, judged=3)
    user = SimpleNamespace(id=room.ann.id)

    def fail() -> None:
        room.chat.trouble = [RuntimeError("the server stops")]

    asked = room.chat.ask

    def counted(*args: Any, **how: Any) -> Any:
        if len(room.chat.asked) == calls:
            fail()
        return asked(*args, **how)

    room.chat.ask = counted
    if calls < 6:
        with pytest.raises(RuntimeError):
            going.go(room.library, user, run, exact=True)
    room.chat.ask = asked
    assert len(room.chat.asked) == (calls if calls < 6 else 0)
    whole = room.ann.to_the_end(run)
    assert len(room.chat.asked) == 6 and not room.chat.twice()
    assert [result["verdict"] is not None for result in whole["results"]] == [True] * 3


def test_a_server_that_dies_leaves_the_run_held_until_no_request_of_its_can_be_running(room, monkeypatch):
    run = room.ann.begin(room.ann.make_set(*three_questions()), JUDGED, judged=3)
    monkeypatch.setattr(going._Slice, "let_go", lambda self: None)
    room.chat.trouble = [KeyboardInterrupt()]
    with pytest.raises(KeyboardInterrupt):
        going.go(room.library, SimpleNamespace(id=room.ann.id), run, exact=True)
    went = room.ann.go(run)
    assert (went["wait_s"], went["why"], went["results"]) == (going.LOOK_AGAIN_S, going.ELSEWHERE, []) and room.chat.asked == []
    room.clock.passes(going.HELD_S)
    assert room.ann.go(run)["entry"]["state"] == "done"
    assert len(room.chat.asked) == 6 and not room.chat.twice()


def test_two_tabs_at_once_one_of_them_works_and_the_other_comes_back(room):
    run = room.ann.begin(room.ann.make_set(*three_questions()), JUDGED, judged=3)
    other: List[Any] = []
    room.chat.meanwhile = lambda: other.append(room.ann.go(run))
    went = room.ann.go(run)
    assert went["entry"]["state"] == "done" and len(room.chat.asked) == 6 and not room.chat.twice()
    [came] = other
    assert (came["wait_s"], came["why"], came["results"], came["entry"]["state"]) == (going.LOOK_AGAIN_S, going.ELSEWHERE, [], "going")


def test_two_that_begin_in_the_same_moment_do_not_both_work(room, monkeypatch):
    """Both have read the run before either holds it. The later one finds it changed."""
    run = room.ann.begin(room.ann.make_set(*three_questions()), JUDGED, judged=3)
    read, first, came = runs.read, [True], []

    def read_and_be_overtaken(user_id: str, run_id: str) -> Any:
        whole = read(user_id, run_id)
        if first:
            first.clear()
            came.append(room.ann.go(run))
        return whole

    monkeypatch.setattr(runs, "read", read_and_be_overtaken)
    went = room.ann.go(run)
    assert came[0]["entry"]["state"] == "done" and (went["results"], went["why"]) == ([], going.ELSEWHERE)
    assert len(room.chat.asked) == 6 and not room.chat.twice()


def test_a_slice_that_was_given_up_on_cannot_undo_what_came_after_it(room):
    """Its call takes longer than a run is held. Another request has gone on meanwhile, and its state stands."""
    run = room.ann.begin(room.ann.make_set(three_questions()[0]), JUDGED, judged=1)

    def much_later() -> None:
        room.clock.passes(going.HELD_S + 1)
        assert room.ann.go(run)["entry"]["state"] == "done"

    room.chat.meanwhile = much_later
    went = room.ann.go(run)
    assert (went["results"], went["why"], went["entry"]["state"]) == ([], going.ELSEWHERE, "done")
    assert room.ann.told("GET", f"/runs/{run}")["results"][0]["verdict"] is not None


def test_a_test_set_takes_its_runs_along_at_once_and_no_other(room):
    first, second = room.ann.make_set(*three_questions()), room.ann.make_set(*three_questions())
    gone, stays, his = room.ann.begin(first), room.ann.begin(second), room.bob.begin(room.bob.make_set(asks("Who?")))
    room.ann.go(gone)
    assert room.bob.ask("DELETE", f"/test-sets/{first}").status_code == 404 and len(_as_it_is_stored()) == 3
    room.ann.told("DELETE", f"/test-sets/{first}")
    assert {row[0] for row in _as_it_is_stored()} == {stays, his}  # and not only once somebody looks at the list


def test_a_run_whose_set_is_deleted_while_it_is_measured_is_gone(room):
    test_set = room.ann.make_set(*three_questions())
    run = room.ann.begin(test_set, JUDGED, judged=3)
    room.chat.meanwhile = lambda: room.ann.told("DELETE", f"/test-sets/{test_set}")
    assert _refused(room.ann.ask("POST", f"/runs/{run}/go")) == NO_RUN


def test_what_the_chat_model_said_to_a_search_is_not_asked_again(room):
    """The pipeline has its questions reworded. The answer finds no call; when there is one, the search is made again for its
    passages, and the rewording is not."""
    room.search.rewords = True
    run = room.ann.begin(room.ann.make_set(three_questions()[0]), JUDGED, judged=1)
    for calls in (1, 1, 1):
        room.chat.calls = calls
        went = room.ann.go(run)
    assert went["entry"]["state"] == "done" and [one["purpose"] for one in room.chat.asked] == ["question", "answer", "judging"]
    assert len(room.search.asked) == 3
    [result] = went["results"]
    assert (result["read"], result["wrote"]) == (130, 15)  # what the pipeline took, without the judge
    assert '"in_work":{}' in runs.read(room.ann.id, run).run.model_dump_json()


@pytest.mark.parametrize("goes_on_without", [True, False])
def test_a_search_that_went_on_without_its_reply_is_not_taken_for_that_of_the_pipeline(room, goes_on_without):
    """The pipeline has its questions reworded, and no call is left. The search comes back all the same, or refuses: neither is
    what this pipeline finds, so the question waits, and nothing is written down for it."""
    room.search.rewords, room.search.goes_on_without = True, goes_on_without
    run = room.ann.begin(room.ann.make_set(*three_questions()))
    room.chat.calls = 1
    went = room.ann.go(run)
    assert (went["wait_s"], went["entry"]["state"], went["entry"]["done"]) == (3600, "waiting", 1)
    assert went["why"] == "Measuring has used its share of the chat model for today." and [one["question_id"] for one in went["results"]] == ["q1"]
    room.chat.calls = 5
    whole = room.ann.to_the_end(run)
    assert [result["read"] for result in whole["results"]] == [30] * 3  # each was reworded
    assert len(room.chat.asked) == 3 and not room.chat.twice()


@pytest.mark.parametrize("trouble, tries", [
    (ProviderError("The chat model is away.", provider="scripted"), going.TRIES), (Refused("There is no chat model.", code="no_key", status=503), 1),
])
def test_a_search_that_never_gets_its_reply_is_no_result_and_the_run_goes_on(room, trouble, tries):
    room.search.rewords = True
    run = room.ann.begin(room.ann.make_set(*three_questions()[:2]))
    room.chat.trouble = [trouble] * tries
    whole = room.ann.to_the_end(run)
    assert [result["problem"] for result in whole["results"]] == [str(trouble), None] and whole["entry"]["averages"] == {"recall": 1}


def test_files_that_change_between_the_answer_and_the_judge_leave_it_unjudged(room):
    run = room.ann.begin(room.ann.make_set(three_questions()[0]), JUDGED, judged=1)
    room.chat.calls = 1
    room.ann.go(run)
    room.library.files["ann_lease"]["pages"][0].insert(0, "How much is the rent? Much.")
    room.chat.calls = 5
    [result] = room.ann.to_the_end(run)["results"]
    assert (result["verdict"], result["no_verdict"], room.chat.calls) == (None, going.CHANGED, 5)
    assert result["why_none"]["faithfulness"] == going.CHANGED and result["scores"]["recall"] is not None


def test_a_reply_that_does_not_fit_leaves_no_verdict_and_is_not_asked_for_again(room):
    room.chat.judges = lambda user: "Full marks!"
    run = room.ann.begin(room.ann.make_set(*three_questions()[:2]), JUDGED, judged=2)
    whole = room.ann.to_the_end(run)
    assert [(result["verdict"], result["no_verdict"], result["scores"]["faithfulness"]) for result in whole["results"]] == [(None, going.UNFIT, None)] * 2
    assert len(room.chat.asked) == 4 and whole["entry"]["averages"] == {"recall": 1, "faithfulness": None, "answer_correctness": None}


def test_a_provider_that_fails_is_asked_again_and_not_for_ever(room):
    run = room.ann.begin(room.ann.make_set(*three_questions()[:2]), JUDGED, judged=2)
    down = ProviderError("The chat model does not answer just now.", provider="scripted")
    room.chat.trouble = [down]
    went = room.ann.go(run)
    assert (went["wait_s"], went["entry"]["state"]) == (going.FAILED_S, "waiting") and went["why"].startswith("The chat model does not answer just now.")
    room.chat.trouble = [down, down]
    assert room.ann.go(run)["entry"]["state"] == "waiting"
    whole = room.ann.to_the_end(run)  # the third time for the first question: it goes on without
    assert [result["no_answer"] for result in whole["results"]] == [str(down), None]
    assert whole["results"][0]["why_none"]["faithfulness"] == str(down) and whole["results"][1]["verdict"] is not None


@pytest.mark.parametrize("lasts", [False, True], ids=["away for a while", "its key was refused"])
def test_while_the_provider_is_away_for_everyone_a_run_keeps_its_place(room, lasts):
    """It is no fault of the question. Three quick tries and on to the next one: that way an outage of five minutes ended a run
    with not one answer in it. What stands in the way of every question is known from the last one (``ModelProvider.trouble``)."""
    down = ProviderError("The chat model does not answer just now.", provider="scripted")
    run = room.ann.begin(room.ann.make_set(*three_questions()[:2]), JUDGED, judged=2)
    room.library.llm.trouble = Trouble(str(down), "Wait.", until=None if lasts else 1.0)
    waited = []
    for _ in range(going.TRIES_AWAY - 1):
        room.chat.trouble = [down]
        went = room.ann.go(run)
        assert went["entry"]["state"] == "waiting" and went["why"].startswith(str(down))
        waited.append(went["wait_s"])
    assert waited == [going.FAILED_S] * 2 + [going.AWAY_S] * (going.TRIES_AWAY - 3) and sum(waited) > 55 * 60
    if lasts:  # nobody can say how long whoever runs the server takes for that
        room.chat.trouble = [down]
        assert room.ann.go(run)["entry"]["state"] == "waiting"
    room.library.llm.trouble = None  # it answered somebody
    whole = room.ann.to_the_end(run)
    assert [(result["no_answer"], result["no_verdict"]) for result in whole["results"]] == [(None, None)] * 2


def test_a_provider_that_stays_away_is_not_asked_for_ever(room):
    down = ProviderError("The chat model does not answer just now.", provider="scripted")
    run = room.ann.begin(room.ann.make_set(three_questions()[0]), JUDGED, judged=1)
    room.library.llm.trouble = Trouble(str(down), "Wait.", until=1.0)
    room.chat.trouble = [down] * going.TRIES_AWAY
    whole = room.ann.to_the_end(run)
    assert [result["no_answer"] for result in whole["results"]] == [str(down)] and room.chat.trouble == []


def test_a_question_that_cannot_be_searched_for_is_in_no_average(room):
    run = room.ann.begin(room.ann.make_set(*three_questions()[:2]))
    room.search.trouble = [ProviderError("It is away.", provider="scripted") for _ in range(3)]
    whole = room.ann.to_the_end(run)
    assert [result["problem"] for result in whole["results"]] == ["It is away.", None]
    assert whole["results"][0]["scores"] == {"recall": None} and whole["entry"]["averages"] == {"recall": 1}
    assert whole["results"][0]["why_none"] == {"recall": "It is away."}


def test_without_a_chat_model_the_searches_are_measured_and_the_rest_says_why(room):
    run = room.ann.begin(room.ann.make_set(three_questions()[0]), JUDGED, judged=1)
    room.chat.trouble = [Refused("There is no chat model.", code="no_key", status=503)]
    [result] = room.ann.to_the_end(run)["results"]
    assert (result["no_answer"], result["scores"]["recall"]) == ("There is no chat model.", 1)


def test_a_pipeline_that_cannot_be_searched_says_so_and_what_was_done_is_kept(room):
    run = room.ann.begin(room.ann.make_set(*three_questions()))
    room.search.takes_s = 20.0
    assert room.ann.go(run)["entry"]["done"] == 1
    room.search.takes_s, room.search.trouble = 0.0, [Refused("Its passages are not made yet.", code="not_made", status=409)]
    assert _refused(room.ann.ask("POST", f"/runs/{run}/go")) == (409, "not_made", "Its passages are not made yet.")
    assert room.ann.go(run)["entry"]["state"] == "done"  # and nobody has to wait for it


# --------------------------------------------------------------------------- #
# Nothing asked twice across runs
# --------------------------------------------------------------------------- #


def test_the_same_again_asks_nothing(room):
    test_set = room.ann.make_set(*three_questions())
    first = room.ann.to_the_end(room.ann.begin(test_set, JUDGED, judged=3))
    room.chat.asked.clear()
    room.chat.calls = 0
    second = room.ann.to_the_end(room.ann.begin(test_set, [*JUDGED, "context_recall"], judged=3))
    assert room.chat.asked == [] and [result["answer"] for result in second["results"]] == [result["answer"] for result in first["results"]]
    assert [result["verdict"] for result in second["results"]] == [result["verdict"] for result in first["results"]]
    assert _scores(second)[0]["context_recall"] == 1  # another metric, from the verdict that is there


def test_another_right_answer_is_judged_anew_and_the_answer_is_not_written_again(room):
    question = three_questions()[0]
    room.ann.to_the_end(room.ann.begin(room.ann.make_set(question), JUDGED, judged=1))
    room.chat.asked.clear()
    whole = room.ann.to_the_end(room.ann.begin(room.ann.make_set({**question, "answer": "It is 800 euros."}), JUDGED, judged=1))
    assert [one["purpose"] for one in room.chat.asked] == ["judging"] and _scores(whole)[0]["answer_correctness"] == 0


@pytest.mark.parametrize("change", ["model", "instructions", "passages", "gone"])
def test_what_has_changed_is_asked_again(room, monkeypatch, change):
    test_set = room.ann.make_set(three_questions()[0])
    first = room.ann.begin(test_set, JUDGED, judged=1)
    room.ann.to_the_end(first)
    room.chat.asked.clear()
    if change == "model":
        room.library.llm.model = "judge-2"
    elif change == "instructions":
        monkeypatch.setattr(judge, "PROMPT", "another")
    elif change == "passages":
        room.library.files["ann_lease"]["pages"][0][1] = "It is due on the third day of the rent month."
    else:
        room.ann.told("DELETE", f"/runs/{first}")
    room.ann.to_the_end(room.ann.begin(test_set, JUDGED, judged=1))
    assert [one["purpose"] for one in room.chat.asked] == (["judging"] if change == "instructions" else ["answer", "judging"])


# --------------------------------------------------------------------------- #
# What a run will take
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("metrics, judged, answers, verdicts", [
    (["recall", "time_to_find"], 3, 0, 0), (["faithfulness"], 2, 2, 2), (["faithfulness"], 0, 0, 0), (["faithfulness", "tokens"], 2, 2, 2),
    (["word_f1"], 0, 3, 0), (["word_f1", "faithfulness"], 1, 3, 1), (["cost"], 0, 3, 0), (["faithfulness"], 10, 3, 3),
])
def test_what_it_will_take_is_told_before_and_holds(room, metrics, judged, answers, verdicts):
    body = {"test_set": room.ann.make_set(*three_questions()), "metrics": metrics, "judged": judged}
    told = room.ann.told("POST", "/runs/check", body)
    assert (told["searches"], told["answers"], told["judged"], told["calls"]) == (3, answers, verdicts, answers + verdicts)
    assert (told["calls_left"], told["days"], told["why"]) == (None, 1, None) and _as_it_is_stored() == []
    made = room.ann.told("POST", "/runs", body)
    assert {**told, "id": made["id"], "request_id": made["request_id"]} == made
    room.ann.to_the_end(made["id"])
    assert (len(room.search.asked), len(room.chat.of("answer")), len(room.chat.of("judging"))) == (3, answers, verdicts)


def test_a_run_that_needs_more_calls_than_are_left_says_so_before_it_starts(start):
    room = start(RAG_CHAT_BUDGET__CALLS_PER_DAY="100", RAG_CHAT_BUDGET__CALLS_PER_MINUTE="10", RAG_CHAT_BUDGET__TOKENS_PER_MINUTE="8000",
                 RAG_CHAT_BUDGET__MEASURING_PER_ACCOUNT_PER_DAY="10")
    questions = [asks(f"Question {n}?", "Yes.", id=f"q{n}") for n in range(12)]
    body = {"test_set": room.ann.make_set(*questions), "metrics": ["recall", "faithfulness"], "judged": 10}
    room.chat.calls = 7
    told = room.ann.told("POST", "/runs/check", body)
    assert (told["calls"], told["calls_left"], told["calls_a_day"], told["days"]) == (20, 7, 10, 3)
    assert told["why"] == (
        "This run can take 20 calls to the chat model, and you have 7 left for measuring today. Every search is measured now. The 10 answers with "
        "10 verdicts follow as there are calls. That is spread over 3 days at least."
    )
    assert told["seconds"] > 600  # a verdict takes a minute's share of tokens, so ten of them take ten minutes
    room.chat.calls = 20
    told = room.ann.told("POST", "/runs/check", body)
    assert (told["calls_left"], told["days"], told["why"]) == (20, 1, None)


def test_a_pipeline_that_asks_the_model_for_its_searches_counts_those_too(room):
    asking = Pipeline().model_copy(update={"question": Pipeline().question.model_copy(update={"wordings": 2})})
    room.save(room.ann, "p1", asking)
    room.chat.calls = 1
    told = room.ann.told("POST", "/runs/check", {"test_set": room.ann.make_set(*three_questions()), "metrics": ["recall"], "pipeline": "p1"})
    assert (told["calls"], told["answers"], told["days"]) == (3, 0, None)
    assert told["why"].endswith("Its pipeline asks the chat model for each search too, so a question that finds no call waits.")


@pytest.mark.parametrize("body, answer", [
    ({"metrics": ["recall", "magic"]}, (422, "unknown_metric")), ({"metrics": []}, (422, None)), ({"metrics": ["recall"], "judged": 11}, (422, None)),
    ({"metrics": ["recall"], "judged": -1}, (422, None)), ({"metrics": ["recall"], "k": 21}, (422, None)),
])
def test_what_cannot_be_measured_is_refused(room, body, answer):
    r = room.ann.ask("POST", "/runs", {"test_set": room.ann.make_set(*three_questions()), **body})
    assert r.status_code == answer[0] and (answer[1] is None or r.json()["code"] == answer[1])


def test_a_set_without_questions_cannot_be_measured(room):
    r = room.ann.ask("POST", "/runs", {"test_set": room.ann.make_set(), "metrics": ["recall"]})
    assert _refused(r) == (409, "no_questions", "This test set has no questions yet.")


# --------------------------------------------------------------------------- #
# Bounds
# --------------------------------------------------------------------------- #


def test_of_too_many_runs_the_oldest_goes(start):
    room = start(RAG_PIPELINES__RUNS_PER_ACCOUNT="3")
    test_set, his = room.ann.make_set(*three_questions()), room.bob.begin(room.bob.make_set(asks("Who?")))
    made = []
    for _ in range(5):
        room.clock.passes(60)
        made.append(room.ann.begin(test_set))
    assert [run["id"] for run in room.ann.told("GET", "/runs")["runs"]] == made[:1:-1]
    assert [run["id"] for run in room.bob.told("GET", "/runs")["runs"]] == [his]
    assert get_settings().pipelines.runs_per_account == 3 and type(get_settings().pipelines)().runs_per_account == 30


def _with_ids(monkeypatch: Any, numbers: Iterable[int]) -> None:
    """The ids of the next runs, which are made up else."""
    ids = iter(numbers)
    monkeypatch.setattr(runs, "uuid", SimpleNamespace(uuid4=lambda: uuid.UUID(int=next(ids))))


def test_runs_of_one_second_stand_in_the_order_they_were_begun_in_and_the_oldest_goes(start, monkeypatch):
    """Their times are whole seconds. Between equal ones the ids went, which are made up: the newest could be the one that goes."""
    room = start(RAG_PIPELINES__RUNS_PER_ACCOUNT="3")
    test_set = room.ann.make_set(*three_questions())
    _with_ids(monkeypatch, range(1, 6))
    made = [room.ann.begin(test_set) for _ in range(5)]
    listed = room.ann.told("GET", "/runs")["runs"]
    assert [run["id"] for run in listed] == made[:1:-1]
    assert [run["made_at"] - int(room.clock.at) for run in listed] == [4, 3, 2]


def test_of_two_runs_with_other_answers_to_the_same_the_newest_is_taken(room, monkeypatch):
    """Two that go on at the same time can both ask. The database gave their rows in no order that anybody had asked for."""
    test_set = room.ann.make_set(*three_questions())
    _with_ids(monkeypatch, (3, 2, 1))
    first, second, third = (room.ann.begin(test_set) for _ in range(3))
    for run_id in (first, second):
        whole = runs.read(room.ann.id, run_id)
        result = runs.Measured(question_id="q1", found=[], answer=f"As {run_id} has it.", answered_as="the same")
        runs.put(room.ann.id, run_id, whole.rev, whole.run.model_copy(update={"results": [result]}), "going", 0, None)
    assert runs.held_by_others(room.ann.id, third) == {"the same": second}


def test_an_account_measures_only_so_many_slices_an_hour(start):
    room = start(RAG_LIMITS__MEASURING="[2, 3600]")
    run = room.ann.begin(room.ann.make_set(*three_questions()))
    assert [room.ann.ask("POST", f"/runs/{run}/go").status_code for _ in range(3)] == [200, 200, 429]
    assert tuple(type(get_settings().limits)().measuring) == (240, 3600)


# --------------------------------------------------------------------------- #
# What is told of a result
# --------------------------------------------------------------------------- #


def test_why_there_is_no_value(room):
    questions = [
        asks("How much is the rent?", None, id="q1"), asks("Are cats allowed in the flat?", CATS, ("ann_lease", CATS), id="q2"),
        asks("Who gives consent for dogs?", DOGS, ("ann_lease", DOGS), id="q3"),
    ]
    whole = room.ann.to_the_end(room.ann.begin(room.ann.make_set(*questions), ["recall", "faithfulness", "answer_correctness"], judged=2))
    assert [result["why_none"] for result in whole["results"]] == [
        {"recall": "no marks", "answer_correctness": "no right answer"}, {},
        {"faithfulness": "no answer was asked for", "answer_correctness": "no answer was asked for"},
    ]


def test_an_answer_whose_language_the_rules_do_not_know_takes_the_judges_word(room):
    german = "Die Passagen sagen nichts über den Preis der Wohnung."
    room.chat.writes = lambda user: german
    question = asks("How much is the rent?", RENT, not_in_files=False)
    [result] = room.ann.to_the_end(room.ann.begin(room.ann.make_set(question), ["declined_wrongly"]))["results"]
    assert (result["declined"], result["why_none"]) == (None, {"declined_wrongly": "whether it declines cannot be told from its words"})
    rules = room.chat.judges
    room.chat.judges = lambda user: {**rules(user), "says_not_there": True}
    [result] = room.ann.to_the_end(room.ann.begin(room.ann.make_set(question), ["declined_wrongly", "faithfulness"], judged=1))["results"]
    assert (result["declined"], result["scores"]["declined_wrongly"]) == (True, 1)


def test_a_search_that_sends_nothing_does_not_better_the_averages(room):
    """Nobody is asked, and what is certain without a judge counts: nothing is covered, nothing agrees, nothing was answered."""
    room.search.sends = False
    metrics = ["faithfulness", "answer_correctness", "answer_relevancy", "context_recall", "context_precision", "names_covered", "declined_wrongly"]
    [result] = room.ann.to_the_end(room.ann.begin(room.ann.make_set(three_questions()[0]), metrics, judged=1))["results"]
    assert room.chat.asked == [] and (result["answer"], result["declined"], result["verdict"]) == (written.NOTHING_SENT, True, None)
    assert result["scores"] == {
        "faithfulness": None, "answer_correctness": 0, "answer_relevancy": 0, "context_recall": 0, "context_precision": None, "names_covered": None,
        "declined_wrongly": 1,
    }
    assert result["why_none"]["faithfulness"] == runs.NOT_ASKED


def test_members_are_told_times_in_steps_and_the_admin_exactly(room):
    for who, ms in ((room.ann, {"searching": 50.0}), (room.admin, {"question": 1.0, "searching": 12.0, "sent": 0.4})):
        whole = who.to_the_end(who.begin(who.make_set(asks("When do quiet hours begin?")), ["time_to_find"]))
        assert whole["results"][0]["ms"] == ms and _scores(whole)[0]["time_to_find"] == sum(ms.values())


def test_a_price_is_told_only_where_it_is_known(room, monkeypatch):
    from tests.pipelines.standins import put_in_place

    question = asks("How much is the rent?", RENT)
    [plain] = room.ann.to_the_end(room.ann.begin(room.ann.make_set(question), ["cost"]))["results"]
    room.library.llm.base_url = room.library.llm.DEFAULT_BASE_URL = "https://api.example"
    put_in_place(monkeypatch, "src.providers.prices:cost", lambda provider, model, read, wrote: ((read * 0.33 + wrote * 0.71) / 1e6, "2026-12-25"))
    [priced] = room.ann.to_the_end(room.ann.begin(room.ann.make_set(question), ["cost"]))["results"]
    room.library.llm.base_url = "https://a.gateway.example"
    [gateway] = room.ann.to_the_end(room.ann.begin(room.ann.make_set(question), ["cost"]))["results"]
    assert (plain["usd"], priced["usd"], gateway["usd"]) == (None, pytest.approx((100 * 0.33 + 10 * 0.71) / 1e6), None)


def test_the_words_of_the_passages_are_looked_up_and_go_with_the_file(room):
    run = room.ann.begin(room.ann.make_set(three_questions()[0]))
    whole = room.ann.to_the_end(run)
    first = whole["results"][0]["found"][0]
    name = f"{first['doc_id']}:{first['start']}:{first['end']}"
    assert whole["texts"][name] == {"text": RENT, "document_name": "lease.pdf"} and whole["texts_left_out"] == 0
    assert set(whole["texts"]) == {f"{one['doc_id']}:{one['start']}:{one['end']}" for one in whole["results"][0]["found"]}
    assert CATS not in runs.read(room.ann.id, run).run.model_dump_json()  # it was found, and only its place is kept
    del room.library.files["ann_lease"]
    assert room.ann.told("GET", f"/runs/{run}")["texts"][name] == {"text": None, "document_name": None}


def test_words_that_would_make_the_answer_too_large_are_left_out_and_counted(room, monkeypatch):
    run = room.ann.begin(room.ann.make_set(three_questions()[0]))
    room.ann.to_the_end(run)
    monkeypatch.setattr(runs, "room_for_words", lambda run: 300)
    whole = room.ann.told("GET", f"/runs/{run}")
    assert whole["texts_left_out"] == len(whole["results"][0]["found"]) - len(whole["texts"]) > 0
    sent = whole["results"][0]["sent"][0]
    assert f"{sent['doc_id']}:{sent['start']}:{sent['end']}" in whole["texts"]  # what was sent goes first


def test_two_runs_are_held_against_each_other(room):
    test_set = room.ann.make_set(*three_questions())
    room.save(room.ann, "p1", Pipeline(sent=Sent(count=1)))
    a, b = (room.ann.begin(test_set, JUDGED, judged=3, pipeline=pipeline) for pipeline in (None, "p1"))
    for run in (a, b):
        room.ann.to_the_end(run)
    told = room.ann.told("GET", f"/compare?a={a}&b={b}")
    assert [metric["id"] for metric in told["metrics"]] == JUDGED and told["questions"] == 3
    assert told["warning"] == "This finds large differences only."
    other = room.ann.begin(room.ann.make_set(asks("Another?")))
    assert _refused(room.ann.ask("GET", f"/compare?a={a}&b={other}"))[:2] == (409, "other_questions")


def test_the_site_counts_that_something_was_measured_and_nothing_of_it(room):
    test_set = room.ann.make_set(*three_questions())
    for metrics, judged in ((["recall"], 0), (JUDGED, 1)):
        room.ann.to_the_end(room.ann.begin(test_set, metrics, judged=judged))
    with session_scope() as db:
        counted = {(event.kind, event.n) for event in db.scalars(select(UsageEvent).where(UsageEvent.name == "measured"))}
    assert counted == {("searches", 3), ("answers", 3)}


# --------------------------------------------------------------------------- #
# What is stored, and what goes
# --------------------------------------------------------------------------- #


def test_nothing_of_a_run_can_be_read_in_the_database(room):
    room.search.rewords = True
    room.save(room.ann, "p1", name="Ann's secret pipeline")
    run = room.ann.begin(room.ann.make_set(three_questions()[0], name="Ann's secret set"), JUDGED, judged=1, pipeline="p1")
    room.chat.calls = 2
    room.ann.go(run)
    [(_, _, state, head, body)] = _as_it_is_stored()
    assert state == "waiting" and "reworded" in runs.read(room.ann.id, run).run.model_dump_json()
    for word in ("secret", "rent", "900", "reworded", "faithfulness", "recall"):
        assert word.encode() not in bytes(head) and word.encode() not in bytes(body)


def test_a_run_that_was_saved_with_another_key_is_listed_and_cannot_be_read(room, monkeypatch):
    run = room.ann.begin(room.ann.make_set(*three_questions()))
    monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
    reset_settings_cache()
    reset_secret_store()
    [listed] = room.ann.told("GET", "/runs")["runs"]
    assert (listed["id"], listed["test_set_name"]) == (run, runs.UNREADABLE)
    r = room.ann.ask("GET", f"/runs/{run}")
    assert _refused(r)[:2] == (409, "unreadable")


def test_a_test_set_takes_its_runs_with_it(room):
    mine, other = (room.ann.make_set(*three_questions(), name=name) for name in ("Mine", "Other"))
    run, kept = room.ann.begin(mine), room.ann.begin(other)
    room.ann.told("DELETE", f"/test-sets/{mine}")
    for method, path in (("GET", f"/runs/{run}"), ("POST", f"/runs/{run}/go"), ("DELETE", f"/runs/{run}"), ("GET", f"/compare?a={run}&b={kept}")):
        assert _refused(room.ann.ask(method, path)) == NO_RUN
    assert [one["id"] for one in room.ann.told("GET", "/runs")["runs"]] == [kept]
    assert [row[0] for row in _as_it_is_stored()] == [kept]  # out of the table, not only out of the list


def test_a_deleted_account_leaves_no_run_and_a_deleted_pipeline_leaves_them_all(room):
    room.save(room.ann, "p1", name="Mine")
    run, his = room.ann.begin(room.ann.make_set(*three_questions()), pipeline="p1"), room.bob.begin(room.bob.make_set(asks("Who?")))
    room.pipelines.clear()
    assert room.ann.to_the_end(run)["entry"]["pipeline_name"] == "Mine"  # it is written into the run
    with session_scope() as db:
        delete_account(db, room.ann.id)
    assert [row[0] for row in _as_it_is_stored()] == [his]


def test_deleting_a_run(room):
    run = room.ann.begin(room.ann.make_set(*three_questions()))
    assert room.ann.told("DELETE", f"/runs/{run}")["deleted"] is True
    assert _refused(room.ann.ask("DELETE", f"/runs/{run}")) == NO_RUN and _as_it_is_stored() == []


def test_as_the_site_does_it_can_lie_outside_what_a_person_can_choose(start):
    """Passages of 100 characters: the run is stored and read back as it was."""
    room = start(RAG_CHUNKER__CHUNK_SIZE="100", RAG_CHUNKER__OVERLAP="10", RAG_RETRIEVAL__RRF_K="5000")
    whole = room.ann.to_the_end(room.ann.begin(room.ann.make_set(*three_questions())))
    assert (whole["pipeline"]["cutting"]["size"], whole["pipeline"]["searching"]["constant"], whole["entry"]["pipeline_name"]) == (100, 5000, None)


def test_no_question_and_no_answer_stands_in_the_log(room, caplog):
    import logging

    with caplog.at_level(logging.DEBUG):
        run = room.ann.begin(room.ann.make_set(asks("Who keeps the quince of Zephyrine?", QUINCE)), JUDGED, judged=1)
        room.chat.trouble = [ProviderError("Away.", provider="scripted")]
        room.ann.go(run)
        room.ann.to_the_end(run)
    assert "ephyrine" not in caplog.text and "quince" not in caplog.text
