"""Password-reset links and sign-up codes, sent to a real (local) mail server.

The server here speaks just enough SMTP for the mails of one connection and notes what it was
told before and after the connection was encrypted. No outside network. What the mails say, and
the welcome mail and many mails over one connection, are held in ``test_mailing.py``.

No test here measures seconds: a busy machine can need more of them for a
password hash than a mail server is given. See ``clock`` and ``allowed``.
"""

from __future__ import annotations

import asyncio
import base64
import logging
import re
import selectors
import smtplib
import socket
import ssl
import threading
from datetime import datetime, timedelta, timezone
from email import message_from_string
from types import SimpleNamespace
from typing import NamedTuple, Optional

import httpx
import pytest
from fastapi.concurrency import run_in_threadpool
from fastapi.testclient import TestClient

from src.api import ratelimit
from src.api.app import create_app
from src.api.routes import auth as routes
from src.auth import emails, service
from src.config import LimitsSettings, get_settings, reset_settings_cache
from src.db.session import reset_engine, session_scope

MAIL_USER = "site@example.com"
# As long as a real one, so the link is as long as a real link.
TOKEN = "t0ken" + "x" * 38
# Made-up words, put together here so no scanner takes one for a real secret.
MAIL_WORD = "-".join(["made", "up", "mail", "word"])
WRONG_WORD = "-".join(["not", "the", "mail", "word"])
OLD_WORD = "-".join(["old", "word", "1"])
NEW_WORD = "-".join(["new", "word", "2"])
SITE = "https://reading-room.example.org"
# Seconds a silent mail server stays silent, unless it is closed before. Then it goes on as usual, so
# that a mail nobody gave up on is taken, and seen. Longer than any wait that the code allows.
SILENT = 30.0


# --------------------------------------------------------------------------- #
# A certificate authority and a mail server, for one test
# --------------------------------------------------------------------------- #


