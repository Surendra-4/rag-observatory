"""A preview build keeps its data in a Postgres schema of its own.

Vercel gives preview builds the live site's DATABASE_URL. With
``RAG_DATABASE__SCHEMA_NAME`` set, every table the app uses lives in that schema,
so a preview never reads or writes the live data in ``public``. The tests that
need a real Postgres run when ``RAG_TEST_DATABASE_URL`` names one.
"""

from __future__ import annotations

import os
import secrets
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from typing import Iterator, Optional

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine, inspect, text

import src.api.routes.uploads as uploads
from src.api.app import create_app
from src.config import PROJECT_ROOT, DatabaseSettings, Settings, reset_settings_cache
from src.db.models import Base, Upload
from src.db.session import get_engine, init_db, qualified_name, reset_engine, session_scope
from src.providers import reset_secret_store

API = "/api/v1"
UP = f"{API}/ingest/uploads"
TABLES = set(Base.metadata.tables)
PART = 40
PENGUINS = "Penguins live in Antarctica and eat fish."
CAMELS = "Camels live in deserts and store fat in their humps."

needs_postgres = pytest.mark.skipif(
    not os.environ.get("RAG_TEST_DATABASE_URL"), reason="set RAG_TEST_DATABASE_URL to a Postgres database",
)
needs_models = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(),
    reason="run scripts/fetch_models.py first",
)


@pytest.fixture
def use(monkeypatch):
    """Point the app at a database, with or without a schema of its own."""

    def _use(url: str, schema: Optional[str] = None) -> None:
        monkeypatch.setenv("DATABASE_URL", url)
        if schema:
            monkeypatch.setenv("RAG_DATABASE__SCHEMA_NAME", schema)
        else:
            monkeypatch.delenv("RAG_DATABASE__SCHEMA_NAME", raising=False)
        reset_settings_cache()
        reset_engine()
        reset_secret_store()

    yield _use
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


@pytest.fixture
def hosted(tmp_path, monkeypatch, use):
    """Hosted mode as on Vercel: everything in the database, sign-in required."""
    for name, value in {
        "RAG_STORAGE": "database",
        "RAG_EMBEDDER__ENGINE": "onnx",
        "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": secrets.token_urlsafe(48),
        "RAG_SECRET_KEY": Fernet.generate_key().decode(),
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "read-only"),
        "RAG_INGESTION__MAX_UPLOAD_BYTES": "2000",
    }.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setattr(uploads, "PART_BYTES", PART)

    @contextmanager
    def _running(url: str, schema: Optional[str]) -> Iterator[TestClient]:
        use(url, schema)
        with TestClient(create_app()) as client:
            yield client
        assert not (tmp_path / "read-only").exists()  # nothing went to disk instead

    return _running


def _signup(client, email, password="password1"):
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": password})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _login(client, email, password):
    return client.post(f"{API}/auth/login", json={"email": email, "password": password})


def _add_text(client, who, text_, name):
    body = {"documents": [text_], "metadatas": [{"document_name": name}], "reset": False}
    r = client.post(f"{API}/ingest/text", headers=who, json=body)
    assert r.status_code == 200, r.text


def _files(client, who):
    return {d["document_name"]: d["doc_id"] for d in client.get(f"{API}/documents", headers=who).json()["documents"]}


def _search(client, who, query):
    r = client.post(f"{API}/search", headers=who, json={"query": query, "k": 3})
    assert r.status_code == 200, r.text
    return [hit["text"] for hit in r.json()["results"]]


def _relations(url: str, schema: str) -> list:
    """Everything stored in ``schema``: tables, indexes, sequences."""
    engine = create_engine(url)
    try:
        with engine.connect() as conn:
            return conn.execute(text(
                "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = :s"
            ), {"s": schema}).scalars().all()
    finally:
        engine.dispose()


def _tables(url: str, schema: str) -> set:
    engine = create_engine(url)
    try:
        return set(inspect(engine).get_table_names(schema=schema))
    finally:
        engine.dispose()


def _count(url: str, table: str) -> int:
    engine = create_engine(url)
    try:
        with engine.connect() as conn:
            return conn.execute(text(f"SELECT count(*) FROM {table}")).scalar_one()
    finally:
        engine.dispose()


