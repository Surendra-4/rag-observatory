"""What is stored for pipelines and test sets: sealed, bound to its row, and gone with the account.

Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import os
from typing import Any, Dict, Iterator, List

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import func, select

from src.auth import service
from src.config import reset_settings_cache
from src.db.models import (
    Base,
    PassagePart,
    SavedPipeline,
    SavedTestRun,
    SavedTestSet,
    SourceText,
    Spent,
    User,
)
from src.db.session import init_db, reset_engine, session_scope
from src.pipelines import keeping
from src.pipelines.spec import Pipeline

SECRET = "Zephyrine Quillfeather keeps forty jars of quince."
ANN, BOB = "a" * 32, "b" * 32
#: The tables that hold something of an account.
OWNED = (SourceText, SavedPipeline, PassagePart, SavedTestSet, SavedTestRun)


@pytest.fixture(params=["with-a-key", "without"])
def key(request, monkeypatch) -> bool:
    if request.param == "with-a-key":
        monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
    else:
        monkeypatch.delenv("RAG_SECRET_KEY", raising=False)
        monkeypatch.delenv("VFR_SECRET_KEY", raising=False)
    return request.param == "with-a-key"


@pytest.fixture
def database(monkeypatch, database_url) -> Iterator[None]:
    monkeypatch.setenv("DATABASE_URL", database_url)
    reset_settings_cache()
    reset_engine()
    init_db()
    yield
    reset_settings_cache()
    reset_engine()


def test_a_body_comes_back_as_it_was_and_in_its_own_place_alone(key):
    said = {"name": SECRET, "pipeline": Pipeline().model_dump(mode="json"), "odd": "\ud800"}
    stored = keeping.closed("ann:1", "pipelines", said)
    assert keeping.opened("ann:1", "pipelines", stored) == said
    assert b"Quillfeather" not in stored and len(stored) < 1000
    if key:
        assert keeping.opened("bob:1", "pipelines", stored) is None and keeping.opened("ann:1", "test_sets.body", stored) is None
    assert keeping.opened_bytes("ann:1", "x", keeping.closed_bytes("ann:1", "x", bytes(range(256)))) == bytes(range(256))


def test_what_does_not_open_is_nothing_and_no_error(monkeypatch):
    monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
    stored = keeping.closed("ann:1", "pipelines", SECRET)
    for damaged in (b"", b"\x00", b"\x00rubbish", stored[:-1], stored[:-1] + b"x", keeping.closed_bytes("ann:1", "pipelines", b"no json")):
        assert keeping.opened("ann:1", "pipelines", damaged) is None
    monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
    assert keeping.opened("ann:1", "pipelines", stored) is None


def test_the_name_of_a_text_does_not_say_which_text_it_is(key):
    name = keeping.stand_in("doc_0123")
    assert name == keeping.stand_in("doc_0123") != keeping.stand_in("doc_0124") and len(name) <= 80
    assert (name == "doc_0123") is not key


# ---- An account that goes ---- #


def _rows(user_id: Any, mark: str) -> List[Any]:
    """One row in each table that can hold something of an account. ``user_id`` None: of the files that everyone may read."""
    body = keeping.closed(mark, "any", SECRET)
    rows: List[Any] = [
        SourceText(document=f"doc_{mark}", user_id=user_id, at=1, body=body),
        PassagePart(user_id=user_id or "", set_key="s", document=f"doc_{mark}", n=0, made_from="h", start=0, passages=1, used_at=1, body=body),
    ]
    if user_id:
        rows += [
            SavedPipeline(user_id=user_id, id="p", rev=1, at=1, in_use=True, set_key="s", body=body),
            SavedTestSet(user_id=user_id, id="t", rev=1, at=1, head=body, body=body),
            SavedTestRun(user_id=user_id, id="r", test_set="t", rev=1, at=1, state="done", head=body, body=body),
        ]
    return rows


def _left() -> Dict[str, List[Any]]:
    with session_scope() as db:
        return {table.__tablename__: sorted(db.scalars(select(table.user_id)), key=str) for table in OWNED}


def test_a_deleted_account_leaves_none_of_it_and_takes_nobody_elses(database):
    with session_scope() as db:
        db.add_all([User(id=ANN, email="ann@example.com"), User(id=BOB, email="bob@example.com")])
        db.flush()
        db.add_all([*_rows(ANN, "ann"), *_rows(BOB, "bob"), *_rows(None, "shared"), Spent(day=func.current_date(), what="tokens_read", n=5)])
    assert _left()["passage_parts"] == ["", ANN, BOB] and _left()["pipelines"] == [ANN, BOB]
    with session_scope() as db:
        service.delete_account(db, ANN)
    assert _left() == {
        "source_texts": sorted([None, BOB], key=str), "passage_parts": ["", BOB],
        "pipelines": [BOB], "test_sets": [BOB], "test_runs": [BOB],
    }


def test_every_table_with_something_of_an_account_is_in_this_test():
    new = {name for name in ("source_texts", "pipelines", "passage_parts", "test_sets", "test_runs", "spent")}
    assert {table.__tablename__ for table in OWNED} == {name for name in new if "user_id" in Base.metadata.tables[name].columns}


@pytest.mark.skipif(bool(os.environ.get("RAG_TEST_DATABASE_URL")), reason="Postgres keeps no file to look into")
def test_nothing_of_it_is_left_on_the_disk_either(database, tmp_path, monkeypatch):
    """Without a key, where the words would be there to read but for the packing: so the bodies are looked for themselves."""
    monkeypatch.delenv("RAG_SECRET_KEY", raising=False)
    rows = _rows(ANN, "ann")
    body = rows[0].body
    with session_scope() as db:
        db.add(User(id=ANN, email="ann@example.com"))
        db.flush()
        db.add_all(rows)
    file = tmp_path / "test.db"
    assert file.read_bytes().count(body) >= len(rows)
    with session_scope() as db:
        service.delete_account(db, ANN)
    assert body not in file.read_bytes()