def _authority(tmp_path, label: str, names: tuple[str, ...] = ("localhost",)) -> dict[str, str]:
    """An authority and a certificate it signed for ``names``, as PEM files."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    def name(common: str) -> x509.Name:
        return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common)])

    now = datetime.now(timezone.utc)
    start, end = now - timedelta(minutes=5), now + timedelta(days=1)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca = (
        x509.CertificateBuilder()
        .subject_name(name(f"{label} authority"))
        .issuer_name(name(f"{label} authority"))
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(start)
        .not_valid_after(end)
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True, key_cert_sign=True, crl_sign=True, content_commitment=False,
                key_encipherment=False, data_encipherment=False, key_agreement=False,
                encipher_only=False, decipher_only=False,
            ),
            critical=True,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256())
    )
    key = ec.generate_private_key(ec.SECP256R1())
    cert = (
        x509.CertificateBuilder()
        .subject_name(name(names[0]))
        .issuer_name(ca.subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(start)
        .not_valid_after(end)
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(n) for n in names]), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256())
    )
    paths = {k: str(tmp_path / f"{label}-{k}.pem") for k in ("ca", "cert", "key")}
    pem = serialization.Encoding.PEM
    with open(paths["ca"], "wb") as f:
        f.write(ca.public_bytes(pem))
    with open(paths["cert"], "wb") as f:
        f.write(cert.public_bytes(pem))
    with open(paths["key"], "wb") as f:
        f.write(key.private_bytes(pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    return paths


def part(raw: str, subtype: str = "plain") -> str:
    """The text part (or, with "html", the HTML part) of a mail as it was sent."""
    wanted = [one for one in message_from_string(raw).walk() if one.get_content_type() == f"text/{subtype}"]
    (only,) = wanted
    return only.get_payload(decode=True).decode()


class MailServer:
    """Enough SMTP for the mails of one connection, noting what arrived encrypted and what did not.

    It refuses the addresses of ``refuses``, and hangs up after ``hangs_up_after`` mails.
    """

    def __init__(
        self,
        files: Optional[dict[str, str]],
        *,
        starttls: bool = True,
        from_first_byte: bool = False,
        greeting_after: float = 0.0,
        refuses: tuple[str, ...] = (),
        hangs_up_after: int = 0,
    ):
        self.starttls = starttls and files is not None
        self.from_first_byte = from_first_byte
        self.greeting_after = greeting_after
        self.refuses = refuses
        self.hangs_up_after = hangs_up_after
        self.connections = 0
        self.messages: list[dict] = []
        self.logins: list[tuple[str, str, bool]] = []  # (user, word, encrypted)
        self.said_in_clear: list[str] = []
        self._tls: Optional[ssl.SSLContext] = None
        if files is not None:
            self._tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            self._tls.load_cert_chain(files["cert"], files["key"])
        self._listener = socket.create_server(("127.0.0.1", 0))
        # Closing a socket does not wake a thread waiting in accept() on every
        # system, so the wait is short and a flag ends it.
        self._listener.settimeout(0.05)
        self._closing = threading.Event()
        self.port = self._listener.getsockname()[1]
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def close(self) -> None:
        self._closing.set()
        self._thread.join(timeout=5)
        self._listener.close()

    def _serve(self) -> None:
        while not self._closing.is_set():
            try:
                conn, _ = self._listener.accept()
            except TimeoutError:
                continue
            except OSError:
                return
            conn.settimeout(SILENT)
            self.connections += 1
            try:
                self._talk(conn)
            except (OSError, ssl.SSLError):
                pass  # a caller that walked away, as one refusing the certificate does
            finally:
                try:
                    conn.close()
                except OSError:
                    pass

    def _talk(self, conn) -> None:
        encrypted = False
        if self.from_first_byte:
            conn = self._tls.wrap_socket(conn, server_side=True)
            encrypted = True
        lines = conn.makefile("rb", buffering=0)

        def say(text: str) -> None:
            conn.sendall(text.encode() + b"\r\n")

        self._closing.wait(self.greeting_after)
        say("220 mail.test ESMTP")
        sender, to = None, []
        while True:
            raw = lines.readline()
            if not raw:
                return
            line = raw.decode("utf-8", "replace").rstrip("\r\n")
            verb = line.split(" ", 1)[0].upper()
            if not encrypted:
                self.said_in_clear.append(verb)
            if verb in ("EHLO", "HELO"):
                offers = ["mail.test"]
                if self.starttls and not encrypted:
                    offers.append("STARTTLS")
                if encrypted or not self.starttls:
                    offers.append("AUTH PLAIN")  # a server without encryption still asks for the login
                for n, offer in enumerate(offers):
                    say(("250 " if n == len(offers) - 1 else "250-") + offer)
            elif verb == "STARTTLS" and self.starttls and not encrypted:
                say("220 go ahead")
                conn = self._tls.wrap_socket(conn, server_side=True)
                lines = conn.makefile("rb", buffering=0)
                encrypted = True
            elif verb == "AUTH":
                _, user, word = base64.b64decode(line.split(" ")[2]).split(b"\0")
                self.logins.append((user.decode(), word.decode(), encrypted))
                say("235 ok" if word.decode() == MAIL_WORD else "535 5.7.8 Username and Password not accepted")
            elif verb == "MAIL":
                sender = line
                say("250 ok")
            elif verb == "RCPT":
                if any(f"<{address}>" in line for address in self.refuses):
                    say("550 5.1.1 no such mailbox")
                else:
                    to.append(line)
                    say("250 ok")
            elif verb == "DATA":
                say("354 go on")
                body = b""
                while True:
                    more = lines.readline()
                    if not more:
                        return
                    if more == b".\r\n":
                        break
                    body += more[1:] if more.startswith(b".") else more  # a doubled dot, as every mail server undoes it
                self.messages.append(
                    {"from": sender, "to": to, "text": body[:-2].decode(), "encrypted": encrypted}
                )
                say("250 queued")
                sender, to = None, []
                if len(self.messages) == self.hangs_up_after:
                    return
            elif verb in ("RSET", "NOOP"):
                sender, to = None, []
                say("250 ok")
            elif verb == "QUIT":
                say("221 bye")
                return
            else:
                say("502 not here")


@pytest.fixture
def mail(monkeypatch, tmp_path):
    """Start a mail server and point the settings at it. ``mail(trusted=False)``
    leaves its authority out of what the sender trusts.

    The sender's own context does the checking in every test: the authority is
    named the way an operator names a private one, with ``SSL_CERT_FILE``.
    """
    servers: list[MailServer] = []

    def start(
        *, trusted: bool = True, host: str = "localhost", encrypted: bool = True, login: bool = True, **how
    ) -> MailServer:
        files = _authority(tmp_path, f"a{len(servers)}") if encrypted else None
        server = MailServer(files, **how)
        servers.append(server)
        if trusted and files is not None:
            monkeypatch.setenv("SSL_CERT_FILE", files["ca"])
        else:
            monkeypatch.delenv("SSL_CERT_FILE", raising=False)
        monkeypatch.setenv("RAG_AUTH__SMTP_HOST", host)
        monkeypatch.setenv("RAG_AUTH__SMTP_PORT", str(server.port))
        if login:
            monkeypatch.setenv("RAG_AUTH__SMTP_USER", MAIL_USER)
            monkeypatch.setenv("RAG_AUTH__SMTP_PASSWORD", MAIL_WORD)
        else:
            monkeypatch.setenv("RAG_AUTH__SMTP_FROM", MAIL_USER)
        monkeypatch.setenv("RAG_AUTH__FRONTEND_URL", SITE)
        reset_settings_cache()
        return server

    yield start
    for server in servers:
        server.close()
    reset_settings_cache()


# --------------------------------------------------------------------------- #
# Time, without the time this machine takes
# --------------------------------------------------------------------------- #


class Clock(asyncio.SelectorEventLoop):
    """An event loop with a clock on which only waiting takes time. Work takes
    none; when all that is left is to wait, the clock jumps to the end of the
    next wait. So how long a request took is the same on every machine."""

    def __init__(self) -> None:
        selector = selectors.DefaultSelector()
        super().__init__(selector)
        self.now = 0.0
        self._at_work = 0  # threads that do something else than wait
        select = selector.select

        def select_or_jump(timeout=None):
            if timeout and self._at_work:
                timeout = None  # until a thread is done: it says so
            elif timeout:
                self.now, timeout = self.now + timeout, 0
            return select(timeout)

        selector.select = select_or_jump

    def time(self) -> float:
        return self.now

    async def in_thread(self, work, *args, **kwargs):
        self._at_work += 1
        try:
            return await run_in_threadpool(work, *args, **kwargs)
        finally:
            self._at_work -= 1

    def sleep(self, seconds: float) -> None:
        """What ``time.sleep`` is, for work ``in_thread``."""
        over = threading.Event()

        def begin() -> None:
            self._at_work -= 1
            self.call_later(seconds, end)

        def end() -> None:
            self._at_work += 1
            over.set()

        self.call_soon_threadsafe(begin)
        over.wait(SILENT)


@pytest.fixture
def clock(monkeypatch):
    """The clock that the reset route and the mail code read, instead of the machine's."""
    loop = Clock()
    for module in (routes, emails):
        monkeypatch.setattr(module, "time", SimpleNamespace(monotonic=loop.time))
    monkeypatch.setattr(routes, "run_in_threadpool", loop.in_thread)
    yield loop
    loop.close()


