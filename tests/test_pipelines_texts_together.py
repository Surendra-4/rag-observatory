"""The real parts of ``texts`` and ``measures`` together: a file with marked words is replaced, and the marks go along."""

from __future__ import annotations

from typing import Any, Dict, List

import pytest

import tests.test_pipelines_texts as texts
from src.pipelines import registry
from src.pipelines.contracts import ink
from tests.test_add_again import API, MINE, _answer, _as_text, _book, _id, _library, _signup

server, serve, sqlite = texts.server, texts.serve, texts.sqlite  # its fixtures
LEASE = _book("Tides") + " The rent is 900 euros. Cats are allowed."
CHANGED = "A new first line. " + LEASE.replace(" Cats are allowed.", " No animals.")


def _set(client: Any, who: Dict[str, str], doc_id: str, *quotes: str) -> str:
    marks = [{"doc_id": doc_id, "quote": quote} for quote in quotes]
    made = _answer(client.post(f"{API}/evaluate/test-sets", headers=who, json={"name": "Mine", "questions": [
        {"id": "q1", "question": "What is the rent?", "marks": marks}]}))
    return made["entry"]["id"]


def _marks(client: Any, who: Dict[str, str], set_id: str) -> List[Dict[str, Any]]:
    return _answer(client.get(f"{API}/evaluate/test-sets/{set_id}", headers=who))["questions"][0]["marks"]


@pytest.mark.parametrize("add", ["text", "file", "job", "parts"])
@pytest.mark.parametrize("storage", ["database", "local"])
def test_marks_go_along(server, storage, add):
    client = server(storage)
    _signup(client, "admin")
    ann = _signup(client, "ann")
    _as_text(client, ann, LEASE)
    was = texts.compute_doc_id(LEASE, owner=_id(client, ann))
    set_id = _set(client, ann, was, "The rent is 900 euros.", "Cats are allowed.")
    rent, cats = _marks(client, ann, set_id)
    assert rent["start"] == ink(LEASE).index("Therentis900") and cats["start"] is not None
    answer = texts._changed(client, ann, was, CHANGED, add)
    now = answer["replaced"]["by"]
    rent, cats = _marks(client, ann, set_id)
    assert (rent["doc_id"], rent["start"]) == (now, ink(CHANGED).index("Therentis900"))
    assert (cats["doc_id"], cats["start"]) == (now, None)  # its words are gone
    _answer(client.delete(f"{API}/documents/{now}", headers=ann))
    assert [mark["start"] for mark in _marks(client, ann, set_id)] == [None, None]
    _answer(client.post(f"{API}/auth/delete", headers=ann, json={"password": MINE}))
    assert texts._rows() == [] == texts._rows(texts.PassagePart)


def test_someone_elses_file_answers_as_a_missing_one_on_every_route_that_reads_a_text(server):
    client = server("database")
    _signup(client, "admin")
    ann, bob = _signup(client, "ann"), _signup(client, "bob")
    _as_text(client, ann, LEASE)
    hers = texts.compute_doc_id(LEASE, owner=_id(client, ann))
    for path, body in (("/evaluate/find", {"quote": "The rent"}), ("/pipelines/cut", {})):
        said = [client.post(f"{API}{path}", headers=bob, json={**body, "doc_id": doc_id}) for doc_id in (hers, "doc_0000000000000000")]
        assert [r.status_code for r in said] == [404, 404]
        assert len({str({key: value for key, value in r.json().items() if key != "request_id"}) for r in said}) == 1
        assert client.post(f"{API}{path}", headers=ann, json={**body, "doc_id": hers}).status_code == 200
    assert registry.SEGMENTS_OF()(_library(client), hers, texts.Cleaning(), viewer=_id(client, bob)) is None
