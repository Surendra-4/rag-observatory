"""
Dependency-injection helpers for the API.

The pipeline is a **process-wide singleton** held on ``app.state.pipeline``.
``get_pipeline()`` is the FastAPI dependency endpoints use; in tests we
override it to inject a pre-ingested test pipeline.

Concurrency model:

* search/ask/status reads: lock-free. Each search reads the pipeline's live
  library once, and works out from it what its caller may read
* ingestion writes: serialized by ``app.state.ingest_lock`` because
  ``RAGPipeline.ingest_*`` writes the vector store and then replaces the live
  library
"""

from __future__ import annotations

import threading
from typing import TYPE_CHECKING, Optional

from fastapi import Depends, HTTPException, Request, status

from src.api.auth_schemas import UserPublic
from src.auth.service import is_admin
from src.config import get_settings

if TYPE_CHECKING:
    from src.db.models import User
    from src.rag_pipeline import RAGPipeline


def _state_or_503(request: Request, attr: str, label: str):
    """Read a process-wide singleton off ``app.state``; 503 during cold start."""
    value = getattr(request.app.state, attr, None)
    if value is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=f"{label} not initialized"
        )
    return value


def get_pipeline(request: Request) -> "RAGPipeline":
    pipeline = _state_or_503(request, "pipeline", "Pipeline")
    sync = getattr(request.app.state, "sync", None)
    if sync is not None:
        sync()
    return pipeline


def get_ingest_lock(request: Request) -> threading.Lock:
    """Return the process-wide ingestion lock."""
    lock = getattr(request.app.state, "ingest_lock", None)
    if lock is None:
        # Defensive — should always be set by the lifespan handler.
        lock = threading.Lock()
        request.app.state.ingest_lock = lock
    return lock


def get_request_id(request: Request) -> str:
    """Correlation ID set by ``CorrelationIdMiddleware``."""
    return getattr(request.state, "request_id", "unknown")


def get_started_at(request: Request) -> float:
    """Monotonic start time for the app process — used for uptime reporting."""
    return getattr(request.app.state, "started_at", 0.0)


def get_runtime_config(request: Request):
    return _state_or_503(request, "runtime_config", "Runtime config")


def get_index_manager(request: Request):
    return _state_or_503(request, "index_manager", "Index manager")


def get_job_registry(request: Request):
    return _state_or_503(request, "job_registry", "Job registry")


# --------------------------------------------------------------------------- #
# Auth
# --------------------------------------------------------------------------- #


def get_db_session():
    """FastAPI dependency yielding a DB session (re-exported for routes)."""
    from src.db.session import get_db

    yield from get_db()


def bearer_token(request: Request) -> Optional[str]:
    """The token in ``Authorization: Bearer …``, or None."""
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        return None
    return header[len("Bearer "):].strip() or None


def get_optional_user(request: Request) -> "Optional[User]":
    """Return the authenticated user from a Bearer JWT, or None.

    Lazy by design: the anonymous hot path (search/ask with no token) never
    opens a DB session, and a token that is not ours never reaches the
    database. Otherwise ``account_for_token`` decides, with one statement in a
    short-lived session;
    ``expire_on_commit=False`` keeps scalar attributes usable after it closes
    (the returned instance is detached — read its ``id`` / ``to_public()``;
    routes that mutate re-fetch by id). Never raises.
    """
    token = bearer_token(request)
    if token is None:
        return None
    try:
        from src.auth.service import account_for_token
        from src.db.session import get_sessionmaker

        db = get_sessionmaker()()
        try:
            return account_for_token(db, token)
        finally:
            db.close()
    except Exception:  # pragma: no cover - auth lookup must never 500 a request
        return None


def unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Authentication required",
        headers={"WWW-Authenticate": "Bearer"},
    )


def get_current_user(user: "Optional[User]" = Depends(get_optional_user)) -> "User":
    """Require a valid authenticated user (401 otherwise)."""
    if user is None:
        raise unauthorized()
    return user


def require_user_if_enabled(
    user: "Optional[User]" = Depends(get_optional_user),
) -> "Optional[User]":
    """Require a login when ``settings.auth.required`` is True.

    When it is False (local use) the API stays open, and a token only serves to
    attribute usage stats.
    """
    if get_settings().auth.required and user is None:
        raise unauthorized()
    return user


def can_administer(user: "Optional[User]") -> bool:
    """Everyone may manage an open local instance; otherwise only the admin."""
    if not get_settings().auth.required:
        return True
    return user is not None and is_admin(user)


def may_be_deleted(administers: bool) -> bool:
    """Whether an account may be deleted in the app, given ``can_administer`` of it.

    Not the admin's, where people sign in: the role would pass to whoever has
    the next oldest account or, where ``VFR_AUTH__ADMIN_EMAILS`` names the
    address, to whoever signs up with it next (without a mail server, sign-up
    does not prove an address). An open server has no such role to pass on.
    """
    return not (administers and get_settings().auth.required)


def public_account(user: "User") -> UserPublic:
    """The account as its owner sees it."""
    administers = can_administer(user)
    return UserPublic(**user.to_public(), is_admin=administers, can_delete=may_be_deleted(administers))


def viewer_id(user: "Optional[User]") -> Optional[str]:
    """Who a search is for: the account, or ``None`` (shared documents only).

    Routes pass this to ``RAGPipeline.search`` / ``ask`` as ``viewer`` and
    never work out what it may read themselves: the search does that, from the
    library as it is when it runs. Asking for someone else's document is not
    an error: it just finds nothing, which says no more than an id that never
    existed.
    """
    return user.id if user is not None else None


def require_admin_if_enabled(
    user: "Optional[User]" = Depends(require_user_if_enabled),
) -> "Optional[User]":
    """Gate actions that change the instance or expose other users' activity."""
    if not can_administer(user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Only the admin account can do this.",
        )
    return user
