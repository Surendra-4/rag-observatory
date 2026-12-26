"""The whole way with the real parts and the real model: files come in over the API, a pipeline of every way of cutting makes
its passages of them, and a question finds the right one. It runs once the packages ``texts``, ``cuts``, ``models`` and
``search`` are there. Postgres with ``RAG_TEST_DATABASE_URL``."""

from __future__ import annotations

from typing import Any, Dict, Iterator, List, Tuple

import numpy as np
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from src.api.app import create_app
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.models import PassagePart, UsageEvent
from src.db.session import reset_engine, session_scope
from src.pipelines import registry, sets
from src.pipelines.contracts import ink
from src.pipelines.keeping import stand_in
from src.pipelines.spec import Cleaning, upgrade
from src.providers import reset_secret_store

PARTS = (registry.SEGMENTS_OF, registry.CUT_UP, registry.IN_FRONT, registry.VECTORISE, registry.WORD_INDEX)
pytestmark = [
    pytest.mark.skipif(any(part.if_there() is None for part in PARTS), reason="the other packages are not there yet"),
    pytest.mark.skipif(not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first"),
]

API = "/api/v1"
WORD = "-".join(["made", "up", "word"])
LEASE = """# The lease

It begins on 1 March 2024 and runs for two years. Either side can end it with three months' notice, in writing.

## Rent

The rent is 900 euros. It is due on the first day of each month and goes to the account named below. If it comes late three
times in a row, the landlord may end the lease.

## Animals

Cats are allowed. Dogs need the consent of the landlord, who may not refuse it without a reason. Snakes, spiders and other
animals that can hurt people are not allowed at all.

## Repairs

Small repairs up to 100 euros are paid by the tenant. All others are for the landlord to pay, who has to be told of the damage
within a week. The heating is looked at once a year, in autumn, and the tenant has to let the engineer in.
"""
NOTES = (
    "Maria called about the boiler on Monday. It makes a noise like a kettle and the water stays cold. The engineer comes on Thursday "
    "between nine and eleven. He said that the pump is broken and that a new one costs 340 euros. We asked the landlord to pay, since it is "
    "more than a small repair. The garden gate does not close any more. Somebody has to oil the hinges before the winter."
)
CUTS: Dict[str, Dict[str, Any]] = {
    "whole sentences": {"cutting": {"by": "sentences", "size": 300, "overlap": 30}},
    "length": {"cutting": {"by": "length", "size": 200, "overlap": 20}},
    "breaks": {"cutting": {"by": "breaks", "size": 300, "overlap": 0}},
    "headings": {"cutting": {"by": "headings", "size": 500, "overlap": 0}},
    "meaning": {"cutting": {"by": "meaning", "size": 400}},
    "small and large": {"cutting": {"by": "sentences", "size": 200, "overlap": 0, "large": {"size": 1000, "swap": "always"}}},
    "names in front": {"cutting": {"by": "headings", "size": 300, "overlap": 0}, "vectors": {"in_front": ["name", "heading"]}},
    "tidied": {"cleaning": {"tidy": True}, "cutting": {"by": "sentences", "size": 300, "overlap": 0}},
}

Headers = Dict[str, str]


@pytest.fixture
def server(tmp_path, monkeypatch, database_url) -> Iterator[Tuple[TestClient, Headers]]:
    for name, value in {
        "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_SECRET_KEY": Fernet.generate_key().decode(),
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"), "RAG_PIPELINES__ENABLED": "true",
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_secret_store()
    reset_engine()
    with TestClient(create_app()) as client:
        r = client.post(f"{API}/auth/signup", json={"email": "ann@example.com", "password": WORD})
        yield client, {"Authorization": f"Bearer {r.json()['access_token']}"}
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _add(client: TestClient, who: Headers, name: str, text: str) -> str:
    r = client.post(f"{API}/ingest/files", headers=who, files=[("files", (name, text.encode()))])
    assert r.status_code == 200, r.text
    return next(d["doc_id"] for d in client.get(f"{API}/documents", headers=who).json()["documents"] if d["document_name"] == name)


def _make(client: TestClient, who: Headers, pipeline: Dict[str, Any], name: str) -> str:
    r = client.post(f"{API}/pipelines/check", headers=who, json={"pipeline": pipeline})
    assert r.status_code == 200 and r.json()["problems"] == [], r.text
    r = client.post(f"{API}/pipelines", headers=who, json={"name": name, "pipeline": pipeline})
    assert r.status_code == 201, r.text
    id_ = r.json()["entry"]["id"]
    _until_ready(client, who, id_)
    return id_


def _until_ready(client: TestClient, who: Headers, id_: str) -> Dict[str, Any]:
    for _ in range(50):
        r = client.post(f"{API}/pipelines/{id_}/make", headers=who)
        assert r.status_code == 200, r.text
        if r.json()["state"] == "ready":
            return r.json()
        assert r.json()["state"] == "making", r.text
    raise AssertionError("it never ends")


def test_every_way_of_cutting_from_the_file_to_the_answer(server):
    client, who = server
    files = {_add(client, who, "lease.md", LEASE): "lease.md", _add(client, who, "notes.txt", NOTES): "notes.txt"}
    library = client.app.state.pipeline  # type: ignore[attr-defined]
    [user_id] = library._library.owned
    whole = {}
    for doc_id in files:
        source = registry.SEGMENTS_OF()(library, doc_id, Cleaning(), viewer=user_id)
        assert source is not None and source.text == "read"
        whole[doc_id] = "".join(ink(segment.text) for segment in source.segments)
    for name, pipeline in CUTS.items():
        id_ = _make(client, who, pipeline, name)
        made = sets.sets_of(library).made(library, library._library, user_id, upgrade(pipeline))
        assert made is not None and set(made.documents) == set(files) and not made.missing, name
        assert np.allclose(np.linalg.norm(made.vectors, axis=1), 1), name
        for text, document, (start, end) in zip(made.texts, made.documents, made.places):
            assert whole[document][start:end] == ink(text), name  # each stands where it says
        found = client.post(f"{API}/search", headers=who, json={"query": "How much does the new pump cost?", "pipeline": id_, "k": 3})
        assert found.status_code == 200, found.text
        assert any("340 euros" in result["text"] for result in found.json()["results"]), name
        about_dogs = client.post(f"{API}/search", headers=who, json={"query": "May I have a dog?", "pipeline": id_, "k": 3}).json()["results"]
        assert any("Dogs need the consent" in result["text"] for result in about_dogs), name
        if name == "small and large":
            assert max(len(result["text"]) for result in about_dogs) > 200  # what is sent is larger than what was found
        client.delete(f"{API}/pipelines/{id_}", headers=who)
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(PassagePart)) == 0


def test_a_file_that_is_added_and_one_that_is_deleted(server):
    client, who = server
    lease = _add(client, who, "lease.md", LEASE)
    id_ = _make(client, who, CUTS["length"], "Mine")
    _add(client, who, "notes.txt", NOTES)
    [entry] = client.get(f"{API}/pipelines", headers=who).json()["pipelines"]
    assert entry["set"]["state"] == "ready" and entry["set"]["stale"] == 1
    _until_ready(client, who, id_)
    with session_scope() as db:
        counted: List[int] = list(db.scalars(select(UsageEvent.n).where(UsageEvent.name == "set_made").order_by(UsageEvent.n)))
        made = db.scalar(select(func.sum(PassagePart.passages)).where(PassagePart.n >= 0))
    assert len(counted) == 2 and sum(counted) == made  # of the second file alone, the second time
    assert client.delete(f"{API}/documents/{lease}", headers=who).status_code == 200
    with session_scope() as db:
        assert db.scalar(select(func.count()).select_from(PassagePart).where(PassagePart.document == stand_in(lease))) == 0
    results = client.post(f"{API}/search", headers=who, json={"query": "dogs", "pipeline": id_, "k": 9}).json()["results"]
    assert {result["document_name"] for result in results} == {"notes.txt"}
