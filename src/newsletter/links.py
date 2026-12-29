"""The addresses in the mails about new findings."""

from __future__ import annotations

from src.config import get_settings


def _site() -> str:
    return get_settings().auth.frontend_url.rstrip("/")


def _api() -> str:
    auth = get_settings().auth
    return (auth.public_base_url or auth.frontend_url).rstrip("/")


def confirm_page(token: str) -> str:
    """The page with the button that confirms a sign-up."""
    return f"{_site()}/newsletter/confirm?t={token}"


def stop_page(token: str) -> str:
    """The page with the button that stops the mails."""
    return f"{_site()}/newsletter/stop?t={token}"


def stop_post(token: str) -> str:
    """What a mail program posts to when its own "unsubscribe" is pressed (RFC 8058): no page, no sign-in."""
    return f"{_api()}/api/v1/newsletter/stop?t={token}"


def finding_page(slug: str) -> str:
    return f"{_site()}/findings/{slug}"
