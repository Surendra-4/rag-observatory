"""Shared pytest configuration."""

import os
import tempfile
from pathlib import Path

import pytest

# Set before any module builds Settings. A developer's `.env` is for running the
# app: in tests it would enable auth (401s) and point at a real database. Env
# vars beat `.env`; `setdefault` still lets an explicit shell export win.
os.environ.setdefault("VFR_AUTH__REQUIRED", "false")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{tempfile.gettempdir()}/vfr_pytest.db")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("OMP_NUM_THREADS", "1")


@pytest.fixture
def temp_dir(tmp_path) -> Path:
    return tmp_path


@pytest.fixture
def database_url(tmp_path) -> str:
    """A fresh database for one test: a SQLite file by default.

    With ``VFR_TEST_DATABASE_URL`` set to a Postgres database, that one is
    emptied and used instead. The hosted site runs on Postgres, and some code
    takes another path there (row locks, table locks, foreign keys), so CI
    runs the tests that use this fixture both ways.
    """
    url = os.environ.get("VFR_TEST_DATABASE_URL")
    if not url:
        return f"sqlite:///{tmp_path}/test.db"
    from sqlalchemy import create_engine, text

    from src.db.session import reset_engine

    reset_engine()  # no pooled connection may hold the tables about to go
    engine = create_engine(url)
    with engine.begin() as conn:
        # Every schema, not only public: a preview build keeps its tables in its own.
        quote = conn.dialect.identifier_preparer.quote
        for name in conn.execute(text(
            r"SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema'"
        )).scalars().all():
            conn.execute(text(f"DROP SCHEMA {quote(name)} CASCADE"))
        conn.execute(text("CREATE SCHEMA public"))
    engine.dispose()
    return url
