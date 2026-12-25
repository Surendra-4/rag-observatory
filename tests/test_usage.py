"""Counting how the site is used keeps to what the Privacy page says of it.

What may be stored is written out here a second time, column by column and word by
word. A test that fails because something was added to src/usage.py or to its tables
is doing its work: the Privacy page (frontend/src/components/privacy) has to say so
first.

Hosted storage unless a test says otherwise; Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import gc
import json
import logging
import re
import socket
import threading
import time
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Dict, Iterator, List, Optional, Tuple

import anyio
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Date, Integer, String, delete, insert, inspect, literal, select, union_all
from sqlalchemy import event as on

import src.api.app as app_module
import src.auth.oauth as oauth
from src import usage
from src.api import ratelimit
from src.api.app import create_app
from src.api.routes import ask as ask_routes
from src.auth import service
from src.config import PROJECT_ROOT, get_settings, reset_settings_cache
from src.db.models import Base, RateLimit, UsageDay, UsageEvent, UsageOff, UsagePublicReads, User, UserStats
from src.db.session import get_engine, init_db, reset_engine, session_scope
from src.providers import CutShort, reset_secret_store

needs_models = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first",
)

API = "/api/v1"
WORD = "-".join(["made", "up", "word"])  # what everyone here signs in with
NOW = datetime(2026, 12, 24, 14, 37, 52, tzinfo=timezone.utc)
TODAY = NOW.date()
YESTERDAY = TODAY - timedelta(days=1)

Headers = Dict[str, str]
Start = Callable[..., TestClient]


@pytest.fixture
def start(tmp_path, monkeypatch, database_url) -> Iterator[Start]:
    """Start a server people sign in to. All of them share one database."""
    clients: List[TestClient] = []

    def _start(pipeline: bool = False, storage: str = "database", **env: str) -> TestClient:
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
        client = TestClient(create_app(init_pipeline=pipeline), follow_redirects=False)
        client.__enter__()
        clients.append(client)
        return client

    reset_engine()
    monkeypatch.setattr(usage, "_waiting", usage._Waiting())  # what a process remembers of visitors
    monkeypatch.setattr(ratelimit, "_here", {})
    yield _start
    for client in clients:
        client.__exit__(None, None, None)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


@pytest.fixture
def clock(monkeypatch) -> List[datetime]:
    now = [NOW]
    monkeypatch.setattr(usage, "_now", lambda: now[0])
    return now


def _join(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WORD})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _id(name: str) -> str:
    with session_scope() as db:
        return db.scalars(select(User.id).where(User.email == f"{name}@example.com")).one()


def _tell(client: TestClient, who: Optional[Headers], *events: Any, **more: Any) -> None:
    r = client.post(f"{API}/usage", headers=who or {}, json={"events": list(events), **more})
    assert (r.status_code, r.content) == (204, b"")


def _events(name: Optional[str] = None) -> List[Tuple[Any, ...]]:
    """(name, kind, n) of every row, or of one account's, sorted: the rows are in no order."""
    query = select(UsageEvent.name, UsageEvent.kind, UsageEvent.n)
    if name is not None:
        query = query.where(UsageEvent.user_id == _id(name))
    with session_scope() as db:
        return sorted((tuple(row) for row in db.execute(query)), key=repr)


def _reads() -> Dict[str, int]:
    usage.write_out()
    with session_scope() as db:
        return {page: reads for page, reads in db.execute(select(UsagePublicReads.page, UsagePublicReads.reads))}


def _empty() -> None:
    """Forget what was counted so far (that the people here signed in)."""
    with session_scope() as db:
        db.execute(delete(UsageEvent))


def _did(name: str, event: str, *, day: date = YESTERDAY, kind: Optional[str] = None, times: int = 1) -> None:
    """Rows as they would be if ``name`` had done it on ``day``."""
    with session_scope() as db:
        for _ in range(times):
            db.add(UsageEvent(user_id=_id(name), day=day, hour=9, name=event, kind=kind))


def _choose(client: TestClient, who: Headers, counted: bool) -> None:
    r = client.put(f"{API}/account/usage", headers=who, json={"counted": counted})
    assert (r.status_code, r.json()) == (200, {"counted": counted})


def _totals(client: TestClient, who: Headers, days: int = 7) -> Dict[str, Any]:
    r = client.get(f"{API}/dashboard/usage", params={"days": days}, headers=who)
    assert r.status_code == 200, r.text
    return r.json()


def _feature(totals: Dict[str, Any], name: str) -> List[Optional[int]]:
    return next(f["counts"] for f in totals["features"] if f["name"] == name)


@contextmanager
def _statements() -> Iterator[List[str]]:
    """What reaches the database meanwhile, connections taken and commits included."""
    engine, seen = get_engine(), []  # type: ignore[var-annotated]
    listeners = [
        (engine, "before_cursor_execute", lambda conn, cursor, sql, *rest: seen.append(" ".join(sql.split()))),
        (engine.pool, "checkout", lambda *args: seen.append("checkout")),
        (engine, "commit", lambda conn: seen.append("COMMIT")),
    ]
    for target, name, listener in listeners:
        on.listen(target, name, listener)
    try:
        yield seen
    finally:
        for target, name, listener in listeners:
            on.remove(target, name, listener)


# --------------------------------------------------------------------------- #
# What may be stored: every column, name and word
# --------------------------------------------------------------------------- #

INDEXES = {"flat", "ivf", "trees", "imi", "ivfhnsw", "hnsw", "sq", "pq", "opq", "lsh", "ivfpq", "hnswpq", "opqivfpq", "custom"}
PUBLIC = ["home", "learn", "findings", "post", "privacy"]
MAY_BE_STORED = {
    "signed_in": ("server", {"password", "google", "github"}, set()),
    "file_added": ("server", {"pdf", "word", "text", "notes", "csv", "image", "other"}, {"n", "ms"}),
    "file_deleted": ("server", set(), set()),
    "asked": ("server", {"answered", "passages_only", "nothing_to_read", "failed", "stopped", "cut_short"}, {"n", "ms"}),
    "steps_opened": ("page", {"answer", "file"}, set()),
    "cut_tried": ("server", set(), set()),
    "index_built": ("page", INDEXES, {"n", "ms"}),
    "benchmark_run": ("page", set(), {"n"}),
    "stress_run": ("page", set(), {"n"}),
    "question_tried": ("page", INDEXES, set()),
    "page_read": ("page", {*PUBLIC, "ask", "files", "file", "indexes", "settings", "account", "dashboard"}, set()),
    "setting_changed": ("server", {"search", "models"}, set()),
}


def test_the_names_and_words_are_these_and_no_others():
    assert {name: (e.sent_by, set(e.kinds), set(e.numbers)) for name, e in usage.EVENTS.items()} == MAY_BE_STORED
    assert list(usage.PUBLIC_PAGES) == PUBLIC


