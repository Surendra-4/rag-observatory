"""The chat desk (src/chat_desk.py): never above what the provider allows, also with two servers counting at once; questions
keep their share; every answer says what it took; and nothing of a key or a person is learned, kept, logged or shown.

No chat model is called. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import threading
from datetime import date
from types import SimpleNamespace
from typing import Any, Dict, Iterator, List, Optional, Tuple

import pytest
from sqlalchemy import event, select, text
from sqlalchemy.exc import OperationalError

import src.providers.online_base as online_base
from src import chat_desk, forms, spent
from src.api import ratelimit
from src.config import PROJECT_ROOT, Limit, reset_settings_cache
from src.db.models import AppState
from src.db.session import get_engine, init_db, reset_engine, session_scope
from src.pipelines import registry
from src.pipelines.contracts import Enough, NotNow, Refused
from src.providers import prices
from src.providers.anthropic import AnthropicProvider
from src.providers.base import (
    ChatModelConfig,
    ChatNote,
    CutShort,
    NoAnswerError,
    ProviderAuthError,
    ProviderError,
    ProviderUnavailableError,
    Unanswered,
)
from src.providers.gemini import GeminiProvider
from src.providers.ollama import OllamaProvider
from src.providers.openai_compat import GroqProvider, OpenAIProvider
from tests.pipelines.standins import put_in_place
from tests.test_pipelines_api import API, CAMELS, QUESTION, _ask, _events, _join, _with_camels, needs_models, start  # noqa: F401
from tests.test_providers_online import FakeResp, http  # noqa: F401

MIDNIGHT = 1_766_620_800  # 25 December 2025, 00:00 UTC, in Unix time: any midnight does
DAY = 24 * 60 * 60
QUESTIONS, MEASURING = spent.CALLS_FOR_QUESTIONS, spent.CALLS_FOR_MEASURING

#: What the hosted site sets (src/api/hosted.py).
HOSTED = {
    "RAG_PIPELINES__MOST_CALLS": "3",
    "RAG_CHAT_BUDGET__CALLS_PER_DAY": "100",
    "RAG_CHAT_BUDGET__TOKENS_PER_DAY": "200000",
    "RAG_CHAT_BUDGET__CALLS_PER_MINUTE": "10",
    "RAG_CHAT_BUDGET__TOKENS_PER_MINUTE": "8000",
    "RAG_CHAT_BUDGET__QUESTIONS_PER_ACCOUNT_PER_DAY": "30",
    "RAG_CHAT_BUDGET__MEASURING_PER_ACCOUNT_PER_DAY": "10",
}
MINUTE = ("RAG_CHAT_BUDGET__CALLS_PER_MINUTE", "RAG_CHAT_BUDGET__TOKENS_PER_MINUTE")
BY_ACCOUNT = ("RAG_CHAT_BUDGET__QUESTIONS_PER_ACCOUNT_PER_DAY", "RAG_CHAT_BUDGET__MEASURING_PER_ACCOUNT_PER_DAY")


class Clock:
    """The time for all that counts here. Waiting moves it, and takes none."""

    def __init__(self) -> None:
        self.now, self.slept = float(MIDNIGHT), []  # type: ignore[var-annotated]

    def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


def _stop_the_clocks(set_to: Any, clock: Clock) -> None:
    set_to(spent, "_today", lambda: date.fromordinal(date(1970, 1, 1).toordinal() + int(clock.now) // DAY))
    set_to(ratelimit, "_now", lambda: int(clock.now))
    set_to(chat_desk, "_now", lambda: clock.now)
    set_to(chat_desk, "_sleep", clock.sleep)
    set_to(online_base, "_now", lambda: clock.now)


@pytest.fixture
def clock(monkeypatch) -> Clock:
    clock = Clock()
    _stop_the_clocks(monkeypatch.setattr, clock)
    return clock


@pytest.fixture
def site(monkeypatch, database_url, clock) -> Iterator[Any]:
    """The settings of the hosted site, those named left out and others put in."""

    def with_settings(*without: str, **more: str) -> None:
        for name in HOSTED:
            monkeypatch.delenv(name, raising=False)
        for name, value in {**HOSTED, "DATABASE_URL": database_url, **more}.items():
            if name not in without:
                monkeypatch.setenv(name, value)
        reset_settings_cache()

    with_settings()
    reset_engine()
    if get_engine().dialect.name == "sqlite":  # hundreds of small writes: none of them has to outlive the machine
        event.listen(get_engine(), "connect", lambda connection, _: connection.execute("PRAGMA synchronous = OFF"))
    init_db()
    chat_desk.forget()
    yield with_settings
    chat_desk.forget()
    monkeypatch.undo()
    reset_settings_cache()
    reset_engine()


class Model:
    """A chat model that writes the same each time and says how many tokens it took."""

    name, model, config, lacks_key = "groq", "openai/gpt-oss-120b", None, False
    capabilities = SimpleNamespace(label="Groq")

    def __init__(self, *replies: Any, read: int = 812, wrote: int = 143) -> None:
        self.replies, self.asked = list(replies), []  # type: ignore[var-annotated]
        self.tokens = {"prompt": read, "answer": wrote}

    def reply(self, system, user, *, form=None, max_tokens=512, temperature=0.2, note=None):
        self.asked.append((system, user, form))
        note.messages = [{"role": "user", "content": user}]
        reply = self.replies.pop(0) if self.replies else "Yes."
        if isinstance(reply, Exception):
            raise reply
        note.model, note.tokens = self.model, dict(self.tokens)
        return reply


def _library(llm: Any = None) -> Any:
    return SimpleNamespace(llm=llm or Model(), chat_model_missing=None)


def _who(name: Optional[str]) -> Any:
    return None if name is None else SimpleNamespace(id=name)


def _question(who: Optional[str] = "ann", llm: Any = None) -> Any:
    return chat_desk.for_a_question(_library(llm), _who(who))


def _measuring(who: Optional[str] = "ann", llm: Any = None) -> Any:
    return chat_desk.for_measuring(_library(llm), _who(who))


def _written(read: int = 812, wrote: int = 143, model: str = "openai/gpt-oss-120b") -> ChatNote:
    return ChatNote(messages=[{"role": "user", "content": "?"}], model=model, tokens={"prompt": read, "answer": wrote})


def _of_today(what: str) -> int:
    with session_scope() as db:
        return spent.of_today(db, what)


def _refusal(work: Any) -> Optional[NotNow]:
    try:
        work()
    except NotNow as exc:
        return exc
    return None


def _as_many_as_there_are(work: Any, tries: int = 200) -> int:
    """How often ``work`` could be done until it was refused."""
    for done in range(tries):
        if _refusal(work):
            return done
    raise AssertionError(f"never refused in {tries} tries")


# --------------------------------------------------------------------------- #
# 1. Never above a limit, with two servers
# --------------------------------------------------------------------------- #


def a_server_that_takes(tries: int, kind: str) -> None:
    """What each of the processes below runs: it takes as many calls as it gets, and says how many that were."""
    _stop_the_clocks(setattr, Clock())
    print("ready", flush=True)
    sys.stdin.readline()
    got = 0
    for n in range(tries):
        who = f"{os.getpid()}-{n}"
        got += _refusal((lambda: _question(who).turn("answer")) if kind == "question" else (lambda: _measuring(who).ask("judging", "s", "u"))) is None
    print(got, flush=True)


def _at_once(*jobs: Tuple[str, int]) -> int:
    """Start a server for each of ``jobs``, let them begin together, and add up what they got."""
    code = "from tests.test_pipelines_desk import a_server_that_takes; a_server_that_takes({}, {!r})"
    servers = [
        subprocess.Popen([sys.executable, "-c", code.format(tries, kind)], cwd=PROJECT_ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        for kind, tries in jobs
    ]
    for server in servers:
        assert server.stdout.readline() == "ready\n"
    for server in servers:
        server.stdin.write("go\n")
        server.stdin.flush()
    return sum(int(server.communicate(timeout=3600)[0]) for server in servers)


@pytest.mark.parametrize("kind, without, what, most, tries", [
    ("question", MINUTE, QUESTIONS, 100, 60),
    ("measuring", MINUTE, MEASURING, 40, 30),
    ("question", ("RAG_CHAT_BUDGET__TOKENS_PER_MINUTE",), QUESTIONS, 10, 12),
], ids=["a day of questions", "a day of measuring", "a minute"])
def test_two_servers_that_take_at_once_never_take_more_than_there_is(site, kind, without, what, most, tries):
    site(*without)
    taken = _at_once((kind, tries), (kind, tries))
    assert 0 < taken <= most and _of_today(what) == taken
    # What a server could not count in time it did not take. So the rest is there still, and not one more.
    names = iter(range(1000))
    one_more = (lambda: _question(f"late-{next(names)}").turn("answer")) if kind == "question" else (
        lambda: _measuring(f"late-{next(names)}").ask("judging", "s", "u"))
    assert taken + _as_many_as_there_are(one_more) == most == _of_today(what)


def test_a_server_that_answers_and_one_that_measures_never_pass_the_day_together(site):
    """Both take of the same ten calls that the day has left, and each counts them under a number of its own."""
    site(*MINUTE, *BY_ACCOUNT, RAG_CHAT_BUDGET__CALLS_PER_DAY="40")
    for _ in range(30):
        _question().turn("answer")
    taken = _at_once(("question", 12), ("measuring", 12))
    assert 0 < taken <= 10 and _of_today(QUESTIONS) + _of_today(MEASURING) == 30 + taken
    assert taken + _as_many_as_there_are(lambda: _question().turn("answer")) == 10


@pytest.mark.parametrize("first, second", [("judging", "answer"), ("answer", "judging")])
def test_the_last_call_of_a_day_is_given_out_once(site, monkeypatch, first, second):
    """One server is in the middle of taking it, for a question or to measure, when another comes for it for the other."""
    site(*MINUTE, *BY_ACCOUNT, RAG_CHAT_BUDGET__CALLS_PER_DAY="3")
    for _ in range(2):
        _question().turn("answer")
    refused: Dict[str, Optional[NotNow]] = {}

    def server(purpose: str) -> threading.Thread:
        work = (lambda: _question().turn("answer")) if purpose == "answer" else (lambda: _measuring().ask("judging", "s", "u"))
        return threading.Thread(target=lambda: refused.update({purpose: _refusal(work)}))

    one, other, in_the_middle, go_on = server(first), server(second), threading.Event(), threading.Event()
    fits = chat_desk._Budget._tokens_fit

    def _tokens_fit(self: Any, *of: Any) -> bool:
        if threading.current_thread() is one:
            in_the_middle.set()
            go_on.wait(600)
        return fits(self, *of)

    monkeypatch.setattr(chat_desk._Budget, "_tokens_fit", _tokens_fit)
    one.start()
    while not in_the_middle.wait(0.1):
        assert one.is_alive()
    other.start()
    other.join(2)  # time to take it too, if nothing held it back. On a machine too busy for that this proves less, and passes
    go_on.set()
    for thread in (one, other):
        thread.join(600)
    assert refused[first] is None and refused[second] is not None
    assert _of_today(QUESTIONS) + _of_today(MEASURING) == 3


# --------------------------------------------------------------------------- #
# 2. Questions keep their share
# --------------------------------------------------------------------------- #


def test_sixty_of_a_hundred_are_kept_for_questions_and_the_rest_stops_at_forty(site):
    site(*MINUTE, *BY_ACCOUNT)
    assert _as_many_as_there_are(lambda: _measuring().ask("judging", "s", "u")) == 40
    refused = _refusal(lambda: _measuring().ask("suggesting", "s", "u"))
    assert refused.wait_s == DAY and "What is left is for questions." in str(refused)
    # A question's own extra steps are of the same forty. Its answer is not.
    assert _refusal(lambda: _question().ask("steps", "s", "u")) and _refusal(lambda: _question().ask("rereading", "s", "u"))
    assert _as_many_as_there_are(lambda: _question().turn("answer")) == 60
    assert (_of_today(QUESTIONS), _of_today(MEASURING)) == (60, 40)


def test_questions_have_the_whole_day_when_nobody_measures(site):
    site(*MINUTE, *BY_ACCOUNT)
    assert _as_many_as_there_are(lambda: _question().turn("answer")) == 100
    # Then nobody can measure either, and is not told that the measurers used it up, or that something is left.
    refused = _refusal(lambda: _measuring().ask("judging", "s", "u"))
    assert refused.wait_s == DAY and "today’s are used up" in str(refused) and "What is left" not in str(refused)
    assert (_of_today(QUESTIONS), _of_today(MEASURING)) == (100, 0)


def test_measuring_stops_when_questions_have_used_the_day_up(site):
    site(*MINUTE, *BY_ACCOUNT)
    for _ in range(75):
        _question().turn("answer")
    assert _as_many_as_there_are(lambda: _measuring().ask("judging", "s", "u")) == 25
    assert _refusal(lambda: _question().turn("answer")).wait_s == DAY
    assert (_of_today(QUESTIONS), _of_today(MEASURING)) == (75, 25)


def test_an_extra_step_does_not_take_the_last_call_from_the_answer_it_is_for(site):
    site(*MINUTE, RAG_CHAT_BUDGET__CALLS_PER_DAY="5")
    for _ in range(3):
        _question("bob").turn("answer")
    desk = _question("ann")
    desk.ask("steps", "s", "u")
    for purpose in ("steps", "question"):  # measuring has one of its two left, and the day one
        assert "What is left is for questions." in str(_refusal(lambda: desk.ask(purpose, "s", "u")))
    desk.turn("answer")
    assert _of_today(QUESTIONS) + _of_today(MEASURING) == 5


def test_what_is_left_is_told_as_it_is_for_the_asker(site):
    site(*MINUTE, RAG_CHAT_BUDGET__CALLS_PER_DAY="50")  # of which measuring may have 20

    def left() -> Tuple[int, ...]:
        told = chat_desk.left_today(_library(), _who("ann"))
        with_an_answer = _question("ann").told({}, exact=True)["left_today"]
        return told["calls"]["left"], told["yours"]["questions"]["left"], told["yours"]["measuring"]["left"], with_an_answer

    assert left() == (50, 30, 10, 30)  # an account's own shares
    for _ in range(25):
        _question("bob").turn("answer")
    assert left() == (25, 25, 10, 25)  # a question: what the day has left
    for n in range(14):
        _measuring(f"c{n}").ask("judging", "s", "u")
    assert left() == (11, 11, 6, 11)  # measuring: what is left of its twenty,
    for n in range(7):
        _question(f"d{n}").turn("answer")
    assert left() == (4, 4, 4, 4)  # or of the day, if that is less


def test_the_calls_a_question_needs_to_be_understood_are_of_the_questions_share(site):
    desk = _question()
    desk.turn("follow_up")
    desk.noted("follow_up", Model(), _written())
    desk.ask("question", "s", "u")
    desk.turn("answer")
    assert (_of_today(QUESTIONS), _of_today(MEASURING)) == (3, 0)


def test_one_account_gets_its_part_of_a_day_and_no_more(site):
    site(*MINUTE)
    assert _as_many_as_there_are(lambda: _question("ann").turn("answer")) == 30
    assert _as_many_as_there_are(lambda: _measuring("ann").ask("judging", "s", "u")) == 10
    refused = _refusal(lambda: _question("ann").turn("answer"))
    assert refused.wait_s == DAY and "30" in str(refused) and "Try again in 24 hours." in str(refused)
    assert _question("bob").left("answer") == 30 and _measuring("bob").left("judging") == 10
    _question("bob").turn("answer")
    # What was refused took nothing of what is there for everyone.
    assert (_of_today(QUESTIONS), _of_today(MEASURING)) == (31, 10)


def test_a_new_day_starts_anew_and_owes_the_last_one_nothing(site, clock):
    site(*MINUTE, *BY_ACCOUNT)
    clock.now = MIDNIGHT + DAY - 30
    desk = _question()
    desk.turn("answer")
    clock.now = MIDNIGHT + DAY + 5
    failed = ChatNote(messages=[{}], error=ProviderUnavailableError("away"))
    desk.noted("answer", Model(), failed)  # what goes back is yesterday's
    assert _of_today(QUESTIONS) == 0 and _of_today(spent.TOKENS_READ) == 0
    assert _as_many_as_there_are(lambda: _question().turn("answer")) == 100


@pytest.mark.parametrize("a_day, rest", [(1, 0), (3, 1), (100, 40), (1000, 400)])
def test_what_does_not_divide_is_the_questions(site, a_day, rest):
    site(*BY_ACCOUNT, RAG_CHAT_BUDGET__CALLS_PER_DAY=str(a_day))
    assert (_question().left("answer"), _measuring().left("judging")) == (a_day, rest)


@pytest.mark.parametrize("before", [0, 60])
def test_the_tokens_of_a_day_are_kept_for_questions_too(site, before):
    """Forty calls with very long texts would use up the tokens of all hundred. Every call that the day has left can be a
    question's, also after the sixtieth."""
    site(*MINUTE, *BY_ACCOUNT)
    llm = Model(read=9_000, wrote=1_000)

    def asked() -> None:
        desk = _question()
        desk.turn("answer")
        desk.noted("answer", Model(), _written(read=900, wrote=200))

    for _ in range(before):
        asked()
    measured = _as_many_as_there_are(lambda: _measuring(llm=llm).ask("judging", "s", "u" * 36_000))
    assert 0 < measured < 20 and _of_today(spent.TOKENS_READ) + _of_today(spent.TOKENS_WRITTEN) < 200_000
    assert before + measured + _as_many_as_there_are(asked) == 100
    assert _of_today(spent.TOKENS_READ) + _of_today(spent.TOKENS_WRITTEN) <= 200_000


