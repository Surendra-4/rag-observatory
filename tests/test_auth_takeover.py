"""Who owns an address that was signed up with a password but never proved.

Sign-up does not check the email, so anyone can register someone else's
address. When the real owner later signs in with Google or GitHub, the account
goes to them and whatever the first person set stops working. No network: the
provider is stubbed.
"""

from __future__ import annotations

from typing import Iterator

import pytest
from fastapi.testclient import TestClient

import src.auth.oauth as oauth_mod
from src.api.app import create_app
from src.auth.oauth import OAuthUser
from src.auth.security import create_access_token
from src.config import reset_settings_cache
from src.db.session import reset_engine

API = "/api/v1/auth"


@pytest.fixture
def client(temp_dir, monkeypatch, database_url) -> Iterator[TestClient]:
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("VFR_AUTH__REQUIRED", "true")
    monkeypatch.setenv("VFR_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("VFR_AUTH__GITHUB_CLIENT_ID", "hid")
    monkeypatch.setenv("VFR_AUTH__GITHUB_CLIENT_SECRET", "hsecret")
    monkeypatch.setenv("VFR_AUTH__PUBLIC_BASE_URL", "https://api.example.com")
    monkeypatch.setenv("VFR_AUTH__FRONTEND_URL", "https://app.example.com")
    reset_settings_cache()
    reset_engine()
    with TestClient(create_app(init_pipeline=False), follow_redirects=False) as c:
        yield c
    reset_settings_cache()
    reset_engine()


@pytest.fixture
def outbox(monkeypatch) -> dict[str, str]:
    sent: dict[str, str] = {}
    monkeypatch.setattr("src.api.routes.auth.send_password_reset", lambda email, token: sent.update({email: token}))
    return sent


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _signup(client, email: str, password: str):
    return client.post(f"{API}/signup", json={"email": email, "password": password})


def _login(client, email: str, password: str):
    return client.post(f"{API}/login", json={"email": email, "password": password})


def _me(client, token: str):
    return client.get(f"{API}/me", headers=_bearer(token))


def _github_sign_in(client, monkeypatch, email: str) -> str:
    """Sign in through the callback as the owner of ``email``; return the token."""
    monkeypatch.setattr(oauth_mod, "exchange_code", lambda provider, code: "tok")
    monkeypatch.setattr(oauth_mod, "fetch_user", lambda provider, token: OAuthUser(email=email, name="Owner"))
    client.cookies.set("vfr_oauth_state", "s")
    r = client.get(f"{API}/github/callback", params={"code": "c", "state": "s"})
    assert r.status_code == 307 and "#access_token=" in r.headers["location"], r.headers["location"]
    return r.headers["location"].split("#access_token=")[1]


def _reset(client, outbox, email: str, password: str) -> dict:
    assert client.post(f"{API}/reset/request", json={"email": email}).status_code == 200
    r = client.post(f"{API}/reset/confirm", json={"token": outbox[email], "password": password})
    assert r.status_code == 200
    return r.json()


def test_oauth_sign_in_takes_back_an_address_someone_else_registered(client, monkeypatch):
    stranger = _signup(client, "owner@example.com", "stranger-pass").json()
    assert stranger["user"]["email_verified"] is False
    assert stranger["user"]["is_admin"] is True  # first account on the instance

    owner_token = _github_sign_in(client, monkeypatch, "owner@example.com")

    # Nothing the stranger holds works any more: not the password, not the token.
    assert _login(client, "owner@example.com", "stranger-pass").status_code == 401
    assert _me(client, stranger["access_token"]).status_code == 401

    # The owner has the same account, admin rights included.
    me = _me(client, owner_token).json()["user"]
    assert me["id"] == stranger["user"]["id"]
    assert me["email_verified"] is True and me["is_admin"] is True


def test_a_pending_reset_link_dies_with_the_takeover(client, monkeypatch, outbox):
    _signup(client, "owner@example.com", "stranger-pass")
    client.post(f"{API}/reset/request", json={"email": "owner@example.com"})
    _github_sign_in(client, monkeypatch, "owner@example.com")
    r = client.post(f"{API}/reset/confirm", json={"token": outbox["owner@example.com"], "password": "new-pass-1"})
    assert r.status_code == 400


def test_linking_a_proven_account_keeps_its_password_and_sessions(client, monkeypatch, outbox):
    _signup(client, "owner@example.com", "first-pass")
    after_reset = _reset(client, outbox, "owner@example.com", "owner-pass")
    assert after_reset["user"]["email_verified"] is True  # the reset link proved the address

    _github_sign_in(client, monkeypatch, "owner@example.com")
    assert _login(client, "owner@example.com", "owner-pass").status_code == 200
    assert _me(client, after_reset["access_token"]).status_code == 200


def test_password_reset_signs_out_older_tokens(client, outbox):
    before = _signup(client, "owner@example.com", "first-pass").json()["access_token"]
    after = _reset(client, outbox, "owner@example.com", "second-pass")["access_token"]
    assert _me(client, before).status_code == 401
    assert _me(client, after).status_code == 200


def test_after_oauth_the_address_cannot_be_claimed_with_a_password(client, monkeypatch, outbox):
    token = _github_sign_in(client, monkeypatch, "owner@example.com")
    assert _signup(client, " Owner@Example.COM ", "stranger-pass").status_code == 409
    assert _login(client, "owner@example.com", "stranger-pass").status_code == 401

    # A reset goes to the address the provider proved, so only its owner can use it.
    client.post(f"{API}/reset/request", json={"email": "OWNER@example.com"})
    assert list(outbox) == ["owner@example.com"]
    assert _me(client, token).status_code == 200


def test_a_token_without_the_credential_stamp_is_refused(client):
    """Tokens are only good for the credentials they were issued against; one
    that does not say which is not trusted."""
    user = _signup(client, "owner@example.com", "first-pass").json()["user"]
    assert _me(client, create_access_token(user["id"])).status_code == 401
