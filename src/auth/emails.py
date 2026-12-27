"""
Email over stdlib ``smtplib``: password-reset links and sign-up codes, and word of a failure for whoever runs the site.

Without SMTP settings nothing can be sent. On a server without sign-in (local
use, one trusted person) a reset link is written to the server log instead.
Where people sign in it is not: a log is read more widely than the accounts
are, and a link in it would let its reader into any account. Neither a link nor
a code is ever returned to the caller or, where people sign in, logged.

The connection to the mail server is always encrypted, and the server has to
prove it is the one named: the message carries what lets its reader in, and
the login carries the mail account's password. ``smtplib`` checks neither
the certificate nor the name unless it is handed a context that does. Port 465
speaks TLS from the first byte; any other port starts in the clear and must
upgrade (STARTTLS) before anything else is said, or nothing is sent.
"""

from __future__ import annotations

import smtplib
import ssl
import time
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr
from typing import Any, Mapping, Optional

from src.config import get_settings
from src.logging_setup import get_logger

logger = get_logger(__name__)

# The port on which mail servers expect TLS before the first SMTP line.
IMPLICIT_TLS_PORT = 465
# For each step of the conversation, not for the whole of it. A caller that
# cannot wait that long gives a deadline (see :func:`_send`).
TIMEOUT_SECONDS = 15


def reset_link(token: str) -> str:
    base = get_settings().auth.frontend_url.rstrip("/")
    return f"{base}/reset?token={token}"


def reset_links_reach_people() -> bool:
    """Whether asking for a reset link gets one to the person: by email, or on
    a server without sign-in through its log. The sign-in page says so."""
    cfg = get_settings().auth
    return bool(cfg.smtp_host) or not cfg.required


def _tls_context() -> ssl.SSLContext:
    """A context that checks the mail server's certificate and its name.

    The system's certificate authorities (``SSL_CERT_FILE`` names a private one),
    and certifi's as well where it is installed, for images that ship none.
    """
    context = ssl.create_default_context()
    try:
        import certifi

        context.load_verify_locations(cafile=certifi.where())
    except ImportError:
        pass  # not installed: the system's are all there are
    except (OSError, ssl.SSLError) as exc:
        logger.warning("certifi's certificate authorities could not be loaded (%s); only the system's are trusted", type(exc).__name__)
    return context


def _why(exc: Exception) -> str:
    """The kind of failure, with the mail server's status code when it gave one.
    Never its text, which can quote the address or the message."""
    code = getattr(exc, "smtp_code", None)
    return f"{type(exc).__name__} {code}" if isinstance(code, int) else type(exc).__name__


def _time_left(deadline: Optional[float]) -> float:
    """How long the next step of the conversation may take."""
    if deadline is None:
        return TIMEOUT_SECONDS
    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError("the mail server took too long")
    return min(TIMEOUT_SECONDS, left)


class _InTime(smtplib.SMTP):
    """Gives each answer of the mail server what is left of the time, not a fresh allowance."""

    def __init__(self, host: str, port: int, *, deadline: Optional[float], **how: Any) -> None:
        self.deadline = deadline
        super().__init__(host, port, timeout=_time_left(deadline), **how)

    def getreply(self) -> tuple[int, bytes]:
        if self.deadline is not None and self.sock is not None:
            try:
                self.sock.settimeout(_time_left(self.deadline))
            except TimeoutError as exc:
                self.close()
                raise smtplib.SMTPServerDisconnected(str(exc)) from exc  # as for an answer that does not come
        return super().getreply()


class _InTimeTLS(_InTime, smtplib.SMTP_SSL):
    """The same, encrypted from the first byte."""


def _message(sender: str, to: str, subject: str, text: str) -> EmailMessage:
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = sender
    reply_to = (get_settings().auth.smtp_reply_to or "").strip()
    if reply_to:
        msg["Reply-To"] = reply_to
    msg["To"] = to
    # Mail without these two is more often taken for spam.
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=parseaddr(sender)[1].rpartition("@")[2] or None)
    # Sent as it is written. Left to choose, the library wraps a line as long as
    # the link (quoted-printable), which breaks it for anything reading the source.
    msg.set_content(text, cte="7bit" if text.isascii() else None)
    return msg