def test_no_more_tokens_are_taken_in_a_day_than_there_are(site):
    site(*MINUTE, *BY_ACCOUNT, RAG_CHAT_BUDGET__TOKENS_PER_DAY="5000")

    def asked() -> None:
        desk = _question()
        desk.turn("answer")
        desk.noted("answer", Model(), _written(read=900, wrote=100))

    assert _as_many_as_there_are(asked) == 4  # 4,000 are gone, and one more may take more than the 1,000 that are left
    assert _refusal(asked).wait_s == DAY


# --------------------------------------------------------------------------- #
# 3. By the minute
# --------------------------------------------------------------------------- #


def test_a_question_waits_for_its_turn_and_says_how_long_that_took(site, clock):
    site("RAG_CHAT_BUDGET__TOKENS_PER_MINUTE")
    clock.now = MIDNIGHT + 45
    for n in range(10):
        _question(f"a{n}").turn("answer")
    desk = _question("bob")
    desk.turn("answer")
    assert clock.slept == [15] and clock.now == MIDNIGHT + 60
    desk.noted("answer", Model(), _written())
    told = desk.told({"searching": 40.0, "writing": 16_250.0}, exact=True)
    assert told["stages"] == [{"stage": "searching", "ms": 40.0}, {"stage": "waiting", "ms": 15_000.0}, {"stage": "writing", "ms": 1_250.0}]


