"""Rate limits: sign-in, sign-up and password resets per address and caller,
questions, searches and adding files per account.

Counted in the accounts database (a SQLite file here; Postgres too with
``RAG_TEST_DATABASE_URL``). The clock is injected: nothing sleeps.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import itertools
import logging
import secrets
import threading
from contextlib import contextmanager
from typing import Dict, Iterator, List, NamedTuple

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import event, func, insert, select
from sqlalchemy.exc import OperationalError
from starlette.requests import Request

import src.api.ratelimit as ratelimit
from src.api.app import create_app
from src.auth import oauth, service
from src.config import Limit, LimitsSettings, Settings, get_settings, reset_settings_cache
from src.db.models import RateLimit
from src.db.session import get_engine, init_db, reset_engine, session_scope

API = "/api/v1"
# A fixed moment at the start of every window used here but the day's.
NOW = 1_800_000_000
RULES = [name for name, field in LimitsSettings.model_fields.items() if isinstance(field.default, Limit)]
CALLER, OTHER_CALLER, PEOPLES_CALLER = "198.51.100.7", "198.51.100.8", "192.0.2.1"
FRONT = "https://app.example.com"


class Clock:
    def __init__(self, now: int):
        self.now = now

    def __call__(self) -> int:
        return self.now


@pytest.fixture(autouse=True)
def clock(monkeypatch) -> Clock:
    now = Clock(NOW)
    monkeypatch.setattr(ratelimit, "_now", now)
    monkeypatch.setattr(ratelimit, "_next_sweep", 0)
    monkeypatch.setattr(ratelimit, "_source_logged", False)
    return now


@pytest.fixture
def start(temp_dir, monkeypatch, database_url):
    """Start a server with sign-in required behind one proxy, ``env`` on top."""
    clients = []

    def _start(**env: str) -> TestClient:
        for name, value in {
            "DATABASE_URL": database_url,
            "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_APP__PROJECT_ROOT": str(temp_dir),
            "RAG_API__TRUSTED_PROXIES": "1",
            "RAG_AUTH__FRONTEND_URL": FRONT,
            "RAG_AUTH__GITHUB_CLIENT_ID": "hid",
            "RAG_AUTH__GITHUB_CLIENT_SECRET": "h" * 8,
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


@pytest.fixture(autouse=True)
def codes(monkeypatch) -> List[str]:
    """No mail is sent; the addresses a sign-up code would have gone to are noted."""
    asked: List[str] = []
    monkeypatch.setattr("src.api.routes.auth.send_password_reset", lambda email, token: None)
    monkeypatch.setattr("src.api.routes.auth.send_signup_code", lambda email, code, **how: asked.append(email) or True)
    return asked


@pytest.fixture(autouse=True)
def newsletter_mails(monkeypatch) -> None:
    """New findings by mail is there where a test turns it on, without a mail server: its mails are stand-ins."""
    monkeypatch.setattr("src.newsletter.is_on", lambda settings=None: (settings or get_settings()).newsletter.enabled)
    monkeypatch.setattr("src.auth.emails.send_newsletter_confirm", lambda address, link, **how: True)


@pytest.fixture(autouse=True)
def exchanges(monkeypatch) -> List[str]:
    """GitHub, as far as these tests go: it refuses every code, and each one it is asked about is noted."""
    asked: List[str] = []

    def refuse(provider, code):
        asked.append(code)
        raise oauth.OAuthError("GitHub refused the code.", provider=provider)

    monkeypatch.setattr(oauth, "exchange_code", refuse)
    return asked


def _usual(rule: str) -> Limit:
    return LimitsSettings.model_fields[rule].default


def _only(rule: str = "", times: int = 3) -> Dict[str, str]:
    """Every rule switched off but ``rule``, which allows ``times`` in its usual window."""
    env = {f"RAG_LIMITS__{name.upper()}": "[0, 60]" for name in RULES}
    if rule:
        env[f"RAG_LIMITS__{rule.upper()}"] = f"[{times}, {_usual(rule).seconds}]"
    if rule in ("saving", "making", "measuring"):
        env["RAG_PIPELINES__ENABLED"] = "true"
    if rule.startswith("newsletter"):
        env.update(RAG_NEWSLETTER__ENABLED="true", RAG_AUTH__RESET_FLOOR_SECONDS="0.5")
    if rule.startswith("newsletter_events"):  # there only where its signing secret is set
        env["RAG_NEWSLETTER__EVENTS_SECRET"] = base64.b64encode(secrets.token_bytes(32)).decode()
    return env


def _from(caller: str) -> Dict[str, str]:
    return {"X-Forwarded-For": caller}


def _sign_up(c, email, caller=CALLER):
    return c.post(f"{API}/auth/signup", json={"email": email, "password": "password1"}, headers=_from(caller))


def _get_code(c, email, caller=CALLER):
    """Sign up where a mail server is set up. Only from here on: the people signed up before needed no code."""
    get_settings().auth.smtp_host = "mail.example.com"
    return _sign_up(c, email, caller)


def _try_code(c, caller=CALLER):
    return c.post(f"{API}/auth/signup/confirm", json={"signup_id": "no-such-id", "code": "12345678"}, headers=_from(caller))


def _sign_in(c, address="ann@example.com", caller=CALLER, password="a-wrong-guess"):
    return c.post(f"{API}/auth/login", json={"email": address, "password": password}, headers=_from(caller))


def _reset(c, address="ann@example.com", caller=CALLER):
    return c.post(f"{API}/auth/reset/request", json={"email": address}, headers=_from(caller))


def _confirm(c, caller=CALLER):
    return c.post(f"{API}/auth/reset/confirm", json={"token": "no-such-link", "password": "password2"}, headers=_from(caller))


def _ask(c, who):
    return c.post(f"{API}/ask", headers=who, json={"query": "What do otters use?"})


def _search(c, who):
    return c.post(f"{API}/search", headers=who, json={"query": "otters"})


def _of_pipelines(c, who, method, path):
    return c.request(method, f"{API}{path}", headers=who)


def _preview(c, who):
    cut = {"text": "Otters use stones.", "chunk_size": 100, "overlap": 10}
    return c.post(f"{API}/study/chunk-preview", headers=who, json=cut)


def _read_vectors(c, who):
    return c.get(f"{API}/lab/vectors", headers=who)


def _read_passages(c, who):
    return c.get(f"{API}/documents/no-such-document/passages", headers=who)


def _add_text(c, who):
    return c.post(f"{API}/ingest/text", headers=who, json={"documents": ["Otters use stones."], "reset": False})


def _start_upload(c, who):
    return c.post(f"{API}/ingest/uploads", headers=who, json={"filename": "Otters.txt", "size": 10})


def _part(c, who):
    headers = {**who, "Content-Type": "application/octet-stream"}
    return c.put(f"{API}/ingest/uploads/no-such-upload/parts/0", headers=headers, content=b"x")


def _bring_up_to_date(c, who):
    return c.post(f"{API}/conversations/sync", headers=who, json={})


def _delete_conversations(c, who):
    return c.delete(f"{API}/conversations", headers=who)


def _github(c, caller=CALLER):
    return c.get(f"{API}/auth/github", headers=_from(caller), follow_redirects=False)


def _back_from_github(c, caller=CALLER):
    """With a state cookie made up to match the state, as anyone can."""
    headers = {**_from(caller), "Cookie": "rag_oauth_state=s"}
    return c.get(f"{API}/auth/github/callback", params={"code": "c", "state": "s"}, headers=headers, follow_redirects=False)


def _ask_for_findings(c, address="new@example.com", caller=CALLER):
    return c.post(f"{API}/newsletter/ask", json={"email": address}, headers=_from(caller))


def _press(c, caller=CALLER):
    """A press on a link of one of those mails, with a token that nothing has."""
    return c.post(f"{API}/newsletter/stop", json={"token": "0" * 43}, headers=_from(caller))


def _notice(c, caller=CALLER):
    """A notice that says it is the mail service's and carries no signature: it is counted before that is looked at."""
    return c.post(f"{API}/newsletter/events", content=b"{}", headers=_from(caller))