def send_password_reset(email: str, token: str, *, deadline: Optional[float] = None) -> bool:
    """Send (or log) a password-reset link. Returns True if actually emailed.
    For ``deadline`` see :func:`_send`."""
    cfg = get_settings().auth
    link = reset_link(token)

    if not cfg.smtp_host:
        if cfg.required:
            logger.warning("SMTP is not configured, so no password-reset email was sent.")
        else:
            logger.warning("SMTP is not configured. Password-reset link: %s", link)
        return False

    text = (
        f"Reset your password for the RAG Observatory using the link below.\n\n{link}\n\n"
        f"The link works once, for {cfg.reset_token_expiry_minutes} minutes. "
        "If you didn't request this, you can ignore this email.\n"
    )
    if not _send(email, "Reset your password for the RAG Observatory", text, what="Password-reset email", deadline=deadline):
        return False
    logger.info("Sent a password-reset email")
    return True


def send_signup_code(email: str, code: str, *, minutes: int, deadline: Optional[float] = None) -> bool:
    """Send the code that finishes a sign-up. Returns whether the mail server took it.

    Whoever signed up may not be the person who reads this, so nothing they
    typed (their name) is in it, and it says not to pass the code on.
    """
    text = (
        f"Your code to finish signing up for the RAG Observatory:\n\n{code}\n\n"
        f"Type it on the page where you signed up. It works for {minutes} minutes.\n\n"
        "If you didn't sign up, ignore this email: without the code, no account is made. "
        "Don't give the code to anyone.\n"
    )
    # Not logged with the address: it may be that of someone who never came here.
    if not _send(email, "Your code for the RAG Observatory", text, what="Sign-up code", deadline=deadline):
        return False
    logger.info("Sent a sign-up code")
    return True


def send_account_exists(email: str, *, deadline: Optional[float] = None) -> bool:
    """What goes out in place of a code to an address that has an account. Whoever
    signed up is told nothing of that: the address may not be theirs."""
    text = (
        "Someone signed up for the RAG Observatory with this address. It has an account already, so nothing was changed.\n\n"
        "If it was you, sign in with the account you have:\n\n"
        f"{get_settings().auth.frontend_url.rstrip('/')}/login\n\n"
        "If you forgot your password, you can set a new one from there. If it wasn't you, you can ignore this email.\n"
    )
    if not _send(email, "You have an account at the RAG Observatory", text, what="Mail about an account", deadline=deadline):
        return False
    logger.info("Told an address that signed up that it has an account")
    return True


def send_failure(email: str, *, said: str, facts: Mapping[str, str], mails_a_day: int, deadline: Optional[float] = None) -> bool:
    """Tell whoever runs the site that something failed on it, for the first time that day. ``facts`` is what the admin's
    Dashboard shows of it (src/failures.py), and nothing else is in the mail."""
    wide = max(len(name) for name in facts) + 2
    text = (
        f"Something failed on the RAG Observatory.\n\n{said}\n\n"
        + "".join(f"{f'{name}:':<{wide}}{value}\n" for name, value in facts.items())
        + "\nHow often it happens, and all that failed in the last 30 days, is on the Dashboard:\n\n"
        f"{get_settings().auth.frontend_url.rstrip('/')}/dashboard?tab=errors\n\n"
        f"No other mail comes today about this kind of failure, and {mails_a_day} at most about all kinds. "
        "The day begins at midnight UTC.\n"
    )
    if not _send(email, "Something failed on the RAG Observatory", text, what="Mail about a failure", deadline=deadline):
        return False
    logger.info("Sent a mail about a failure")
    return True


def _send(to: str, subject: str, text: str, *, what: str, deadline: Optional[float]) -> bool:
    """Hand one mail to the mail server. False, and a line in the log, if it did not take it.

    ``deadline`` is a ``time.monotonic()`` reading: a mail server that has not
    taken the mail by then is given up on.
    """
    cfg = get_settings().auth
    if not cfg.smtp_host:
        logger.error("%s could not be sent (no mail server is set up)", what)
        return False
    sender = cfg.smtp_from or cfg.smtp_user or "no-reply@ragobservatory.local"
    try:
        msg = _message(sender, to, subject, text)
        context = _tls_context()
        if cfg.smtp_port == IMPLICIT_TLS_PORT:
            server: _InTime = _InTimeTLS(cfg.smtp_host, cfg.smtp_port, deadline=deadline, context=context)
        else:
            server = _InTime(cfg.smtp_host, cfg.smtp_port, deadline=deadline)
        with server:
            if cfg.smtp_port != IMPLICIT_TLS_PORT:
                # Raises where the server offers no STARTTLS: never in the clear.
                server.starttls(context=context)
            if cfg.smtp_user and cfg.smtp_password:
                server.login(cfg.smtp_user, cfg.smtp_password)
            # The envelope is given, not read back from the headers: parsing a
            # header can turn an oddly spelt address into another one.
            server.send_message(msg, from_addr=parseaddr(sender)[1] or sender, to_addrs=[to])
    except Exception as exc:
        logger.error("%s could not be sent (%s)", what, _why(exc))
        return False
    return True