def test_a_wait_is_told_before_it_begins_and_who_goes_away_meanwhile_takes_no_call(site, clock):
    site("RAG_CHAT_BUDGET__TOKENS_PER_MINUTE")
    clock.now = MIDNIGHT + 45
    for n in range(10):
        _question(f"a{n}").turn("answer")
    waiting = _question("bob").waits("answer")
    assert next(waiting) == 15 and clock.slept == [] and _of_today(QUESTIONS) == 11
    before = set(threading.enumerate())
    waiting.close()  # type: ignore[attr-defined]
    for thread in set(threading.enumerate()) - before:
        thread.join(30)
    assert clock.slept == [] and _of_today(QUESTIONS) == 10 and _question("bob").left("answer") == 30
    assert list(_question("bob").waits("answer")) == [15] and clock.slept == [15] and _of_today(QUESTIONS) == 11


def test_a_long_text_has_more_set_aside_than_a_short_one(site, clock):
    _question("ann").turn("answer", 1500)  # what the site sends by default
    assert _of_today(spent.TOKENS_READ) == 1200
    _question("bob").turn("answer", 20_000)
    assert _of_today(spent.TOKENS_READ) == 1200 + 800 + 5000
    assert _refusal(lambda: _question("eve").turn("answer", 8000)).wait_s == 60  # 7,000 of the minute's 8,000 are gone
    _question("eve").turn("follow_up", 1000)
    assert _of_today(spent.TOKENS_READ) == 7500


