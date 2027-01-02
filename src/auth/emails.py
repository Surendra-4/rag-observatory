"""
Email over stdlib ``smtplib``: password-reset links, sign-up codes, the mail that welcomes a new account and the mails
about new findings, and word of a failure for whoever runs the site. What the mails say and how they look is in
``src/mailing``; every one has a text part and an HTML part, but the one about a failure, which is text alone.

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
from contextlib import contextmanager
from email import policy
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr
from typing import Any, Iterator, Mapping, Optional

from src.config import get_settings
from src.logging_setup import get_logger
from src.mailing import Mail, mails

logger = get_logger(__name__)

# A line of a mail may be 998 characters long. Left at the usual 78, a long List-Unsubscribe address is turned into
# encoded words, which no mail program can use.
POLICY = policy.SMTP.clone(max_line_length=998)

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


class NoMailServer(Exception):
    """No mail server is set up, so nothing can be sent."""


def _sender() -> str:
    cfg = get_settings().auth
    return cfg.smtp_from or cfg.smtp_user or "no-reply@ragobservatory.local"


def findings_sender() -> Optional[str]:
    """Who new findings by mail come from, where they have a sender of their own (``RAG_NEWSLETTER__SENDER``): a finding
    is not to arrive from the address of the codes and links. None: from whom all other mail comes."""
    newsletter = getattr(get_settings(), "newsletter", None)
    return (getattr(newsletter, "sender", "") or "").strip() or None


def _message(
    sender: str, to: str, subject: str, text: str, *, html: Optional[str] = None, headers: Optional[Mapping[str, str]] = None,
) -> EmailMessage:
    """The mail as it goes out: the text part first and, with ``html``, the HTML part after it, the one a mail program
    that can show it takes."""
    msg = EmailMessage(policy=POLICY)
    msg["Subject"] = subject
    msg["From"] = sender
    reply_to = (get_settings().auth.smtp_reply_to or "").strip()
    if reply_to:
        msg["Reply-To"] = reply_to
    msg["To"] = to
    # Mail without these two is more often taken for spam.
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=parseaddr(sender)[1].rpartition("@")[2] or None)
    for name, value in (headers or {}).items():
        msg[name] = value
    # The text is sent as it is written. Left to choose, the library wraps a line as long as
    # the link (quoted-printable), which breaks it for anything reading the source.
    msg.set_content(text, cte="7bit" if text.isascii() else "quoted-printable")
    if html is not None:
        msg.add_alternative(html, subtype="html", cte="quoted-printable")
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

    mail = mails.password_reset(link, cfg.reset_token_expiry_minutes)
    if not _send(email, mail.subject, mail.text, what="Password-reset email", deadline=deadline, html=mail.html):
        return False
    logger.info("Sent a password-reset email")
    return True


def send_signup_code(email: str, code: str, *, minutes: int, deadline: Optional[float] = None) -> bool:
    """Send the code that finishes a sign-up. Returns whether the mail server took it.

    Whoever signed up may not be the person who reads this, so nothing they
    typed (their name) is in it, and it says not to pass the code on.
    """
    mail = mails.signup_code(code, minutes)
    # Not logged with the address: it may be that of someone who never came here.
    if not _send(email, mail.subject, mail.text, what="Sign-up code", deadline=deadline, html=mail.html):
        return False
    logger.info("Sent a sign-up code")
    return True


def send_account_exists(email: str, *, deadline: Optional[float] = None) -> bool:
    """What goes out in place of a code to an address that has an account. Whoever
    signed up is told nothing of that: the address may not be theirs."""
    mail = mails.account_exists(f"{get_settings().auth.frontend_url.rstrip('/')}/login")
    if not _send(email, mail.subject, mail.text, what="Mail about an account", deadline=deadline, html=mail.html):
        return False
    logger.info("Told an address that signed up that it has an account")
    return True


def send_welcome(email: str, *, deadline: Optional[float] = None) -> bool:
    """Welcome an account just made with a confirmed address (src/api/routes/auth.py). It holds nothing of the person:
    no name, no link that signs in."""
    mail = mails.welcome()
    if not _send(email, mail.subject, mail.text, what="Welcome mail", deadline=deadline, html=mail.html):
        return False
    logger.info("Sent a welcome mail")
    return True


def send_newsletter_confirm(email: str, link: str, *, deadline: Optional[float] = None) -> bool:
    """Ask an address to confirm that it wants new findings by mail; ``link`` opens the page with the button."""
    mail = mails.newsletter_confirm(link)
    sent = _send(email, mail.subject, mail.text, what="Confirming mail", deadline=deadline, html=mail.html, sender=findings_sender())
    if not sent:
        return False
    logger.info("Sent a confirming mail for new findings")
    return True


def send_failure(email: str, *, said: str, facts: Mapping[str, str], mails_a_day: int, deadline: Optional[float] = None) -> bool:
    """Tell whoever runs the site that something failed on it, for the first time that day. ``facts`` is what the admin's
    Dashboard shows of it (src/failures.py), and nothing else is in the mail."""
    wide = max(len(name) for name in facts) + 2
    # Outlook for Windows takes line breaks out of a plain mail ("Remove extra line breaks", on by default) and would run
    # these lines into one. Two spaces at the end of a line keep it; no reader sees them.
    text = (
        f"Something failed on the RAG Observatory.\n\n{said}\n\n"
        + "".join(f"{f'{name}:':<{wide}}{value}  \n" for name, value in facts.items())
        + "\nHow often it happens, and all that failed in the last 30 days, is on the Dashboard:\n\n"
        f"{get_settings().auth.frontend_url.rstrip('/')}/dashboard?tab=errors\n\n"
        f"No other mail comes today about this kind of failure, and {mails_a_day} at most about all kinds. "
        "The day begins at midnight UTC.\n"
    )
    if not _send(email, "Something failed on the RAG Observatory", text, what="Mail about a failure", deadline=deadline):
        return False
    logger.info("Sent a mail about a failure")
    return True


def _connect(deadline: Optional[float]) -> _InTime:
    """A conversation with the mail server, encrypted and, where there is a login, logged in."""
    cfg = get_settings().auth
    if not cfg.smtp_host:
        raise NoMailServer("No mail server is set up.")
    context = _tls_context()
    if cfg.smtp_port == IMPLICIT_TLS_PORT:
        server: _InTime = _InTimeTLS(cfg.smtp_host, cfg.smtp_port, deadline=deadline, context=context)
    else:
        server = _InTime(cfg.smtp_host, cfg.smtp_port, deadline=deadline)
    try:
        if cfg.smtp_port != IMPLICIT_TLS_PORT:
            # Raises where the server offers no STARTTLS: never in the clear.
            server.starttls(context=context)
        if cfg.smtp_user and cfg.smtp_password:
            server.login(cfg.smtp_user, cfg.smtp_password)
    except BaseException:
        _hang_up(server)
        raise
    return server


def _hang_up(server: _InTime) -> None:
    """Say goodbye where that can still be said, and close. A mail already taken stays taken whatever happens here."""
    try:
        server.quit()
    except Exception:
        pass
    finally:
        server.close()


def _hand_over(server: _InTime, msg: EmailMessage, sender: str, to: str) -> None:
    # The envelope is given, not read back from the headers: parsing a
    # header can turn an oddly spelt address into another one.
    server.send_message(msg, from_addr=parseaddr(sender)[1] or sender, to_addrs=[to])


def _send(
    to: str, subject: str, text: str, *, what: str, deadline: Optional[float],
    html: Optional[str] = None, headers: Optional[Mapping[str, str]] = None, sender: Optional[str] = None,
) -> bool:
    """Hand one mail to the mail server. False, and a line in the log, if it did not take it.

    ``deadline`` is a ``time.monotonic()`` reading: a mail server that has not
    taken the mail by then is given up on. ``sender``: from whom, where it is not the sender of all mail.
    """
    if not get_settings().auth.smtp_host:
        logger.error("%s could not be sent (no mail server is set up)", what)
        return False
    sender = sender or _sender()
    try:
        msg = _message(sender, to, subject, text, html=html, headers=headers)
        server = _connect(deadline)
        try:
            _hand_over(server, msg, sender, to)
        finally:
            _hang_up(server)
    except Exception as exc:
        logger.error("%s could not be sent (%s)", what, _why(exc))
        return False
    return True


class Post:
    """Sends many mails over one connection: what :func:`many` gives, called once for each mail.

    A mail the server refuses leaves the connection open for the next. A connection that drops is made anew for the
    next; one that could not be made at all is not tried again, so a server that is away costs one try.
    """

    def __init__(self, deadline: float, sender: Optional[str] = None) -> None:
        self.deadline = deadline  # a time.monotonic() reading, for all of them together
        self.sender = sender  # from whom, where it is not the sender of all mail
        self._server: Optional[_InTime] = None
        self._away = ""  # why no connection could be made

    def __call__(self, to: str, mail: Mail, *, headers: Optional[Mapping[str, str]] = None, what: str = "A mail") -> bool:
        """Whether the mail server took it. ``what`` names the kind of mail in the log."""
        try:
            sender = self.sender or _sender()
            msg = _message(sender, to, mail.subject, mail.text, html=mail.html, headers=headers)
            _time_left(self.deadline)  # out of time: nothing is begun
            if self._server is not None and not self._there():
                self.close()
            if self._server is None:
                if self._away:
                    logger.error("%s could not be sent (%s)", what, self._away)
                    return False
                try:
                    self._server = _connect(self.deadline)
                except Exception as exc:
                    self._away = _why(exc)
                    raise
            _hand_over(self._server, msg, sender, to)
        except Exception as exc:
            logger.error("%s could not be sent (%s)", what, _why(exc))
            self._recover()
            return False
        logger.info("%s was sent", what)
        return True

    def _there(self) -> bool:
        """Whether the connection that took the last mail still answers: a server may have hung up in between."""
        if self._server is None or self._server.sock is None:
            return False
        try:
            return self._server.noop()[0] == 250
        except Exception:
            return False

    def _recover(self) -> None:
        """After a mail that did not go: clear what was begun, or give the connection up."""
        if self._server is None or self._server.sock is None:
            return
        try:
            self._server.rset()
        except Exception:
            self.close()

    def close(self) -> None:
        if self._server is not None:
            _hang_up(self._server)
            self._server = None


@contextmanager
def many(*, deadline_seconds: float, sender: Optional[str] = None) -> Iterator[Post]:
    """One connection for many mails, with ``deadline_seconds`` for all of them::

        with emails.many(deadline_seconds=20, sender=emails.findings_sender()) as post:
            took = post(to, mail, headers={...}, what="An issue")

    Raises :class:`NoMailServer` where none is set up. It connects when the first mail is posted. ``sender``: from whom
    they come, where it is not the sender of all mail.
    """
    if not get_settings().auth.smtp_host:
        raise NoMailServer("No mail server is set up.")
    post = Post(time.monotonic() + deadline_seconds, sender)
    try:
        yield post
    finally:
        post.close()