def test_a_row_has_these_columns_and_no_others(start):
    """The day and the hour, as a date and a number: there is nowhere to put a minute, a text or an address."""
    start()
    columns = {
        table.name: {column.name: type(column.type) for column in table.columns}
        for table in Base.metadata.sorted_tables if table.name.startswith("usage")
    }
    assert columns == {
        "usage_events": {
            "id": String, "user_id": String, "day": Date, "hour": Integer,
            "name": String, "kind": String, "n": Integer, "ms": Integer,
        },
        "usage_days": {"day": Date, "name": String, "number": Integer},  # over all accounts, and none of them named
        "usage_off": {"user_id": String},
        "usage_public_reads": {"day": Date, "page": String, "reads": Integer},
    }
    for table, expected in columns.items():  # and in the database itself
        assert {c["name"] for c in inspect(get_engine()).get_columns(table)} == set(expected)


def test_the_hour_is_kept_and_not_the_minute(start, clock):
    client = start()
    ann = _join(client, "ann")
    _tell(client, ann, {"name": "page_read", "kind": "ask"})
    with session_scope() as db:
        rows = db.execute(select(UsageEvent.day, UsageEvent.hour)).all()
        assert [tuple(row) for row in rows] == [(TODAY, 14)] * 2
        for event in db.scalars(select(UsageEvent)):
            assert re.fullmatch("[0-9a-f]{32}", event.id)  # not a running number, which would tell the order


TEXT = "What does my doctor say about Ann?"


@pytest.mark.parametrize("sent", [
    {"name": "page_read", "kind": TEXT},  # a word that is on no list
    {"name": TEXT},
    {"name": "page_read", "kind": "hnsw"},  # one that is on another event's
    {"name": "page_read"},  # none, where there has to be one
    {"name": "page_read", "kind": ["ask"]},
    {"name": "benchmark_run", "kind": "hnsw"},
    {"name": "page_read", "kind": "ask", "text": TEXT},  # fields that are on none
    {"name": "page_read", "kind": "ask", "url": "/files/doc_1"},
    {"name": "page_read", "kind": "ask", "user_id": "0" * 32},
    {"name": "page_read", "kind": "ask", "hour": 3},
    {"name": "page_read", "kind": "ask", "n": 3},  # numbers the event does not have
    {"name": "benchmark_run", "n": 3, "ms": 12},
    {"name": "benchmark_run", "n": TEXT},  # and what is no whole number, or no sensible one
    {"name": "benchmark_run", "n": "3"},
    {"name": "benchmark_run", "n": 3.5},
    {"name": "benchmark_run", "n": True},
    {"name": "benchmark_run", "n": None},
    {"name": "benchmark_run", "n": -1},
    {"name": "benchmark_run", "n": 10 ** 12},
    {"name": "asked", "kind": "answered"},  # what only the server sees
    {"name": "signed_in", "kind": "password"},
    {"kind": "ask"}, {}, "page_read", None, 7, [], [TEXT],
], ids=lambda sent: json.dumps(sent)[:60])
def test_nothing_else_is_taken_and_the_page_is_not_told(start, caplog, sent):
    client = start()
    ann = _join(client, "ann")
    _empty()
    with caplog.at_level(logging.DEBUG):
        _tell(client, ann, sent, {"name": "benchmark_run", "n": 3})
        _tell(client, None, sent)
    assert _events() == [("benchmark_run", None, 3)]  # what is right beside it is taken
    assert _reads() == {}
    assert "doctor" not in caplog.text


@pytest.mark.parametrize("body", [
    b"", b"[]", b"null", b"not json", b"\xff\xfe", b'{"events": {}}', b'{"events": "page_read"}', b"[" * 5000, b'{"events": [' + b"9" * 5000 + b"]}",
    json.dumps({"events": [{"name": "page_read", "kind": "home"}], "email": "ann@example.com"}).encode(),
    json.dumps({"events": [{"name": "page_read", "kind": "home"}] * 21}).encode(),
    b'{"events": [{"name": "page_read", "kind": "home"}' + b" " * 9000 + b"]}",
], ids=lambda body: body[:30].decode("latin-1"))
def test_a_call_that_is_not_as_it_should_be_is_answered_the_same_and_counts_nothing(start, body):
    client = start()
    ann = _join(client, "ann")
    _empty()
    for who in (ann, {}):
        r = client.post(f"{API}/usage", headers=who, content=body)
        assert (r.status_code, r.content) == (204, b"")
    assert _events() == [] and _reads() == {}


def test_a_page_may_send_twenty_at_once(start):
    client = start()
    ann = _join(client, "ann")
    _empty()
    _tell(client, ann, *[{"name": "index_built", "kind": "opqivfpq", "n": usage.MOST, "ms": usage.MOST}] * 20)
    assert _events() == [("index_built", "opqivfpq", usage.MOST)] * 20


def test_the_server_too_writes_only_what_is_listed(start, caplog):
    start()
    with session_scope() as db:
        db.add(User(id="a" * 32, email="ann@example.com"))
    usage.record("a" * 32, "asked", kind=TEXT)
    usage.record("a" * 32, "asked", kind="answered", question=TEXT)
    usage.record("a" * 32, TEXT)
    assert _events() == []
    assert caplog.text.count("How the site is used could not be counted (ValueError)") == 3 and "doctor" not in caplog.text


# --------------------------------------------------------------------------- #
# What the server counts for itself, and that no text gets in
# --------------------------------------------------------------------------- #

SECRETS = ("quince", "marmalade", "lighthouse", "zeppelin", "harpsichord", "ann@", "203.0.113.77", "wombat")


class _Model:
    """A chat model that says what a test wants."""

    name, model, config = "scripted", "scripted", None

    def __init__(self, *says: Any):
        self.says = says

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, **_):
        for part in self.says:
            if isinstance(part, Exception):
                raise part
            yield part() if callable(part) else part

    def generate(self, prompt, context=None, max_tokens=512, temperature=0.7, **_):
        said = list(self.stream_generate(prompt, context))
        return type(said[-1])("".join(said))  # a CutShort stays one


def _ask(client: TestClient, who: Headers, stream: bool = True, **more: Any):
    asked = {"query": "Who bought the quince marmalade?", "k_docs": 3, "stream": stream, **more}
    return client.post(f"{API}/ask", headers=who, json=asked)


