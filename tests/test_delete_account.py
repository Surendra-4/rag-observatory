"""Deleting your own account: what it takes, what goes with it, and what stays.

Nothing of the account may be left where nobody can see or delete it, also when
a file of theirs is being added at that very moment, here or on another instance.

Hosted storage unless a test says otherwise; Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import shutil
import tempfile
import threading
import time
from typing import Callable, Dict, Iterator, List, Optional

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, inspect, select
from sqlalchemy.exc import OperationalError

import src.api.routes.account as account_routes
import src.api.routes.ingest as ingest_routes
import src.api.routes.uploads as upload_routes
import src.db.session as session
from src.api.app import create_app
from src.auth import service
from src.cache.keys import CacheKeys
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.models import (
    Base,
    Chunk,
    EndedSession,
    SavedConversation,
    SessionCutoff,
    Upload,
    UploadPart,
    User,
    UserStats,
)
from src.db.session import get_engine, reset_engine, session_scope
from src.indexing import IndexProfile
from src.indexing.manager import Forgotten
from src.observability import get_metrics, reset_metrics
from src.providers import reset_secret_store
from src.rag_pipeline import RAGPipeline

pytestmark = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(),
    reason="run scripts/fetch_models.py first",
)

on_sqlite_only = pytest.mark.skipif(bool(os.environ.get("RAG_TEST_DATABASE_URL")), reason="about SQLite")

API = "/api/v1"
# What everyone here signs up with, and what they type when it is wrong.
MINE = "-".join(["made", "up", "word"])
WRONG = "-".join(["some", "other", "word"])
QUINCE = "Ann sold forty jars of quince marmalade to the lighthouse keeper."
ZEPPELIN = "Ann flew a zeppelin over the harbour on Tuesday."
CAMELS = "Bob keeps two camels behind the bakery."
OPENING = "The office opens at nine and closes at five."

Headers = Dict[str, str]
Start = Callable[..., TestClient]


@pytest.fixture
def start(tmp_path, monkeypatch, database_url) -> Iterator[Start]:
    """Start a server people sign in to. Hosted ones share one database, like
    instances of one site; a ``local`` one keeps files on disk and runs jobs."""
    clients: List[TestClient] = []

    def _start(storage: str = "database", **env: str) -> TestClient:
        for name, value in {
            "DATABASE_URL": database_url,
            "RAG_STORAGE": storage,
            "RAG_EMBEDDER__ENGINE": "onnx",
            "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"),
            **env,
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_secret_store()
        client = TestClient(create_app())
        client.__enter__()
        clients.append(client)
        return client

    reset_engine()
    reset_metrics()
    yield _start
    for client in clients:
        client.__exit__(None, None, None)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _signup(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": MINE})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _login(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/login", json={"email": f"{name}@example.com", "password": MINE})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _people(client: TestClient) -> List[Headers]:
    """The admin (the first account) and two members."""
    return [_signup(client, name) for name in ("admin", "ann", "bob")]


def _me(client: TestClient, who: Headers):
    return client.get(f"{API}/auth/me", headers=who)


def _id(client: TestClient, who: Headers) -> str:
    return _me(client, who).json()["user"]["id"]


def _add(client: TestClient, who: Headers, text: str, **more):
    return client.post(f"{API}/ingest/text", headers=who, json={"documents": [text], "reset": False, **more})


def _found(client: TestClient, who: Headers, query: str) -> List[str]:
    r = client.post(f"{API}/search", headers=who, json={"query": query, "k": 5})
    assert r.status_code == 200, r.text
    return [hit["text"] for hit in r.json()["results"]]


def _delete(client: TestClient, who: Headers, **proof: Optional[str]):
    return client.post(f"{API}/auth/delete", headers=who, json=proof or {"password": MINE})


def _stored(client: TestClient) -> List[str]:
    """Every passage the server holds, read back from where it is kept."""
    pipeline: RAGPipeline = client.app.state.pipeline  # type: ignore[attr-defined]
    return sorted(r["text"] for r in pipeline._open_default_store().records())


def _rows_of(user_id: str) -> Dict[str, int]:
    """How many rows each table holds for ``user_id``, and how many parts of files wait in all."""
    owned = {"users": User.id, "user_stats": UserStats.user_id, "ended_sessions": EndedSession.user_id,
             "session_cutoffs": SessionCutoff.user_id, "uploads": Upload.user_id, "conversations": SavedConversation.user_id}
    with session_scope() as db:
        rows = {name: db.scalar(select(func.count()).where(column == user_id)) or 0 for name, column in owned.items()}
        rows["upload_parts"] = db.scalar(select(func.count()).select_from(UploadPart)) or 0
    return rows


def _leave_something_in_every_table(client: TestClient, who: Headers, name: str) -> Headers:
    """A signed-out session, a "sign out everywhere" mark, a conversation and a
    file sent half way. Returns the sign-in that replaces ``who``."""
    client.post(f"{API}/auth/logout", headers=_login(client, name))
    client.post(f"{API}/auth/sessions/end-all", headers=who)
    who = _login(client, name)
    turn = {"id": "t1", "question": "Quince?", "mode": "answer", "answer": "Forty.", "state": "done", "sources": []}
    talk = {"changed": [{"id": "c1", "at": 1, "turns": [turn]}]}
    assert client.post(f"{API}/conversations/sync", headers=who, json=talk).status_code == 200
    r = client.post(f"{API}/ingest/uploads", headers=who, json={"filename": "Quince ledger.txt", "size": 3})
    assert r.status_code == 201, r.text
    part = client.put(f"{API}/ingest/uploads/{r.json()['upload_id']}/parts/0", headers=who, content=b"abc")
    assert part.status_code == 200, part.text
    return who


# --------------------------------------------------------------------------- #
# What goes, and what stays
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("storage", ["database", "local"])
def test_the_account_goes_with_everything_kept_for_it(start, storage, caplog):
    client = start(storage)
    admin, ann, bob = _people(client)
    assert _add(client, ann, QUINCE).status_code == 200
    assert _add(client, bob, CAMELS).status_code == 200
    # Stored without an owner, before files had any: the admin's, and it goes with nobody's account.
    client.app.state.pipeline.ingest_documents([OPENING])  # type: ignore[attr-defined]
    ann = _leave_something_in_every_table(client, ann, "ann")
    elsewhere = _login(client, "ann")
    ann_id = _id(client, ann)
    assert _rows_of(ann_id) == dict.fromkeys(
        ("users", "user_stats", "ended_sessions", "session_cutoffs", "uploads", "upload_parts", "conversations"), 1)

    with caplog.at_level(logging.DEBUG):
        r = _delete(client, ann)
    assert (r.status_code, r.json()["message"]) == (200, "Your account was deleted.")

    assert set(_rows_of(ann_id).values()) == {0}
    assert _stored(client) == sorted([CAMELS, OPENING])
    # The log says which account, by its id, and never whose.
    assert f"Deleted account {ann_id} and its 1 passages" in caplog.text
    assert "ann@example.com" not in caplog.text and "quince" not in caplog.text.lower()

    # Nobody gets in with it any more, on any device.
    assert _me(client, ann).status_code == 401 and _me(client, elsewhere).status_code == 401
    assert client.post(f"{API}/auth/login", json={"email": "ann@example.com", "password": MINE}).status_code == 401

    # Everyone else keeps theirs.
    assert _found(client, bob, "camels") == [CAMELS] and _found(client, admin, "office opens") == [OPENING]
    assert _me(client, admin).json()["user"]["is_admin"] is True

    # The address can sign up again, as somebody new with nothing.
    again = _signup(client, "ann")
    assert _id(client, again) != ann_id
    assert _found(client, again, "quince marmalade") == []
    assert _add(client, again, ZEPPELIN).status_code == 200  # and the search does find: all that is theirs now, and that alone
    assert _found(client, again, "quince marmalade") == [ZEPPELIN]

    if storage == "local":  # nor does a restart bring it back
        assert _stored(start(storage)) == sorted([CAMELS, OPENING, ZEPPELIN])


def test_what_the_server_remembers_of_them_goes_too(start):
    client = start("local", RAG_CACHE__BACKEND="memory")
    _, ann, bob = _people(client)
    _add(client, ann, QUINCE)
    _add(client, bob, CAMELS)
    for who, query in ((ann, "quince marmalade"), (bob, "camels")):
        _found(client, who, query)
    ann_id, bob_id = _id(client, ann), _id(client, bob)
    cache = client.app.state.pipeline.cache._backend._store

    def cached(account: str) -> int:
        return sum(key.startswith(CacheKeys.of_account(account)) for key in cache)

    def searched() -> set:
        return {search.owner for search in get_metrics().recent_traces.snapshot()}

    assert cached(ann_id) and cached(bob_id) and searched() == {ann_id, bob_id}
    kept = cached(bob_id)
    assert _delete(client, ann).status_code == 200
    assert (cached(ann_id), cached(bob_id)) == (0, kept)
    assert searched() == {bob_id}


def test_named_indexes_go_before_the_passages_and_are_looked_at_again_after(start, monkeypatch):
    """Before, so that a server stopping half way leaves no index holding text
    that nothing says is hers. After, because one may have been built meanwhile."""
    client = start("local")
    _, ann, bob = _people(client)
    _add(client, ann, QUINCE)
    _add(client, bob, CAMELS)
    [doc] = client.get(f"{API}/documents", headers=ann).json()["documents"]
    told: List[tuple] = []

    def forget(ids):
        told.append((set(ids), QUINCE in _stored(client)))
        return Forgotten()

    monkeypatch.setattr(client.app.state.index_manager, "forget_documents", forget)
    assert _delete(client, ann).status_code == 200
    assert told == [({doc["doc_id"]}, True), ({doc["doc_id"]}, False)]


def test_a_search_under_way_keeps_nothing_when_it_ends(start, monkeypatch):
    client = start("local", RAG_CACHE__BACKEND="memory")
    _, ann, bob = _people(client)
    _add(client, ann, QUINCE)
    _add(client, bob, CAMELS)
    _found(client, bob, "camels")
    ann_id, pipeline = _id(client, ann), client.app.state.pipeline
    encode, deleted = pipeline.embedder._inner.encode, []

    def searching(texts, **how):
        if not deleted:
            deleted.append(_delete(client, ann).status_code)
        return encode(texts, **how)

    monkeypatch.setattr(pipeline.embedder._inner, "encode", searching)
    client.post(f"{API}/search", headers=ann, json={"query": "quince marmalade", "k": 3})
    assert deleted == [200]
    kept = list(pipeline.cache._backend._store)
    assert kept and not any(key.startswith(CacheKeys.of_account(ann_id)) for key in kept)
    assert ann_id not in {search.owner for search in get_metrics().recent_traces.snapshot()}


# --------------------------------------------------------------------------- #
# What it takes
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("proof, status, code", [
    ({"password": WRONG}, 401, "invalid_credentials"),
    ({"password": ""}, 422, "password_needed"),
    ({"email": "ann@example.com"}, 422, "password_needed"),  # knowing the address is not enough
    ({"password": None, "email": None}, 422, "password_needed"),
    ({"password": MINE * 20}, 422, "validation_error"),
])
def test_an_account_with_a_password_needs_it(start, proof, status, code):
    client = start()
    _, ann, _ = _people(client)
    _add(client, ann, QUINCE)
    r = _delete(client, ann, **proof)
    assert (r.status_code, r.json()["code"]) == (status, code)
    assert _me(client, ann).status_code == 200
    assert _found(client, ann, "quince marmalade") == [QUINCE]


def _with_github(email: str = "Gil@Example.com") -> Headers:
    with session_scope() as db:
        user = service.upsert_oauth_user(db, email=email, provider="github", name="Gil", avatar_url=None)
        return {"Authorization": f"Bearer {service.issue_token(user)}"}


def test_an_account_without_a_password_needs_its_address_typed(start):
    client = start()
    _signup(client, "admin")
    gil = _with_github()
    for proof in ({}, {"email": ""}, {"email": "admin@example.com"}, {"email": "gil"}, {"password": MINE}):
        r = client.post(f"{API}/auth/delete", headers=gil, json=proof)
        assert (r.status_code, r.json()["code"]) == (422, "wrong_email"), proof
    assert _me(client, gil).status_code == 200
    assert _delete(client, gil, email=" GIL@example.com ").status_code == 200
    assert _me(client, gil).status_code == 401


def test_nobody_else_can_ask(start):
    client = start()
    _people(client)
    assert client.post(f"{API}/auth/delete", json={"password": MINE}).status_code == 401
    assert _delete(client, {"Authorization": "Bearer not.a.jwt"}).status_code == 401


def test_tries_count_as_guesses_at_the_password(start):
    """Together with those of changing it, so that asking here gives no extra ones."""
    client = start(**{"RAG_LIMITS__PASSWORD_CHANGE": json.dumps([3, 900])})
    _, ann, _ = _people(client)
    change = {"current_password": WRONG, "new_password": MINE}
    assert client.post(f"{API}/auth/password", headers=ann, json=change).status_code == 401
    assert _delete(client, ann, password=WRONG).status_code == 401
    assert _delete(client, ann, password=WRONG).status_code == 401
    r = _delete(client, ann)
    assert (r.status_code, r.json()["code"]) == (429, "too_many_requests")
    assert r.json()["message"].startswith("Too many attempts to delete this account. Try again in ")
    assert _me(client, ann).status_code == 200


# --------------------------------------------------------------------------- #
# The admin
# --------------------------------------------------------------------------- #


def test_the_first_account_stays_because_the_next_would_become_the_admin(start):
    client = start()
    admin, ann, _ = _people(client)
    assert [_me(client, who).json()["user"]["can_delete"] for who in (admin, ann)] == [False, True]
    r = _delete(client, admin)
    assert (r.status_code, r.json()["code"]) == (403, "forbidden")
    assert _me(client, admin).json()["user"]["is_admin"] is True


def test_a_named_admin_stays_and_the_first_account_may_go(start):
    client = start(RAG_AUTH__ADMIN_EMAILS="bob@example.com")
    first, ann, bob = _people(client)
    assert [_me(client, who).json()["user"]["can_delete"] for who in (first, ann, bob)] == [True, True, False]
    assert _delete(client, bob).status_code == 403
    assert _delete(client, first).status_code == 200
    assert [_me(client, who).json()["user"]["is_admin"] for who in (ann, bob)] == [False, True]


def test_on_a_server_without_sign_in_any_account_may_go(start):
    client = start(RAG_AUTH__REQUIRED="false")
    first = _signup(client, "first")
    user = _me(client, first).json()["user"]
    assert (user["is_admin"], user["can_delete"]) == (True, True)
    _add(client, first, QUINCE)
    _add(client, {}, OPENING)  # added without signing in, so nobody's
    assert _delete(client, first).status_code == 200
    assert _stored(client) == [OPENING]


# --------------------------------------------------------------------------- #
# Files on their way in while the account goes
# --------------------------------------------------------------------------- #


def test_a_file_being_read_on_another_instance_is_not_kept(start, monkeypatch):
    here, there = start(), start()
    _, ann, bob = _people(here)
    _add(here, bob, CAMELS)
    ann_id = _id(here, ann)
    embedder = there.app.state.pipeline.embedder
    encode, deleted = embedder.encode, []

    def reading(texts, **how):  # the account goes while the file is being read
        if not deleted:
            deleted.append(_delete(here, ann).status_code)
        return encode(texts, **how)

    monkeypatch.setattr(embedder, "encode", reading)
    assert _add(there, ann, QUINCE).status_code == 401
    assert deleted == [200]
    assert _stored(here) == [CAMELS] and _rows_of(ann_id)["users"] == 0
    for client in (here, there):
        assert _found(client, bob, "quince marmalade") == [CAMELS]


def test_a_file_stored_before_an_error_is_not_kept_either(start, monkeypatch):
    """The other instance has written the file when its database connection
    fails, so its request ends in an error with the file in place."""
    here, there = start(), start()
    _, ann, bob = _people(here)
    _add(here, bob, CAMELS)
    _found(there, bob, "camels")  # up to date, so that what fails below is its own write
    pipeline = there.app.state.pipeline
    deleted = _meanwhile(monkeypatch, pipeline.embedder, "encode", lambda: _delete(here, ann).status_code)
    adopt, failed = pipeline._adopt, []

    def fails_once(store):
        if not failed:
            failed.append(QUINCE in store.documents)
            raise OperationalError("SELECT", {}, Exception("connection lost"))
        return adopt(store)

    monkeypatch.setattr(pipeline, "_adopt", fails_once)
    assert _add(there, ann, QUINCE).status_code == 401
    assert deleted == [200] and failed == [True]
    assert _stored(here) == [CAMELS]


def test_a_file_stored_just_before_the_account_goes_is_not_kept(start, monkeypatch):
    """Another instance stores a file after the files were deleted and before
    the account is, so it finds the account still there and leaves the file."""
    here, there = start(), start()
    _, ann, bob = _people(here)
    _add(here, bob, CAMELS)
    _add(here, ann, QUINCE)
    delete_rows, added, tries = service.delete_account, [], []

    def rows_after_one_more_file(db, user_id):
        tries.append(user_id)
        if len(tries) == 2:  # the first is taken back, before the files go
            added.append(_add(there, ann, ZEPPELIN).status_code)
        delete_rows(db, user_id)

    monkeypatch.setattr(service, "delete_account", rows_after_one_more_file)
    assert _delete(here, ann).status_code == 200
    assert added == [200]
    assert _stored(here) == [CAMELS]
    for client in (here, there):
        assert _found(client, bob, "zeppelin") == [CAMELS]


def test_a_file_waiting_its_turn_is_never_added(start, monkeypatch):
    client = start("local")
    _, ann, _ = _people(client)
    registry, go = client.app.state.job_registry, threading.Event()
    folders: List[str] = []
    make = tempfile.mkdtemp

    def noted(*args, **how) -> str:
        folders.append(make(*args, **how))
        return folders[-1]

    monkeypatch.setattr(tempfile, "mkdtemp", noted)
    read: List[object] = []
    monkeypatch.setattr(client.app.state.pipeline, "ingest_files", lambda *args, **how: read.append(args))
    # Something ahead in the queue that does not hold the lock.
    ahead = registry.submit("ingest_files", lambda ctx: go.wait(30), private={}, queue="ingest_files")
    try:
        r = client.post(
            f"{API}/ingest/files", headers=ann, files=[("files", ("Quince.txt", QUINCE.encode()))],
            data={"reset": "false", "background": "true"},
        )
        assert r.status_code == 202, r.text
        job = registry.get(r.json()["job"]["job_id"])
        [folder] = folders
        assert [name for _, _, names in os.walk(folder) for name in names] == ["Quince.txt"]

        assert _delete(client, ann).status_code == 200
        assert registry.get(job.id) is None and registry.get(ahead.id) is ahead  # its name is not kept on a list
        assert not os.path.exists(folder)  # nor the file until its turn comes: the server may stop first
    finally:
        go.set()
    deadline = time.time() + 20
    while not job.status.is_terminal:
        assert time.time() < deadline, "the job never ended"
        time.sleep(0.01)
    assert job.status.value == "failed"
    assert read == [] and _stored(client) == []  # not even read, let alone stored


def _meanwhile(monkeypatch, where, name: str, deletes: Callable[[], int]) -> List[int]:
    """Have the account deleted just before ``where.name`` runs for the first
    time: a request already past its sign-in check goes on afterwards."""
    real, deleted = getattr(where, name), []

    def after_the_account_went(*args, **how):
        if not deleted:
            deleted.append(0)  # not again from within
            deleted[0] = deletes()
        return real(*args, **how)

    monkeypatch.setattr(where, name, after_the_account_went)
    return deleted


def test_a_job_handed_over_too_late_is_not_kept(start, monkeypatch):
    client = start("local")
    _, ann, _ = _people(client)
    deleted = _meanwhile(monkeypatch, ingest_routes, "start_ingest_job", lambda: _delete(client, ann).status_code)
    r = client.post(
        f"{API}/ingest/files", headers=ann, files=[("files", ("Quince.txt", QUINCE.encode()))],
        data={"reset": "false", "background": "true"},
    )
    assert deleted == [200] and (r.status_code, r.json()["code"]) == (401, "unauthorized")
    assert client.app.state.job_registry.list_jobs() == []


def test_a_large_file_announced_too_late_is_not_kept(start, monkeypatch):
    client = start()
    _, ann, _ = _people(client)
    deleted = _meanwhile(monkeypatch, upload_routes, "upload_limit", lambda: _delete(client, ann).status_code)
    r = client.post(f"{API}/ingest/uploads", headers=ann, json={"filename": "Quince ledger.pdf", "size": 9})
    assert deleted == [200] and (r.status_code, r.json()["code"]) == (401, "unauthorized")
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(Upload)) == 0


def test_a_part_stored_too_late_is_not_kept(start, monkeypatch):
    """Once the upload is found it is locked until its part is stored, and the deletion waits."""
    client = start()
    _, ann, _ = _people(client)
    upload = client.post(f"{API}/ingest/uploads", headers=ann, json={"filename": "Quince.txt", "size": 3}).json()["upload_id"]
    find, deleted = upload_routes._mine, []

    def deleted_and_then_looked_for(*args, **how):
        if not deleted:
            deleted.append(_delete(client, ann).status_code)
        return find(*args, **how)

    monkeypatch.setattr(upload_routes, "_mine", deleted_and_then_looked_for)
    assert client.put(f"{API}/ingest/uploads/{upload}/parts/0", headers=ann, content=b"abc").status_code == 404
    assert deleted == [200]
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(UploadPart)) == 0


@pytest.mark.parametrize("marked", [False, True])
@pytest.mark.parametrize("path, body, step", [
    ("sessions/end-all", None, "end_every_session"),
    ("password", {"current_password": MINE, "new_password": WRONG}, "change_password"),
])
def test_other_requests_of_theirs_find_the_account_gone(start, monkeypatch, path, body, step, marked):
    client = start()
    _, ann, _ = _people(client)
    if marked:  # signed out everywhere once before, which leaves a row to change
        client.post(f"{API}/auth/sessions/end-all", headers=ann)
        ann = _login(client, "ann")
    ann_id = _id(client, ann)
    deleted = _meanwhile(monkeypatch, service, step, lambda: _delete(client, ann).status_code)
    r = client.post(f"{API}/auth/{path}", headers=ann, json=body)
    assert deleted == [200] and (r.status_code, r.json()["code"]) == (401, "unauthorized")
    assert set(_rows_of(ann_id).values()) == {0}


# --------------------------------------------------------------------------- #
# When it cannot be done
# --------------------------------------------------------------------------- #


def test_a_failure_half_way_leaves_an_account_to_try_again_with(start, monkeypatch):
    client = start()
    _, ann, _ = _people(client)
    _add(client, ann, QUINCE)
    delete, tries = service.delete_account, []

    def fails_in_earnest(db, user_id):
        tries.append(user_id)
        return delete(db, user_id) if len(tries) == 1 else 1 / 0  # the first is taken back: see the route

    with monkeypatch.context() as broken:
        broken.setattr(service, "delete_account", fails_in_earnest)
        r = _delete(client, ann)
    assert (r.status_code, r.json()["code"]) == (503, "service_unavailable")
    assert r.json()["message"].startswith("Your account could not be deleted just now, though some of its files may be gone.")
    assert _me(client, ann).status_code == 200 and _stored(client) == []
    assert _delete(client, ann).status_code == 200
    assert _me(client, ann).status_code == 401 and _stored(client) == []


# What this release adds to the database of the one before it.
NEW_TABLES = ("usage_days", "usage_events", "usage_off", "usage_public_reads")


def _without_the_new_tables() -> None:
    """The database as the release before left it."""
    Base.metadata.drop_all(get_engine(), tables=[Base.metadata.tables[name] for name in NEW_TABLES])


def _away(monkeypatch, tries: int) -> List[float]:
    """The database is away the next ``tries`` times that the tables are to be made. Returns when that was tried."""
    real, tried = session.init_db, []

    def init_db() -> None:
        tried.append(time.monotonic())
        if len(tried) <= tries:
            raise OperationalError("SELECT", {}, Exception("connection refused"))
        real()

    monkeypatch.setattr(session, "init_db", init_db)
    return tried


@pytest.mark.parametrize("storage", ["database", "local"])
def test_a_start_without_the_database_is_made_up_for_as_soon_as_it_is_needed(start, monkeypatch, storage):
    """The instance had no table for the usage of the site for as long as it lived: her account
    could not be deleted, after its files had been, and three pages answered with an error."""
    client = start(storage)
    admin, ann, _ = _people(client)
    _add(client, ann, QUINCE)
    _without_the_new_tables()
    tried = _away(monkeypatch, tries=1)
    client = start(storage)
    # With the files in the database too, the start itself needs it once more.
    there = set(inspect(get_engine()).get_table_names()) & set(NEW_TABLES)
    assert there == (set(NEW_TABLES) if storage == "database" else set())

    assert client.get(f"{API}/account/usage", headers=ann).json() == {"counted": True}
    assert client.put(f"{API}/account/usage", headers=ann, json={"counted": False}).status_code == 200
    assert client.get(f"{API}/dashboard/usage", headers=admin).status_code == 200
    assert _delete(client, ann).status_code == 200
    assert _stored(client) == [] and len(tried) == 2  # once it is done, nobody tries again
    assert set(NEW_TABLES) <= set(inspect(get_engine()).get_table_names())


def test_no_file_goes_while_the_account_cannot(start, monkeypatch):
    client = start()
    _, ann, _ = _people(client)
    _add(client, ann, QUINCE)
    _without_the_new_tables()
    tried = _away(monkeypatch, tries=99)
    client = start()
    for _ in range(2):
        r = _delete(client, ann)
        assert (r.status_code, r.json()["code"]) == (503, "service_unavailable")
        assert r.json()["message"].startswith("Your account could not be deleted just now. Nothing of it is gone.")
    assert _found(client, ann, "quince marmalade") == [QUINCE] and _stored(client) == [QUINCE]
    # At the start, by the first request, and by none of the many that came right after it.
    assert len(tried) == 2 or tried[-1] - tried[1] >= session.PREPARE_EVERY_S


@pytest.mark.parametrize("failures", [2, 99])
def test_a_failure_after_the_account_went_is_tried_again_and_never_told_as_one(start, monkeypatch, caplog, failures):
    """Nobody can ask again then. Files are nearly always gone already; if they
    may not be, the answer says that something may be left, and the log whose, by id."""
    client = start()
    _, ann, _ = _people(client)
    _add(client, ann, QUINCE)
    ann_id, pipeline = _id(client, ann), client.app.state.pipeline
    monkeypatch.setattr(account_routes, "LAST_LOOKS_SECONDS", (0, 0, 0))
    look, looks = pipeline.forget_account, []

    def flaky(account):
        looks.append(account)
        if len(looks) <= failures:
            raise OperationalError("SELECT", {}, Exception("connection lost"))
        return look(account)

    monkeypatch.setattr(pipeline, "forget_account", flaky)
    caplog.clear()
    told = _delete(client, ann)
    assert (told.status_code, told.json()["not_cleaned"]) == (200, int(failures == 99))
    assert looks == [ann_id] * 3 and _stored(client) == [] and _rows_of(ann_id)["users"] == 0
    warned = f"Files stored for account {ann_id} while it was being deleted may be left (OperationalError)"
    assert (warned in caplog.text) is (failures == 99)


@pytest.mark.parametrize("in_use", [False, True])
def test_text_left_in_a_stored_index_is_told(start, monkeypatch, in_use):
    """The page says that the files were deleted. Where an index with their text
    could not be removed, that alone would not be true."""
    client = start("local")
    _, ann, _ = _people(client)
    _add(client, ann, QUINCE)
    pipeline, manager = client.app.state.pipeline, client.app.state.index_manager
    texts, ids, metadatas = pipeline.iter_chunk_records()
    profile = IndexProfile(name="all", backend="faiss", index_type="flat", embedding_model=pipeline.embedder.model_name)
    manager.create_index(profile, texts, pipeline.get_corpus_embeddings(ids), metadatas, ids)
    if in_use:  # by another program, which keeps its files from being removed
        rmtree = shutil.rmtree
        monkeypatch.setattr(
            shutil, "rmtree", lambda path, *args, **kwargs: None if str(path).endswith("all") else rmtree(path, *args, **kwargs),
        )
    r = _delete(client, ann)
    assert (r.status_code, r.json()["not_cleaned"]) == (200, int(in_use))
    assert manager.index_dir("all").exists() is in_use and _stored(client) == []


@pytest.mark.parametrize("ended", ["signed out everywhere", "password changed"])
def test_a_session_ended_while_it_waits_deletes_nothing(start, ended):
    """Someone who got into the account asks for its end, and its owner throws
    them out before the server gets round to it."""
    client = start()
    _, ann, _ = _people(client)
    _add(client, ann, QUINCE)
    intruder, answers = _login(client, "ann"), []
    with client.app.state.ingest_lock:
        asking = threading.Thread(target=lambda: answers.append(_delete(client, intruder)))
        asking.start()
        time.sleep(1.5)
        if ended == "signed out everywhere":
            assert client.post(f"{API}/auth/sessions/end-all", headers=ann).status_code == 200
            ann = _login(client, "ann")
        else:
            r = client.post(f"{API}/auth/password", headers=ann, json={"current_password": MINE, "new_password": WRONG})
            ann = {"Authorization": f"Bearer {r.json()['access_token']}"}
    asking.join(30)
    assert [(r.status_code, r.json()["code"]) for r in answers] == [(401, "unauthorized")]
    assert _me(client, ann).status_code == 200 and _stored(client) == [QUINCE]


def test_a_busy_server_deletes_nothing_and_says_so(start, monkeypatch):
    client = start()
    _, ann, _ = _people(client)
    _add(client, ann, QUINCE)
    monkeypatch.setattr(account_routes, "BUSY_WAIT_SECONDS", 0)
    with client.app.state.ingest_lock:
        r = _delete(client, ann)
    assert (r.status_code, r.json()["code"]) == (503, "service_unavailable")
    assert "busy adding files" in r.json()["message"]
    assert _me(client, ann).status_code == 200 and _stored(client) == [QUINCE]


def _key(letter: bytes) -> str:
    return base64.urlsafe_b64encode(letter * 32).decode()


def test_nothing_goes_while_the_stored_files_cannot_be_read(start):
    """Encrypted with a key the server no longer has: which passages are hers
    cannot be told, so she is not told that they are gone."""
    encrypted = {"RAG_DATABASE__ENCRYPT_PASSAGES": "true"}
    client = start(RAG_SECRET_KEY=_key(b"a"), **encrypted)
    _, ann, _ = _people(client)
    _add(client, ann, QUINCE)

    client = start(RAG_SECRET_KEY=_key(b"b"), **encrypted)
    assert _delete(client, ann).status_code == 503
    assert _me(client, ann).status_code == 200
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(Chunk)) == 1

    client = start(RAG_SECRET_KEY=_key(b"a"), **encrypted)
    assert _delete(client, ann).status_code == 200
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(Chunk)) == 0


@pytest.mark.parametrize("storage", ["database", "local"])
def test_files_that_are_stored_but_not_served_go_as_well(start, monkeypatch, storage):
    """A library made with another embedding model is kept but not searched."""
    client = start(storage)
    _, ann, bob = _people(client)
    _add(client, ann, QUINCE)
    _add(client, bob, CAMELS)
    monkeypatch.setattr(RAGPipeline, "_vector_problem", lambda self, store, records: "Other model." if records else None)
    client = start(storage)
    pipeline = client.app.state.pipeline
    assert pipeline.library_problem == "Other model." and pipeline.document_count == 0

    assert _delete(client, ann).status_code == 200
    assert _stored(client) == [CAMELS]
    assert pipeline.library_problem == "Other model."  # what is left is still not served
    assert _delete(client, bob).status_code == 200
    assert _stored(client) == [] and pipeline.library_problem is None


def test_asking_twice_at_once_is_answered_twice(start):
    client = start()
    _, ann, _ = _people(client)
    _add(client, ann, QUINCE)
    answers: List[int] = []
    asking = [threading.Thread(target=lambda: answers.append(_delete(client, ann).status_code)) for _ in range(2)]
    with client.app.state.ingest_lock:  # both get past the sign-in check before either goes on
        for thread in asking:
            thread.start()
        time.sleep(1.5)
    for thread in asking:
        thread.join(30)
    assert answers == [200, 200] and _stored(client) == []
