"""Notices from the mail service: a mail bounced, was marked as spam or was held back (src/newsletter/events.py).

Every signing secret, signature and address is made up as the tests run. The signatures are made here by the scheme's own
steps and not with the server's code. The server's clock stands still. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import traceback
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select

import src.api.routes.newsletter as public
from src import newsletter
from src.config import Limit, LimitsSettings, get_settings
from src.db.models import NewsletterProof, NewsletterSubscriber, SiteError
from src.db.session import session_scope
from src.newsletter import events, stopping, subscribers
from tests.test_newsletter import (  # noqa: F401  (a server with new findings by mail, its findings and its sweeps)
    API,
    Start,
    _account,
    _addresses,
    _admin,
    _count,
    _rows,
    _states,
    _subscribe,
    made_up_findings,
    nothing_swept,
    start,
)

PATH = f"{API}/newsletter/events"
#: What the mail service writes in front of the secret it shows.
MARK = "whsec_"
NOT_PROVEN = (401, "bad_signature", public.NOT_SIGNED, None)


@pytest.fixture(autouse=True)
def at(monkeypatch) -> datetime:
    """The server's clock stands still, so that a notice is as old as a test says."""
    moment = datetime.now(timezone.utc).replace(microsecond=0)
    monkeypatch.setattr(newsletter, "now", lambda: moment)
    return moment


def _made_up(size: int = 32) -> str:
    return base64.b64encode(secrets.token_bytes(size)).decode()


def _signature(signing: str, notice_id: str, sent_at: str, body: bytes) -> str:
    """One entry of a signature, by the steps of the scheme."""
    key = base64.b64decode(signing.removeprefix(MARK))
    signed = b".".join((notice_id.encode("latin-1"), sent_at.encode("latin-1"), body))
    return "v1," + base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()


class Service:
    """The mail service: it has the signing secret and sends notices to the server."""

    def __init__(self, client: TestClient, signing: str, moment: datetime, prefix: str) -> None:
        self.client, self.signing, self.prefix = client, signing, prefix
        self.now = int(moment.timestamp())

    def headers(
        self, body: bytes, *, late: int = 0, notice_id: Optional[str] = None, sent_at: Optional[str] = None,
        signing: Optional[str] = None,
    ) -> Dict[str, Any]:
        """``late``: how many seconds old the notice is; below 0, from that far ahead."""
        notice_id = notice_id if notice_id is not None else f"msg_{secrets.token_hex(12)}"
        sent_at = sent_at if sent_at is not None else str(self.now - late)
        return {
            f"{self.prefix}-id": notice_id.encode("latin-1"),
            f"{self.prefix}-timestamp": sent_at.encode("latin-1"),
            f"{self.prefix}-signature": _signature(signing or self.signing, notice_id, sent_at, body),
        }

    def send(self, body: Any, headers: Optional[Dict[str, Any]] = None, **more: str):
        headers = self.headers(body) if headers is None else headers
        return self.client.post(PATH, content=body, headers={**headers, **more})

    def says(self, kind: str, *to: str, **data: Any):
        return self.send(_body(kind, *to, **data))


Sender = Callable[..., Service]


@pytest.fixture
def sender(start: Start, at: datetime) -> Sender:  # noqa: F811
    """A server whose notices are switched on, and the mail service that sends it some."""

    def _sender(signing: Optional[str] = None, prefix: str = "webhook", **env: str) -> Service:
        signing = signing or _made_up()
        if prefix != "webhook":
            env["RAG_NEWSLETTER__EVENTS_HEADERS"] = prefix
        client = start(RAG_NEWSLETTER__EVENTS_SECRET=signing, **env)
        return Service(client, signing, at, prefix)

    return _sender


def _body(kind: Any, *to: str, **data: Any) -> bytes:
    """A notice as the service writes one."""
    told = {"email_id": secrets.token_hex(8), "from": "findings@example.org", "to": list(to), "subject": "What do otters use?", **data}
    return json.dumps({"type": kind, "created_at": "2027-01-01T12:00:00.000Z", "data": told}).encode()


