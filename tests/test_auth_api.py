"""Email/password auth API tests. Temp SQLite; no network."""

from __future__ import annotations

from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.db.session import reset_engine


@pytest.fixture
def client(temp_dir, monkeypatch, database_url) -> Iterator[TestClient]:
    monkeypatch.setenv("DATABASE_URL", database_url)
    reset_engine()
    app = create_app(init_pipeline=False)
    with TestClient(app) as c:
        yield c
    reset_engine()


def _signup(client, email="user@example.com", password="hunter2pass", name="User"):
    return client.post("/api/v1/auth/signup", json={"email": email, "password": password, "name": name})


# --------------------------------------------------------------------------- #
# Providers
# --------------------------------------------------------------------------- #


def test_providers_password_only_by_default(client):
    r = client.get("/api/v1/auth/providers")
    assert r.status_code == 200
    body = r.json()
    assert body["password"] is True
    assert body["google"] is False and body["github"] is False
    assert body["auth_required"] is False


# --------------------------------------------------------------------------- #
# Signup / login
# --------------------------------------------------------------------------- #


def test_signup_returns_token_and_user(client):
    r = _signup(client)
    assert r.status_code == 201
    body = r.json()
    assert body["token_type"] == "bearer"
    assert body["access_token"]
    assert body["user"]["email"] == "user@example.com"
    assert "password_hash" not in body["user"]


def test_a_character_nobody_can_see_is_left_out_of_a_name(client):
    """PostgreSQL stores no text that holds a NUL, and said so to whoever signed up."""
    names = {"one": "A\x00da", "two": "\x00"}
    made = {who: _signup(client, email=f"{who}@example.com", name=name).json() for who, name in names.items()}
    assert {who: answer["user"]["name"] for who, answer in made.items()} == {"one": "Ada", "two": "two"}


def test_signup_duplicate_email_409(client):
    _signup(client)
    r = _signup(client)
    assert r.status_code == 409
    assert r.json()["code"] == "email_taken"


def test_signup_short_password_422(client):
    r = client.post("/api/v1/auth/signup", json={"email": "x@example.com", "password": "short"})
    assert r.status_code == 422


def test_login_success_and_failure(client):
    _signup(client, email="a@example.com", password="correct-horse")
    ok = client.post("/api/v1/auth/login", json={"email": "a@example.com", "password": "correct-horse"})
    assert ok.status_code == 200
    assert ok.json()["access_token"]

    bad = client.post("/api/v1/auth/login", json={"email": "a@example.com", "password": "wrong"})
    assert bad.status_code == 401
    assert bad.json()["code"] == "invalid_credentials"

    missing = client.post("/api/v1/auth/login", json={"email": "nope@example.com", "password": "whatever"})
    assert missing.status_code == 401


# --------------------------------------------------------------------------- #
# me / auth guard
# --------------------------------------------------------------------------- #


def test_me_requires_token(client):
    assert client.get("/api/v1/auth/me").status_code == 401


def test_me_with_token(client):
    token = _signup(client).json()["access_token"]
    r = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200
    assert r.json()["user"]["email"] == "user@example.com"


def test_me_rejects_garbage_token(client):
    r = client.get("/api/v1/auth/me", headers={"Authorization": "Bearer not.a.jwt"})
    assert r.status_code == 401


# --------------------------------------------------------------------------- #
# Password reset
# --------------------------------------------------------------------------- #


def test_reset_flow_end_to_end(client, monkeypatch):
    sent = {}
    monkeypatch.setattr("src.api.routes.auth.send_password_reset", lambda email, token: sent.update({email: token}))
    _signup(client, email="r@example.com", password="old-password-1")
    assert client.post("/api/v1/auth/reset/request", json={"email": "r@example.com"}).status_code == 200

    conf = client.post(
        "/api/v1/auth/reset/confirm", json={"token": sent["r@example.com"], "password": "new-password-2"},
    )
    assert conf.status_code == 200
    assert conf.json()["access_token"]

    # old password no longer works; new one does
    assert client.post("/api/v1/auth/login", json={"email": "r@example.com", "password": "old-password-1"}).status_code == 401
    assert client.post("/api/v1/auth/login", json={"email": "r@example.com", "password": "new-password-2"}).status_code == 200


