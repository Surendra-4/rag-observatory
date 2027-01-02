"""New findings by mail: asking, confirming and stopping, the Account page's switch, and what the admin sends.

The findings are made up and in a file of their own, never the site's. Every person is made up too. Mails go to stand-ins
of ``src/auth/emails.py``, or, where their bytes or the log matter, to the local mail server of ``test_reset_mail``.
Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import threading
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from email import message_from_string, policy
from types import SimpleNamespace
from typing import Any, Callable, Dict, Iterator, List, NamedTuple, Optional

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

import src.api.routes.newsletter as public
from src import newsletter
from src.api import ratelimit
from src.api.app import create_app
from src.api.routes import admin_newsletter
from src.auth import emails, service
from src.config import Limit, get_settings, reset_settings_cache
from src.db.models import (
    Base,
    NewsletterDelivery,
    NewsletterIssue,
    NewsletterProof,
    NewsletterSubscriber,
    RateLimit,
    SiteError,
    User,
)
from src.db.session import reset_engine, session_scope
from src.newsletter import findings, issues, stopping, subscribers, sweeps
from tests.test_reset_mail import mail  # noqa: F401  (the fixture of a local mail server)

API = "/api/v1"
SITE = "https://reading-room.example.org"
OTTERS = {
    "slug": "otters", "title": "What do otters use?", "date": "2026-12-20", "verdict": "Stones, mostly.",
    "rest": "In 3 of 4 ponds the stone was kept.",
    "figure": {
        "caption": "Ponds", "rows": [{"name": "1", "value": "75%", "share": 0.75, "marked": True}], "source": "Counted.",
    },
}
HERONS = {
    "slug": "herons", "title": "Where do herons stand?", "date": "2026-12-11", "verdict": "In the shallows.",
    "rest": "Seldom deeper.", "figure": None,
}
NOON = 1_800_000_000  # for the limits: a moment at the start of an hour, 8 hours into a day (UTC)

Headers = Dict[str, str]
Start = Callable[..., TestClient]


@pytest.fixture(autouse=True)
def made_up_findings(tmp_path, monkeypatch) -> Iterator[None]:
    file = tmp_path / "findings.json"
    file.write_text(json.dumps([OTTERS, HERONS]), encoding="utf-8")
    monkeypatch.setattr(findings, "FILE", file)
    yield
    findings._read.cache_clear()


@pytest.fixture(autouse=True)
def nothing_swept(monkeypatch) -> None:
    monkeypatch.setattr(sweeps, "_next", 0.0)


@pytest.fixture
def start(tmp_path, monkeypatch, database_url) -> Iterator[Start]:
    """A server people sign in to, with a mail server and new findings by mail; ``env`` on top. Limits are off."""
    clients: List[TestClient] = []

    def _start(**env: str) -> TestClient:
        for name, value in {
            "DATABASE_URL": database_url,
            "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_AUTH__ADMIN_EMAILS": "admin@example.com",
            "RAG_AUTH__SMTP_HOST": "mail.example.com",
            "RAG_AUTH__FRONTEND_URL": SITE,
            "RAG_AUTH__PUBLIC_BASE_URL": SITE,
            "RAG_AUTH__RESET_FLOOR_SECONDS": "0.5",
            "RAG_API__TRUSTED_PROXIES": "1",
            "RAG_APP__PROJECT_ROOT": str(tmp_path / "server"),
            "RAG_LIMITS__ENABLED": "false",
            "RAG_NEWSLETTER__ENABLED": "true",
            **env,
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_engine()
        client = TestClient(create_app(init_pipeline=False))
        clients.append(client.__enter__())
        return client

    yield _start
    for client in clients:
        client.__exit__(None, None, None)
    reset_engine()
    reset_settings_cache()


class Sent(NamedTuple):
    to: str
    mail: Any
    headers: Dict[str, str]
    what: str


class Outbox:
    """What would have gone to the mail server."""

    def __init__(self) -> None:
        self.confirms: List[tuple] = []  # (address, link)
        self.issues: List[Sent] = []
        self.works = True
        self.refuses: Callable[[int], bool] = lambda n: False  # which issue mails it does not take, counted from 0
        self.deadlines: List[float] = []
        self.senders: List[Optional[str]] = []  # from whom each batch was to come
        self.takes: Callable[[], None] = lambda: None  # how long the mail server takes, on a test's clock
        self.during: Callable[[str], None] = lambda to: None  # what happens while an issue mail goes out


@pytest.fixture
def outbox(monkeypatch) -> Outbox:
    box = Outbox()

    def confirm(address: str, link: str, *, deadline: float) -> bool:
        box.deadlines.append(deadline)
        box.takes()
        if box.works:
            box.confirms.append((address, link))
        return box.works

    @contextmanager
    def many(*, deadline_seconds: float, sender: Optional[str] = None) -> Iterator[Callable[..., bool]]:
        assert deadline_seconds == issues.BATCH_SECONDS
        box.senders.append(sender)

        def post(to: str, sent: Any, *, headers: Dict[str, str], what: str) -> bool:
            box.during(to)
            number = len(box.issues)
            box.issues.append(Sent(to, sent, dict(headers), what))
            return box.works and not box.refuses(number)

        yield post

    monkeypatch.setattr(emails, "send_newsletter_confirm", confirm)
    monkeypatch.setattr(emails, "many", many)
    return box


def _account(name: str, *, confirmed: bool = True) -> Headers:
    """An account, signed in. The one called "admin" is the admin."""
    with session_scope() as db:
        user = User(email=f"{name}@example.com", name=name, provider="github", email_verified=confirmed)
        db.add(user)
    return {"Authorization": f"Bearer {service.issue_token(user)}"}


def _account_id(name: str) -> str:
    with session_scope() as db:
        return db.scalars(select(User.id).where(User.email == f"{name}@example.com")).one()


def _subscribe(address: str, state: str = "confirmed", asked: Optional[datetime] = None) -> tuple:
    """A subscriber as the table would hold one: its id and its stop token."""
    at = asked or datetime.now(timezone.utc)
    with session_scope() as db:
        row = NewsletterSubscriber(
            email=address, state=state, source="form", wording=newsletter.WORDING, asked_at=at,
            confirmed_at=at if state == "confirmed" else None, stop_token=subscribers.new_token(),
        )
        db.add(row)
    return row.id, row.stop_token


def _rows(model: Any) -> List[Dict[str, Any]]:
    with session_scope() as db:
        columns = model.__table__.columns
        return [{column.name: getattr(row, column.key) for column in columns} for row in db.scalars(select(model))]


def _count(model: Any) -> int:
    with session_scope() as db:
        return db.scalar(select(func.count()).select_from(model)) or 0


def _states(slug: str = "otters") -> Counter:
    return Counter(row["state"] for row in _rows(NewsletterDelivery) if row["slug"] == slug)


def _addresses() -> List[str]:
    return sorted(row["email"] for row in _rows(NewsletterSubscriber))


def _ask(client: TestClient, address: str, caller: Optional[str] = None, **headers: str):
    if caller:
        headers["X-Forwarded-For"] = caller
    return client.post(f"{API}/newsletter/ask", json={"email": address}, headers=headers)


def _confirm(client: TestClient, token: str, **headers: str):
    return client.post(f"{API}/newsletter/confirm", json={"token": token}, headers=headers)


def _stop(client: TestClient, token: str, **headers: str):
    return client.post(f"{API}/newsletter/stop", json={"token": token}, headers=headers)


def _token(link: str) -> str:
    return link.partition("?t=")[2]


def _admin_get(client: TestClient, admin: Headers) -> Dict[str, Any]:
    r = client.get(f"{API}/admin/newsletter", headers=admin)
    assert r.status_code == 200, r.text
    return r.json()


def _admin(client: TestClient, admin: Headers, what: str, slug: str = "otters") -> Dict[str, Any]:
    r = client.post(f"{API}/admin/newsletter/{slug}/{what}", headers=admin)
    assert r.status_code == 200, r.text
    return r.json()


ROUTES = [
    ("POST", "/newsletter/ask", {"email": "new@example.com"}),
    ("POST", "/newsletter/confirm", {"token": "0" * 43}),
    ("POST", "/newsletter/stop", {"token": "0" * 43}),
    ("GET", "/newsletter/mine", None),
    ("PUT", "/newsletter/mine", {"on": True}),
    ("GET", "/admin/newsletter", None),
    ("POST", "/admin/newsletter/otters/test", None),
    ("POST", "/admin/newsletter/otters/start", None),
    ("POST", "/admin/newsletter/otters/next", None),
    ("POST", "/admin/newsletter/otters/again", None),
]
ADMIN_ROUTES = [route for route in ROUTES if route[1].startswith("/admin")]


# --------------------------------------------------------------------------- #
# Whether it is there
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    "env", [{"RAG_NEWSLETTER__ENABLED": "false"}, {"RAG_AUTH__SMTP_HOST": ""}], ids=["turned off", "no mail server"],
)
def test_where_it_is_not_offered_no_route_but_the_stopping_one_is_there_and_the_providers_say_so(start, outbox, env):
    client = start(**env)
    everyone = ({}, _account("ann"), _account("admin"))
    assert client.get(f"{API}/auth/providers").json()["newsletter"] is False
    others = [route for route in ROUTES if route[1] != "/newsletter/stop"]
    assert len(others) == 9
    for method, path, body in others:
        for who in everyone:
            r = client.request(method, API + path, json=body, headers=who)
            assert (r.status_code, r.json()["code"]) == (404, "not_found"), (method, path)
    assert not outbox.confirms and _count(NewsletterSubscriber) == 0


@pytest.mark.parametrize(
    "env", [{"RAG_NEWSLETTER__ENABLED": "false"}, {"RAG_AUTH__SMTP_HOST": ""}], ids=["turned off", "no mail server"],
)
def test_the_links_of_mails_that_were_sent_stop_the_mails_also_where_it_is_not_offered_any_more(start, env):
    start()
    _, pressed = _subscribe("ann@example.com")
    _, by_the_mail_program = _subscribe("bob@example.com")
    client = start(**env)  # the same site, with other settings
    assert client.get(f"{API}/newsletter/stop?t={pressed}").status_code == 405 and len(_addresses()) == 2
    one = _stop(client, pressed)
    two = client.post(f"{API}/newsletter/stop?t={by_the_mail_program}", data={"List-Unsubscribe": "One-Click"})
    assert [(r.status_code, r.json()["state"]) for r in (one, two)] == [(200, "stopped")] * 2
    assert _rows(NewsletterSubscriber) == []
    assert sorted(proof["stopped_by"] for proof in _rows(NewsletterProof)) == ["link", "one-click"]


def test_where_it_is_offered_the_providers_say_so(start):
    assert start().get(f"{API}/auth/providers").json()["newsletter"] is True


# --------------------------------------------------------------------------- #
# Asking and confirming
# --------------------------------------------------------------------------- #


def test_asking_answers_the_same_for_a_new_a_waiting_and_a_confirmed_address_and_mails_the_first_two_alone(start, outbox):
    client = start()
    new = _ask(client, " Ann@Example.com ")
    waiting = _ask(client, "ann@example.com")
    first, second = [_token(link) for _, link in outbox.confirms]
    assert _confirm(client, first).status_code == 400  # the link of the latest mail is the one that counts
    assert _confirm(client, second).status_code == 200
    confirmed = _ask(client, "ANN@example.com")

    assert [r.status_code for r in (new, waiting, confirmed)] == [202] * 3
    assert {tuple(r.json()) for r in (new, waiting, confirmed)} == {("request_id",)}
    # Nothing goes to an address that did not ask, and nothing to one that is on the list.
    assert [to for to, _ in outbox.confirms] == ["ann@example.com"] * 2
    assert all(link.startswith(f"{SITE}/newsletter/confirm?t=") for _, link in outbox.confirms)
    [row] = _rows(NewsletterSubscriber)
    assert (row["state"], row["source"], row["wording"]) == ("confirmed", "form", newsletter.WORDING)
    assert row["confirmed_at"] is not None and row["confirm_digest"] == hashlib.sha256(second.encode()).hexdigest()
    assert second not in str(row)  # only its digest


@pytest.mark.parametrize("sent", ["ann", "", "a@b", "x" * 300 + "@example.com", None])
def test_what_is_no_address_is_refused_and_mails_nobody(start, outbox, sent):
    r = start().post(f"{API}/newsletter/ask", json={"email": sent})
    assert r.status_code == 422 and not outbox.confirms and _count(NewsletterSubscriber) == 0


def test_an_answer_takes_as_long_whatever_the_address_is_to_the_site(start, outbox, monkeypatch):
    """Else the time would say whether an address is on the list: only one that is not gets a mail."""
    client = start(RAG_AUTH__RESET_FLOOR_SECONDS="5")
    clock = [1000.0]

    async def sleep(seconds: float) -> None:
        clock[0] += seconds

    monkeypatch.setattr(public, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    monkeypatch.setattr(public, "asyncio", SimpleNamespace(sleep=sleep))
    outbox.takes = lambda: clock.__setitem__(0, clock[0] + 1.5)
    took = []

    def ask() -> None:
        began = clock[0]
        assert _ask(client, "ann@example.com").status_code == 202
        took.append(clock[0] - began)

    ask()
    ask()
    assert _confirm(client, _token(outbox.confirms[-1][1])).status_code == 200
    ask()
    assert took == [5.0, 5.0, 5.0] and len(outbox.confirms) == 2
    assert outbox.deadlines == pytest.approx([1004.8, 1009.8])  # the mail server has until just before the answer


def test_a_confirming_link_pressed_again_answers_the_same_and_one_that_is_gone_says_so(start, outbox, monkeypatch):
    client = start()
    _ask(client, "ann@example.com")
    token = _token(outbox.confirms[0][1])
    one, two = _confirm(client, token), _confirm(client, token)
    assert [(r.status_code, r.json()["state"]) for r in (one, two)] == [(200, "confirmed")] * 2

    for other in ("0" * 43, "not a link", "x" * 200, "a\u0000b"):
        r = _confirm(client, other)
        assert (r.status_code, r.json()["code"], r.json()["message"]) == (
            400, "invalid_link", "This link does not work any more. Ask for new findings again.",
        )
    # A sign-up that was not confirmed within 7 days is gone, swept or not.
    monkeypatch.setattr(sweeps, "_next", float("inf"))
    _ask(client, "bob@example.com")
    with session_scope() as db:
        old = datetime.now(timezone.utc) - timedelta(days=7, minutes=1)
        db.execute(update(NewsletterSubscriber).where(NewsletterSubscriber.email == "bob@example.com").values(asked_at=old))
    assert _confirm(client, _token(outbox.confirms[-1][1])).status_code == 400
    assert _addresses() == ["ann@example.com"]


def test_a_get_changes_nothing_because_mail_scanners_open_links(start, outbox):
    client = start()
    _ask(client, "ann@example.com")
    [(_, link)] = outbox.confirms
    [row] = _rows(NewsletterSubscriber)
    before = _rows(NewsletterSubscriber)
    opened = f"/newsletter/confirm?t={_token(link)}", f"/newsletter/stop?t={row['stop_token']}"
    for path in (*opened, "/newsletter/ask?email=ann@example.com"):
        assert client.get(API + path, follow_redirects=False).status_code == 405
    assert _rows(NewsletterSubscriber) == before and _rows(NewsletterProof) == []


def test_two_asks_for_a_new_address_at_the_same_moment_make_one_sign_up(start, monkeypatch):
    start()
    barrier, mine, real = threading.Barrier(2, timeout=30), threading.local(), subscribers.new_token

    def token() -> str:
        mine.asked = getattr(mine, "asked", 0) + 1
        if mine.asked == 2:  # both have looked for the address and found none
            barrier.wait()
        return real()

    monkeypatch.setattr(subscribers, "new_token", token)
    made: List[Any] = []
    threads = [threading.Thread(target=lambda: made.append(subscribers.ask("ann@example.com", "form"))) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)
    assert len(made) == 2 and all(made) and _count(NewsletterSubscriber) == 1
    assert sorted(subscribers.confirm(asked.token) for asked in made) == [False, True]


# --------------------------------------------------------------------------- #
# Stopping
# --------------------------------------------------------------------------- #


def test_a_stop_link_answers_the_same_whether_it_is_there_or_not(start):
    client = start()
    _, token = _subscribe("ann@example.com")
    _subscribe("bob@example.com")
    answers = [_stop(client, token), _stop(client, token), _stop(client, "0" * 43), _stop(client, "nonsense")]
    answers += [client.post(f"{API}/newsletter/stop?t=%00"), client.post(f"{API}/newsletter/stop", content=b"not json")]
    answers += [client.post(f"{API}/newsletter/stop", json={}), client.post(f"{API}/newsletter/stop", content=b"[" * 3000)]
    said = [(r.status_code, r.json()["state"], sorted(r.json())) for r in answers]
    assert said == [(200, "stopped", ["request_id", "state"])] * 8
    assert _addresses() == ["bob@example.com"]


@pytest.mark.parametrize(
    "sent, kind",
    [({"data": {"List-Unsubscribe": "One-Click"}}, "application/x-www-form-urlencoded"),
     ({"files": {"List-Unsubscribe": (None, "One-Click")}}, "multipart/form-data")],
    ids=["form-encoded", "multipart"],
)
def test_a_mail_programs_own_unsubscribe_takes_the_subscriber_off_with_no_sign_in_and_no_redirect(start, sent, kind):
    client = start()
    _, token = _subscribe("ann@example.com")
    r = client.post(f"{API}/newsletter/stop?t={token}", follow_redirects=False, **sent)
    assert r.request.headers["content-type"].startswith(kind) and "authorization" not in r.request.headers
    assert (r.status_code, r.json()["state"]) == (200, "stopped")
    assert "set-cookie" not in r.headers and "location" not in r.headers
    assert _rows(NewsletterSubscriber) == []
    assert [proof["stopped_by"] for proof in _rows(NewsletterProof)] == ["one-click"]


def test_stopping_a_confirmed_sign_up_leaves_one_record_without_its_address_and_a_waiting_one_none(start):
    client = start()
    _, ann = _subscribe("ann@example.com")
    _, bob = _subscribe("bob@example.com", state="pending")
    for token in (ann, ann, bob):
        _stop(client, token)
    assert _rows(NewsletterSubscriber) == []
    [proof] = _rows(NewsletterProof)
    of_address = hmac.new(("t" * 48).encode(), b"newsletter proof\nann@example.com", hashlib.sha256).hexdigest()
    assert (proof["address_hash"], proof["stopped_by"], proof["source"]) == (of_address, "link", "form")
    assert proof["wording"] == newsletter.WORDING and "example" not in str(proof)
    assert proof["delete_after"] - proof["stopped_at"] == timedelta(days=1095)
    assert proof["asked_at"] is not None and proof["confirmed_at"] is not None


# --------------------------------------------------------------------------- #
# How often
# --------------------------------------------------------------------------- #


def test_asking_is_limited_for_an_address_a_caller_and_a_block_and_each_refusal_says_why(start, outbox, monkeypatch):
    monkeypatch.setattr(ratelimit, "_now", lambda: NOON)
    client = start(
        RAG_LIMITS__ENABLED="true", RAG_LIMITS__NEWSLETTER_ASK_PER_ADDRESS="[2, 86400]",
        RAG_LIMITS__NEWSLETTER_ASK_PER_CALLER="[3, 3600]", RAG_LIMITS__NEWSLETTER_ASK_PER_BLOCK="[4, 3600]",
    )
    # One address, from a network each time.
    answers = [_ask(client, "ann@example.com", f"198.51.100.{n}") for n in range(3)]
    assert [r.status_code for r in answers] == [202, 202, 429]
    assert answers[-1].json()["message"] == "Too many sign-ups for new findings. Try again in 16 hours."
    # One network, an address each time.
    answers = [_ask(client, f"n{n}@example.com", "192.0.2.7") for n in range(4)]
    assert [r.status_code for r in answers] == [202, 202, 202, 429]
    assert answers[-1].json()["message"] == "Too many sign-ups for new findings. Try again in 1 hour."
    assert answers[-1].headers["Retry-After"] == "3600"
    # One IPv6 /48, a new network of it each time.
    answers = [_ask(client, f"b{n}@example.com", f"2001:db8:1:{n}::1") for n in range(5)]
    assert [r.status_code for r in answers] == [202] * 4 + [429]
    assert len(outbox.confirms) == 9  # none for a refused one


def test_the_days_confirming_mails_refuse_everyone_with_words_of_their_own_and_take_nothing_of_the_askers(
    start, outbox, monkeypatch,
):
    monkeypatch.setattr(ratelimit, "_now", lambda: NOON)
    client = start(
        RAG_LIMITS__ENABLED="true", RAG_LIMITS__NEWSLETTER_CONFIRM_MAILS_PER_DAY="[2, 86400]",
        RAG_LIMITS__NEWSLETTER_ASK_PER_ADDRESS="[1, 86400]", RAG_LIMITS__NEWSLETTER_ASK_PER_CALLER="[0, 60]",
    )
    _subscribe("listed@example.com")
    assert _ask(client, "listed@example.com").status_code == 202  # takes one of the day's too, though no mail goes
    assert _ask(client, "ann@example.com").status_code == 202
    refused = [_ask(client, "bob@example.com"), _ask(client, "listed2@example.com")]
    _subscribe("listed3@example.com")
    refused.append(_ask(client, "listed3@example.com"))  # one on the list is refused alike
    assert [(r.status_code, r.json()["code"], r.json()["message"]) for r in refused] == [
        (429, "mail_cap", "Too many sign-ups today. Try again tomorrow."),
    ] * 3
    assert refused[0].headers["Retry-After"] == str(16 * 60 * 60)
    # A limit that was reached: not filed under what failed, so nobody is mailed about it.
    assert "mail_cap" not in [row["kind"] for row in _rows(SiteError)]
    assert "bob@example.com" not in _addresses() and [to for to, _ in outbox.confirms] == ["ann@example.com"]
    # The refused asks took nothing of bob's one for the day.
    get_settings().limits.newsletter_confirm_mails_per_day = Limit(10, 86400)
    assert _ask(client, "bob@example.com").status_code == 202


def test_a_confirming_mail_that_the_mail_server_does_not_take_says_so_and_leaves_all_as_it_was(start, outbox, monkeypatch):
    monkeypatch.setattr(ratelimit, "_now", lambda: NOON)
    client = start(RAG_LIMITS__ENABLED="true", RAG_LIMITS__NEWSLETTER_ASK_PER_ADDRESS="[2, 86400]")
    outbox.works = False
    r = _ask(client, "ann@example.com")
    said = r.status_code, r.json()["code"], r.json()["message"]
    assert said == (503, "mail_server", "The mail could not be sent. Try again in a while.")
    assert "mail_server" in [row["kind"] for row in _rows(SiteError)]  # this one is a failure, and the admin reads of it
    assert _rows(NewsletterSubscriber) == []
    outbox.works = True
    assert _ask(client, "ann@example.com").status_code == 202
    [(_, link)] = outbox.confirms
    before = _rows(NewsletterSubscriber)
    outbox.works = False
    assert _ask(client, "ann@example.com").status_code == 503
    assert _rows(NewsletterSubscriber) == before  # the link of the earlier mail still works
    assert _confirm(client, _token(link)).status_code == 200
    # The mails that did not go cost the address nothing: one of its two is left.
    outbox.works = True
    assert [_ask(client, "ann@example.com").status_code for _ in range(2)] == [202, 429]


def test_the_presses_on_the_links_are_limited_for_a_caller_and_a_block(start, monkeypatch):
    monkeypatch.setattr(ratelimit, "_now", lambda: NOON)
    client = start(
        RAG_LIMITS__ENABLED="true", RAG_LIMITS__NEWSLETTER_ACT_PER_CALLER="[2, 3600]",
        RAG_LIMITS__NEWSLETTER_ACT_PER_BLOCK="[3, 3600]",
    )
    one = {"X-Forwarded-For": "192.0.2.7"}
    answers = [_stop(client, "0" * 43, **one), _confirm(client, "0" * 43, **one), _stop(client, "0" * 43, **one)]
    assert [r.status_code for r in answers] == [200, 400, 429]  # confirming and stopping count together
    assert answers[-1].json()["message"] == "Too many presses on the links in these mails. Try again in 1 hour."
    block = [_stop(client, "0" * 43, **{"X-Forwarded-For": f"2001:db8:2:{n}::1"}) for n in range(4)]
    assert [r.status_code for r in block] == [200, 200, 200, 429]


def test_where_accounts_are_not_offered_nobody_signs_up_and_nothing_is_stored(start, outbox):
    client = start(RAG_LLM__COUNTRY_HEADER="x-country", RAG_LLM__COUNTRIES="IN")
    away, home = {"x-country": "CN"}, {"x-country": "IN"}
    ann = _account("ann", confirmed=False)
    switched = client.put(f"{API}/newsletter/mine", json={"on": True}, headers={**ann, **away})
    for r in (_ask(client, "bob@example.com", **away), switched):
        assert (r.status_code, r.json()["code"], r.json()["message"]) == (
            451, "not_offered_here",
            "New findings by mail are not offered where you are. The feed of the Findings works everywhere.",
        )
    assert _rows(NewsletterSubscriber) == [] and outbox.confirms == []
    assert _ask(client, "bob@example.com", **home).status_code == 202
    # What is there already can be confirmed and stopped from anywhere.
    assert _confirm(client, _token(outbox.confirms[0][1]), **away).status_code == 200
    r = client.put(f"{API}/newsletter/mine", json={"on": False}, headers={**ann, **away})
    assert (r.status_code, r.json()["state"]) == (200, "none")
    [row] = _rows(NewsletterSubscriber)
    assert _stop(client, row["stop_token"], **away).status_code == 200 and _rows(NewsletterSubscriber) == []


# --------------------------------------------------------------------------- #
# The switch on the Account page, and deleting the account
# --------------------------------------------------------------------------- #


def _mine(client: TestClient, who: Headers, on: Optional[bool] = None) -> str:
    r = client.get(f"{API}/newsletter/mine", headers=who) if on is None else client.put(
        f"{API}/newsletter/mine", json={"on": on}, headers=who,
    )
    assert r.status_code == 200, r.text
    assert set(r.json()) == {"state", "request_id"}
    return r.json()["state"]


def test_the_switch_confirms_an_account_whose_address_is_confirmed_at_once_and_mails_nothing(start, outbox):
    client = start()
    ann = _account("ann")
    assert _mine(client, ann) == "none"
    assert _mine(client, ann, on=True) == "confirmed" == _mine(client, ann)
    assert _mine(client, ann, on=True) == "confirmed"
    [row] = _rows(NewsletterSubscriber)
    assert (row["source"], row["confirm_digest"]) == ("account", None) and row["confirmed_at"] is not None
    assert not outbox.confirms
    assert _mine(client, ann, on=False) == "none" == _mine(client, ann)
    assert [proof["stopped_by"] for proof in _rows(NewsletterProof)] == ["account"] and _rows(NewsletterSubscriber) == []
    assert _mine(client, ann, on=False) == "none" and _count(NewsletterProof) == 1


def test_the_switch_of_an_account_whose_address_is_not_confirmed_waits_for_the_button_in_a_mail(start, outbox):
    client = start()
    ann = _account("ann", confirmed=False)
    assert _mine(client, ann, on=True) == "pending" == _mine(client, ann)
    [(to, link)] = outbox.confirms
    assert to == "ann@example.com"
    assert _confirm(client, _token(link)).status_code == 200
    assert _mine(client, ann) == "confirmed"
    assert [row["source"] for row in _rows(NewsletterSubscriber)] == ["account"]
    assert _mine(client, ann, on=False) == "none"


def test_the_switch_confirms_what_an_account_had_asked_for_with_the_form(start, outbox):
    client = start()
    ann = _account("ann")
    _ask(client, "ann@example.com")
    assert _mine(client, ann) == "pending"
    assert _mine(client, ann, on=True) == "confirmed"
    assert _count(NewsletterSubscriber) == 1 and len(outbox.confirms) == 1
    assert _confirm(client, _token(outbox.confirms[0][1])).status_code == 200  # the mail's button answers as before


@pytest.mark.parametrize("state", ["pending", "confirmed"])
def test_an_account_with_an_unconfirmed_address_learns_and_changes_nothing_of_a_sign_up_the_form_made(start, outbox, state):
    client = start()
    ann = _account("ann", confirmed=False)
    _subscribe("ann@example.com", state=state)
    before = _rows(NewsletterSubscriber)
    assert _mine(client, ann) == "none"
    assert _mine(client, ann, on=True) == "pending"  # the same whatever the form made of it
    assert _mine(client, ann) == "none"
    assert _mine(client, ann, on=False) == "none"
    with session_scope() as db:
        service.delete_account(db, _account_id("ann"))
    assert _rows(NewsletterSubscriber) == before and _count(NewsletterProof) == 0 and not outbox.confirms


def test_an_account_with_an_unconfirmed_address_sees_and_stops_what_its_own_switch_made(start, outbox):
    client = start()
    ann = _account("ann", confirmed=False)
    assert _mine(client, ann, on=True) == "pending"
    assert _mine(client, ann, on=True) == "pending" and len(outbox.confirms) == 2  # the mail again, as asking again does
    assert _confirm(client, _token(outbox.confirms[-1][1])).status_code == 200
    assert _mine(client, ann, on=True) == "confirmed" == _mine(client, ann) and len(outbox.confirms) == 2
    with session_scope() as db:
        service.delete_account(db, _account_id("ann"))
    assert _rows(NewsletterSubscriber) == []
    assert [proof["stopped_by"] for proof in _rows(NewsletterProof)] == ["deleted"]


def test_an_account_with_a_confirmed_address_sees_and_stops_a_sign_up_of_the_form(start):
    client = start()
    ann = _account("ann")
    _subscribe("ann@example.com")
    assert _mine(client, ann) == "confirmed"
    assert _mine(client, ann, on=False) == "none" and _rows(NewsletterSubscriber) == []


def test_how_long_the_switch_takes_does_not_say_whether_the_form_asked_for_an_unconfirmed_address(start, outbox, monkeypatch):
    client = start(RAG_AUTH__RESET_FLOOR_SECONDS="5")
    clock = [1000.0]

    async def sleep(seconds: float) -> None:
        clock[0] += seconds

    monkeypatch.setattr(public, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    monkeypatch.setattr(public, "asyncio", SimpleNamespace(sleep=sleep))
    outbox.takes = lambda: clock.__setitem__(0, clock[0] + 1.5)
    ann, bob = _account("ann", confirmed=False), _account("bob", confirmed=False)
    _subscribe("bob@example.com")
    took = []
    for who in (ann, bob):  # one gets a mail, the other does not
        began = clock[0]
        assert _mine(client, who, on=True) == "pending"
        took.append(clock[0] - began)
    assert took == [5.0, 5.0] and [to for to, _ in outbox.confirms] == ["ann@example.com"]


def test_a_switch_of_an_account_that_is_being_deleted_writes_nothing(start):
    start()
    _account("ann", confirmed=True)
    gone = _account_id("ann")
    with session_scope() as db:
        service.delete_account(db, gone)
    with pytest.raises(service.AuthError):
        subscribers.turn_on(gone, "ann@example.com")
    with pytest.raises(service.AuthError):
        subscribers.ask("ann@example.com", "account", account=gone)
    assert _rows(NewsletterSubscriber) == []


def test_deleting_an_account_stops_the_sign_up_of_its_address_and_no_other(start):
    start()
    for name in ("ann", "bob", "cat"):
        _account(name)
    _subscribe("ann@example.com")
    _subscribe("bob@example.com")
    _subscribe("cat@example.com", state="pending")
    issues.start(findings.load()[0])
    assert _states() == {"waiting": 2}
    ann, cat = _account_id("ann"), _account_id("cat")
    with session_scope() as db:  # as the route does first, to see that it can: nothing of it stays
        service.delete_account(db, ann)
        db.rollback()
    assert len(_rows(NewsletterSubscriber)) == 3 and _count(NewsletterProof) == 0
    for account in (ann, cat):
        with session_scope() as db:
            service.delete_account(db, account)
    assert _addresses() == ["bob@example.com"] and _states() == {"waiting": 1}
    assert [proof["stopped_by"] for proof in _rows(NewsletterProof)] == ["deleted"]  # cat never confirmed
    with session_scope() as db:  # asked twice: the second finds nothing left
        service.delete_account(db, ann)


# --------------------------------------------------------------------------- #
# What is old
# --------------------------------------------------------------------------- #


def _record(delete_after: datetime) -> None:
    then = datetime.now(timezone.utc) - timedelta(days=2000)
    with session_scope() as db:
        db.add(NewsletterProof(
            address_hash="0" * 64, source="form", wording=newsletter.WORDING, asked_at=then, confirmed_at=then,
            stopped_at=then, stopped_by="link", delete_after=delete_after,
        ))


def test_the_sweeps_delete_what_is_old_and_nothing_else(start):
    start()
    now = datetime.now(timezone.utc)
    _subscribe("waited-too-long@example.com", state="pending", asked=now - timedelta(days=7, hours=1))
    _subscribe("still-waiting@example.com", state="pending", asked=now - timedelta(days=6, hours=23))
    _subscribe("for-years@example.com", asked=now - timedelta(days=2000))
    _record(now - timedelta(seconds=1))
    _record(now + timedelta(days=1))
    with session_scope() as db:
        sweeps.forget_old(db)
    assert _addresses() == ["for-years@example.com", "still-waiting@example.com"]
    assert [newsletter.as_utc(proof["delete_after"]) > now for proof in _rows(NewsletterProof)] == [True]


def test_a_server_sweeps_as_it_starts_and_when_asked_at_most_once_an_hour(start, monkeypatch):
    client = start()
    admin = _account("admin")
    old = datetime.now(timezone.utc) - timedelta(days=30)
    clock = [5000.0]
    monkeypatch.setattr(sweeps, "time", SimpleNamespace(monotonic=lambda: clock[0]))

    def left() -> int:
        return _count(NewsletterSubscriber)

    _subscribe("a@example.com", state="pending", asked=old)
    client = start()  # as it starts
    assert left() == 0
    for address, later, stays in (("b@example.com", 0, 0), ("c@example.com", 3599, 1), ("d@example.com", 3601, 0)):
        _subscribe(address, state="pending", asked=old)
        clock[0] = 5000.0 + later
        assert _admin_get(client, admin)["request_id"]
        assert left() == stays, address


# --------------------------------------------------------------------------- #
# The admin
# --------------------------------------------------------------------------- #


def test_the_admins_routes_let_in_the_admin_with_a_confirmed_address_alone(start, outbox):
    client = start()
    ann, admin = _account("ann"), _account("admin", confirmed=False)
    for method, path, body in ADMIN_ROUTES:
        for who, status in (({}, 401), (ann, 403), (admin, 403)):
            r = client.request(method, API + path, json=body, headers=who)
            assert r.status_code == status, (method, path, who)
    assert _count(NewsletterIssue) == 0 and not outbox.issues


def test_without_sign_in_the_admins_routes_are_not_there(start):
    client = start(RAG_AUTH__REQUIRED="false")
    for method, path, body in ADMIN_ROUTES:
        assert client.request(method, API + path, json=body).status_code == 404


def test_the_admin_sees_numbers_and_a_line_for_each_finding_and_no_address(start, outbox):
    client = start()
    admin = _account("admin")
    for name in ("carol", "dan"):
        _subscribe(f"{name}@example.com")
    _subscribe("eve@example.com", state="pending")
    _, frank = _subscribe("frank@example.com")
    _stop(client, frank)

    seen = _admin_get(client, admin)
    assert seen["people"] == {"confirmed": 2, "pending": 1, "stopped": 1}
    assert seen["today"] == {"sent": 0, "allowed": 50}
    nothing = {"total": 0, "waiting": 0, "sent": 0, "failed": 0, "not_known": 0, "state": "not_sent", "started_at": None}
    assert seen["issues"] == [
        {"slug": one["slug"], "title": one["title"], "date": one["date"], **nothing} for one in (OTTERS, HERONS)
    ]
    said = json.dumps([seen, _admin(client, admin, "start"), _admin(client, admin, "next"), _admin_get(client, admin)])
    assert "@" not in said


@pytest.mark.parametrize("slug", ["no-such-finding", "Otters", "otters%00", "a" * 200, "otters%20", "-otters"])
def test_a_slug_that_is_no_finding_is_not_found(start, outbox, slug):
    client = start()
    admin = _account("admin")
    for what in ("test", "start", "next", "again"):
        assert client.post(f"{API}/admin/newsletter/{slug}/{what}", headers=admin).status_code == 404
    assert _count(NewsletterIssue) == 0 and not outbox.issues


def test_an_issue_is_made_from_the_finding_as_written_and_leads_to_its_page(start, outbox, monkeypatch):
    client = start()
    made: List[tuple] = []
    real = issues.mails.newsletter_issue

    def noted(finding, read):
        made.append((finding, read))
        return real(finding, read)

    monkeypatch.setattr(issues.mails, "newsletter_issue", noted)
    _subscribe("ann@example.com")
    _admin(client, _account("admin"), "start")
    assert made == [(OTTERS, f"{SITE}/findings/otters")]
    [issue] = _rows(NewsletterIssue)
    assert (issue["slug"], issue["title"], issue["subject"]) == ("otters", OTTERS["title"], OTTERS["title"])
    assert "%%STOP_PAGE%%" in issue["text"] and "%%STOP_PAGE%%" in issue["html"]


def test_an_issue_is_not_sent_before_it_is_started(start, outbox):
    client = start()
    admin = _account("admin")
    _subscribe("ann@example.com")
    r = client.post(f"{API}/admin/newsletter/otters/next", headers=admin)
    assert (r.status_code, r.json()["code"]) == (409, "not_started") and not outbox.issues
    assert _admin(client, admin, "again")["state"] == "not_sent"


def test_a_start_with_nobody_confirmed_keeps_nothing_and_a_later_one_works_as_the_first(start, outbox):
    client = start()
    admin = _account("admin")
    _subscribe("cat@example.com", state="pending")
    for _ in range(2):
        r = client.post(f"{API}/admin/newsletter/otters/start", headers=admin)
        assert (r.status_code, r.json()["code"], r.json()["message"]) == (
            409, "nobody", "Nobody has confirmed yet, so there is nobody to send it to.",
        )
    assert _count(NewsletterIssue) == 0 and _count(NewsletterDelivery) == 0
    assert _admin_get(client, admin)["issues"][0]["state"] == "not_sent"
    _subscribe("ann@example.com")
    line = _admin(client, admin, "start")
    assert (line["state"], line["total"], line["waiting"]) == ("sending", 1, 1)


def test_start_twice_makes_the_deliveries_once(start, outbox):
    client = start()
    admin = _account("admin")
    _subscribe("ann@example.com")
    _subscribe("bob@example.com")
    _subscribe("cat@example.com", state="pending")
    one = _admin(client, admin, "start")
    assert (one["state"], one["total"], one["waiting"], one["sent"]) == ("sending", 2, 2, 0) and one["started_at"]
    _subscribe("dan@example.com")  # asked after it was started: this issue is not theirs
    assert _admin(client, admin, "start") == one
    assert _count(NewsletterIssue) == 1 and _count(NewsletterDelivery) == 2 and not outbox.issues


def test_two_starts_at_the_same_moment_make_one_issue(start, monkeypatch):
    start()
    _subscribe("ann@example.com")
    finding = findings.load()[0]
    issues.start(finding)
    real = Session.get
    # As the second of two sees it: not there yet, though the first is about to commit.

    def not_seen(self: Session, model: Any, key: Any, **how: Any) -> Any:
        return None if model is NewsletterIssue else real(self, model, key, **how)

    monkeypatch.setattr(Session, "get", not_seen)
    issues.start(finding)
    assert _count(NewsletterIssue) == 1 and _count(NewsletterDelivery) == 1


def test_a_batch_sends_each_waiting_delivery_once_with_its_own_links(start, outbox):
    client = start(RAG_NEWSLETTER__BATCH="2", RAG_AUTH__PUBLIC_BASE_URL="https://api.example.org/")
    admin = _account("admin")
    tokens = {f"{name}@example.com": _subscribe(f"{name}@example.com") for name in ("ann", "bob", "cat")}
    _admin(client, admin, "start")

    one = _admin(client, admin, "next")
    assert (one["sent"], one["waiting"], one["done"], one["day_used_up"], one["state"]) == (2, 1, False, False, "sending")
    two = _admin(client, admin, "next")
    assert (two["sent"], two["waiting"], two["done"], two["state"]) == (3, 0, True, "sent")
    assert _admin(client, admin, "next")["done"] is True

    assert sorted(sent.to for sent in outbox.issues) == sorted(tokens)
    for sent in outbox.issues:
        subscriber, token = tokens[sent.to]
        assert f"{SITE}/newsletter/stop?t={token}" in sent.mail.text and f"{SITE}/newsletter/stop?t={token}" in sent.mail.html
        assert "%%" not in sent.mail.text + sent.mail.html and sent.mail.subject == OTTERS["title"]
        assert sent.headers == {
            "List-Unsubscribe": f"<https://api.example.org/api/v1/newsletter/stop?t={token}>",
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        }
        assert sent.what == "An issue"
    assert _admin_get(client, admin)["today"]["sent"] == 3 and _states() == {"sent": 3}


def test_a_batch_claims_and_commits_before_it_sends(start, outbox):
    start(RAG_NEWSLETTER__BATCH="2")
    addresses = [f"{name}@example.com" for name in ("ann", "bob", "cat", "dan")]
    for address in addresses:
        _subscribe(address)
    issues.start(findings.load()[0])
    seen: List[Counter] = []

    def meanwhile(to: str) -> None:
        if not seen:
            seen.append(_states())  # in a transaction of its own: what is committed
            issues.send_batch("otters")  # another request, while this one is sending

    outbox.during = meanwhile
    issues.send_batch("otters")
    assert seen == [Counter(claimed=2, waiting=2)]
    assert sorted(sent.to for sent in outbox.issues) == addresses and _states() == {"sent": 4}


def test_two_batches_at_the_same_moment_never_send_one_delivery_twice(start, outbox, monkeypatch):
    start()
    addresses = [f"{name}@example.com" for name in ("ann", "bob", "cat", "dan")]
    for address in addresses:
        _subscribe(address)
    issues.start(findings.load()[0])
    barrier, real = threading.Barrier(2, timeout=30), issues._waiting

    def picked_by_both(db, slug, n):
        picked = real(db, slug, n)
        barrier.wait()  # both have picked the same rows before either claims one
        return picked

    monkeypatch.setattr(issues, "_waiting", picked_by_both)
    failed: List[BaseException] = []

    def batch() -> None:
        try:
            issues.send_batch("otters")
        except BaseException as exc:  # seen below: a thread's error would pass for success
            failed.append(exc)

    threads = [threading.Thread(target=batch) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=60)
    assert failed == []
    assert sorted(sent.to for sent in outbox.issues) == addresses and _states() == {"sent": 4}
    assert issues.sent_today() == 4  # the one that got nothing gave its share back


def test_who_stopped_after_start_gets_nothing_and_the_day_gets_it_back(start, outbox):
    client = start()
    admin = _account("admin")
    tokens = {f"{name}@example.com": _subscribe(f"{name}@example.com")[1] for name in ("ann", "bob", "cat")}
    _admin(client, admin, "start")
    _stop(client, tokens["ann@example.com"])
    one = _admin(client, admin, "next")
    assert (one["total"], one["sent"], one["failed"], one["waiting"], one["done"]) == (3, 2, 0, 0, True)
    assert sorted(sent.to for sent in outbox.issues) == ["bob@example.com", "cat@example.com"]
    assert _admin_get(client, admin)["today"]["sent"] == 2
    assert _states() == {"sent": 2}


def test_who_stops_while_their_batch_is_under_way_gets_nothing(start, outbox):
    start()
    tokens = {f"{name}@example.com": _subscribe(f"{name}@example.com")[1] for name in ("ann", "bob", "cat")}
    issues.start(findings.load()[0])

    def the_others_stop(to: str) -> None:
        if not outbox.issues:
            for address, token in tokens.items():
                if address != to:
                    subscribers.stop_by_token(token, "link")

    outbox.during = the_others_stop
    assert issues.send_batch("otters") == (True, False)
    assert len(outbox.issues) == 1 and issues.sent_today() == 1
    assert _states() == {"sent": 1} and _count(NewsletterProof) == 2


@pytest.mark.parametrize(
    "refused, sent, failed", [({0}, 4, 1), ({0, 2, 4}, 2, 3), ({1, 2}, 1, 2), ({4}, 4, 1)],
    ids=["one", "every other one", "two in a row", "the last"],
)
def test_a_mail_that_is_not_taken_fails_that_one_alone_until_two_in_a_row_stop_the_batch(start, outbox, refused, sent, failed):
    client = start()
    admin = _account("admin")
    for name in ("ann", "bob", "cat", "dan", "eve"):
        _subscribe(f"{name}@example.com")
    _admin(client, admin, "start")
    outbox.refuses = lambda number: number in refused
    one = _admin(client, admin, "next")
    assert (one["sent"], one["failed"], one["waiting"], one["not_known"]) == (sent, failed, 5 - sent - failed, 0)
    assert len(outbox.issues) == sent + failed and len({each.to for each in outbox.issues}) == sent + failed
    assert _admin_get(client, admin)["today"]["sent"] == sent + failed  # the day has the rest back


def test_a_mail_server_that_takes_nothing_stops_a_batch_after_two_and_puts_the_rest_back(start, outbox):
    client = start()
    admin = _account("admin")
    for name in ("ann", "bob", "cat", "dan"):
        _subscribe(f"{name}@example.com")
    _admin(client, admin, "start")
    outbox.works = False
    one = _admin(client, admin, "next")
    assert (one["sent"], one["failed"], one["waiting"], one["not_known"], one["done"]) == (0, 2, 2, 0, False)
    assert len(outbox.issues) == 2 and _states() == {"failed": 2, "waiting": 2}
    assert _admin_get(client, admin)["today"]["sent"] == 2  # those that were tried

    outbox.works = True
    again = _admin(client, admin, "again")
    assert (again["failed"], again["waiting"], again["state"]) == (0, 4, "sending")
    done = _admin(client, admin, "next")
    assert (done["sent"], done["failed"], done["done"]) == (4, 0, True)


def test_again_puts_back_what_failed_and_what_was_claimed_long_ago_and_nothing_else(start):
    client = start()
    admin = _account("admin")
    ids = [_subscribe(f"{name}@example.com")[0] for name in ("ann", "bob", "cat", "dan", "eve")]
    _admin(client, admin, "start")
    now = datetime.now(timezone.utc)
    became = dict(zip(ids, (("sent", now), ("failed", now), ("claimed", now - timedelta(minutes=16)),
                            ("claimed", now - timedelta(minutes=14)), ("waiting", now))))
    with session_scope() as db:
        for one, (state, at) in became.items():
            db.execute(update(NewsletterDelivery).where(NewsletterDelivery.subscriber_id == one).values(state=state, at=at))
        db.execute(update(NewsletterIssue).values(sent=1, failed=1))
    line = _admin(client, admin, "again")
    assert (line["sent"], line["failed"], line["waiting"], line["not_known"]) == (1, 0, 3, 1)
    after = {row["subscriber_id"]: row["state"] for row in _rows(NewsletterDelivery)}
    assert [after[one] for one in ids] == ["sent", "waiting", "waiting", "claimed", "waiting"]


def test_a_batch_never_sends_more_than_the_day_has_left(start, outbox):
    client = start(RAG_NEWSLETTER__MAILS_A_DAY="3")
    admin = _account("admin")
    for name in ("ann", "bob", "cat", "dan", "eve"):
        _subscribe(f"{name}@example.com")
    _admin(client, admin, "start")
    one = _admin(client, admin, "next")
    assert (one["sent"], one["waiting"], one["done"], one["day_used_up"]) == (3, 2, False, True)
    two = _admin(client, admin, "next")
    assert (two["sent"], two["waiting"], two["day_used_up"]) == (3, 2, True)
    assert len(outbox.issues) == 3 and _admin_get(client, admin)["today"] == {"sent": 3, "allowed": 3}

    r = client.post(f"{API}/admin/newsletter/otters/test", headers=admin)
    assert (r.status_code, r.json()["code"], r.json()["message"]) == (
        429, "day_used_up", "The issue mails of today are used up. Try again tomorrow.",
    )
    assert int(r.headers["Retry-After"]) > 0 and len(outbox.issues) == 3


def test_a_batch_takes_no_more_than_is_left_of_the_day_and_gives_back_what_it_did_not_try(start, outbox):
    client = start(RAG_NEWSLETTER__MAILS_A_DAY="6", RAG_NEWSLETTER__BATCH="10")
    admin = _account("admin")
    for name in ("ann", "bob", "cat", "dan", "eve"):
        _subscribe(f"{name}@example.com")
    for _ in range(2):
        _admin(client, admin, "test")
    _admin(client, admin, "start")
    outbox.works = False
    one = _admin(client, admin, "next")  # five wait, four are left of the day: four are claimed, two tried
    assert (one["failed"], one["waiting"], one["day_used_up"]) == (2, 3, False)
    assert _admin_get(client, admin)["today"]["sent"] == 4  # two to try it, two that were tried: two are left
    outbox.works = True
    two = _admin(client, admin, "next")
    assert (two["sent"], two["waiting"], two["day_used_up"]) == (2, 1, True)


def test_a_test_goes_to_the_admins_own_address_is_counted_and_changes_nothing(start, outbox, tmp_path):
    client = start()
    admin = _account("admin")
    _subscribe("ann@example.com")
    assert _admin(client, admin, "test") == {"sent": True}
    [sent] = outbox.issues
    assert (sent.to, sent.what, sent.mail.subject) == ("admin@example.com", "A test of an issue", OTTERS["title"])
    token = _token(sent.headers["List-Unsubscribe"].strip("<>"))
    assert f"?t={token}" in sent.mail.text and "%%" not in sent.mail.text
    assert _stop(client, token).status_code == 200 and _count(NewsletterSubscriber) == 1  # it stops nothing
    assert _admin_get(client, admin)["today"]["sent"] == 1
    assert _count(NewsletterIssue) == 0 and _count(NewsletterDelivery) == 0

    _admin(client, admin, "start")  # from then on the test is of what was kept
    findings.FILE.write_text(json.dumps([{**OTTERS, "title": "Another title"}]), encoding="utf-8")
    findings._read.cache_clear()
    _admin(client, admin, "test")
    assert outbox.issues[-1].mail.subject == OTTERS["title"]

    outbox.works = False
    r = client.post(f"{API}/admin/newsletter/otters/test", headers=admin)
    assert (r.status_code, r.json()["code"]) == (503, "mail_server")
    assert _admin_get(client, admin)["today"]["sent"] == 2  # the one that did not go is given back


# --------------------------------------------------------------------------- #
# A test to another address of the admin's
# --------------------------------------------------------------------------- #


def _try(client: TestClient, admin: Headers, to: Any = None, slug: str = "otters"):
    """The test mail of a finding: to the admin, or ``to`` the address given."""
    return client.post(f"{API}/admin/newsletter/{slug}/test", headers=admin, json=None if to is None else {"email": to})


def _counted() -> Dict[str, int]:
    """How often each rule or running total has been counted, under its name."""
    return {row["key"].split(":")[0]: row["count"] for row in _rows(RateLimit)}


def test_a_test_with_an_address_gets_the_same_mail_there_and_the_admins_own_address_gets_none(start, outbox):
    client = start()
    admin = _account("admin")
    _subscribe("ann@example.com")
    assert _try(client, admin).status_code == 200
    r = _try(client, admin, "  Sam.Reader@EXAMPLE.com \t")
    assert (r.status_code, r.json()) == (200, {"sent": True})

    mine, there = outbox.issues
    assert (mine.to, there.to) == ("admin@example.com", "sam.reader@example.com")  # stored as the site stores any
    tokens = [_token(one.headers["List-Unsubscribe"].strip("<>")) for one in outbox.issues]
    blank = [
        (one.what, one.mail.subject, one.mail.text.replace(token, ""), one.mail.html.replace(token, ""), sorted(one.headers))
        for one, token in zip(outbox.issues, tokens)
    ]
    assert blank[0] == blank[1] and len(set(tokens)) == 2
    assert _stop(client, tokens[1]).status_code == 200 and _count(NewsletterSubscriber) == 1  # its links stop nobody
    assert _admin_get(client, admin)["today"]["sent"] == 2
    assert _count(NewsletterIssue) == 0 and _count(NewsletterDelivery) == 0


@pytest.mark.parametrize("sent", [
    {},
    {"content": b""},
    {"content": b"", "headers": {"Content-Type": "application/json"}},
    {"json": {}},
    {"json": {"email": None}},
    {"content": b"null", "headers": {"Content-Type": "application/json"}},
], ids=["no body", "an empty body", "an empty body said to be JSON", "an empty object", "email is null", "null"])
def test_without_an_address_the_test_goes_to_the_admin_as_before(start, outbox, sent):
    client = start(RAG_LIMITS__ENABLED="true")
    headers = {**_account("admin"), **sent.get("headers", {})}
    r = client.post(f"{API}/admin/newsletter/otters/test", **{**sent, "headers": headers})
    assert (r.status_code, [one.to for one in outbox.issues]) == (200, ["admin@example.com"])
    assert _counted() == {"newsletter_mails": 1}  # not counted among the tests to other addresses


@pytest.mark.parametrize("sent", [
    "", "   ", "sam", "sam@", "@example.com", "sam@example", "sam@@example.com", "sam\x00@example.com",
    "a@example.com,b@example.com", "a@example.com b@example.com", "a@example.com\r\nBcc: b@example.com",
    "A <a@example.com>, B <b@example.com>", "x" * 330 + "@example.com", "x" * 5000, 5, True, ["a@example.com"], {"to": "a"},
])
def test_what_is_no_address_or_too_long_is_refused_and_nothing_is_sent_or_counted(start, outbox, sent):
    client = start(RAG_LIMITS__ENABLED="true")
    r = _try(client, _account("admin"), sent)
    assert (r.status_code, r.json()["code"]) == (422, "validation_error"), r.text
    assert outbox.issues == [] and _rows(RateLimit) == []
    if isinstance(sent, str) and "@" in sent:
        assert sent not in r.text and "example.com" not in r.text  # what was typed is not said back


@pytest.mark.parametrize("query", ["email=sam@example.com", "to=sam@example.com", "email=", "to"])
@pytest.mark.parametrize("body", [None, {"email": "sam@example.com"}], ids=["alone", "with a body"])
def test_an_address_in_the_url_is_refused_and_nothing_is_sent_or_counted(start, outbox, query, body):
    client = start(RAG_LIMITS__ENABLED="true")
    r = client.post(f"{API}/admin/newsletter/otters/test?{query}", headers=_account("admin"), json=body)
    assert (r.status_code, r.json()["code"]) == (422, "validation_error")
    assert r.json()["message"] == "Send the email address in the body of the request, not in its URL."
    assert outbox.issues == [] and _rows(RateLimit) == []


def test_the_eleventh_test_to_another_address_in_a_day_is_refused_and_those_to_the_admin_are_not_held(
    start, outbox, monkeypatch,
):
    monkeypatch.setattr(ratelimit, "_now", lambda: NOON)
    client = start(RAG_LIMITS__ENABLED="true")
    admin = _account("admin")
    for n in range(10):
        assert _try(client, admin, f"reader{n}@example.com").status_code == 200, n
    r = _try(client, admin, "reader10@example.com")
    assert (r.status_code, r.json()["code"], r.json()["message"]) == (
        429, "test_cap", "Too many tests to other addresses today. Try again tomorrow.",
    )
    assert int(r.headers["Retry-After"]) == 86400 - NOON % 86400
    assert len(outbox.issues) == 10 and _count(SiteError) == 0  # a limit that was reached is no failure of the site
    assert _counted() == {"newsletter_mails": 10, "newsletter_test_elsewhere_per_day": 10}  # the refused one uses up nothing

    assert _try(client, admin).status_code == 200
    assert _try(client, admin, " ADMIN@example.com ").status_code == 200  # their own, however it is typed
    assert _counted() == {"newsletter_mails": 12, "newsletter_test_elsewhere_per_day": 10}
    monkeypatch.setattr(ratelimit, "_now", lambda: NOON + 86400)
    assert _try(client, admin, "reader10@example.com").status_code == 200


def test_a_test_to_another_address_that_the_mail_server_does_not_take_gives_both_counts_back(start, outbox, monkeypatch):
    monkeypatch.setattr(ratelimit, "_now", lambda: NOON)
    client = start(RAG_LIMITS__ENABLED="true", RAG_LIMITS__NEWSLETTER_TEST_ELSEWHERE_PER_DAY="[1, 86400]")
    admin = _account("admin")
    outbox.works = False
    for _ in range(3):  # each would be the only one of the day, had the one before kept its count
        assert _try(client, admin, "sam@example.com").status_code == 503
    assert _counted() == {"newsletter_mails": 0, "newsletter_test_elsewhere_per_day": 0}
    outbox.works = True
    assert _try(client, admin, "sam@example.com").status_code == 200
    assert _try(client, admin, "sam@example.com").json()["code"] == "test_cap"
    assert _counted() == {"newsletter_mails": 1, "newsletter_test_elsewhere_per_day": 1}


def test_a_test_that_the_days_mails_do_not_allow_uses_up_none_of_those_to_other_addresses(start, outbox, monkeypatch):
    monkeypatch.setattr(ratelimit, "_now", lambda: NOON)
    client = start(RAG_LIMITS__ENABLED="true", RAG_NEWSLETTER__MAILS_A_DAY="1")
    admin = _account("admin")
    assert _try(client, admin).status_code == 200
    r = _try(client, admin, "sam@example.com")
    assert (r.status_code, r.json()["code"]) == (429, "day_used_up")
    assert _counted() == {"newsletter_mails": 1, "newsletter_test_elsewhere_per_day": 0}


def test_another_address_is_in_no_log_record_no_row_and_no_answer_also_when_the_mail_server_or_the_route_fails(
    start, mail, caplog, capfd, monkeypatch,  # noqa: F811
):
    server = mail(refuses=("refused.zebrafinch@example.com",))  # what it says of it, Python quotes in the error
    client = start(RAG_AUTH__SMTP_HOST="localhost", RAG_LIMITS__ENABLED="true")
    admin = _account("admin")
    caplog.set_level(logging.DEBUG)
    caplog.clear()
    answers: List[Any] = []

    def status(to: Any, query: str = "") -> int:
        url = f"{API}/admin/newsletter/otters/test{query}"
        answers.append(client.post(url, headers=admin, json=None if to is None else {"email": to}))
        return answers[-1].status_code

    assert status("zebrafinch@example.com") == 200
    assert "<zebrafinch@example.com>" in server.messages[-1]["to"][0]  # it did go there
    assert status("refused.zebrafinch@example.com") == 503
    assert status("zebrafinch@") == 422
    assert status(["zebrafinch@example.com"]) == 422
    assert status(None, "?email=zebrafinch@example.com") == 422
    get_settings().limits.newsletter_test_elsewhere_per_day = Limit(1, 86400)
    assert status("zebrafinch@example.com") == 429
    get_settings().limits.newsletter_test_elsewhere_per_day = Limit(100, 86400)
    server.close()  # from here on the mail server is away
    assert status("zebrafinch@example.com") == 503

    said = "could not send to zebrafinch@example.com"  # not in the line that raises

    def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError(said)

    for module, function in (
        (admin_newsletter, "normalize_email"), (ratelimit, "enforce"), (subscribers, "new_token"), (issues, "_headers"),
        (emails, "many"),
    ):
        with monkeypatch.context() as patch:
            patch.setattr(module, function, broken)
            assert status("zebrafinch@example.com") == 500, function
    # Only the one that went stays counted, of the day's mails and of those to other addresses.
    assert _counted() == {"newsletter_mails": 1, "newsletter_test_elsewhere_per_day": 1}

    logged = [  # httpx is the test's own side of the call, not the server's
        f"{record.getMessage()} {record.exc_text or ''} {record.args!r}"
        for record in caplog.records if not record.name.startswith("httpx")
    ]
    assert any("A test of an issue was sent" in line for line in logged) and any("RuntimeError" in line for line in logged)
    assert any("could not be sent (SMTPRecipientsRefused)" in line for line in logged)
    assert [line for line in logged if "zebrafinch" in line.lower()] == []
    printed = capfd.readouterr()
    assert "zebrafinch" not in (printed.out + printed.err).lower()
    with session_scope() as db:
        rows = str([tuple(row) for table in Base.metadata.sorted_tables for row in db.execute(select(table))])
    assert "mail_server" in rows and "RuntimeError" in rows  # the failures were kept for the admin
    assert "zebrafinch" not in rows.lower()
    assert [r.text for r in answers if "zebrafinch" in f"{r.text} {r.headers}".lower()] == []


def test_a_member_and_a_stranger_are_turned_away_with_an_address_as_without_one(start, outbox):
    client = start()
    _account("admin")
    ann = _account("ann")
    for who, status, code in (({}, 401, "unauthorized"), (ann, 403, "forbidden")):
        for query in ("", "?email=sam@example.com"):
            for body in (None, {"email": "sam@example.com"}, {"email": "no address"}, {"email": 5}):
                r = client.post(f"{API}/admin/newsletter/otters/test{query}", headers=who, json=body)
                assert (r.status_code, r.json()["code"]) == (status, code), (query, body)
    assert outbox.issues == []


def test_a_finding_that_left_the_file_is_still_sent_as_it_was_kept(start, outbox):
    client = start()
    admin = _account("admin")
    _subscribe("ann@example.com")
    _admin(client, admin, "start")
    findings.FILE.write_text(json.dumps([HERONS]), encoding="utf-8")
    findings._read.cache_clear()
    assert client.post(f"{API}/admin/newsletter/otters/start", headers=admin).status_code == 404
    done = _admin(client, admin, "next")
    assert (done["done"], done["title"], done["date"]) == (True, OTTERS["title"], "")
    assert [one["slug"] for one in _admin_get(client, admin)["issues"]] == ["herons"]


def test_the_findings_are_read_from_their_file_and_none_are_there_without_it(tmp_path, caplog):
    file = tmp_path / "other.json"
    file.write_text(json.dumps([HERONS, OTTERS]), encoding="utf-8")
    read = findings.load(file)
    assert [(one.slug, one.title, one.date) for one in read] == [
        ("herons", HERONS["title"], HERONS["date"]), ("otters", OTTERS["title"], OTTERS["date"]),
    ]
    assert read[0].as_written == HERONS
    assert findings.load(tmp_path / "none.json") == ()
    assert "no list of findings" in caplog.text


# --------------------------------------------------------------------------- #
# The mail as sent, and what is written down
# --------------------------------------------------------------------------- #


def _text_of(raw: str) -> str:
    """The plain part of a message as it arrived."""
    body = message_from_string(raw, policy=policy.default).get_body(preferencelist=("plain",))
    assert body is not None
    return body.get_content()


@pytest.mark.parametrize("own", [None, "Findings of a Site <findings@mail.example.org>"], ids=["no sender of its own", "a sender of its own"])
def test_an_issue_and_its_test_come_from_the_newsletters_own_sender_where_it_has_one(start, mail, own):  # noqa: F811
    """A finding is not to arrive from the address of the codes and links."""
    server = mail()
    client = start(**{"RAG_AUTH__SMTP_HOST": "localhost"}, **({"RAG_NEWSLETTER__SENDER": own} if own else {}))
    admin = _account("admin")
    _subscribe("ann@example.com")
    _admin(client, admin, "test")
    _admin(client, admin, "start")
    assert _admin(client, admin, "next")["sent"] == 1

    assert len(server.messages) == 2  # the test to the admin, and the issue
    for message in server.messages:
        said = message_from_string(message["text"])["From"]
        envelope = message["from"].partition(":")[2]
        if own:
            assert said == own and envelope.startswith("<findings@mail.example.org>")
        else:
            assert "findings@" not in said and "findings@" not in envelope


@pytest.mark.parametrize("name", [None, "X-Once-Key"], ids=["no key asked for", "a key asked for"])
def test_the_unsubscribe_headers_of_an_issue_are_whole_lines_in_the_mail_as_sent(start, mail, name):  # noqa: F811
    server = mail()
    host = "https://" + ".".join(["a-long-part-of-a-host-name"] * 6) + ".example.org"
    env = {"RAG_AUTH__SMTP_HOST": "localhost", "RAG_AUTH__PUBLIC_BASE_URL": host}
    client = start(**env, **({"RAG_NEWSLETTER__IDEMPOTENCY_HEADER": name} if name else {}))
    admin = _account("admin")
    subscriber, token = _subscribe("ann@example.com")
    _admin(client, admin, "start")
    assert _admin(client, admin, "next")["sent"] == 1

    [message] = server.messages
    head = message["text"].split("\r\n\r\n", 1)[0].split("\r\n")
    line = f"List-Unsubscribe: <{host}/api/v1/newsletter/stop?t={token}>"
    assert len(line) > 200 and line in head
    assert "List-Unsubscribe-Post: List-Unsubscribe=One-Click" in head
    assert "=?" not in "".join(head)  # no encoded words, which mail programs cannot use
    once = [f"X-Once-Key: newsletter/otters/{subscriber}"] if name else []
    assert [one for one in head if one.startswith("X-Once-Key")] == once
    assert f"{SITE}/newsletter/stop?t={token}" in _text_of(message["text"])


ADDRESS = "quilla.marrowgate@example.com"


def test_no_address_token_or_link_gets_into_a_log_or_the_failures_table(start, mail, caplog, monkeypatch):  # noqa: F811
    server = mail()
    # A confirming mail may take what is left of the floor, here really sent: the 0.3 s of the other tests is not always enough.
    client = start(RAG_AUTH__SMTP_HOST="localhost", RAG_AUTH__RESET_FLOOR_SECONDS="2")
    admin = _account("admin")
    caplog.set_level(logging.DEBUG)
    caplog.clear()

    assert _ask(client, ADDRESS).status_code == 202
    link = re.search(r"/newsletter/confirm\?t=([A-Za-z0-9_-]{43})", _text_of(server.messages[-1]["text"]))
    assert link is not None
    token = link[1]
    assert _confirm(client, token).status_code == 200
    assert _admin(client, admin, "start")["total"] == 1
    assert _admin(client, admin, "test") == {"sent": True}
    assert _admin(client, admin, "next")["sent"] == 1
    [row] = _rows(NewsletterSubscriber)
    stop = row["stop_token"]
    assert client.post(f"{API}/newsletter/stop?t={stop}", data={"List-Unsubscribe": "One-Click"}).status_code == 200

    server.close()  # from here on the mail server is away
    assert _ask(client, "other." + ADDRESS).status_code == 503
    assert client.post(f"{API}/admin/newsletter/herons/test", headers=admin).status_code == 503

    said = f"could not handle {ADDRESS} {token} {stop} {SITE}/newsletter/stop?t={stop}"  # not in the line that raises

    def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError(said)

    _subscribe(ADDRESS)
    _admin(client, admin, "start", "herons")
    for module, function, call in (
        (subscribers, "_ask", lambda: _ask(client, ADDRESS)),
        (subscribers, "token_digest", lambda: _confirm(client, token)),
        (stopping, "stop", lambda: client.post(f"{API}/newsletter/stop?t={stop}")),
        (issues, "_still_wants", lambda: client.post(f"{API}/admin/newsletter/herons/next", headers=admin)),
    ):
        with monkeypatch.context() as patch:
            patch.setattr(module, function, broken)
            r = call()
            assert r.status_code == 500 and "marrowgate" not in r.text.lower(), function
    assert _states("herons") == {"waiting": 1}  # a batch that broke claims nothing for good

    logged = [  # httpx is the test's own side of the call, not the server's
        f"{record.getMessage()} {record.exc_text or ''} {record.args!r}"
        for record in caplog.records if not record.name.startswith("httpx")
    ]
    assert any("/api/v1/newsletter/stop" in line for line in logged) and any("RuntimeError" in line for line in logged)
    assert any("could not be sent" in line for line in logged)
    secrets = ("marrowgate", token, stop, "/newsletter/confirm?t=", "/newsletter/stop?t=")
    assert [(one, line) for line in logged for one in secrets if one.lower() in line.lower()] == []
    with session_scope() as db:
        columns = SiteError.__table__.columns
        kept = [{column.name: getattr(row, column.key) for column in columns} for row in db.scalars(select(SiteError))]
    assert kept and not any(one.lower() in str(kept).lower() for one in secrets)


def test_how_long_a_record_is_kept_and_a_sign_up_waits_are_settings(start):
    client = start(RAG_NEWSLETTER__PROOF_DAYS="30", RAG_NEWSLETTER__UNCONFIRMED_DAYS="2")
    _, token = _subscribe("ann@example.com")
    _stop(client, token)
    [proof] = _rows(NewsletterProof)
    assert proof["delete_after"] - proof["stopped_at"] == timedelta(days=30)
    _subscribe("bob@example.com", state="pending", asked=datetime.now(timezone.utc) - timedelta(days=3))
    with session_scope() as db:
        sweeps.forget_old(db)
    assert _rows(NewsletterSubscriber) == [] and _count(NewsletterProof) == 1