def _bounce(kind: Any) -> Dict[str, Any]:
    return {"bounce": {"type": kind, "subType": "General", "message": "no such mailbox", "diagnosticCode": ["550 5.1.1"]}}


def _error(r) -> Tuple[int, str, str, Any]:
    body = r.json()
    return r.status_code, body["code"], body["message"], body["details"]


def _stopped_by() -> List[str]:
    return sorted(proof["stopped_by"] for proof in _rows(NewsletterProof))


# --------------------------------------------------------------------------- #
# Whether it is there
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("env", [
    {}, {"RAG_NEWSLETTER__EVENTS_SECRET": ""}, {"RAG_NEWSLETTER__EVENTS_SECRET": "  "}, {"RAG_NEWSLETTER__ENABLED": "false"},
], ids=["not set", "blank", "spaces", "not set and the feature off"])
def test_with_no_signing_secret_the_address_is_not_there_and_not_in_the_apis_description(start, at, env):  # noqa: F811
    client = start(**env)
    _subscribe("ann@example.com")
    mail = Service(client, _made_up(), at, "webhook")  # one that signs with a secret nobody set
    same = {"X-Request-ID": "one-id-for-both"}
    signed = mail.says("email.complained", "ann@example.com")
    for method in ("GET", "POST", "PUT", "DELETE"):
        here = client.request(method, PATH, content=b"{}", headers=same)
        nowhere = client.request(method, f"{API}/newsletter/no-such-thing", content=b"{}", headers=same)
        assert (here.status_code, here.content) == (nowhere.status_code, nowhere.content) == (404, nowhere.content), method
    assert (signed.status_code, signed.json()["code"]) == (404, "not_found")
    assert PATH not in client.get("/openapi.json").json()["paths"]
    assert _addresses() == ["ann@example.com"]


@pytest.mark.parametrize(
    "env", [{}, {"RAG_NEWSLETTER__ENABLED": "false"}, {"RAG_AUTH__SMTP_HOST": ""}], ids=["on", "turned off", "no mail server"],
)
def test_with_one_it_is_there_also_where_new_findings_by_mail_are_off(sender, env):
    mail = sender(**env)
    _subscribe("ann@example.com")
    assert "post" in mail.client.get("/openapi.json").json()["paths"][PATH]
    assert mail.client.get(PATH).status_code == 405 and _addresses() == ["ann@example.com"]  # a GET changes nothing
    r = mail.says("email.complained", "ann@example.com")
    assert (r.status_code, r.content) == (204, b"")
    assert _addresses() == [] and _stopped_by() == ["complaint"]


# --------------------------------------------------------------------------- #
# What a proven notice does
# --------------------------------------------------------------------------- #

STOPS = {
    "a bounce that stays": ("email.bounced", _bounce("Permanent"), "bounced"),
    "a bounce in other letters": ("email.bounced", _bounce("pERMANENT"), "bounced"),
    "a bounce with nothing said of it": ("email.bounced", {}, "bounced"),
    "a bounce with no kind": ("email.bounced", {"bounce": {"subType": "General"}}, "bounced"),
    "a bounce whose bounce is no object": ("email.bounced", {"bounce": "no such mailbox"}, "bounced"),
    "marked as spam": ("email.complained", {}, "complaint"),
    "held back by the service": ("email.suppressed", {}, "suppressed"),
}