def test_a_question_that_would_wait_too_long_is_told_when_to_come_back(site, clock):
    site("RAG_CHAT_BUDGET__TOKENS_PER_MINUTE")
    clock.now = MIDNIGHT + 10
    for n in range(10):
        _question(f"a{n}").turn("answer")
    refused = _refusal(lambda: _question("bob").turn("answer"))
    assert clock.slept == [] and refused.wait_s == 50 and str(refused).endswith("Try again in 50 seconds.")
    assert (refused.status, refused.code, refused.details) == (429, "not_now", {"retry_after_s": 50})
    # What it had of the day went back.
    assert _of_today(QUESTIONS) == 10 and _question("bob").left("answer") == 30


def test_a_question_waits_twenty_seconds_in_all_and_not_for_each_call(site, clock):
    site("RAG_CHAT_BUDGET__TOKENS_PER_MINUTE", *BY_ACCOUNT)
    clock.now = MIDNIGHT + 45
    fill = lambda: [_question().turn("answer") for _ in range(10)]  # noqa: E731
    fill()
    desk = _question("bob")
    desk.turn("follow_up")
    clock.now = MIDNIGHT + 60 + 45
    for _ in range(9):
        _question().turn("answer")
    assert _refusal(lambda: desk.turn("answer")).wait_s == 15 and clock.slept == [15]


def test_everything_else_is_told_at_once(site, clock):
    clock.now = MIDNIGHT + 59
    short = Model(read=100, wrote=20)
    for _ in range(4):
        _measuring(None, short).ask("judging", "s", "u")
    for work in (lambda: _measuring(None).ask("judging", "s", "u"), lambda: _question().ask("steps", "s", "u")):
        assert _refusal(work).wait_s == 1
    assert clock.slept == []


def test_measuring_leaves_questions_their_part_of_a_minute(site):
    site(*BY_ACCOUNT)
    assert _as_many_as_there_are(lambda: _measuring(llm=Model(read=100, wrote=20)).ask("judging", "s", "u")) == 4
    assert _refusal(lambda: _question().turn("answer")) is None


def test_the_tokens_of_a_minute_are_shared_out_like_its_calls(site, clock):
    site("RAG_CHAT_BUDGET__CALLS_PER_MINUTE", *BY_ACCOUNT)

    def asked(tokens: int) -> None:
        desk = _question()
        desk.turn("answer")
        desk.noted("answer", Model(), _written(read=tokens, wrote=0))

    assert _as_many_as_there_are(lambda: asked(2_000)) == 4  # 8,000, by what they really took
    clock.now += 60
    assert _as_many_as_there_are(lambda: asked(100)) > 40  # what was set aside for them and not used went back


# --------------------------------------------------------------------------- #
# 4. Stopped, and failed
# --------------------------------------------------------------------------- #


def test_a_stopped_answer_is_a_call_and_nothing_written(site):
    desk = _question()
    desk.turn("answer")  # and `noted` never comes
    assert _of_today(QUESTIONS) == 1 and _of_today(spent.TOKENS_WRITTEN) == 0
    assert desk.told({}, exact=True)["calls"] == []


@pytest.mark.parametrize("note", [
    ChatNote(messages=[{"role": "user", "content": "?"}], error=ProviderUnavailableError("Groq cannot be reached right now.")),
    ChatNote(error=ProviderAuthError("Groq requires an API key but none is configured.")),
], ids=["not taken", "never sent"])
def test_a_call_that_failed_gives_back_what_it_took(site, note):
    desk = _question()
    desk.turn("answer")
    assert _of_today(QUESTIONS) == 1 and _of_today(spent.TOKENS_READ) > 0
    desk.noted("answer", Model(), note)
    assert [_of_today(what) for what in (QUESTIONS, spent.TOKENS_READ, spent.TOKENS_WRITTEN)] == [0, 0, 0]
    assert desk.left("answer") == 30 and desk.told({}, exact=True)["calls"] == []
    with session_scope() as db:
        assert set(db.scalars(select(ratelimit.RateLimit.count))) == {0}


@pytest.mark.parametrize("lines, status, counted", [
    ([], 503, 0),
    ([b'data: {"model": "openai/gpt-oss-120b", "choices": [{"delta": {"content": "In "}}]}'], 200, 1),
], ids=["refused", "broken off"])
def test_a_real_provider_says_in_its_note_whether_it_took_the_call(site, http, lines, status, counted):  # noqa: F811
    """Nobody else does for a stream whose steps were not asked for (routes/ask.py)."""
    http.next_response = FakeResp(status_code=status, lines=lines)
    desk, llm, note = _question(llm=_groq()), _groq(), ChatNote()
    desk.turn("answer")
    with pytest.raises(ProviderUnavailableError):
        list(llm.stream_generate("?", ["Words."], note=note))
    desk.noted("answer", llm, note)
    assert _of_today(QUESTIONS) == counted


def test_an_answer_that_broke_off_was_begun_and_counts(site):
    desk = _question()
    desk.turn("answer")
    desk.noted("answer", Model(), ChatNote(messages=[{}], model="openai/gpt-oss-120b", error=ProviderUnavailableError("stopped partway")))
    assert _of_today(QUESTIONS) == 1


def test_a_call_that_was_refused_gives_nothing_back(site):
    """The stream notes the answer also when there was no call to it left (routes/ask.py)."""
    site(*MINUTE, RAG_CHAT_BUDGET__QUESTIONS_PER_ACCOUNT_PER_DAY="1")
    _question().turn("answer")
    desk = _question()
    with pytest.raises(NotNow) as refused:
        desk.turn("answer")
    desk.noted("answer", Model(), ChatNote(error=refused.value))
    assert _of_today(QUESTIONS) == 1 and desk.left("answer") == 0


def test_a_database_that_is_away_is_no_call_and_no_lost_answer(site, monkeypatch, caplog):
    desk = _question()
    desk.turn("answer")

    def away(*args: Any, **how: Any) -> None:
        raise OperationalError("UPDATE spent", {"who": "ann-of-the-lighthouse"}, Exception("the server closed the connection"))

    monkeypatch.setattr(chat_desk, "session_scope", away)
    monkeypatch.setattr(ratelimit, "session_scope", away)
    refused = _refusal(lambda: _question().turn("answer"))
    assert refused.wait_s > 0 and "Try again" in str(refused)
    desk.noted("answer", Model(), _written())
    told = desk.told({"writing": 1.0}, exact=True)
    assert told["read"] == 812 and told["left_today"] is None
    assert "OperationalError" in caplog.text and "lighthouse" not in caplog.text


# --------------------------------------------------------------------------- #
# One call of new code
# --------------------------------------------------------------------------- #

FORM = {
    "type": "object", "additionalProperties": False, "required": ["parts", "search"],
    "properties": {"parts": {"type": "array", "items": {"type": "string"}, "maxItems": 2}, "search": {"type": "boolean"}},
}


