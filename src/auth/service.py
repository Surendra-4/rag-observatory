"""
User account operations — the thin layer between the auth routes and
the ORM. Pure data logic; HTTP concerns live in the routes.
"""

from __future__ import annotations

import hmac
import time
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterator, List, Optional, Tuple, cast

from pydantic.networks import validate_email
from sqlalchemy import CursorResult, and_, delete, exists, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, object_session
from sqlalchemy.orm.exc import StaleDataError

from src import where_offered
from src.auth.security import (
    create_access_token,
    credential_stamp,
    generate_reset_token,
    hash_password,
    read_token,
    session_digest,
    token_digest,
    verify_password,
)
from src.config import get_settings
from src.db.models import (
    EndedSession,
    PassagePart,
    PendingSignup,
    SavedConversation,
    SavedPipeline,
    SavedTestRun,
    SavedTestSet,
    SessionCutoff,
    SourceText,
    Upload,
    UploadPart,
    UsageEvent,
    UsageOff,
    User,
    UserStats,
)
from src.logging_setup import get_logger
from src.newsletter import stopping

logger = get_logger(__name__)


class AuthError(Exception):
    """Raised for auth-domain failures (mapped to 4xx by the routes)."""

    def __init__(self, message: str, *, code: str = "auth_error", status: int = 400):
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status


# bcrypt of a random secret nobody kept, at the same cost as real hashes. Sign-in
# checks a password against it when there is nothing real to check, so a missing
# account takes as long as a wrong password; that check can never sign anyone in.
_DUMMY_HASH = "$2b$12$L0aOZ07TObKYA9XSrhbOYOctVDi.I3jinAlOFH69yPCDTVCFpldSe"

# bcrypt reads only this many bytes; a longer password would be cut silently.
MAX_PASSWORD_BYTES = 72


def normalize_email(email: str) -> str:
    """The one form every address is stored and looked up in.

    The same validation the sign-up form uses (trimmed, Unicode NFC, domain
    folded as IDNA does), then lower-cased, so sign-up, sign-in, reset and an
    OAuth link all land on the same account. Raises ValueError if it is not an
    address.
    """
    return validate_email(email)[1].lower()


def get_user_by_email(db: Session, email: str) -> Optional[User]:
    try:
        key = normalize_email(email)
    except ValueError:
        return None
    return db.query(User).filter(User.email == key).one_or_none()


def get_user(db: Session, user_id: str) -> Optional[User]:
    return db.get(User, user_id)


def admin_addresses() -> frozenset[str]:
    """The addresses ``RAG_AUTH__ADMIN_EMAILS`` names, already normalised; empty
    when it is not set."""
    return frozenset(filter(None, get_settings().auth.admin_emails.split(",")))


def is_admin(user: User) -> bool:
    """Whether ``user`` administers this instance: the accounts the operator
    named in ``RAG_AUTH__ADMIN_EMAILS``, else the first account created. Only
    the second needs the database."""
    named = admin_addresses()
    if named:
        return user.email in named
    return is_admin_account(user.id)


def admin_ids(db: Session) -> List[str]:
    """The accounts :func:`is_admin` is true of."""
    named, ids = admin_addresses(), select(User.id)
    whose = ids.where(User.email.in_(named)) if named else ids.order_by(User.created_at, User.id).limit(1)
    return list(db.scalars(whose))


# Who has been looked up for the request that is being answered (:func:`asking_once`). None outside one.
_asked: ContextVar[Optional[Dict[str, bool]]] = ContextVar("asked_who_the_admin_is", default=None)


@contextmanager
def asking_once() -> Iterator[None]:
    """While this lasts, :func:`is_admin_account` asks the database once for each account. Everything that reads the
    library asks, at every step and whatever is stored, so that the time a request takes tells nothing of it."""
    token = _asked.set({})
    try:
        yield
    finally:
        _asked.reset(token)


def in_a_request() -> bool:
    """Whether a request is being answered (:func:`asking_once`)."""
    return _asked.get() is not None


def is_admin_account(user_id: str) -> bool:
    """:func:`is_admin` of the account with this id, for whoever has no more than that."""
    known = _asked.get()
    if known is not None and user_id in known:
        return known[user_id]
    from src.db.session import session_scope

    with session_scope() as db:
        answer = user_id in admin_ids(db)
    if known is not None:
        known[user_id] = answer
    return answer


def account_exists(user_id: str) -> bool:
    """Whether the account is there now, looked up in a session of its own."""
    from src.db.session import session_scope

    with session_scope() as db:
        return db.scalar(select(User.id).where(User.id == user_id)) is not None