@pytest.mark.parametrize("kind, data, by", STOPS.values(), ids=STOPS)
def test_it_takes_a_confirmed_sign_up_off_the_list_and_what_was_still_to_be_sent_to_it(sender, kind, data, by):
    mail = sender()
    admin = _account("admin")
    _subscribe("ann@example.com")
    _subscribe("bob@example.com")
    _admin(mail.client, admin, "start", "otters")
    assert _states() == {"waiting": 2}

    r = mail.says(kind, "ann@example.com", **data)
    assert (r.status_code, r.content) == (204, b"")
    assert _addresses() == ["bob@example.com"] and _states() == {"waiting": 1}
    [proof] = _rows(NewsletterProof)
    assert (proof["stopped_by"], proof["source"], proof["address_hash"]) == (by, "form", stopping.address_hash("ann@example.com"))
    assert "ann@example.com" not in str(proof)


@pytest.mark.parametrize("kind", ["email.bounced", "email.complained", "email.suppressed"])
def test_a_sign_up_that_was_never_confirmed_goes_and_leaves_nothing(sender, kind):
    mail = sender()
    _subscribe("ann@example.com", state="pending")
    assert mail.says(kind, "ann@example.com").status_code == 204
    assert _count(NewsletterSubscriber) == 0 and _count(NewsletterProof) == 0


def test_a_notice_that_comes_again_changes_nothing_more(sender):
    mail = sender()
    _subscribe("ann@example.com")
    body = _body("email.bounced", "ann@example.com", **_bounce("Permanent"))
    headers = mail.headers(body)
    assert [mail.send(body, headers).status_code for _ in range(3)] == [204] * 3
    assert _stopped_by() == ["bounced"]


LEAVES_IT = {
    **{f"a bounce that is {kind}": ("email.bounced", _bounce(kind)) for kind in (
        "Transient", "transient", "TRANSIENT", "Undetermined", "undetermined", "Permanent ", "",
    )},
    "a bounce of no kind": ("email.bounced", _bounce(None)),
    "a bounce of a number": ("email.bounced", _bounce(5)),
    **{kind or "an empty type": (kind, _bounce("Permanent")) for kind in (
        "email.sent", "email.delivered", "email.delivery_delayed", "email.opened", "email.clicked", "contact.created",
        "EMAIL.BOUNCED", "email.bounced ", "bounced", "",
    )},
}


@pytest.mark.parametrize("kind, data", LEAVES_IT.values(), ids=LEAVES_IT)
def test_a_bounce_that_may_pass_and_any_other_notice_change_nothing(sender, kind, data):
    mail = sender()
    _subscribe("ann@example.com")
    r = mail.says(kind, "ann@example.com", **data)
    assert (r.status_code, r.content) == (204, b"")
    assert _addresses() == ["ann@example.com"] and _count(NewsletterProof) == 0


NO_NOTICE = {
    "nothing": b"",
    "no JSON": b"not json",
    "cut off": b'{"type": "email.complained", "data": {"to": ["ann@example.com"',
    "bytes that are no text": b"\xff\xfe\x00",
    "brackets deep": b"[" * 30_000,
    "a number too long to read": b"1" * 5_000,
    "null": b"null",
    "a list": b'[{"type": "email.complained", "data": {"to": ["ann@example.com"]}}]',
    "a text": b'"email.complained"',
    "no type": b'{"data": {"to": ["ann@example.com"]}}',
    "a type that is no text": b'{"type": ["email.complained"], "data": {"to": ["ann@example.com"]}}',
    "no data": b'{"type": "email.complained", "to": ["ann@example.com"]}',
    "data that is no object": b'{"type": "email.complained", "data": ["ann@example.com"]}',
    "no to": b'{"type": "email.complained", "data": {"email": "ann@example.com"}}',
    "to that is one text": b'{"type": "email.complained", "data": {"to": "ann@example.com"}}',
    "to that is an object": b'{"type": "email.complained", "data": {"to": {"ann@example.com": true}}}',
    "to with something else in it": b'{"type": "email.complained", "data": {"to": ["ann@example.com", 5]}}',
    "to with a list in it": b'{"type": "email.complained", "data": {"to": [["ann@example.com"]]}}',
}


