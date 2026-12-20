"""DB layer smoke tests: a temp SQLite file, or Postgres when ``VFR_TEST_DATABASE_URL`` names one."""

from __future__ import annotations

import pytest
from sqlalchemy import MetaData, inspect
from sqlalchemy.exc import IntegrityError, ProgrammingError

from src.db import User, UserStats, reset_engine, resolve_database_url, session_scope
from src.db.models import Base
from src.db.session import get_engine, init_db


@pytest.fixture
def temp_db(temp_dir, monkeypatch, database_url):
    monkeypatch.setenv("DATABASE_URL", database_url)
    reset_engine()
    init_db()
    yield
    reset_engine()


@pytest.fixture
def empty_db(monkeypatch, database_url):
    """A database with no tables yet, as an instance finds it at its first start."""
    monkeypatch.setenv("DATABASE_URL", database_url)
    reset_engine()
    yield
    reset_engine()


class _Refusal(Exception):
    """What the Postgres driver raises: the code says why the statement was refused."""

    def __init__(self, pgcode: str) -> None:
        super().__init__(f"refused with {pgcode}")
        self.pgcode = pgcode


def _refuse_creating(monkeypatch, error: Exception, times: int) -> list:
    """Make creating the tables fail with ``error`` ``times`` times, then work. Returns the tries."""
    real = MetaData.create_all
    tries: list = []

    def create_all(self, bind, **options):
        tries.append(bind)
        if len(tries) <= times:
            raise error
        return real(self, bind, **options)

    monkeypatch.setattr(MetaData, "create_all", create_all)
    return tries


@pytest.mark.parametrize(
    "code, kind",
    [
        ("23505", IntegrityError),  # both were creating it at once: what the live site logged
        ("42P07", ProgrammingError),  # the table was there by the time this one asked
        ("42P06", ProgrammingError),  # the same for a schema
    ],
)
def test_start_looks_again_when_another_instance_made_a_table_first(empty_db, monkeypatch, caplog, code, kind):
    tries = _refuse_creating(monkeypatch, kind("CREATE TABLE ended_sessions (...)", {}, _Refusal(code)), times=1)
    with caplog.at_level("INFO"):
        init_db()
    assert len(tries) == 2
    assert set(inspect(get_engine()).get_table_names()) == set(Base.metadata.tables)
    assert "looking again" in caplog.text and "DB schema ensured" in caplog.text


def test_start_stops_looking_after_five_refusals(empty_db, monkeypatch):
    tries = _refuse_creating(monkeypatch, IntegrityError("CREATE TABLE users (...)", {}, _Refusal("23505")), times=99)
    with pytest.raises(IntegrityError):
        init_db()
    assert len(tries) == 5


def test_start_makes_schema_and_tables_in_one_transaction(empty_db, monkeypatch):
    """So an instance that waited for another's start finds everything made."""
    seen: list = []
    real = MetaData.create_all

    def create_all(self, bind, **options):
        seen.append(bind.in_transaction())
        return real(self, bind, **options)

    monkeypatch.setattr(MetaData, "create_all", create_all)
    init_db()
    assert seen == [True]


@pytest.mark.parametrize(
    "error",
    [
        ProgrammingError("CREATE TABLE users (...)", {}, _Refusal("42501")),  # no right to create tables
        IntegrityError("CREATE TABLE users (...)", {}, Exception("no code at all")),
        RuntimeError("the database is away"),
    ],
)
def test_start_does_not_repeat_what_looking_again_cannot_fix(empty_db, monkeypatch, error):
    tries = _refuse_creating(monkeypatch, error, times=99)
    with pytest.raises(type(error)):
        init_db()
    assert len(tries) == 1


def test_url_normalization(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgres://u:p@host:5432/db")
    assert resolve_database_url() == "postgresql+psycopg2://u:p@host:5432/db"
    monkeypatch.setenv("DATABASE_URL", "postgresql://u:p@host/db")
    assert resolve_database_url() == "postgresql+psycopg2://u:p@host/db"


def test_create_user_and_stats(temp_db):
    with session_scope() as db:
        u = User(email="a@example.com", name="Ada", password_hash="x", provider="local")
        u.stats = UserStats()
        db.add(u)

    with session_scope() as db:
        u = db.query(User).filter_by(email="a@example.com").one()
        assert u.id and len(u.id) == 32
        assert u.stats is not None
        assert u.stats.searches == 0
        # public view never leaks the hash
        pub = u.to_public()
        assert "password_hash" not in pub
        assert pub["email"] == "a@example.com"


def test_email_unique(temp_db):
    from sqlalchemy.exc import IntegrityError

    with session_scope() as db:
        db.add(User(email="dup@example.com"))
    with pytest.raises(IntegrityError):
        with session_scope() as db:
            db.add(User(email="dup@example.com"))


def test_stats_cascade_delete(temp_db):
    with session_scope() as db:
        u = User(email="c@example.com")
        u.stats = UserStats(searches=5)
        db.add(u)
    with session_scope() as db:
        u = db.query(User).filter_by(email="c@example.com").one()
        db.delete(u)
    with session_scope() as db:
        assert db.query(UserStats).count() == 0


def test_stats_to_dict(temp_db):
    with session_scope() as db:
        u = User(email="d@example.com")
        u.stats = UserStats(searches=3, asks=2, retrievals=10)
        db.add(u)
    with session_scope() as db:
        s = db.query(UserStats).first()
        d = s.to_dict()
        assert d["searches"] == 3 and d["asks"] == 2 and d["retrievals"] == 10
        assert "last_active_at" in d and "reset_at" in d