def _refused(r) -> bool:
    """A 429, or for the browser's steps through Google or GitHub sign-in, the way back to the sign-in page."""
    return r.status_code == 429 or r.headers.get("location") == f"{FRONT}/login?error=too_many_attempts"


def _in_block(block: int, n: int) -> str:
    """An IPv6 caller in /64 number ``n`` of the /48 numbered ``block``."""
    return f"2001:db8:{block:x}:{n:x}::1"


class People(NamedTuple):
    admin: Dict[str, str]
    ann: Dict[str, str]
    bob: Dict[str, str]


def _people(c) -> People:
    """The admin (first account) and two members, signed up from a caller of their own."""
    tokens = []
    for name in ("admin", "ann", "bob"):
        r = _sign_up(c, f"{name}@example.com", caller=PEOPLES_CALLER)
        assert r.status_code == 201, r.text
        tokens.append({"Authorization": f"Bearer {r.json()['access_token']}"})
    return People(*tokens)


def _rows():
    with session_scope() as db:
        return {key: count for key, count in db.execute(select(RateLimit.key, RateLimit.count))}


def _request(client="10.0.0.5", forwarded=()) -> Request:
    headers = [(b"x-forwarded-for", value.encode()) for value in forwarded]
    return Request({"type": "http", "method": "POST", "path": "/", "headers": headers, "client": (client, 1234)})


def _allowed(action: str, caller: str, **who: str) -> bool:
    try:
        ratelimit.enforce(_request(client=caller), action, **who)
        return True
    except ratelimit.TooManyRequests:
        return False


@contextmanager
def _statements() -> Iterator[List[str]]:
    """What reaches the database meanwhile: connections taken, statements (first word), commits."""
    engine = get_engine()
    seen: List[str] = []

    def statement(conn, cursor, sql, params, context, many):
        seen.append(sql.split()[0])

    listeners = [
        (engine, "before_cursor_execute", statement),
        (engine.pool, "checkout", lambda *args: seen.append("checkout")),
        (engine, "commit", lambda conn: seen.append("COMMIT")),
    ]
    for target, name, listener in listeners:
        event.listen(target, name, listener)
    try:
        yield seen
    finally:
        for target, name, listener in listeners:
            event.remove(target, name, listener)


# --------------------------------------------------------------------------- #
# Each rule
# --------------------------------------------------------------------------- #

