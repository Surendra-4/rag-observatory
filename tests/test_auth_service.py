"""Account operations below the routes: sign-in work, reset tokens, password
and email rules. Temp SQLite; no network."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Iterator

import bcrypt
import pytest
from sqlalchemy.orm import Session

from src.auth import security, service
from src.auth.service import AuthError
from src.db.session import get_sessionmaker, init_db, reset_engine


@pytest.fixture
def db(temp_dir, monkeypatch) -> Iterator[Session]:
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{temp_dir}/service.db")
    reset_engine()
    init_db()
    session = get_sessionmaker()()
    yield session
    session.close()
    reset_engine()


@pytest.fixture
def checks(monkeypatch) -> list[bytes]:
    """Every bcrypt verification, recorded; the real check still runs."""
    calls: list[bytes] = []
    real = bcrypt.checkpw

    def spy(password: bytes, hashed: bytes) -> bool:
        calls.append(hashed)
        return real(password, hashed)

    monkeypatch.setattr(security.bcrypt, "checkpw", spy)
    return calls


def _oauth_only(db: Session, email: str = "oauth@example.com"):
    return service.upsert_oauth_user(db, email=email, provider="github", name=None, avatar_url=None)


# --------------------------------------------------------------------------- #
# Sign-in does the same work whether or not the account exists
# --------------------------------------------------------------------------- #


def test_unknown_email_costs_one_hash_check(db, checks):
    with pytest.raises(AuthError):
        service.authenticate(db, email="ghost@example.com", password="whatever-1")
    assert len(checks) == 1


def test_account_without_password_costs_one_hash_check(db, checks):
    _oauth_only(db)
    with pytest.raises(AuthError):
        service.authenticate(db, email="oauth@example.com", password="whatever-1")
    assert len(checks) == 1


def test_wrong_password_costs_one_hash_check(db, checks):
    service.create_local_user(db, email="a@example.com", password="right-password")
    with pytest.raises(AuthError):
        service.authenticate(db, email="a@example.com", password="wrong-password")
    assert len(checks) == 1
    checks.clear()
    assert service.authenticate(db, email="a@example.com", password="right-password").email == "a@example.com"
    assert len(checks) == 1


def test_the_dummy_hash_never_signs_anyone_in(db, monkeypatch):
    """Even if the check said yes, nothing real was checked."""
    _oauth_only(db)
    monkeypatch.setattr(security.bcrypt, "checkpw", lambda password, hashed: True)
    for email in ("ghost@example.com", "oauth@example.com"):
        with pytest.raises(AuthError) as err:
            service.authenticate(db, email=email, password="whatever-1")
        assert err.value.code == "invalid_credentials"


def test_dummy_hash_costs_what_a_real_one_does():
    cost = security.hash_password("x").split("$")[2]
    assert service._DUMMY_HASH.split("$")[2] == cost


def test_failed_sign_in_says_the_same_in_every_case(db):
    _oauth_only(db)
    service.create_local_user(db, email="a@example.com", password="right-password")
    messages = set()
    for email in ("ghost@example.com", "oauth@example.com", "a@example.com"):
        with pytest.raises(AuthError) as err:
            service.authenticate(db, email=email, password="wrong-password")
        messages.add((err.value.code, err.value.status, err.value.message))
    assert len(messages) == 1


# --------------------------------------------------------------------------- #
# Reset tokens
# --------------------------------------------------------------------------- #


def test_reset_token_is_stored_only_as_a_digest(db):
    user = service.create_local_user(db, email="r@example.com", password="old-password-1")
    address, token = service.begin_password_reset(db, "R@example.com")
    assert address == "r@example.com"
    assert user.reset_token and token not in user.reset_token

    service.complete_password_reset(db, token=token, new_password="new-password-2")
    with pytest.raises(AuthError):
        service.complete_password_reset(db, token=token, new_password="new-password-3")


def test_reset_for_an_unknown_email_returns_nothing(db):
    assert service.begin_password_reset(db, "ghost@example.com") is None


def test_expired_reset_token_is_refused(db):
    user = service.create_local_user(db, email="r@example.com", password="old-password-1")
    _, token = service.begin_password_reset(db, "r@example.com")
    user.reset_token_expires = datetime.now(timezone.utc) - timedelta(seconds=1)
    db.flush()
    with pytest.raises(AuthError) as err:
        service.complete_password_reset(db, token=token, new_password="new-password-2")
    assert err.value.code == "expired_reset"
    assert service.authenticate(db, email="r@example.com", password="old-password-1")


def test_completing_a_reset_proves_the_address(db):
    user = service.create_local_user(db, email="r@example.com", password="old-password-1")
    assert user.email_verified is False
    _, token = service.begin_password_reset(db, "r@example.com")
    assert service.complete_password_reset(db, token=token, new_password="new-password-2").email_verified is True


# --------------------------------------------------------------------------- #
# Password and email rules
# --------------------------------------------------------------------------- #


def test_password_longer_than_bcrypt_reads_is_refused(db):
    """bcrypt ignores everything past 72 bytes; accepting more would let the
    tail of a long password count for nothing."""
    with pytest.raises(AuthError) as err:
        service.create_local_user(db, email="a@example.com", password="a" * 73)
    assert err.value.code == "password_too_long"

    service.create_local_user(db, email="b@example.com", password="é" * 36)  # 72 bytes is fine
    _, token = service.begin_password_reset(db, "b@example.com")
    with pytest.raises(AuthError):
        service.complete_password_reset(db, token=token, new_password="é" * 37)


@pytest.mark.parametrize("variant", [
    " User@Example.COM ",
    "user@EXAMPLE.com",
    "user@ＥXAMPLE.com",  # full-width letters in the domain fold to ASCII, as the sign-up form does
])
def test_every_entry_point_normalises_email_the_same_way(db, variant):
    user = service.create_local_user(db, email="user@example.com", password="password-1")
    assert service.get_user_by_email(db, variant) is user
    assert service.authenticate(db, email=variant, password="password-1") is user
    assert service.begin_password_reset(db, variant)[0] == "user@example.com"
    assert service.upsert_oauth_user(db, email=variant, provider="google", name=None, avatar_url=None) is user
    with pytest.raises(AuthError) as err:
        service.create_local_user(db, email=variant, password="password-2")
    assert err.value.code == "email_taken"


def test_decomposed_unicode_finds_the_same_account(db):
    """'ú' typed as one character or as 'u' plus an accent is one address."""
    composed, decomposed = "\u00faser@example.com", "u\u0301ser@example.com"
    user = service.create_local_user(db, email=composed, password="password-1")
    assert service.upsert_oauth_user(db, email=decomposed, provider="github", name=None, avatar_url=None) is user


def test_oauth_email_that_is_not_an_address_is_refused(db):
    with pytest.raises(AuthError):
        service.upsert_oauth_user(db, email="not an address", provider="github", name=None, avatar_url=None)


def test_a_password_of_only_spaces_is_refused():
    from src.auth.service import AuthError, _check_new_password

    with pytest.raises(AuthError) as refused:
        _check_new_password("        ")
    assert (refused.value.code, refused.value.status) == ("password_blank", 422)
    _check_new_password("correct horse battery")  # spaces inside a password are fine