@pytest.fixture
def allowed(monkeypatch) -> list[float]:
    """The seconds each connection to the mail server was given to say something."""
    given: list[float] = []
    connect = socket.create_connection

    def noted(address, timeout=None, *args, **kwargs):
        given.append(timeout)
        return connect(address, timeout, *args, **kwargs)

    monkeypatch.setattr(socket, "create_connection", noted)
    return given


@pytest.fixture
def slow(monkeypatch, clock):
    """``slow(5)``: each answer of the mail server takes that long on ``clock``.
    Returns until when each was waited for. The server is a real one, and what is left
    on the clock is what it gets of real time: leave it some seconds."""

    def start(seconds: float) -> list[float]:
        until: list[float] = []
        getreply = smtplib.SMTP.getreply

        def slowly(server):
            until.append(clock.time() + server.sock.gettimeout())
            answer = getreply(server)
            clock.now += seconds
            return answer

        monkeypatch.setattr(smtplib.SMTP, "getreply", slowly)
        return until

    return start


# --------------------------------------------------------------------------- #
# The conversation with the mail server
# --------------------------------------------------------------------------- #


def test_the_link_arrives_encrypted_at_a_server_that_proved_who_it_is(mail):
    server = mail()
    assert emails.send_password_reset("r@example.com", TOKEN) is True

    assert set(server.said_in_clear) <= {"EHLO", "STARTTLS"}  # nothing else before encryption
    assert server.logins == [(MAIL_USER, MAIL_WORD, True)]
    (message,) = server.messages
    assert message["encrypted"] is True
    assert MAIL_USER in message["from"] and "r@example.com" in message["to"][0]
    parsed = message_from_string(message["text"])
    assert parsed["From"] == MAIL_USER and parsed["To"] == "r@example.com"
    assert parsed["Subject"] == "Reset your password for the RAG Observatory"
    assert parsed["Date"] and parsed["Message-ID"].endswith("@example.com>")
    body = part(message["text"])
    assert "works once, for 60 minutes" in body
    assert f"{SITE}/reset?token={TOKEN}" in body
    assert f'href="{SITE}/reset?token={TOKEN}"' in part(message["text"], "html")


def test_the_link_is_one_unbroken_line_in_the_mail_as_sent(mail):
    """Longer than the 78 characters mail libraries like to wrap at."""
    server = mail()
    link = f"{SITE}/reset?token={TOKEN}"
    assert len(link) > 78
    assert emails.send_password_reset("r@example.com", TOKEN) is True
    assert link in server.messages[0]["text"].splitlines()


def test_a_server_that_cannot_prove_who_it_is_is_told_nothing(mail, caplog):
    """Its certificate comes from an authority nobody here trusts: someone
    sitting between the site and its mail server looks exactly like this."""
    server = mail(trusted=False)
    with caplog.at_level(logging.INFO):
        assert emails.send_password_reset("r@example.com", "tok-123") is False
    assert server.logins == [] and server.messages == []
    assert "could not be sent (SSLCertVerificationError)" in caplog.text
    assert "tok-123" not in caplog.text


def test_a_certificate_for_another_name_is_refused(mail, caplog):
    server = mail(host="127.0.0.1")  # trusted authority, but the certificate says "localhost"
    assert emails.send_password_reset("r@example.com", "tok-123") is False
    assert server.logins == [] and server.messages == []
    assert "could not be sent (SSLCertVerificationError)" in caplog.text