# For each rule: the i-th request by the same subject, with everything the rule
# does not count by changed each time; and one request by another subject.
CASES = {
    "sign_in_per_address_and_caller": (lambda c, p, i: _sign_in(c), lambda c, p: _sign_in(c, caller=OTHER_CALLER)),
    "sign_in_per_caller": (
        lambda c, p, i: _sign_in(c, address=f"n{i}@example.com"), lambda c, p: _sign_in(c, caller=OTHER_CALLER),
    ),
    "sign_in_per_address": (
        lambda c, p, i: _sign_in(c, caller=f"198.51.100.{20 + i}"), lambda c, p: _sign_in(c, address="bob@example.com"),
    ),
    "sign_up_per_caller": (
        lambda c, p, i: _sign_up(c, f"new{i}@example.com"), lambda c, p: _sign_up(c, "other@example.com", OTHER_CALLER),
    ),
    "sign_up_code_per_address_and_caller": (
        lambda c, p, i: _get_code(c, "new@example.com"), lambda c, p: _get_code(c, "new@example.com", OTHER_CALLER),
    ),
    "sign_up_code_per_address": (
        lambda c, p, i: _get_code(c, "new@example.com", f"198.51.100.{20 + i}"), lambda c, p: _get_code(c, "other@example.com"),
    ),
    "sign_up_codes_per_caller_per_day": (
        lambda c, p, i: _get_code(c, f"new{i}@example.com"), lambda c, p: _get_code(c, "other@example.com", OTHER_CALLER),
    ),
    "sign_up_codes_per_block_per_day": (
        lambda c, p, i: _get_code(c, f"new{i}@example.com", _in_block(1, i)),
        lambda c, p: _get_code(c, "other@example.com", _in_block(2, 0)),
    ),
    # The one rule for everyone together: someone else is refused too (see the test after this one).
    "sign_up_codes_per_day": (lambda c, p, i: _get_code(c, f"new{i}@example.com", f"198.51.100.{20 + i}"), None),
    "sign_up_confirm_per_caller": (lambda c, p, i: _try_code(c), lambda c, p: _try_code(c, OTHER_CALLER)),
    "sign_up_confirm_per_block": (lambda c, p, i: _try_code(c, _in_block(1, i)), lambda c, p: _try_code(c, _in_block(2, 0))),
    "reset_request_per_address": (
        lambda c, p, i: _reset(c, caller=f"198.51.100.{20 + i}"), lambda c, p: _reset(c, "bob@example.com"),
    ),
    "reset_request_per_caller": (
        lambda c, p, i: _reset(c, f"n{i}@example.com"), lambda c, p: _reset(c, caller=OTHER_CALLER),
    ),
    "reset_confirm_per_caller": (lambda c, p, i: _confirm(c), lambda c, p: _confirm(c, OTHER_CALLER)),
    # Counted per IPv6 /48: a new /64 of the same /48 each time, and another /48.
    "sign_in_per_block": (
        lambda c, p, i: _sign_in(c, f"n{i}@example.com", _in_block(1, i)), lambda c, p: _sign_in(c, caller=_in_block(2, 0)),
    ),
    "sign_up_per_block": (
        lambda c, p, i: _sign_up(c, f"new{i}@example.com", _in_block(1, i)),
        lambda c, p: _sign_up(c, "other@example.com", _in_block(2, 0)),
    ),
    "reset_request_per_block": (
        lambda c, p, i: _reset(c, f"n{i}@example.com", _in_block(1, i)), lambda c, p: _reset(c, caller=_in_block(2, 0)),
    ),
    "reset_confirm_per_block": (lambda c, p, i: _confirm(c, _in_block(1, i)), lambda c, p: _confirm(c, _in_block(2, 0))),
    "newsletter_ask_per_address": (
        lambda c, p, i: _ask_for_findings(c, caller=f"198.51.100.{20 + i}"), lambda c, p: _ask_for_findings(c, "other@example.com"),
    ),
    "newsletter_ask_per_caller": (
        lambda c, p, i: _ask_for_findings(c, f"n{i}@example.com"), lambda c, p: _ask_for_findings(c, caller=OTHER_CALLER),
    ),
    "newsletter_ask_per_block": (
        lambda c, p, i: _ask_for_findings(c, f"n{i}@example.com", _in_block(1, i)),
        lambda c, p: _ask_for_findings(c, "other@example.com", _in_block(2, 0)),
    ),
    "newsletter_act_per_caller": (lambda c, p, i: _press(c), lambda c, p: _press(c, OTHER_CALLER)),
    "newsletter_act_per_block": (lambda c, p, i: _press(c, _in_block(1, i)), lambda c, p: _press(c, _in_block(2, 0))),
    "newsletter_events_per_caller": (lambda c, p, i: _notice(c), lambda c, p: _notice(c, OTHER_CALLER)),
    "newsletter_events_per_block": (lambda c, p, i: _notice(c, _in_block(1, i)), lambda c, p: _notice(c, _in_block(2, 0))),
    "oauth_start_per_caller": (lambda c, p, i: _github(c), lambda c, p: _github(c, OTHER_CALLER)),
    "oauth_start_per_block": (lambda c, p, i: _github(c, _in_block(1, i)), lambda c, p: _github(c, _in_block(2, 0))),
    "oauth_callback_per_caller": (lambda c, p, i: _back_from_github(c), lambda c, p: _back_from_github(c, OTHER_CALLER)),
    "oauth_callback_per_block": (
        lambda c, p, i: _back_from_github(c, _in_block(1, i)), lambda c, p: _back_from_github(c, _in_block(2, 0)),
    ),
    "questions": (lambda c, p, i: _ask(c, p.ann), lambda c, p: _ask(c, p.bob)),
    "questions_per_day": (lambda c, p, i: _ask(c, p.ann), lambda c, p: _ask(c, p.bob)),
    "searches": (lambda c, p, i: _search(c, p.ann), lambda c, p: _search(c, p.bob)),
    "searches_per_day": (lambda c, p, i: _search(c, p.ann), lambda c, p: _search(c, p.bob)),
    "previews": (lambda c, p, i: _preview(c, p.ann), lambda c, p: _preview(c, p.bob)),
    "previews_per_day": (lambda c, p, i: _preview(c, p.ann), lambda c, p: _preview(c, p.bob)),
    # Adding text, and starting an upload, count together.
    "adding": (lambda c, p, i: (_add_text, _start_upload)[i % 2](c, p.ann), lambda c, p: _add_text(c, p.bob)),
    "upload_parts": (lambda c, p, i: _part(c, p.ann), lambda c, p: _part(c, p.bob)),
    # Bringing them up to date, and deleting them, count together.
    "conversations": (
        lambda c, p, i: (_bring_up_to_date, _delete_conversations)[i % 2](c, p.ann), lambda c, p: _bring_up_to_date(c, p.bob),
    ),
    "conversations_per_day": (lambda c, p, i: _bring_up_to_date(c, p.ann), lambda c, p: _bring_up_to_date(c, p.bob)),
    # The passages of a file, and the vectors of passages, count together.
    "readings": (lambda c, p, i: (_read_vectors, _read_passages)[i % 2](c, p.ann), lambda c, p: _read_vectors(c, p.bob)),
    "readings_per_day": (
        lambda c, p, i: (_read_vectors, _read_passages)[i % 2](c, p.ann), lambda c, p: _read_passages(c, p.bob),
    ),
    # These three only where the server has pipelines: see _only. Changing and deleting count together, of whatever it is.
    "saving": (
        lambda c, p, i: _of_pipelines(c, p.ann, "DELETE", ("/pipelines/p1", "/evaluate/runs/r1")[i % 2]),
        lambda c, p: _of_pipelines(c, p.bob, "DELETE", "/pipelines/p1"),
    ),
    "making": (
        lambda c, p, i: _of_pipelines(c, p.ann, "POST", "/pipelines/p1/make"), lambda c, p: _of_pipelines(c, p.bob, "POST", "/pipelines/p1/make"),
    ),
    "measuring": (
        lambda c, p, i: _of_pipelines(c, p.ann, "POST", "/evaluate/runs/r1/go"),
        lambda c, p: _of_pipelines(c, p.bob, "POST", "/evaluate/runs/r1/go"),
    ),
}


def test_every_rule_has_a_case_here():
    # Counted by changing the password and by deleting the account: see below, and tests/test_delete_account.py.
    # What pages tell of how they are used, and that they broke, is never refused, only not counted: see tests/test_usage.py
    # and tests/test_failures.py.
    # Nobody is told that the site has sent its reset mails of the day: see tests/test_reset_mail.py.
    # Nor that it has sent its welcome mails of the day: see tests/test_mailing.py.
    # The day's confirming mails for new findings are refused with a code and words of their own: see below.
    # So are the admin's tests of a finding's mail to another address: see tests/test_newsletter.py.
    untold = {"reset_mails_per_day", "welcome_mails_per_day", "newsletter_confirm_mails_per_day"}
    untold.add("newsletter_test_elsewhere_per_day")
    told = {rule for rule in RULES if not rule.startswith(("usage", "page_errors"))} - untold
    assert set(CASES) == told - {"password_change"}


@pytest.mark.parametrize("rule", sorted(CASES))
def test_each_rule_refuses_at_its_limit_and_lets_through_after_its_window(start, clock, rule):
    c = start(**_only(rule, times=3))
    people = _people(c)
    again, other = CASES[rule]

    assert [_refused(again(c, people, i)) for i in range(4)] == [False, False, False, True]
    assert _refused(_get_code(c, "other@example.com")) if other is None else not _refused(other(c, people))  # their own count

    seconds = _usual(rule).seconds
    clock.now = NOW - NOW % seconds + seconds - 1  # the last second of the window
    assert _refused(again(c, people, 4))
    clock.now += 1
    assert not _refused(again(c, people, 5))