@pytest.mark.parametrize("body", NO_NOTICE.values(), ids=NO_NOTICE)
def test_what_has_not_the_shape_of_a_notice_is_answered_204_and_changes_nothing(sender, body):
    mail = sender()
    _subscribe("ann@example.com")
    r = mail.send(body)
    assert (r.status_code, r.content) == (204, b"")
    assert _addresses() == ["ann@example.com"] and _count(NewsletterProof) == 0


def test_an_address_nobody_signed_up_with_is_answered_byte_for_byte_like_one_on_the_list(sender):
    mail = sender()
    _subscribe("ann@example.com")
    same = {"X-Request-ID": "one-id-for-both"}
    answers = []
    for address in ("nobody@example.com", "ann@example.com", "ann@example.com"):  # the last: gone by then
        answers.append(mail.send(_body("email.complained", address), None, **same))
    assert len({(r.status_code, r.content, tuple(sorted(r.headers.raw))) for r in answers}) == 1
    assert (answers[0].status_code, answers[0].content) == (204, b"")
    assert _stopped_by() == ["complaint"]


def test_each_address_named_is_read_as_the_site_stores_it_and_stopped(sender):
    mail = sender()
    ann = _account("ann")
    assert mail.client.put(f"{API}/newsletter/mine", json={"on": True}, headers=ann).json()["state"] == "confirmed"
    _subscribe("bob@example.com")
    _subscribe("cat@b\u00fccher.example")
    _subscribe("dee@example.com")

    r = mail.says("email.complained", "ANN@Example.COM", "Bob Reader <Bob@Example.com>", "cat@xn--bcher-kva.example")
    assert r.status_code == 204 and _addresses() == ["dee@example.com"]
    assert _stopped_by() == ["complaint"] * 3
    assert mail.client.get(f"{API}/newsletter/mine", headers=ann).json()["state"] == "none"


def test_what_cannot_be_an_address_is_left_out_and_the_others_are_still_stopped(sender):
    mail = sender()
    _subscribe("ann@example.com")
    _subscribe("bob@example.com")
    unreadable = [
        "", "not an address", "ann@example.com, bob@example.com", "a\x00@example.com", "\ud800@example.com",
        "(" * 5_000 + ")" * 5_000 + "x@example.com", "<" * 3_000, "x" * 3_000 + "@example.com",
    ]
    assert mail.says("email.suppressed", *unreadable, "bob@example.com").status_code == 204
    assert _addresses() == ["ann@example.com"] and _stopped_by() == ["suppressed"]


def test_only_the_first_50_addresses_are_read(sender):
    mail = sender()
    named = [f"n{i}@example.com" for i in range(60)]
    for i in (0, 48, 49, 50, 59):
        _subscribe(named[i])
    assert mail.says("email.complained", *named).status_code == 204
    assert _addresses() == ["n50@example.com", "n59@example.com"]


# --------------------------------------------------------------------------- #
# Who may send one
# --------------------------------------------------------------------------- #

Spoilt = Tuple[Dict[str, Any], bytes]


def _without(name: str) -> Callable[[Service, bytes], Spoilt]:
    def spoil(mail: Service, body: bytes) -> Spoilt:
        return {key: value for key, value in mail.headers(body).items() if key != f"webhook-{name}"}, body

    return spoil


def _in_place_of(name: str, value: Any) -> Callable[[Service, bytes], Spoilt]:
    def spoil(mail: Service, body: bytes) -> Spoilt:
        return {**mail.headers(body), f"webhook-{name}": value}, body

    return spoil


def _signed_with(**how: Any) -> Callable[[Service, bytes], Spoilt]:
    """Rightly signed, and refused all the same for what is signed."""
    return lambda mail, body: (mail.headers(body, **how), body)


def _entries(shape: Callable[[str], str]) -> Callable[[Service, bytes], Spoilt]:
    """The signature's header written anew from the right entry's signature."""

    def spoil(mail: Service, body: bytes) -> Spoilt:
        headers = mail.headers(body)
        right = headers["webhook-signature"].removeprefix("v1,")
        return {**headers, "webhook-signature": shape(right)}, body

    return spoil


