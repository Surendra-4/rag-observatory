"""
Google + GitHub sign-in via the OAuth 2.0 authorization-code flow.

Implemented directly over ``requests`` — no Authlib/SDK — so the dependency
surface stays flat and the failure modes are uniform. Each provider is just a
set of endpoints + a userinfo normalizer. Credentials come from settings
(operator-provided); an unconfigured provider is simply unavailable.

Sign-in links to a local account by email, so the email must be one the
provider checked: Google's ``email_verified`` must be true, and on GitHub only
``/user/emails`` says which addresses are verified (the profile's ``email`` is
whatever the user typed there).

Error text never includes exception messages: ``requests`` puts URLs and bad
header values in them, which can carry the access token.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

import requests

from src.config import get_settings
from src.logging_setup import get_logger

logger = get_logger(__name__)


class OAuthError(Exception):
    def __init__(self, message: str, *, provider: str = ""):
        super().__init__(message)
        self.message = message
        self.provider = provider


def _why(exc: Exception) -> str:
    """Safe to log: the exception type and HTTP status, never its text."""
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None)
    return f"{type(exc).__name__}, HTTP {status}" if status else type(exc).__name__


@dataclass
class OAuthUser:
    email: str
    name: Optional[str] = None
    avatar_url: Optional[str] = None


_PROVIDERS = {
    "google": {
        "authorize": "https://accounts.google.com/o/oauth2/v2/auth",
        "token": "https://oauth2.googleapis.com/token",
        "userinfo": "https://openidconnect.googleapis.com/v1/userinfo",
        "scope": "openid email profile",
    },
    "github": {
        "authorize": "https://github.com/login/oauth/authorize",
        "token": "https://github.com/login/oauth/access_token",
        "userinfo": "https://api.github.com/user",
        "emails": "https://api.github.com/user/emails",
        "scope": "read:user user:email",
    },
}


def supported(provider: str) -> bool:
    return provider in _PROVIDERS


def _creds(provider: str) -> tuple[Optional[str], Optional[str]]:
    cfg = get_settings().auth
    if provider == "google":
        return cfg.google_client_id, cfg.google_client_secret
    if provider == "github":
        return cfg.github_client_id, cfg.github_client_secret
    return None, None


def is_configured(provider: str) -> bool:
    cid, secret = _creds(provider)
    return bool(cid and secret)


def redirect_uri_for(provider: str) -> str:
    base = get_settings().auth.public_base_url.rstrip("/")
    return f"{base}/api/v1/auth/{provider}/callback"


def authorize_url(provider: str, state: str) -> str:
    if not supported(provider):
        raise OAuthError(f"Unknown provider {provider!r}", provider=provider)
    if not is_configured(provider):
        raise OAuthError(f"{provider} sign-in is not configured.", provider=provider)
    from urllib.parse import urlencode

    cid, _ = _creds(provider)
    p = _PROVIDERS[provider]
    params = {
        "client_id": cid,
        "redirect_uri": redirect_uri_for(provider),
        "scope": p["scope"],
        "state": state,
        "response_type": "code",
    }
    if provider == "google":
        # No offline access: the token is used once, to read who signed in, and
        # dropped. Asking for it would hand over a lasting one nobody uses.
        params["prompt"] = "select_account"
    return f"{p['authorize']}?{urlencode(params)}"


def exchange_code(provider: str, code: str) -> str:
    """Exchange an authorization code for an access token."""
    cid, secret = _creds(provider)
    p = _PROVIDERS[provider]
    data = {
        "client_id": cid,
        "client_secret": secret,
        "code": code,
        "redirect_uri": redirect_uri_for(provider),
        "grant_type": "authorization_code",
    }
    try:
        resp = requests.post(p["token"], data=data, headers={"Accept": "application/json"}, timeout=15)
        resp.raise_for_status()
        token = resp.json().get("access_token")
    except Exception as exc:
        # ``from None``: the original's text could carry the client secret.
        raise OAuthError(f"Token exchange failed ({_why(exc)}).", provider=provider) from None
    if not token:
        raise OAuthError("No access token returned by provider.", provider=provider)
    return token


def _get_json(url: str, headers: dict, what: str, provider: str) -> object:
    try:
        resp = requests.get(url, headers=headers, timeout=15)
        resp.raise_for_status()
        return resp.json()
    except Exception as exc:
        # ``from None``: the original's text could carry the access token.
        raise OAuthError(f"Failed to fetch {what} ({_why(exc)}).", provider=provider) from None


def _github_verified_email(entries: object) -> Optional[str]:
    """The primary address if GitHub verified it, else any verified one."""
    if not isinstance(entries, list):
        return None
    verified = [
        e for e in entries
        if isinstance(e, dict) and e.get("verified") is True and isinstance(e.get("email"), str) and e["email"]
    ]
    primary = [e for e in verified if e.get("primary") is True]
    chosen = primary or verified
    return chosen[0]["email"] if chosen else None


def fetch_user(provider: str, access_token: str) -> OAuthUser:
    p = _PROVIDERS[provider]
    headers = {"Authorization": f"Bearer {access_token}", "Accept": "application/json"}
    info = _get_json(p["userinfo"], headers, "profile", provider)
    if not isinstance(info, dict):
        raise OAuthError("The provider sent an unreadable profile.", provider=provider)

    if provider == "google":
        email = info.get("email")
        if not isinstance(email, str) or not email or info.get("email_verified") is not True:
            raise OAuthError("No verified email on the Google account.", provider=provider)
        return OAuthUser(email=email, name=info.get("name"), avatar_url=info.get("picture"))

    # GitHub: never the profile's ``email``; only this endpoint says what is verified.
    email = _github_verified_email(_get_json(p["emails"], headers, "GitHub emails", provider))
    if not email:
        raise OAuthError("No verified email on the GitHub account.", provider=provider)
    return OAuthUser(
        email=email,
        name=info.get("name") or info.get("login"),
        avatar_url=info.get("avatar_url"),
    )
