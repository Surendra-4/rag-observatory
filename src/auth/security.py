"""
Password hashing (bcrypt) + JWT issue/verify.

Security notes:

* bcrypt silently ignores bytes past 72, so we truncate the UTF-8 encoding to
  72 bytes consistently in both hash and verify — no surprise mismatches.
* JWTs are HS256-signed with ``settings.auth.jwt_secret``. Production MUST set a
  long random secret (the default is intentionally obvious so it fails review).
* Each token carries a stamp of the account's credentials (password hash and
  whether the email is proven). Changing either, by a password reset or by a
  verified Google/GitHub sign-in taking over an unproven account, signs out
  every token issued before. ``decode_token`` checks it, so the one function
  the API uses to read a token refuses a stale one.
* Reset tokens are stored only as a SHA-256 digest: a leaked database row is
  not a working reset link.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

import bcrypt
import jwt

from src.config import get_settings


def _clip(password: str) -> bytes:
    return password.encode("utf-8")[:72]


def hash_password(password: str) -> str:
    return bcrypt.hashpw(_clip(password), bcrypt.gensalt()).decode("ascii")


def verify_password(password: str, password_hash: Optional[str]) -> bool:
    if not password_hash:
        return False
    try:
        return bcrypt.checkpw(_clip(password), password_hash.encode("ascii"))
    except (ValueError, TypeError):
        return False


def create_access_token(subject: str, *, extra: Optional[dict] = None) -> str:
    cfg = get_settings().auth
    now = datetime.now(timezone.utc)
    payload = {
        "sub": subject,
        "iat": now,
        "exp": now + timedelta(minutes=cfg.jwt_expiry_minutes),
        "type": "access",
    }
    if extra:
        payload.update(extra)
    return jwt.encode(payload, cfg.jwt_secret, algorithm=cfg.jwt_algorithm)


def credential_stamp(password_hash: Optional[str], email_verified: bool) -> str:
    """Short keyed digest of what a token was issued against.

    Keyed with the JWT secret because the token is readable by its holder; the
    digest must say nothing about the hash itself.
    """
    key = get_settings().auth.jwt_secret.encode("utf-8")
    material = f"{int(bool(email_verified))}:{password_hash or ''}".encode("utf-8")
    return hmac.new(key, material, hashlib.sha256).hexdigest()[:32]


def read_token(token: str) -> Optional[dict]:
    """The claims of an access token that is well formed, signed by this server
    and not expired, else None. Not enough to let anyone in: the token must
    also still match its account (``service.token_matches``), which whoever
    loads the account checks, so the account is read from the database once.
    """
    cfg = get_settings().auth
    try:
        claims = jwt.decode(
            token, cfg.jwt_secret, algorithms=[cfg.jwt_algorithm],
            options={"require": ["sub", "exp", "iat"]},
        )
    except jwt.PyJWTError:
        return None
    return claims if claims.get("type") == "access" else None


def decode_token(token: str) -> Optional[dict]:
    """The claims of a valid access token that still matches its account's
    credentials, else None."""
    claims = read_token(token)
    if claims is None:
        return None
    # Lazy: the account lookup lives in the service, which imports this module.
    from src.auth.service import token_is_current

    return claims if token_is_current(claims) else None


def generate_reset_token() -> str:
    """URL-safe, single-use password-reset token (256 bits)."""
    return secrets.token_urlsafe(32)


def reset_token_digest(token: str) -> str:
    """What the database keeps instead of the reset token (64 hex characters)."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def generate_state() -> str:
    """CSRF state value for the OAuth authorization-code flow."""
    return secrets.token_urlsafe(24)
