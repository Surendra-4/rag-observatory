"""
Sign-ups that wait for their address to be confirmed.

Where people sign in and a mail server is set up, signing up makes no account
yet. What was typed waits here, under an id that only the browser it was typed
in is told; a code goes to the address; and the code, typed in that browser,
makes the account. Without a mail server no code can be sent, so there sign-up
makes the account at once and its address stays unproven.

A code rather than a link, so that only whoever signed up can finish it. If a
stranger signs up with your address, they never see the code, and the mail you
get holds nothing to press that would finish it for them.

Several sign-ups can wait for one address, each with a code of its own, so that
nobody can undo yours by signing up with your address as well. The first one
whose code is typed becomes the account, and the others go.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import time
import unicodedata
from typing import Any, NamedTuple, Optional, cast

from sqlalchemy import CursorResult, delete, update
from sqlalchemy.orm import Session

from src.auth import service
from src.auth.security import hash_password, token_digest
from src.config import get_settings
from src.db.models import PendingSignup, User

# With five tries for each code and five codes an hour for each address
# (``limits.sign_up_code_per_address``), guessing gets 25 tries an hour at one
# in a hundred million.
CODE_DIGITS = 8
MAX_TRIES = 5
CODE_MINUTES = 60


class Waiting(NamedTuple):
    """A sign-up that was just written down."""

    id: str  # for the browser that signed up: the table holds its digest
    email: str
    code: str  # for the mail: the table holds a keyed digest of it


def code_needed() -> bool:
    """Whether signing up takes a code sent to the address."""
    cfg = get_settings().auth
    return cfg.required and bool(cfg.smtp_host)


def _code_digest(row_id: str, code: str) -> str:
    """What the table holds instead of the code. Keyed, because eight digits are
    soon found from a plain digest, and bound to the sign-up it was sent for."""
    key = get_settings().auth.jwt_secret.encode("utf-8")
    return hmac.new(key, f"sign-up code\n{row_id}\n{code}".encode("utf-8"), hashlib.sha256).hexdigest()


def _digits(typed: str) -> str:
    """The digits of ``typed``: pasted with spaces, or from a keyboard that
    writes them in another script."""
    return "".join(str(unicodedata.decimal(c)) for c in typed if c.isdecimal())


def begin(db: Session, *, email: str, password: str, name: Optional[str]) -> Waiting:
    """Write a sign-up down until its code is typed. ``email`` and ``password``
    have been through :func:`src.auth.service.check_new_account`.

    Also for an address that has an account: whoever signs up is told the same, and
    every try at a code after it goes the same way. That code is sent to nobody."""
    password_hash = hash_password(password)  # slow, so before anything is written
    forget_ended(db)
    signup_id, code = secrets.token_urlsafe(32), f"{secrets.randbelow(10 ** CODE_DIGITS):0{CODE_DIGITS}d}"
    row_id = token_digest(signup_id)
    db.add(PendingSignup(
        id=row_id, email=email, name=name or None, password_hash=password_hash,
        code=_code_digest(row_id, code), tries=0, expires_at=int(time.time()) + CODE_MINUTES * 60,
    ))
    db.flush()
    return Waiting(signup_id, email, code)


def drop(db: Session, signup_id: str) -> None:
    """Forget a sign-up whose code could not be sent."""
    db.execute(delete(PendingSignup).where(PendingSignup.id == token_digest(signup_id)))


def forget_ended(db: Session) -> None:
    """Delete the sign-ups whose code has run out."""
    db.execute(delete(PendingSignup).where(PendingSignup.expires_at <= int(time.time())))


def confirm(db: Session, *, signup_id: str, code: str) -> User:
    """Make the account of a sign-up whose code was typed, its address proven.

    Commits the try before it looks at the code, so that however many come at
    once, no more than MAX_TRIES are ever compared.
    """
    typed = _digits(code)
    if len(typed) != CODE_DIGITS:  # a slip, not a guess: it costs no try
        raise service.AuthError(f"The code has {CODE_DIGITS} digits.", code="code_format", status=422)
    row_id = token_digest(signup_id)
    trying = (
        update(PendingSignup)
        .where(
            PendingSignup.id == row_id, PendingSignup.tries < MAX_TRIES,
            PendingSignup.expires_at > int(time.time()),
        )
        .values(tries=PendingSignup.tries + 1)
    )
    result = db.execute(trying, execution_options={"synchronize_session": False})
    counted = cast(CursorResult[Any], result).rowcount == 1
    db.commit()
    waiting = db.get(PendingSignup, row_id) if counted else None
    if waiting is None:
        raise service.AuthError(
            "This code can't be used any more. If you confirmed your email already, sign in. "
            "Otherwise, get a new code.",
            code="code_over", status=400,
        )
    if not hmac.compare_digest(waiting.code, _code_digest(row_id, typed)):
        left = MAX_TRIES - waiting.tries
        if left <= 0:
            raise service.AuthError(
                "That is not the code we sent, and there are no tries left. Get a new code.",
                code="code_over", status=400,
            )
        raise service.AuthError(
            f"That is not the code we sent. You have {left} {'try' if left == 1 else 'tries'} left.",
            code="wrong_code", status=400,
        )
    return service.add_local_user(
        db, email=waiting.email, name=waiting.name, password_hash=waiting.password_hash, email_verified=True,
    )