def test_without_a_login_the_mail_still_goes_encrypted_or_not_at_all(mail):
    """A relay that takes mail without a login is owed the same care."""
    server = mail(login=False)
    assert emails.send_password_reset("r@example.com", TOKEN) is True
    assert set(server.said_in_clear) <= {"EHLO", "STARTTLS"}
    assert server.logins == [] and server.messages[0]["encrypted"] is True

    plain = mail(login=False, encrypted=False)
    assert emails.send_password_reset("r@example.com", TOKEN) is False
    assert plain.messages == []


def test_nothing_is_said_in_the_clear_to_a_server_without_encryption(mail, caplog):
    server = mail(encrypted=False)
    assert emails.send_password_reset("r@example.com", "tok-123") is False
    assert server.logins == [] and server.messages == []
    assert "could not be sent (SMTPNotSupportedError)" in caplog.text


def test_port_465_is_encrypted_from_the_first_byte(mail, monkeypatch):
    server = mail(from_first_byte=True)
    monkeypatch.setattr(emails, "IMPLICIT_TLS_PORT", server.port)
    assert emails.send_password_reset("r@example.com", "tok-123") is True
    assert server.said_in_clear == []
    assert server.logins == [(MAIL_USER, MAIL_WORD, True)]
    assert server.messages[0]["encrypted"] is True


def test_port_465_checks_the_server_too(mail, monkeypatch, caplog):
    server = mail(from_first_byte=True, trusted=False)
    monkeypatch.setattr(emails, "IMPLICIT_TLS_PORT", server.port)
    assert emails.send_password_reset("r@example.com", "tok-123") is False
    assert server.logins == [] and server.messages == []
    assert "could not be sent (SSLCertVerificationError)" in caplog.text


def test_the_mail_goes_to_the_stored_address_however_it_is_spelt(mail):
    """Read back from the To header, this one becomes an address at another
    domain's name inside quotes. The envelope names the stored address."""
    odd = "=?utf-8?q?victim=40target.example?=@attacker.example"
    server = mail()
    assert emails.send_password_reset(odd, TOKEN) is True
    (to,) = server.messages[0]["to"]
    assert to.partition(":")[2] == f"<{odd}>"
    assert server.messages[0]["from"].partition(":")[2].startswith(f"<{MAIL_USER}>")


def test_a_mail_server_that_takes_too_long_is_given_up_on(mail, clock, allowed, caplog):
    server = mail(greeting_after=SILENT)
    assert emails.send_password_reset("r@example.com", TOKEN, deadline=clock.time() + 0.2) is False
    assert allowed == [pytest.approx(0.2)]
    assert server.messages == []
    assert "could not be sent (SMTPServerDisconnected)" in caplog.text

    assert emails.send_password_reset("r@example.com", TOKEN, deadline=clock.time() - 1) is False
    assert "could not be sent (TimeoutError)" in caplog.text


def test_a_mail_server_that_greets_in_time_and_is_slow_afterwards_is_given_up_on(mail, clock, slow, caplog):
    """No answer takes longer than there is time, but all of them together do."""
    server = mail()
    slow(5)
    assert emails.send_password_reset("r@example.com", TOKEN, deadline=clock.time() + 12) is False
    assert server.logins == [] and server.messages == []
    assert "Password-reset email could not be sent" in caplog.text


def test_no_answer_is_waited_for_past_the_deadline(mail, clock, slow):
    """What one answer took is gone for the next."""
    server = mail()
    until = slow(0.1)
    assert emails.send_password_reset("r@example.com", TOKEN, deadline=clock.time() + 14) is True
    assert len(server.messages) == 1 and len(until) >= 9  # from the greeting to the goodbye
    assert until == [pytest.approx(14)] * len(until)


def test_a_mail_taken_at_the_last_moment_counts_as_sent(mail, clock, slow):
    """Though no time is left for the goodbye."""
    server = mail()
    slow(11)
    deadline = clock.time() + 9 * 11 - 1  # the ninth answer is the one to the mail itself
    assert emails.send_password_reset("r@example.com", TOKEN, deadline=deadline) is True
    assert len(server.messages) == 1 and clock.time() > deadline


def test_a_refused_login_is_logged_by_kind_and_code_only(mail, monkeypatch, caplog):
    server = mail()
    monkeypatch.setenv("RAG_AUTH__SMTP_PASSWORD", WRONG_WORD)
    reset_settings_cache()
    with caplog.at_level(logging.INFO):
        assert emails.send_password_reset("r@example.com", "tok-123") is False
    assert server.messages == []
    assert "could not be sent (SMTPAuthenticationError 535)" in caplog.text
    for private in ("tok-123", "not accepted", MAIL_WORD, "r@example.com"):
        assert private not in caplog.text


def test_a_mail_server_that_is_not_there_is_logged_not_raised(monkeypatch, caplog):
    with socket.create_server(("127.0.0.1", 0)) as unused:
        port = unused.getsockname()[1]
    monkeypatch.setenv("RAG_AUTH__SMTP_HOST", "127.0.0.1")
    monkeypatch.setenv("RAG_AUTH__SMTP_PORT", str(port))
    reset_settings_cache()
    try:
        assert emails.send_password_reset("r@example.com", "tok-123") is False
    finally:
        reset_settings_cache()
    assert "could not be sent (ConnectionRefusedError)" in caplog.text