@needs_models
def test_what_a_person_does_is_counted_and_nothing_they_typed_or_are(start, monkeypatch):
    """A walk through the site with words, a name and an address that would stand out."""
    called: List[Any] = []
    connect = socket.socket.connect
    monkeypatch.setattr(socket.socket, "connect", lambda self, to: called.append(to) or connect(self, to))
    client = start(pipeline=True, RAG_API__TRUSTED_PROXIES="1")
    client.headers.update({
        "User-Agent": "Wombat/9.9 (harpsichord)", "X-Forwarded-For": "203.0.113.77", "Referer": "https://zeppelin.example/quince",
        "Cookie": "who=wombat",
    })
    _join(client, "admin")
    ann = _join(client, "ann")
    text = "Ann sold forty jars of quince marmalade to the lighthouse keeper."

    for name in ("Quince ledger.txt", "Zeppelin.md", "Wombats.csv", "harpsichord.json"):
        r = client.post(f"{API}/ingest/files", headers=ann, data={"reset": "false"},
                        files={"files": (name, json.dumps([text, name]).encode())})
        assert r.json()["successes"] == [name], r.text
    pasted = client.post(f"{API}/ingest/text", headers=ann, json={"documents": [text + " Pasted."], "reset": False})
    assert pasted.json()["chunks"] == 1
    client.post(f"{API}/ingest/text", headers=ann, json={"documents": [text + " Pasted."], "reset": False})  # there already
    client.post(f"{API}/search", headers=ann, json={"query": "zeppelin", "k": 2})
    client.app.state.pipeline.llm = _Model("The lighthouse keeper [1].")
    for stream in (False, True):
        assert "lighthouse" in _ask(client, ann, stream, history=[{"question": "zeppelin?", "answer": "marmalade"}]).text
    cut = client.post(f"{API}/study/chunk-preview", headers=ann, json={"text": text * 9, "chunk_size": 100, "overlap": 10})
    assert cut.status_code == 200
    doc = client.get(f"{API}/documents", headers=ann).json()["documents"][0]["doc_id"]
    assert client.delete(f"{API}/documents/{doc}", headers=ann).status_code == 200
    _tell(client, ann, {"name": "page_read", "kind": "file"}, {"name": "question_tried", "kind": "hnsw"})
    _tell(client, None, {"name": "page_read", "kind": "home"})

    assert _events("ann") == sorted([
        ("signed_in", "password", None),
        ("file_added", "text", 1), ("file_added", "notes", 1), ("file_added", "csv", 1), ("file_added", "other", 1),
        ("file_added", "text", 1),
        ("asked", "answered", 3), ("asked", "answered", 3), ("asked", "passages_only", 2),
        ("cut_tried", None, None), ("file_deleted", None, None),
        ("page_read", "file", None), ("question_tried", "hnsw", None),
    ], key=repr)
    with session_scope() as db:
        timed = db.scalars(select(UsageEvent).where(UsageEvent.name.in_(("asked", "file_added")))).all()
        assert all(event.ms is not None and 0 <= event.ms < 60_000 for event in timed)
        stored = {
            table.name: [dict(row._mapping) for row in db.execute(select(table))]
            for table in Base.metadata.sorted_tables if table.name.startswith("usage")
        }
    words = {*MAY_BE_STORED, *PUBLIC, *(word for _, kinds, _ in MAY_BE_STORED.values() for word in kinds)}
    people = {_id("admin"), _id("ann")}
    for row in (row for rows in stored.values() for row in rows):
        for column, value in row.items():
            assert (
                value is None or type(value) in (int, date) or value in words
                or (column == "user_id" and value in people) or (column == "id" and re.fullmatch("[0-9a-f]{32}", value))
            ), (column, value)
    said = repr(stored).lower()
    assert not [word for word in SECRETS if word in said]
    assert [to for to in called if not str(to).startswith("('127.0.0.1'")] == []  # and nobody else was told


@needs_models
@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("says, ended", [
    (["Ann [1]."], "answered"),
    (["Ann sold", CutShort("")], "cut_short"),
    (["Ann sold", RuntimeError("quince")], "failed"),
    ([" "], "failed"),
], ids=["answered", "cut_short", "failed", "wrote nothing"])
def test_how_an_answer_ended_is_counted(start, stream, says, ended):
    client = start(pipeline=True)
    ann = _join(client, "ann")
    client.post(f"{API}/ingest/text", headers=ann, json={"documents": ["Ann sold quince marmalade."], "reset": False})
    client.app.state.pipeline.llm = _Model(*says)
    _empty()
    if stream or ended not in ("cut_short", "failed"):
        _ask(client, ann, stream)
    else:
        try:
            _ask(client, ann, stream)
        except RuntimeError:  # the test client raises what the server answers 500 to
            pass
    (asked,) = _events("ann")
    assert asked[:2] == ("asked", ended)


@needs_models
def test_an_answer_without_a_model_or_a_file_or_a_search_is_counted_for_what_it_was(start, monkeypatch):
    client = start(pipeline=True)
    ann = _join(client, "ann")
    _empty()

    def search(**more: Any):
        """What the Ask page does when it is set to "Passages only"."""
        return client.post(f"{API}/search", headers=ann, json={"query": "Who?", "k": 3, **more})

    _ask(client, ann)
    assert search().json()["results"] == []
    assert _events("ann") == [("asked", "nothing_to_read", 0)] * 2
    client.post(f"{API}/ingest/text", headers=ann, json={"documents": ["Ann sold quince marmalade."], "reset": False})
    _empty()
    _ask(client, ann)  # a hosted server has no chat model until the admin chooses one
    assert len(search().json()["results"]) == len(search(return_trace=True, return_steps=True).json()["results"]) == 1
    assert _events("ann") == [("asked", "passages_only", 1)] * 3
    _empty()
    monkeypatch.setattr(client.app.state.pipeline, "search", lambda *a, **k: 1 / 0)
    _ask(client, ann)
    assert search().status_code == 500
    assert _events("ann") == [("asked", "failed", 0)] * 2


@needs_models
def test_an_answer_that_is_stopped_is_counted_as_stopped(start):
    client = start(pipeline=True)
    ann = _join(client, "ann")
    client.post(f"{API}/ingest/text", headers=ann, json={"documents": ["Ann sold quince marmalade."], "reset": False})
    _empty()
    gone = threading.Event()
    client.app.state.pipeline.llm = _Model("Ann ", lambda: gone.wait(20) and "sold", " quince")
    body = json.dumps({"query": "Who?", "stream": True}).encode()

    async def ask_and_leave() -> None:
        first_word, parts = anyio.Event(), [{"type": "http.request", "body": body}]

        async def receive():
            if parts:
                return parts.pop()
            await first_word.wait()
            gone.set()
            return {"type": "http.disconnect"}

        async def send(message):
            if b"event: token" in message.get("body", b""):
                first_word.set()

        await client.app(_scope("/ask", ann, body), receive, send)

    client.portal.call(ask_and_leave)
    for _ in range(100):
        gc.collect()
        if _events("ann"):
            break
        time.sleep(0.05)
    assert _events("ann") == [("asked", "stopped", 1)]


def _scope(path: str, who: Headers, body: bytes) -> Dict[str, Any]:
    headers = {"content-type": "application/json", "content-length": str(len(body)), **who}
    return {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST", "scheme": "http",
        "path": API + path, "raw_path": (API + path).encode(), "query_string": b"", "root_path": "",
        "headers": [(name.lower().encode(), value.encode()) for name, value in headers.items()],
        "client": ("127.0.0.1", 1), "server": ("127.0.0.1", 80),
    }