@pytest.mark.parametrize("said, form", [
    ('{"parts": ["a"], "search": true}', {"parts": ["a"], "search": True}),
    ('```json\n{"parts": [], "search": false}\n```', {"parts": [], "search": False}),
    ('{"parts": ["a", "b", "c"], "search": true}', None),
    ('{"parts": [1], "search": true}', None),
    ('{"parts": ["a"]}', None),
    ('{"parts": ["a"], "search": 1}', None),
    ('{"parts": ["a"], "search": true, "more": 1}', None),
    ('["a"]', None),
    ("Certainly! Here are the parts.", None),
    ("", None),
])
def test_a_reply_is_read_as_the_form_that_was_asked_for(site, said, form):
    llm = Model(said)
    reply = _question(llm=llm).ask("question", "Take it apart.", "Rent and pets?", form=FORM)
    assert (reply.text, reply.form, reply.read, reply.wrote, reply.model) == (said, form, 812, 143, "openai/gpt-oss-120b")
    [(system, user, sent)] = llm.asked
    assert system.startswith("Take it apart.") and json.dumps(FORM) in system and (user, sent) == ("Rent and pets?", FORM)


@pytest.mark.parametrize("value, form, fits", [
    (None, {"type": ["string", "null"]}, True), (3, {"type": "integer", "minimum": 1, "maximum": 3}, True), (4, {"type": "integer", "maximum": 3}, False),
    (2.5, {"type": "number"}, True), (True, {"type": "integer"}, False), ("no", {"enum": ["yes", "no"]}, True), ("maybe", {"enum": ["yes", "no"]}, False),
    ("x", {"anyOf": [{"type": "integer"}, {"type": "string"}]}, True), ([], {"type": "array", "minItems": 1}, False),
])
def test_what_fits_a_form(value, form, fits):
    assert forms.fits(value, form) is fits


def test_a_model_that_writes_nothing_gives_an_empty_reply_and_the_call_counts(site):
    nothing = NoAnswerError("Groq declined to answer this question.", declined=True)

    class Declines(Model):
        def reply(self, *args: Any, note: Any = None, **how: Any) -> str:
            note.messages, note.model, note.tokens = [{}], self.model, dict(self.tokens)
            raise nothing

    assert _measuring(llm=Declines()).ask("judging", "s", "u", form=FORM)[:4] == ("", None, 812, 143)
    assert _of_today(MEASURING) == 1


def test_a_provider_that_has_no_call_left_is_a_not_now(site):
    full = ProviderUnavailableError("Groq refused the request (HTTP 429): Rate limit reached.")
    full.status_code = 429
    llm = Model(full, ProviderError("Groq request failed (HTTP 413)."))
    llm.allowed = online_base.Allowed(at=MIDNIGHT, retry_after_s=7)  # type: ignore[attr-defined]
    desk = _measuring(llm=llm)
    assert _refusal(lambda: desk.ask("judging", "s", "u")).wait_s == 7
    with pytest.raises(ProviderError, match="413"):  # anything else is what it is
        desk.ask("judging", "s", "u")
    assert _of_today(MEASURING) == 0


def test_no_chat_model_is_said_and_not_tried(site):
    library = SimpleNamespace(llm=Model(), chat_model_missing=("no_chat_model", "No chat model is set up."))
    with pytest.raises(Refused) as refused:
        chat_desk.for_measuring(library, _who("ann")).ask("judging", "s", "u")
    assert (refused.value.code, refused.value.status) == ("no_chat_model", 503) and _of_today(MEASURING) == 0


@pytest.mark.parametrize("follow_up, asks", [(False, 2), (True, 1)])
def test_a_question_has_so_many_calls_and_the_last_is_for_its_answer(site, follow_up, asks):
    site(*MINUTE)
    desk = _question()
    if follow_up:
        desk.turn("follow_up")
        desk.noted("follow_up", Model(), _written())
    for _ in range(asks):
        desk.ask("steps", "s", "u")
    with pytest.raises(Enough):
        desk.ask("steps", "s", "u")
    desk.turn("answer")
    assert _of_today(QUESTIONS) + _of_today(MEASURING) == 3


def test_a_question_has_so_many_seconds(site, monkeypatch):
    now = [100.0]
    monkeypatch.setattr(chat_desk, "_passed", lambda: now[0])
    desk = _question()
    now[0] = 159.9
    desk.ask("steps", "s", "u")
    now[0] = 160.0
    with pytest.raises(Enough):
        desk.ask("steps", "s", "u")
    desk.turn("answer")


def test_a_server_of_ones_own_has_no_budget_and_writes_nothing_down(site):
    site(*HOSTED)
    desk, measuring = _question(None), _measuring(None)
    for _ in range(50):
        measuring.ask("judging", "s", "u")
    desk.ask("question", "s", "u")
    desk.turn("answer")
    desk.noted("answer", Model(), _written())
    assert desk.left("answer") is measuring.left("judging") is None
    told = desk.told({"writing": 3.0}, exact=True)
    assert [call["for"] for call in told["calls"]] == ["question", "answer"] and told["left_today"] is None
    with get_engine().connect() as db:
        assert {db.scalar(text(f"SELECT count(*) FROM {table}")) for table in ("spent", "rate_limits", "app_state")} == {0}


# --------------------------------------------------------------------------- #
# 5. No key, and nothing of a person
# --------------------------------------------------------------------------- #

A_KEY = "gsk_" + "a1B2" * 12
#: As Groq's page describes them (https://console.groq.com/docs/rate-limits), among others that could hold anything.
HEADERS = {
    "x-ratelimit-limit-requests": "100", "x-ratelimit-remaining-requests": "70", "x-ratelimit-reset-requests": "7h12m0.5s",
    "x-ratelimit-limit-tokens": "8000", "x-ratelimit-remaining-tokens": "7997", "x-ratelimit-reset-tokens": "7.66s",
    "authorization": f"Bearer {A_KEY}", "x-api-key": A_KEY, "x-request-id": f"req_{A_KEY}", "set-cookie": f"session={A_KEY}",
    "x-groq-organization": "org_01hqzk3v9xf8tb2m7n4c5d6e7f",
}
SECRET_QUESTION = "Does Maria Keller owe rent?"


def _groq(model: str = "openai/gpt-oss-120b", base_url: Optional[str] = None) -> GroqProvider:
    return GroqProvider(ChatModelConfig(provider="groq", model=model, base_url=base_url), api_key=A_KEY)