def test_the_days_confirming_mails_for_new_findings_are_refused_for_everyone_until_the_day_is_over(start, clock):
    c = start(**_only("newsletter_confirm_mails_per_day", times=3))
    answers = [_ask_for_findings(c, f"n{i}@example.com", f"198.51.100.{20 + i}") for i in range(4)]
    assert [r.status_code for r in answers] == [202, 202, 202, 429]
    assert (answers[-1].json()["code"], answers[-1].json()["message"]) == ("mail_cap", "Too many sign-ups today. Try again tomorrow.")
    clock.now += 24 * 60 * 60
    assert _ask_for_findings(c, "later@example.com").status_code == 202


def test_a_refused_sign_up_sends_no_code_and_says_why(start, codes):
    c = start(**{**_only("sign_up_code_per_address", times=1), "RAG_LIMITS__SIGN_UP_CODES_PER_DAY": "[2, 86400]"})
    assert _get_code(c, "ann@example.com").status_code == 202
    again = _get_code(c, " ANN@example.com ")
    assert (again.status_code, again.json()["message"]) == (
        429, "Too many sign-up codes were asked for. Try again in 1 hour.",
    )
    assert _get_code(c, "bob@example.com").status_code == 202  # the refused one took none of the day's
    late = _get_code(c, "cat@example.com")
    assert late.status_code == 429
    assert late.json()["message"].startswith("This site has sent all the sign-up codes it can for today. Try again in ")
    assert codes == ["ann@example.com", "bob@example.com"]


def test_one_caller_cannot_use_up_what_an_address_has_for_everyone(start, codes):
    """Its tries past its own share are refused before the address's count is
    touched. Keeping someone out of signing in, or of getting a sign-up code
    (which works only in the browser that asked for it), takes several networks."""
    c = start(**{
        **_only(),
        "RAG_LIMITS__SIGN_IN_PER_ADDRESS_AND_CALLER": "[2, 900]", "RAG_LIMITS__SIGN_IN_PER_ADDRESS": "[4, 3600]",
        "RAG_LIMITS__SIGN_UP_CODE_PER_ADDRESS_AND_CALLER": "[2, 3600]", "RAG_LIMITS__SIGN_UP_CODE_PER_ADDRESS": "[4, 3600]",
    })
    assert [_sign_in(c).status_code for _ in range(8)] == [401, 401] + [429] * 6
    assert _sign_in(c, caller=OTHER_CALLER).status_code == 401
    assert [_get_code(c, "new@example.com").status_code for _ in range(8)] == [202, 202] + [429] * 6
    assert _get_code(c, "new@example.com", OTHER_CALLER).status_code == 202
    assert codes == ["new@example.com"] * 3


def test_at_the_usual_limits_one_network_leaves_codes_for_the_owner_of_an_address(start, codes):
    c = start()
    assert [_get_code(c, "ann@example.com").status_code for _ in range(5)] == [202, 202, 202, 429, 429]
    assert _get_code(c, "ann@example.com", OTHER_CALLER).status_code == 202


def test_a_code_that_could_not_be_mailed_uses_up_nobodys_codes(start, monkeypatch):
    sent: List[str] = []
    mail = {"works": False}
    monkeypatch.setattr(
        "src.api.routes.auth.send_signup_code", lambda email, code, **how: mail["works"] and (sent.append(email) or True),
    )
    c = start(**{
        **_only(),
        "RAG_LIMITS__SIGN_UP_CODE_PER_ADDRESS_AND_CALLER": "[1, 3600]", "RAG_LIMITS__SIGN_UP_CODE_PER_ADDRESS": "[1, 3600]",
        "RAG_LIMITS__SIGN_UP_CODES_PER_CALLER_PER_DAY": "[1, 86400]", "RAG_LIMITS__SIGN_UP_CODES_PER_DAY": "[1, 86400]",
    })
    assert [_get_code(c, "new@example.com").status_code for _ in range(3)] == [503, 503, 503]  # the mail server is away
    mail["works"] = True
    assert _get_code(c, "new@example.com").status_code == 202
    assert _get_code(c, "new@example.com").status_code == 429  # that one went out, and counts
    assert sent == ["new@example.com"]


def test_a_code_refused_because_the_site_has_sent_its_share_uses_up_nobodys_codes(start, clock, codes):
    c = start(**{
        **_only(),
        "RAG_LIMITS__SIGN_UP_CODE_PER_ADDRESS_AND_CALLER": "[1, 86400]", "RAG_LIMITS__SIGN_UP_CODE_PER_ADDRESS": "[1, 86400]",
        "RAG_LIMITS__SIGN_UP_CODES_PER_CALLER_PER_DAY": "[2, 86400]", "RAG_LIMITS__SIGN_UP_CODES_PER_DAY": "[1, 3600]",
    })
    assert _get_code(c, "ann@example.com").status_code == 202
    for _ in range(3):
        refused = _get_code(c, "bob@example.com")
        assert refused.status_code == 429
        assert refused.json()["message"].startswith("This site has sent all the sign-up codes it can for today.")
    clock.now += 3600  # the site may send again; the caller's day and the address's go on
    assert _get_code(c, "bob@example.com").status_code == 202
    own = _get_code(c, "cat@example.com")  # the caller's two are used up only now
    assert (own.status_code, own.json()["message"].split(".")[0]) == (429, "Too many sign-up codes were asked for")
    assert codes == ["ann@example.com", "bob@example.com"]


def test_a_sign_up_refused_for_what_was_typed_uses_up_no_code(start, codes):
    c = start(**{**_only("sign_up_code_per_address", times=1), "RAG_LIMITS__SIGN_UP_CODES_PER_DAY": "[1, 86400]"})
    get_settings().auth.smtp_host = "mail.example.com"
    blank = c.post(f"{API}/auth/signup", json={"email": "new@example.com", "password": " " * 9}, headers=_from(CALLER))
    assert blank.status_code == 422
    assert _get_code(c, "new@example.com").status_code == 202
    assert codes == ["new@example.com"]


def test_password_change_is_limited_per_account_for_everyone(start, clock):
    start(**_only("password_change", times=2))
    for _ in range(2):
        ratelimit.enforce(_request(), "password_change", account="ann")
    with pytest.raises(ratelimit.TooManyRequests) as refused:
        ratelimit.enforce(_request(), "password_change", account="ann")
    assert refused.value.message == "Too many password change attempts. Try again in 15 minutes."
    ratelimit.enforce(_request(), "password_change", account="bob")


