"""
SQLAlchemy engine + session management.

The engine is built lazily from the resolved database URL:

* ``$DATABASE_URL`` (Render/Heroku style) takes precedence — its ``postgres://``
  scheme is normalized to ``postgresql+psycopg2://`` for SQLAlchemy 2.0.
* otherwise ``settings.database.url`` (default: a local SQLite file).

SQLite gets ``check_same_thread=False`` so FastAPI's threadpool can share the
connection. ``reset_engine()`` exists so tests can point at a temp database.

With ``settings.database.schema_name`` set (Postgres only), every table lives in
that schema instead of ``public``: a Vercel preview build shares the live site's
database this way without seeing its data. The engine rewrites the schema of
each statement itself, because ``SET search_path`` does not last through a
connection pooler in transaction mode.
"""

from __future__ import annotations

import os
import sqlite3
import threading
import time
from contextlib import closing, contextmanager
from pathlib import Path, PureWindowsPath
from typing import TYPE_CHECKING, Any, Callable, Iterator, Optional, cast

from sqlalchemy import Table, create_engine, event
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.exc import ArgumentError, IntegrityError, ProgrammingError
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.schema import CreateSchema

from src.config import data_path, get_settings
from src.logging_setup import get_logger, why_not

if TYPE_CHECKING:
    from src.db.models import Base

logger = get_logger(__name__)

_engine: Optional[Engine] = None
_SessionLocal: Optional[sessionmaker] = None

# What makes the database ready for this release and has not succeeded yet: see :func:`prepare`.
_undone: Optional[Callable[[], None]] = None
_next_try = 0.0  # by time.monotonic
_trying = threading.RLock()
#: How long after a try that failed the next one may be. A database that is away then
#: costs one request in that time a second look at it, and the others nothing.
PREPARE_EVERY_S = 5.0
#: How long the requests that come while one of them is trying wait for it.
PREPARE_WAIT_S = 5.0
#: How long a database that does not answer at all is waited for, for each connection.
CONNECT_TIMEOUT_S = 10


def _under_project_root(url: str) -> str:
    """Keep a relative SQLite file from the settings under the project root, so
    the accounts don't depend on the directory the server was started in."""
    try:
        parsed = make_url(url)
    except ArgumentError:
        return url  # not ours to judge: create_engine reports it properly
    path = parsed.database
    if parsed.get_backend_name() != "sqlite" or not path or path == ":memory:" or path.startswith("file:"):
        return url
    # Absolute under either convention: a Windows path is not relative on Linux.
    if Path(path).expanduser().is_absolute() or PureWindowsPath(path).is_absolute():
        return url
    return parsed.set(database=str(data_path(path))).render_as_string(hide_password=False)


def resolve_database_url() -> str:
    raw = os.environ.get("DATABASE_URL") or _under_project_root(get_settings().database.url)
    if raw.startswith("postgres://"):
        raw = "postgresql+psycopg2://" + raw[len("postgres://"):]
    elif raw.startswith("postgresql://"):
        raw = "postgresql+psycopg2://" + raw[len("postgresql://"):]
    return raw


def accounts_left_aside() -> Optional[str]:
    """The SQLite file of the settings, if there are accounts in it and ``DATABASE_URL``
    names another database: to those who made them they seem to be gone."""
    if not os.environ.get("DATABASE_URL"):
        return None
    try:
        aside, used = make_url(_under_project_root(get_settings().database.url)), get_engine().url
        if aside.get_backend_name() != "sqlite" or not aside.database or not Path(aside.database).is_file():
            return None
        file = Path(aside.database).resolve()
        if used.get_backend_name() == "sqlite" and used.database and Path(used.database).resolve() == file:
            return None
        with closing(sqlite3.connect(f"{file.as_uri()}?mode=ro", uri=True)) as db:
            return str(file) if db.execute("SELECT 1 FROM users LIMIT 1").fetchone() else None
    except (ArgumentError, OSError, sqlite3.Error):  # not a file of ours: nothing to tell
        return None


def get_engine() -> Engine:
    global _engine, _SessionLocal
    if _engine is None:
        url = resolve_database_url()
        schema = get_settings().database.schema_name
        # An error quotes the values of its statement otherwise: for a sign-up, the address and the password's hash.
        kwargs: dict = {"pool_pre_ping": True, "echo": get_settings().database.echo, "hide_parameters": True}
        if schema:
            # Tables are declared without a schema (None): put each one in ours.
            kwargs["execution_options"] = {"schema_translate_map": {None: schema}}
        if url.startswith("sqlite"):
            if schema:
                raise RuntimeError(
                    "RAG_DATABASE__SCHEMA_NAME needs Postgres: SQLite has no schemas. "
                    "Unset it, or point DATABASE_URL at Postgres."
                )
            kwargs["connect_args"] = {"check_same_thread": False}
            # Ensure the parent dir for a file-based SQLite DB exists.
            if ":///" in url and not url.endswith(":memory:"):
                db_path = url.split(":///", 1)[1]
                if db_path and db_path != ":memory:":
                    Path(db_path).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)
        elif url.startswith("postgresql") and "connect_timeout" not in make_url(url).query and "PGCONNECT_TIMEOUT" not in os.environ:
            kwargs["connect_args"] = {"connect_timeout": CONNECT_TIMEOUT_S}  # the driver waits for minutes
        _engine = create_engine(url, **kwargs)
        if url.startswith("sqlite"):
            event.listen(_engine, "connect", _wipe_what_is_deleted)
        _SessionLocal = sessionmaker(bind=_engine, autoflush=False, expire_on_commit=False)
        # Not where a database server is, nor what else is in its address: a password can be.
        where = f" in {_engine.url.database}" if _engine.dialect.name == "sqlite" else ""
        logger.info("DB engine ready (%s%s%s)", _engine.dialect.name, where, f", schema {schema}" if schema else "")
    return _engine