def hold_account(db: Session, user_id: str, *, alone: bool = False) -> None:
    """Keep the account from being deleted until this transaction ends, or raise
    if it is gone. For a request that writes something down for it. With
    ``alone``, whoever else holds it goes first, and later ones wait.

    Postgres locks the row. SQLite has no row locks but lets one transaction
    write at a time, so there this has to come after a write.
    """
    held = select(User.id).where(User.id == user_id).with_for_update(read=not alone, key_share=alone)
    if db.scalar(held) is None:
        raise _signed_out()


def _signed_out() -> AuthError:
    """The account was deleted while this request was under way: the same answer
    as to one that comes after."""
    return AuthError("Authentication required", code="unauthorized", status=401)


def _flush_for(db: Session) -> None:
    """Write changes to rows of the account that asked, or say that it is gone."""
    try:
        db.flush()
    except StaleDataError:  # no row left to change
        db.rollback()
        raise _signed_out() from None


def ensure_stats(db: Session, user: User) -> UserStats:
    if user.stats is None:
        user.stats = UserStats()
        db.add(user.stats)
        db.flush()
    return user.stats


def _valid_email(email: str) -> str:
    try:
        return normalize_email(email)
    except ValueError:
        raise AuthError("That is not a valid email address.", code="invalid_email", status=422) from None


def _check_new_password(password: str) -> None:
    if not password.strip():
        raise AuthError("A password cannot be only spaces.", code="password_blank", status=422)
    if len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        raise AuthError(
            f"Password is too long (at most {MAX_PASSWORD_BYTES} bytes).", code="password_too_long", status=422,
        )


def _cutoff(db: Session, user_id: str) -> int:
    """The account's "sign out everywhere" mark, 0 when it has none."""
    return db.scalar(select(SessionCutoff.not_before).where(SessionCutoff.user_id == user_id)) or 0


def issue_token(user: User) -> str:
    """An access token bound to the account's current credentials, and not
    older than its "sign out everywhere" mark."""
    db = object_session(user)
    if db is None:
        from src.db.session import session_scope

        with session_scope() as own:
            not_before = _cutoff(own, user.id)
    else:
        not_before = _cutoff(db, user.id)
    stamp = credential_stamp(user.password_hash, user.email_verified)
    return create_access_token(user.id, extra={"cred": stamp}, not_before=not_before)


def token_matches(claims: dict, user: User) -> bool:
    """Whether a token was issued against ``user``'s current credentials."""
    stamp = claims.get("cred")
    current = credential_stamp(user.password_hash, user.email_verified)
    return isinstance(stamp, str) and hmac.compare_digest(stamp, current)


def account_for_token(db: Session, token: str) -> Optional[User]:
    """The account ``token`` lets in, or None. Every way in goes through here.

    A token counts when it is signed by this server and not expired, was issued
    against the account's current credentials (a password change or reset, or
    a takeover, ends older ones), was not signed out, and is not older than the
    account's "sign out everywhere" mark. One statement reads all of it.
    """
    claims = read_token(token)
    if claims is None:
        return None
    row = db.execute(
        select(User, EndedSession.digest, SessionCutoff.not_before)
        .outerjoin(EndedSession, and_(EndedSession.user_id == User.id, EndedSession.digest == session_digest(token)))
        .outerjoin(SessionCutoff, SessionCutoff.user_id == User.id)
        .where(User.id == claims["sub"])
    ).one_or_none()
    if row is None:
        return None
    user, ended, not_before = row
    if ended is not None or claims["iat"] < (not_before or 0):
        return None
    return user if token_matches(claims, user) else None


def token_is_current(token: str) -> bool:
    """Whether ``token`` still lets anyone in, checked in a session of its own.
    Fails closed."""
    from src.db.session import session_scope

    try:
        with session_scope() as db:
            return account_for_token(db, token) is not None
    except Exception as exc:  # pragma: no cover - a lookup failure must not let a token through
        logger.warning("Token check failed (%s)", type(exc).__name__)
        return False


def end_session(db: Session, token: str) -> None:
    """Refuse ``token`` from now on, if it lets anyone in now.

    Only its digest is kept, until it would have expired anyway; entries past
    that are swept here, so the table holds only live tokens that were signed
    out.
    """
    claims, user = read_token(token), account_for_token(db, token)
    if claims is None or user is None:
        return
    db.execute(delete(EndedSession).where(EndedSession.expires_at < int(time.time())))
    db.add(EndedSession(digest=session_digest(token), user_id=user.id, expires_at=claims["exp"]))
    try:
        db.flush()
    except IntegrityError:
        db.rollback()  # signed out by another request at the same moment


