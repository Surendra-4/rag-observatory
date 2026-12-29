"""Counting how the site is used; the rules are in :mod:`src.usage`.

* ``POST /usage``            what a page tells of how it was used
* ``GET  /account/usage``    whether your account is counted
* ``PUT  /account/usage``    turn that off, which deletes what was counted, or on
* ``GET  /dashboard/usage``  totals over all accounts, for the admin

What the server sees for itself (a question asked, a file added) is counted by the
routes that do it, through :func:`src.api.dependencies.count_later`.
"""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field, StrictBool
from sqlalchemy.orm import Session
from starlette.requests import ClientDisconnect

from src import usage
from src.api import ratelimit
from src.api.dependencies import (
    bearer_token,
    get_current_user,
    get_db_session,
    get_optional_user,
    require_admin_if_enabled,
)
from src.auth.service import note_active

router = APIRouter(tags=["usage"])

#: Room for a full call: 20 events of the longest names and numbers.
BODY_BYTES = 8 * 1024

# The body is read by hand (see _what_was_sent); this says what it is.
_EVENTS = {
    "requestBody": {
        "required": True,
        "content": {"application/json": {"schema": {
            "type": "object",
            "title": "UsageEvents",
            "required": ["events"],
            "additionalProperties": False,
            "properties": {"events": {
                "type": "array",
                "maxItems": usage.EVENTS_PER_CALL,
                "items": {
                    "type": "object",
                    "required": ["name"],
                    "additionalProperties": False,
                    "properties": {
                        "name": {"type": "string", "enum": [n for n, event in usage.EVENTS.items() if event.sent_by == "page"]},
                        "kind": {"type": "string", "description": "A word from the event's own list, where it has one."},
                        "n": {"type": "integer", "minimum": 0, "description": "A count, where the event has one."},
                        "ms": {"type": "integer", "minimum": 0, "description": "How long it took, where the event has it."},
                    },
                },
            }},
        }}},
    },
}


class UsageChoice(BaseModel):
    counted: StrictBool = Field(description="Whether how this account uses the site is counted.")


class UsageFeature(BaseModel):
    name: str
    counts: List[Optional[int]] = Field(description="How often it was done, a number for each day.")


class UsagePath(BaseModel):
    signed_up: Optional[int]
    added_a_file: Optional[int]
    asked: Optional[int]
    built_an_index: Optional[int]


class UsagePublicPage(BaseModel):
    page: str
    counts: List[int] = Field(description="How often it was read by someone not signed in, a number for each day.")


class UsageTotals(BaseModel):
    """Null in place of a number: fewer than 3 accounts are behind it. The admin's own is not one of them."""

    on: bool = Field(description="Whether this server counts at all.")
    days: List[str] = Field(description="In UTC, the oldest first, yesterday last: a day is told of when it is over.")
    active: List[Optional[int]] = Field(description="Accounts that did anything that is counted, for each day.")
    features: List[UsageFeature]
    path: UsagePath = Field(description="Accounts made in these days, and how many of them did each of the others at least once.")
    public: List[UsagePublicPage]
    not_counted: Optional[int] = Field(description="Accounts that have counting turned off.")


async def _what_was_sent(request: Request) -> List[usage.Happened]:
    """The events in the body that can be counted. By hand and not by a model, so
    that nothing wrong with it is answered, logged or quoted."""
    body = bytearray()
    try:
        async for part in request.stream():
            body += part
            if len(body) > BODY_BYTES:
                return []
        sent: Any = json.loads(bytes(body))
    except (ValueError, RecursionError, ClientDisconnect):  # the last: the page was closed as it sent this
        return []
    return usage.from_page(sent)


@router.post("/usage", status_code=204, response_class=Response, openapi_extra=_EVENTS)
def tell_usage(
    request: Request,
    events: List[usage.Happened] = Depends(_what_was_sent),
    user=Depends(get_optional_user),
) -> Response:
    """Count what a page tells. Always answers 204, whether any of it was counted or
    not: a name, a word or a field that is not listed, too many, a server or an
    account that does not count."""
    if events and usage.counting():
        usage.quietly(lambda: _take(request, events, user))
    return Response(status_code=204)


def _take(request: Request, events: List[usage.Happened], user) -> None:
    if user is not None:
        with usage.writing() as db:
            # Whether it is counted comes before the limit, which would count it too.
            if usage.is_counted(db, user.id) and ratelimit.fits(
                db, request, "usage", account=user.id, counts_as=len(events),
            ):
                usage.add(db, user.id, events)
                # Reading the site is being active on it, for the admin's page. Not for a call that was refused.
                note_active(db, user.id)
    # A sign-in that has ended, or could not be checked, is not taken for a visitor:
    # whoever that was may have counting off.
    elif bearer_token(request) is None and ratelimit.fits_here(request, "usage_by_visitors", len(events)):
        usage.take_from_a_visitor(events)


@router.get("/account/usage", response_model=UsageChoice)
def read_choice(user=Depends(get_current_user), db: Session = Depends(get_db_session)) -> UsageChoice:
    return UsageChoice(counted=usage.is_counted(db, user.id))


@router.put("/account/usage", response_model=UsageChoice)
def make_choice(
    choice: UsageChoice, user=Depends(get_current_user), db: Session = Depends(get_db_session),
) -> UsageChoice:
    """Turn counting off or on for your account. Off deletes what was counted for it."""
    usage.set_counted(db, user.id, choice.counted)
    db.commit()
    return choice


@router.get("/dashboard/usage", response_model=UsageTotals, dependencies=[Depends(require_admin_if_enabled)])
def read_totals(
    days: int = Query(default=30, description="The last 7, 30 or 90 that are over."),
    db: Session = Depends(get_db_session),
) -> Dict[str, Any]:
    """How the site was used, over all accounts but the admin's. A day's numbers stay as they were when it was over."""
    if days not in usage.PERIODS:
        raise HTTPException(status_code=422, detail="Choose 7, 30 or 90 days.")
    return usage.totals(db, days)
