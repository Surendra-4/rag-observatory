"""The admin's view of the accounts: who may ask it, what it tells of an account and what never, and that it counts right.

Every person here is made up. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, func, insert, select, update

import src.admin_view as admin_view
import src.auth.service as service
from src.api import ratelimit
from src.api.dependencies import CONFIRM_FIRST
from src.api.routes.admin_view import FIND_HEADER
from src.config import Limit, get_settings
from src.db.models import SiteError, Spent, UsageEvent, UsageOff, UsagePublicReads, User, UserStats
from src.db.session import get_engine, session_scope
from tests import test_usage
from tests.test_study_api import _add
from tests.test_usage import (
    API,
    NOW,
    TODAY,
    WORD,
    YESTERDAY,
    Headers,
    _choose,
    _did,
    _empty,
    _join,
    _statements,
    _tell,
    needs_models,
)

clock, start = test_usage.clock, test_usage.start  # fixtures: a time that a test sets, and a server people sign in to
OVERVIEW, ACCOUNTS = "/admin/overview", "/admin/accounts"
PATHS = (OVERVIEW, ACCOUNTS)
NOT_THE_ADMIN = "Only the admin account can do this."


@pytest.fixture
def told_the_time(monkeypatch) -> None:
    """The admin's view takes it to be ``NOW``."""
    monkeypatch.setattr(admin_view, "_now", lambda: NOW)


def _confirm(name: str) -> None:
    with session_scope() as db:
        db.execute(update(User).where(User.email == f"{name}@example.com").values(email_verified=True))