def end_every_session(db: Session, user_id: str) -> None:
    """Refuse every token the account holds now, on every device.

    The mark is the next second because a token's ``iat`` is whole seconds:
    any token issued up to now has a lower one. ``issue_token`` never goes
    below the mark, so a sign-in after this returns works even in the same
    second, and gets the mark as its ``iat``; hence each further press moves
    the mark on by at least a second.
    """
    mark = int(time.time()) + 1
    cutoff = db.get(SessionCutoff, user_id)
    if cutoff is None:
        try:
            with db.begin_nested():  # a savepoint: the caller's transaction survives a lost race
                db.add(SessionCutoff(user_id=user_id, not_before=mark))
                db.flush()
                hold_account(db, user_id)  # in the savepoint, which SQLite commits as it ends
            return
        except IntegrityError:
            # Another request set the account's first mark at the same moment, or deleted the account.
            cutoff = db.get(SessionCutoff, user_id)
            if cutoff is None:
                raise _signed_out() from None
    # Always later than the last mark: a second press in the same second must
    # also end the tokens issued since the first.
    cutoff.not_before = max(cutoff.not_before + 1, mark)
    _flush_for(db)


def change_password(db: Session, user: User, *, current: str, new: str) -> User:
    """Set a new password for a signed-in account that has one.

    The current one is checked with one bcrypt check, as at sign-in. The new
    hash changes the credential stamp, so every token issued before stops
    working; the caller issues this device a fresh one.
    """
    if not user.password_hash:
        raise AuthError(
            "This account signs in with Google or GitHub, so it has no password to change.",
            code="no_password", status=400,
        )
    _check_current_password(user, current)
    _check_new_password(new)
    user.password_hash = hash_password(new)
    _flush_for(db)
    logger.info("Password changed for user %s", user.id)
    return user


def _check_current_password(user: User, password: str) -> None:
    if not user.password_hash or not verify_password(password, user.password_hash):
        raise AuthError("That is not your current password.", code="invalid_credentials", status=401)


def check_deletion(user: User, *, password: Optional[str], email: Optional[str]) -> None:
    """Raise unless whoever asks to delete ``user`` has shown that they mean it:
    with the account's password or, for one that signs in only with Google or
    GitHub, by typing its email address."""
    if user.password_hash:
        if not password:
            raise AuthError("Enter your password to delete your account.", code="password_needed", status=422)
        _check_current_password(user, password)
        return
    try:
        typed = normalize_email(email or "")
    except ValueError:
        typed = None
    if typed != user.email:
        raise AuthError("That is not your account's email address.", code="wrong_email", status=422)


def delete_account(db: Session, user_id: str) -> None:
    """Delete the account and every row kept for it, files waiting in parts included.

    Its passages are not here: see ``RAGPipeline.delete_documents_of``. Each
    table is named because SQLite does not enforce the foreign keys that would
    take the rows along. Uploads go before their parts, the order every request
    locks them in, and before the account, the order ``create_upload`` locks
    those in. Conversations, what was counted of how the site is used, and pipelines
    with all that belongs to them go after it, the order writing one locks them in.
    Rate-limit counts are left to end with their windows: they are kept under a
    keyed digest and name nobody.
    """
    db.execute(delete(PendingSignup).where(PendingSignup.email.in_(select(User.email).where(User.id == user_id))))
    db.execute(delete(Upload).where(Upload.user_id == user_id))
    db.execute(delete(UploadPart).where(UploadPart.upload_id.not_in(select(Upload.id))))
    db.execute(delete(UserStats).where(UserStats.user_id == user_id))
    db.execute(delete(EndedSession).where(EndedSession.user_id == user_id))
    db.execute(delete(SessionCutoff).where(SessionCutoff.user_id == user_id))
    _stop_new_findings(db, user_id)
    db.execute(delete(User).where(User.id == user_id))
    db.execute(delete(SavedConversation).where(SavedConversation.user_id == user_id))
    db.execute(delete(UsageEvent).where(UsageEvent.user_id == user_id))
    db.execute(delete(UsageOff).where(UsageOff.user_id == user_id))
    # Of its pipelines and measurements, also where they are turned off now: they may have been on.
    for table in (SourceText, SavedPipeline, PassagePart, SavedTestSet, SavedTestRun):
        db.execute(delete(table).where(table.user_id == user_id))