def _wrong() -> str:
    return "v1," + _made_up()


NOT_PROVEN_NOTICES: Dict[str, Callable[[Service, bytes], Spoilt]] = {
    "no headers": lambda mail, body: ({}, body),
    "no id": _without("id"),
    "no time": _without("timestamp"),
    "no signature": _without("signature"),
    "a blank id": _in_place_of("id", ""),
    "a blank time": _in_place_of("timestamp", "  "),
    "a blank signature": _in_place_of("signature", ""),
    "signed with another key": lambda mail, body: (mail.headers(body, signing=_made_up()), body),
    "a body changed by one byte": lambda mail, body: (mail.headers(body), body.replace(b"otters", b"ottars")),
    "a body written anew": lambda mail, body: (mail.headers(body), json.dumps(json.loads(body), indent=1).encode()),
    "another id": _in_place_of("id", "msg_another"),
    "another time": lambda mail, body: ({**mail.headers(body), "webhook-timestamp": str(mail.now - 1)}, body),
    "301 seconds old": _signed_with(late=301),
    "301 seconds ahead": _signed_with(late=-301),
    "a day old": _signed_with(late=24 * 60 * 60),
    "a blank id, signed": _signed_with(notice_id="   "),
    "an id with a tab": _signed_with(notice_id="msg_\tone"),
    "an id beyond ASCII": _signed_with(notice_id="msg_\xe9"),
    "an id over 1,024 characters": _signed_with(notice_id="m" * 1025),
    "a time with a sign": lambda mail, body: (mail.headers(body, sent_at=f"+{mail.now}"), body),
    "a time with a fraction": lambda mail, body: (mail.headers(body, sent_at=f"{mail.now}.0"), body),
    "a time of 13 digits": lambda mail, body: (mail.headers(body, sent_at=str(mail.now).zfill(13)), body),
    "a time of other digits": lambda mail, body: (mail.headers(body, sent_at=f"{str(mail.now)[:-1]}\xb2"), body),
    "a time in words": _signed_with(sent_at="now"),
    "only a v2 entry": _entries(lambda right: f"v2,{right}"),
    "an entry without a comma": _entries(lambda right: f"v1 {right}"),
    "the signature alone": _entries(lambda right: right),
    "a version in capitals": _entries(lambda right: f"V1,{right}"),
    "a signature with one letter more": _entries(lambda right: f"v1,{right}A"),
    "the right one as the eleventh": _entries(lambda right: " ".join([*(_wrong() for _ in range(10)), f"v1,{right}"])),
    "a header over 1,024 characters": _entries(lambda right: f"v1,{right} ".ljust(1025, "x")),
}


@pytest.mark.parametrize("spoil", NOT_PROVEN_NOTICES.values(), ids=NOT_PROVEN_NOTICES)
def test_what_is_not_proven_is_refused_with_one_answer_and_changes_nothing(sender, spoil):
    mail = sender()
    _subscribe("ann@example.com")
    body = _body("email.complained", "ann@example.com")
    headers, sent = spoil(mail, body)
    assert _error(mail.client.post(PATH, content=sent, headers=headers)) == NOT_PROVEN
    assert _addresses() == ["ann@example.com"] and _count(NewsletterProof) == 0
    assert mail.send(body).status_code == 204 and _addresses() == []  # the notice itself is right


