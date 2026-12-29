"""
What the admin does with new findings by mail (see :mod:`src.newsletter.issues`).

* ``GET  /admin/newsletter``                 numbers, and a line for each finding
* ``POST /admin/newsletter/{slug}/test``     the issue to the admin's own address
* ``POST /admin/newsletter/{slug}/start``    keep it as it will be sent, with one waiting delivery for each subscriber
* ``POST /admin/newsletter/{slug}/next``     send one batch
* ``POST /admin/newsletter/{slug}/again``    put what failed back to waiting

All are for the admin alone, signed in and with a confirmed address (``require_site_admin``, which ``src/api/app.py``
puts before them). No answer holds an address. They are there only where the feature is on.
"""

from __future__ import annotations

import re
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from src.api.dependencies import get_request_id, require_site_admin
from src.db.models import User
from src.newsletter import findings, issues, sweeps

router = APIRouter(tags=["admin"])

#: What a finding's slug looks like. Anything else is none, and no database is asked about it.
_SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,119}")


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


@router.get("/admin/newsletter", response_model=Overview)
def read_newsletter(request_id: str = Depends(get_request_id)) -> Overview:
    sweeps.run_if_due()
    return Overview(request_id=request_id, **issues.overview())


@router.post("/admin/newsletter/{slug}/test", response_model=TestSent)
def send_test(slug: str = Depends(_slug), user: User = Depends(require_site_admin)) -> TestSent:
    """Send the issue to the admin's own address."""
    issues.try_out(slug, user.email)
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
