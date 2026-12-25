"""OAuth (Google/GitHub) flow tests. No real provider calls."""

from __future__ import annotations

import re
import traceback
from typing import Iterator
from urllib.parse import parse_qs, urlsplit

import pytest
import requests
from fastapi.testclient import TestClient

import src.auth.oauth as oauth_mod
from src.api.app import create_app
from src.auth.oauth import OAuthUser
from src.config import reset_settings_cache
from src.db.session import reset_engine


@pytest.fixture
def client(temp_dir, monkeypatch) -> Iterator[TestClient]:
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{temp_dir}/oauth.db")
    # Configure both providers + a known public/frontend URL.
    monkeypatch.setenv("RAG_AUTH__GOOGLE_CLIENT_ID", "gid")
    monkeypatch.setenv("RAG_AUTH__GOOGLE_CLIENT_SECRET", "gsecret")
    monkeypatch.setenv("RAG_AUTH__GITHUB_CLIENT_ID", "hid")
    monkeypatch.setenv("RAG_AUTH__GITHUB_CLIENT_SECRET", "hsecret")
    monkeypatch.setenv("RAG_AUTH__PUBLIC_BASE_URL", "https://api.example.com")
    monkeypatch.setenv("RAG_AUTH__FRONTEND_URL", "https://app.example.com")
    reset_settings_cache()
    reset_engine()
    app = create_app(init_pipeline=False)
    # Don't auto-follow the external provider redirect.
    with TestClient(app, follow_redirects=False) as c:
        yield c
    reset_settings_cache()
    reset_engine()


# --------------------------------------------------------------------------- #
# authorize_url builder (unit)
# --------------------------------------------------------------------------- #


def test_authorize_url_contains_required_params(client):
    url = oauth_mod.authorize_url("google", "state123")
    assert url.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
    assert "client_id=gid" in url
    assert "state=state123" in url
    assert "redirect_uri=https%3A%2F%2Fapi.example.com%2Fapi%2Fv1%2Fauth%2Fgoogle%2Fcallback" in url


def test_each_provider_is_asked_only_for_who_is_signing_in(client):
    """The address and name, read once: no access that outlasts the sign-in."""
    google = parse_qs(urlsplit(oauth_mod.authorize_url("google", "s")).query)
    assert google["scope"] == ["openid email profile"]
    assert "access_type" not in google
    assert google["prompt"] == ["select_account"]

    github = parse_qs(urlsplit(oauth_mod.authorize_url("github", "s")).query)
    assert github["scope"] == ["read:user user:email"]
    assert set(github) == {"client_id", "redirect_uri", "scope", "state", "response_type"}


def test_redirect_uri(client):
    assert oauth_mod.redirect_uri_for("github") == "https://api.example.com/api/v1/auth/github/callback"


# --------------------------------------------------------------------------- #
# providers + start
# --------------------------------------------------------------------------- #


def test_providers_reflect_configuration(client):
    body = client.get("/api/v1/auth/providers").json()
    assert body["google"] is True and body["github"] is True


def test_oauth_start_redirects_with_state_cookie(client):
    r = client.get("/api/v1/auth/google")
    assert r.status_code == 307
    assert r.headers["location"].startswith("https://accounts.google.com/")
    assert "rag_oauth_state" in r.headers.get("set-cookie", "")


def test_oauth_start_unknown_provider_404(client):
    assert client.get("/api/v1/auth/notaprovider").status_code == 404


def test_oauth_start_unconfigured_503(client, monkeypatch):
    monkeypatch.delenv("RAG_AUTH__GOOGLE_CLIENT_ID", raising=False)
    monkeypatch.delenv("RAG_AUTH__GOOGLE_CLIENT_SECRET", raising=False)
    reset_settings_cache()
    assert client.get("/api/v1/auth/google").status_code == 503


# --------------------------------------------------------------------------- #
# callback
# --------------------------------------------------------------------------- #


def test_callback_happy_path_creates_user_and_redirects(client, monkeypatch):
    monkeypatch.setattr(oauth_mod, "exchange_code", lambda provider, code: "tok")
    monkeypatch.setattr(
        oauth_mod, "fetch_user",
        lambda provider, token: OAuthUser(email="oauth@example.com", name="OAuth User", avatar_url="http://a/x.png"),
    )
    client.cookies.set("rag_oauth_state", "s1")
    r = client.get("/api/v1/auth/github/callback", params={"code": "c", "state": "s1"})
    assert r.status_code == 307
    loc = r.headers["location"]
    assert loc.startswith("https://app.example.com/auth/callback#access_token=")

    # The user now exists and can be fetched with the issued token.
    token = loc.split("#access_token=")[1]
    me = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["user"]["email"] == "oauth@example.com"
    assert me.json()["user"]["provider"] == "github"


TAB = "0123456789abcdef" * 3


def _state_cookie(response) -> str:
    """The cookie as the browser keeps it. Not from the client: it is `Secure`, and the test speaks plain HTTP."""
    return response.headers["set-cookie"].split(";")[0].removeprefix("rag_oauth_state=")