ACCOUNT_MAILS = {
    "a reset link": lambda: emails.send_password_reset("r@example.com", TOKEN),
    "a code": lambda: emails.send_signup_code("r@example.com", "04821773", minutes=60),
    "that there is an account": lambda: emails.send_account_exists("r@example.com"),
    "a welcome": lambda: emails.send_welcome("r@example.com"),
    "a confirmation": lambda: emails.send_newsletter_confirm("r@example.com", f"{SITE}/newsletter/confirm?t={TOKEN}"),
}


@pytest.mark.parametrize("said", sorted(ACCOUNT_MAILS))
def test_an_answer_goes_to_the_address_set_for_answers(mail, monkeypatch, said):
    """The address these mails come from may be one that receives nothing."""
    server = mail()
    monkeypatch.setenv("RAG_AUTH__SMTP_REPLY_TO", "The desk <help@example.org>")
    reset_settings_cache()
    assert ACCOUNT_MAILS[said]() is True
    (message,) = server.messages
    parsed = message_from_string(message["text"])
    assert parsed.get_all("Reply-To") == ["The desk <help@example.org>"]
    # It is for answers alone: who the mail is from and who gets it stay as they are.
    assert parsed["From"] == MAIL_USER and message["from"].partition(":")[2].startswith(f"<{MAIL_USER}>")
    assert parsed["To"] == "r@example.com" and message["to"][0].partition(":")[2] == "<r@example.com>"


@pytest.mark.parametrize("value", [None, "", "  "])
@pytest.mark.parametrize("said", sorted(ACCOUNT_MAILS))
def test_without_such_an_address_the_mail_names_none(mail, monkeypatch, said, value):
    server = mail()
    if value is not None:
        monkeypatch.setenv("RAG_AUTH__SMTP_REPLY_TO", value)
        reset_settings_cache()
    assert ACCOUNT_MAILS[said]() is True
    headers = message_from_string(server.messages[0]["text"]).keys()
    # Each part says for itself how it is encoded.
    assert sorted(headers) == ["Content-Type", "Date", "From", "MIME-Version", "Message-ID", "Subject", "To"]
    parsed = message_from_string(server.messages[0]["text"])
    assert parsed.get_content_type() == "multipart/alternative"
    assert [one.get_content_type() for one in parsed.get_payload()] == ["text/plain", "text/html"]


# --------------------------------------------------------------------------- #
# The reset route, where work stops once the response has gone
# --------------------------------------------------------------------------- #

API = "/api/v1/auth"
FLOOR = 0.7


@pytest.fixture
def site(temp_dir, monkeypatch, database_url):
    """Build the app as a serverless host runs it: the mail before the response."""

    def build(*, floor: float = FLOOR) -> TestClient:
        monkeypatch.setenv("DATABASE_URL", database_url)
        monkeypatch.setenv("RAG_AUTH__RESET_MAIL_BEFORE_RESPONSE", "true")
        monkeypatch.setenv("RAG_AUTH__RESET_FLOOR_SECONDS", str(floor))
        reset_settings_cache()
        reset_engine()
        return TestClient(create_app(init_pipeline=False))

    yield build
    reset_engine()
    reset_settings_cache()


def _signup(client, email="r@example.com"):
    assert client.post(f"{API}/signup", json={"email": email, "password": OLD_WORD, "name": "R"}).status_code == 201


def _ask(clock, app, email: str) -> tuple[float, dict]:
    """Ask for a reset link: how long the answer took on ``clock``, and the answer."""
    took, response = _answer(clock, app, email)
    return took, response.json()


def _answer(clock, app, email: str) -> tuple[float, httpx.Response]:
    async def ask() -> httpx.Response:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            return await client.post(f"{API}/reset/request", json={"email": email})

    started = clock.time()
    response = clock.run_until_complete(ask())
    took = clock.time() - started
    if routes._resets:  # work that overran
        clock.run_until_complete(asyncio.wait(set(routes._resets)))
    assert response.status_code == 200
    return took, response


def test_where_work_stops_with_the_response_the_mail_goes_first(site, clock, monkeypatch):
    from src.auth import service

    events: list[str] = []
    real_begin = service.begin_password_reset

    def noted_begin(db, email):
        events.append("lookup")
        return real_begin(db, email)

    def slow_mail(email, token, deadline=None):
        clock.sleep(0.2)
        events.append("mail")

    monkeypatch.setattr(service, "begin_password_reset", noted_begin)
    monkeypatch.setattr("src.api.routes.auth.send_password_reset", slow_mail)
    app = site().app

    async def recording(scope, receive, send):
        async def send_and_note(message):
            await send(message)
            if message["type"] == "http.response.body" and not message.get("more_body"):
                events.append("response")

        await app(scope, receive, send_and_note if scope["type"] == "http" else send)

    with TestClient(recording) as c:
        _signup(c)
        events.clear()
        _ask(clock, recording, "r@example.com")
        known, events[:] = list(events), []
        _ask(clock, recording, "ghost@example.com")
    assert known == ["lookup", "mail", "response"]
    assert events == ["lookup", "response"]


