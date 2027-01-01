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
from typing import TYPE_CHECKING, Any, Optional
from urllib.parse import urlsplit

from fastapi import BackgroundTasks, Depends, HTTPException, Request, status

from src import usage
from src.api.auth_schemas import UserPublic
from src.auth.service import is_admin
from src.config import get_settings
from src.logging_setup import get_logger

if TYPE_CHECKING:
    from src.db.models import User
    from src.rag_pipeline import RAGPipeline

logger = get_logger(__name__)

#: What an account that is not the admin's is told, and what the admin is told where the address is not confirmed yet.
ADMIN_ALONE = "Only the admin account can do this."
CONFIRM_FIRST = (
    "The admin page needs a confirmed email address. Signing in with Google or GitHub confirms it, and so does a new "
    "password by way of the link that is mailed for one."
)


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


def count_later(background: BackgroundTasks) -> usage.Count:
    """For writing down that the site was used (:func:`src.usage.record`), once the
    thing is done and the answer has gone: nobody waits for it.

    A host that may stop a server's work once its answer has gone would lose it.
    There (``reset_mail_before_response``) it is one short write before the answer.
    """
    if get_settings().auth.reset_mail_before_response:
        return usage.record

    def later(user_id: Optional[str], name: str, **facts: Any) -> None:
        background.add_task(usage.record, user_id, name, **facts)

    return later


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

    When the lookup itself fails (the database is away), the answer is None as
    well, but the request is marked: :func:`not_let_in` then says "try again"
    and not "sign in", which a browser would take for the end of the session.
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
    except Exception as exc:
        logger.error("Who a request is from could not be looked up (%s)", type(exc).__name__)
        request.state.sign_in_unknown = True
        return None


def unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Authentication required",
        headers={"WWW-Authenticate": "Bearer"},
    )


def _sign_in_unknown(request: Request) -> bool:
    """A token came with the request, and the database could not be asked about it."""
    return getattr(request.state, "sign_in_unknown", False)


def not_let_in(request: Request) -> HTTPException:
    """Why a request that needs a user and has none is turned away: nobody is
    signed in (401), or this server could not find out who is (503).

    The difference matters to a browser. After a 401 it signs the person out
    and drops what it kept for the account; after a 503 it tries again.
    """
    if _sign_in_unknown(request):
        return HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="The server could not check your sign-in just now. Try again in a moment.",
        )
    return unauthorized()


def get_current_user(request: Request, user: "Optional[User]" = Depends(get_optional_user)) -> "User":
    """Require a valid authenticated user (401 otherwise)."""
    if user is None:
        raise not_let_in(request)
    return user


def require_user_if_enabled(
    request: Request,
    user: "Optional[User]" = Depends(get_optional_user),
) -> "Optional[User]":
    """Require a login when ``settings.auth.required`` is True.

    When it is False (local use) the API stays open, and a token only serves to
    attribute usage stats. A token that could not be checked is turned away
    there too: its request is not to go ahead as if it were nobody's. And so is
    a change that another website asks for: an open server lets in whoever reaches
    it, and the browser of its owner reaches it from any page they have open.
    """
    if user is None:
        if get_settings().auth.required or _sign_in_unknown(request):
            raise not_let_in(request)
        if request.method not in ("GET", "HEAD", "OPTIONS") and _from_another_site(request):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="This came from another website, so nothing was changed.",
            )
    return user


def _from_another_site(request: Request) -> bool:
    """Whether a page of another website sent this, one that ``api.cors_origins`` does not name.

    CORS alone does not stop that. It keeps such a page from reading the answer, and
    makes a browser ask first about most requests, but not about a form: a plain
    ``<form>`` can post files, or nothing at all, to any address.

    A browser says where a request comes from in ``Sec-Fetch-Site``, which no page can
    set, and to an address without TLS only in ``Origin``. What says neither is no
    browser: curl, or a program of the owner's.
    """
    site, origin = request.headers.get("sec-fetch-site"), request.headers.get("origin")
    if site in ("same-origin", "none") or site is None and origin is None:
        return False
    allowed = get_settings().api.cors_origins
    if origin in allowed or "*" in allowed:
        return False
    return site is not None or urlsplit(origin or "").netloc != request.headers.get("host")


def can_administer(user: "Optional[User]") -> bool:
    """Everyone may manage an open local instance; otherwise only the admin."""
    if not get_settings().auth.required:
        return True
    return user is not None and is_admin(user)


def may_be_deleted(administers: bool) -> bool:
    """Whether an account may be deleted in the app, given ``can_administer`` of it.

    Not the admin's, where people sign in: the role would pass to whoever has
    the next oldest account or, where ``RAG_AUTH__ADMIN_EMAILS`` names the
    address, to whoever signs up with it next (without a mail server, sign-up
    does not prove an address). An open server has no such role to pass on.
    """
    return not (administers and get_settings().auth.required)


def public_account(user: "User") -> UserPublic:
    """The account as its owner sees it."""
    administers = can_administer(user)
    return UserPublic(**user.to_public(), is_admin=administers, can_delete=may_be_deleted(administers))


def viewer_id(user: "Optional[User]") -> Optional[str]:
    """Who a search is for: the account, or ``None`` for someone not signed in (``src.rag_pipeline.Viewer``).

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
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=ADMIN_ALONE)
    return user


def require_site_admin(request: Request, user: "Optional[User]" = Depends(get_optional_user)) -> "User":
    """Gate the admin's view of the accounts (``routes/admin_view.py``), which gives names and addresses away. It takes
    all three of these, on every request: the server asks people to sign in, the account is the admin's, and its address
    is confirmed. Where nobody signs in there are no accounts to show, and "everyone is the admin" must not mean that
    everyone reads them: the routes are not there.

    Confirmed, because on a server without a mail server anyone can sign up with an address that is not theirs,
    also with one that ``RAG_AUTH__ADMIN_EMAILS`` names before its owner has."""
    if not get_settings().auth.required:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")
    if user is None:
        raise not_let_in(request)
    if not is_admin(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=ADMIN_ALONE)
    if not user.email_verified:  # told to the admin alone, who knows that already from /auth/me
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=CONFIRM_FIRST)
    return user