def test_the_answer_brings_back_the_value_of_the_tab_that_asked(client, monkeypatch):
    """The page takes a token only with it, so a link with someone else's token signs nobody in."""
    monkeypatch.setattr(oauth_mod, "exchange_code", lambda provider, code: "tok")
    monkeypatch.setattr(oauth_mod, "fetch_user", lambda provider, token: OAuthUser(email="oauth@example.com"))
    start = client.get("/api/v1/auth/google", params={"tab": TAB})
    assert start.status_code == 307
    to_google = start.headers["location"]
    assert TAB not in to_google  # nobody but this server and the tab knows it
    state = parse_qs(urlsplit(to_google).query)["state"][0]
    assert _state_cookie(start) == f"{state}.{TAB}"
    assert "httponly" in start.headers["set-cookie"].lower()

    client.cookies.set("rag_oauth_state", _state_cookie(start))
    r = client.get("/api/v1/auth/google/callback", params={"code": "c", "state": state})
    page, _, fragment = r.headers["location"].partition("#")
    answer = parse_qs(fragment)
    assert page == "https://app.example.com/auth/callback"
    assert set(answer) == {"access_token", "tab"} and answer["tab"] == [TAB]
    assert client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {answer['access_token'][0]}"}).status_code == 200
    assert "Max-Age=0" in r.headers["set-cookie"]


@pytest.mark.parametrize("state", [TAB, f"s1.{TAB}", "s1.", "", "."])
def test_the_value_of_the_tab_does_not_stand_in_for_the_state(client, monkeypatch, state):
    monkeypatch.setattr(oauth_mod, "exchange_code", lambda provider, code: pytest.fail("Google was asked"))
    client.cookies.set("rag_oauth_state", f"s1.{TAB}")
    r = client.get("/api/v1/auth/google/callback", params={"code": "c", "state": state})
    assert r.headers["location"] == "https://app.example.com/login?error=state_mismatch"


@pytest.mark.parametrize("tab", ["", "short", "a" * 65, "a" * 20 + "&access_token=x", "a" * 20 + ";", "a" * 20 + "\n"])
def test_a_tab_value_that_could_change_the_cookie_or_the_address_is_refused(client, tab):
    r = client.get("/api/v1/auth/google", params={"tab": tab})
    assert r.status_code == 422 and "set-cookie" not in r.headers


def test_callback_state_mismatch_redirects_to_login_error(client):
    client.cookies.set("rag_oauth_state", "good")
    r = client.get("/api/v1/auth/google/callback", params={"code": "c", "state": "bad"})
    assert r.status_code == 307
    assert "error=state_mismatch" in r.headers["location"]


def test_a_sign_in_begun_before_the_cookie_had_its_name_comes_to_its_end(client, monkeypatch):
    """It is under way while the server is updated, and comes back with the old cookie. The page takes a token only in
    a tab that holds the value beside it, and the page it began on gave its tab none: so the tab gets one on the way."""
    monkeypatch.setattr(oauth_mod, "exchange_code", lambda provider, code: "tok")
    monkeypatch.setattr(oauth_mod, "fetch_user", lambda provider, token: OAuthUser(email="oauth@example.com"))
    client.cookies.set("vfr_oauth_state", "s1")
    r = client.get("/api/v1/auth/google/callback", params={"code": "c", "state": "s1"})
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    kept = re.search(r'sessionStorage\.setItem\("rag_oauth_tab", "([\w-]{16,})"\)', r.text)
    address = re.search(r'location\.replace\("https://app\.example\.com/auth/callback#([^"]+)"\)', r.text)
    assert kept and address
    answer = parse_qs(address[1])
    assert answer["tab"] == [kept[1]]
    assert client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {answer['access_token'][0]}"}).status_code == 200
    assert "vfr_oauth_state=" in r.headers["set-cookie"]  # good for one try, as ever


@pytest.mark.parametrize("cookies, state", [
    ({"vfr_oauth_state": "s1"}, "s2"),
    ({"vfr_oauth_state": "s1"}, ""),
    ({"vfr_oauth_state": "s1", "rag_oauth_state": "s2"}, "s1"),  # the newer sign-in is the one that counts
])
def test_the_old_cookie_lets_in_no_other_answer(client, monkeypatch, cookies, state):
    monkeypatch.setattr(oauth_mod, "exchange_code", lambda provider, code: pytest.fail("Google was asked"))
    for name, value in cookies.items():
        client.cookies.set(name, value)
    r = client.get("/api/v1/auth/google/callback", params={"code": "c", "state": state})
    assert (r.status_code, r.headers["location"]) == (307, "https://app.example.com/login?error=state_mismatch")
    assert "vfr_oauth_state=" in r.headers["set-cookie"]


def test_callback_provider_error_redirects(client):
    r = client.get("/api/v1/auth/google/callback", params={"error": "access_denied"})
    assert r.status_code == 307
    assert "error=access_denied" in r.headers["location"]