def test_a_rule_set_to_0_is_not_counted_at_all(start):
    c = start(**_only())
    people = _people(c)
    for _ in range(5):
        assert _sign_in(c).status_code == 401
        assert _ask(c, people.ann).status_code != 429
    assert _rows() == {}


def test_the_admin_is_never_refused_questions_searches_reading_or_adding_but_is_signing_in(start):
    limited = (
        "questions", "questions_per_day", "searches", "searches_per_day", "readings", "readings_per_day",
        "adding", "upload_parts", "conversations", "conversations_per_day",
    )
    env = {f"RAG_LIMITS__{rule.upper()}": "[1, 600]" for rule in limited}
    c = start(**{**_only("sign_in_per_address_and_caller", times=1), **env})
    people = _people(c)
    for _ in range(3):
        for request in (
            _ask, _search, _read_vectors, _read_passages, _add_text, _start_upload, _part, _bring_up_to_date,
        ):
            assert request(c, people.admin).status_code != 429, request.__name__
    assert _ask(c, people.ann).status_code != 429
    assert _ask(c, people.ann).status_code == 429  # members are

    assert _sign_in(c, "admin@example.com", password="password1").status_code == 200
    assert _sign_in(c, "admin@example.com", password="password1").status_code == 429


def test_someone_who_has_used_up_the_day_can_still_delete_their_conversations(start):
    c = start(**_only("conversations_per_day", times=1))
    ann = _people(c).ann
    assert [_refused(_bring_up_to_date(c, ann)) for _ in range(2)] == [False, True]
    assert {_delete_conversations(c, ann).status_code for _ in range(5)} == {200}


def test_trying_which_addresses_have_an_account_is_limited_where_sign_up_tells(start):
    """Without a mail server an account is made at once, so the answer cannot be the same for an address that has one."""
    c = start()
    _people(c)
    assert [_sign_up(c, "ann@example.com").status_code for _ in range(12)] == [409] * 10 + [429] * 2


def test_the_rows_of_one_caller_cannot_be_joined(start, clock, monkeypatch):
    """Nobody can follow someone from one limit to another, or from one window to the next, in a copy of the table."""
    start()
    monkeypatch.setattr(ratelimit, "_next_sweep", float("inf"))  # keep the windows that have ended
    for _ in range(2):
        for action in ("sign_up", "reset_confirm", "oauth_start"):
            assert _allowed(action, "198.51.100.77")
        clock.now += 60 * 60
    digests = [key.rsplit(":", 1)[1] for key in _rows()]
    assert len(digests) == len(set(digests)) == 6


def test_cancelling_an_upload_is_not_counted(start):
    c = start(**_only("adding", times=1))
    ann = _people(c).ann
    for _ in range(3):
        assert c.delete(f"{API}/ingest/uploads/no-such-upload", headers=ann).status_code == 404
    assert _start_upload(c, ann).status_code == 201
    assert _start_upload(c, ann).status_code == 429


@pytest.mark.parametrize("required, enabled, on", [
    ("false", None, False),   # an open local server: as it always was
    ("true", "false", False),
    ("true", None, True),
    ("false", "true", True),  # sign-in limits only: everyone may administer an open server
])
def test_limits_are_on_exactly_when_sign_in_is_required_unless_set(start, required, enabled, on):
    env = {"RAG_AUTH__REQUIRED": required, "RAG_LIMITS__SIGN_IN_PER_ADDRESS_AND_CALLER": "[1, 900]",
           "RAG_LIMITS__QUESTIONS": "[1, 60]"}
    c = start(**env, **({"RAG_LIMITS__ENABLED": enabled} if enabled else {}))
    _sign_up(c, "ann@example.com", caller=PEOPLES_CALLER)
    assert [_sign_in(c).status_code for _ in range(3)] == ([401, 429, 429] if on else [401, 401, 401])
    if required == "false":
        assert all(_ask(c, {}).status_code != 429 for _ in range(3))
    if not on:
        assert _rows() == {}


# --------------------------------------------------------------------------- #
# The refusal
# --------------------------------------------------------------------------- #


def test_a_refusal_says_how_long_to_wait(start, clock):
    c = start(**_only("sign_in_per_address_and_caller", times=1))
    assert _sign_in(c).status_code == 401
    clock.now += 3 * 60  # 12 minutes before the 15-minute window ends
    refused = _sign_in(c)
    assert refused.status_code == 429
    assert refused.headers["Retry-After"] == "720"
    body = refused.json()
    assert body == {
        "code": "too_many_requests",
        "message": "Too many sign-in attempts. Try again in 12 minutes.",
        "details": {"retry_after_s": 720},
        "request_id": refused.headers["X-Request-ID"],
    }


def test_the_longest_wait_is_the_one_given(start, clock):
    c = start(**{**_only(), "RAG_LIMITS__QUESTIONS": "[1, 60]", "RAG_LIMITS__QUESTIONS_PER_DAY": "[1, 86400]"})
    ann = _people(c).ann
    _ask(c, ann)
    refused = _ask(c, ann)
    day_left = 86400 - NOW % 86400
    assert refused.json()["details"] == {"retry_after_s": day_left}
    assert refused.json()["message"] == f"Too many questions. Try again in {-(-day_left // 3600)} hours."


@pytest.mark.parametrize("seconds, words", [
    (1, "1 second"), (59, "59 seconds"), (60, "1 minute"), (61, "2 minutes"), (720, "12 minutes"),
    (3599, "60 minutes"), (3600, "1 hour"), (3601, "2 hours"), (86400, "24 hours"),
])
def test_waits_are_rounded_up_in_words(seconds, words):
    assert ratelimit._in_words(seconds) == words


def test_a_refused_reset_request_looks_the_same_with_or_without_an_account(start):
    c = start(**_only("reset_request_per_address", times=1))
    _people(c)  # ann has an account; nobody has ghost@example.com
    answers = []
    for address in ("ann@example.com", "ghost@example.com"):
        assert _reset(c, address).status_code == 200
        refused = _reset(c, address)
        body = refused.json()
        body.pop("request_id")
        answers.append((refused.status_code, refused.headers["Retry-After"], body))
    assert answers[0] == answers[1]
    assert answers[0][0] == 429