# --------------------------------------------------------------------------- #
# The setting
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("name", ["preview", "pr_42", "a", "a" * 40, "select"])
def test_plain_schema_names_are_taken(name):
    assert DatabaseSettings(schema_name=name).schema_name == name


@pytest.mark.parametrize("name", [
    "", "Preview", "1preview", "_preview", "a" * 41, "pre-view", "préview", "preview\n",
    'x"; DROP SCHEMA public CASCADE; --', "public", "information_schema", "pg_temp", "pg_preview",
])
def test_other_schema_names_are_refused(name):
    with pytest.raises(ValidationError, match="RAG_DATABASE__SCHEMA_NAME must be"):
        DatabaseSettings(schema_name=name)


def test_the_schema_name_is_read_from_the_environment(monkeypatch):
    monkeypatch.setenv("RAG_DATABASE__SCHEMA_NAME", "pr_7")
    assert Settings().database.schema_name == "pr_7"
    monkeypatch.delenv("RAG_DATABASE__SCHEMA_NAME")
    assert Settings().database.schema_name is None


@pytest.mark.parametrize("vercel_env, explicit, expected", [
    ("preview", None, "preview"),
    ("preview", "RAG_DATABASE__SCHEMA_NAME", "pr_7"),  # a real variable still wins
    ("preview", "VFR_DATABASE__SCHEMA_NAME", "pr_7"),  # under its old name too
    ("development", None, "preview"),  # `vercel dev`, which is handed the live DATABASE_URL too
    ("production", None, None),
    (None, None, None),
])
def test_only_a_vercel_preview_gets_a_schema_of_its_own(tmp_path, vercel_env, explicit, expected):
    env = {k: v for k, v in os.environ.items() if k != "VERCEL_ENV" and not k.endswith("_DATABASE__SCHEMA_NAME")}
    env["RAG_AUTH__JWT_SECRET"] = secrets.token_urlsafe(48)
    env["DATABASE_URL"] = f"sqlite:///{tmp_path}/app.db"
    if vercel_env:
        env["VERCEL_ENV"] = vercel_env
    if explicit:
        env[explicit] = "pr_7"
    code = (
        "import src.api.hosted\n"
        "from src.config import get_settings\n"
        "print(get_settings().database.schema_name)"
    )
    done = subprocess.run([sys.executable, "-c", code], check=True, cwd=PROJECT_ROOT, env=env, capture_output=True, text=True)
    assert done.stdout.strip() == str(expected)


# --------------------------------------------------------------------------- #
# The engine
# --------------------------------------------------------------------------- #


def _start_as_another_instance():
    """Run start-up on a thread of its own. Returns the thread and what start-up raised, if anything."""
    outcome: dict = {}

    def start() -> None:
        try:
            init_db()
        except Exception as exc:  # the test reports it
            outcome["error"] = exc

    thread = threading.Thread(target=start, daemon=True)
    thread.start()
    return thread, outcome


def _until_waiting(engine, statement: str, seconds: float = 30.0) -> None:
    """Return once another session's ``statement`` is waiting on a lock."""
    deadline = time.monotonic() + seconds
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as watch:
        while time.monotonic() < deadline:
            waiting = watch.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() "
                    "AND wait_event_type = 'Lock' AND query ILIKE :statement"
                ),
                {"statement": f"%{statement}%"},
            )
            if waiting:
                return
            time.sleep(0.02)
    pytest.fail(f"no session ever waited on {statement!r}")


@needs_postgres
@pytest.mark.parametrize("schema", [None, "preview"])
def test_two_instances_starting_at_once_both_end_with_every_table(database_url, use, schema, caplog):
    """The live site logged this on the deploy that added ``ended_sessions``: two
    instances started in the same millisecond, both found the table missing, and
    Postgres refused the second CREATE TABLE once the first was committed. The
    first start of a preview does the same over its schema."""
    use(database_url, schema)
    first = create_engine(database_url)  # the instance that gets there first
    try:
        if not schema:
            init_db()  # the tables of the release before: all but these three
            with first.begin() as setup:
                for name in ("ended_sessions", "session_cutoffs", "rate_limits"):
                    setup.execute(text(f"DROP TABLE {name}"))
        with first.connect() as conn:
            if schema:
                conn.execute(text(f"CREATE SCHEMA {schema}"))
            else:
                Base.metadata.tables["ended_sessions"].create(conn)
            # Made, not yet committed: the second instance cannot see it, and makes it too.
            with caplog.at_level("INFO"):
                second, outcome = _start_as_another_instance()
                _until_waiting(first, "CREATE SCHEMA" if schema else "CREATE TABLE ended_sessions")
                conn.commit()
                second.join(30)
        assert not second.is_alive()
        assert "error" not in outcome, repr(outcome.get("error"))
        assert caplog.text.count("looking again") == 1
        assert set(inspect(get_engine()).get_table_names(schema=schema)) == TABLES
    finally:
        first.dispose()