def _said(content: str = "Yes.", status: int = 200, headers: Optional[Dict[str, str]] = None, model: str = "openai/gpt-oss-120b") -> FakeResp:
    said = FakeResp(status_code=status, json_data={
        "model": model, "choices": [{"message": {"content": content}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 812, "completion_tokens": 143},
    }, text=content)
    said.headers = HEADERS if headers is None else headers  # type: ignore[attr-defined]
    return said


def _everything_kept() -> str:
    with get_engine().connect() as db:
        return "\n".join(str(tuple(row)) for table in ("spent", "rate_limits", "app_state") for row in db.execute(text(f"SELECT * FROM {table}")))


def test_only_the_numbers_of_the_named_headers_are_learned(site, http, caplog):  # noqa: F811
    caplog.set_level(logging.DEBUG)
    http.next_response = _said()
    llm = _groq()
    _measuring("ann-of-the-lighthouse", llm).ask("judging", "Judge it.", SECRET_QUESTION)
    assert llm.allowed == online_base.Allowed(
        at=MIDNIGHT, calls_per_day=100, calls_left=70, calls_full_in_s=25_920.5, tokens_per_minute=8000, retry_after_s=None)
    with session_scope() as db:
        [value] = db.scalars(select(AppState.value))
    assert {name: type(kept) for name, kept in value.items() if name != "model"} == {
        "at": float, "calls_per_day": int, "calls_left": int, "calls_full_in_s": float, "tokens_per_minute": int}
    for secret in (A_KEY, A_KEY[4:20], "org_", "Bearer", "Maria", "owe rent", "lighthouse", "Judge it", "Yes."):
        assert secret not in _everything_kept() + caplog.text, secret


@pytest.mark.parametrize("said", [A_KEY, f"100 {A_KEY}", "-5", "1e9", "", "0x64", "100;" + A_KEY, "9" * 40, "nan", None, b"100"])
def test_a_named_header_that_holds_anything_but_a_number_is_passed_over(site, http, said):  # noqa: F811
    http.next_response = _said(headers={name: said for name in HEADERS if name.startswith("x-ratelimit")} | {"retry-after": said})
    llm = _groq()
    _measuring(llm=llm).ask("judging", "s", "u")
    assert llm.allowed is None and A_KEY not in _everything_kept()
    with session_scope() as db:
        assert db.scalars(select(AppState.value)).all() == []


@pytest.mark.parametrize("said, seconds", [("2m59.56s", 179.56), ("7.66s", 7.66), ("120ms", 0.12), ("1d2h", 93_600.0), ("2", 2.0), ("m", None), ("5 minutes", None)])
def test_how_long_groq_says_it_takes(said, seconds):
    allowed = online_base.allowed_by("groq", {"x-ratelimit-reset-requests": said})
    assert (None if allowed is None else allowed.calls_full_in_s) == (None if seconds is None else pytest.approx(seconds))


def test_a_refusal_is_learned_from_too_and_a_refused_key_is_in_no_error(site, http, caplog):  # noqa: F811
    caplog.set_level(logging.DEBUG)
    said = json.dumps({"error": {"message": f"Rate limit reached for key {A_KEY}. Please try again in 14m24s."}})
    http.next_response = _said(said, status=429, headers={**HEADERS, "x-ratelimit-remaining-requests": "0", "retry-after": "864"})
    refused = _refusal(lambda: _measuring(llm=_groq()).ask("judging", "s", SECRET_QUESTION))
    assert refused.wait_s == 864 and _of_today(MEASURING) == 0
    assert A_KEY not in str(refused) + str(refused.details) + caplog.text + _everything_kept()
    # None is left, by the provider's own count: a question is told so and does not run into the same wall.
    refused = _refusal(lambda: _question(llm=_groq()).turn("answer"))
    assert refused is not None and 0 < refused.wait_s <= 864


def test_the_other_providers_headers_do_not_say_of_what_they_are_and_are_not_read(http):  # noqa: F811
    http.next_response = _said()
    llm = OpenAIProvider(ChatModelConfig(provider="openai", model="gpt-6.2-sol"), api_key=A_KEY)
    llm.complete("?")
    assert llm.allowed is None


def test_what_is_learned_counts_in_place_of_the_setting_and_on_the_next_server_too(site, http):  # noqa: F811
    site(*BY_ACCOUNT, *MINUTE)
    http.next_response = _said(headers={"x-ratelimit-limit-requests": "50"})
    _measuring(llm=_groq()).ask("judging", "s", "u")
    chat_desk.forget()  # as a server that has just started
    assert _question(llm=_groq()).left("answer") == 49 and _measuring(llm=_groq()).left("judging") == 19
    assert _question(llm=_groq("openai/gpt-oss-20b")).left("answer") == 99  # of another model it says nothing


def test_it_is_written_down_once_a_minute_at_most(site, http, clock):  # noqa: F811
    site(*BY_ACCOUNT, *MINUTE)
    http.next_response = _said()

    def version() -> int:
        with session_scope() as db:
            return db.scalars(select(AppState.version)).one()

    seen = []
    for later in (0, 1, 58, 1, 30):
        clock.now += later
        chat_desk.forget()  # also over several servers
        _measuring(llm=_groq()).ask("judging", "s", "u")
        seen.append(version())
    assert seen == [1, 1, 1, 2, 2]


def test_calls_that_went_past_the_desk_are_the_measurers_loss(site, http, clock):  # noqa: F811
    """Seventy of the hundred are gone by the provider's own count, though the desk gave out one. What is left is the questions'."""
    site(*BY_ACCOUNT, *MINUTE)
    http.next_response = _said(headers={**HEADERS, "x-ratelimit-remaining-requests": "30", "x-ratelimit-reset-requests": "16h48m"})
    _measuring(llm=_groq()).ask("judging", "s", "u")
    assert _measuring(llm=_groq()).left("judging") == 0 and _question(llm=_groq()).left("answer") == 30
    refused = _refusal(lambda: _measuring(llm=_groq()).ask("judging", "s", "u"))
    assert refused.wait_s > 0 and _of_today(MEASURING) == 1
    clock.now += 16 * 3600 + 48 * 60  # it fills up again, as it says
    assert _question(llm=_groq()).left("answer") == 99 and _measuring(llm=_groq()).left("judging") == 39


# --------------------------------------------------------------------------- #
# A reply in a fixed form, as each provider is asked for it
# --------------------------------------------------------------------------- #


def test_the_system_part_and_the_users_part_stay_apart(http):  # noqa: F811
    http.next_response = _said()
    note = ChatNote()
    assert _groq().reply("Rules.", "A file's words.", note=note) == "Yes."
    sent = http.calls[-1]["json"]
    assert sent["messages"] == [{"role": "system", "content": "Rules."}, {"role": "user", "content": "A file's words."}] == note.messages
    assert sent["stream"] is False and "response_format" not in sent and note.tokens["prompt"] == 812


def test_an_openai_style_provider_is_held_to_the_form(http):  # noqa: F811
    http.next_response = _said("{}")
    open_form = {"type": "object", "properties": {"maximum": {"type": "integer"}}}  # a field may be called so
    parts, search = {"type": "array", "items": {"type": "string"}}, {"type": "boolean"}
    sent = {**FORM, "properties": {"parts": parts, "search": search}}  # without how many: the desk sees to that
    for form, strict, schema in ((FORM, True, sent), (open_form, False, open_form), ({**FORM, "required": ["parts"]}, False, {**sent, "required": ["parts"]})):
        _groq().reply("s", "u", form=form)
        assert http.calls[-1]["json"]["response_format"] == {
            "type": "json_schema", "json_schema": {"name": "reply", "strict": strict, "schema": schema}}


def test_a_model_that_takes_no_form_is_asked_without_one(http):  # noqa: F811
    refused = FakeResp(status_code=400, text='{"error":{"message":"This model does not support response format `json_schema`."}}')
    http.scripted = [refused, _said("{}")]
    assert _groq("some-model").reply("s", "u", form=FORM) == "{}"
    assert ["response_format" in call["json"] for call in http.calls] == [True, False]


def test_a_reply_that_groq_itself_finds_unfit_is_an_unfit_reply(site, http):  # noqa: F811
    http.next_response = _said(json.dumps({"error": {"message": "Generated JSON does not match the expected schema. Please adjust your prompt."}}), status=400)
    assert _measuring(llm=_groq()).ask("judging", "s", "u", form=FORM).form is None
    assert _of_today(MEASURING) == 1  # it wrote something, and that was not it
    with pytest.raises(ProviderError):  # the same words where no form was asked for are an error like any other
        _measuring(llm=_groq()).ask("judging", "s", "u")


@pytest.mark.parametrize("make", [
    lambda: AnthropicProvider(ChatModelConfig(provider="anthropic", model="claude-sonnet-5-5"), api_key=A_KEY),
    lambda: GeminiProvider(ChatModelConfig(provider="gemini", model="gemini-4-hydrogen"), api_key=A_KEY),
])
def test_the_others_are_told_the_form_in_words_alone(site, http, make):  # noqa: F811
    http.next_response = FakeResp(json_data={
        "content": [{"type": "text", "text": "{}"}], "candidates": [{"content": {"parts": [{"text": "{}"}]}, "finishReason": "STOP"}]})
    _measuring(llm=make()).ask("judging", "Judge.", "u", form=FORM)
    sent = http.calls[-1]["json"]
    assert "response_format" not in sent and json.dumps(json.dumps(FORM))[1:-1] in json.dumps(sent)


def test_ollama_takes_both_parts_and_the_form(monkeypatch):
    sent: List[Dict[str, Any]] = []

    def post(url: str, json: Dict[str, Any], **how: Any) -> Any:
        sent.append(json)
        lines = [b'{"response": "{}"}', b'{"done": true, "model": "tinyllama", "prompt_eval_count": 9, "eval_count": 2}']
        return SimpleNamespace(raise_for_status=lambda: None, iter_lines=lambda: iter(lines))

    monkeypatch.setattr("src.providers.ollama.requests.post", post)
    note = ChatNote()
    assert OllamaProvider(ChatModelConfig()).reply("Rules.", "Words.", form=FORM, note=note) == "{}"
    assert (sent[0]["system"], sent[0]["prompt"], sent[0]["format"]) == ("Rules.", "Words.", FORM)
    assert note.tokens == {"prompt": 9, "answer": 2}
    list(OllamaProvider(ChatModelConfig()).stream_generate("?"))
    assert "format" not in sent[1] and "system" not in sent[1]


# --------------------------------------------------------------------------- #
# 6. Prices
# --------------------------------------------------------------------------- #


def test_a_model_in_the_list_has_its_price_with_the_day_and_the_page():
    for listed in prices.PRICES.values():
        for price in listed.values():
            assert price.read > 0 and price.wrote > 0 and price.page.startswith("https://")
            assert date.fromisoformat(price.day) <= date.today()
    assert prices.cost("groq", "openai/gpt-oss-120b", 812, 143) == (pytest.approx((812 * 0.33 + 143 * 0.71) / 1e6), "2026-12-25")


@pytest.mark.parametrize("provider, model", [
    ("groq", "openai/gpt-oss-240b"), ("groq", "gpt-oss-120b"), ("openrouter", "openai/gpt-6.2-sol"), ("ollama", "tinyllama"), ("groq", None), ("groq", ""),
    ("openai", "gpt-6.2-sol-mini"), ("nobody", "openai/gpt-oss-120b"),
])
def test_any_other_has_none_and_none_is_guessed(provider, model):
    assert prices.cost(provider, model, 812, 143) is None


def test_a_dated_name_is_the_same_model_and_a_prompt_beyond_the_list_has_no_price():
    assert prices.cost("openai", "gpt-6.2-sol-2026-11-05", 10, 10) == prices.cost("openai", "gpt-6.2-sol", 10, 10)
    assert prices.cost("openai", "gpt-6.2-sol", 272_000, 1) and prices.cost("openai", "gpt-6.2-sol", 272_001, 1) is None
    assert prices.cost("anthropic", "claude-haiku-5-5", 100_001, 1) is None


def _took(llm: Any, *notes: ChatNote) -> Dict[str, Any]:
    desk = _question(None, llm)
    for note in notes:
        desk.turn("answer")
        desk.noted("answer", llm, note)
    return desk.told({"searching": 41.2, "writing": 1201.0}, exact=False)


def test_an_answer_has_a_cost_only_if_all_its_calls_have_one(site):
    site(*HOSTED)
    known = _took(_groq(), _written(), _written())
    assert known["cost"] == {"usd": pytest.approx(0.00073898), "prices_of": "2026-12-25"}
    assert _took(_groq(), _written(), _written(model="somebody/else"))["cost"] is None
    assert _took(_groq(), ChatNote(messages=[{}], model="openai/gpt-oss-120b"))["cost"] is None  # nobody said how many tokens
    assert _took(_groq(base_url="https://gateway.example/v1"), _written())["cost"] is None  # what a gateway takes is not Groq's list
    assert _took(OllamaProvider(ChatModelConfig()), _written(model="tinyllama"))["cost"] is None
    assert _took(_groq())["cost"] is None  # no call, no cost


# --------------------------------------------------------------------------- #
# 7. What goes with an answer
# --------------------------------------------------------------------------- #


def test_what_an_answer_took_has_the_shape_of_the_design(site):
    desk = _question(llm=_groq())
    desk.turn("answer")
    desk.noted("answer", _groq(), _written())
    assert desk.told({"searching": 41.2, "writing": 1201.0}, exact=False) == {
        "calls": [{"for": "answer", "model": "openai/gpt-oss-120b", "read": 812, "wrote": 143}],
        "read": 812, "wrote": 143, "cost": {"usd": 0.00036949, "prices_of": "2026-12-25"},
        "stages": [{"stage": "searching", "ms": 50}, {"stage": "writing", "ms": 1250}], "left_today": 29, "under_way": 0,
    }
    assert [stage["ms"] for stage in desk.told({"searching": 41.236, "writing": 0.0}, exact=True)["stages"]] == [41.24, 0]


def test_the_doors_find_the_real_desk():
    assert registry.FOR_A_QUESTION() is chat_desk.for_a_question and registry.FOR_MEASURING() is chat_desk.for_measuring


# --------------------------------------------------------------------------- #
# Through the routes, with the real desk
# --------------------------------------------------------------------------- #


class Streams(Model):
    """A model for the routes, which stream it. ``fails``: the provider takes no request."""

    fails = False

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, note=None, **_):
        note.messages = [{"role": "user", "content": prompt}]
        if self.fails:
            note.error = ProviderUnavailableError("Groq cannot be reached right now.", provider="groq")
            raise note.error
        note.model, note.tokens = self.model, dict(self.tokens)
        yield "Where do camels live?" if context is None else "In deserts [1]."
        yield CutShort()

    def generate(self, prompt, context=None, **how):
        try:
            return "".join(self.stream_generate(prompt, context, **how))
        except ProviderError as exc:
            return Unanswered(str(exc), exc)


