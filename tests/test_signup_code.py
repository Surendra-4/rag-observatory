"""Confirming the address someone signs up with, by a code sent to it.

No account exists until the code is typed in the browser that signed up. The
mail itself is tested in ``test_reset_mail.py``, the limits in
``test_ratelimit.py``. Postgres too with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Callable, Dict, Iterator, List, Optional, Tuple

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from src.api.app import create_app
from src.auth import service, signups
from src.config import reset_settings_cache
from src.db.models import PendingSignup, User
from src.db.session import reset_engine, session_scope

API = "/api/v1/auth"
# Made-up words, put together here so no scanner takes one for a real secret.
MINE = "-".join(["made", "up", "word"])
THEIRS = "-".join(["some", "other", "word"])
ANN = "ann@example.com"

Mails = List[Tuple[str, str]]
Start = Callable[..., TestClient]


@pytest.fixture
def mails(monkeypatch) -> Mails:
    """Every code sent, with the address it went to."""
    sent: Mails = []

    def send(email: str, code: str, *, minutes: int, deadline: float) -> bool:
        assert minutes == signups.CODE_MINUTES and 0 < deadline - time.monotonic() <= 20
        sent.append((email, code))
        return True

    monkeypatch.setattr("src.api.routes.auth.send_signup_code", send)
    return sent


@pytest.fixture(autouse=True)
def told(monkeypatch) -> List[str]:
    """The addresses that were told by mail that they have an account."""
    addresses: List[str] = []
    monkeypatch.setattr("src.api.routes.auth.send_account_exists", lambda email, *, deadline: addresses.append(email) or True)
    return addresses


@pytest.fixture(autouse=True)
def welcomed(monkeypatch) -> List[str]:
    """The addresses that were welcomed by mail once their account was made (``test_mailing.py`` holds that mail)."""
    addresses: List[str] = []
    monkeypatch.setattr("src.api.routes.auth.send_welcome", lambda email, *, deadline: addresses.append(email) or True)
    return addresses


@pytest.fixture
def start(temp_dir, monkeypatch, database_url, mails) -> Iterator[Start]:
    """Start a server people sign in to, with a mail server set up; ``env`` on top."""
    clients: List[TestClient] = []

    def _start(**env: str) -> TestClient:
        for name, value in {
            "DATABASE_URL": database_url,
            "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_AUTH__SMTP_HOST": "mail.example.com",
            "RAG_APP__PROJECT_ROOT": str(temp_dir),
            "RAG_LIMITS__ENABLED": "false",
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


def _sign_up(c: TestClient, email: str = ANN, word: str = MINE, name: Optional[str] = "Ann"):
    return c.post(f"{API}/signup", json={"email": email, "password": word, "name": name})


def _waiting(c: TestClient, email: str = ANN, word: str = MINE) -> str:
    r = _sign_up(c, email, word)
    assert r.status_code == 202, r.text
    return r.json()["signup_id"]


def _confirm(c: TestClient, signup_id: str, code: str):
    return c.post(f"{API}/signup/confirm", json={"signup_id": signup_id, "code": code})


def _sign_in(c: TestClient, email: str = ANN, word: str = MINE):
    return c.post(f"{API}/login", json={"email": email, "password": word})


def _other_than(code: str) -> str:
    return f"{(int(code) + 1) % 10 ** signups.CODE_DIGITS:0{signups.CODE_DIGITS}d}"


def _count(model) -> int:
    with session_scope() as db:
        return db.scalar(select(func.count()).select_from(model)) or 0


# --------------------------------------------------------------------------- #
# The two steps
# --------------------------------------------------------------------------- #


def test_the_code_makes_the_account_and_nothing_does_before_it(start, mails, welcomed):
    c = start()
    assert c.get(f"{API}/providers").json()["confirm_email"] is True
    r = _sign_up(c, " Ann@Example.com ")
    assert r.status_code == 202, r.text
    assert set(r.json()) == {"signup_id", "email", "expires_in", "request_id"}
    assert (r.json()["email"], r.json()["expires_in"]) == (ANN, 3600)
    [(to, code)] = mails
    assert to == ANN and len(code) == 8 and code.isdigit() and code not in r.text
    assert (_count(User), _count(PendingSignup)) == (0, 1)
    assert welcomed == []

    done = _confirm(c, r.json()["signup_id"], code)
    assert done.status_code == 201, done.text
    assert welcomed == [ANN]
    me = c.get(f"{API}/me", headers={"Authorization": f"Bearer {done.json()['access_token']}"}).json()["user"]
    assert (me["email"], me["name"], me["email_verified"], me["has_password"]) == (ANN, "Ann", True, True)
    assert (_count(User), _count(PendingSignup)) == (1, 0)
    assert _sign_in(c).status_code == 200


@pytest.mark.parametrize("env", [
    {"RAG_AUTH__SMTP_HOST": ""},  # no way to send a code
    {"RAG_AUTH__REQUIRED": "false"},  # one trusted person
])
def test_elsewhere_signing_up_makes_the_account_at_once_as_before(start, mails, env):
    c = start(**env)
    assert c.get(f"{API}/providers").json()["confirm_email"] is False
    r = _sign_up(c)
    assert r.status_code == 201, r.text
    assert r.json()["user"]["email_verified"] is False and r.json()["access_token"]
    assert mails == [] and _count(PendingSignup) == 0


def test_a_name_left_out_is_taken_from_the_address(start, mails):
    c = start()
    signup_id = _sign_up(c, name=None).json()["signup_id"]
    assert _confirm(c, signup_id, mails[0][1]).json()["user"]["name"] == "ann"


def test_the_first_confirmed_account_is_the_admin_not_the_first_to_sign_up(start, mails):
    c = start()
    stranger = _waiting(c, "stranger@example.com", THEIRS)
    owner = _waiting(c)
    assert _confirm(c, owner, mails[1][1]).json()["user"]["is_admin"] is True
    assert _confirm(c, stranger, mails[0][1]).json()["user"]["is_admin"] is False


@pytest.mark.parametrize("typed", [
    lambda code: f" {code[:4]} {code[4:]}\n",
    lambda code: f"{code[:4]}-{code[4:]}",
    lambda code: code.translate({ord(str(n)): 0x0660 + n for n in range(10)}),  # an Arabic keyboard's digits
])
def test_the_code_may_be_typed_with_spaces_or_other_digits(start, mails, typed):
    c = start()
    signup_id = _waiting(c)
    assert _confirm(c, signup_id, typed(mails[0][1])).status_code == 201


# --------------------------------------------------------------------------- #
# Who can finish it
# --------------------------------------------------------------------------- #


def test_five_tries_and_no_more(start, mails):
    c = start()
    signup_id = _waiting(c)
    code = mails[0][1]
    for left in ("4 tries", "3 tries", "2 tries", "1 try"):
        r = _confirm(c, signup_id, _other_than(code))
        assert (r.status_code, r.json()["code"]) == (400, "wrong_code")
        assert r.json()["message"] == f"That is not the code we sent. You have {left} left."
    last = _confirm(c, signup_id, _other_than(code))
    assert (last.status_code, last.json()["code"]) == (400, "code_over")
    assert "no tries left" in last.json()["message"]
    right = _confirm(c, signup_id, code)  # too late, and told so without saying it was right
    assert (right.status_code, right.json()["code"]) == (400, "code_over")
    assert right.json()["message"].startswith("This code can't be used any more.")
    assert _count(User) == 0


def test_the_last_try_can_be_the_right_one(start, mails):
    c = start()
    signup_id = _waiting(c)
    for _ in range(4):
        _confirm(c, signup_id, _other_than(mails[0][1]))
    assert _confirm(c, signup_id, mails[0][1]).status_code == 201


def test_a_code_with_a_digit_missing_costs_no_try(start, mails):
    c = start()
    signup_id = _waiting(c)
    for typed in ("1234567", "123456789", "abcdefgh"):
        r = _confirm(c, signup_id, typed)
        assert (r.status_code, r.json()["code"], r.json()["message"]) == (422, "code_format", "The code has 8 digits.")
    with session_scope() as db:
        assert db.scalar(select(PendingSignup.tries)) == 0


def test_tries_sent_at_once_are_still_only_five(start, mails):
    c = start()
    signup_id = _waiting(c)
    wrong, answers, together = _other_than(mails[0][1]), [], threading.Barrier(12)

    def guess() -> None:
        together.wait()
        try:
            with session_scope() as db:
                signups.confirm(db, signup_id=signup_id, code=wrong)
        except service.AuthError as exc:
            answers.append(exc.message.partition(".")[0])

    threads = [threading.Thread(target=guess) for _ in range(12)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    compared = [a for a in answers if a.startswith("That is not the code we sent")]
    assert (len(answers), len(compared)) == (12, 5)


def test_the_code_works_only_in_the_browser_that_signed_up(start, mails):
    """Two people sign up with one address. Each has a code of their own, and
    only the one who reads the mail can finish either."""
    c = start()
    ann, stranger = _waiting(c), _waiting(c, word=THEIRS)
    ann_code, stranger_code = (code for _, code in mails)
    assert _confirm(c, stranger, ann_code).status_code == 400
    assert _confirm(c, "not-a-sign-up-anyone-made", ann_code).json()["code"] == "code_over"

    assert _confirm(c, ann, ann_code).status_code == 201
    # The stranger's went with it, code and all.
    late = _confirm(c, stranger, stranger_code)
    assert (late.status_code, late.json()["code"]) == (400, "code_over")
    assert _sign_in(c).status_code == 200 and _sign_in(c, word=THEIRS).status_code == 401
    assert (_count(User), _count(PendingSignup)) == (1, 0)


def test_a_code_works_once(start, mails):
    c = start()
    signup_id = _waiting(c)
    assert _confirm(c, signup_id, mails[0][1]).status_code == 201
    again = _confirm(c, signup_id, mails[0][1])
    assert (again.status_code, again.json()["code"]) == (400, "code_over")
    assert "If you confirmed your email already, sign in." in again.json()["message"]
    assert _count(User) == 1


def test_a_code_runs_out_and_what_was_typed_goes(start, mails, monkeypatch):
    c = start()
    signup_id = _waiting(c)
    later = time.time() + signups.CODE_MINUTES * 60 + 1
    monkeypatch.setattr(signups.time, "time", lambda: later)
    assert _confirm(c, signup_id, mails[0][1]).json()["code"] == "code_over"
    assert _count(PendingSignup) == 1
    _waiting(c, "bob@example.com")
    with session_scope() as db:
        assert db.scalars(select(PendingSignup.email)).all() == ["bob@example.com"]


def test_sign_ups_that_ran_out_go_when_the_server_starts_too(start, mails, monkeypatch):
    _waiting(start())
    later = time.time() + signups.CODE_MINUTES * 60 + 1
    monkeypatch.setattr(signups.time, "time", lambda: later)
    start()
    assert _count(PendingSignup) == 0


# --------------------------------------------------------------------------- #
# Meanwhile
# --------------------------------------------------------------------------- #


def test_signing_in_before_confirming_says_what_is_missing(start, mails):
    c = start()
    _waiting(c)
    r = _sign_in(c)
    assert (r.status_code, r.json()["code"]) == (403, "unconfirmed")
    assert r.json()["message"] == (
        "You haven't finished signing up yet. Read the email we sent you, or sign up again to get a new one."
    )
    # Only to whoever knows the password: anyone else learns nothing.
    assert (_sign_in(c, word=THEIRS).status_code, _sign_in(c, "bob@example.com").status_code) == (401, 401)


def test_a_wrong_password_takes_as_many_checks_whatever_is_there(start, mails, monkeypatch):
    c = start()
    _confirm(c, _waiting(c), mails[0][1])
    _waiting(c, "bob@example.com")
    checks: List[str] = []
    real = service.verify_password
    monkeypatch.setattr(service, "verify_password", lambda word, kept: checks.append(kept) or real(word, kept))
    for email in (ANN, "bob@example.com", "nobody@example.com"):
        checks.clear()
        assert _sign_in(c, email, THEIRS).status_code == 401
        assert len(checks) == 2, email


def _plain(r):
    """An answer without what is made up anew each time, or says who asked."""
    body = {key: value for key, value in r.json().items() if key not in ("request_id", "signup_id", "email")}
    return r.status_code, sorted(r.json()), body


def test_signing_up_does_not_tell_whether_the_address_has_an_account(start, mails, told, monkeypatch):
    monkeypatch.setattr("src.api.ratelimit._now", lambda: 1_800_000_000)  # a refusal says how many seconds are left
    c = start(RAG_LIMITS__ENABLED="true", RAG_LIMITS__SIGN_UP_CODE_PER_ADDRESS_AND_CALLER="[2, 3600]")
    with session_scope() as db:  # a while ago, so that no code of this hour is used up
        service.create_local_user(db, email="owner@example.com", password=MINE)
    seen = []
    for email in ("OWNER@example.com", "nobody@example.com"):
        first = _sign_up(c, email, THEIRS)
        assert len(first.json()["signup_id"]) == 43 and first.json()["email"] == email.lower()
        answers = [first, _sign_in(c, email, THEIRS), _sign_in(c, email, "-".join([THEIRS, "not"]))]
        answers += [_confirm(c, first.json()["signup_id"], f"{n:08d}") for n in range(6)]  # until there are no tries left
        answers += [_sign_up(c, email, THEIRS) for _ in range(2)]  # and until there are no codes left
        seen.append([_plain(r) for r in answers])
    assert seen[0] == seen[1]
    assert [status for status, _, _ in seen[0]] == [202, 403, 401] + [400] * 6 + [202, 429]
    # Only whoever reads the mail of that address learns more, and no code went there.
    assert told == ["owner@example.com"] * 2
    assert [to for to, _ in mails] == ["nobody@example.com"] * 2
    assert _sign_in(c, "owner@example.com").status_code == 200 and _count(User) == 1


def test_a_mail_that_cannot_be_sent_does_not_tell_it_either(start, mails, monkeypatch):
    c = start()
    _confirm(c, _waiting(c, "owner@example.com"), mails[0][1])
    monkeypatch.setattr("src.api.routes.auth.send_signup_code", lambda email, code, **how: False)
    monkeypatch.setattr("src.api.routes.auth.send_account_exists", lambda email, **how: False)
    known, unknown = (_plain(_sign_up(c, email)) for email in ("owner@example.com", "nobody@example.com"))
    assert known == unknown and known[0] == 503
    assert _count(PendingSignup) == 0


@pytest.mark.parametrize("word, code", [(" " * 9, "password_blank"), ("é" * 40, "password_too_long")])
def test_a_password_that_cannot_be_used_is_refused_before_any_mail(start, mails, word, code):
    c = start()
    r = _sign_up(c, word=word)
    assert (r.status_code, r.json()["code"]) == (422, code)
    assert mails == [] and _count(PendingSignup) == 0


def test_a_mail_that_cannot_be_sent_leaves_nothing_behind(start, mails, monkeypatch):
    c = start()
    monkeypatch.setattr("src.api.routes.auth.send_signup_code", lambda email, code, **how: False)
    r = _sign_up(c)
    assert (r.status_code, r.json()["code"]) == (503, "service_unavailable")
    assert r.json()["message"] == (
        "The email with your code could not be sent. Check the address, or try again in a few minutes."
    )
    assert (_count(User), _count(PendingSignup)) == (0, 0)


def test_google_or_github_first_wins_and_the_code_no_longer_counts(start, mails):
    """A stranger's password must not end up on the account the owner makes."""
    c = start()
    stranger = _waiting(c, word=THEIRS)
    with session_scope() as db:
        service.upsert_oauth_user(db, email=ANN, provider="google", name="Ann", avatar_url=None)
    assert _count(PendingSignup) == 0
    assert _confirm(c, stranger, mails[0][1]).json()["code"] == "code_over"
    assert _sign_in(c, word=THEIRS).status_code == 401


