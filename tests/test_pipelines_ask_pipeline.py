"""A saved conversation remembers which pipeline a turn was asked through, inside what is sealed.

Without a pipeline in a turn it is stored, byte for byte, as it was before there were any. Off, the server neither
reads the field, nor sends it, nor names it. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import json
from typing import Any, Callable, Dict, Iterator, List, Optional

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from src import conversations
from src.api.app import create_app
from src.config import reset_settings_cache
from src.db.models import SavedConversation
from src.db.session import reset_engine, session_scope
from src.providers import reset_secret_store

API = "/api/v1"
WORD = "-".join(["made", "up", "word"])  # what everyone here signs in with
TIDY = {"id": "0f" * 16, "name": "Tidy notes"}

Headers = Dict[str, str]
Start = Callable[..., TestClient]


class Library:
    """Stands in for the library: it has no passages."""

    library_notice = None

    def passages(self, viewer, chunk_ids):
        return {}


@pytest.fixture
def start(tmp_path, monkeypatch, database_url) -> Iterator[Start]:
    clients: List[TestClient] = []

    def _start(pipelines: bool = True, **env: str) -> TestClient:
        for name, value in {
            "DATABASE_URL": database_url,
            "RAG_STORAGE": "database",
            "RAG_EMBEDDER__ENGINE": "onnx",
            "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"),
            "RAG_LIMITS__ENABLED": "false",
            "RAG_PIPELINES__ENABLED": str(pipelines).lower(),
            **env,
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_secret_store()
        client = TestClient(create_app(init_pipeline=False))
        client.__enter__()
        client.app.state.pipeline = Library()  # type: ignore[attr-defined]
        clients.append(client)
        return client

    reset_engine()
    yield _start
    for client in clients:
        client.__exit__(None, None, None)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _join(client: TestClient, name: str = "ann") -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WORD})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _again(client: TestClient, name: str = "ann") -> Headers:
    r = client.post(f"{API}/auth/login", json={"email": f"{name}@example.com", "password": WORD})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _turn(id_: str, **more: Any) -> Dict[str, Any]:
    return {
        "id": id_, "question": "How long can guests stay?", "mode": "answer", "answer": "Three weeks [1].", "state": "done",
        "sources": [{"chunk_id": "doc:0:aaaa0001", "doc_id": "doc", "hybrid_score": 0.03, "vector_rank": 1}], **more,
    }


def _sync(client: TestClient, who: Headers, *turns: Dict[str, Any], have: Optional[Dict[str, int]] = None) -> Dict[str, Any]:
    changed = [{"id": "c1", "at": 1_000, "look_in": None, "turns": list(turns)}] if turns else []
    r = client.post(f"{API}/conversations/sync", headers=who, json={"have": have or {}, "changed": changed})
    assert r.status_code == 200, r.text
    return r.json()


def _body() -> bytes:
    with session_scope() as db:
        return bytes(db.scalars(select(SavedConversation.body)).one() or b"")


#: What the server stored for `_turn("t1")` before a turn could name a pipeline.
AS_EVER = (
    b'{"look_in":null,"turns":[{"id":"t1","question":"How long can guests stay?","mode":"answer","answer":"Three weeks [1].",'
    b'"state":"done","error":null,"cut_short":null,"search_query":null,"sources":[{"chunk_id":"doc:0:aaaa0001","doc_id":"doc",'
    b'"hybrid_score":0.03,"rrf_score":null,"vector_rank":1,"bm25_rank":null,"rerank_score":null}]}]}'
)


@pytest.mark.parametrize("pipelines", [False, True])
@pytest.mark.parametrize("sent", [{}, {"pipeline": None}])
def test_a_turn_without_a_pipeline_is_stored_byte_for_byte_as_ever(start, pipelines, sent):
    client = start(pipelines)
    who = _join(client)
    _sync(client, who, _turn("t1", **sent))
    assert _body() == AS_EVER
    [talk] = _sync(client, who)["conversations"]
    assert "pipeline" not in talk["turns"][0]


def test_a_turn_says_which_pipeline_it_was_asked_through_on_every_device(start):
    client = start()
    who = _join(client)
    have = _sync(client, who, _turn("t1"))["saved"]
    _sync(client, who, _turn("t2", pipeline=TIDY), have=have)
    [talk] = _sync(client, who)["conversations"]
    assert [turn.get("pipeline") for turn in talk["turns"]] == [None, TIDY]
    # The turn that has none is stored as it was, and the other has the one field more.
    stored = json.loads(_body())["turns"]
    assert stored[0] == json.loads(AS_EVER)["turns"][0]
    assert stored[1] == {**stored[0], "id": "t2", "pipeline": TIDY}


def test_its_name_is_inside_what_is_sealed(start):
    client = start(RAG_SECRET_KEY="a" * 40)
    who = _join(client)
    _sync(client, who, _turn("t1", pipeline=TIDY))
    assert b"Tidy" not in _body() and TIDY["id"].encode() not in _body()
    with session_scope() as db:
        others = [row for row in db.execute(select(SavedConversation.id, SavedConversation.rev, SavedConversation.at)).one()]
    assert "Tidy" not in str(others)
    [talk] = _sync(client, who)["conversations"]
    assert talk["turns"][0]["pipeline"] == TIDY


def test_a_name_that_is_too_long_is_cut_and_holds_up_nothing(start):
    client = start()
    who = _join(client)
    _sync(client, who, _turn("t1", pipeline={"id": "p" * 500, "name": "n" * 500}))
    [talk] = _sync(client, who)["conversations"]
    assert talk["turns"][0]["pipeline"] == {"id": "p" * 64, "name": "n" * 100}


def test_off_the_field_is_not_read_not_sent_and_not_named(start):
    client = start()
    who = _join(client)
    have = _sync(client, who, _turn("t1", pipeline=TIDY))["saved"]

    off = start(False)
    who = _again(off)
    [talk] = _sync(off, who)["conversations"]
    assert "pipeline" not in talk["turns"][0]
    for wrong in (TIDY, 5, "p1", {"name": ["x"]}):  # as any field that the server does not know
        have = _sync(off, who, _turn(f"t{id(wrong)}", pipeline=wrong), have=have)["saved"]
    described = off.app.openapi()["components"]["schemas"]  # type: ignore[attr-defined]
    assert "AskedThrough" not in described
    assert all("pipeline" not in described[model]["properties"] for model in ("SentTurn", "SavedTurn"))

    # What was stored before stays: it is said again once there are pipelines again.
    on = start()
    [talk] = _sync(on, _again(on))["conversations"]
    assert [turn.get("pipeline") for turn in talk["turns"]] == [TIDY, None, None, None, None]
    described = on.app.openapi()["components"]["schemas"]  # type: ignore[attr-defined]
    assert "pipeline" in described["SentTurn"]["properties"] and "pipeline" in described["SavedTurn"]["properties"]


def test_a_long_conversation_makes_room_by_all_that_is_stored(start, monkeypatch):
    """A name takes room like any other word, and the last turn always keeps it."""
    monkeypatch.setattr(conversations, "KEEP_CHARS", 400)
    client = start()
    who = _join(client)
    _sync(client, who, *(_turn(f"t{n}", pipeline=TIDY) for n in range(5)))
    [talk] = _sync(client, who)["conversations"]
    assert len(talk["turns"]) < 5 and talk["turns"][-1]["pipeline"] == TIDY