@pytest.fixture
def served(start, clock):  # noqa: F811
    """The site with pipelines and the hosted budget, and an account with a file."""

    def _served(**more: str) -> Any:
        client = start(True, library=True, **{**HOSTED, **more})
        chat_desk.forget()
        who = _with_camels(client)
        client.app.state.pipeline.llm = Streams()
        return client, who

    yield _served
    chat_desk.forget()


HISTORY = [{"question": "What are camels?", "answer": "Animals."}]


@needs_models
def test_every_call_of_an_answer_is_told_whole_or_streamed(served):
    client, _ = served()
    who = _join(client, "bob")  # not the first account, which is the admin's
    assert client.post(f"{API}/ingest/text", headers=who, json={"documents": [CAMELS]}).status_code == 200
    asked = {"query": "And where do they live?", "history": HISTORY}
    whole = client.post(f"{API}/ask", headers=who, json=asked).json()["spent"]
    streamed = dict(_events(client.post(f"{API}/ask", headers=who, json={**asked, "stream": True}).text))["done"]["spent"]
    for told, left in ((whole, 28), (streamed, 26)):
        assert [call["for"] for call in told["calls"]] == ["follow_up", "answer"]
        assert (told["read"], told["wrote"], told["left_today"]) == (1624, 286, left)
        assert [stage["stage"] for stage in told["stages"]] == ["searching", "writing"]
        assert all(stage["ms"] % 50 == 0 for stage in told["stages"])
    assert _of_today(QUESTIONS) == 4
    client.post(f"{API}/search", headers=who, json={"query": QUESTION})
    assert _of_today(QUESTIONS) == 4  # a search asks no chat model