def test_an_account_made_at_the_same_moment_is_left_alone(start, mails):
    c = start()
    signup_id = _waiting(c)
    with session_scope() as db:  # by a request that has not got to the waiting ones yet
        db.add(User(email=ANN, name="First", provider="google", email_verified=True))
    r = _confirm(c, signup_id, mails[0][1])
    assert (r.status_code, r.json()["code"]) == (409, "email_taken")
    with session_scope() as db:
        assert [(u.name, u.password_hash) for u in db.scalars(select(User))] == [("First", None)]


def test_deleting_an_account_takes_what_waits_for_its_address(start, mails):
    c = start()
    _confirm(c, _waiting(c, "admin@example.com"), mails[0][1])
    _confirm(c, _waiting(c), mails[1][1])
    with session_scope() as db:
        ids: Dict[str, str] = {u.email: u.id for u in db.scalars(select(User))}
        for email in (ANN, "bob@example.com"):  # one that came in just before the account did, and somebody else's
            signups.begin(db, email=email, password=THEIRS, name=None)
    with session_scope() as db:
        service.delete_account(db, ids[ANN])
        assert db.scalars(select(PendingSignup.email)).all() == ["bob@example.com"]


# --------------------------------------------------------------------------- #
# What is kept and logged
# --------------------------------------------------------------------------- #


