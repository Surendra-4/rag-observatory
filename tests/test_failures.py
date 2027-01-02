"""What fails on the site is kept for whoever runs it, once and counted, and holds nothing of anybody.

Hosted storage unless a test says otherwise; Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, Iterator, List, Optional
from xml.etree import ElementTree

import pytest
import requests
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from starlette.requests import ClientDisconnect

import src.api.app as app_module
from src import chat_desk, failures
from src.api import ratelimit
from src.auth import emails
from src.config import PROJECT_ROOT, Settings, get_settings
from src.db.models import Base, RateLimit, SiteError
from src.db.session import session_scope
from src.jobs import JobFailed, JobRegistry
from src.pipelines.contracts import NotNow, NotThereYet, Refused
from src.providers import ProviderAuthError, ProviderError, ProviderUnavailableError
from src.providers.anthropic import AnthropicProvider
from src.providers.base import ChatModelConfig, NoAnswerError, Unanswered
from tests import test_reset_mail, test_usage
from tests.test_reset_mail import MAIL_USER, SITE
from tests.test_usage import API, Headers, _ask, _join, _Model, _statements, needs_models

mail, start = test_reset_mail.mail, test_usage.start  # fixtures: a mail server that speaks, and a server people sign in to

NOW = datetime(2026, 12, 26, 14, 37, 52, tzinfo=timezone.utc)
TODAY = NOW.date()
AN_ID = "0f8fad5b-d9cd-469f-a165-70867728950e"
COMMIT = "0123456789abcdef0123456789abcdef01234567"
OWNER = "owner@example.com"
#: What nobody else says: it is in the text of an error, in what is sent, and in who sends it.
QUINCE = "quincezeppelin"


@pytest.fixture(autouse=True)
def afresh(monkeypatch) -> Iterator[None]:
    """A process that has seen nothing fail."""
    monkeypatch.setattr(failures, "_waiting", failures._Waiting())
    monkeypatch.setattr(failures, "_not_before", None)
    monkeypatch.delenv("VERCEL_GIT_COMMIT_SHA", raising=False)
    yield


@pytest.fixture
def clock(monkeypatch) -> List[datetime]:
    """What this module and the limits go by."""
    now = [NOW]
    monkeypatch.setattr(failures, "_now", lambda: now[0])
    monkeypatch.setattr(ratelimit, "_now", lambda: int(now[0].timestamp()))
    return now


@pytest.fixture
def sent(monkeypatch) -> List[Dict[str, Any]]:
    """Every mail that went out, in place of a mail server. ``sent.works`` is what that says of one."""
    mails: Any = type("Mails", (list,), {"works": True})()

    def _send(to: str, subject: str, text: str, *, what: str, deadline: Optional[float]) -> bool:
        mails.append({"to": to, "subject": subject, "text": text, "deadline": deadline})
        return mails.works

    monkeypatch.setattr(emails, "_send", _send)
    return mails


ALERTS = {"RAG_ALERTS__TO": OWNER, "RAG_AUTH__SMTP_HOST": "mail.example.com", "RAG_AUTH__FRONTEND_URL": SITE, "RAG_AUTH__RESET_MAIL_BEFORE_RESPONSE": "true"}


def _rows() -> List[SiteError]:
    with session_scope() as db:
        return list(db.scalars(select(SiteError).order_by(SiteError.day, SiteError.kind, SiteError.place)))


def _breaks(client: TestClient, does: Any, path: str = "/made-up/{name}") -> None:
    client.app.add_api_route(API + path, does, methods=["GET", "POST"])


def _divides(name: str) -> None:
    1 / 0  # noqa: B018


def _divides_here() -> None:
    1 / 0  # noqa: B018


def _raises(error: Any, *args: Any, **kwargs: Any) -> Any:
    """A route that raises a new one each time."""

    def does(name: str) -> None:
        raise error(*args, **kwargs)

    return does


# --------------------------------------------------------------------------- #
# What is kept
# --------------------------------------------------------------------------- #


def test_an_error_nobody_caught_is_kept_once_a_day_and_counted(start, clock, monkeypatch):
    monkeypatch.setenv("VERCEL_GIT_COMMIT_SHA", COMMIT)
    client = start()
    _breaks(client, _divides)
    for minute in range(3):
        clock[0] = NOW + timedelta(minutes=minute)
        answer = client.get(f"{API}/made-up/{QUINCE}?what={QUINCE}")
        assert (answer.status_code, answer.json()["code"]) == (500, "internal_error")
    (row,) = _rows()
    began = int(NOW.timestamp())
    assert (row.day, row.kind, row.times, row.first_at, row.last_at) == (TODAY, "ZeroDivisionError", 3, began, began + 120)
    assert (row.route, row.method, row.status, row.version) == (f"{API}/made-up/{{name}}", "GET", 500, COMMIT[:12])
    assert row.place == f"{__name__}:{_divides.__code__.co_firstlineno + 1}"
    assert row.request_id == answer.headers["X-Request-ID"] == answer.json()["request_id"]  # the log has it too

    clock[0] = NOW + timedelta(days=1)
    client.get(f"{API}/made-up/again")
    assert [(row.day, row.times) for row in _rows()] == [(TODAY, 3), (TODAY + timedelta(days=1), 1)]


def test_the_place_is_the_last_line_of_the_sites_own_code(start):
    """Where a library gave up says little, and the line that passes every error on says nothing."""
    client = start()

    class _Broken:
        chat_model_missing = None
        ask = staticmethod(lambda **_: ElementTree.fromstring("<"))

    client.app.state.pipeline = _Broken()
    assert _ask(client, _join(client, "ann"), stream=False).status_code == 500
    (row,) = _rows()
    assert row.kind == "ParseError" and re.fullmatch(r"src\.api\.routes\.ask:\d+", row.place), row.place


@pytest.mark.parametrize("does, status, kind", [
    (_raises(HTTPException, 503, QUINCE), 503, "service_unavailable"),
    (_raises(HTTPException, 500, QUINCE), 500, "internal_error"),
    (_raises(Refused, QUINCE, code="library_unavailable", status=503), 503, "library_unavailable"),
    (_raises(NotThereYet), 501, "not_there_yet"),
    (_raises(ProviderError, QUINCE), 502, "chat_model_unreadable"),
    (_raises(ProviderUnavailableError, QUINCE), 503, "chat_model_unreachable"),
    (lambda name: JSONResponse({}, status_code=507), 507, "http_507"),
], ids=["503", "500", "refused", "not there yet", "provider", "provider away", "answered by itself"])
def test_an_answer_of_500_or_above_is_kept_under_the_sites_word_for_it(start, does, status, kind):
    client = start(RAG_PIPELINES__ENABLED="true")  # only then is there an answer for what is Refused
    _breaks(client, does)
    assert client.get(f"{API}/made-up/x").status_code == status
    (row,) = _rows()
    assert (row.kind, row.status, row.times) == (kind, status, 1)
    assert row.place.startswith(f"{__name__}:") or row.place == row.route == f"{API}/made-up/{{name}}"


def test_what_a_caller_got_wrong_is_not_kept(start):
    client = start(RAG_LIMITS__SIGN_IN_PER_CALLER="[1, 900]")
    ann = _join(client, "ann")
    _breaks(client, _raises(ValueError, QUINCE))
    _breaks(client, _raises(Refused, QUINCE, code="no", status=422), "/made-up-too/{name}")
    word = {"email": "ann@example.com", "password": QUINCE}
    assert [answer.status_code for answer in (
        client.get("/nowhere"), client.get(f"{API}/made-up/x"), client.get(f"{API}/documents"), client.get(f"{API}/dashboard/usage?days=8", headers=ann),
        client.post(f"{API}/auth/login", json={}), client.post(f"{API}/auth/login", json=word), client.post(f"{API}/auth/login", json=word),
    )] == [404, 400, 401, 422, 422, 401, 429]
    assert _rows() == []


def test_a_request_that_succeeds_or_is_refused_costs_nothing(start, monkeypatch):
    client = start()
    ann = _join(client, "ann")
    monkeypatch.setattr(failures, "_keep", lambda made: pytest.fail("something was kept"))
    began = threading.active_count()
    with _statements() as seen:
        assert client.get(f"{API}/account/usage", headers=ann).status_code == 200
        assert client.get("/health").status_code == 200
        assert client.get(f"{API}/nowhere", headers=ann).status_code == 404
    assert [sql for sql in seen if "site_errors" in sql] == []
    assert threading.active_count() <= began + 1  # the one that the client's own request took


def test_an_answer_that_breaks_off_is_kept_without_a_status(start):
    client = start()

    def half(name: str) -> StreamingResponse:
        def say() -> Iterator[bytes]:
            yield b"half"
            raise RuntimeError(QUINCE)

        return StreamingResponse(say())

    _breaks(client, half)
    with pytest.raises(RuntimeError):  # the test client raises what broke it off
        client.get(f"{API}/made-up/x")
    (row,) = _rows()
    assert (row.kind, row.status, row.route, row.times) == ("RuntimeError", None, f"{API}/made-up/{{name}}", 1)


def test_somebody_who_has_gone_is_no_failure(start):
    start()
    failures.unforeseen(ClientDisconnect())
    assert _rows() == []


def test_a_job_that_fails_unforeseen_is_kept_and_one_that_says_why_is_not(start):
    start(storage="local")
    registry = JobRegistry()

    def fails(exc: Exception) -> Any:
        def work(ctx: Any) -> None:
            raise exc

        return work

    for exc in (JobFailed("There is nothing to work with."), KeyError(QUINCE)):
        job = registry.submit("index_build", fails(exc))
        _until(lambda: job.finished_at is not None)
    registry.shutdown(wait=True)
    _until(_rows)
    (row,) = _rows()
    assert (row.kind, row.route, row.method, row.status, row.request_id) == ("KeyError", "job index_build", None, None, None)


# --------------------------------------------------------------------------- #
# The chat model's provider
# --------------------------------------------------------------------------- #


def _says(status: int, body: str = "{}") -> Any:
    def request(*args: Any, **kwargs: Any) -> requests.Response:
        answer = requests.Response()
        answer.status_code, answer._content = status, body.encode()
        return answer

    return request


def _throws(exc: Exception) -> Any:
    def request(*args: Any, **kwargs: Any) -> Any:
        raise exc

    return request


@pytest.mark.parametrize("answers, kind", [
    (_throws(requests.exceptions.ConnectionError(QUINCE)), "chat_model_unreachable"),
    (_throws(requests.exceptions.ReadTimeout(QUINCE)), "chat_model_slow"),
    (_throws(requests.exceptions.ConnectTimeout(QUINCE)), "chat_model_slow"),
    (_says(529), "chat_model_down"),
    (_says(429, json.dumps({"error": {"message": QUINCE}})), "chat_model_limit"),
    (_says(401), "chat_model_account"),
    (_says(402), "chat_model_account"),
    (_says(403, json.dumps({"error": {"message": QUINCE}})), "chat_model_account"),
    (_says(404), "chat_model_unknown"),
    (_says(200, "<html>"), "chat_model_unreadable"),
    # What the question is to blame for, or nobody.
    (_says(400, json.dumps({"error": {"message": QUINCE}})), None),
    (_says(413), None),
    (_says(200, json.dumps({"content": [], "stop_reason": "refusal"})), None),
], ids=lambda value: value if isinstance(value, str) else "")
def test_what_the_provider_of_the_chat_model_did_is_told_apart(monkeypatch, answers, kind):
    monkeypatch.setattr(requests, "request", answers)
    model = AnthropicProvider(ChatModelConfig(provider="anthropic", model="some-model"), api_key="-".join(["made", "up"]))
    with pytest.raises(ProviderError) as raised:
        model.complete(QUINCE)
    assert failures.kind_of_chat_failure(raised.value) == kind
    assert kind is None or kind in failures.SAID


def test_an_account_that_may_spend_no_more_is_not_the_questions_doing_whatever_its_status_is():
    spent = ProviderUnavailableError(QUINCE)
    spent.status_code = 400
    assert failures.kind_of_chat_failure(spent) == "chat_model_account"


@needs_models
@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("error, kind", [
    (ProviderUnavailableError, "chat_model_unreachable"), (ProviderAuthError, "chat_model_account"), (NoAnswerError, None),
])
def test_a_question_that_the_provider_did_not_answer_is_kept_though_its_answer_was_a_200(start, stream, error, kind):
    client, exc = start(pipeline=True), error(QUINCE)
    ann = _join(client, "ann")
    client.post(f"{API}/ingest/text", headers=ann, json={"documents": ["Ann sold quince marmalade."], "reset": False})

    class _Fails(_Model):
        def generate(self, *args: Any, **kwargs: Any) -> Any:
            try:
                raise exc
            except ProviderError as failed:
                return Unanswered("There is no answer.", failed)

    client.app.state.pipeline.llm = _Fails(exc)
    answer = _ask(client, ann, stream)
    assert answer.status_code == 200
    rows = _rows()
    assert [(row.kind, row.route, row.method, row.status, row.times) for row in rows] == ([(kind, "/ask", "POST", None, 1)] if kind else [])
    assert all(row.request_id == answer.headers["X-Request-ID"] for row in rows)


@needs_models
@pytest.mark.parametrize("breaks, kind", [
    (_raises(ZeroDivisionError), "ZeroDivisionError"),
    (_raises(Refused, QUINCE, code="library_unavailable", status=503), "library_unavailable"),
    (_raises(Refused, QUINCE, code="no_such_pipeline", status=404), None),
], ids=["unforeseen", "refused by the server", "refused for the question"])
def test_a_search_that_breaks_a_streamed_answer_is_kept(start, monkeypatch, breaks, kind):
    client = start(pipeline=True)
    ann = _join(client, "ann")
    client.post(f"{API}/ingest/text", headers=ann, json={"documents": ["Ann sold quince marmalade."], "reset": False})
    monkeypatch.setattr(client.app.state.pipeline, "search", lambda *args, **kwargs: breaks(""))
    assert "event: done" in _ask(client, ann).text
    assert [(row.kind, row.route, row.status) for row in _rows()] == ([(kind, "/ask", None)] if kind else [])


def test_a_call_of_a_pipeline_that_fails_is_kept_once_also_where_nobody_is_told(start):
    """Through the chat desk, which every such call goes through. What goes on without the reply says nothing of it."""
    start(RAG_PIPELINES__ENABLED="true")
    limit = ProviderUnavailableError(QUINCE)
    limit.status_code = 429

    class _Library:
        chat_model_missing = None
        llm = type("_Fails", (), {"name": "scripted", "model": "scripted", "reply": staticmethod(lambda *a, **k: (_ for _ in ()).throw(limit))})()

    desk = chat_desk.for_measuring(_Library(), None)
    with failures.serving({"route": type("Route", (), {"path": "/evaluate/runs/{run_id}/go"}), "method": "POST", "state": {"request_id": AN_ID}}):
        with pytest.raises(NotNow):
            desk.ask("judging", QUINCE, QUINCE)
        failures.of_the_chat_model(limit)  # the same one, on its way up
    (row,) = _rows()
    assert (row.kind, row.route, row.request_id, row.times) == ("chat_model_limit", "/evaluate/runs/{run_id}/go", AN_ID, 1)


# --------------------------------------------------------------------------- #
# Nothing of anybody
# --------------------------------------------------------------------------- #


def test_nothing_that_anybody_said_or_is_gets_anywhere(start, sent, caplog):
    """An error whose text holds what was typed, sent with it in every place that a request has."""
    caplog.set_level(logging.DEBUG)
    client = start(**{**ALERTS, "RAG_AUTH__SMTP_HOST": ""}, RAG_API__TRUSTED_PROXIES="1")
    admin, member = _join(client, "admin"), _join(client, QUINCE)
    get_settings().auth.smtp_host = "mail.example.com"  # from here on, so that signing up needed no code

    def refuses(name: str, request: Request) -> None:
        raise type(f"Of_{'x' * 70}", (RuntimeError,), {})(f"could not store {name} of {QUINCE}@example.com") from OSError(QUINCE)

    _breaks(client, refuses)
    _breaks(client, _raises(Refused, f"There is no file {QUINCE}", code="library_unavailable", status=503, details={"file": QUINCE}), "/made-up-too/{name}")
    ways = {**member, "X-Forwarded-For": "203.0.113.77", "Referer": f"https://{QUINCE}.example/", "User-Agent": QUINCE, "Cookie": f"who={QUINCE}"}
    for path in ("made-up", "made-up-too"):
        for request_id in (QUINCE, f"{AN_ID} {QUINCE}", AN_ID):
            answer = client.post(f"{API}/{path}/{QUINCE}?what={QUINCE}", headers={**ways, "X-Request-ID": request_id}, json={"query": QUINCE})
            assert answer.status_code >= 500 or path == "made-up-too"
    failures.of_a_page(f"/files/{QUINCE}", QUINCE, QUINCE)

    rows = _rows()
    assert {row.kind for row in rows} >= {"Exception", "page_failed"}
    assert {row.request_id for row in rows if row.request_id} == {AN_ID}
    listed = client.get(f"{API}/dashboard/errors", headers=admin)
    assert len(listed.json()["errors"]) == len(rows) and len(sent) == len({row.kind for row in rows})
    kept = [{column.name: getattr(row, column.name) for column in SiteError.__table__.columns} for row in rows]
    limits = _limits()
    for told in (repr(kept), listed.text, repr(sent), limits):
        assert told and not [word for word in (QUINCE, "203.0.113", "example.com/") if word in told.lower()], told
    about_failures = [line for record in caplog.records if record.name in ("src.failures", "src.auth.emails") for line in [record.getMessage()]]
    assert not [line for line in about_failures if QUINCE in line or OWNER in line]


def _limits() -> str:
    with session_scope() as db:
        return repr(db.scalars(select(RateLimit.key)).all())


def test_no_column_could_hold_a_text():
    assert {column.name: str(column.type) for column in SiteError.__table__.columns} == {
        "day": "DATE", "kind": "VARCHAR(60)", "place": "VARCHAR(160)", "times": "INTEGER", "first_at": "BIGINT", "last_at": "BIGINT",
        "route": "VARCHAR(160)", "method": "VARCHAR(10)", "status": "INTEGER", "request_id": "VARCHAR(36)", "version": "VARCHAR(40)",
    }
    assert not {table.name for table in Base.metadata.sorted_tables if any(key.column.table.name == "site_errors" for key in table.foreign_keys)}
    assert not SiteError.__table__.foreign_keys


# --------------------------------------------------------------------------- #
# It makes no failure worse
# --------------------------------------------------------------------------- #


def _away(*args: Any, **kwargs: Any) -> Any:
    raise OperationalError(f"INSERT {QUINCE}", {}, Exception(QUINCE))


def test_a_failure_that_cannot_be_written_changes_no_answer_is_logged_once_and_written_later(start, monkeypatch, caplog):
    client = start()
    _breaks(client, _divides)
    before = client.get(f"{API}/made-up/x")
    assert [row.times for row in _rows()] == [1]
    with monkeypatch.context() as patch:
        patch.setattr(failures, "session_scope", _away)
        patch.setattr(failures, "PAUSE_S", 0.0)  # each one is tried
        caplog.clear()
        for _ in range(3):
            answer = client.get(f"{API}/made-up/x")
            assert (answer.status_code, answer.json()["message"]) == (before.status_code, before.json()["message"])
    assert caplog.text.count("cannot be written down for the admin's Dashboard (OperationalError)") == 1
    assert QUINCE not in caplog.text
    client.get(f"{API}/made-up/x")
    assert [row.times for row in _rows()] == [5]  # the three that waited came along
    with monkeypatch.context() as patch:
        patch.setattr(failures, "session_scope", _away)
        client.get(f"{API}/made-up/x")
    assert caplog.text.count("cannot be written down") == 2  # it is another time that the database is away


def test_a_database_that_is_away_is_not_asked_by_every_failure(start, monkeypatch):
    client = start()
    _breaks(client, _divides)
    asked: List[int] = []
    with monkeypatch.context() as patch:
        patch.setattr(failures, "session_scope", lambda: asked.append(1) or _away())
        for _ in range(5):
            assert client.get(f"{API}/made-up/x").status_code == 500
    assert len(asked) == 1
    failures.write_out()
    assert _rows() == []  # still waiting for the pause to end
    failures.write_out(stopping=True)
    assert [row.times for row in _rows()] == [5]


def test_an_answer_does_not_wait_for_a_slow_database(start, monkeypatch):
    client = start()
    _breaks(client, _divides)
    goes_on = threading.Event()
    add = failures._add
    monkeypatch.setattr(failures, "WAIT_S", 0.1)
    monkeypatch.setattr(failures, "_add", lambda *a: goes_on.wait(30) and add(*a))
    began = time.monotonic()
    assert client.get(f"{API}/made-up/x").status_code == 500
    assert time.monotonic() - began < 10
    assert _rows() == []
    goes_on.set()
    _until(lambda: [row.times for row in _rows()] == [1])


def _until(done: Any) -> None:
    for _ in range(200):
        if done():
            return
        time.sleep(0.05)
    assert done()


def test_a_server_that_stops_writes_down_what_waited(start, monkeypatch):
    start()
    with TestClient(app_module.create_app(init_pipeline=False)) as other:
        _breaks(other, _divides)
        with monkeypatch.context() as patch:
            patch.setattr(failures, "session_scope", _away)
            other.get(f"{API}/made-up/x")
        assert _rows() == []
    assert [row.times for row in _rows()] == [1]


def test_what_waits_does_not_grow_without_end(start, clock):
    waiting = failures._Waiting()
    for n in range(failures.MOST_WAITING + 50):
        waiting.add(failures._made(f"Kind{n}", "a:1"))
        waiting.add(failures._made("Kind0", "a:1"))
    taken = waiting.taken()
    assert len(taken) == failures.MOST_WAITING and waiting.taken() == []
    assert next(one.times for one in taken if one.kind == "Kind0") == failures.MOST_WAITING + 51


def test_an_error_that_takes_no_mark_and_one_without_a_name_do_no_harm(start):
    start()

    class Closed(Exception):
        __slots__ = ()

        def __setattr__(self, name: str, value: Any) -> None:
            raise AttributeError(name)

    failures.unforeseen(Closed(QUINCE))
    failures.unforeseen(type("Über den Wolken", (Exception,), {})(QUINCE))
    with failures.serving({"method": QUINCE.upper(), "path": f"/{QUINCE}"}):  # broke before there was a route
        failures.answered({}, 500)
    assert {row.method for row in _rows()} == {None}
    assert sorted((row.kind, row.place) for row in _rows()) == [("Closed", "no route"), ("Exception", "no route"), ("http_500", "no route")]


# --------------------------------------------------------------------------- #
# Several servers on one database
# --------------------------------------------------------------------------- #

ONE_SERVER = """
import sys
from src import failures
from src.auth import emails
from src.db.session import init_db
init_db()
emails._send = lambda *a, **k: print("mailed", flush=True) or True
sys.stdin.readline()
def fails():
    raise KeyError("x")