def test_a_reset_request_takes_as_long_with_or_without_an_account(site, clock, monkeypatch):
    """The mail server's time is inside the wait, so it does not show."""
    monkeypatch.setattr(
        "src.api.routes.auth.send_password_reset", lambda email, token, deadline=None: clock.sleep(0.3)
    )
    with site() as client:
        _signup(client)
        known, _ = _ask(clock, client.app, "r@example.com")
        unknown, _ = _ask(clock, client.app, "ghost@example.com")
    assert (known, unknown) == (pytest.approx(FLOOR), pytest.approx(FLOOR))


def test_a_mail_server_that_never_answers_does_not_show_either(site, mail, clock, allowed, caplog):
    """Down, overloaded or on the wrong port: the mail is given up on in time,
    and an address with an account is answered when one without is."""
    mail(greeting_after=SILENT)
    with site() as client:
        _signup(client)
        known, _ = _ask(clock, client.app, "r@example.com")
        unknown, _ = _ask(clock, client.app, "ghost@example.com")
    assert allowed == [pytest.approx(FLOOR - 0.2)]  # over before the answer goes
    assert (known, unknown) == (pytest.approx(FLOOR), pytest.approx(FLOOR))
    assert "could not be sent (SMTPServerDisconnected)" in caplog.text
    assert "still going" not in caplog.text


def test_the_answer_never_waits_for_work_that_overruns(site, clock, monkeypatch, caplog):
    """Whatever keeps the work past its time, the caller cannot tell: the
    request is answered on the floor and the overrun is logged."""
    monkeypatch.setattr(
        "src.api.routes.auth.send_password_reset", lambda email, token, deadline=None: clock.sleep(FLOOR + 0.5)
    )
    with site() as client:
        _signup(client)
        known, _ = _ask(clock, client.app, "r@example.com")
        unknown, _ = _ask(clock, client.app, "ghost@example.com")
    assert (known, unknown) == (pytest.approx(FLOOR), pytest.approx(FLOOR))
    assert "A password reset was still going when its request was answered" in caplog.text


def test_the_answer_is_the_same_when_the_mail_fails(site, clock, monkeypatch, caplog):
    def broken(email, token, deadline=None):
        raise OSError(f"mail server down while sending token {token}")

    monkeypatch.setattr("src.api.routes.auth.send_password_reset", broken)
    with site() as client:
        _signup(client)
        _, a = _ask(clock, client.app, "r@example.com")
        _, b = _ask(clock, client.app, "ghost@example.com")
    a.pop("request_id"), b.pop("request_id")
    assert a == b
    assert "could not be sent (OSError)" in caplog.text
    assert "mail server down" not in caplog.text


def test_a_forgotten_password_is_reset_through_the_mail(site, mail, clock):
    """The whole way: ask, read the mail the server received, follow its link."""
    server = mail()
    with site(floor=SILENT) as client:
        _signup(client)
        _ask(clock, client.app, "r@example.com")
        (message,) = server.messages
        body = part(message["text"])
        token = re.search(re.escape(SITE) + r"/reset\?token=(\S+)", body).group(1)
        changed = client.post(f"{API}/reset/confirm", json={"token": token, "password": NEW_WORD})
        assert changed.status_code == 200
        old = client.post(f"{API}/login", json={"email": "r@example.com", "password": OLD_WORD})
        new = client.post(f"{API}/login", json={"email": "r@example.com", "password": NEW_WORD})
        assert (old.status_code, new.status_code) == (401, 200)


def test_mail_goes_before_the_response_only_where_it_is_asked_for():
    """A long-lived server keeps mailing after the response: see
    ``test_reset_work_happens_after_the_response`` in ``test_auth_api.py``."""
    from src.config import AuthSettings

    assert AuthSettings().reset_mail_before_response is False


def test_a_floor_too_short_to_send_mail_in_is_refused():
    from pydantic import ValidationError

    from src.config import AuthSettings

    with pytest.raises(ValidationError):
        AuthSettings(reset_floor_seconds=0)


# --------------------------------------------------------------------------- #
# How many reset mails the whole site sends in a day
# --------------------------------------------------------------------------- #

DAY = 24 * 60 * 60
NOT_SENT = "No password-reset email was sent: this site has sent all it may for today (RAG_LIMITS__RESET_MAILS_PER_DAY)"


class Site(NamedTuple):
    client: TestClient
    clock: Clock
    date: SimpleNamespace  # its ``now`` is the time for the limits, in Unix seconds
    wait: float  # how long each request for a link takes

    def ask(self, name: str) -> tuple:
        """Ask for a link: all that whoever asks can see of the answer, and how long it took."""
        took, answer = _answer(self.clock, self.client.app, f"{name}@example.com")
        body, headers = answer.json(), dict(answer.headers)
        assert body.pop("request_id") == headers.pop("x-request-id")
        return answer.status_code, body, headers, took