def _stop_new_findings(db: Session, user_id: str) -> None:
    """The sign-up of the account's address for new findings by mail goes with the account, also one made without it. Of an
    account whose address was never confirmed, only one that its own switch made: nothing shows that another is its own."""
    # Locked first, so that a switch turned on at this moment waits for this and then finds no account.
    account = db.execute(select(User.email, User.email_verified).where(User.id == user_id).with_for_update()).one_or_none()
    if account is not None:
        stopping.stop_address(db, account.email, stopping.DELETED, own_only=not account.email_verified)


def _email_taken() -> AuthError:
    return AuthError("An account with this email already exists.", code="email_taken", status=409)


def check_new_account(*, email: str, password: str) -> str:
    """The address as it will be stored, or why nobody could make an account with
    these. Whether the address has one already is not looked at."""
    email = _valid_email(email)
    _check_new_password(password)
    return email


def create_local_user(db: Session, *, email: str, password: str, name: Optional[str] = None) -> User:
    email = check_new_account(email=email, password=password)
    if get_user_by_email(db, email):
        raise _email_taken()
    return add_local_user(db, email=email, name=name, password_hash=hash_password(password), email_verified=False)


def add_local_user(
    db: Session, *, email: str, name: Optional[str], password_hash: str, email_verified: bool
) -> User:
    """Make the account. ``email`` is in its stored form."""
    where_offered.check(where_offered.ACCOUNTS)  # no account is made from where the chat model is not offered
    user = User(
        email=email,
        name=name or email.split("@")[0],
        password_hash=password_hash,
        provider="local",
        email_verified=email_verified,
    )
    user.stats = UserStats()
    db.add(user)
    try:
        db.flush()
    except IntegrityError:  # made by another request since anyone looked
        db.rollback()
        raise _email_taken() from None
    _forget_waiting(db, email)
    logger.info("Created local user %s", user.id)
    return user


def _forget_waiting(db: Session, email: str) -> None:
    """The address has its account now: no sign-up still waiting for it can become one."""
    db.execute(delete(PendingSignup).where(PendingSignup.email == email))


def authenticate(db: Session, *, email: str, password: str) -> User:
    """As many bcrypt checks whether the account is missing, has no password, or
    has a different one, so timing does not tell them apart.

    Someone who signed up and never finished it typed the right password: they are
    told what is missing, not that it is wrong. So are those who signed up with an
    address that has an account: told only that the password is wrong, they would
    know that it has one, which signing up does not say (``signups.begin``).
    """
    from src.auth.signups import code_needed

    user = get_user_by_email(db, email)
    stored = user.password_hash if user is not None else None
    if verify_password(password, stored or _DUMMY_HASH) and user is not None and stored:
        return user
    if code_needed():  # else no sign-up waits
        waiting = _waiting_hash(db, email)
        if verify_password(password, waiting or _DUMMY_HASH) and waiting:
            raise AuthError(
                "You haven't finished signing up yet. Read the email we sent you, or sign up again to get a new one.",
                code="unconfirmed", status=403,
            )
    raise AuthError("Invalid email or password.", code="invalid_credentials", status=401)


def _waiting_hash(db: Session, email: str) -> Optional[str]:
    """The password hash of the newest sign-up waiting for ``email`` to be confirmed."""
    try:
        key = normalize_email(email)
    except ValueError:
        return None
    newest = select(PendingSignup.password_hash).where(PendingSignup.email == key)
    return db.scalar(newest.order_by(PendingSignup.expires_at.desc()).limit(1))


def upsert_oauth_user(
    db: Session, *, email: str, provider: str, name: Optional[str], avatar_url: Optional[str]
) -> User:
    """:func:`upsert_oauth_account`, for a caller that needs the account alone."""
    return upsert_oauth_account(db, email=email, provider=provider, name=name, avatar_url=avatar_url)[0]


def upsert_oauth_account(
    db: Session, *, email: str, provider: str, name: Optional[str], avatar_url: Optional[str]
) -> Tuple[User, bool]:
    """Link an OAuth login to an existing account (by email) or create one; the
    second value says whether it was made now.

    The provider has just proven ``email``. If the account was never proven,
    whoever made it may not own the address, so what they set (password,
    pending reset link, name, picture) is dropped; the changed credentials also
    sign out every token issued before. The account itself stays, with its id,
    so ownership of files and the first-account admin role follow the address.
    """
    email = _valid_email(email)
    user = get_user_by_email(db, email)
    made = user is None
    if user is None:
        where_offered.check(where_offered.ACCOUNTS)  # as in add_local_user: whoever has an account can still sign in
        user = User(
            email=email,
            name=name or email.split("@")[0],
            avatar_url=avatar_url,
            provider=provider,
            email_verified=True,
        )
        user.stats = UserStats()
        db.add(user)
        _forget_waiting(db, email)
        db.flush()  # gives it its id
        logger.info("Created %s OAuth user %s", provider, user.id)
    else:
        if not user.email_verified:
            user.password_hash = None
            user.reset_token = None
            user.reset_token_expires = None
            user.name = name or email.split("@")[0]
            user.avatar_url = avatar_url
            logger.warning("Unproven account %s taken over by a verified %s sign-in", user.id, provider)
        user.provider = provider
        user.email_verified = True
        if avatar_url and not user.avatar_url:
            user.avatar_url = avatar_url
        if name and not user.name:
            user.name = name
    db.flush()
    return user, made