def test_sqlite_refuses_a_schema_name(use, tmp_path):
    use(f"sqlite:///{tmp_path}/app.db", "preview")
    for start in (get_engine, init_db):
        with pytest.raises(RuntimeError, match="RAG_DATABASE__SCHEMA_NAME needs Postgres"):
            start()
    assert not (tmp_path / "app.db").exists()


def test_without_a_schema_name_nothing_is_translated(use, tmp_path):
    use(f"sqlite:///{tmp_path}/app.db")
    assert "schema_translate_map" not in get_engine().get_execution_options()
    assert qualified_name(Upload) == "uploads"


def test_hand_written_sql_names_the_table_in_its_schema(use):
    # Building a Postgres engine does not connect, so no database is needed here.
    url = "postgresql+psycopg2://nobody@127.0.0.1:9/none"
    use(url)
    assert qualified_name(Upload) == "uploads"
    use(url, "preview")
    assert get_engine().get_execution_options()["schema_translate_map"] == {None: "preview"}
    assert qualified_name(Upload) == "preview.uploads"
    use(url, "select")  # a reserved word is quoted
    assert qualified_name(Upload) == '"select".uploads'


def test_health_says_whether_this_is_a_preview(use):
    # Unreachable on purpose: the answer comes from the settings, not the database.
    url = "postgresql+psycopg2://nobody@127.0.0.1:9/none"
    for schema, preview in ((None, False), ("preview", True)):
        use(url, schema)
        with TestClient(create_app(init_pipeline=False)) as client:
            r = client.get("/health")
        assert r.status_code == 200 and r.json()["preview"] is preview


# --------------------------------------------------------------------------- #
# Against a real Postgres
# --------------------------------------------------------------------------- #


@needs_postgres
def test_without_a_schema_name_tables_land_in_public_as_before(use, database_url):
    use(database_url)
    with TestClient(create_app(init_pipeline=False)) as client:
        _signup(client, "live@example.com")
    assert _tables(database_url, "public") == TABLES
    assert _count(database_url, "public.users") == 1
    engine = create_engine(database_url)
    try:
        assert [s for s in inspect(engine).get_schema_names() if s != "information_schema"] == ["public"]
    finally:
        engine.dispose()


@needs_postgres
def test_a_hand_written_lock_takes_the_preview_table_not_the_live_one(use, database_url):
    use(database_url)
    init_db()  # the live tables, in public
    use(database_url, "preview")
    init_db()
    with session_scope() as db:
        db.execute(text(f"LOCK TABLE {qualified_name(Upload)} IN SHARE ROW EXCLUSIVE MODE"))
        locked = db.execute(text(
            "SELECT relation::regclass::text FROM pg_locks WHERE pid = pg_backend_pid() AND mode = 'ShareRowExclusiveLock'"
        )).scalars().all()
    assert locked == ["preview.uploads"]


