"""
Password hashing (bcrypt) + JWT issue/verify.

Security notes:

* bcrypt silently ignores bytes past 72, so we truncate the UTF-8 encoding to
  72 bytes consistently in both hash and verify — no surprise mismatches.
* JWTs are HS256-signed with ``settings.auth.jwt_secret``. Production MUST set a
  long random secret (the default is intentionally obvious so it fails review).
* Each token carries a stamp of the account's credentials (password hash and
  whether the email is proven). Changing either, by a password change or reset
  or by a verified Google/GitHub sign-in taking over an unproven account, signs
  out every token issued before.
* A token can also be ended on its own (sign-out) or with every other token of
  its account ("sign out everywhere"). ``service.account_for_token`` is the one
  place that weighs all of it; ``read_token`` here only checks the signature.
* Reset tokens and ended sessions are stored only as a SHA-256 digest: a leaked
  database row is not a working reset link or session.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import time
from typing import Optional

import bcrypt
import jwt
from jwt.utils import base64url_decode, base64url_encode

from src.config import get_settings
from src.logging_setup import get_logger

logger = get_logger(__name__)


def _clip(password: str) -> bytes:
    return password.encode("utf-8")[:72]


def hash_password(password: str) -> str:
    return bcrypt.hashpw(_clip(password), bcrypt.gensalt()).decode("ascii")


def verify_password(password: str, password_hash: Optional[str]) -> bool:
    if not password_hash:
        return False
    try:
        return bcrypt.checkpw(_clip(password), password_hash.encode("ascii"))
    except (ValueError, TypeError) as exc:
        # To the person it is a wrong password. That a stored hash is damaged, only the log can say.
        logger.warning("A password could not be compared with the stored one (%s)", type(exc).__name__)
        return False


def create_access_token(subject: str, *, extra: Optional[dict] = None, not_before: int = 0) -> str:
    """A signed access token. ``iat`` is whole seconds, as JWT counts them, and
    never earlier than ``not_before``: the account's "sign out everywhere" mark
    is the next second, so a sign-in in the same second as that still counts."""
    cfg = get_settings().auth
    now = int(time.time())
    payload = {
        "sub": subject,
        "iat": max(now, not_before),
        "exp": now + cfg.jwt_expiry_minutes * 60,
        "type": "access",
        # Two sign-ins in the same second get different tokens, so signing out
        # one of them leaves the other alone.
        "jti": secrets.token_urlsafe(12),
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
    and not expired, else None. Not enough to let anyone in: only
    ``service.account_for_token`` decides that.
    """
    cfg = get_settings().auth
    try:
        claims = jwt.decode(
            token, cfg.jwt_secret, algorithms=[cfg.jwt_algorithm],
            # ``iat`` may be up to a second ahead (see create_access_token);
            # only this server signs it, and the account check compares it.
            options={"require": ["sub", "exp", "iat"], "verify_iat": False},
        )
    except jwt.PyJWTError:
        return None
    if claims.get("type") != "access" or type(claims.get("iat")) is not int:
        return None
    return claims


def decode_token(token: str) -> Optional[dict]:
    """The claims of a token that still lets someone in, else None."""
    claims = read_token(token)
    if claims is None:
        return None
    # Lazy: the account lookup lives in the service, which imports this module.
    from src.auth.service import token_is_current

    return claims if token_is_current(token) else None


def token_digest(token: str) -> str:
    """What the database keeps instead of a token (64 hex characters)."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def session_digest(token: str) -> str:
    """The digest of an access token that ``read_token`` accepted, the same for
    every spelling of it. Its signature still verifies with base64 padding
    added, so the stored digest is of the signature re-encoded the one way this
    server writes it; otherwise a copy with "=" on the end would get past
    sign-out.
    """
    signed, _, signature = token.rpartition(".")
    return token_digest(f"{signed}.{base64url_encode(base64url_decode(signature)).decode('ascii')}")


def generate_reset_token() -> str:
    """URL-safe, single-use password-reset token (256 bits)."""
    return secrets.token_urlsafe(32)


def generate_state() -> str:
    """CSRF state value for the OAuth authorization-code flow."""
    return secrets.token_urlsafe(24)
