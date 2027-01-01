"""
New findings by mail: asking, confirming and stopping, the switch on the Account page (see :mod:`src.newsletter`), and the
mail service's notices.

The routes of ``router`` are there only where the feature is on, the one of ``stop_router`` always, the one of
``events_router`` where the signing secret for its notices is set (``src/api/app.py``). Asking, confirming and stopping
need no sign-in; a token is what lets somebody confirm or stop. None of them does anything on a GET, since mail scanners
open links. A notice needs no sign-in either: its signature is what lets it in (:mod:`src.newsletter.events`).

**Asking says nothing about an address.** The answer, and the time it takes, are the same for one that is new, one that
waits and one that is on the list already (which gets no mail): a request is answered after ``auth.reset_floor_seconds``
whatever happened, the mail having until just before then, and it takes one of the day's confirming mails also where
none goes. Else whoever filled the day to one short could see from the next answer whether an address is on the list.
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, EmailStr, Field
from starlette.requests import ClientDisconnect

from src import newsletter, where_offered
from src.api import ratelimit
from src.api.dependencies import get_current_user, get_request_id
from src.auth import emails
from src.auth.service import normalize_email
from src.config import get_settings
from src.db.models import User
from src.newsletter import events, links, stopping, subscribers, sweeps
from src.refused import Refused

router = APIRouter(tags=["newsletter"], prefix="/newsletter")
#: Stopping the mails, by itself: there also where the feature is off, so that a mail that was sent can always stop them.
stop_router = APIRouter(tags=["newsletter"], prefix="/newsletter")
#: The mail service's notices, by themselves: there where their signing secret is set, also where the feature is off, since a
#: sign-up that is there has to be stoppable.
events_router = APIRouter(tags=["newsletter"], prefix="/newsletter")

#: The mail has to be with the mail server this long before the response goes (as for a reset link).
_MAIL_MARGIN_SECONDS = 0.2
NOT_OFFERED = "New findings by mail are not offered where you are. The feed of the Findings works everywhere."
TOO_MANY_TODAY = "Too many sign-ups today. Try again tomorrow."
NOT_SENT = "The mail could not be sent. Try again in a while."
INVALID_LINK = "This link does not work any more. Ask for new findings again."
NOT_SIGNED = "This notice does not carry a signature of the mail service."


class AskRequest(BaseModel):
    email: EmailStr


class AskResponse(BaseModel):
    request_id: str


class ConfirmRequest(BaseModel):
    token: str = Field(..., max_length=200)


class ConfirmResponse(BaseModel):
    state: Literal["confirmed"] = "confirmed"
    request_id: str


class StopResponse(BaseModel):
    state: Literal["stopped"] = "stopped"
    request_id: str


class SwitchRequest(BaseModel):
    on: bool


class MineResponse(BaseModel):
    state: Literal["none", "pending", "confirmed"]
    request_id: str


async def offered_here() -> None:
    """Nobody signs up where accounts are not offered (src/where_offered.py). Before anything is counted or written."""
    where_offered.check(NOT_OFFERED)


def _mail_deadline(started: float) -> float:
    return started + get_settings().auth.reset_floor_seconds - _MAIL_MARGIN_SECONDS


def _ask(request: Request, address: str, source: str, deadline: float, account: Optional[str] = None) -> None:
    """Count the ask, write it down and mail the link that confirms it. An address on the list already gets nothing."""
    counted = ratelimit.enforce(request, "newsletter_ask", address=address)
    try:
        counted += ratelimit.enforce(request, "newsletter_ask_today")
    except ratelimit.TooManyRequests as over:
        ratelimit.give_back(counted)  # nothing was asked for
        # A limit that was reached, not a failure of the site: nothing is kept of it for the admin.
        wait = {"retry_after_s": over.retry_after_s}
        raise Refused(TOO_MANY_TODAY, code="mail_cap", status=429, details=wait) from None
    sweeps.run_if_due()
    asked = subscribers.ask(address, source, account=account)
    if asked is None:
        return  # on the list already. The day keeps its count: see the module's docstring
    if not emails.send_newsletter_confirm(address, links.confirm_page(asked.token), deadline=deadline):
        subscribers.take_back(asked)
        ratelimit.give_back(counted)  # no mail went out
        raise Refused(NOT_SENT, code="mail_server", status=503)


@router.post("/ask", response_model=AskResponse, status_code=202, dependencies=[Depends(offered_here)])
async def ask(req: AskRequest, request: Request, request_id: str = Depends(get_request_id)) -> AskResponse:
    """Ask for new findings by mail. Nothing is sent after the mail that confirms it until its button is pressed."""
    started = time.monotonic()
    address = normalize_email(req.email)
    if len(address) > 320:  # the column: lower case can be longer than what was typed
        raise HTTPException(status_code=422, detail="That is not a valid email address.")
    await run_in_threadpool(_ask, request, address, newsletter.FORM, _mail_deadline(started))
    await asyncio.sleep(max(0.0, started + get_settings().auth.reset_floor_seconds - time.monotonic()))
    return AskResponse(request_id=request_id)


@router.post("/confirm", response_model=ConfirmResponse)
def confirm(req: ConfirmRequest, request: Request, request_id: str = Depends(get_request_id)) -> ConfirmResponse:
    """The button of the confirming mail."""
    ratelimit.enforce(request, "newsletter_act")
    sweeps.run_if_due()
    if not subscribers.confirm(req.token):
        raise Refused(INVALID_LINK, code="invalid_link", status=400)
    return ConfirmResponse(request_id=request_id)


def _token_of(body: bytes) -> str:
    """The token of a JSON body, or "" where there is none."""
    try:
        sent = json.loads(body)
    except (ValueError, RecursionError):
        return ""
    token = sent.get("token") if isinstance(sent, dict) else None
    return token if isinstance(token, str) else ""


@stop_router.post("/stop", response_model=StopResponse)
async def stop(request: Request, t: Optional[str] = None, request_id: str = Depends(get_request_id)) -> StopResponse:
    """Stop the mails: the button of the page the link in a mail opens (the token in the body), or a mail program's own
    "unsubscribe" (RFC 8058), which posts ``List-Unsubscribe=One-Click`` to the address in the mail's header (the token
    in it). Always answers the same, with no sign-in, cookie or redirect."""
    await run_in_threadpool(ratelimit.enforce, request, "newsletter_act")
    by = stopping.LINK if t is None else stopping.ONE_CLICK
    token = _token_of(await request.body()) if t is None else t
    await run_in_threadpool(sweeps.run_if_due)
    await run_in_threadpool(subscribers.stop_by_token, token, by)
    return StopResponse(request_id=request_id)


async def _whole_of(request: Request) -> bytes:
    """The body as it came, read by hand: no further than a notice may go, and nothing of it is parsed before its signature
    is checked."""
    body = bytearray()
    try:
        async for part in request.stream():
            body += part
            if len(body) > events.BODY_BYTES:
                raise HTTPException(status_code=413, detail="That is more than this can take.")
    except ClientDisconnect:
        pass  # what came of it carries no signature that fits
    return bytes(body)


@events_router.post("/events", status_code=204, response_class=Response)
async def take_notice(request: Request) -> Response:
    """A notice from the mail service that a mail bounced, was marked as spam or was held back by it. Its signature is what
    lets it in. A proven one is answered 204 whatever it says, and whether or not an address it names is on the list, so
    that the answer tells nothing of the list and the notice is not sent again."""
    await run_in_threadpool(ratelimit.enforce, request, "newsletter_events")
    body = await _whole_of(request)
    settings = get_settings().newsletter
    prefix, header = settings.events_headers, request.headers.get
    if not events.proven(
        settings.events_secret or "", header(f"{prefix}-id"), header(f"{prefix}-timestamp"), header(f"{prefix}-signature"),
        body, newsletter.now(),
    ):
        raise Refused(NOT_SIGNED, code="bad_signature", status=401)
    try:
        await run_in_threadpool(events.act, body)
    except ValueError as exc:  # src/api/errors.py answers one with its text, which could quote an address
        raise RuntimeError("A notice from the mail service could not be acted on.") from exc
    return Response(status_code=204)


# --------------------------------------------------------------------------- #
# The switch on the Account page
# --------------------------------------------------------------------------- #


def _state(user: User) -> subscribers.State:
    """What the account is told: of an address it never confirmed, only what its own switch made."""
    return subscribers.state_of(user.email, own_only=not user.email_verified)


@router.get("/mine", response_model=MineResponse)
def mine(user: User = Depends(get_current_user), request_id: str = Depends(get_request_id)) -> MineResponse:
    """Whether the account's own address gets new findings by mail."""
    sweeps.run_if_due()
    return MineResponse(state=_state(user), request_id=request_id)


