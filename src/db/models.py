"""
ORM models: accounts, what is kept with them (statistics, conversations,
sessions, limits, how the site is used), files on their way in, and — only when ``settings.storage``
is ``"database"`` — the document corpus and instance settings.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from typing import Optional

from sqlalchemy import JSON, BigInteger, Boolean, Date, DateTime, ForeignKey, Integer, LargeBinary, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    """Shared declarative base."""


def _uuid() -> str:
    return uuid.uuid4().hex


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    email: Mapped[str] = mapped_column(String(320), unique=True, index=True, nullable=False)
    name: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    avatar_url: Mapped[Optional[str]] = mapped_column(String(1000), nullable=True)

    # Null for OAuth-only accounts; a bcrypt hash otherwise.
    password_hash: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)

    # How the account was created / last authenticated: local | google | github.
    provider: Mapped[str] = mapped_column(String(20), default="local", nullable=False)
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    # Password reset (single active token).
    reset_token: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    reset_token_expires: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False
    )

    stats: Mapped["UserStats"] = relationship(
        back_populates="user", uselist=False, cascade="all, delete-orphan"
    )

    def to_public(self) -> dict:
        """Safe, client-facing view — never includes the password hash."""
        return {
            "id": self.id,
            "email": self.email,
            "name": self.name,
            "avatar_url": self.avatar_url,
            "provider": self.provider,
            "email_verified": self.email_verified,
            "has_password": bool(self.password_hash),
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


# Counter columns that the stats API exposes + the reset zeroes.
STAT_FIELDS = (
    "searches",
    "asks",
    "retrievals",
    "documents_ingested",
    "chunks_ingested",
    "cache_hits",
    "tokens_generated",
)


class UserStats(Base):
    __tablename__ = "user_stats"

    user_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    searches: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    asks: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    retrievals: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    documents_ingested: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    chunks_ingested: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    cache_hits: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    tokens_generated: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    last_active_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    reset_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)

    user: Mapped["User"] = relationship(back_populates="stats")

    def to_dict(self) -> dict:
        return {
            **{f: getattr(self, f) for f in STAT_FIELDS},
            "last_active_at": self.last_active_at.isoformat() if self.last_active_at else None,
            "reset_at": self.reset_at.isoformat() if self.reset_at else None,
        }


class EndedSession(Base):
    """A token signed out before it expired; see :func:`src.auth.service.end_session`.

    Kept only until the token would have expired anyway, as a SHA-256 digest:
    a leaked row is not a working token. Times are Unix seconds, as in the token.
    """

    __tablename__ = "ended_sessions"

    digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    expires_at: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)


class SessionCutoff(Base):
    """The "sign out everywhere" mark: the account's tokens issued before
    ``not_before`` (Unix seconds) are refused. One row per account that has
    used it."""

    __tablename__ = "session_cutoffs"

    user_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    not_before: Mapped[int] = mapped_column(BigInteger, nullable=False)


class PendingSignup(Base):
    """Someone who signed up and has yet to type the code sent to their address;
    see :mod:`src.auth.signups`. Not an account: nobody can sign in with it."""

    __tablename__ = "pending_signups"

    # Digests: a leaked row is no way to finish the sign-up.
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    code: Mapped[str] = mapped_column(String(64), nullable=False)
    tries: Mapped[int] = mapped_column(Integer, nullable=False)
    email: Mapped[str] = mapped_column(String(320), nullable=False, index=True)
    name: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    password_hash: Mapped[str] = mapped_column(String(200), nullable=False)
    # Unix seconds. Indexed for the sweep.
    expires_at: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)


class UsageEvent(Base):
    """One thing an account did, for counting how the site is used; see :mod:`src.usage`.

    The Privacy page lists what is in a row. Nothing typed, no address, and the
    hour, not the minute.
    """

    __tablename__ = "usage_events"

    # Made up at random: a running number would tell in what order things happened within an hour.
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    user_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Both in UTC. Indexed for the totals and the sweep.
    day: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    hour: Mapped[int] = mapped_column(Integer, nullable=False)
    # Each from a fixed list in src.usage.
    name: Mapped[str] = mapped_column(String(20), nullable=False)
    kind: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    n: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    ms: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)


class UsageOff(Base):
    """An account that has turned counting off. No row: it is counted."""

    __tablename__ = "usage_off"

    user_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )


class UsageDay(Base):
    """One number over all accounts, as it was when its day was over; see
    :func:`src.usage.totals`. It stays when an account behind it goes, and holds none."""

    __tablename__ = "usage_days"

    day: Mapped[date] = mapped_column(Date, primary_key=True)
    # An event of src.usage, or another word from there.
    name: Mapped[str] = mapped_column(String(20), primary_key=True)
    # Null: fewer accounts are behind it than may be told.
    number: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)


class UsagePublicReads(Base):
    """How often people who were not signed in read one public page on one day (UTC)."""

    __tablename__ = "usage_public_reads"

    day: Mapped[date] = mapped_column(Date, primary_key=True)
    page: Mapped[str] = mapped_column(String(20), primary_key=True)
    reads: Mapped[int] = mapped_column(Integer, nullable=False)


class SavedConversation(Base):
    """A conversation from the Ask page, kept with the account; see :mod:`src.conversations`."""

    __tablename__ = "conversations"

    user_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    # Made up by the browser it was started in.
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    # Goes up with every change and is never used twice: how a browser tells
    # that its copy is an old one.
    rev: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # When it was last asked in, or deleted, in milliseconds.
    at: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # What was asked and answered, sealed where the server has a key for that.
    # Null once deleted: the row stays a while, so that no browser brings it back.
    body: Mapped[Optional[bytes]] = mapped_column(LargeBinary, nullable=True)


class Chunk(Base):
    """One searchable piece of a document with its embedding (float32 bytes)."""

    __tablename__ = "chunks"

    position: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    chunk_id: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    details: Mapped[dict] = mapped_column(JSON, nullable=False)
    embedding: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)


class Upload(Base):
    """A file on its way in, sent in parts; see :mod:`src.api.routes.uploads`."""

    __tablename__ = "uploads"

    id: Mapped[str] = mapped_column(String(32), primary_key=True, default=_uuid)
    # Who is sending it. Null when there is no login.
    user_id: Mapped[Optional[str]] = mapped_column(String(32), nullable=True, index=True)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    # When it was announced or, after that, its latest new part came. Unix seconds:
    # compared the same way by every database. Indexed for the sweep. The column has its
    # name from when it held the first of these only: there are no migrations.
    heard_at: Mapped[int] = mapped_column("created_at", BigInteger, nullable=False, index=True)


class UploadPart(Base):
    """One part of an :class:`Upload`, kept until the last one is in."""

    __tablename__ = "upload_parts"

    # Where foreign keys are enforced (Postgres) a part cannot outlive its
    # upload; elsewhere (SQLite) one that does is swept with stale uploads.
    upload_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("uploads.id", ondelete="CASCADE"), primary_key=True
    )
    n: Mapped[int] = mapped_column(Integer, primary_key=True)
    data: Mapped[bytes] = mapped_column(LargeBinary, nullable=False)


class AppState(Base):
    """Versioned instance-wide state; see :mod:`src.state`."""

    __tablename__ = "app_state"

    key: Mapped[str] = mapped_column(String(40), primary_key=True)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    value: Mapped[dict] = mapped_column(JSON, nullable=False)


class RateLimit(Base):
    """How often one subject did one thing in one window; see :mod:`src.api.ratelimit`."""

    __tablename__ = "rate_limits"

    # Rule, window and a keyed digest of who: never an address in the clear.
    key: Mapped[str] = mapped_column(String(96), primary_key=True)
    count: Mapped[int] = mapped_column(Integer, nullable=False)
    # Unix seconds when the window ends. Indexed for the sweep.
    expires_at: Mapped[int] = mapped_column(BigInteger, nullable=False, index=True)
