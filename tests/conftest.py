"""Shared pytest configuration."""

import ctypes
import gc
import itertools
import os
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, Iterator

import pytest

from src.config import set_default

# Set before any module builds Settings. A developer's `.env` is for running the
# app: in tests it would enable auth (401s) and point at a real database. Env
# vars beat `.env`; as defaults, they still let an explicit shell export win.
set_default("RAG_AUTH__REQUIRED", "false")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{tempfile.gettempdir()}/app_under_pytest.db")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("OMP_NUM_THREADS", "1")
if "VFR_TEST_DATABASE_URL" in os.environ:  # what shells and scripts called it before
    os.environ.setdefault("RAG_TEST_DATABASE_URL", os.environ["VFR_TEST_DATABASE_URL"])


def _open_in_chroma() -> Dict[str, Any]:
    clients = sys.modules.get("chromadb.api.shared_system_client")  # not loaded: nothing is open
    return clients.SharedSystemClient._identifier_to_system if clients else {}


@pytest.fixture(autouse=True)
def close_chroma() -> Iterator[None]:
    """ChromaDB keeps the files of every folder it was given open for as long as the process lives, five of each
    and more. All tests in one process would run out of them, so what a test opened is closed after it. What was
    open before belongs to a fixture that several tests share."""
    before = set(_open_in_chroma())
    yield
    for folder, system in list(_open_in_chroma().items()):
        if folder not in before:
            del _open_in_chroma()[folder]
            system.stop()


_finished = itertools.count(1)


def pytest_runtest_logfinish() -> None:
    """The models of a test stay in memory after it, in circles of references that only a full collection breaks. Python
    goes by the number of objects, not by their size, and makes one ever more rarely. FastAPI also remembers the last
    thousands of functions it was given, and so what the overrides of a test return. All tests in one process came to
    13 GB, which is more than GitHub has to spare."""
    if next(_finished) % 10:
        return
    asked_about = sys.modules.get("fastapi.dependencies.models")
    for thing in list(vars(asked_about).values()) if asked_about else ():
        if hasattr(thing, "cache_clear"):
            thing.cache_clear()
    gc.collect()
    if sys.platform == "linux":  # what was freed goes back to the system: the C library keeps it for each thread
        trim = getattr(ctypes.CDLL(None), "malloc_trim", None)  # glibc has it; another C library may not
        if trim is not None:
            trim(0)


@pytest.fixture
def temp_dir(tmp_path) -> Path:
    return tmp_path


@pytest.fixture
def database_url(tmp_path) -> str:
    """A fresh database for one test: a SQLite file by default.

    With ``RAG_TEST_DATABASE_URL`` set to a Postgres database, that one is
    emptied and used instead. The hosted site runs on Postgres, and some code
    takes another path there (row locks, table locks, foreign keys), so CI
    runs the tests that use this fixture both ways.
    """
    url = os.environ.get("RAG_TEST_DATABASE_URL")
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


@pytest.fixture
def read_here(monkeypatch) -> Iterator[None]:
    """Files are read by this process and not by one of their own, which would not see
    what a test has changed in the libraries that read them."""
    from src.config import reset_settings_cache

    monkeypatch.setenv("RAG_INGESTION__READ_APART", "false")
    reset_settings_cache()
    yield
    monkeypatch.undo()
    reset_settings_cache()
