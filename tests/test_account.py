"""Sessions and the account's own password: sign out on the server, sign out
everywhere, change password, and who the operator names as admin.

Temp SQLite by default; Postgres with ``RAG_TEST_DATABASE_URL``. No network.
"""

from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone
from typing import Iterator

import bcrypt
import jwt
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import event, select

from src.api.app import create_app
from src.auth import security, service
from src.config import AuthSettings, get_settings, reset_settings_cache
from src.db.models import EndedSession, SessionCutoff, User
from src.db.session import get_engine, reset_engine, session_scope

API = "/api/v1/auth"
SECRET = "t" * 48


def _client(monkeypatch, database_url, **env: str) -> TestClient:
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", SECRET)
    for name, value in env.items():
        monkeypatch.setenv(f"RAG_AUTH__{name.upper()}", value)
    reset_settings_cache()
    reset_engine()
    return TestClient(create_app(init_pipeline=False))


@pytest.fixture
def client(temp_dir, monkeypatch, database_url) -> Iterator[TestClient]:
    with _client(monkeypatch, database_url) as c:
        yield c
    reset_settings_cache()
    reset_engine()


@pytest.fixture
def clock(monkeypatch) -> list[float]:
    """Time stands still half way through a second, as JWT counts them."""
    now = [int(time.time()) + 0.5]
    monkeypatch.setattr(time, "time", lambda: now[0])
    return now


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _signup(client, email="me@example.com", password="first-pass") -> str:
    r = client.post(f"{API}/signup", json={"email": email, "password": password})
    assert r.status_code == 201, r.text
    return r.json()["access_token"]