@pytest.mark.parametrize("path, body, stops_work, order", [
    ("/study/chunk-preview", {"text": "a b", "chunk_size": 100, "overlap": 0}, "false", ["answered", "counted"]),
    ("/ask", {"query": "Who?", "stream": True}, "false", ["done", "counted", "answered"]),
    # A host that may stop once it has answered: written first there, or it would be lost.
    ("/study/chunk-preview", {"text": "a b", "chunk_size": 100, "overlap": 0}, "true", ["counted", "answered"]),
    ("/ask", {"query": "Who?", "stream": True}, "true", ["done", "counted", "answered"]),
])
def test_the_answer_does_not_wait_for_the_counting(start, monkeypatch, path, body, stops_work, order):
    class _Nothing:
        chat_model_missing = library_notice = None
        can_read_anything = staticmethod(lambda *a: False)

    client = start(RAG_AUTH__RESET_MAIL_BEFORE_RESPONSE=stops_work)
    ann = _join(client, "ann")
    client.app.state.pipeline = _Nothing()
    happened: List[str] = []
    seen = {step: threading.Event() for step in ("done", "answered")}

    def saw(step: str) -> None:
        happened.append(step)
        if step in seen:
            seen[step].set()

    def slowly(*what: Any, **facts: Any) -> None:
        """Counting that takes until the person has what comes before it."""
        if order[0] != "counted":
            seen[order[order.index("counted") - 1]].wait(10)
        saw("counted")

    monkeypatch.setattr(usage, "record", slowly)
    sent = json.dumps(body).encode()

    async def call() -> None:
        parts = [{"type": "http.request", "body": sent}]

        async def receive():
            if parts:
                return parts.pop()
            await anyio.sleep_forever()

        async def send(message):
            if b"event: done" in message.get("body", b""):
                saw("done")
            if message["type"] == "http.response.body" and not message.get("more_body"):
                saw("answered")

        await client.app(_scope(path, ann, sent), receive, send)

    client.portal.call(call)
    assert happened == order


@needs_models
def test_files_added_by_a_job_are_counted_and_settings_by_what_they_are_about(start):
    client = start(pipeline=True, storage="local")
    admin = _join(client, "admin")
    _empty()
    files = [("files", (name, f"Ann sold quince marmalade, says {name}.".encode())) for name in ("a.txt", "b.md")]
    started = client.post(f"{API}/ingest/files", headers=admin, files=files, data={"reset": "false", "background": "true"})
    assert started.status_code == 202
    for _ in range(200):
        job = client.get(f"{API}/ingest/jobs/{started.json()['job']['job_id']}", headers=admin).json()["job"]
        if job["status"] in ("completed", "succeeded", "failed"):
            break
        time.sleep(0.05)
    # Two files in one go: what they took and gave together is not known of either.
    assert _events("admin") == [("file_added", "notes", None), ("file_added", "text", None)], job

    _empty()
    assert client.patch(f"{API}/config/runtime/live", headers=admin, json={"retrieval_rrf_k": 7}).status_code == 200
    assert client.post(f"{API}/models/select", headers=admin, json={"provider": "ollama", "model": "m"}).status_code == 200
    assert _events("admin") == [("setting_changed", "models", None), ("setting_changed", "search", None)]


@needs_models
def test_one_request_writes_a_line_for_each_document_it_stored_and_all_in_one_transaction(start):
    """3,000 copies of one text stored one passage, and 3,000 lines each in a transaction of its own."""
    client = start(pipeline=True, RAG_INGESTION__MAX_DOCUMENTS_PER_REQUEST="200")
    ann = _join(client, "ann")

    def add(*documents: str) -> Any:
        _empty()
        with _statements() as seen:
            r = client.post(f"{API}/ingest/text", headers=ann, json={"documents": list(documents)})
        assert len([sql for sql in seen if sql.startswith("INSERT INTO usage_events")]) <= 2
        writing = next((n for n, sql in enumerate(seen) if sql.startswith("INSERT INTO usage_events")), 0)
        # The person's own counts are in the same transaction, before it.
        assert not writing or [sql.split()[0] for sql in seen[writing - 2:writing]] == ["UPDATE", "SELECT"]
        return r

    assert add(*["Ann sold quince marmalade."] * 200).json()["chunks"] == 1
    assert _events("ann") == [("file_added", "text", None)]
    assert add("Ann sold quince marmalade.").json()["chunks"] == 0 and _events("ann") == []
    texts = [f"Letter {n} is about marmalade." for n in range(150)]
    assert add("Ann sold quince marmalade.", " ", *texts).json()["chunks"] == 150
    assert _events("ann") == [("file_added", "text", None)] * 150
    stats = client.get(f"{API}/auth/me/stats", headers=ann).json()["stats"]
    assert (stats["documents_ingested"], stats["chunks_ingested"]) == (151, 151)

    refused = add(*["a"] * 201)
    assert (refused.status_code, refused.json()["code"]) == (413, "payload_too_large")
    assert refused.json()["message"] == (
        "One request takes up to 200 texts, and this one has 201. Send them in several requests, or as one text."
    )
    _empty()
    files = [("files", (name, text.encode())) for name, text in (("old.md", texts[0]), ("new.csv", "a,b\n1,2"), ("same.csv", "a,b\n1,2"))]
    assert len(client.post(f"{API}/ingest/files", headers=ann, files=files).json()["successes"]) == 3
    assert _events("ann") == [("file_added", "csv", None)]


@needs_models
def test_a_search_costs_the_database_what_it_did_before_it_was_counted(start):
    client = start(pipeline=True)
    _join(client, "admin")
    ann = _join(client, "ann")
    client.post(f"{API}/ingest/text", headers=ann, json={"documents": ["Ann sold quince marmalade."]})

    def search() -> List[str]:
        with _statements() as seen:
            assert client.post(f"{API}/search", headers=ann, json={"query": "Who?"}).status_code == 200
        return seen

    search()
    counted = search()
    _choose(client, ann, False)
    search()
    assert counted.count("checkout") == search().count("checkout")
    assert [sql.split()[0] for sql in counted[counted.index(next(sql for sql in counted if sql.startswith("UPDATE user_stats"))):]] == [
        "UPDATE", "SELECT", "INSERT", "COMMIT",
    ]


@pytest.mark.parametrize("name, kind", [
    ("a.pdf", "pdf"), ("a.docx", "word"), ("a.log", "text"), ("A.MD", "notes"), ("a.tsv", "csv"), ("a.jpeg", "image"),
    ("a.xlsx", "other"), ("a.sqlite", "other"), ("quince", "other"), ("a.quince", "other"),
])
def test_of_a_files_name_one_word_is_taken(name, kind):
    assert usage.kind_of_file(name) == kind


@pytest.mark.parametrize("provider", ["google", "github"])
def test_every_way_in_is_counted(start, monkeypatch, provider):
    client = start(**{f"RAG_AUTH__{provider.upper()}_CLIENT_ID": "id", f"RAG_AUTH__{provider.upper()}_CLIENT_SECRET": WORD})
    _join(client, "ann")
    client.post(f"{API}/auth/login", json={"email": "ann@example.com", "password": WORD})
    assert client.post(f"{API}/auth/login", json={"email": "ann@example.com", "password": WORD + WORD}).status_code == 401
    monkeypatch.setattr(oauth, "exchange_code", lambda *a: "token")
    monkeypatch.setattr(oauth, "fetch_user", lambda *a: oauth.OAuthUser(email="ann@example.com", name="Ann", avatar_url=None))
    state = client.get(f"{API}/auth/{provider}").headers["location"].split("state=")[1].split("&")[0]
    r = client.get(f"{API}/auth/{provider}/callback", params={"code": "c", "state": state}, cookies={"rag_oauth_state": state})
    assert "access_token=" in r.headers["location"]
    assert _events("ann") == sorted([("signed_in", "password", None)] * 2 + [("signed_in", provider, None)], key=repr)


