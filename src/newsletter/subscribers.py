"""
Who asked for new findings by mail: asking, confirming, the Account page's switch, and stopping.

A sign-up is found by its address, and its two tokens are what the links in the mails carry. Of the one in the
confirming mail only a digest is kept. The other, which every later mail needs to stop, is kept as it is.

Each function here opens its own transaction and commits before it returns: the mail that goes out after :func:`ask` must
not hold rows while it waits for the mail server.
"""

from __future__ import annotations

import re
import secrets
from datetime import datetime, timedelta
from typing import Any, Dict, Literal, NamedTuple, Optional, cast

from sqlalchemy import CursorResult, delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from src import newsletter
from src.auth import service
from src.auth.security import token_digest
from src.config import get_settings
from src.db.models import NewsletterProof, NewsletterSubscriber
from src.db.session import session_scope
from src.newsletter import stopping

State = Literal["none", "pending", "confirmed"]
#: What a token of this site looks like. Anything else is no token, and no database is asked about it.
_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")


class Asked(NamedTuple):
    """A sign-up that is waiting for the button in the mail."""

    id: str
    token: str  # for the mail: the table holds its digest
    before: Optional[Dict[str, Any]]  # what a waiting one had before; None: this one is new


def new_token() -> str:
    return secrets.token_urlsafe(32)


def _too_old(asked_at: datetime) -> bool:
    """A sign-up not confirmed in this time is gone, also before a sweep has deleted it."""
    days = get_settings().newsletter.unconfirmed_days
    return newsletter.as_utc(asked_at) < newsletter.now() - timedelta(days=days)


def ask(address: str, source: str, *, account: Optional[str] = None) -> Optional[Asked]:
    """Write down that ``address`` (in its stored form) asks, and give what its confirming mail needs. None where it is on the
    list already, so that nothing is sent.

    ``account`` is one that asks with its switch and never confirmed its address. It leaves a sign-up that the form made
    as it is, with nothing sent; and nothing is written for an account that is being deleted.
    """
    try:
        return _ask(address, source, account)
    except IntegrityError:  # another request wrote the row of this address in the same moment
        return _ask(address, source, account)


def _ask(address: str, source: str, account: Optional[str]) -> Optional[Asked]:
    token = new_token()
    asked: Dict[str, Any] = {
        "source": source, "wording": newsletter.WORDING, "asked_at": newsletter.now(), "confirm_digest": token_digest(token),
    }
    with session_scope() as db:
        if account is not None:
            service.hold_account(db, account)  # on Postgres it cannot go until this commits
        row = db.scalar(select(NewsletterSubscriber).where(NewsletterSubscriber.email == address))
        if row is None:
            new = NewsletterSubscriber(email=address, state=newsletter.PENDING, stop_token=new_token(), **asked)
            db.add(new)
            db.flush()
            made = Asked(new.id, token, None)
        else:
            before = {name: getattr(row, name) for name in asked}
            again = update(NewsletterSubscriber).where(
                NewsletterSubscriber.id == row.id, NewsletterSubscriber.state == newsletter.PENDING,
            )
            if account is not None:  # also where the form asked for it since it was read
                again = again.where(NewsletterSubscriber.source == newsletter.ACCOUNT)
            changed = db.execute(again.values(**asked), execution_options={"synchronize_session": False})
            if cast(CursorResult[Any], changed).rowcount != 1:
                return None  # on the list, or not for this account to touch
            made = Asked(row.id, token, before)
        if account is not None:
            service.hold_account(db, account)  # on SQLite, now that this transaction writes, it is still there
    return made


def take_back(asked: Asked) -> None:
    """Undo :func:`ask` where the mail could not be sent: a new sign-up goes, a waiting one is as it was before, so that
    the link in its earlier mail still works. Whatever another request did to it meanwhile stays."""
    this = (
        NewsletterSubscriber.id == asked.id, NewsletterSubscriber.confirm_digest == token_digest(asked.token),
        NewsletterSubscriber.state == newsletter.PENDING,
    )
    with session_scope() as db:
        if asked.before is None:
            db.execute(delete(NewsletterSubscriber).where(*this), execution_options={"synchronize_session": False})
        else:
            put_back = update(NewsletterSubscriber).where(*this).values(**asked.before)
            db.execute(put_back, execution_options={"synchronize_session": False})