def begin_password_reset(db: Session, email: str) -> Optional[tuple[str, str]]:
    """Set a reset token for ``email`` (if it exists). Returns the stored
    address to mail and the token, or None when no such account; the route
    stays opaque either way. Only the token's digest is kept."""
    user = get_user_by_email(db, email)
    if user is None:
        return None
    token = generate_reset_token()
    mins = get_settings().auth.reset_token_expiry_minutes
    user.reset_token = token_digest(token)
    user.reset_token_expires = datetime.now(timezone.utc) + timedelta(minutes=mins)
    db.flush()
    return user.email, token


def complete_password_reset(db: Session, *, token: str, new_password: str) -> User:
    """Set a new password from a reset link. The link reached the inbox, so
    the address is now proven; the new hash signs out older tokens."""
    user = db.query(User).filter(User.reset_token == token_digest(token)).one_or_none()
    if user is None or user.reset_token_expires is None:
        raise AuthError("Invalid or expired reset link.", code="invalid_reset", status=400)
    expires = user.reset_token_expires
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=timezone.utc)
    if expires < datetime.now(timezone.utc):
        raise AuthError("This reset link has expired.", code="expired_reset", status=400)
    _check_new_password(new_password)
    user.password_hash = hash_password(new_password)
    user.email_verified = True
    user.reset_token = None
    user.reset_token_expires = None
    db.flush()
    logger.info("Password reset completed for user %s", user.id)
    return user


def reset_user_stats(db: Session, user: User) -> UserStats:
    stats = ensure_stats(db, user)
    from src.db.models import STAT_FIELDS

    for field in STAT_FIELDS:
        setattr(stats, field, 0)
    stats.reset_at = datetime.now(timezone.utc)
    db.flush()
    logger.info("Reset stats for user %s", user.id)
    return stats


def record_event(db: Session, user_id: str, **increments: int) -> None:
    """Add to an account's own counters, and note that it was active, in one statement:
    two at the same moment both count. Unknown keys are ignored."""
    from src.db.models import STAT_FIELDS

    values: Dict[str, Any] = {
        key: getattr(UserStats, key) + amount for key, amount in increments.items() if key in STAT_FIELDS and amount
    }
    more = update(UserStats).where(UserStats.user_id == user_id).values({**values, "last_active_at": datetime.now(timezone.utc)})
    if not cast(CursorResult[Any], db.execute(more, execution_options={"synchronize_session": False})).rowcount:
        user = db.get(User, user_id)
        if user is not None and user.stats is None:  # an account from before there were counters
            ensure_stats(db, user)
            record_event(db, user_id, **increments)


#: How often at most a page's report of what was done on it notes that its account was active.
NOTE_ACTIVE_EVERY = timedelta(minutes=1)


def note_active(db: Session, user_id: str) -> None:
    """Note that a signed-in page was in use, for "active now" on the admin's page: at most once in
    :data:`NOTE_ACTIVE_EVERY`, and not for an account that has counting off. One statement, which changes nothing
    otherwise."""
    now = datetime.now(timezone.utc)
    stale = or_(UserStats.last_active_at.is_(None), UserStats.last_active_at < now - NOTE_ACTIVE_EVERY)
    counted = ~exists().where(UsageOff.user_id == user_id)
    db.execute(
        update(UserStats).where(UserStats.user_id == user_id, stale, counted).values(last_active_at=now),
        execution_options={"synchronize_session": False},
    )


def record_for_user_id(user_id: Optional[str], **increments: int) -> None:
    """Fire-and-forget per-user stat increment in its own session.

    Used by the data routes (search/ask/ingest) to attribute usage to the
    authenticated caller without holding a request-scoped session. Never raises
    — observability must not break a response.
    """
    if not user_id:
        return
    from src.db.session import session_scope

    try:
        with session_scope() as db:
            record_event(db, user_id, **increments)
    except Exception as exc:  # pragma: no cover - defensive
        logger.warning("What account %s did could not be counted (%s)", user_id, type(exc).__name__)
