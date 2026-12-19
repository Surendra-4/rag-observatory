"""
Your own sessions and password: sign out of this device or of every device,
and change the password while signed in.

Mounted before :mod:`src.api.routes.auth`, so ``POST /auth/logout`` here is the
one that answers, and no path here is taken for a provider by its catch-all
``GET /auth/{provider}``.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from src.api import ratelimit
from src.api.auth_schemas import MessageResponse, PasswordChange, TokenResponse, UserPublic
from src.api.dependencies import (
    bearer_token,
    can_administer,
    get_current_user,
    get_db_session,
    get_request_id,
    unauthorized,
)
from src.auth import service
from src.config import get_settings

router = APIRouter(tags=["auth"], prefix="/auth")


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
        user=UserPublic(**account.to_public(), is_admin=can_administer(account)),
        request_id=request_id,
    )