def _switch(request: Request, user: User, on: bool, deadline: float) -> subscribers.State:
    """Turn the account's sign-up on or off, and say what it is then."""
    sweeps.run_if_due()
    if not on:
        subscribers.stop_address(user.email, stopping.ACCOUNT, own_only=not user.email_verified)
        return _state(user)
    where_offered.check(NOT_OFFERED)
    if user.email_verified:
        ratelimit.enforce(request, "newsletter_ask", address=user.email)
        subscribers.turn_on(user.id, user.email)
        return _state(user)
    _ask(request, user.email, newsletter.ACCOUNT, deadline, account=user.id)
    state = _state(user)
    return "pending" if state == "none" else state  # "none": the form asked for this address, which is not told


@router.put("/mine", response_model=MineResponse)
async def set_mine(
    req: SwitchRequest, request: Request, user: User = Depends(get_current_user), request_id: str = Depends(get_request_id),
) -> MineResponse:
    """On: at once where the account's address is confirmed, else by the confirming mail. Off: stop."""
    started = time.monotonic()
    state = await run_in_threadpool(_switch, request, user, req.on, _mail_deadline(started))
    if req.on and not user.email_verified:
        # Whether there was a mail to send must not show here either: see the module's docstring.
        await asyncio.sleep(max(0.0, started + get_settings().auth.reset_floor_seconds - time.monotonic()))
    return MineResponse(state=state, request_id=request_id)