@needs_models
def test_a_question_with_no_call_left_is_a_429_or_an_event_and_keeps_its_passages(served, clock):
    client, who = served(RAG_CHAT_BUDGET__QUESTIONS_PER_ACCOUNT_PER_DAY="1")
    assert client.post(f"{API}/ask", headers=who, json={"query": QUESTION}).status_code == 200
    r = client.post(f"{API}/ask", headers=who, json={"query": QUESTION})
    assert (r.status_code, r.json()["code"], r.headers["Retry-After"], r.json()["details"]) == (
        429, "not_now", str(DAY), {"retry_after_s": DAY})
    for steps in (True, False):
        told = dict(_events(client.post(f"{API}/ask", headers=who, json={"query": QUESTION, "stream": True, "return_steps": steps}).text))
        assert told["sources"]["sources"][0]["text"] == CAMELS
        assert (told["error"]["code"], told["error"]["details"]) == ("not_now", {"retry_after_s": DAY})
        assert told["done"]["answer"] == "" and told["done"]["spent"]["calls"] == []
    assert _of_today(QUESTIONS) == 1


@needs_models
def test_a_streamed_answer_says_how_long_it_waits_for_its_turn(served, clock):
    client, who = served(RAG_CHAT_BUDGET__TOKENS_PER_MINUTE="100000")
    clock.now = MIDNIGHT + 45
    for n in range(10):
        _question(f"a{n}").turn("answer")
    events = _events(client.post(f"{API}/ask", headers=who, json={"query": QUESTION, "stream": True}).text)
    assert [name for name, _ in events] == ["sources", "waiting", "token", "done"]
    assert dict(events)["waiting"]["wait_s"] == 15 and clock.slept == [15]


@needs_models
@pytest.mark.parametrize("stream", [False, True])
def test_a_provider_that_is_away_costs_nobody_a_question(served, stream):
    client, who = served()
    client.app.state.pipeline.llm.fails = True
    for _ in range(3):
        client.post(f"{API}/ask", headers=who, json={"query": "And where?", "history": HISTORY, "stream": stream})
    assert _of_today(QUESTIONS) == 0


@needs_models
def test_what_is_left_is_told_for_everyone_and_for_oneself_and_of_nobody_else(served):
    client, ann = served(RAG_PIPELINES__PASSAGES_PER_DAY="1500")
    bob = _join(client, "bob")
    for _ in range(3):
        client.post(f"{API}/ask", headers=ann, json={"query": QUESTION})
    _measuring("somebody").ask("judging", "s", "u")
    told = {name: _ask(client, who, "GET", "/budget", None).json() for name, who in (("ann", ann), ("bob", bob))}
    for budget in told.values():
        assert budget["calls"] == {"left": 96, "of": 100, "resets_at": MIDNIGHT + DAY}
        assert budget["passages"] == {"left": 1500, "of": 1500, "resets_at": MIDNIGHT + DAY}
        assert budget["yours"]["measuring"] == {"left": 10, "of": 10, "resets_at": MIDNIGHT + DAY}
        assert set(budget) == {"calls", "yours", "passages", "request_id"}
    assert [told[name]["yours"]["questions"]["left"] for name in ("ann", "bob")] == [27, 30]


def test_without_limits_nothing_is_left_to_tell(start):  # noqa: F811
    client = start(True)
    client.app.state.pipeline = SimpleNamespace(settings=None, llm=Model())
    who = _join(client)
    budget = _ask(client, who, "GET", "/budget", None).json()
    assert {name: budget[name] for name in ("calls", "yours", "passages")} == {"calls": None, "yours": None, "passages": None}


@needs_models
def test_the_two_tests_the_doors_left_hold_for_the_real_desk_too(served, monkeypatch):
    """They put a stand-in there (tests/test_pipelines_api.py); here it is the real one that is told of each turn, in order."""
    client, who = served()
    told: List[Any] = []
    real = chat_desk.for_a_question

    def opens(library: Any, user: Any) -> Any:
        desk = real(library, user)
        waits, noted = desk.waits, desk.noted  # a turn is waited for in the same way, and says nothing meanwhile
        desk.waits = lambda purpose, *of: (told.append(("turn", purpose)), waits(purpose, *of))[1]  # type: ignore[method-assign]
        desk.noted = lambda purpose, *of: (told.append(("noted", purpose)), noted(purpose, *of))[1]  # type: ignore[method-assign]
        return desk

    put_in_place(monkeypatch, registry.FOR_A_QUESTION.path, opens)
    for stream in (False, True):
        client.post(f"{API}/ask", headers=who, json={"query": "And where?", "history": HISTORY, "stream": stream})
    assert told == [("turn", "follow_up"), ("noted", "follow_up"), ("turn", "answer"), ("noted", "answer")] * 2


def test_no_row_of_a_count_says_whose_it_is(site):
    _question("ann-of-the-lighthouse").turn("answer")
    _measuring("ann-of-the-lighthouse").ask("judging", "s", "u")
    assert "lighthouse" not in _everything_kept()
    assert ratelimit.taken("chat_questions", Limit(30, DAY), account="ann-of-the-lighthouse") == 1