@pytest.fixture(params=["the mail after the response", "the mail before the response"])
def one_a_day(request, closed_site, clock, monkeypatch):
    """Start a site where people sign in and that sends one reset mail a day. Zelda and Bruno have accounts."""
    entered: list[TestClient] = []
    before = request.param == "the mail before the response"

    def start(**env: str) -> Site:
        for name, value in {"RAG_LIMITS__RESET_MAILS_PER_DAY": f"[1, {DAY}]", **env}.items():
            monkeypatch.setenv(name, value)
        site = Site(closed_site(floor=SILENT), clock, SimpleNamespace(now=1_800_000_000), SILENT if before else 0.0)
        get_settings().auth.reset_mail_before_response = before
        monkeypatch.setattr(ratelimit, "_now", lambda: site.date.now)
        entered.append(site.client.__enter__())
        with session_scope() as db:
            for name in ("zelda", "bruno"):
                service.create_local_user(db, email=f"{name}@example.com", password=OLD_WORD, name=name)
        return site

    yield start
    for client in entered:
        client.__exit__(None, None, None)


def _mailed(server: MailServer) -> list[str]:
    return [to.partition("<")[2].partition("@")[0] for message in server.messages for to in message["to"]]


def test_over_the_days_limit_the_answer_is_the_same_and_only_the_log_says_so(one_a_day, mail, caplog):
    """Whoever asks can tell neither that the limit was reached nor, by that, that an address has an
    account. The log says that it was reached, and nothing about whose request it was."""
    server, site = mail(), one_a_day()
    caplog.set_level(logging.DEBUG)

    def ask(name: str) -> tuple[tuple, list[str]]:
        caplog.clear()
        seen = site.ask(name)
        return seen, [r.getMessage() for r in caplog.records if r.name.startswith("src.")]

    within, _ = ask("zelda")
    over, said = ask("bruno")
    unknown, said_of_nobody = ask("ghost")
    for status, body, headers, took in (within, over, unknown):
        assert (status, body) == (200, {"message": "If an account exists for that email, a reset link has been sent."})
        assert headers == within[2]
        assert took == pytest.approx(site.wait)
    assert _mailed(server) == ["zelda"]

    assert said.count(NOT_SENT) == 1 and NOT_SENT not in said_of_nobody
    for private in ("bruno", "example.com", "127.0.0.1", "token="):
        assert private not in " ".join(said)


def test_a_request_over_the_days_limit_leaves_the_link_sent_before_it(one_a_day, mail):
    """Each new link ends the one before it, so none is made that nobody would get."""
    server, site = mail(), one_a_day()
    site.ask("zelda")
    site.ask("zelda")
    (message,) = server.messages
    body = part(message["text"])
    token = re.search(re.escape(SITE) + r"/reset\?token=(\S+)", body).group(1)
    assert site.client.post(f"{API}/reset/confirm", json={"token": token, "password": NEW_WORD}).status_code == 200


def test_only_a_mail_that_goes_out_counts_for_the_day(one_a_day, mail, monkeypatch, caplog):
    """Or made-up addresses, and a mail server that was away, would use up what people need."""
    server, site = mail(), one_a_day()
    for name in ("ghost", "ghoul", "nobody"):
        site.ask(name)
    monkeypatch.setattr(get_settings().auth, "smtp_password", WRONG_WORD)
    site.ask("zelda")
    assert _mailed(server) == [] and "could not be sent (SMTPAuthenticationError 535)" in caplog.text
    monkeypatch.setattr(get_settings().auth, "smtp_password", MAIL_WORD)
    site.ask("zelda")
    assert _mailed(server) == ["zelda"] and NOT_SENT not in caplog.text
    site.ask("bruno")
    assert _mailed(server) == ["zelda"] and NOT_SENT in caplog.text


def test_a_reset_that_cannot_be_started_counts_for_nothing_either(one_a_day, mail, monkeypatch, caplog):
    server, site = mail(), one_a_day()
    real_begin = service.begin_password_reset

    def away(db, email):
        raise OSError(f"the database went away while {email} was asked for")

    monkeypatch.setattr(service, "begin_password_reset", away)
    site.ask("zelda")
    assert "Password reset could not be started (OSError)" in caplog.text and "zelda" not in caplog.text
    monkeypatch.setattr(service, "begin_password_reset", real_begin)
    site.ask("zelda")
    assert _mailed(server) == ["zelda"]


def test_the_next_day_has_mails_of_its_own(one_a_day, mail):
    server, site = mail(), one_a_day()
    site.ask("zelda")
    site.date.now += DAY - site.date.now % DAY - 1  # the last second of the day, which ends at midnight UTC
    site.ask("bruno")
    assert _mailed(server) == ["zelda"]
    site.date.now += 1
    site.ask("bruno")
    assert _mailed(server) == ["zelda", "bruno"]