def _wipe_what_is_deleted(connection: Any, _record: Any) -> None:
    """Have SQLite write zeros over what it deletes: passages, files that came in parts,
    conversations. Most builds of it leave all that in the file until the room is needed."""
    connection.execute("PRAGMA secure_delete = ON")


def get_sessionmaker() -> sessionmaker:
    get_engine()
    if _undone is not None:
        _try_to_prepare()
    assert _SessionLocal is not None
    return _SessionLocal


def prepare(work: Callable[[], None]) -> None:
    """Do ``work``, which makes the database ready for this release (its tables).

    If the database is away at that moment, what ``work`` does would be missing for as
    long as this process lives. So whatever asks for a session next tries again, until it
    has been done once: at most every PREPARE_EVERY_S, and never two at a time.
    """
    global _undone, _next_try
    with _trying:
        _undone, _next_try = work, 0.0
        _try_to_prepare()
        _next_try = 0.0  # the first request need not wait


def _try_to_prepare() -> None:
    global _undone, _next_try
    if not _trying.acquire(timeout=PREPARE_WAIT_S):
        return  # this one may find a table missing, but is not held up any longer
    try:
        if _undone is None or time.monotonic() < _next_try:
            return
        _next_try = float("inf")  # the work opens sessions itself, on this thread, which the lock lets in
        try:
            _undone()
        except Exception as exc:
            _next_try = time.monotonic() + PREPARE_EVERY_S
            logger.error("The database could not be prepared. The next request that needs it tries again: %s", why_not(exc))
        else:
            _undone = None
    finally:
        _trying.release()


def _schema(engine: Engine) -> Optional[str]:
    """The schema ``engine`` puts every table in, or None for the default one."""
    return (engine.get_execution_options().get("schema_translate_map") or {}).get(None)


# What Postgres answers when another session made the same thing first:
# unique_violation (both were making it at once), duplicate_table, duplicate_schema.
_MADE_BY_ANOTHER = frozenset({"23505", "42P07", "42P06"})
# Each refusal means another instance got something made, so the passes are
# bounded by what there is to make. No start has needed more than two.
_INIT_ATTEMPTS = 5


def init_db() -> None:
    """Create tables (and their schema, if they have one of their own) if they don't exist. Idempotent.

    Instances of the hosted site can start in the same moment. Each one finds a
    new table missing and creates it, and Postgres refuses all but the first.
    A refusal of that kind means the table is there now, so this looks again:
    the next pass creates only what is still missing. The refused statement
    waited for the other instance to commit, so there is nothing to wait for.

    A pass is one transaction, schema included: an instance that waits for it
    finds everything made, not the schema alone with the tables still to race for.
    """
    from src.db.models import Base

    engine = get_engine()
    schema = _schema(engine)
    for attempt in range(1, _INIT_ATTEMPTS + 1):
        try:
            with engine.begin() as conn:
                if schema:
                    conn.execute(CreateSchema(schema, if_not_exists=True))
                Base.metadata.create_all(conn)
            break
        except (IntegrityError, ProgrammingError) as exc:
            code = getattr(exc.orig, "pgcode", None)
            if code not in _MADE_BY_ANOTHER or attempt == _INIT_ATTEMPTS:
                raise
            logger.info("Another instance was creating the same tables (%s); looking again", code)
    logger.info("DB schema ensured")


def qualified_name(model: type[Base]) -> str:
    """The table of ``model`` as hand-written SQL must name it: in its schema, quoted.

    The engine puts the schema into the statements SQLAlchemy builds, but it
    cannot do so inside raw SQL text.
    """
    engine = get_engine()
    table = cast(Table, model.__table__)
    schema = table.schema or _schema(engine)
    quote = engine.dialect.identifier_preparer
    return f"{quote.quote_schema(schema)}.{quote.quote(table.name)}" if schema else quote.quote(table.name)


def get_db() -> Iterator[Session]:
    """FastAPI dependency — yields a session, always closed."""
    db = get_sessionmaker()()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def session_scope() -> Iterator[Session]:
    """Transactional scope for non-request code (scripts, OAuth callbacks)."""
    db = get_sessionmaker()()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def reset_engine() -> None:
    """Drop the cached engine — for tests that switch databases."""
    global _engine, _SessionLocal, _undone
    if _engine is not None:
        _engine.dispose()
    _engine = None
    _SessionLocal = None
    _undone = None
