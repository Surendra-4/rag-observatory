"""
What the admin does with new findings by mail (see :mod:`src.newsletter.issues`).

* ``GET  /admin/newsletter``                 numbers, and a line for each finding
* ``POST /admin/newsletter/{slug}/test``     the issue to the admin's own address, or to another one of theirs
* ``POST /admin/newsletter/{slug}/start``    keep it as it will be sent, with one waiting delivery for each subscriber
* ``POST /admin/newsletter/{slug}/next``     send one batch
* ``POST /admin/newsletter/{slug}/again``    put what failed back to waiting

All are for the admin alone, signed in and with a confirmed address (``require_site_admin``, which ``src/api/app.py``
puts before them). No answer holds an address. They are there only where the feature is on.

A test can go to another address of the admin's, to see the mail in another mail program. That address is taken from the
body alone, so that no log of requests holds it, and it is kept nowhere: no row, no line of the log, no failure that is
kept for the admin, no answer.
"""

from __future__ import annotations

import re
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from src.api import ratelimit
from src.api.dependencies import get_request_id, require_site_admin
from src.auth.service import normalize_email
from src.db.models import User
from src.newsletter import findings, issues, sweeps
from src.refused import Refused

router = APIRouter(tags=["admin"])

#: What a finding's slug looks like. Anything else is none, and no database is asked about it.
_SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,119}")
#: None of these says back what was typed.
NOT_AN_ADDRESS = "That is not a valid email address."
IN_THE_BODY = "Send the email address in the body of the request, not in its URL."
TOO_MANY_ELSEWHERE = "Too many tests to other addresses today. Try again tomorrow."


class People(BaseModel):
    confirmed: int = Field(description="Asked, and pressed the button in the mail: they get the issues.")
    pending: int = Field(description="Asked, and not yet confirmed.")
    stopped: int = Field(description="The records of sign-ups that were stopped.")


class Today(BaseModel):
    sent: int = Field(description="Issue mails of today (UTC), those to try an issue included.")
    allowed: int


class Issue(BaseModel):
    slug: str
    title: str
    date: str
    state: Literal["not_sent", "sending", "sent"] = Field(description='"sending": deliveries are still waiting.')
    total: int = Field(description="Deliveries made when it was started.")
    waiting: int
    sent: int
    failed: int
    not_known: int = Field(description="Claimed by a request that never said what became of them.")
    started_at: Optional[str]


class Overview(BaseModel):
    request_id: str
    as_of: str
    people: People
    today: Today
    issues: List[Issue] = Field(description="One for each finding, the newest first.")


class TestTo(BaseModel):
    email: Optional[str] = Field(
        default=None,
        description="Another address of the admin's, to send the test to. Left out: the admin's own. It is kept nowhere.",
    )


class TestSent(BaseModel):
    sent: bool = True


class Batch(Issue):
    done: bool = Field(description="Nothing waits any more.")
    day_used_up: bool = Field(description="No issue mail is left today.")


def _slug(slug: str) -> str:
    """The slug of a finding, or of an issue of one that was there."""
    if not _SLUG.fullmatch(slug) or not issues.is_known(slug):
        raise HTTPException(status_code=404, detail=issues.NO_FINDING)
    return slug


def _stored_form(typed: str) -> str:
    """The address as the site stores any."""
    try:
        address = normalize_email(typed)
    except ValueError:
        address = ""
    if not address or len(address) > 320:  # the site's longest: lower case can be longer than what was typed
        raise HTTPException(status_code=422, detail=NOT_AN_ADDRESS)
    return address


@router.get("/admin/newsletter", response_model=Overview)
def read_newsletter(request_id: str = Depends(get_request_id)) -> Overview:
    sweeps.run_if_due()
    return Overview(request_id=request_id, **issues.overview())


@router.post("/admin/newsletter/{slug}/test", response_model=TestSent)
def send_test(
    request: Request, body: Optional[TestTo] = None, slug: str = Depends(_slug), user: User = Depends(require_site_admin),
) -> TestSent:
    """Send the issue to the admin's own address or, with ``email`` in a JSON body, to another address of theirs.

    Either way it is the mail a subscriber gets, counted against the day's mails, and its links to stop belong to nobody.
    Tests to another address are counted for the whole site besides (``RAG_LIMITS__NEWSLETTER_TEST_ELSEWHERE_PER_DAY``,
    10 a day unless set: 429). That address is kept nowhere. What is no address, or stands in the URL, is refused (422).
    """
    if {"email", "to"} & set(request.query_params):  # so that no page is ever written that puts it there
        raise HTTPException(status_code=422, detail=IN_THE_BODY)
    to = user.email if body is None or body.email is None else _stored_form(body.email)
    try:
        counted = [] if to == user.email else ratelimit.enforce(request, "newsletter_test_elsewhere")
    except ratelimit.TooManyRequests as over:
        # A limit that was reached, not a failure of the site: nothing is kept of it for the admin.
        wait = {"retry_after_s": over.retry_after_s}
        raise Refused(TOO_MANY_ELSEWHERE, code="test_cap", status=429, details=wait) from None
    try:
        issues.try_out(slug, to)
    except Exception:
        ratelimit.give_back(counted)  # no mail went out
        raise
    return TestSent()


@router.post("/admin/newsletter/{slug}/start", response_model=Issue)
def start(slug: str = Depends(_slug)) -> Issue:
    finding = findings.get(slug)
    if finding is None:  # an issue of one that has gone from the file is kept, and not made anew
        raise HTTPException(status_code=404, detail=issues.NO_FINDING)
    issues.start(finding)
    return Issue(**issues.line(slug))


@router.post("/admin/newsletter/{slug}/next", response_model=Batch)
def next_batch(slug: str = Depends(_slug)) -> Batch:
    done, day_used_up = issues.send_batch(slug)
    return Batch(done=done, day_used_up=day_used_up, **issues.line(slug))


@router.post("/admin/newsletter/{slug}/again", response_model=Issue)
def again(slug: str = Depends(_slug)) -> Issue:
    issues.again(slug)
    return Issue(**issues.line(slug))
