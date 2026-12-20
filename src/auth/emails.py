"""
Password-reset email over stdlib ``smtplib``.

Without SMTP settings nothing can be sent. On a server without sign-in (local
use, one trusted person) the link is written to the server log instead. Where
people sign in it is not: a log is read more widely than the accounts are, and
a link in it would let its reader into any account. The link is never returned
to the caller.
"""

from __future__ import annotations

from email.mime.text import MIMEText

from src.config import get_settings
from src.logging_setup import get_logger

logger = get_logger(__name__)


def reset_link(token: str) -> str:
    base = get_settings().auth.frontend_url.rstrip("/")
    return f"{base}/reset?token={token}"


def reset_links_reach_people() -> bool:
    """Whether asking for a reset link gets one to the person: by email, or on
    a server without sign-in through its log. The sign-in page says so."""
    cfg = get_settings().auth
    return bool(cfg.smtp_host) or not cfg.required


def send_password_reset(email: str, token: str) -> bool:
    """Send (or log) a password-reset link. Returns True if actually emailed."""
    cfg = get_settings().auth
    link = reset_link(token)

    if not cfg.smtp_host:
        if cfg.required:
            logger.warning("SMTP is not configured, so no password-reset email was sent.")
        else:
            logger.warning("SMTP is not configured. Password-reset link for %s: %s", email, link)
        return False

    msg = MIMEText(
        f"Reset your VectorFlow password using the link below.\n\n{link}\n\n"
        "If you didn't request this, you can ignore this email."
    )
    msg["Subject"] = "Reset your VectorFlow password"
    msg["From"] = cfg.smtp_from or cfg.smtp_user or "no-reply@vectorflow.local"
    msg["To"] = email

    import smtplib

    try:
        with smtplib.SMTP(cfg.smtp_host, cfg.smtp_port, timeout=15) as server:
            server.starttls()
            if cfg.smtp_user and cfg.smtp_password:
                server.login(cfg.smtp_user, cfg.smtp_password)
            server.sendmail(msg["From"], [email], msg.as_string())
        logger.info("Sent password-reset email to %s", email)
        return True
    except Exception as exc:  # pragma: no cover - network dependent
        logger.error("Failed to send reset email to %s: %s", email, exc)
        return False