def test_callback_oauth_failure_redirects(client, monkeypatch):
    def boom(provider, code):
        raise oauth_mod.OAuthError("token bad", provider=provider)

    monkeypatch.setattr(oauth_mod, "exchange_code", boom)
    client.cookies.set("rag_oauth_state", "s")
    r = client.get("/api/v1/auth/google/callback", params={"code": "c", "state": "s"})
    assert r.status_code == 307
    assert "error=oauth_error" in r.headers["location"]


# --------------------------------------------------------------------------- #
# Only verified emails may be linked to an account
# --------------------------------------------------------------------------- #


class _Resp:
    def __init__(self, data):
        self.data = data

    def raise_for_status(self):
        pass

    def json(self):
        return self.data


def _stub_provider(monkeypatch, profile, emails=None):
    """Answer the profile and the emails endpoints from fixed data."""
    monkeypatch.setattr(
        oauth_mod.requests, "get", lambda url, **kw: _Resp(emails if url.endswith("/emails") else profile),
    )


@pytest.mark.parametrize("provider, profile, emails", [
    ("github", {"login": "x"}, [{"email": "victim@example.com", "primary": True, "verified": False}]),
    # The profile field is whatever the user typed there; only /user/emails says what GitHub checked.
    ("github", {"login": "x", "email": "victim@example.com"},
     [{"email": "victim@example.com", "primary": True, "verified": False}]),
    ("github", {"login": "x", "email": "victim@example.com"},
     [{"email": "me@example.com", "primary": True, "verified": False}]),
    ("github", {"login": "x", "email": "victim@example.com"}, []),
    ("google", {"email": "victim@example.com", "email_verified": False}, None),
    ("google", {"email": "victim@example.com"}, None),
    ("google", {"email": "victim@example.com", "email_verified": None}, None),
])
def test_unverified_email_is_rejected(monkeypatch, provider, profile, emails):
    _stub_provider(monkeypatch, profile, emails)
    with pytest.raises(oauth_mod.OAuthError, match="verified email"):
        oauth_mod.fetch_user(provider, "token")


def test_github_uses_the_verified_primary_not_the_profile_email(monkeypatch):
    _stub_provider(monkeypatch, {"login": "x", "email": "shown@example.com"}, [
        {"email": "shown@example.com", "primary": False, "verified": False},
        {"email": "other@example.com", "primary": False, "verified": True},
        {"email": "primary@example.com", "primary": True, "verified": True},
    ])
    assert oauth_mod.fetch_user("github", "token").email == "primary@example.com"


def test_github_falls_back_to_a_verified_address(monkeypatch):
    _stub_provider(monkeypatch, {"login": "x", "email": "shown@example.com"}, [
        {"email": "shown@example.com", "primary": True, "verified": False},
        {"email": "checked@example.com", "primary": False, "verified": True},
    ])
    assert oauth_mod.fetch_user("github", "token").email == "checked@example.com"


def test_google_accepts_a_verified_email(monkeypatch):
    _stub_provider(monkeypatch, {"email": "me@example.com", "email_verified": True, "name": "Me"})
    assert oauth_mod.fetch_user("google", "token").email == "me@example.com"


# --------------------------------------------------------------------------- #
# Error text and the state cookie
# --------------------------------------------------------------------------- #


def test_oauth_errors_never_carry_the_client_secret_or_access_token(client, monkeypatch):
    """requests puts URLs and bad header values in its messages; neither may
    reach an OAuthError, its message or its traceback."""

    def leaky_post(url, **kw):
        raise requests.exceptions.ConnectionError(f"{url}?client_secret={kw['data']['client_secret']}")

    def leaky_get(url, headers=None, **kw):
        raise requests.exceptions.InvalidHeader(f"Invalid header value {headers['Authorization']!r}")

    monkeypatch.setattr(oauth_mod.requests, "post", leaky_post)
    monkeypatch.setattr(oauth_mod.requests, "get", leaky_get)
    access_token = "gho_" + "q" * 36  # built here so no source line in the traceback spells it
    with pytest.raises(oauth_mod.OAuthError) as token_err:
        oauth_mod.exchange_code("google", "code")
    with pytest.raises(oauth_mod.OAuthError) as profile_err:
        oauth_mod.fetch_user("github", access_token)

    token_text = "".join(traceback.format_exception(token_err.value))
    profile_text = "".join(traceback.format_exception(profile_err.value))
    assert "gsecret" not in token_text and "ConnectionError" in token_text
    assert access_token not in profile_text and "InvalidHeader" in profile_text


@pytest.mark.parametrize("params", [
    {"state": "s1"},                      # no code
    {"state": "other", "code": "c"},      # wrong state
    {"error": "access_denied"},           # refused at the provider
])
def test_failed_callback_clears_the_state_cookie(client, params):
    """A state is good for one try: a failed callback must not leave it usable."""
    client.cookies.set("rag_oauth_state", "s1")
    r = client.get("/api/v1/auth/google/callback", params=params)
    assert r.status_code == 307 and "/login?error=" in r.headers["location"]
    cookie = r.headers.get("set-cookie", "")
    assert "rag_oauth_state=" in cookie and "Max-Age=0" in cookie