def _login(client, email="me@example.com", password="first-pass") -> str:
    r = client.post(f"{API}/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _lets_in(client, token: str) -> bool:
    r = client.get(f"{API}/me", headers=_bearer(token))
    assert r.status_code in (200, 401), r.text
    return r.status_code == 200


def _end_all(client, token: str):
    return client.post(f"{API}/sessions/end-all", headers=_bearer(token))


def _change(client, token: str, current: str, new: str):
    return client.post(f"{API}/password", headers=_bearer(token), json={"current_password": current, "new_password": new})


def _oauth_only(email="oauth@example.com") -> str:
    """An account that signs in with GitHub, and a token for it."""
    with session_scope() as db:
        user = service.upsert_oauth_user(db, email=email, provider="github", name=None, avatar_url=None)
        return service.issue_token(user)


# --------------------------------------------------------------------------- #
# Signing out ends this token on the server
# --------------------------------------------------------------------------- #


def test_signing_out_ends_that_token_and_only_that_one(client, clock):
    here, there = _signup(client), _login(client)
    assert here != there  # two sign-ins in one second are still two sessions

    r = client.post(f"{API}/logout", headers=_bearer(here))
    assert r.status_code == 200 and r.json()["message"] == "Signed out."
    assert not _lets_in(client, here)
    assert _lets_in(client, there)


def test_signing_out_answers_the_same_with_any_token_or_none(client):
    token = _signup(client)
    client.post(f"{API}/logout", headers=_bearer(token))
    for headers in ({}, _bearer("not.a.jwt"), _bearer(token)):  # none, junk, already ended
        r = client.post(f"{API}/logout", headers=headers)
        assert r.status_code == 200 and r.json()["message"] == "Signed out."


def test_two_sign_outs_of_one_token_at_once_both_answer(client, monkeypatch):
    token = _signup(client)
    with session_scope() as db:
        user = service.account_for_token(db, token)
    # Both requests found the token live before either had written it down.
    monkeypatch.setattr(service, "account_for_token", lambda db, token: user)
    for _ in range(2):
        assert client.post(f"{API}/logout", headers=_bearer(token)).status_code == 200
    monkeypatch.undo()
    assert not _lets_in(client, token)


def test_an_ended_token_keeps_no_copy_and_no_other_spelling_of_it_works(client):
    token = _signup(client)
    client.post(f"{API}/logout", headers=_bearer(token))
    with session_scope() as db:
        (row,) = db.scalars(select(EndedSession)).all()
        assert row.digest == security.token_digest(token) and token not in row.digest
        assert row.expires_at == jwt.decode(token, options={"verify_signature": False})["exp"]
    # The signature still verifies with padding added; that copy is ended too.
    assert security.read_token(token + "=") is not None
    assert not _lets_in(client, token + "=")


def test_ended_tokens_are_forgotten_once_they_would_have_expired(client):
    old, fresh = _signup(client), _login(client)
    with session_scope() as db:
        user_id = db.scalars(select(User.id)).one()
        db.add(EndedSession(digest="0" * 64, user_id=user_id, expires_at=int(time.time()) - 1))
    client.post(f"{API}/logout", headers=_bearer(old))
    with session_scope() as db:
        assert db.scalars(select(EndedSession.digest)).all() == [security.token_digest(old)]
    assert _lets_in(client, fresh)


def test_tokens_issued_before_this_change_still_work_and_can_be_ended(client):
    """The hosted site must not sign everyone out: a token as the old code made
    it (no ``jti``, times from datetimes) is good until it expires."""
    _signup(client)
    with session_scope() as db:
        user = db.scalars(select(User)).one()
        now = datetime.now(timezone.utc)
        claims = {
            "sub": user.id, "iat": now, "exp": now + timedelta(days=7), "type": "access",
            "cred": security.credential_stamp(user.password_hash, user.email_verified),
        }
    old = jwt.encode(claims, SECRET, algorithm="HS256")
    assert _lets_in(client, old)
    client.post(f"{API}/logout", headers=_bearer(old))
    assert not _lets_in(client, old)


# --------------------------------------------------------------------------- #
# Signing out everywhere
# --------------------------------------------------------------------------- #


def test_signing_out_everywhere_ends_every_token_from_before(client):
    first, second = _signup(client), _login(client)
    r = _end_all(client, second)
    assert r.status_code == 200, r.text
    assert not _lets_in(client, first) and not _lets_in(client, second)  # this device too
    assert _lets_in(client, _login(client))


def test_a_sign_in_in_the_same_second_works(client, clock):
    """JWT counts whole seconds: a token from before and one from after the
    call can carry the same time. The one from after must still work."""
    before = _signup(client)
    assert _end_all(client, before).status_code == 200
    after = _login(client)
    assert not _lets_in(client, before)
    assert _lets_in(client, after)
    assert jwt.decode(after, options={"verify_signature": False})["iat"] == int(clock[0]) + 1


def test_signing_out_everywhere_again_moves_the_mark_on(client, clock):
    token = _signup(client)
    _end_all(client, token)
    clock[0] += 5
    token = _login(client)
    assert _end_all(client, token).status_code == 200
    assert not _lets_in(client, token)
    assert _lets_in(client, _login(client))


def test_signing_out_everywhere_needs_a_signed_in_caller(client):
    assert _end_all(client, "not.a.jwt").status_code == 401
    assert client.post(f"{API}/sessions/end-all").status_code == 401


# --------------------------------------------------------------------------- #
# One place decides
# --------------------------------------------------------------------------- #


def _sign_out(client, token):
    client.post(f"{API}/logout", headers=_bearer(token))


def _sign_out_everywhere(client, token):
    _end_all(client, token)


def _password_changed_elsewhere(client, token):
    _change(client, _login(client), "first-pass", "second-pass")


WAYS_IN = {
    "signed-in route": lambda client, token: _lets_in(client, token),
    "member route guard": lambda client, token: client.post(
        "/api/v1/ingest/uploads", headers=_bearer(token), json={"filename": "a.txt", "size": 3}
    ).status_code == 201,
    "decode_token": lambda client, token: security.decode_token(token) is not None,
    "token_is_current": lambda client, token: service.token_is_current(token),
}


@pytest.mark.parametrize("end", [_sign_out, _sign_out_everywhere, _password_changed_elsewhere])
def test_every_way_in_refuses_an_ended_token(client, end):
    token = _signup(client)
    assert {name: way(client, token) for name, way in WAYS_IN.items()} == dict.fromkeys(WAYS_IN, True)
    end(client, token)
    assert {name: way(client, token) for name, way in WAYS_IN.items()} == dict.fromkeys(WAYS_IN, False)


def _statements(client, token: str) -> list[str]:
    seen: list[str] = []

    def note(conn, cursor, statement, parameters, context, executemany):
        seen.append(statement)

    engine = get_engine()
    event.listen(engine, "before_cursor_execute", note)
    try:
        assert _lets_in(client, token)
    finally:
        event.remove(engine, "before_cursor_execute", note)
    return seen


def test_a_signed_in_request_reads_the_account_in_one_statement(monkeypatch, database_url):
    """Account, whether this token was signed out, and the account's mark: one
    round trip. With the admin named in the settings, knowing whether the
    caller is the admin costs nothing more."""
    with _client(monkeypatch, database_url, admin_emails="boss@example.com") as client:
        token = _signup(client, "boss@example.com")
        _end_all(client, token)  # so that the mark is there to be read
        assert len(_statements(client, _login(client, "boss@example.com"))) == 1
    reset_settings_cache()
    reset_engine()


def test_the_first_account_rule_costs_one_more_statement(client):
    assert len(_statements(client, _signup(client))) == 2


def test_a_failing_account_lookup_lets_nobody_in(client, monkeypatch):
    token = _signup(client)

    def broken(db, token):
        raise RuntimeError("database down")

    monkeypatch.setattr(service, "account_for_token", broken)
    # Not 401: that would tell the browser its sign-in has ended, and it would drop it.
    assert client.get(f"{API}/me", headers=_bearer(token)).status_code == 503
    assert service.token_is_current(token) is False


# --------------------------------------------------------------------------- #
# Changing the password
# --------------------------------------------------------------------------- #


def test_changing_the_password_keeps_this_device_and_ends_the_rest(client):
    here, there = _signup(client), _login(client)
    r = _change(client, here, "first-pass", "second-pass")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["user"]["has_password"] is True
    assert _lets_in(client, body["access_token"])
    assert not _lets_in(client, here) and not _lets_in(client, there)
    assert client.post(f"{API}/login", json={"email": "me@example.com", "password": "first-pass"}).status_code == 401
    assert _lets_in(client, _login(client, password="second-pass"))


def test_a_wrong_current_password_changes_nothing(client, monkeypatch):
    token = _signup(client)
    checks: list[bytes] = []
    real = bcrypt.checkpw
    monkeypatch.setattr(security.bcrypt, "checkpw", lambda pw, hashed: checks.append(hashed) or real(pw, hashed))

    r = _change(client, token, "not-my-pass", "second-pass")
    assert (r.status_code, r.json()["code"]) == (401, "invalid_credentials")
    assert r.json()["message"] == "That is not your current password."
    assert len(checks) == 1  # one bcrypt check, as at sign-in
    assert _lets_in(client, token)
    assert _login(client)


@pytest.mark.parametrize("new, code", [
    ("short", "validation_error"),  # the sign-up minimum
    ("        ", "password_blank"),
    ("a" * 73, "password_too_long"),
])
def test_the_new_password_follows_the_sign_up_rules(client, new, code):
    token = _signup(client)
    r = _change(client, token, "first-pass", new)
    assert (r.status_code, r.json()["code"]) == (422, code)
    assert _lets_in(client, token)


def test_an_account_without_a_password_is_told_so(client):
    token = _oauth_only()
    r = _change(client, token, "anything", "second-pass")
    assert (r.status_code, r.json()["code"]) == (400, "no_password")
    assert "Google or GitHub" in r.json()["message"]
    assert _lets_in(client, token)


def test_changing_the_password_needs_a_signed_in_caller(client):
    _signup(client)
    assert client.post(f"{API}/password", json={"current_password": "first-pass", "new_password": "second-pass"}).status_code == 401


def test_has_password_says_how_the_account_signs_in(client):
    me = client.get(f"{API}/me", headers=_bearer(_signup(client))).json()["user"]
    assert me["has_password"] is True
    me = client.get(f"{API}/me", headers=_bearer(_oauth_only())).json()["user"]
    assert me["has_password"] is False


# --------------------------------------------------------------------------- #
# Nobody touches another account's sessions
# --------------------------------------------------------------------------- #


def test_nothing_here_reaches_another_account(client):
    mine, theirs = _signup(client), _signup(client, "them@example.com", "their-pass")
    with session_scope() as db:
        their_id = db.scalars(select(User.id).where(User.email == "them@example.com")).one()

    # Nothing takes an account id: one sent along is ignored.
    assert client.post(f"{API}/sessions/end-all", params={"user_id": their_id}, headers=_bearer(mine)).status_code == 200
    assert _lets_in(client, theirs)
    mine = _login(client)
    assert _change(client, mine, "first-pass", "second-pass").status_code == 200
    assert _lets_in(client, theirs)
    client.post(f"{API}/logout", headers=_bearer(mine))
    assert _lets_in(client, theirs)
    # No route lists sessions, anyone's.
    paths = client.get("/openapi.json").json()["paths"]
    assert not [p for p in paths if "session" in p and p != f"{API}/sessions/end-all"]


# --------------------------------------------------------------------------- #
# Who the admin is
# --------------------------------------------------------------------------- #


def _is_admin(client, email, password="password1") -> bool:
    r = client.post(f"{API}/signup", json={"email": email, "password": password})
    assert r.status_code == 201, r.text
    return r.json()["user"]["is_admin"]


def test_the_named_addresses_are_the_admins(monkeypatch, database_url):
    with _client(monkeypatch, database_url, admin_emails=" Boss@Example.COM ,, deputy@EXAMPLE.com ,") as client:
        assert _is_admin(client, "first@example.com") is False  # the first-account rule is off
        assert _is_admin(client, "boss@example.com") is True
        assert _is_admin(client, "deputy@example.com") is True
        assert _is_admin(client, "fourth@example.com") is False
        member = _login(client, "first@example.com", "password1")
        assert client.get("/api/v1/models/providers", headers=_bearer(member)).status_code == 403
    reset_settings_cache()
    reset_engine()


def test_without_named_addresses_the_first_account_is_admin(client):
    assert get_settings().auth.admin_emails == ""
    assert _is_admin(client, "first@example.com") is True
    assert _is_admin(client, "second@example.com") is False


def test_named_addresses_are_stored_the_way_accounts_are():
    settings = AuthSettings(admin_emails=" User@ＥXAMPLE.com ,\tB@Example.Com,")
    assert settings.admin_emails == "user@example.com,b@example.com"
    assert AuthSettings().admin_emails == ""


def test_an_entry_that_is_not_an_address_stops_the_start(monkeypatch):
    monkeypatch.setenv("RAG_AUTH__ADMIN_EMAILS", "boss@example.com,boss.example.com")
    reset_settings_cache()
    with pytest.raises(ValidationError, match="RAG_AUTH__ADMIN_EMAILS: entry 2 is not an email address"):
        get_settings()
    reset_settings_cache()


def test_with_named_admins_checking_needs_no_database(monkeypatch):
    """``can_administer`` has the account in hand; it reads nothing more."""
    monkeypatch.setattr(get_settings().auth, "admin_emails", "boss@example.com")

    def no_database():
        raise AssertionError("opened a database session")

    monkeypatch.setattr("src.db.session.session_scope", no_database)
    assert service.is_admin(User(id="x", email="boss@example.com")) is True
    assert service.is_admin(User(id="y", email="other@example.com")) is False


# --------------------------------------------------------------------------- #
# Wired together with the rest: the limiter, and what a start-up error prints
# --------------------------------------------------------------------------- #


def test_tries_at_the_current_password_are_counted(client):
    """Each try is a guess, so an account gets ten in a quarter of an hour."""
    token = _signup(client)
    for _ in range(10):
        assert _change(client, token, "not-it-at-all", "second-pass").status_code == 401
    refused = _change(client, token, "first-pass", "second-pass")  # even the right one, now
    assert refused.status_code == 429 and refused.json()["code"] == "too_many_requests"
    assert int(refused.headers["Retry-After"]) > 0
    assert _lets_in(client, token) and _login(client)  # nothing changed


def test_two_first_marks_at_once_both_end_every_session(client, monkeypatch):
    token = _signup(client)
    with session_scope() as db:
        user_id = db.scalar(select(User.id))
        service.end_every_session(db, user_id)  # the request that got there first
    with session_scope() as db:
        real, asked = db.get, []

        def blind_once(model, key, **kwargs):
            # The look-up of the request that lost: no mark yet, as far as it can see.
            asked.append(model)
            return None if len(asked) == 1 else real(model, key, **kwargs)

        monkeypatch.setattr(db, "get", blind_once)
        service.end_every_session(db, user_id)
    assert len(asked) == 2
    with session_scope() as db:
        assert db.scalar(select(SessionCutoff.not_before)) > time.time()
    assert not _lets_in(client, token)


def test_a_setting_that_fails_is_named_but_not_quoted(monkeypatch):
    """The error at start-up must not print the signing secret or the mail password."""
    weak, mail = "short" + "-but-" + "private", "mail-" + "pass-" + "phrase"
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", weak)
    monkeypatch.setenv("RAG_AUTH__SMTP_PASSWORD", mail)
    reset_settings_cache()
    with pytest.raises(ValidationError) as info:
        get_settings()
    reset_settings_cache()
    shown = str(info.value)
    assert "RAG_AUTH__JWT_SECRET" in shown and weak not in shown and mail not in shown


def test_signing_out_everywhere_twice_in_a_second_ends_what_was_issued_between(client, clock):
    first = _signup(client)
    assert _end_all(client, first).status_code == 200
    between = _login(client)  # the same second: issued at the mark
    assert _lets_in(client, between)
    assert _end_all(client, between).status_code == 200  # pressed again, still the same second
    assert not _lets_in(client, between) and not _lets_in(client, first)
    assert _lets_in(client, _login(client))  # and signing in straight after still works