@needs_postgres
@needs_models
def test_everything_a_preview_stores_stays_in_its_schema(hosted, database_url, monkeypatch):
    sent: dict = {}
    monkeypatch.setattr("src.api.routes.auth.send_password_reset", lambda email, token: sent.update({email: token}))
    data = (PENGUINS + " " + CAMELS).encode()
    parts = [data[i:i + PART] for i in range(0, len(data), PART)]

    with hosted(database_url, "preview") as client:
        admin = _signup(client, "admin@example.com")
        member = _signup(client, "ann@example.com")
        assert _login(client, "ann@example.com", "password1").status_code == 200
        assert client.get(f"{API}/auth/me", headers=member).status_code == 200
        assert client.get(f"{API}/auth/me/stats", headers=member).status_code == 200
        assert client.post(f"{API}/auth/me/stats/reset", headers=member).status_code == 200
        assert client.post(f"{API}/auth/reset/request", json={"email": "ann@example.com"}).status_code == 200
        reset = client.post(f"{API}/auth/reset/confirm", json={"token": sent["ann@example.com"], "password": "password2"})
        assert reset.status_code == 200, reset.text
        member = {"Authorization": f"Bearer {reset.json()['access_token']}"}

        # Text, a file, a file in parts, and an upload given up half way.
        _add_text(client, member, "Otters use stones as tools.", "Otters")
        r = client.post(f"{API}/ingest/files", headers=member, files={"files": ("Tea.txt", b"Green tea is steamed.")}, data={"reset": "false"})
        assert r.status_code == 200, r.text
        started = client.post(UP, headers=member, json={"filename": "Animals.txt", "size": len(data)})
        assert started.status_code == 201, started.text
        for n, part in enumerate(parts):
            sent_part = client.put(f"{UP}/{started.json()['upload_id']}/parts/{n}", headers={**member, "Content-Type": "application/octet-stream"}, content=part)
            assert sent_part.status_code == 200, sent_part.text
        assert client.post(f"{UP}/{started.json()['upload_id']}/finish", headers=member, json={}).status_code == 200
        dropped = client.post(UP, headers=member, json={"filename": "Half.txt", "size": len(data)}).json()["upload_id"]
        client.put(f"{UP}/{dropped}/parts/0", headers={**member, "Content-Type": "application/octet-stream"}, content=parts[0])
        assert client.delete(f"{UP}/{dropped}", headers=member).status_code == 200

        # A runtime setting and a provider key: the admin's, kept in the database.
        assert client.patch(f"{API}/config/runtime/live", headers=admin, json={"retrieval_rrf_k": 42}).status_code == 200
        key = "gsk-" + secrets.token_hex(8)
        assert client.put(f"{API}/models/online/groq/key", headers=admin, json={"api_key": key}).status_code == 200
        assert client.post(f"{API}/models/select", headers=admin, json={"provider": "groq", "model": "llama"}).status_code == 200

        assert PENGUINS in " ".join(_search(client, member, "penguins antarctica"))
        files = _files(client, member)
        assert set(files) == {"Otters", "Tea.txt", "Animals.txt"}
        assert client.delete(f"{API}/documents/{files['Tea.txt']}", headers=member).status_code == 200
        stored = {table: _count(database_url, f"preview.{table}") for table in ("users", "user_stats", "chunks", "app_state")}
        assert client.delete(f"{API}/index?confirm=true", headers=admin).status_code == 200

    assert _relations(database_url, "public") == []
    assert _tables(database_url, "preview") == TABLES
    assert stored["users"] == 2 and stored["user_stats"] == 2 and stored["chunks"] > 0 and stored["app_state"] >= 3


@needs_postgres
@needs_models
def test_the_live_site_and_a_preview_do_not_see_each_others_accounts_or_files(hosted, database_url):
    with hosted(database_url, None) as live:
        mine = _signup(live, "same@example.com", "live-pass-1")
        _add_text(live, mine, PENGUINS, "Live file")

    with hosted(database_url, "preview") as preview:
        assert _login(preview, "same@example.com", "live-pass-1").status_code == 401
        assert preview.get(f"{API}/auth/me", headers=mine).status_code == 401
        theirs = _signup(preview, "same@example.com", "preview-pass-1")  # the address is free here
        assert _files(preview, theirs) == {}
        assert _search(preview, theirs, "penguins") == []
        _add_text(preview, theirs, CAMELS, "Preview file")

    with hosted(database_url, None) as live:
        assert _login(live, "same@example.com", "preview-pass-1").status_code == 401
        mine = {"Authorization": f"Bearer {_login(live, 'same@example.com', 'live-pass-1').json()['access_token']}"}
        assert set(_files(live, mine)) == {"Live file"}
        assert CAMELS not in _search(live, mine, "camels deserts")

    assert _count(database_url, "public.users") == _count(database_url, "preview.users") == 1


def test_the_app_will_not_start_with_a_schema_name_on_sqlite(use, tmp_path):
    use(f"sqlite:///{tmp_path}/app.db", "preview")
    with pytest.raises(RuntimeError, match="RAG_DATABASE__SCHEMA_NAME needs Postgres"):
        with TestClient(create_app(init_pipeline=False)):
            pass