PROVEN_NOTICES: Dict[str, Callable[[Service, bytes], Spoilt]] = {
    **{f"{late} seconds late": _signed_with(late=late) for late in (-300, -299, 0, 299, 300)},
    "an id of 1,024 characters": _signed_with(notice_id="m" * 1024),
    "a time of 12 digits": lambda mail, body: (mail.headers(body, sent_at=str(mail.now).zfill(12)), body),
    "the right one first of several": _entries(lambda right: f"v1,{right} {_wrong()} v2,{_made_up()}"),
    "the right one sixth": _entries(lambda right: " ".join([*(_wrong() for _ in range(5)), f"v1,{right}", _wrong()])),
    "the right one tenth": _entries(lambda right: " ".join([*(_wrong() for _ in range(9)), f"v1,{right}"])),
    "a header of 1,024 characters": _entries(lambda right: f"v1,{right} ".ljust(1024, "x")),
}


@pytest.mark.parametrize("spoil", PROVEN_NOTICES.values(), ids=PROVEN_NOTICES)
def test_what_the_scheme_allows_passes(sender, spoil):
    mail = sender()
    _subscribe("ann@example.com")
    headers, body = spoil(mail, _body("email.complained", "ann@example.com"))
    assert mail.client.post(PATH, content=body, headers=headers).status_code == 204
    assert _addresses() == []


@pytest.mark.parametrize("marked", [True, False], ids=["with the mark", "without it"])
@pytest.mark.parametrize("size", [24, 32, 64])
def test_the_secret_works_as_it_is_written_with_the_mark_and_without(sender, marked, size):
    signing = (MARK if marked else "") + _made_up(size)
    mail = sender(signing=signing)
    _subscribe("ann@example.com")
    assert mail.says("email.complained", "ann@example.com").status_code == 204 and _addresses() == []


@pytest.mark.parametrize("prefix", ["mailer", "Mail-Service-2"])
def test_the_names_of_the_headers_begin_with_what_is_set(sender, prefix):
    mail = sender(prefix=prefix)
    _subscribe("ann@example.com")
    body = _body("email.complained", "ann@example.com")
    usual = Service(mail.client, mail.signing, datetime.fromtimestamp(mail.now, timezone.utc), "webhook")
    assert _error(usual.send(body)) == NOT_PROVEN and _addresses() == ["ann@example.com"]
    assert mail.send(body).status_code == 204 and _addresses() == []


def test_the_signature_and_the_reading_can_be_tried_without_a_server(at):
    signing, body = _made_up(), _body("email.bounced", "ann@example.com", **_bounce("Transient"))
    notice_id, sent_at = "msg_alone", str(int(at.timestamp()))
    entry = _signature(signing, notice_id, sent_at, body)
    assert events.proven(signing, notice_id, sent_at, entry, body, at)
    assert events.proven(MARK + signing, notice_id, sent_at, entry, body, at)
    assert not events.proven(signing, notice_id, sent_at, entry, body + b" ", at)
    assert not events.proven("", notice_id, None, entry, body, at)
    assert events.read(body) == events.Notice("email.bounced", None, ("ann@example.com",))
    assert events.read(_body("email.opened", "ann@example.com")) == events.Notice("another", None, ("ann@example.com",))
    assert events.read(b"{}") is None


# --------------------------------------------------------------------------- #
# How much, and how often
# --------------------------------------------------------------------------- #


def _of_size(size: int) -> bytes:
    """A complaint about ann that is ``size`` bytes long."""
    short = _body("email.complained", "ann@example.com", subject="")
    return _body("email.complained", "ann@example.com", subject="x" * (size - len(short)))


@pytest.mark.parametrize("pieces", [False, True], ids=["in one", "in pieces"])
def test_a_body_of_65_536_bytes_is_read_and_one_byte_more_is_too_much(sender, pieces):
    mail = sender()
    _subscribe("ann@example.com")

    def post(body: bytes, headers: Dict[str, Any]):
        parts = iter([body[i:i + 4096] for i in range(0, len(body), 4096)])
        return mail.client.post(PATH, content=parts if pieces else body, headers=headers)

    more, most = _of_size(65_537), _of_size(65_536)
    assert (len(most), len(more)) == (65_536, 65_537)
    for headers in (mail.headers(more), {}):  # signed or not: it is not read so far as to tell
        r = post(more, headers)
        assert (r.status_code, r.json()["code"]) == (413, "payload_too_large")
    assert _addresses() == ["ann@example.com"]
    assert post(most, mail.headers(most)).status_code == 204 and _addresses() == []