# --------------------------------------------------------------------------- #
# Someone who is not signed in
# --------------------------------------------------------------------------- #


def test_of_visitors_one_number_per_public_page_and_day_is_kept(start, clock):
    client = start(RAG_API__TRUSTED_PROXIES="1")
    everything = [{"name": "page_read", "kind": kind} for kind in usage.PAGES] + [{"name": "benchmark_run", "n": 3}]
    for address in ("203.0.113.77", "198.51.100.9"):
        client.headers["X-Forwarded-For"] = address
        _tell(client, None, *everything)
    assert _events() == [] and _reads() == dict.fromkeys(PUBLIC, 2)
    _tell(client, None, *[{"name": "page_read", "kind": "home"}] * 3)
    clock[0] += timedelta(days=1)
    _tell(client, None, {"name": "page_read", "kind": "home"})
    _reads()
    with session_scope() as db:
        homes = db.execute(select(UsagePublicReads.day, UsagePublicReads.reads).where(UsagePublicReads.page == "home"))
        assert sorted(tuple(row) for row in homes) == [(TODAY, 5), (TODAY + timedelta(days=1), 1)]
        assert db.scalars(select(RateLimit.key)).all() == []  # that they were counted by where they are is nowhere to be read


def test_a_page_a_visitor_opens_does_not_reach_the_database(start, clock):
    """The host's database sleeps when nobody asks it anything, and has so many hours a month awake."""
    client = start()
    ann = _join(client, "ann")
    _reads()
    with _statements() as seen:
        assert client.get("/health").status_code == client.get(f"{API}/auth/providers").status_code == 200
        for kind in (*PUBLIC, "home"):
            _tell(client, None, {"name": "page_read", "kind": kind}, {"name": "page_read", "kind": "post"})
        clock[0] += timedelta(minutes=59)
        _tell(client, None, {"name": "page_read", "kind": "home"})
    assert seen == []
    with _statements() as seen:  # all of them go along with what is written for an account
        _tell(client, ann, {"name": "page_read", "kind": "ask"})
    assert [sql.split("(")[0] for sql in seen if "usage_public_reads" in sql] == ["INSERT INTO usage_public_reads "]
    assert seen.count("COMMIT") == 1  # the limit, the event and these together
    assert _reads() == {"home": 3, "learn": 1, "findings": 1, "privacy": 1, "post": 7}

    _tell(client, None, {"name": "page_read", "kind": "home"})
    clock[0] += timedelta(minutes=60)
    with _statements() as seen:  # and after an hour by themselves
        _tell(client, None, {"name": "page_read", "kind": "home"})
        _tell(client, None, {"name": "page_read", "kind": "home"})
    assert len([sql for sql in seen if sql not in ("checkout", "COMMIT")]) == 1
    assert _reads()["home"] == 6


def test_what_visitors_read_is_not_lost_when_it_cannot_be_written(start, monkeypatch):
    client = start()
    _tell(client, None, {"name": "page_read", "kind": "home"})
    with monkeypatch.context() as patch:
        patch.setattr(usage, "_add_reads", lambda db, reads: 1 / 0)
        usage.write_out()
    _tell(client, None, {"name": "page_read", "kind": "home"})
    assert _reads() == {"home": 2}


def test_a_server_that_stops_writes_down_what_visitors_read(start):
    start()
    with TestClient(create_app(init_pipeline=False)) as other:
        _tell(other, None, {"name": "page_read", "kind": "home"})
        with session_scope() as db:
            assert db.scalar(select(UsagePublicReads.reads)) is None
    with session_scope() as db:
        assert db.scalar(select(UsagePublicReads.reads)) == 1


def test_a_server_stops_in_time_without_its_database(start, monkeypatch):
    start()
    monkeypatch.setattr(app_module, "WRITE_OUT_S", 0.2)
    answers = threading.Event()
    with TestClient(create_app(init_pipeline=False)) as other:
        _tell(other, None, {"name": "page_read", "kind": "home"})
        monkeypatch.setattr(usage, "write_out", lambda: answers.wait(30))
        began = time.monotonic()
    assert time.monotonic() - began < 5
    answers.set()


def test_one_visitor_cannot_make_up_the_numbers_or_keep_the_others_out(start):
    """One caller filled the Dashboard with 600 reads in a minute, and nobody else was counted in it."""
    client = start(RAG_API__TRUSTED_PROXIES="1")

    def reads(address: str, page: str, calls: int) -> None:
        client.headers["X-Forwarded-For"] = address
        for _ in range(calls):
            _tell(client, None, *[{"name": "page_read", "kind": page}] * 20)

    with _statements() as seen:
        reads("203.0.113.77", "home", 40)
        reads("198.51.100.9", "privacy", 1)
        for n in range(20):  # a /48 has 65,536 of these
            reads(f"2001:db8:1:{n:x}::1", "learn", 5)
    assert seen == []
    assert _reads() == {"home": 60, "privacy": 20, "learn": 180}


def test_of_a_visitor_nothing_is_kept_in_memory_but_a_number_that_ends(start, clock, monkeypatch):
    now = [1_800_000_000]
    monkeypatch.setattr(ratelimit, "_now", lambda: now[0])
    client = start(RAG_API__TRUSTED_PROXIES="1")
    client.headers["X-Forwarded-For"] = "203.0.113.77"
    _tell(client, None, {"name": "page_read", "kind": "home"})
    before = set(ratelimit._here)
    assert len(before) == 2 and "203.0.113" not in repr((ratelimit._here, usage._waiting.__dict__))
    now[0] += 15 * 60
    _tell(client, None, {"name": "page_read", "kind": "home"})
    after = set(ratelimit._here)
    assert len(after) == 2 and not {key.split(":")[3] for key in before} & {key.split(":")[3] for key in after}


def test_a_sign_in_that_has_ended_is_not_taken_for_a_visitor(start):
    """Whoever it was may have counting off."""
    client = start()
    ann = _join(client, "ann")
    client.post(f"{API}/auth/logout", headers=ann)
    _empty()
    for who in (ann, {"Authorization": "Bearer nonsense"}):
        _tell(client, who, {"name": "page_read", "kind": "home"})
    assert _events() == [] and _reads() == {}


