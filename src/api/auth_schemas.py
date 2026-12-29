"""Pydantic models for the auth API. Kept separate from schemas.py
to isolate the auth contract (and its email-validator dependency)."""

from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, EmailStr, Field, field_validator, model_serializer

from src.api.schemas import NOT_CLEANED, OfPipelines


class SignupRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=8, max_length=200)
    name: Optional[str] = Field(default=None, max_length=200)

    @field_validator("name")
    @classmethod
    def _storable(cls, name: Optional[str]) -> Optional[str]:
        """Without NULs, which nobody can see and PostgreSQL does not store."""
        return name and name.replace("\x00", "")


class SignupConfirm(BaseModel):
    signup_id: str = Field(..., min_length=8, max_length=200)
    code: str = Field(..., min_length=1, max_length=100)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(..., min_length=1, max_length=200)


class UserPublic(BaseModel):
    id: str
    email: str
    name: Optional[str] = None
    avatar_url: Optional[str] = None
    provider: str
    email_verified: bool = False
    # False for an account that signs in only with Google or GitHub.
    has_password: bool = False
    is_admin: bool = False
    # False for the admin of a server people sign in to: see ``may_be_deleted``.
    can_delete: bool = True
    created_at: Optional[str] = None


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int  # seconds
    user: UserPublic
    request_id: str


class CodeSent(BaseModel):
    """A sign-up that waits for the code sent to its address. There is no account yet."""

    signup_id: str
    email: str
    expires_in: int  # seconds
    request_id: str


class MeResponse(BaseModel):
    user: UserPublic
    request_id: str


class ResetRequest(BaseModel):
    email: EmailStr


class ResetConfirm(BaseModel):
    token: str = Field(..., min_length=8)
    password: str = Field(..., min_length=8, max_length=200)


class PasswordChange(BaseModel):
    """The new password follows the sign-up rules."""

    current_password: str = Field(..., min_length=1, max_length=200)
    new_password: str = Field(..., min_length=8, max_length=200)


class AccountDeletion(BaseModel):
    """What shows that the person means it: the account's password or, for one
    that has none, its email address."""

    password: Optional[str] = Field(default=None, max_length=200)
    email: Optional[str] = Field(default=None, max_length=320)


class MessageResponse(BaseModel):
    message: str
    request_id: str


class AccountDeletedResponse(MessageResponse):
    not_cleaned: int = Field(default=0, description=NOT_CLEANED)


class UserStatsResponse(BaseModel):
    stats: dict
    request_id: str


class ProvidersAvailable(OfPipelines):
    """Which login methods the deployment has configured (drives the UI)."""

    password: bool = True
    google: bool = False
    github: bool = False
    auth_required: bool = False
    # False where a forgotten password cannot be reset by email (no mail server set up).
    password_reset: bool = True
    # True where signing up with an address takes a code sent to it.
    confirm_email: bool = False
    # Whether this server counts how it is used (RAG_USAGE__COUNTED). Here because it takes no sign-in to read.
    usage_counted: bool = False
    # True where new findings can be asked for by mail (RAG_NEWSLETTER__ENABLED and a mail server): the site shows the form.
    newsletter: bool = False
    # There, and true, only where the server has pipelines (RAG_PIPELINES__ENABLED): the site then shows their rooms.
    pipelines: Optional[bool] = None
    request_id: str

    # No return type: see ``_WithSteps`` in src/api/schemas.py.
    @model_serializer(mode="wrap")
    def _leave_out_what_is_not_there(self, handler):
        response = handler(self)
        if self.pipelines is None:
            response.pop("pipelines", None)
        return response