# --------------------------------------------------------------------------- #
# Who the caller is
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("hops, forwarded, caller", [
    (0, [], "10.0.0.5"),
    (0, ["203.0.113.1"], "10.0.0.5"),                     # never read without a proxy: anyone can send it
    (1, [], "10.0.0.5"),                                  # missing
    (1, ["203.0.113.1"], "203.0.113.1"),
    (1, ["6.6.6.6, 203.0.113.1"], "203.0.113.1"),         # the caller's own entry, on the left, is ignored
    (1, ["6.6.6.6", "203.0.113.1"], "203.0.113.1"),       # two header lines are one list
    (2, ["203.0.113.1"], "10.0.0.5"),                     # short
    (2, ["203.0.113.1, 10.1.1.1"], "203.0.113.1"),
    (2, ["6.6.6.6, 7.7.7.7, 203.0.113.1, 10.1.1.1"], "203.0.113.1"),
])
def test_the_caller_is_read_from_as_many_proxies_as_are_trusted(monkeypatch, hops, forwarded, caller):
    monkeypatch.setattr(get_settings().api, "trusted_proxies", hops)
    assert ratelimit.caller_address(_request(forwarded=forwarded)) == caller


def test_ipv6_callers_count_by_their_64_block(monkeypatch):
    monkeypatch.setattr(get_settings().api, "trusted_proxies", 0)
    one = ratelimit.caller_address(_request(client="2001:db8:1:2::1"))
    assert one == ratelimit.caller_address(_request(client="2001:db8:1:2:ffff:ffff:ffff:ffff")) == "2001:db8:1:2::/64"
    assert ratelimit.caller_address(_request(client="2001:db8:1:3::1")) != one
    assert ratelimit.caller_address(_request(client="::ffff:203.0.113.1")) == "203.0.113.1"


def test_ipv6_callers_are_also_counted_by_their_48_and_others_not():
    assert ratelimit._block("2001:db8:1:2::/64") == ratelimit._block("2001:db8:1:ffff::/64") == "2001:db8:1::/48"
    assert ratelimit._block("2001:db8:2::/64") == "2001:db8:2::/48"
    assert ratelimit._block("203.0.113.1") is None  # one IPv4 address: its caller rule says it all
    assert ratelimit._block("testclient") is None


def test_where_addresses_come_from_is_logged_once_without_the_address(monkeypatch, caplog):
    monkeypatch.setattr(get_settings().api, "trusted_proxies", 1)
    caplog.set_level(logging.INFO)
    ratelimit.caller_address(_request(forwarded=["6.6.6.6, 8.8.8.8"]))
    ratelimit.caller_address(_request(forwarded=["10.9.9.9"]))
    lines = [r.getMessage() for r in caplog.records if "caller's address" in r.getMessage()]
    assert lines == ["Rate limits take the caller's address from X-Forwarded-For, 1 from the right; "
                     "the first one seen looked public."]
    assert "8.8.8.8" not in caplog.text and "10.9.9.9" not in caplog.text


def test_the_table_and_log_hold_no_email_or_network_address(start, caplog):
    caplog.set_level(logging.INFO)
    c = start(**_only("sign_in_per_address_and_caller", times=1))
    for _ in range(2):
        _sign_in(c, "Ann.Lee@Example.com", caller="198.51.100.77")
        _reset(c, "ann.lee@example.com", caller="198.51.100.77")
    keys = " ".join(_rows()).lower()
    assert keys and "ann" not in keys and "example" not in keys and "198.51.100" not in keys
    assert "ann.lee" not in caplog.text.lower() and "198.51.100.77" not in caplog.text


# --------------------------------------------------------------------------- #
# Counting
# --------------------------------------------------------------------------- #


BURSTS = {
    # 40 at once against a limit of 10: who the i-th is, and env beyond that limit.
    "one key": ("password_change", "password_change", lambda i: ("10.0.0.5", {"account": "ann"}), {}),
    # Three rows per request, the caller's shared by all of them.
    "sign-in": ("sign_in", "sign_in_per_caller", lambda i: ("10.0.0.5", {"address": f"n{i}@example.com"}), {
        "RAG_LIMITS__SIGN_IN_PER_ADDRESS": "[100, 3600]", "RAG_LIMITS__SIGN_IN_PER_ADDRESS_AND_CALLER": "[10, 900]",
    }),
    # Each from a /64 of its own in one /48: the shared row is in the first stage.
    "IPv6 sign-up": ("sign_up", "sign_up_per_block", lambda i: (_in_block(7, i), {}), {
        "RAG_LIMITS__SIGN_UP_PER_CALLER": "[10, 3600]",
    }),
}