def confirm(token: str) -> bool:
    """Whether the sign-up of this link is confirmed now: also where it was before, so a second press answers the same."""
    if not _TOKEN.fullmatch(token):
        return False
    subscriber, of_token = NewsletterSubscriber, NewsletterSubscriber.confirm_digest == token_digest(token)
    with session_scope() as db:
        row = db.execute(select(subscriber.id, subscriber.state, subscriber.asked_at).where(of_token)).one_or_none()
        if row is None:
            return False
        if row.state == newsletter.CONFIRMED:
            return True
        if _too_old(row.asked_at):
            db.execute(delete(subscriber).where(subscriber.id == row.id), execution_options={"synchronize_session": False})
            return False
        db.execute(
            update(subscriber).where(subscriber.id == row.id, subscriber.state == newsletter.PENDING)
            .values(state=newsletter.CONFIRMED, confirmed_at=newsletter.now()),
            execution_options={"synchronize_session": False},
        )
        # Gone or changed in the same moment: what is there now says.
        return db.scalar(select(subscriber.state).where(of_token)) == newsletter.CONFIRMED


def stop_by_token(token: str, by: str) -> None:
    """Stop the sign-up of this link. One that is not there is answered like one that is, so nothing is said of it."""
    if _TOKEN.fullmatch(token):
        with session_scope() as db:
            stopping.stop(db, by, NewsletterSubscriber.stop_token == token)


def stop_address(address: str, by: str, *, own_only: bool = False) -> None:
    """See :func:`src.newsletter.stopping.stop_address`."""
    with session_scope() as db:
        stopping.stop_address(db, address, by, own_only=own_only)


def state_of(address: str, *, own_only: bool = False) -> State:
    """What there is for ``address``: with ``own_only``, only what an account's own switch made."""
    subscriber = NewsletterSubscriber
    query = select(subscriber.state, subscriber.asked_at).where(subscriber.email == address)
    if own_only:
        query = query.where(subscriber.source == newsletter.ACCOUNT)
    with session_scope() as db:
        row = db.execute(query).one_or_none()
    if row is None or row.state == newsletter.PENDING and _too_old(row.asked_at):
        return "none"
    return cast(State, row.state)


def turn_on(account: str, address: str) -> None:
    """The switch of an account whose address is confirmed already: a confirmed sign-up at once, with no mail."""
    try:
        _turn_on(account, address)
    except IntegrityError:  # another request wrote the row of this address in the same moment
        _turn_on(account, address)


def _turn_on(account: str, address: str) -> None:
    at = newsletter.now()
    now = {
        "state": newsletter.CONFIRMED, "source": newsletter.ACCOUNT, "wording": newsletter.WORDING, "asked_at": at,
        "confirmed_at": at,
    }
    with session_scope() as db:
        service.hold_account(db, account)
        found = db.scalar(select(NewsletterSubscriber.id).where(NewsletterSubscriber.email == address))
        if found is None:
            db.add(NewsletterSubscriber(email=address, stop_token=new_token(), **now))
            db.flush()
        else:
            db.execute(
                update(NewsletterSubscriber)
                .where(NewsletterSubscriber.id == found, NewsletterSubscriber.state == newsletter.PENDING).values(**now),
                execution_options={"synchronize_session": False},
            )
        service.hold_account(db, account)


def numbers(db: Session) -> Dict[str, int]:
    """How many asked and confirmed, how many have not confirmed yet, and how many stopped (the records of it)."""
    by_state: Dict[str, int] = {
        state: count for state, count in db.execute(
            select(NewsletterSubscriber.state, func.count()).group_by(NewsletterSubscriber.state)
        )
    }
    return {
        "confirmed": by_state.get(newsletter.CONFIRMED, 0),
        "pending": by_state.get(newsletter.PENDING, 0),
        "stopped": db.scalar(select(func.count()).select_from(NewsletterProof)) or 0,
    }