def test_reset_mails_and_sign_up_codes_do_not_use_up_each_other(one_a_day, mail):
    server, site = mail(), one_a_day(RAG_LIMITS__SIGN_UP_CODES_PER_DAY=f"[1, {DAY}]")

    def sign_up(name: str) -> int:
        return site.client.post(f"{API}/signup", json={"email": f"{name}@example.com", "password": OLD_WORD}).status_code

    assert [sign_up("carla"), sign_up("dario")] == [202, 429]
    site.ask("zelda")
    site.ask("bruno")
    assert _mailed(server) == ["carla", "zelda"]


def test_a_site_that_sets_nothing_may_send_as_many_reset_mails_as_codes():
    assert LimitsSettings().reset_mails_per_day == LimitsSettings().sign_up_codes_per_day == (200, DAY)


# --------------------------------------------------------------------------- #
# The code that confirms an address
# --------------------------------------------------------------------------- #


def test_the_code_arrives_with_nothing_the_other_person_typed(mail, caplog):
    server = mail()
    with caplog.at_level(logging.DEBUG):
        assert emails.send_signup_code("r@example.com", "04821773", minutes=60) is True
    assert set(server.said_in_clear) <= {"EHLO", "STARTTLS"}
    (message,) = server.messages
    assert message["encrypted"] is True and message["to"][0].partition(":")[2] == "<r@example.com>"
    parsed = message_from_string(message["text"])
    assert (parsed["Subject"], parsed["To"]) == ("Your code for the RAG Observatory", "r@example.com")
    body = part(message["text"])
    assert "04821773" in body.splitlines()  # on a line of its own
    assert "It works for 60 minutes." in body
    assert "If you didn't sign up, ignore this email: without the code, no account is made." in body
    assert "Don't give the code to anyone." in body
    assert "http" not in body and "http" not in part(message["text"], "html")  # nothing to press
    assert "Sent a sign-up code" in caplog.text
    assert "r@example.com" not in caplog.text and "04821773" not in caplog.text


def test_an_address_that_has_an_account_is_told_so_and_given_no_code(mail, caplog):
    server = mail()
    with caplog.at_level(logging.DEBUG):
        assert emails.send_account_exists("r@example.com") is True
    (message,) = server.messages
    assert message["encrypted"] is True and message["to"][0].partition(":")[2] == "<r@example.com>"
    parsed = message_from_string(message["text"])
    assert parsed["Subject"] == "You have an account at the RAG Observatory"
    body = part(message["text"])
    said = " ".join(body.split())  # its lines are wrapped
    assert "Someone signed up for the RAG Observatory with this address. It has an account already, so nothing was changed." in said
    assert f"{get_settings().auth.frontend_url}/login" in body.splitlines()
    assert "If it wasn't you, you can ignore this email." in body and "code" not in body
    assert "r@example.com" not in caplog.text


def test_a_code_that_cannot_be_sent_is_logged_by_kind_only(mail, caplog):
    server = mail(trusted=False)
    assert emails.send_signup_code("r@example.com", "04821773", minutes=60) is False
    assert server.messages == []
    assert "Sign-up code could not be sent (SSLCertVerificationError)" in caplog.text
    assert "r@example.com" not in caplog.text and "04821773" not in caplog.text


def test_without_a_mail_server_no_code_is_sent_or_logged(caplog):
    reset_settings_cache()
    assert emails.send_signup_code("r@example.com", "04821773", minutes=60) is False
    assert "Sign-up code could not be sent (no mail server is set up)" in caplog.text
    assert "04821773" not in caplog.text


@pytest.fixture
def closed_site(site, monkeypatch):
    """The app where people have to sign in."""
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    return site


def test_signing_up_takes_the_code_from_the_mail(closed_site, mail):
    """The whole way: sign up, read the mail the server received, type its code."""
    server = mail()
    with closed_site() as client:
        asked = client.post(f"{API}/signup", json={"email": "R@Example.com", "password": OLD_WORD, "name": "Eve Stranger"})
        assert asked.status_code == 202, asked.text
        (message,) = server.messages  # there before the answer was
        assert message["to"][0].partition(":")[2] == "<r@example.com>"
        body = part(message["text"])
        assert "Eve" not in body and "Eve" not in part(message["text"], "html")
        [code] = [line for line in body.splitlines() if line.isdigit()]
        done = client.post(f"{API}/signup/confirm", json={"signup_id": asked.json()["signup_id"], "code": code})
        assert done.status_code == 201, done.text
        assert done.json()["user"]["email_verified"] is True
        assert client.post(f"{API}/login", json={"email": "r@example.com", "password": OLD_WORD}).status_code == 200


def test_a_mail_server_that_never_answers_ends_the_sign_up_in_time(closed_site, mail, clock, allowed, monkeypatch):
    mail(greeting_after=SILENT)
    monkeypatch.setattr("src.api.routes.auth.SIGN_UP_MAIL_SECONDS", 0.3)
    with closed_site() as client:
        asked = client.post(f"{API}/signup", json={"email": "r@example.com", "password": OLD_WORD})
        assert (asked.status_code, asked.json()["code"]) == (503, "service_unavailable")
    assert allowed == [pytest.approx(0.3)]