def _sign_in(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/login", json={"email": f"{name}@example.com", "password": WORD})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _admin(client: TestClient, name: str = "admin") -> Headers:
    """An account with a confirmed address, signed in. The first account of a server is its admin, and this one is made
    long before any that a test writes down."""
    _join(client, name)
    _confirm(name)
    _set(name, made=NOW - timedelta(days=400))
    return _sign_in(client, name)


def _account(
    name: Optional[str], *, email: Optional[str] = None, made: datetime = NOW, provider: str = "local", confirmed: bool = False,
    last: Optional[datetime] = None, asks: int = 0, retrievals: int = 0, files: int = 0, off: bool = False,
) -> str:
    """An account as the tables would hold it, without the signing up."""
    stored = "".join(["$2b$", "12$", "x" * 53])  # as a hash of bcrypt looks, and of nothing
    with session_scope() as db:
        user = User(
            email=email or f"{name}@example.com".lower(), name=name, provider=provider, email_verified=confirmed, created_at=made,
            password_hash=stored, avatar_url="https://pictures.example/face.png",
        )
        user.stats = UserStats(last_active_at=last, asks=asks, retrievals=retrievals, documents_ingested=files)
        db.add(user)
        db.flush()
        if off:
            db.add(UsageOff(user_id=user.id))
        return user.id


def _set(name: str, *, made: Optional[datetime] = None, provider: Optional[str] = None, **stats: Any) -> None:
    with session_scope() as db:
        user = db.scalars(select(User).where(User.email == f"{name}@example.com")).one()
        if made is not None:
            user.created_at = made
        if provider is not None:
            user.provider = provider
        for field, value in stats.items():
            setattr(user.stats, field, value)


def _find(q: str) -> Headers:
    """What is looked for, as a page sends it: in a header, percent-encoded, and never in the address."""
    return {FIND_HEADER: quote(q, safe="")}


def _get(client: TestClient, path: str, who: Headers, **params: Any) -> Dict[str, Any]:
    q = params.pop("q", None)
    r = client.get(f"{API}{path}", headers={**who, **(_find(q) if q is not None else {})}, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _overview(client: TestClient, who: Headers, days: int = 30) -> Dict[str, Any]:
    return _get(client, OVERVIEW, who, days=days)


def _listed(client: TestClient, who: Headers, **params: Any) -> Dict[str, Any]:
    return _get(client, ACCOUNTS, who, **params)


def _emails(answer: Dict[str, Any]) -> List[str]:
    return [one["email"].partition("@")[0] for one in answer["accounts"]]


def _day(answer: Dict[str, Any], ago: int) -> Dict[str, Any]:
    day = (TODAY - timedelta(days=ago)).isoformat()
    return next(one for one in answer["by_day"] if one["day"] == day)


# --------------------------------------------------------------------------- #
# Who may ask
# --------------------------------------------------------------------------- #


def _refused(client: TestClient, path: str, who: Headers, status: int, message: Optional[str] = None) -> None:
    r = client.get(f"{API}{path}", headers=who)
    codes = {401: "unauthorized", 403: "forbidden", 404: "not_found", 503: "service_unavailable"}
    assert (r.status_code, r.json()["code"]) == (status, codes[status]), r.text
    assert message is None or r.json()["message"] == message
    assert set(r.json()) == {"code", "message", "details", "request_id"}
    assert r.headers["Cache-Control"] == "private, no-store"


def test_only_the_admin_with_a_confirmed_address_is_let_in(start):
    client = start()
    unconfirmed, ann = _join(client, "admin"), _join(client, "ann")
    for path in PATHS:
        _refused(client, path, {}, 401)
        _refused(client, path, {"Authorization": "Bearer x.y.z"}, 401)
        _refused(client, path, ann, 403, NOT_THE_ADMIN)
        _refused(client, path, unconfirmed, 403, CONFIRM_FIRST)
    _confirm("admin")
    admin = _sign_in(client, "admin")
    _confirm("ann")
    ann = _sign_in(client, "ann")
    for path in PATHS:
        r = client.get(f"{API}{path}", headers=admin)
        assert r.status_code == 200 and r.headers["Cache-Control"] == "private, no-store"
        _refused(client, path, ann, 403, NOT_THE_ADMIN)  # a confirmed address is not enough by itself
        _refused(client, path, unconfirmed, 401)  # the token from before the address was confirmed has ended


def test_where_the_admin_is_named_the_first_account_is_nobody_special(start):
    client = start(RAG_AUTH__ADMIN_EMAILS="boss@example.com")
    first = _admin(client, "first")
    boss = _admin(client, "boss")
    for path in PATHS:
        _refused(client, path, first, 403, NOT_THE_ADMIN)
        assert client.get(f"{API}{path}", headers=boss).status_code == 200
    assert [one["is_admin"] for one in _listed(client, boss, sort="email", order="asc")["accounts"]] == [True, False]


def test_where_nobody_has_to_sign_in_the_two_are_not_there_for_anyone(start):
    client = start(RAG_AUTH__REQUIRED="false")
    admin = _admin(client)  # an account all the same, and the one that would be the admin
    for path in PATHS:
        for who in ({}, admin, {"Authorization": "Bearer x.y.z"}):
            _refused(client, path, who, 404, "Not Found")


def test_a_sign_in_that_cannot_be_checked_lets_nobody_in_and_signs_nobody_out(start, monkeypatch):
    client = start()
    admin = _admin(client)

    def away(*args: Any) -> None:
        raise RuntimeError("the database is away")

    monkeypatch.setattr(service, "account_for_token", away)
    for path in PATHS:
        _refused(client, path, admin, 503)


def test_what_is_asked_wrongly_is_not_answered_and_not_told_to_be_kept(start):
    client = start()
    admin = _admin(client)
    wrong = [(OVERVIEW, {"days": days}) for days in ("1", "8", "31", "365", "-7", "all", "")]
    wrong += [(ACCOUNTS, params) for params in (
        {"limit": "0"}, {"limit": "201"}, {"limit": "x"}, {"offset": "-1"}, {"offset": str(10**30)}, {"sort": User.password_hash.key},
        {"sort": "name desc"}, {"order": "up"}, {"q": "ann"}, {"q": ""},  # what is looked for is not taken from the address
    )]
    for path, params in wrong:
        r = client.get(f"{API}{path}", headers=admin, params=params)
        assert (r.status_code, r.headers["Cache-Control"]) == (422, "private, no-store"), (path, params, r.text)
    for find in (_find("x" * 101), _find("a\x00b"), _find("ü" * 101), {FIND_HEADER: "x" * 1201}):
        r = client.get(f"{API}{ACCOUNTS}", headers={**admin, **find})
        assert (r.status_code, r.headers["Cache-Control"]) == (422, "private, no-store"), (find, r.text)
    assert _listed(client, admin, q="x" * 100)["matching"] == 0 and _listed(client, admin, limit=200)["limit"] == 200
    assert _listed(client, admin, q="ü" * 100)["matching"] == 0  # the longest search, in letters that take the most room


# --------------------------------------------------------------------------- #
# The shape
# --------------------------------------------------------------------------- #

ACCOUNT_FIELDS = {
    "id", "name", "email", "joined", "sign_in", "confirmed", "is_admin", "counted", "last_active", "questions", "searches", "files",
}
DAY_FIELDS = {
    "day", "new_accounts", "active_accounts", "questions", "searches", "files_added", "page_opens", "visitor_reads", "chat_calls",
    "chat_tokens", "errors",
}


def test_the_two_answers_have_these_fields_and_no_others(start, told_the_time):
    client = start()
    admin = _admin(client)
    seen = _overview(client, admin)
    assert set(seen) == {
        "request_id", "as_of", "days", "accounts", "by_day", "by_hour", "pages", "visitor_pages", "features", "library", "chat",
        "errors", "database",
    }
    assert seen["as_of"] == "2026-12-24T14:37:52Z" and seen["days"] == 30
    accounts = seen["accounts"]
    assert set(accounts) == {"total", "new", "active", "counted", "not_counted", "confirmed", "by_sign_in", "with_files", "who_asked"}
    assert set(accounts["new"]) == {"today", "week", "month"} and set(accounts["active"]) == {"now", "today", "week", "month"}
    assert set(accounts["by_sign_in"]) == {"password", "google", "github"}
    assert set(seen["library"]) == {"files", "shared_files", "passages", "conversations", "pipelines", "test_sets", "test_runs"}
    assert set(seen["errors"]) == {"day", "week"} and set(seen["database"]) == {"bytes"}
    assert len(seen["by_hour"]) == 24 and all(set(one) == DAY_FIELDS for one in seen["by_day"])
    listed = _listed(client, admin)
    assert set(listed) == {"request_id", "as_of", "total", "matching", "offset", "limit", "accounts"}
    assert (listed["offset"], listed["limit"], listed["total"], listed["matching"]) == (0, 50, 1, 1)
    assert [set(one) for one in listed["accounts"]] == [ACCOUNT_FIELDS]


@pytest.mark.parametrize("days", [7, 30, 90])
def test_every_day_of_the_period_is_there_the_oldest_first_and_today_last(start, told_the_time, days):
    client = start()
    admin = _admin(client)
    seen = _overview(client, admin, days)
    assert [one["day"] for one in seen["by_day"]] == [(TODAY - timedelta(days=ago)).isoformat() for ago in range(days - 1, -1, -1)]
    empty = _day(seen, 3)
    assert [empty[name] for name in ("new_accounts", "active_accounts", "questions", "searches", "files_added", "page_opens",
                                     "visitor_reads", "errors")] == [0] * 8
    # Without pipelines no call to the chat model is counted: not known, and not none.
    assert seen["chat"] is None and empty["chat_calls"] is None and empty["chat_tokens"] is None


def test_nothing_of_a_password_a_token_or_a_picture_is_in_an_answer(start):
    client = start()
    admin = _admin(client)
    _account("ann", provider="google")
    for path in PATHS:
        said = client.get(f"{API}{path}", headers=admin).text
        columns = (User.password_hash, User.reset_token, User.avatar_url)
        for never in ("$2b$", "pictures.example", *(column.key for column in columns), admin["Authorization"].split()[1][:20]):
            assert never not in said, (path, never)


# --------------------------------------------------------------------------- #
# What is counted
# --------------------------------------------------------------------------- #


def _a_site(client: TestClient) -> Headers:
    """The admin; Ann, who reads and asks; Bob, who asks less; Cat, who has counting off; and Dan, long ago."""
    admin = _admin(client)
    _join(client, "ann")
    _join(client, "bob")
    cat = _join(client, "cat")
    _join(client, "dan")
    _set("admin", made=NOW - timedelta(days=40), last_active_at=NOW - timedelta(minutes=1), asks=9, retrievals=9, documents_ingested=9)
    _set("ann", made=NOW - timedelta(hours=2), last_active_at=NOW - timedelta(minutes=10), asks=3, retrievals=5, documents_ingested=2)
    _set("bob", made=NOW - timedelta(days=3), provider="google", last_active_at=NOW - timedelta(days=2), retrievals=4)
    _set("cat", made=NOW - timedelta(days=20), last_active_at=NOW - timedelta(minutes=1), asks=7, retrievals=7, documents_ingested=7)
    _set("dan", made=NOW - timedelta(days=31), provider="github", last_active_at=NOW - timedelta(days=20))
    _confirm("bob")
    _choose(client, cat, False)
    _empty()

    _did("ann", "asked", kind="answered", times=2)
    _did("ann", "asked", day=TODAY, kind="passages_only")
    _did("ann", "file_added", day=TODAY, kind="pdf", times=2)
    _did("ann", "page_read", day=TODAY, kind="ask", times=3)
    _did("ann", "page_read", kind="home")
    _did("ann", "asked", day=TODAY - timedelta(days=7), kind="failed")  # not in the last 7 days
    _did("bob", "asked", kind="stopped")
    _did("bob", "page_read", kind="ask")
    _did("bob", "cut_tried", day=TODAY - timedelta(days=10))
    with session_scope() as db:  # one at another hour
        db.add(UsageEvent(user_id=db.scalars(select(User.id).where(User.email == "bob@example.com")).one(),
                          day=YESTERDAY, hour=23, name="steps_opened", kind="answer"))
    # The admin's own, and rows of an account that has counting off (the server writes none, and here are some all the same).
    for name in ("admin", "cat"):
        _did(name, "asked", day=TODAY, kind="answered", times=5)
        _did(name, "page_read", day=TODAY, kind="dashboard", times=5)
        _did(name, "file_added", day=TODAY, kind="text")
    with session_scope() as db:
        db.execute(insert(UsagePublicReads).values([
            {"day": YESTERDAY, "page": "home", "reads": 5}, {"day": YESTERDAY, "page": "learn", "reads": 2},
            {"day": TODAY, "page": "home", "reads": 1}, {"day": TODAY - timedelta(days=40), "page": "home", "reads": 99},
        ]))
    return admin


def test_the_numbers_of_accounts(start, clock, told_the_time):
    client = start()
    seen = _overview(client, _a_site(client))["accounts"]
    assert seen["total"] == 5
    assert seen["new"] == {"today": 1, "week": 2, "month": 3}
    assert (seen["counted"], seen["not_counted"], seen["confirmed"]) == (4, 1, 2)
    assert seen["by_sign_in"] == {"password": 3, "google": 1, "github": 1}
    # Ann now, Bob this week, Dan this month: the admin and Cat were both there a minute ago, and are in none.
    assert seen["active"] == {"now": 1, "today": 1, "week": 2, "month": 3}
    assert seen["who_asked"] == 1
    assert seen["with_files"] is None  # this server has no library


def test_the_days_hours_pages_and_features(start, clock, told_the_time):
    client = start()
    admin = _a_site(client)
    seen = _overview(client, admin, 7)
    today, yesterday = _day(seen, 0), _day(seen, 1)
    assert (today["new_accounts"], today["active_accounts"], today["questions"], today["searches"], today["files_added"],
            today["page_opens"], today["visitor_reads"]) == (1, 1, 0, 1, 2, 3, 1)
    assert (yesterday["new_accounts"], yesterday["active_accounts"], yesterday["questions"], yesterday["searches"],
            yesterday["files_added"], yesterday["page_opens"], yesterday["visitor_reads"]) == (0, 2, 3, 0, 0, 2, 7)
    assert _day(seen, 3)["new_accounts"] == 1
    assert (seen["by_hour"][9], seen["by_hour"][23], sum(seen["by_hour"])) == (11, 1, 12)
    assert seen["pages"] == [{"page": "ask", "opens": 4, "accounts": 2}, {"page": "home", "opens": 1, "accounts": 1}]
    assert seen["visitor_pages"] == [{"page": "home", "reads": 6}, {"page": "learn", "reads": 2}]
    assert seen["features"][:3] == [
        {"name": "asked", "times": 4, "accounts": 2}, {"name": "file_added", "times": 2, "accounts": 1},
        {"name": "steps_opened", "times": 1, "accounts": 1},
    ]
    names = [one["name"] for one in seen["features"]]
    assert "page_read" not in names and len(names) == len(set(names)) == 11
    assert all(one["times"] == one["accounts"] == 0 for one in seen["features"][3:])

    month = _overview(client, admin, 30)
    features = {one["name"]: (one["times"], one["accounts"]) for one in month["features"]}
    assert features["asked"] == (5, 2) and features["cut_tried"] == (1, 1)
    assert _day(month, 7)["questions"] == 1 and _day(month, 20)["new_accounts"] == 1


def test_each_account_as_the_admin_sees_it(start, clock, told_the_time):
    client = start()
    admin = _a_site(client)
    listed = {one["name"]: one for one in _listed(client, admin)["accounts"]}
    ann = listed["ann"]
    assert {name: value for name, value in ann.items() if name != "id"} == {
        "name": "ann", "email": "ann@example.com", "joined": "2026-12-24T12:37:52Z", "sign_in": "password", "confirmed": False,
        "is_admin": False, "counted": True, "last_active": "2026-12-24T14:27:52Z", "questions": 3, "searches": 5, "files": 2,
    }
    assert (listed["bob"]["sign_in"], listed["bob"]["confirmed"], listed["bob"]["searches"]) == ("google", True, 4)
    cat = listed["cat"]  # counting off: who it is, and nothing of what it did
    assert (cat["email"], cat["joined"], cat["sign_in"], cat["confirmed"], cat["counted"]) == (
        "cat@example.com", "2026-12-04T14:37:52Z", "password", False, False)
    assert [cat[name] for name in ("last_active", "questions", "searches", "files")] == [None] * 4
    own = listed["admin"]  # its own row says what its own Dashboard says: it is the numbers that leave it out
    assert (own["is_admin"], own["counted"], own["questions"], own["files"]) == (True, True, 9, 9)
    assert [one["is_admin"] for one in listed.values()].count(True) == 1


def test_who_did_something_is_told_by_when_each_was_last_active(start, told_the_time):
    client = start()
    admin = _admin(client)
    midnight = NOW.replace(hour=0, minute=0, second=0)
    ago = {
        "fourteen-minutes": NOW - timedelta(minutes=14), "sixteen-minutes": NOW - timedelta(minutes=16), "midnight": midnight,
        "yesterday": midnight - timedelta(seconds=1), "six-days": midnight - timedelta(days=6), "seven-days": midnight - timedelta(days=6, seconds=1),
        "a-month": midnight - timedelta(days=29), "longer": midnight - timedelta(days=29, seconds=1), "never": None,
    }
    for name, last in ago.items():
        _account(name, last=last, made=NOW - timedelta(days=100))
    assert _overview(client, admin)["accounts"]["active"] == {"now": 1, "today": 3, "week": 5, "month": 7}


def test_the_accounts_of_a_day_are_those_of_the_day_in_utc(start, told_the_time):
    client = start()
    admin = _admin(client)
    _set("admin", made=NOW - timedelta(days=100))
    midnight = NOW.replace(hour=0, minute=0, second=0)
    _account("last-second", made=midnight - timedelta(seconds=1))
    _account("first-second", made=midnight)
    if get_engine().dialect.name == "postgresql":  # whatever zone the connection is in
        def elsewhere(connection: Any, record: Any) -> None:
            connection.cursor().execute("SET TIME ZONE 'Asia/Kolkata'")
            connection.commit()  # or the pool's rollback takes it back

        event.listen(get_engine(), "connect", elsewhere)
        get_engine().dispose()
    seen = _overview(client, admin, 7)
    assert (_day(seen, 0)["new_accounts"], _day(seen, 1)["new_accounts"]) == (1, 1)
    assert seen["accounts"]["new"] == {"today": 1, "week": 2, "month": 2}
    assert {one["joined"] for one in _listed(client, admin)["accounts"]} >= {"2026-12-23T23:59:59Z", "2026-12-24T00:00:00Z"}


def test_the_chat_numbers_are_those_that_the_budget_counts(start, told_the_time):
    client = start(RAG_PIPELINES__ENABLED="true", RAG_CHAT_BUDGET__CALLS_PER_DAY="50", RAG_CHAT_BUDGET__TOKENS_PER_DAY="9000")
    admin = _admin(client)
    rows = [
        (0, "calls_for_questions", 3), (0, "calls_for_measuring", 2), (0, "tokens_read", 100), (0, "tokens_written", 50),
        (0, "passages_made", 700), (1, "calls_for_questions", 1), (29, "calls_for_measuring", 4), (30, "calls_for_questions", 8),
        (30, "tokens_read", 999),
    ]
    with session_scope() as db:
        db.execute(insert(Spent).values([{"day": TODAY - timedelta(days=ago), "what": what, "n": n} for ago, what, n in rows]))
    seen = _overview(client, admin, 7)
    assert seen["chat"] == {
        "today": {"calls": 5, "tokens": 150, "calls_allowed": 50, "tokens_allowed": 9000}, "month": {"calls": 10, "tokens": 150},
    }
    assert (_day(seen, 0)["chat_calls"], _day(seen, 0)["chat_tokens"], _day(seen, 1)["chat_calls"], _day(seen, 2)["chat_calls"]) == (5, 150, 1, 0)
    longer = _overview(client, admin, 90)
    assert _day(longer, 30)["chat_calls"] == 8 and longer["chat"] == seen["chat"]
    assert seen["library"]["pipelines"] == seen["library"]["test_sets"] == seen["library"]["test_runs"] == 0


def test_without_a_budget_nothing_is_said_of_the_chat_model(start, told_the_time):
    client = start(RAG_PIPELINES__ENABLED="true")
    admin = _admin(client)
    seen = _overview(client, admin)
    assert seen["chat"] is None and {one["chat_calls"] for one in seen["by_day"]} == {None}


def test_how_often_something_failed(start, told_the_time):
    client = start()
    admin = _admin(client)
    hour = timedelta(hours=1)
    rows = [  # days ago, kind, times, how long ago the last one was
        (0, "A", 3, hour), (1, "B", 5, 23 * hour), (1, "C", 7, 25 * hour), (6, "D", 11, 140 * hour), (7, "E", 13, 170 * hour),
        (29, "F", 1, 700 * hour), (31, "G", 100, 745 * hour),
    ]
    with session_scope() as db:
        for ago, kind, times, last in rows:
            moment = int((NOW - last).timestamp())
            db.add(SiteError(day=TODAY - timedelta(days=ago), kind=kind, place="src/x.py:1", times=times, first_at=moment,
                             last_at=moment, route="/api/v1/x"))
    seen = _overview(client, admin, 90)
    assert seen["errors"] == {"day": 8, "week": 26}
    assert [_day(seen, ago)["errors"] for ago in (0, 1, 2, 29, 30, 31, 89)] == [3, 12, 0, 1, None, None, None]
    assert _overview(client, admin, 7)["errors"] == seen["errors"]


def test_the_size_of_the_database_is_told_of_postgres_alone(start):
    client = start()
    size = _overview(client, _admin(client))["database"]["bytes"]
    assert size > 1_000_000 if get_engine().dialect.name == "postgresql" else size is None


@needs_models
def test_the_library_is_counted_over_every_account(start):
    client = start(pipeline=True, RAG_LIMITS__ENABLED="false")
    admin, ann, bob = _admin(client), _join(client, "ann"), _join(client, "bob")
    seen = _overview(client, admin)
    assert (seen["library"]["files"], seen["library"]["passages"], seen["accounts"]["with_files"]) == (0, 0, 0)
    _add(client, admin, "shared.txt", "The tide turns at noon.", share=True)
    _add(client, ann, "one.txt", "Herons stand still.")
    _add(client, ann, "two.txt", "Otters do not.")
    for n in (1, 2):
        turn = {"id": f"t{n}", "question": "Fish?", "mode": "answer", "answer": "Yes.", "state": "done", "sources": []}
        r = client.post(f"{API}/conversations/sync", headers=bob, json={"changed": [{"id": f"c{n}", "at": n, "turns": [turn]}]})
        assert r.status_code == 200, r.text
    assert client.delete(f"{API}/conversations/c1", headers=bob).status_code in (200, 204)

    seen = _overview(client, admin)
    assert seen["library"] == {
        "files": 3, "shared_files": 1, "passages": 3, "conversations": 1, "pipelines": None, "test_sets": None, "test_runs": None,
    }
    assert seen["accounts"]["with_files"] == 1  # a shared file is nobody's
    listed = {one["name"]: one["files"] for one in _listed(client, admin)["accounts"]}
    assert listed == {"admin": 1, "ann": 2, "bob": 0}
    said = client.get(f"{API}{OVERVIEW}", headers=admin).text + client.get(f"{API}{ACCOUNTS}", headers=admin).text
    for never in ("shared.txt", "one.txt", "Herons", "tide", "Fish?"):
        assert never not in said


# --------------------------------------------------------------------------- #
# The list: its order, its pages and its search
# --------------------------------------------------------------------------- #


def _five(client: TestClient) -> Headers:
    admin = _admin(client)
    _set("admin", made=NOW - timedelta(days=10), last_active_at=NOW - timedelta(days=5))
    _account("bee", made=NOW - timedelta(days=3), last=NOW - timedelta(hours=1), asks=2, files=5)
    _account("Ant", made=NOW - timedelta(days=2), last=NOW - timedelta(hours=3), asks=9, files=1)
    _account("cow", made=NOW - timedelta(days=1), last=NOW, asks=50, files=50, off=True)  # what it did puts it nowhere
    _account(None, email="zed@example.com", made=NOW - timedelta(days=4))
    return admin


@pytest.mark.parametrize("sort, order, expected", [
    ("joined", "desc", "cow ant bee zed admin"),
    ("joined", "asc", "admin zed bee ant cow"),
    ("last_active", "desc", "bee ant admin cow zed"),
    ("last_active", "asc", "admin ant bee cow zed"),
    ("name", "asc", "admin ant bee cow zed"),
    ("name", "desc", "cow bee ant admin zed"),
    ("email", "asc", "admin ant bee cow zed"),
    ("email", "desc", "zed cow bee ant admin"),
    ("questions", "desc", "ant bee zed admin cow"),
    ("questions", "asc", "zed admin bee ant cow"),
    ("files", "desc", "bee ant zed admin cow"),
    ("files", "asc", "zed admin ant bee cow"),
])
def test_the_list_is_in_the_order_asked_for_and_what_has_no_value_comes_last(start, sort, order, expected):
    client = start()
    admin = _five(client)
    assert " ".join(_emails(_listed(client, admin, sort=sort, order=order))) == expected


def test_without_a_word_about_it_the_last_active_come_first(start):
    client = start()
    admin = _five(client)
    assert " ".join(_emails(_listed(client, admin))) == "bee ant admin cow zed"


def test_the_pages_of_the_list_make_up_the_whole_of_it(start):
    client = start()
    admin = _five(client)
    for n in range(7):  # alike in everything that is sorted by: the pages still hold still
        _account(f"twin{n}", made=NOW - timedelta(days=6))
    whole = [one["id"] for one in _listed(client, admin, sort="questions", limit=200)["accounts"]]
    pieces = [_listed(client, admin, sort="questions", limit=5, offset=offset) for offset in (0, 5, 10, 15)]
    assert [one["id"] for piece in pieces for one in piece["accounts"]] == whole and len(set(whole)) == 12
    assert [(piece["offset"], piece["limit"], piece["total"], piece["matching"]) for piece in pieces][-1] == (15, 5, 12, 12)
    assert pieces[-1]["accounts"] == []


def _knows_other_letters() -> bool:
    """SQLite is given the letters of every language by the view itself; Postgres goes by its locale."""
    if get_engine().dialect.name != "postgresql":
        return True
    with session_scope() as db:
        return db.scalar(select(func.lower("\u00dc"))) == "\u00fc"


@pytest.mark.parametrize("q, found", [
    ("%", {"percent"}),
    ("_", {"under", "a_b"}),
    ("a_b", {"a_b"}),
    ("\\", {"back"}),
    ("/", {"slash"}),
    ("ün", {"unal"}),
    ("ÜNAL Ö", {"unal"}),
    ("plain PERSON", {"plain"}),
    ("LAIN@EXAM", {"plain"}),
    ("' OR 1=1 --", set()),
    ("no-such-name", set()),
])
def test_the_search_is_for_a_part_of_a_name_or_an_address_and_no_sign_is_a_pattern(start, q, found):
    client = start()
    if not q.isascii() and not _knows_other_letters():
        pytest.skip("this database makes only A to Z small (a Postgres with the C locale)")
    admin = _admin(client)
    names = {
        "percent": "Fifty%Off", "under": "Snake_Case", "a_b": "Aye Bee", "axb": "Ex", "back": "Back\\Slash", "slash": "And/Or",
        "unal": "Ünal Öz", "plain": "Plain Person",
    }
    for local, name in names.items():
        _account(name, email=f"{local}@example.com")
    listed = _listed(client, admin, q=q)
    assert set(_emails(listed)) == found
    assert (listed["matching"], listed["total"]) == (len(found), len(names) + 1)
    assert _listed(client, admin)["matching"] == len(names) + 1


def test_a_search_is_paged_and_sorted_like_the_whole(start):
    client = start()
    admin = _five(client)
    listed = _listed(client, admin, q="E", sort="email", order="asc", limit=2)  # every address has one
    assert (_emails(listed), listed["matching"], listed["total"]) == (["admin", "ant"], 5, 5)
    listed = _listed(client, admin, q="ee", sort="email")
    assert (_emails(listed), listed["matching"]) == (["bee"], 1)


# --------------------------------------------------------------------------- #
# The work it takes
# --------------------------------------------------------------------------- #


def test_the_database_counts_in_the_same_few_queries_however_many_accounts_there_are(start, clock, told_the_time):
    client = start(RAG_PIPELINES__ENABLED="true", RAG_CHAT_BUDGET__CALLS_PER_DAY="50")
    admin = _admin(client)

    def asked(path: str) -> List[str]:
        with _statements() as seen:
            _get(client, path, admin)
        return [sql for sql in seen if sql not in ("checkout", "COMMIT")]

    def more(names: range) -> None:
        for n in names:
            _account(f"p{n}", last=NOW, asks=1, made=NOW - timedelta(days=n % 40))
            _did(f"p{n}", "page_read", day=TODAY - timedelta(days=n % 9), kind="ask")

    more(range(3))
    few = {path: asked(path) for path in PATHS}
    more(range(3, 60))
    many = {path: asked(path) for path in PATHS}
    assert {path: len(sql) for path, sql in many.items()} == {path: len(sql) for path, sql in few.items()}
    assert len(many[OVERVIEW]) <= 18 and len(many[ACCOUNTS]) <= 8, many
    assert not any(sql.split()[0] in ("INSERT", "UPDATE", "DELETE") for seen in many.values() for sql in seen)  # it only reads


# --------------------------------------------------------------------------- #
# Active now
# --------------------------------------------------------------------------- #


def _last(name: str) -> Optional[datetime]:
    with session_scope() as db:
        moment = db.scalar(select(UserStats.last_active_at).join(User).where(User.email == f"{name}@example.com"))
    return None if moment is None else moment.replace(tzinfo=moment.tzinfo or timezone.utc)


def _read(client: TestClient, who: Optional[Headers], *events: Any) -> None:
    _tell(client, who, *(events or ({"name": "page_read", "kind": "learn"},)))


def test_a_pages_report_notes_that_its_account_was_active_and_at_most_once_a_minute(start):
    client = start()
    admin = _admin(client)
    ann = _join(client, "ann")
    assert _last("ann") is None and _overview(client, admin)["accounts"]["active"]["now"] == 0
    before = datetime.now(timezone.utc)
    _read(client, ann)
    noted = _last("ann")
    assert noted is not None and before <= noted <= datetime.now(timezone.utc)
    assert _overview(client, admin)["accounts"]["active"] == {"now": 1, "today": 1, "week": 1, "month": 1}
    for seconds, noted_anew in ((0, False), (30, False), (55, False), (61, True), (3600, True)):
        earlier = datetime.now(timezone.utc) - timedelta(seconds=seconds)
        _set("ann", last_active_at=earlier)
        _read(client, ann)
        assert (_last("ann") != earlier) is noted_anew, seconds
    with _statements() as seen:
        _set("ann", last_active_at=None)
        seen.clear()
        _read(client, ann)
    assert [sql.split()[0] for sql in seen if "user_stats" in sql] == ["UPDATE"] and seen.count("COMMIT") == 1


def test_a_report_that_is_refused_or_of_an_account_that_is_not_counted_notes_nothing(start, monkeypatch):
    client = start()
    _join(client, "admin")
    ann, off = _join(client, "ann"), _join(client, "off")
    _choose(client, off, False)
    _read(client, off)
    assert _last("off") is None
    for nothing in (
        {"name": "page_read", "kind": "no-such-page"}, {"name": "asked", "kind": "answered"}, {"name": "page_read"},
        {"name": "page_read", "kind": "learn", "more": 1},
    ):
        _read(client, ann, nothing)
    assert client.post(f"{API}/usage", headers=ann, content=b"not json").status_code == 204
    assert client.post(f"{API}/usage", headers={"Authorization": "Bearer x.y.z"}, json={"events": [{"name": "page_read", "kind": "learn"}]}).status_code == 204
    _read(client, None)
    assert _last("ann") is None
    ratelimit._here.clear()
    monkeypatch.setattr(get_settings().limits, "usage", Limit(1, 3600))
    _read(client, ann, *[{"name": "page_read", "kind": "learn"}] * 2)  # more than may be
    assert _last("ann") is None
    _read(client, ann)
    assert _last("ann") is not None and _last("off") is None


def test_a_server_that_does_not_count_notes_nothing_of_a_pages_report(start):
    client = start(RAG_USAGE__COUNTED="false")
    _join(client, "admin")
    ann = _join(client, "ann")
    _read(client, ann)
    assert _last("ann") is None


# --------------------------------------------------------------------------- #
# Nothing leaks
# --------------------------------------------------------------------------- #

#: A name and an address that are nowhere else, so that any trace of them is one of theirs.
NAME, ADDRESS = "Quilla Marrowgate", "quilla.marrowgate@example.com"


def test_no_name_or_address_gets_into_a_log_or_the_failures_table(start, caplog, monkeypatch):
    client = start()
    admin = _admin(client)
    ann = _join(client, "ann")
    _account(NAME, email=ADDRESS, last=datetime.now(timezone.utc), asks=1)
    caplog.set_level(logging.DEBUG)
    caplog.clear()

    for find, params in (({}, {}), (_find(ADDRESS), {}), (_find("Marrowgate"), {"sort": "name"})):
        said = client.get(f"{API}{ACCOUNTS}", headers={**admin, **find}, params=params).text
        assert NAME in said and ADDRESS in said  # the admin is told
    assert client.get(f"{API}{OVERVIEW}", headers=admin).status_code == 200
    for who in ({}, ann):
        assert client.get(f"{API}{ACCOUNTS}", headers={**who, **_find(ADDRESS)}).status_code in (401, 403)
    for find, params in ((_find(ADDRESS * 9), {}), (_find(f"{ADDRESS}\x00"), {}), ({}, {"sort": NAME}), ({}, {"limit": ADDRESS}), ({}, {"q": ADDRESS})):
        assert client.get(f"{API}{ACCOUNTS}", headers={**admin, **find}, params=params).status_code == 422

    def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError(f"could not show {NAME} <{ADDRESS}>")

    for name, path in (("_account", ACCOUNTS), ("_accounts", OVERVIEW)):  # while their names are at hand
        with monkeypatch.context() as patch:
            patch.setattr(admin_view, name, broken)
            r = client.get(f"{API}{path}", headers={**admin, **_find(ADDRESS)})
            assert r.status_code == 500 and "marrowgate" not in r.text.lower() and r.headers["Cache-Control"] == "private, no-store"

    logged = [  # httpx is the test's own side of the call, not the server's
        f"{record.getMessage()} {record.exc_text or ''} {record.args!r}" for record in caplog.records if not record.name.startswith("httpx")
    ]
    assert any(f"{API}{ACCOUNTS}" in line for line in logged) and any("RuntimeError" in line for line in logged)
    # The route is logged without what was searched for.
    assert [line for line in logged if "marrowgate" in line.lower() or f"{ACCOUNTS}?" in line] == []
    with session_scope() as db:
        kept = [{column.name: getattr(row, column.key) for column in SiteError.__table__.columns} for row in db.scalars(select(SiteError))]
    assert kept and "marrowgate" not in str(kept).lower()