for _ in range(20):
    try:
        fails()
    except KeyError as exc:
        failures.unforeseen(exc, job="made_up")
"""


def test_two_servers_count_together_and_send_one_mail(start, database_url):
    start(**ALERTS)
    env = {**os.environ, "DATABASE_URL": database_url}
    both = [
        subprocess.Popen([sys.executable, "-c", ONE_SERVER], cwd=PROJECT_ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        for _ in range(2)
    ]
    said = "".join(out for out, _ in [(server.communicate("go\n", timeout=120)) for server in both])
    assert [server.returncode for server in both] == [0, 0]
    assert [(row.kind, row.times) for row in _rows()] == [("KeyError", 40)]
    assert said.count("mailed") == 1


def test_a_failure_that_waited_does_not_take_the_place_of_a_later_one(start, clock):
    """Of another server, which wrote it down first."""
    start()
    early, late = (failures._made("KeyError", "a:1", route=route)._replace(last_at=at, first_at=at) for route, at in (("early", 100), ("late", 200)))
    with session_scope() as db:
        assert [failures._add(db, one) for one in (late, early._replace(times=4))] == [True, False]
    (row,) = _rows()
    assert (row.route, row.first_at, row.last_at, row.times) == ("late", 100, 200, 5)


def test_many_threads_lose_none(start):
    client = start()
    _breaks(client, _divides)
    threads = [threading.Thread(target=client.get, args=(f"{API}/made-up/{n}",)) for n in range(12)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    _until(lambda: [row.times for row in _rows()] == [12])


# --------------------------------------------------------------------------- #
# Thirty days
# --------------------------------------------------------------------------- #


def _put_down(*days: date, **more: Any) -> None:
    with session_scope() as db:
        for day in days:
            at = int(datetime(day.year, day.month, day.day, 9, tzinfo=timezone.utc).timestamp())
            db.add(SiteError(**{"day": day, "kind": "KeyError", "place": "a:1", "times": 2, "first_at": at, "last_at": at + 60, "route": "/a", **more}))


def test_a_row_goes_after_thirty_days_as_a_server_starts(start, clock):
    client = start()
    _put_down(*(TODAY - timedelta(days=ago) for ago in (400, 30, 29, 0)))
    admin = _join(client, "admin")
    # What has not been deleted yet is not shown either.
    (line,) = client.get(f"{API}/dashboard/errors", headers=admin).json()["errors"]
    assert (line["days"], line["times"]) == (2, 4)
    start()
    assert [row.day for row in _rows()] == [TODAY - timedelta(days=29), TODAY]


def test_and_every_day_after_that(start, clock, monkeypatch):
    monkeypatch.setattr(app_module.usage, "SWEEP_EVERY_S", 0.05)
    start()
    _put_down(TODAY - timedelta(days=30), TODAY)
    _until(lambda: [row.day for row in _rows()] == [TODAY])


# --------------------------------------------------------------------------- #
# The mail
# --------------------------------------------------------------------------- #


def test_the_first_of_a_kind_on_a_day_is_mailed_with_what_the_dashboard_shows(start, clock, sent, monkeypatch):
    monkeypatch.setenv("VERCEL_GIT_COMMIT_SHA", COMMIT)
    client = start(**ALERTS)
    _breaks(client, _divides)
    for _ in range(3):
        client.get(f"{API}/made-up/x", headers={"X-Request-ID": AN_ID})
    (one,) = sent
    assert (one["to"], one["subject"]) == (OWNER, "Something failed on the RAG Observatory")
    assert one["text"] == (
        "Something failed on the RAG Observatory.\n\n"
        "Below is where in the code it was raised. The log has more of it, under the reference.\n\n"
        # Two spaces end each line of the facts, so that Outlook does not run them into one.
        "Kind:      ZeroDivisionError  \n"
        f"Where:     {_rows()[0].place}  \n"
        f"Asked for: GET {API}/made-up/{{name}}, answered with 500  \n"
        "When:      2026-12-26 14:37 UTC  \n"
        f"Reference: {AN_ID}  \n"
        f"Version:   {COMMIT[:12]}  \n\n"
        "How often it happens, and all that failed in the last 30 days, is on the Dashboard:\n\n"
        f"{SITE}/dashboard?tab=errors\n\n"
        "No other mail comes today about this kind of failure, and 5 at most about all kinds. The day begins at midnight UTC.\n"
    )
    _breaks(client, _divides_here, "/elsewhere")  # the same kind, at another place
    client.get(f"{API}/elsewhere")
    assert len(sent) == 1
    _breaks(client, _raises(KeyError, QUINCE), "/another/{name}")
    client.get(f"{API}/another/x")
    assert len(sent) == 2
    clock[0] += timedelta(days=1)
    client.get(f"{API}/made-up/x")
    assert len(sent) == 3


def test_no_more_go_out_in_a_day_than_the_setting_says(start, clock, sent):
    client = start(**ALERTS, RAG_ALERTS__MAILS_PER_DAY="2")
    for n in range(4):
        _breaks(client, _raises(type(f"Error{n}", (Exception,), {})), f"/made-up-{n}/{{name}}")
        assert client.get(f"{API}/made-up-{n}/x").status_code == 500
    assert len(sent) == 2 and len(_rows()) == 4
    assert "and 2 at most about all kinds" in sent[0]["text"]
    clock[0] += timedelta(days=1)
    client.get(f"{API}/made-up-3/x")
    assert len(sent) == 3


@pytest.mark.parametrize("unset", [
    {"RAG_ALERTS__TO": ""}, {"RAG_ALERTS__MAILS_PER_DAY": "0"}, {"RAG_AUTH__SMTP_HOST": ""},
], ids=["nobody", "none a day", "no mail server"])
def test_nobody_is_mailed_who_did_not_ask_for_it(start, sent, unset):
    client = start(**{**ALERTS, **unset})
    _breaks(client, _divides)
    client.get(f"{API}/made-up/x")
    assert sent == [] and len(_rows()) == 1
    assert _limits() == "[]"


def test_a_mail_that_cannot_be_sent_fails_no_request_and_the_kind_may_be_mailed_again(start, clock, sent, monkeypatch, caplog):
    client = start(**ALERTS, RAG_ALERTS__MAILS_PER_DAY="3")
    for n in range(5):
        _breaks(client, _divides_here, f"/made-up-{n}")
    sent.works = False
    # At another place each time: only the first at a place can be the first of its kind.
    monkeypatch.setattr(failures, "_where", lambda exc: f"a:{len(sent) + len(_rows())}")
    assert [client.get(f"{API}/made-up-{n}").status_code for n in range(5)] == [500] * 5
    assert len(sent) == 3  # and no more than the day has, or a mail server that is away would be tried for ever
    monkeypatch.setattr(emails, "send_failure", lambda *a, **k: 1 / 0)
    clock[0] += timedelta(days=1)
    assert client.get(f"{API}/made-up-0").status_code == 500
    assert "Nobody could be told of a failure (ZeroDivisionError)" in caplog.text


@pytest.mark.parametrize("stops_work", ["true", "false"])
def test_the_answer_waits_for_the_mail_only_where_the_host_stops_after_it_and_never_long(start, sent, monkeypatch, stops_work):
    client = start(**{**ALERTS, "RAG_AUTH__RESET_MAIL_BEFORE_RESPONSE": stops_work})
    _breaks(client, _divides)
    goes_on, waited = threading.Event(), []
    monkeypatch.setattr(failures, "MAIL_S", 0.3)
    monkeypatch.setattr(emails, "send_failure", lambda *a, deadline, **k: waited.append(deadline) or goes_on.wait(30))
    began = time.monotonic()
    assert client.get(f"{API}/made-up/x").status_code == 500
    took = time.monotonic() - began
    goes_on.set()
    assert took < 10 and (took >= 0.3 or stops_work == "false")
    _until(lambda: len(waited) == 1)
    assert waited[0] <= time.monotonic() + 0.3


def test_it_goes_out_as_the_account_mail_does(start, mail):
    """To a mail server that speaks, over an encrypted connection and with its login."""
    client = start()
    server = mail()
    get_settings().alerts.to = OWNER
    get_settings().auth.reset_mail_before_response = True
    _breaks(client, _divides)
    client.get(f"{API}/made-up/x")
    _until(lambda: server.messages)
    (message,) = server.messages
    assert message["encrypted"] and [to.lower() for to in message["to"]] == [f"rcpt to:<{OWNER}>"] and MAIL_USER in message["from"]
    assert f"{SITE}/dashboard?tab=errors" in message["text"]


def test_a_typing_mistake_in_the_address_stops_the_start_and_a_blank_one_is_none(monkeypatch):
    monkeypatch.setenv("RAG_ALERTS__TO", "  ")
    assert Settings().alerts.to is None
    monkeypatch.setenv("RAG_ALERTS__TO", " Owner@Example.com ")
    assert Settings().alerts.to == OWNER
    monkeypatch.setenv("RAG_ALERTS__TO", QUINCE)
    with pytest.raises(ValidationError, match="RAG_ALERTS__TO is not an email address") as refused:
        Settings()
    assert QUINCE not in str(refused.value)


# --------------------------------------------------------------------------- #
# A page that broke in a browser
# --------------------------------------------------------------------------- #


def _tell(client: TestClient, who: Optional[Headers] = None, **error: Any) -> int:
    return client.post(f"{API}/page-errors", headers=who or {}, json=error).status_code


def test_a_page_that_broke_is_kept_as_a_kind_of_its_own_and_nobody_is_asked_who_they_are(start):
    client = start()
    ann = _join(client, "ann")
    with _statements() as seen:
        assert _tell(client, None, page="/files/[id]", kind="TypeError", version=COMMIT) == 204
        assert _tell(client, ann, page="/files/[id]", kind="TypeError") == 204
        assert _tell(client, {"Authorization": "Bearer nonsense"}, page="elsewhere", kind="Error", version=None) == 204
    assert not [sql for sql in seen if "FROM users" in sql or "rate_limits" in sql]
    assert [(row.kind, row.place, row.route, row.method, row.status, row.request_id, row.version, row.times) for row in _rows()] == [
        ("page_failed", "/files/[id] TypeError", "/files/[id]", None, None, None, None, 2),
        ("page_failed", "elsewhere Error", "elsewhere", None, None, None, None, 1),
    ]


@pytest.mark.parametrize("error", [
    {}, {"page": "/files/lease.pdf", "kind": "Error"}, {"page": "/ask", "kind": QUINCE}, {"page": "/ask", "kind": "Error", "message": QUINCE},
    {"page": "/ask", "kind": "Error", "version": QUINCE}, {"page": ["/ask"], "kind": "Error"},
])
def test_nothing_else_is_taken_from_a_page(start, error):
    client = start()
    refused = client.post(f"{API}/page-errors", json=error)
    assert refused.status_code == 422 and QUINCE not in refused.text and "lease" not in refused.text
    assert _rows() == []


@pytest.mark.parametrize("rule, callers", [
    ("PAGE_ERRORS_PER_CALLER", ["203.0.113.1"] * 6),
    ("PAGE_ERRORS_PER_BLOCK", [f"2001:db8:1:{n}::1" for n in range(6)]),
    ("PAGE_ERRORS", [f"203.0.113.{n}" for n in range(6)]),
])
def test_nobody_can_fill_the_table_or_use_up_the_mails_with_pages(start, sent, rule, callers):
    client = start(**ALERTS, RAG_API__TRUSTED_PROXIES="1", **{f"RAG_LIMITS__{rule}": "[3, 900]"})
    for page, caller in zip(failures.SITE_PAGES, callers):
        client.headers["X-Forwarded-For"] = caller
        assert _tell(client, page=page, kind="Error") == 204
    assert sum(row.times for row in _rows()) == 3
    assert len(sent) == 1  # all of them are one kind


# --------------------------------------------------------------------------- #
# What the admin reads
# --------------------------------------------------------------------------- #


def test_the_admin_reads_one_line_for_a_kind_at_a_place_the_latest_first(start, clock):
    client = start()
    admin = _join(client, "admin")
    path = f"{API}/dashboard/errors"
    assert client.get(path, headers=admin).json() == {"days": 30, "mails": False, "errors": []}
    yesterday = TODAY - timedelta(days=1)
    _put_down(yesterday, TODAY, status=500, method="GET", request_id=AN_ID, version=COMMIT[:12])
    _put_down(yesterday, kind="chat_model_slow", place="b:2")
    slow, late = client.get(path, headers=admin).json()["errors"][::-1]
    at = int(datetime(2026, 12, 26, 9, tzinfo=timezone.utc).timestamp())
    assert late == {
        "kind": "KeyError", "said": None, "place": "a:1", "times": 4, "days": 2, "first_at": at - 86_400, "last_at": at + 60,
        "route": "/a", "method": "GET", "status": 500, "request_id": AN_ID, "version": COMMIT[:12],
    }
    assert (slow["kind"], slow["said"], slow["times"]) == ("chat_model_slow", failures.SAID["chat_model_slow"], 2)


def test_nobody_but_the_admin_reads_them(start):
    client = start()
    admin, member = _join(client, "admin"), _join(client, "ann")
    assert [client.get(f"{API}/dashboard/errors", headers=who).status_code for who in (admin, member, {})] == [200, 403, 401]


def test_on_a_server_of_ones_own_everyone_is_the_admin_and_it_is_kept_the_same(start):
    client = start(storage="local", RAG_AUTH__REQUIRED="false")
    _breaks(client, _divides)
    client.get(f"{API}/made-up/x")
    assert _tell(client, page="/ask", kind="Error") == 204
    errors = client.get(f"{API}/dashboard/errors").json()["errors"]
    assert sorted((one["kind"], one["version"]) for one in errors) == [("ZeroDivisionError", get_settings().app.version), ("page_failed", None)]


def test_the_version_is_the_commit_or_what_the_app_calls_itself(monkeypatch):
    assert failures.version() == get_settings().app.version
    for said, version in ((COMMIT, COMMIT[:12]), (QUINCE, get_settings().app.version), ("", get_settings().app.version)):
        monkeypatch.setenv("VERCEL_GIT_COMMIT_SHA", said)
        assert failures.version() == version