def test_reset_request_never_reveals_the_link_or_the_account(client):
    """Without SMTP the link goes to the server log, never to the caller."""
    _signup(client, email="r@example.com", password="old-password-1")
    known = client.post("/api/v1/auth/reset/request", json={"email": "r@example.com"}).json()
    unknown = client.post("/api/v1/auth/reset/request", json={"email": "ghost@example.com"}).json()
    assert "token=" not in str(known)
    known.pop("request_id"), unknown.pop("request_id")
    assert known == unknown


def test_reset_work_happens_after_the_response(temp_dir, monkeypatch):
    """Looking the account up, writing the token or sending mail inside the
    request would make it slower when the account exists, and as slow as the
    database or mail server."""
    from src.auth import service

    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{temp_dir}/auth.db")
    reset_engine()
    events: list[str] = []
    app = create_app(init_pipeline=False)

    async def recording(scope, receive, send):
        async def send_and_note(message):
            await send(message)
            if message["type"] == "http.response.body" and not message.get("more_body"):
                events.append("response")

        await app(scope, receive, send_and_note if scope["type"] == "http" else send)

    real_begin = service.begin_password_reset

    def noted_begin(db, email):
        events.append("lookup")
        return real_begin(db, email)

    monkeypatch.setattr(service, "begin_password_reset", noted_begin)
    monkeypatch.setattr("src.api.routes.auth.send_password_reset", lambda email, token: events.append("mail"))
    with TestClient(recording) as c:
        _signup(c, email="r@example.com", password="old-password-1")
        events.clear()
        assert c.post("/api/v1/auth/reset/request", json={"email": "r@example.com"}).status_code == 200
        known, events[:] = list(events), []
        assert c.post("/api/v1/auth/reset/request", json={"email": "ghost@example.com"}).status_code == 200
    reset_engine()
    assert known == ["response", "lookup", "mail"]
    assert events == ["response", "lookup"]


def test_reset_request_looks_the_same_when_mail_fails(client, monkeypatch, caplog):
    """Same status and body for a known address, an unknown one, and a broken
    mail server; the failure is only in the server log, without its text."""

    def broken(email, token):
        raise OSError(f"mail server down while sending token {token}")

    monkeypatch.setattr("src.api.routes.auth.send_password_reset", broken)
    _signup(client, email="r@example.com", password="old-password-1")
    known = client.post("/api/v1/auth/reset/request", json={"email": "r@example.com"})
    unknown = client.post("/api/v1/auth/reset/request", json={"email": "ghost@example.com"})
    assert known.status_code == unknown.status_code == 200
    a, b = known.json(), unknown.json()
    a.pop("request_id"), b.pop("request_id")
    assert a == b
    assert "could not be sent (OSError)" in caplog.text
    assert "mail server down" not in caplog.text


def test_reset_mail_goes_to_the_stored_address(client, monkeypatch):
    """Not to whatever spelling the caller typed."""
    sent = {}
    monkeypatch.setattr("src.api.routes.auth.send_password_reset", lambda email, token: sent.update({email: token}))
    _signup(client, email="r@example.com", password="old-password-1")
    client.post("/api/v1/auth/reset/request", json={"email": " R@Example.COM "})
    assert list(sent) == ["r@example.com"]


def test_reset_confirm_bad_token(client):
    r = client.post("/api/v1/auth/reset/confirm", json={"token": "invalidtoken", "password": "whatever12"})
    assert r.status_code == 400
    assert r.json()["code"] in ("invalid_reset", "expired_reset")


# --------------------------------------------------------------------------- #
# Per-user stats
# --------------------------------------------------------------------------- #


def test_stats_get_and_reset(client):
    token = _signup(client).json()["access_token"]
    h = {"Authorization": f"Bearer {token}"}
    r = client.get("/api/v1/auth/me/stats", headers=h)
    assert r.status_code == 200
    assert r.json()["stats"]["searches"] == 0

    rr = client.post("/api/v1/auth/me/stats/reset", headers=h)
    assert rr.status_code == 200
    assert rr.json()["stats"]["reset_at"] is not None


def test_stats_requires_auth(client):
    assert client.get("/api/v1/auth/me/stats").status_code == 401


# --------------------------------------------------------------------------- #
# OpenAPI
# --------------------------------------------------------------------------- #


def test_auth_routes_in_openapi(client):
    paths = client.get("/openapi.json").json()["paths"]
    for p in ["/api/v1/auth/signup", "/api/v1/auth/login", "/api/v1/auth/me",
              "/api/v1/auth/reset/request", "/api/v1/auth/providers"]:
        assert p in paths