@pytest.mark.parametrize("rule", ["USAGE", "USAGE_PER_DAY"])
def test_what_is_over_the_limit_is_not_counted_and_nobody_is_told(start, rule):
    client = start(**{f"RAG_LIMITS__{rule}": "[2, 86400]"}, RAG_LIMITS__USAGE_BY_VISITORS="[2, 86400]")
    ann = _join(client, "ann")
    _empty()
    for _ in range(2):
        _tell(client, ann, {"name": "page_read", "kind": "ask"})
        _tell(client, None, {"name": "page_read", "kind": "home"})
    assert len(_events()) == 2 and _reads() == {"home": 2}
    with _statements() as seen:
        for _ in range(3):
            _tell(client, ann, {"name": "page_read", "kind": "ask"})
            _tell(client, None, {"name": "page_read", "kind": "home"})
    assert not [sql for sql in seen if sql.startswith(("INSERT", "UPDATE", "DELETE"))]  # and refusing writes nothing
    assert len(_events()) == 2 and _reads() == {"home": 2}


# --------------------------------------------------------------------------- #
# The switch
# --------------------------------------------------------------------------- #


@needs_models
def test_an_account_with_the_switch_off_is_counted_nowhere(start):
    client = start(pipeline=True)
    admin, ann, bob = (_join(client, name) for name in ("admin", "ann", "bob"))
    assert client.get(f"{API}/account/usage", headers=ann).json() == {"counted": True}  # until it is turned off
    _tell(client, ann, {"name": "page_read", "kind": "ask"})
    _choose(client, ann, False)
    assert client.get(f"{API}/account/usage", headers=ann).json() == {"counted": False}
    assert client.get(f"{API}/account/usage", headers=bob).json() == {"counted": True}
    assert _events("ann") == [] and _events("bob") == [("signed_in", "password", None)]  # hers are gone, his are not

    client.post(f"{API}/auth/login", json={"email": "ann@example.com", "password": WORD})
    client.post(f"{API}/ingest/text", headers=ann, json={"documents": ["Ann sold quince marmalade."], "reset": False})
    client.app.state.pipeline.llm = _Model("Ann.")
    for stream in (False, True):
        assert _ask(client, ann, stream).status_code == 200
    assert client.post(f"{API}/search", headers=ann, json={"query": "Who?"}).status_code == 200
    client.post(f"{API}/study/chunk-preview", headers=ann, json={"text": "a b", "chunk_size": 100, "overlap": 0})
    doc = client.get(f"{API}/documents", headers=ann).json()["documents"][0]["doc_id"]
    client.delete(f"{API}/documents/{doc}", headers=ann)
    _tell(client, ann, *[{"name": "page_read", "kind": kind} for kind in usage.PAGES])
    assert _events("ann") == [] and _reads() == {}  # not as a visitor either
    with session_scope() as db:  # nor by the limit on what pages tell, which had counted the one from before
        limits = {key.split(":")[0]: count for key, count in db.execute(select(RateLimit.key, RateLimit.count))}
    assert limits["usage_per_day"] == 1
    # What her own Account page shows her is something else, and goes on.
    assert client.get(f"{API}/auth/me/stats", headers=ann).json()["stats"]["asks"] == 2

    _choose(client, ann, False)  # twice is no mistake
    _choose(client, ann, True)
    _choose(client, ann, True)
    assert _events("ann") == []  # nothing comes back
    _tell(client, ann, {"name": "page_read", "kind": "ask"})
    assert _events("ann") == [("page_read", "ask", None)]


def test_the_switch_is_the_accounts_own_and_takes_only_yes_or_no(start):
    client = start()
    ann = _join(client, "ann")
    for method in ("get", "put"):
        assert getattr(client, method)(f"{API}/account/usage").status_code == 401
    for body in ({}, {"counted": "no"}, {"counted": None}, {"counted": 0}):
        assert client.put(f"{API}/account/usage", headers=ann, json=body).status_code == 422
    assert client.get(f"{API}/account/usage", headers=ann).json() == {"counted": True}


@pytest.mark.parametrize("ending", ["switched off", "deleted"])
def test_nothing_written_at_that_very_moment_is_left_behind(start, ending):
    start()
    for turn in range(5):
        with session_scope() as db:
            db.add(User(id=f"{turn:032}", email=f"{turn}@example.com"))
        go, stop = threading.Barrier(5), threading.Event()

        def keep_going(user_id: str = f"{turn:032}", go: threading.Barrier = go, stop: threading.Event = stop) -> None:
            go.wait()
            while not stop.is_set():
                usage.record(user_id, "cut_tried")

        threads = [threading.Thread(target=keep_going) for _ in range(4)]
        for thread in threads:
            thread.start()
        go.wait()
        time.sleep(0.05)
        with session_scope() as db:
            if ending == "deleted":
                service.delete_account(db, f"{turn:032}")
            else:
                usage.set_counted(db, f"{turn:032}", False)
        time.sleep(0.02)
        stop.set()
        for thread in threads:
            thread.join()
        assert _events() == []


def test_a_deleted_account_leaves_nothing(start):
    start()
    for number, name in enumerate(("ann", "bob")):
        with session_scope() as db:
            db.add(User(id=str(number) * 32, email=f"{name}@example.com"))
        _did(name, "cut_tried")
    with session_scope() as db:
        db.add(UsageOff(user_id="0" * 32))
    with session_scope() as db:
        service.delete_account(db, "0" * 32)
    with session_scope() as db:
        for table in Base.metadata.sorted_tables:  # also one that is added later
            if "user_id" in table.columns:
                assert db.execute(select(table).where(table.c.user_id == "0" * 32)).all() == [], table.name
    assert _events("bob") == [("cut_tried", None, None)]


# --------------------------------------------------------------------------- #
# Twelve months
# --------------------------------------------------------------------------- #


def _days_left() -> List[date]:
    """In one statement: between two, the server may delete the old rows of all three tables."""
    tables = (UsageEvent, UsagePublicReads, UsageDay)
    with session_scope() as db:
        found = db.execute(union_all(*(select(literal(place), table.day) for place, table in enumerate(tables)))).all()
    events, reads, totals = ({day for which, day in found if which == place} for place in range(len(tables)))
    assert events == reads == totals
    return sorted(events)