def test_over_the_limit_it_answers_429_and_reads_nothing(sender):
    mail = sender(RAG_LIMITS__ENABLED="true", RAG_LIMITS__NEWSLETTER_EVENTS_PER_CALLER="[3, 3600]")
    _subscribe("ann@example.com")
    body = _body("email.complained", "ann@example.com")
    here, there = {"X-Forwarded-For": "198.51.100.7"}, {"X-Forwarded-For": "198.51.100.8"}
    # Counted before the signature is looked at: unsigned ones use up the caller's hour as signed ones do.
    assert [mail.send(body, {}, **here).status_code for _ in range(3)] == [401] * 3
    over = mail.send(body, None, **here)
    assert (over.status_code, over.json()["code"]) == (429, "too_many_requests") and int(over.headers["Retry-After"]) > 0
    assert _addresses() == ["ann@example.com"]
    assert mail.send(body, None, **there).status_code == 204 and _addresses() == []


def test_a_caller_has_600_an_hour_and_an_ipv6_48_1800():
    limits = LimitsSettings()
    assert (limits.newsletter_events_per_caller, limits.newsletter_events_per_block) == (Limit(600, 3600), Limit(1800, 3600))


# --------------------------------------------------------------------------- #
# What is kept and said of one
# --------------------------------------------------------------------------- #

ADDRESS = "marrowgate.reader@example.com"


def test_no_address_body_signature_or_secret_is_logged_kept_or_answered_also_when_the_route_breaks(sender, caplog, monkeypatch):
    caplog.set_level(logging.DEBUG)
    mail = sender(signing=MARK + _made_up())
    body = _body("email.complained", ADDRESS, "Other.Marrowgate@example.com", subject="A made-up heron subject")
    headers = mail.headers(body)
    answers = [mail.send(body, headers)]
    _subscribe(ADDRESS)
    answers += [mail.send(body, {}), mail.send(body, mail.headers(body, signing=_made_up()))]
    answers += [mail.send(_of_size(70_000)), mail.send(b'{"type": "' + ADDRESS.encode())]
    # A type is quoted nowhere: it is read from the body like anything else.
    answers += [mail.says(ADDRESS, ADDRESS), mail.says("email.complained", f"{ADDRESS} {ADDRESS}")]
    assert [r.status_code for r in answers] == [204, 401, 401, 413, 204, 204, 204]

    right = headers["webhook-signature"].removeprefix("v1,")
    # Not in the line that raises: a traceback shows the lines of code, never the text of an error.
    said = f"could not handle {ADDRESS} {right} {mail.signing} {body.decode()}"

    def broken(error: type) -> Callable[..., Any]:
        def raising(*args: Any, **kwargs: Any) -> None:
            raise error(said)

        return raising

    for module, function, error in (
        (events, "proven", RuntimeError),
        (events, "read", RuntimeError),
        (subscribers, "stop_address", RuntimeError),
        (stopping, "stop", RuntimeError),
        (subscribers, "stop_address", ValueError),  # one whose text the site otherwise answers with
        (events, "normalize_email", KeyError),
    ):
        with monkeypatch.context() as patch:
            patch.setattr(module, function, broken(error))
            r = mail.send(body)
            assert (r.status_code, r.json()["code"]) == (500, "internal_error"), (function, error)
            answers.append(r)

    hidden = ("marrowgate", "heron subject", right, mail.signing.removeprefix(MARK))
    logged = [  # httpx is the test's own side of the call, not the server's
        f"{record.getMessage()} {record.exc_text or ''} {record.args!r}"
        for record in caplog.records if not record.name.startswith("httpx")
    ]
    assert any("A notice from the mail service: email.complained, naming 2 addresses." in line for line in logged)
    assert any("A notice from the mail service: another, naming 1 addresses." in line for line in logged)
    assert any("/api/v1/newsletter/events" in line for line in logged) and any("RuntimeError" in line for line in logged)
    assert [(one, line) for line in logged for one in hidden if one.lower() in line.lower()] == []
    with session_scope() as db:
        columns = SiteError.__table__.columns
        kept = [{column.name: getattr(row, column.key) for column in columns} for row in db.scalars(select(SiteError))]
    assert kept and not any(one.lower() in str(kept).lower() for one in hidden)
    assert not [one for r in answers for one in hidden if one.lower() in f"{r.text} {r.headers}".lower()]


