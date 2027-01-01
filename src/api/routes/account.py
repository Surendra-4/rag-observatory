"""
Your own sessions, password and account: sign out of this device or of every
device, change the password while signed in, and delete the account.

Mounted before :mod:`src.api.routes.auth`, so ``POST /auth/logout`` here is the
one that answers, and no path here is taken for a provider by its catch-all
``GET /auth/{provider}``.
"""

from __future__ import annotations

import time
from typing import TYPE_CHECKING, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session

from src.api import ratelimit
from src.api.auth_schemas import (
    AccountDeletedResponse,
    AccountDeletion,
    MessageResponse,
    PasswordChange,
    TokenResponse,
)
from src.api.dependencies import (
    bearer_token,
    can_administer,
    get_current_user,
    get_db_session,
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    may_be_deleted,
    public_account,
    unauthorized,
)
from src.api.routes.ingest import background_jobs, forget_jobs
from src.api.routes.uploads import BUSY_WAIT_SECONDS
from src.auth import service
from src.config import get_settings
from src.db.session import session_scope
from src.logging_setup import get_logger

if TYPE_CHECKING:
    from src.rag_pipeline import Removed

logger = get_logger(__name__)

router = APIRouter(tags=["auth"], prefix="/auth")

# How long to wait before each look for files once an account is gone. Nobody
# can ask for that again, so a database that is away for a moment is waited for.
LAST_LOOKS_SECONDS = (0, 0.5, 2)
# What is said of an account that could not be deleted: whether that had begun.
NOT_WHOLE = ", though some of its files may be gone."
NOTHING_GONE = ". Nothing of it is gone."


@router.post("/logout", response_model=MessageResponse)
def end_this_session(
    request: Request,
    db: Session = Depends(get_db_session),
    request_id: str = Depends(get_request_id),
) -> MessageResponse:
    """End the session this request is signed in with. The same answer whether
    or not it was: the browser forgets the token either way."""
    token = bearer_token(request)
    if token is not None:
        service.end_session(db, token)
        db.commit()
    return MessageResponse(message="Signed out.", request_id=request_id)


@router.post("/sessions/end-all", response_model=MessageResponse)
def end_all_sessions(
    user=Depends(get_current_user),
    db: Session = Depends(get_db_session),
    request_id: str = Depends(get_request_id),
) -> MessageResponse:
    """End every session of this account, this one included."""
    service.end_every_session(db, user.id)
    db.commit()
    return MessageResponse(message="Signed out on every device.", request_id=request_id)


@router.post("/password", response_model=TokenResponse)
def change_password(
    req: PasswordChange,
    request: Request,
    user=Depends(get_current_user),
    db: Session = Depends(get_db_session),
    request_id: str = Depends(get_request_id),
) -> TokenResponse:
    """Set a new password. Every other session ends; this one gets a new token."""
    # Each try is a guess at the current password, so they are counted, before any check.
    ratelimit.enforce(request, "password_change", account=user.id)
    account = service.get_user(db, user.id)
    if account is None:
        raise unauthorized()
    service.change_password(db, account, current=req.current_password, new=req.new_password)
    db.commit()
    return TokenResponse(
        access_token=service.issue_token(account),
        expires_in=get_settings().auth.jwt_expiry_minutes * 60,
        user=public_account(account),
        request_id=request_id,
    )


@router.post("/delete", response_model=AccountDeletedResponse)
def delete_account(
    req: AccountDeletion,
    request: Request,
    user=Depends(get_current_user),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    registry=Depends(background_jobs),
    request_id: str = Depends(get_request_id),
) -> AccountDeletedResponse:
    """Delete the caller's account, their private files and everything else kept
    for them. Files without an owner stay: they are the admin's.

    The files go first, so that a failure leaves an account to try again with,
    not files that belong to nobody. Before that the rest is tried and taken back:
    where it cannot be done (a table is missing, say), no file goes either. They are
    looked for again once the account is gone: see :func:`src.api.routes.ingest.adding_for`.
    """
    if not may_be_deleted(can_administer(user)):
        raise HTTPException(
            status_code=403,
            detail="The admin account can't be deleted here, because someone else would become the admin.",
        )
    # Each try is a guess at the password, so they are counted, before any check.
    ratelimit.enforce(request, "account_deletion", account=user.id)
    service.check_deletion(user, password=req.password, email=req.email)
    if not lock.acquire(timeout=BUSY_WAIT_SECONDS):
        raise HTTPException(
            status_code=503,
            detail="The server is busy adding files, so your account was not deleted. Try again in a few minutes.",
        )
    try:
        # That wait can be long enough for the session to have been ended from
        # elsewhere, or the password changed. (If the account is gone, someone
        # asked twice: both are told that it is.)
        if not service.token_is_current(bearer_token(request) or "") and service.account_exists(user.id):
            raise unauthorized()
        begun = False
        try:
            with session_scope() as db:
                service.delete_account(db, user.id)
                db.rollback()
            begun = True
            removed = pipeline.delete_documents_of(user.id)
            with session_scope() as db:
                service.delete_account(db, user.id)
        except Exception as exc:
            logger.error("Account %s could not be deleted (%s)", user.id, type(exc).__name__)
            raise HTTPException(
                status_code=503,
                detail=f"Your account could not be deleted just now{NOT_WHOLE if begun else NOTHING_GONE} "
                       "Try again in a few minutes. If it keeps happening, tell the admin.",
            ) from None
        later = _look_once_more(pipeline, user.id)
        # The second round empties the cache of what was theirs, and finds nothing else but what
        # was added meanwhile. Where it failed, that is one place more that was not cleaned.
        not_cleaned = removed.not_cleaned + (1 if later is None else later.not_cleaned)
    finally:
        lock.release()
    if registry is not None:
        forget_jobs(registry, user.id)
    logger.info("Deleted account %s and its %d passages", user.id, removed + (later or 0))
    return AccountDeletedResponse(message="Your account was deleted.", not_cleaned=not_cleaned, request_id=request_id)


def _look_once_more(pipeline, account: str) -> Optional[Removed]:
    """Remove what was stored for ``account`` while it was being deleted, and
    what this process remembers of it. Another instance forgets its part when it stops.
    None if that failed."""
    for wait in LAST_LOOKS_SECONDS:
        time.sleep(wait)
        try:
            return pipeline.forget_account(account)
        except Exception as exc:
            failure = type(exc).__name__
    logger.error("Files stored for account %s while it was being deleted may be left (%s)", account, failure)
    return None