def test_that_is_looked_for_once_a_day_however_many_servers_start(start, clock):
    """The live site's host starts servers all day long."""
    start()
    engine = get_engine()
    with _statements() as seen:
        for _ in range(3):
            start()
            assert get_engine() is engine
    looked = [sql for sql in seen if "usage_" in sql and sql.startswith(("DELETE", "INSERT", "UPDATE"))]
    assert looked == []
    clock[0] += timedelta(days=1)
    with _statements() as seen:
        threads = [threading.Thread(target=usage.forget_old) for _ in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
    assert len([sql for sql in seen if sql.startswith("DELETE FROM usage_")]) == 3  # one of the eight, in three tables


def _put_down(*days: date) -> None:
    with session_scope() as db:
        for day in days:
            db.add(UsageEvent(user_id="a" * 32, day=day, hour=9, name="cut_tried"))
            db.add(UsagePublicReads(day=day, page="home", reads=1))
            db.add(UsageDay(day=day, name="active", number=3))


@pytest.mark.parametrize("today, goes, stays", [
    (date(2026, 12, 24), date(2025, 12, 24), date(2025, 12, 25)),
    (date(2028, 2, 29), date(2027, 2, 28), date(2027, 3, 1)),  # no such day the year before
    (date(2029, 2, 28), date(2028, 2, 28), date(2028, 2, 29)),
    (date(2029, 3, 1), date(2028, 2, 29), date(2028, 3, 2)),
])
def test_what_is_twelve_months_old_goes_as_the_server_starts(start, clock, today, goes, stays):
    clock[0] = datetime(today.year, today.month, today.day, 0, 5, tzinfo=timezone.utc) - timedelta(days=1)
    start()
    with session_scope() as db:
        db.add(User(id="a" * 32, email="ann@example.com"))
    _put_down(goes - timedelta(days=400), goes, stays, today)
    clock[0] += timedelta(days=1)
    start(RAG_USAGE__COUNTED="false")  # also where counting was turned off since
    assert _days_left() == [stays, today]


def test_and_every_day_after_that(start, clock, monkeypatch):
    assert usage.SWEEP_EVERY_S == 24 * 60 * 60
    monkeypatch.setattr(usage, "SWEEP_EVERY_S", 0.05)
    start()
    with session_scope() as db:
        db.add(User(id="a" * 32, email="ann@example.com"))
    _put_down(TODAY - timedelta(days=366), TODAY)
    clock[0] += timedelta(hours=10)  # the next day
    for _ in range(100):
        if _days_left() == [TODAY]:
            break
        time.sleep(0.05)
    assert _days_left() == [TODAY]


# --------------------------------------------------------------------------- #
# What the admin sees
# --------------------------------------------------------------------------- #


def _made(names: Any, ago: int) -> None:
    """They signed up by the clock on the wall, which is not the one here. The admin is the first."""
    with session_scope() as db:
        for number, name in enumerate(names):
            db.get_one(User, _id(name)).created_at = NOW - timedelta(days=ago) + timedelta(minutes=number)


def test_the_admin_sees_totals_that_three_accounts_are_behind(start, clock):
    client = start()
    who = {name: _join(client, name) for name in ("admin", "ann", "bob", "eve", "off")}
    _empty()
    _made(who, ago=2)
    _choose(client, who["off"], False)

    for name in ("ann", "bob", "eve"):
        _did(name, "asked", kind="answered", times=2)
        _did(name, "index_built", day=TODAY - timedelta(days=7), kind="hnsw")
        _did(name, "cut_tried", day=TODAY)
    for name in ("ann", "bob"):  # often, but by two of them
        _did(name, "file_added", kind="pdf", times=40)
    _did("admin", "file_added", kind="pdf", times=5)  # and the admin, who knows how often, does not make the third
    _did("eve", "file_added", day=TODAY - timedelta(days=2), kind="pdf")
    _did("eve", "asked", day=TODAY - timedelta(days=8), kind="answered")  # before the first day
    with session_scope() as db:
        db.execute(insert(UsagePublicReads).values([
            {"day": YESTERDAY, "page": "home", "reads": 1}, {"day": TODAY, "page": "home", "reads": 9},
        ]))

    seen = _totals(client, who["admin"], 7)
    assert seen["on"] is True
    assert seen["days"] == [(TODAY - timedelta(days=n)).isoformat() for n in range(7, 0, -1)]  # today is not over
    # 3 the first day, 1 the day before yesterday, nobody in between: which of the two is not said.
    assert seen["active"] == [3, None, None, None, None, None, 3]
    assert [f["name"] for f in seen["features"]] == list(MAY_BE_STORED)
    assert _feature(seen, "asked") == [None] * 6 + [6]
    assert _feature(seen, "index_built") == [3] + [None] * 6
    assert _feature(seen, "file_added") == [None] * 7  # 85 of them, by two accounts and the admin
    assert _feature(seen, "signed_in") == _feature(seen, "cut_tried") == [None] * 7
    # Three added a file at some time in the week. The admin and the one with counting off are not in it.
    assert seen["path"] == {"signed_up": 3, "added_a_file": 3, "asked": 3, "built_an_index": 3}
    assert seen["public"][0] == {"page": "home", "counts": [0] * 6 + [1]}
    assert [p["page"] for p in seen["public"]] == PUBLIC
    assert seen["not_counted"] is None

    for days in (30, 90):
        more = _totals(client, who["admin"], days)
        assert len(more["days"]) == len(more["active"]) == len(_feature(more, "asked")) == days
        assert more["active"][-7:] == seen["active"] and more["path"] == seen["path"]


def test_nobody_can_be_told_from_what_the_numbers_were_before(start, clock):
    """Someone turned counting off, and what the totals fell by was what that person had done."""
    client = start()
    who = {name: _join(client, name) for name in ("admin", "ann", "bob", "eve", "kim")}
    _empty()
    _made(who, ago=2)
    for name in ("ann", "bob", "eve"):
        _did(name, "cut_tried")
    _did("kim", "cut_tried", times=7)
    seen = _totals(client, who["admin"])
    assert (_feature(seen, "cut_tried")[-1], seen["active"][-1], seen["path"]["signed_up"]) == (10, 4, 4)

    _choose(client, who["kim"], False)
    assert _events("kim") == []  # her rows are gone at once
    with session_scope() as db:
        service.delete_account(db, _id("bob"))
    assert _totals(client, who["admin"]) == seen
    clock[0] += timedelta(days=1)
    later = _totals(client, who["admin"])
    assert later["active"][:-1] == seen["active"][1:] and _feature(later, "cut_tried")[:-1] == _feature(seen, "cut_tried")[1:]
    assert later["active"][-1] is None and later["path"]["signed_up"] is None

    with session_scope() as db:  # what is kept of a day is what was shown of it
        kept = {(day, name): number for day, name, number in db.execute(select(UsageDay.day, UsageDay.name, UsageDay.number))}
    assert {kept[YESTERDAY, "cut_tried"], kept[YESTERDAY, "active"]} == {10, 4} and kept[YESTERDAY, "asked"] is None


@pytest.mark.parametrize("older, shown", [(0, 3), (1, 3), (2, 3), (3, 6)])
def test_two_periods_do_not_differ_by_one_or_two_accounts(start, clock, older, shown):
    """An index somebody built ten days ago was the difference between 7 days and 30."""
    client = start()
    admin = _join(client, "admin")
    names = [f"n{number}" for number in range(3 + older)]
    for name in names:
        _join(client, name)
    _empty()
    _made(["admin"], ago=60)
    _made(names[:3], ago=3)
    _made(names[3:], ago=11)
    for name in names[:3]:
        _did(name, "index_built", kind="pq")
    for name in names[3:]:
        _did(name, "index_built", kind="pq", day=TODAY - timedelta(days=10))
    paths = {days: _totals(client, admin, days)["path"] for days in (7, 30, 90)}
    assert paths[7] == {"signed_up": 3, "added_a_file": None, "asked": None, "built_an_index": 3}
    assert paths[30] == paths[90] == {"signed_up": shown, "added_a_file": None, "asked": None, "built_an_index": shown}


def test_two_who_ask_for_a_day_at_the_same_moment_are_told_the_same(start, clock):
    start()
    with session_scope() as db:
        for number in range(6):
            db.add(User(id=f"{number:032}", email=f"{number}@example.com", created_at=NOW - timedelta(days=3)))
    for number in range(1, 5):
        _did(str(number), "cut_tried")
    go, seen = threading.Barrier(6), []

    def ask(number: int) -> None:
        go.wait()
        if number % 2:
            with session_scope() as db:
                usage.set_counted(db, f"{number:032}", False)
        for _ in range(5):
            try:
                with session_scope() as db:
                    seen.append(usage.totals(db, 30))
            except Exception as exc:  # SQLite lets one write at a time, and says so
                assert "locked" in str(exc)

    threads = [threading.Thread(target=ask, args=(number,)) for number in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(seen) >= 6 and all(one == seen[0] for one in seen)


def test_the_path_follows_the_accounts_that_signed_up_in_the_period(start, clock):
    client = start()
    older, newer = ("admin", "may", "joe", "kim"), ("ann", "bob", "eve")
    who = {name: _join(client, name) for name in (*older, *newer)}
    _empty()
    with session_scope() as db:
        for number, name in enumerate(who):  # each at a time of its own: the admin is the first
            db.get_one(User, _id(name)).created_at = NOW - timedelta(days=20 if name in older else 2) + timedelta(minutes=number)
    for name in who:
        _did(name, "file_added", kind="pdf")
    for name in ("may", "joe", "kim", "ann", "bob"):
        _did(name, "asked", kind="answered")
    for name in ("may", "joe", "kim"):
        _did(name, "index_built", kind="hnsw")

    seen = _totals(client, who["admin"], 7)
    assert _feature(seen, "file_added") == [None] * 6 + [6]  # what was done counts everybody but the admin
    # Three signed up in the week, and nobody else is on their way: two of them asked, which is fewer than 3.
    assert seen["path"] == {"signed_up": 3, "added_a_file": 3, "asked": None, "built_an_index": None}
    assert _totals(client, who["admin"], 30)["path"] == {"signed_up": 6, "added_a_file": 6, "asked": 5, "built_an_index": 3}

    # Turned off, an account is gone from every step, the first included, when the next day is told of. Two more than
    # in the week are not shown as more, and no step is higher than the first.
    _choose(client, who["may"], False)
    clock[0] += timedelta(days=1)
    assert _totals(client, who["admin"], 30)["path"] == {"signed_up": 3, "added_a_file": 3, "asked": 3, "built_an_index": None}


def test_the_totals_name_nobody_and_are_the_admins_alone(start):
    client = start()
    who = {name: _join(client, name) for name in ("admin", "ann", "bob")}
    r = client.get(f"{API}/dashboard/usage", headers=who["admin"])
    shown = r.json()
    assert set(shown) == {"on", "days", "active", "features", "path", "public", "not_counted"}
    assert {tuple(f) for f in shown["features"]} == {("name", "counts")} and {tuple(p) for p in shown["public"]} == {("page", "counts")}
    for name in who:
        assert name not in r.text.replace("admin", "") or name == "admin"
        assert _id(name) not in r.text
    assert "example.com" not in r.text and "hour" not in r.text
    assert client.get(f"{API}/dashboard/usage", headers=who["ann"]).status_code == 403
    assert client.get(f"{API}/dashboard/usage").status_code == 401
    for days in ("1", "8", "3650", "all"):  # a period of a day or two would come close to one person
        assert client.get(f"{API}/dashboard/usage", params={"days": days}, headers=who["admin"]).status_code == 422


# --------------------------------------------------------------------------- #
# The server's own switch, and when counting fails
# --------------------------------------------------------------------------- #


def test_a_server_that_does_not_count_keeps_nothing_and_says_so(start):
    client = start()
    assert client.get(f"{API}/auth/providers").json()["usage_counted"] is True  # the default, read without signing in
    admin = _join(client, "admin")
    _empty()
    client = start(RAG_USAGE__COUNTED="false")
    assert client.get(f"{API}/auth/providers").json()["usage_counted"] is False
    assert get_settings().usage.counted is False
    for name in ("ann", "bob", "eve"):
        ann = _join(client, name)
    _tell(client, ann, {"name": "page_read", "kind": "ask"})
    _tell(client, None, {"name": "page_read", "kind": "home"})
    assert _events() == [] and _reads() == {}
    seen = _totals(client, admin)
    assert seen["on"] is False and len(seen["days"]) == 7
    assert set(seen["active"]) == {None} and set(seen["path"].values()) == {None} and seen["not_counted"] is None
    assert {n for f in seen["features"] for n in f["counts"]} == {None} and {n for p in seen["public"] for n in p["counts"]} == {0}
    # The account's own choice is still its own.
    assert client.get(f"{API}/account/usage", headers=ann).json() == {"counted": True}
    _choose(client, ann, False)
    assert client.get(f"{API}/account/usage", headers=ann).json() == {"counted": False}


def test_a_failure_to_count_is_logged_and_breaks_nothing(start, monkeypatch, caplog):
    client = start()
    ann = _join(client, "ann")
    ann_id = _id("ann")
    _empty()

    def broken(*args: Any) -> None:
        raise RuntimeError(f"INSERT INTO usage_events VALUES ('{ann_id}', 'quince')")

    monkeypatch.setattr(usage, "add", broken)
    caplog.clear()
    assert client.post(f"{API}/auth/login", json={"email": "ann@example.com", "password": WORD}).status_code == 200
    r = client.post(f"{API}/study/chunk-preview", headers=ann, json={"text": "a b", "chunk_size": 100, "overlap": 0})
    assert r.status_code == 200
    _tell(client, ann, {"name": "page_read", "kind": "ask"})
    usage.record(ann_id, "asked", kind="answered", own={"asks": 1})
    assert caplog.text.count("How the site is used could not be counted (RuntimeError)") == 4
    assert ann_id not in caplog.text and "quince" not in caplog.text  # nor whose it was
    assert client.get(f"{API}/auth/me/stats", headers=ann).json()["stats"]["asks"] == 1  # her own count is hers all the same


def test_a_database_from_before_gets_the_tables_and_keeps_what_it_has(start):
    start()
    with session_scope() as db:
        db.add(User(id="a" * 32, email="ann@example.com", stats=UserStats(searches=5)))
    old = [table for table in Base.metadata.sorted_tables if table.name.startswith("usage")]
    Base.metadata.drop_all(get_engine(), tables=old)
    init_db()
    usage.record("a" * 32, "cut_tried")
    assert _events("ann") == [("cut_tried", None, None)]
    with session_scope() as db:
        assert db.scalar(select(UserStats.searches)) == 5


def test_a_failed_question_is_counted_where_the_answer_is_an_error(start, monkeypatch):
    """What waits for an answer is dropped when an error is sent in its place, so that one is written at once."""
    client = start()
    ann = _join(client, "ann")
    _empty()

    class _Broken:
        chat_model_missing = None
        ask = staticmethod(lambda **_: 1 / 0)

    client.app.state.pipeline = _Broken()
    assert _ask(client, ann, stream=False).status_code == 500
    assert _events("ann") == [("asked", "failed", 0)]
    assert ask_routes._how_it_ended("", None, False) == "failed"