def test_every_way_of_stopping_fits_the_column_that_says_it():
    said = {value for name, value in vars(stopping).items() if name.isupper() and isinstance(value, str)}
    assert said == {"link", "one-click", "account", "deleted", "bounced", "complaint", "suppressed"}
    column = NewsletterProof.__table__.c.stopped_by.type.length
    assert column and all(len(one) <= column for one in said)


# --------------------------------------------------------------------------- #
# The settings
# --------------------------------------------------------------------------- #


def _not_base64() -> str:
    return secrets.token_hex(20) + "!" + secrets.token_hex(3)


def _url_safe() -> str:
    return base64.urlsafe_b64encode(b"\xfb\xef" + secrets.token_bytes(30)).decode()


NOT_A_SECRET = {
    "not base64": _not_base64,
    "not base64 after the mark": lambda: MARK + _not_base64(),
    "of the other alphabet": _url_safe,
    "with a space in it": lambda: _made_up()[:20] + " " + _made_up()[20:],
    "23 bytes": lambda: _made_up(23),
    "23 bytes after the mark": lambda: MARK + _made_up(23),
    "65 bytes": lambda: _made_up(65),
    "letters beyond ASCII": lambda: _made_up()[:-4] + "\xe9" * 4,
    "the mark twice": lambda: MARK + MARK + _made_up(),
}


@pytest.mark.parametrize("make", NOT_A_SECRET.values(), ids=NOT_A_SECRET)
def test_a_secret_that_is_none_stops_the_start_which_names_the_setting_and_quotes_nothing_of_it(start, make):  # noqa: F811
    value = make()
    with pytest.raises(ValidationError) as refused:
        start(RAG_NEWSLETTER__EVENTS_SECRET=value)
    told = "".join(traceback.format_exception(refused.value)) + str(refused.value) + repr(refused.value)
    assert "RAG_NEWSLETTER__EVENTS_SECRET" in str(refused.value)
    own = value.removeprefix(MARK).removeprefix(MARK)
    assert not [own[i:i + 6] for i in range(len(own) - 5) if own[i:i + 6] in told]


def test_a_secret_with_space_around_it_is_taken_without_it(start):  # noqa: F811
    signing = MARK + _made_up()
    start(RAG_NEWSLETTER__EVENTS_SECRET=f"  {signing}\n")
    assert get_settings().newsletter.events_secret == signing


@pytest.mark.parametrize("value", ["", "  ", "web hook", "webhook:", "web_hook", "w\xe9bhook", "w" * 41, "webhook-id\r\nx"])
def test_a_beginning_that_no_header_name_can_have_is_refused(start, value):  # noqa: F811
    with pytest.raises(ValidationError, match="RAG_NEWSLETTER__EVENTS_HEADERS"):
        start(RAG_NEWSLETTER__EVENTS_HEADERS=value)


def test_the_defaults_are_no_secret_and_webhook(start):  # noqa: F811
    start()
    settings = get_settings().newsletter
    assert (settings.events_secret, settings.events_headers) == (None, "webhook")
    start(RAG_NEWSLETTER__EVENTS_HEADERS=" " + "w" * 40 + " ")
    assert get_settings().newsletter.events_headers == "w" * 40