@pytest.mark.parametrize("burst", sorted(BURSTS))
def test_a_parallel_burst_never_gets_more_than_the_limit_through(start, burst, caplog):
    action, rule, who, env = BURSTS[burst]
    start(**{**_only(rule, times=10), **env})
    outcomes: list = []
    gate = threading.Barrier(40)

    def one(i: int) -> None:
        caller, subjects = who(i)
        gate.wait()
        outcomes.append(_allowed(action, caller, **subjects))

    threads = [threading.Thread(target=one, args=(i,)) for i in range(40)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(outcomes) == [False] * 30 + [True] * 10
    assert "could not be counted" not in caplog.text
    rows = _rows()
    assert [count for key, count in rows.items() if key.startswith(rule + ":")] == [10]
    # Only the ten let through went on to the later stages.
    assert sum(1 for key in rows if not key.startswith(rule + ":")) == {"one key": 0, "sign-in": 20, "IPv6 sign-up": 10}[burst]


def test_two_first_hits_at_once_both_count(start, clock, monkeypatch):
    """The other request's row appears between this one's UPDATE and INSERT."""
    start(**_only("password_change", times=5))
    real = ratelimit._increment
    raced = []

    def first_hit_elsewhere(db, window):
        if not raced:
            raced.append(window)
            db.execute(insert(RateLimit).values(key=window.key, count=4, expires_at=clock.now + 900))
            return False
        return real(db, window)

    monkeypatch.setattr(ratelimit, "_increment", first_hit_elsewhere)
    ratelimit.enforce(_request(), "password_change", account="ann")
    assert list(_rows().values()) == [5]
    with pytest.raises(ratelimit.TooManyRequests):
        ratelimit.enforce(_request(), "password_change", account="ann")


def test_a_request_that_does_the_work_of_several_counts_as_that_many(start):
    start(**_only("searches", times=10))

    def searches(work: int) -> list:
        return ratelimit.enforce(_request(), "searches", account="ann", counts_as=work)

    first, second = searches(3), searches(7)  # ten in all, which is as far as it goes
    with pytest.raises(ratelimit.TooManyRequests):
        searches(1)
    assert list(_rows().values()) == [10]
    ratelimit.give_back(second)
    with pytest.raises(ratelimit.TooManyRequests):
        searches(8)
    searches(7)
    ratelimit.give_back(first)
    assert list(_rows().values()) == [7]


def test_a_refused_request_costs_nothing(start, clock):
    """Sixteen long texts for the lab count as sixteen searches. Refused for the
    minute, they leave the searches that were left in it, and the whole day's."""
    c = start(**{**_only(), "RAG_LIMITS__SEARCHES": "[20, 60]", "RAG_LIMITS__SEARCHES_PER_DAY": "[36, 86400]"})
    ann = _people(c).ann

    def embed():
        return c.post(f"{API}/lab/embed", headers=ann, json={"texts": ["x" * 2000] * 16})

    assert not _refused(embed())
    assert [_refused(embed()) for _ in range(5)] == [True] * 5
    assert [_refused(_search(c, ann)) for _ in range(6)] == [False] * 4 + [True] * 2
    clock.now += 60
    assert not _refused(embed())  # the day's 36 are used up only now
    assert _refused(_search(c, ann))
    assert sorted(_rows().values()) == [16, 20, 36]  # two minutes, and the day


def test_all_rules_of_a_request_are_counted_in_one_transaction(start):
    start()
    ratelimit.enforce(_request(), "sign_in", address="ann@example.com")  # creates the rows, and sweeps
    with _statements() as seen:
        ratelimit.enforce(_request(), "sign_in", address="ann@example.com")
    # The caller's rule first, then the caller with the address it typed, then that address for everyone.
    assert seen == ["checkout", "UPDATE", "SELECT", "UPDATE", "SELECT", "UPDATE", "SELECT", "COMMIT"]


def test_a_refused_caller_adds_no_rows_whatever_it_types(start):
    """The reviewer's probe: 300 sign-ins and 200 reset requests from one caller,
    each with an address never typed before. Only those let through add rows."""
    start()
    signed_in = [_allowed("sign_in", "192.0.2.50", address=f"fill{i}@example.com") for i in range(300)]
    assert signed_in == [True] * 50 + [False] * 250
    assert len(_rows()) == 1 + 2 * 50  # the caller's row, and two for each address tried

    with _statements() as seen:
        assert not _allowed("sign_in", "192.0.2.50", address="one-more@example.com")
    # Its own row only, added to and taken off again: what it typed is read, to say how long to wait, but not written.
    assert seen == ["checkout", "UPDATE", "SELECT", "UPDATE", "SELECT", "COMMIT"]

    before = len(_rows())
    reset = [_allowed("reset_request", "192.0.2.51", address=f"reset{i}@example.com") for i in range(200)]
    assert reset == [True] * 10 + [False] * 190
    assert len(_rows()) - before == 1 + 10


@pytest.mark.parametrize("v6, most", [
    # One IPv4 address. Each quarter hour: its sign-in row, and two rows for each
    # of the 50 sign-ins let through (101, so 404 an hour); 4 + 4 for Google and
    # GitHub sign-in; 1 for sign-ups, 1 for its codes of the day, 2 for each of the 10
    # addresses they went to, 1 for the server's day and 1 for trying them; 1 + 10 for
    # reset requests; 1 for reset links.
    (False, 404 + 8 + 24 + 11 + 1),
    # One IPv6 /48, a new /64 each time. Each quarter hour: the /48's sign-in row
    # and three for each of the 150 let through (451, so 1804 an hour); 4 x (1 + 90)
    # twice for Google and GitHub; 1 + 30 sign-ups; for their codes 1 for the /48's
    # day and, for each of the 30, its /64's day and 2 for the address; 1 for the
    # server's day and 1 + 90 for trying codes; 1 + 30 x 2 reset requests; 1 + 60 reset links.
    (True, 1804 + 2 * 364 + 31 + 91 + 1 + 91 + 61 + 61),
])
def test_the_most_rows_one_caller_can_add_in_an_hour(start, clock, monkeypatch, v6, most):
    """Everything a caller can do without an account, far past every limit, with
    a new address typed each time: the table grows by ``most`` rows in the hour."""
    start()
    monkeypatch.setattr(ratelimit, "_next_sweep", float("inf"))  # count what was added, not what is left
    n = itertools.count()

    def caller() -> str:
        return _in_block(5, next(n)) if v6 else "192.0.2.60"

    for quarter in range(4):
        clock.now = NOW + quarter * 15 * 60  # NOW starts an hour
        for _ in range(200):
            _allowed("sign_in", caller(), address=f"a{next(n)}@example.com")
        for _ in range(120):
            _allowed("oauth_start", caller())
            _allowed("oauth_callback", caller())
        for _ in range(100 if quarter == 0 else 5):
            if _allowed("sign_up", caller()):  # as the sign-up does: in turn, each only if the last let it through
                _allowed("sign_up_code", caller(), address=f"a{next(n)}@example.com")
                _allowed("sign_up_codes_today", caller())
            _allowed("sign_up_confirm", caller())
            _allowed("reset_request", caller(), address=f"a{next(n)}@example.com")
            _allowed("reset_confirm", caller())
    assert len(_rows()) == most


def test_an_ipv6_48_gets_30_sign_ups_an_hour_however_many_64s_it_uses(start, monkeypatch):
    """The reviewer's probe, at the usual limits."""
    monkeypatch.setattr(service, "hash_password", lambda password: "not-checked-here")  # bcrypt is slow
    c = start()
    same64 = [_sign_up(c, f"s{i}@example.com", f"2001:db8:aa:1::{i + 1:x}").status_code for i in range(12)]
    assert same64 == [201] * 10 + [429] * 2
    per64 = [_sign_up(c, f"t{i}@example.com", f"2001:db8:aa:{0x100 + i:x}::1").status_code for i in range(40)]
    assert per64 == [201] * 18 + [429] * 22  # 12 of the /48's 30 were used above
    assert _sign_up(c, "u@example.com", "2001:db8:ab::1").status_code == 201  # another /48


def test_the_longest_wait_covers_rules_not_written(start, clock):
    """Refused by the caller's 15-minute rule while the address typed has used
    up its hour: the wait given is the hour's."""
    c = start(**{**_only(), "RAG_LIMITS__SIGN_IN_PER_CALLER": "[2, 900]", "RAG_LIMITS__SIGN_IN_PER_ADDRESS": "[1, 3600]"})
    assert _sign_in(c, "ann@example.com").status_code == 401
    assert _sign_in(c, "bob@example.com").status_code == 401
    refused = _sign_in(c, "ann@example.com")
    assert refused.headers["Retry-After"] == "3600"
    assert refused.json()["message"] == "Too many sign-in attempts. Try again in 1 hour."


def test_a_refused_sign_in_with_github_ends_on_the_sign_in_page(start, exchanges):
    c = start(**{**_only(), "RAG_LIMITS__OAUTH_START_PER_CALLER": "[1, 900]",
                 "RAG_LIMITS__OAUTH_CALLBACK_PER_CALLER": "[1, 900]"})
    assert _github(c).headers["location"].startswith("https://github.com/")
    refused = _github(c)
    assert (refused.status_code, refused.headers["location"]) == (307, f"{FRONT}/login?error=too_many_attempts")
    assert "set-cookie" not in refused.headers  # no state handed out

    assert _back_from_github(c).headers["location"] == f"{FRONT}/login?error=oauth_error"
    assert exchanges == ["c"]
    refused = _back_from_github(c)
    assert (refused.status_code, refused.headers["location"]) == (307, f"{FRONT}/login?error=too_many_attempts")
    assert exchanges == ["c"]  # GitHub was not asked again
    assert refused.headers["set-cookie"].startswith('rag_oauth_state="";')  # the state is spent, as after any failure


def test_a_refusal_never_says_whether_the_account_exists_or_the_password_was_right(start, monkeypatch):
    c = start(**_only("sign_in_per_address_and_caller", times=2))
    _people(c)  # ann's password is password1; nobody has ghost@example.com
    right = [_sign_in(c, "ann@example.com", password="password1") for _ in range(3)]
    wrong = [_sign_in(c, "bob@example.com") for _ in range(3)]
    ghost = [_sign_in(c, "ghost@example.com") for _ in range(3)]
    assert [r.status_code for r in right] == [200, 200, 429]
    assert [r.status_code for r in wrong] == [401, 401, 429]
    assert [r.status_code for r in ghost] == [401, 401, 429]

    def seen(r):
        body = r.json()
        body.pop("request_id")
        return r.status_code, r.headers["Retry-After"], body

    assert seen(right[2]) == seen(wrong[2]) == seen(ghost[2])
    checked: list = []
    monkeypatch.setattr(service, "verify_password", lambda *args: checked.append(args) or False)
    assert _sign_in(c, "ann@example.com", password="password1").status_code == 429
    assert _sign_in(c, "ghost@example.com").status_code == 429
    assert checked == []  # refused before any password is looked at


def test_only_a_database_error_lets_a_request_through(start, monkeypatch):
    start(**_only("password_change", times=1))
    ratelimit.enforce(_request(), "password_change", account="ann")

    def failing(exc):
        def scope():
            raise exc
        return scope

    monkeypatch.setattr(ratelimit, "session_scope", failing(OperationalError("UPDATE", {}, ConnectionRefusedError())))
    ratelimit.enforce(_request(), "password_change", account="ann")  # let through
    monkeypatch.setattr(ratelimit, "session_scope", failing(RuntimeError("a mistake in the limiter")))
    with pytest.raises(RuntimeError):  # not let through: the request fails
        ratelimit.enforce(_request(), "password_change", account="ann")


def test_ended_windows_are_swept_now_and_then_not_on_every_request(start, clock):
    start()

    def ended(key: str) -> None:
        with session_scope() as db:
            db.add(RateLimit(key=key, count=1, expires_at=clock.now))

    ended("ended-1")
    ratelimit.enforce(_request(), "password_change", account="ann")
    assert len(_rows()) == 1 and "ended-1" not in _rows()

    ended("ended-2")
    clock.now += 60
    ratelimit.enforce(_request(), "password_change", account="ann")
    assert "ended-2" in _rows()  # swept a minute ago: not again yet
    clock.now += ratelimit.SWEEP_EVERY_S
    ratelimit.enforce(_request(), "password_change", account="ann")
    assert "ended-2" not in _rows()


def test_without_the_database_the_request_is_let_through_and_an_error_logged(start, monkeypatch, caplog):
    c = start(**_only("sign_in_per_address_and_caller", times=1))

    def unreachable():
        raise OperationalError("UPDATE rate_limits", {}, ConnectionRefusedError("could not connect"))

    monkeypatch.setattr(ratelimit, "session_scope", unreachable)
    assert [_sign_in(c).status_code for _ in range(3)] == [401, 401, 401]
    errors = [r for r in caplog.records if r.levelno == logging.ERROR and "Rate limits" in r.getMessage()]
    assert errors and errors[0].getMessage() == (
        "Rate limits could not be counted (OperationalError); the request was let through."
    )


# --------------------------------------------------------------------------- #
# Settings
# --------------------------------------------------------------------------- #


def test_rules_are_read_from_the_environment_and_checked(monkeypatch):
    monkeypatch.setenv("RAG_LIMITS__SEARCHES", "[5, 30]")
    assert Settings().limits.searches == Limit(5, 30)
    for bad in ("[-1, 60]", "[5, 0]"):
        monkeypatch.setenv("RAG_LIMITS__SEARCHES", bad)
        with pytest.raises(ValidationError, match="RAG_LIMITS__SEARCHES"):
            Settings()
    monkeypatch.delenv("RAG_LIMITS__SEARCHES")
    monkeypatch.setenv("RAG_API__TRUSTED_PROXIES", "-1")
    with pytest.raises(ValidationError):
        Settings()


def _counted_by_the_release_before(rule: str, who: str, count: int, start: int) -> None:
    """A row as the live site wrote it until this release: the digest had another key."""
    label = hmac.new(b"t" * 48, b"vectorflow rate limits", hashlib.sha256).digest()
    digest = hmac.new(label, who.encode(), hashlib.sha256).hexdigest()[:32]
    seconds = _usual(rule).seconds
    with session_scope() as db:
        db.execute(insert(RateLimit).values(key=f"{rule}:{seconds}:{start}:{digest}", count=count, expires_at=start + seconds))


def test_what_the_release_before_counted_still_counts_until_its_window_ends(start, clock):
    """Whoever was out of guesses at a password had a full set again the moment the release came."""
    rule = "sign_in_per_address"
    c, seconds = start(**_only(rule, times=5)), _usual(rule).seconds
    _counted_by_the_release_before(rule, "ann@example.com", 4, NOW)
    _counted_by_the_release_before(rule, "bob@example.com", 5, NOW)
    _counted_by_the_release_before(rule, "eve@example.com", 5, NOW - seconds)  # that one has ended
    assert [_sign_in(c, "ann@example.com").status_code for _ in range(3)] == [401, 429, 429]
    assert _sign_in(c, "bob@example.com").status_code == 429
    assert [_sign_in(c, "eve@example.com").status_code for _ in range(6)] == [401] * 5 + [429]
    clock.now += seconds
    assert _sign_in(c, "bob@example.com").status_code == 401


def test_the_table_is_created_with_the_others(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/fresh.db")
    reset_engine()
    try:
        init_db()
        with session_scope() as db:
            assert db.execute(select(func.count()).select_from(RateLimit)).scalar_one() == 0
    finally:
        reset_engine()