def test_neither_the_table_nor_the_log_holds_a_way_to_finish_it(start, mails, caplog):
    c = start()
    with caplog.at_level(logging.DEBUG):
        signup_id = _waiting(c)
        _confirm(c, signup_id, _other_than(mails[0][1]))
    code = mails[0][1]
    with session_scope() as db:
        [row] = db.scalars(select(PendingSignup))
        kept = {column.key: str(getattr(row, column.key)) for column in PendingSignup.__table__.columns}
    assert (kept["email"], kept["name"], kept["tries"]) == (ANN, "Ann", "1")
    assert not any(secret in value for value in kept.values() for secret in (code, signup_id, MINE))
    # A plain digest would do: there are only a hundred million codes to try.
    assert kept["code"] != service.token_digest(code)
    for private in (code, signup_id, MINE, ANN):
        assert private not in caplog.text


def test_the_same_code_is_kept_differently_for_each_sign_up(start):
    start()
    assert signups._code_digest("a" * 64, "12345678") != signups._code_digest("b" * 64, "12345678")


def test_a_new_account_is_logged_without_its_address(start, mails, caplog):
    c = start()
    signup_id = _waiting(c)
    with caplog.at_level(logging.INFO):
        _confirm(c, signup_id, mails[0][1])
    assert "Created local user " in caplog.text and ANN not in caplog.text
