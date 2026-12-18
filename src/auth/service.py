"""
User account operations — the thin layer between the auth routes and
the ORM. Pure data logic; HTTP concerns live in the routes.
"""

from __future__ import annotations

import hmac
from datetime import datetime, timedelta, timezone
from typing import Optional

from pydantic.networks import validate_email
from sqlalchemy.orm import Session

from src.auth.security import (
    create_access_token,
    credential_stamp,
    generate_reset_token,
    hash_password,
    reset_token_digest,
    verify_password,
)
from src.config import get_settings
from src.db.models import User, UserStats
from src.logging_setup import get_logger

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


def is_admin(user_id: str) -> bool:
    """The first account created on an instance administers it."""
    from src.db.session import session_scope

    with session_scope() as db:
        return db.query(User.id).order_by(User.created_at, User.id).limit(1).scalar() == user_id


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


def issue_token(user: User) -> str:
    """An access token bound to the account's current credentials."""
    return create_access_token(user.id, extra={"cred": credential_stamp(user.password_hash, user.email_verified)})


def token_matches(claims: dict, user: User) -> bool:
    """Whether a token was issued against ``user``'s current credentials."""
    stamp = claims.get("cred")
    current = credential_stamp(user.password_hash, user.email_verified)
    return isinstance(stamp, str) and hmac.compare_digest(stamp, current)


def token_is_current(claims: dict) -> bool:
    """Whether a token's stamp still matches its account. Fails closed."""
    from src.db.session import session_scope

    try:
        with session_scope() as db:
            user = db.get(User, claims.get("sub"))
            return user is not None and token_matches(claims, user)
    except Exception as exc:  # pragma: no cover - a lookup failure must not let a token through
        logger.warning("Token check failed (%s)", type(exc).__name__)
        return False


def create_local_user(db: Session, *, email: str, password: str, name: Optional[str] = None) -> User:
    email = _valid_email(email)
    _check_new_password(password)
    if get_user_by_email(db, email):
        raise AuthError("An account with this email already exists.", code="email_taken", status=409)
    user = User(
        email=email,
        name=name or email.split("@")[0],
        password_hash=hash_password(password),
        provider="local",
    )
    user.stats = UserStats()
    db.add(user)
    db.flush()
    logger.info("Created local user %s", email)
    return user


def authenticate(db: Session, *, email: str, password: str) -> User:
    """Exactly one bcrypt check whether the account is missing, has no
    password, or has a different one, so timing does not tell them apart."""
    user = get_user_by_email(db, email)
    stored = user.password_hash if user is not None else None
    matches = verify_password(password, stored or _DUMMY_HASH)
    if user is None or not stored or not matches:
        raise AuthError("Invalid email or password.", code="invalid_credentials", status=401)
    return user


def upsert_oauth_user(
    db: Session, *, email: str, provider: str, name: Optional[str], avatar_url: Optional[str]
) -> User:
    """Link an OAuth login to an existing account (by email) or create one.

    The provider has just proven ``email``. If the account was never proven,
    whoever made it may not own the address, so what they set (password,
    pending reset link, name, picture) is dropped; the changed credentials also
    sign out every token issued before. The account itself stays, with its id,
    so ownership of files and the first-account admin role follow the address.
    """
    email = _valid_email(email)
    user = get_user_by_email(db, email)
    if user is None:
        user = User(
            email=email,
            name=name or email.split("@")[0],
            avatar_url=avatar_url,
            provider=provider,
            email_verified=True,
        )
        user.stats = UserStats()
        db.add(user)
        logger.info("Created %s OAuth user %s", provider, email)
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
    return user


def begin_password_reset(db: Session, email: str) -> Optional[tuple[str, str]]:
    """Set a reset token for ``email`` (if it exists). Returns the stored
    address to mail and the token, or None when no such account; the route
    stays opaque either way. Only the token's digest is kept."""
    user = get_user_by_email(db, email)
    if user is None:
        return None
    token = generate_reset_token()
    mins = get_settings().auth.reset_token_expiry_minutes
    user.reset_token = reset_token_digest(token)
    user.reset_token_expires = datetime.now(timezone.utc) + timedelta(minutes=mins)
    db.flush()
    return user.email, token


def complete_password_reset(db: Session, *, token: str, new_password: str) -> User:
    """Set a new password from a reset link. The link reached the inbox, so
    the address is now proven; the new hash signs out older tokens."""
    user = db.query(User).filter(User.reset_token == reset_token_digest(token)).one_or_none()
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
    logger.info("Password reset completed for %s", user.email)
    return user


def reset_user_stats(db: Session, user: User) -> UserStats:
    stats = ensure_stats(db, user)
    from src.db.models import STAT_FIELDS

    for field in STAT_FIELDS:
        setattr(stats, field, 0)
    stats.reset_at = datetime.now(timezone.utc)
    db.flush()
    logger.info("Reset stats for user %s", user.email)
    return stats


def record_event(db: Session, user: User, **increments: int) -> None:
    """Atomically bump per-user counters. Unknown keys are ignored."""
    from src.db.models import STAT_FIELDS

    stats = ensure_stats(db, user)
    for key, amount in increments.items():
        if key in STAT_FIELDS and amount:
            setattr(stats, key, (getattr(stats, key) or 0) + amount)
    stats.last_active_at = datetime.now(timezone.utc)
    db.flush()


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
            user = db.get(User, user_id)
            if user is not None:
                record_event(db, user, **increments)
    except Exception as exc:  # pragma: no cover - defensive
        logger.debug("record_for_user_id suppressed: %s", exc)
