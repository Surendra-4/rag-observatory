"""Pipelines of an account over the API, and that nobody gets at those of another: someone else's id answers exactly as one
that never was. Then saving, changing with ``rev``, the one in use, and how many an account may have.

Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, Iterator, List

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import select

import src.rag_pipeline as rag_pipeline
from src.api.app import create_app
from src.config import reset_settings_cache
from src.db.models import PassagePart, SavedPipeline, UsageEvent
from src.db.session import reset_engine, session_scope
from src.pipelines import store
from src.pipelines.spec import Pipeline
from src.providers import reset_secret_store
from tests.pipelines_run_parts import LONGER, LONGEST, SHORT, Parts, WordEmbedder, put_all_in_place, words

API = "/api/v1"
WORD = "-".join(["made", "up", "word"])  # what everyone here signs in with
SECRET = "Quillfeather"

Headers = Dict[str, str]
Start = Callable[..., TestClient]


@pytest.fixture
def parts(monkeypatch) -> Parts:
    return put_all_in_place(monkeypatch)


@pytest.fixture
def start(tmp_path, monkeypatch, database_url, parts) -> Iterator[Start]:
    clients: List[TestClient] = []
    monkeypatch.setattr(rag_pipeline, "Embedder", WordEmbedder)

    def _start(**env: str) -> TestClient:
        for name, value in {
            "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_AUTH__REQUIRED": "true", "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_SECRET_KEY": Fernet.generate_key().decode(), "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"),
            "RAG_PIPELINES__ENABLED": "true", **env,
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_secret_store()
        client = TestClient(create_app())
        client.__enter__()
        clients.append(client)
        return client

    reset_engine()
    yield _start
    for client in clients:
        client.__exit__(None, None, None)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


def _join(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WORD})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _add(client: TestClient, who: Headers, text: str, name: str = "a.txt") -> str:
    r = client.post(f"{API}/ingest/text", headers=who, json={"documents": [text], "metadatas": [{"document_name": name}]})
    assert r.status_code == 200, r.text
    return next(d["doc_id"] for d in client.get(f"{API}/documents", headers=who).json()["documents"] if d["document_name"] == name)


def _save(client: TestClient, who: Headers, pipeline: Any = None, name: str = "Mine") -> Dict[str, Any]:
    r = client.post(f"{API}/pipelines", headers=who, json={"name": name, "pipeline": pipeline or {}})
    assert r.status_code == 201, r.text
    return r.json()["entry"]


def _make(client: TestClient, who: Headers, id_: str) -> Dict[str, Any]:
    """Until it is ready."""
    for _ in range(50):
        r = client.post(f"{API}/pipelines/{id_}/make", headers=who)
        assert r.status_code == 200, r.text
        if r.json()["state"] != "making":
            return r.json()
    raise AssertionError("it never ends")


def _list(client: TestClient, who: Headers) -> List[Dict[str, Any]]:
    r = client.get(f"{API}/pipelines", headers=who)
    assert r.status_code == 200, r.text
    return r.json()["pipelines"]


def _without_the_request(answer: Any) -> Any:
    return answer.status_code, {key: value for key, value in answer.json().items() if key != "request_id"}


# --------------------------------------------------------------------------- #
# Someone else's
# --------------------------------------------------------------------------- #

#: Every way to name a pipeline.
NAMING = {
    "PUT": lambda c, who, id_: c.put(f"{API}/pipelines/{id_}", headers=who, json={"rev": 1, "name": "Taken"}),
    "PUT in use": lambda c, who, id_: c.put(f"{API}/pipelines/{id_}", headers=who, json={"rev": 1, "in_use": True}),
    "PUT an old rev": lambda c, who, id_: c.put(f"{API}/pipelines/{id_}", headers=who, json={"rev": 99, "name": "Taken"}),
    "DELETE": lambda c, who, id_: c.delete(f"{API}/pipelines/{id_}", headers=who),
    "make": lambda c, who, id_: c.post(f"{API}/pipelines/{id_}/make", headers=who),
    "search": lambda c, who, id_: c.post(f"{API}/search", headers=who, json={"query": "w0000001", "pipeline": id_}),
    "ask": lambda c, who, id_: c.post(f"{API}/ask", headers=who, json={"query": "w0000001", "pipeline": id_}),
    "ask, streamed": lambda c, who, id_: c.post(f"{API}/ask", headers=who, json={"query": "w0000001", "pipeline": id_, "stream": True}),
}


@pytest.mark.parametrize("way", sorted(NAMING))
@pytest.mark.parametrize("cut", ["as the site does", "in its own way"])
def test_someone_elses_pipeline_answers_as_one_that_never_was(start, way, cut):
    client = start()
    ann, bob = _join(client, "ann"), _join(client, "bob")
    _add(client, ann, words(60))
    _add(client, bob, words(60, first=1000), name="b.txt")
    hers = _save(client, ann, SHORT if cut == "in its own way" else {}, name=SECRET)
    assert _make(client, ann, hers["id"])["state"] == "ready"
    before = _list(client, ann)

    as_hers, as_none = NAMING[way](client, bob, hers["id"]), NAMING[way](client, bob, "0" * 32)
    assert _without_the_request(as_hers) == _without_the_request(as_none)
    assert as_hers.status_code == 404 and as_hers.json()["code"] == "not_found"
    assert SECRET not in as_hers.text and hers["id"] not in as_hers.text
    assert _list(client, ann) == before and _list(client, bob) == []


#: Every way to name a file inside a pipeline.
NAMING_A_FILE = {
    "POST": lambda c, who, pipeline, own: c.post(f"{API}/pipelines", headers=who, json={"name": "Mine", "pipeline": pipeline}),
    "PUT": lambda c, who, pipeline, own: c.put(f"{API}/pipelines/{own}", headers=who, json={"rev": 1, "pipeline": pipeline}),
    "check": lambda c, who, pipeline, own: c.post(f"{API}/pipelines/check", headers=who, json={"pipeline": pipeline}),
    "draft": lambda c, who, pipeline, own: c.post(f"{API}/search", headers=who, json={"query": "w0000001", "draft": pipeline}),
}


@pytest.mark.parametrize("way", sorted(NAMING_A_FILE))
def test_someone_elses_file_inside_a_pipeline_answers_as_one_that_never_was(start, way):
    client = start()
    ann, bob = _join(client, "ann"), _join(client, "bob")
    hers = _add(client, ann, words(60), name=f"{SECRET}.txt")
    his = _add(client, bob, words(60, first=1000), name="b.txt")
    own = _save(client, bob)["id"]

    def ask(doc_id: str) -> Any:
        return NAMING_A_FILE[way](client, bob, {"searching": {"only": {"documents": [his, doc_id]}}}, own)

    as_hers, as_none = ask(hers), ask("doc_" + "0" * 16)
    assert _without_the_request(as_hers) == _without_the_request(as_none)
    assert SECRET not in as_hers.text
    if way == "check":  # it names what is wrong, with the field, and is no error itself
        assert [problem["field"] for problem in as_hers.json()["problems"]] == ["searching.only.documents"]
    else:
        assert (as_hers.status_code, as_hers.json()["code"]) == (404, "not_found")
    assert ask(his).status_code in (200, 201)


def test_someone_elses_file_in_the_files_to_look_in_finds_nothing_as_ever(start):
    client = start()
    ann, bob = _join(client, "ann"), _join(client, "bob")
    hers = _add(client, ann, words(60))
    _add(client, bob, words(60, first=1000), name="b.txt")
    own = _save(client, bob)["id"]
    for doc_id in (hers, "doc_" + "0" * 16):
        r = client.post(f"{API}/search", headers=bob, json={"query": "w0000001", "pipeline": own, "document_ids": [doc_id]})
        assert r.status_code == 200 and r.json()["results"] == []


@pytest.mark.parametrize("cut", [{}, SHORT], ids=["the library", "a set"])
def test_nothing_of_another_account_is_found_counted_or_named(start, cut):
    client = start()
    ann, bob = _join(client, "ann"), _join(client, "bob")
    _add(client, ann, f"{words(200)} {SECRET}", name=f"{SECRET}.txt")
    _add(client, bob, words(30, first=1000), name="b.txt")
    of_ann, of_bob = _save(client, ann, cut)["id"], _save(client, bob, cut)["id"]
    assert _make(client, ann, of_ann)["made"] > _make(client, bob, of_bob)["made"] > 0

    [entry] = _list(client, bob)
    checked = client.post(f"{API}/pipelines/check", headers=bob, json={"pipeline": cut}).json()
    assert checked["passages"] == _make(client, bob, of_bob)["of"] == _make(client, bob, of_bob)["made"]
    found = client.post(f"{API}/search", headers=bob, json={"query": f"{SECRET} w0000001", "pipeline": of_bob, "return_steps": True, "k": 20})
    assert found.status_code == 200 and {r["document_name"] for r in found.json()["results"]} == {"b.txt"}
    for text in (found.text.replace(f'"query":"{SECRET} w0000001"', ""), str(entry), str(checked)):
        assert f"{SECRET}.txt" not in text and "w0000001 w0000002" not in text


def _stored_without_an_owner(client: TestClient, text: str, name: str) -> None:
    """A file as it was stored before files had owners."""
    client.app.state.pipeline.ingest_documents([text], metadatas=[{"document_name": name}])  # type: ignore[attr-defined]


def test_a_file_without_an_owner_is_in_the_admins_set_alone_and_a_private_one_in_its_owners(start):
    client = start(RAG_AUTH__ADMIN_EMAILS="ada@example.com")
    ada, bob = _join(client, "ada"), _join(client, "bob")
    _stored_without_an_owner(client, words(60), "old.txt")
    _add(client, ada, words(60, first=500), name="hers.txt")
    _add(client, bob, words(60, first=1000), name="his.txt")
    for who, names in ((ada, {"old.txt", "hers.txt"}), (bob, {"his.txt"})):
        id_ = _save(client, who, SHORT)["id"]
        _make(client, who, id_)
        r = client.post(f"{API}/search", headers=who, json={"query": "w0000001 w0000501 w0001001", "pipeline": id_, "k": 20})
        assert {result["document_name"] for result in r.json()["results"]} == names


def test_that_a_file_without_an_owner_was_cut_for_another_admin_already_is_not_told(start, parts):
    """The passages of a file without an owner are there for every admin once they are made. Whoever has not asked for them
    is not told: it would say that somebody else cuts files in just this way."""
    client = start(RAG_AUTH__ADMIN_EMAILS="ada@example.com,bob@example.com")
    ada, bob = _join(client, "ada"), _join(client, "bob")
    _stored_without_an_owner(client, words(60), "old.txt")
    checked = client.post(f"{API}/pipelines/check", headers=bob, json={"pipeline": SHORT}).json()
    _make(client, ada, _save(client, ada, SHORT)["id"])
    saved = _save(client, bob, SHORT)
    assert saved["set"] == {"state": "to_make", "made": 0, "of": None, "stale": 0}
    after = client.post(f"{API}/pipelines/check", headers=bob, json={"pipeline": SHORT}).json()
    assert {**after, "request_id": ""} == {**checked, "request_id": ""} and after["seconds"] > 0
    made = len(parts.made)
    assert _make(client, bob, saved["id"])["state"] == "ready" and len(parts.made) == made


# --------------------------------------------------------------------------- #
# One's own
# --------------------------------------------------------------------------- #


def test_a_pipeline_is_saved_changed_used_and_deleted(start):
    client = start()
    ann = _join(client, "ann")
    first = _save(client, ann, {"sent": {"count": 5}}, name="  Five  ")
    assert (first["name"], first["rev"], first["in_use"], first["pipeline"]["sent"]["count"]) == ("Five", 1, False, 5)
    assert first["set"] == {"state": "library", "made": 0, "of": None, "stale": 0}
    second = _save(client, ann, name="Plain")

    def change(entry: Dict[str, Any], **what: Any) -> Any:
        return client.put(f"{API}/pipelines/{entry['id']}", headers=ann, json={"rev": entry["rev"], **what})

    first = change(first, in_use=True).json()["entry"]
    second = change(second, in_use=True, name="Plainer").json()["entry"]
    assert [(p["name"], p["in_use"]) for p in _list(client, ann)] == [("Five", False), ("Plainer", True)]  # one at a time
    second = change(second, in_use=False).json()["entry"]
    assert not any(p["in_use"] for p in _list(client, ann))
    changed = change(first, pipeline={"sent": {"count": 7}}).json()["entry"]
    assert (changed["name"], changed["pipeline"]["sent"]["count"], changed["rev"]) == ("Five", 7, first["rev"] + 1)
    assert client.delete(f"{API}/pipelines/{first['id']}", headers=ann).json()["deleted"] is True
    assert [p["name"] for p in _list(client, ann)] == ["Plainer"]
    assert client.delete(f"{API}/pipelines/{first['id']}", headers=ann).status_code == 404


def test_the_list_is_in_the_order_they_were_made_in_also_within_one_second(start, monkeypatch):
    client = start()
    ann = _join(client, "ann")
    monkeypatch.setattr(store, "_now", lambda: 1_766_620_800)
    names = [f"P{n}" for n in range(8)]
    for name in names:
        _save(client, ann, name=name)
    assert [entry["name"] for entry in _list(client, ann)] == names


def test_the_list_says_what_the_site_does_what_can_be_chosen_and_how_many(start):
    client = start(RAG_PIPELINES__PER_ACCOUNT="5", RAG_CHUNKER__CHUNK_SIZE="600")
    answer = client.get(f"{API}/pipelines", headers=_join(client, "ann")).json()
    assert answer["most"] == 5 and answer["pipelines"] == []
    assert answer["server"]["cutting"]["size"] == 600 and answer["server"]["steps"]["mode"] == "straight"
    assert {"steps.straight", "answer.instructions", "answer.say_where_from"} <= set(answer["offered"])


def test_a_chat_model_that_takes_no_such_setting_is_not_offered_one_and_a_pipeline_that_has_it_is_told_and_works(start, monkeypatch):
    from src.pipelines.registry import OF_THE_CHAT_MODEL
    from src.providers import ChatModelConfig
    from src.providers.anthropic import AnthropicProvider
    from src.providers.ollama import OllamaProvider

    client = start()
    ann = _join(client, "ann")
    chance, length = {"answer": {"temperature": 0.2}}, {"answer": {"max_tokens": 256}}

    def notes(pipeline: Any) -> List[str]:
        r = client.post(f"{API}/pipelines/check", headers=ann, json={"pipeline": pipeline})
        assert r.status_code == 200 and r.json()["problems"] == [], r.text
        assert all(note["message"] == OF_THE_CHAT_MODEL[note["field"]] for note in r.json()["notes"])
        return [note["field"] for note in r.json()["notes"]]

    library = client.app.state.pipeline  # type: ignore[attr-defined]
    monkeypatch.setattr(library, "llm", AnthropicProvider(ChatModelConfig(provider="anthropic", model="a-model"), api_key=WORD))
    offered = client.get(f"{API}/pipelines", headers=ann).json()["offered"]
    assert not set(offered) & set(OF_THE_CHAT_MODEL) and "answer.instructions" in offered
    assert [notes(one) for one in ({}, chance, length, {"answer": {"temperature": 0.2, "max_tokens": 256}})] == [
        [], ["answer.temperature"], ["answer.max_tokens"], ["answer.temperature", "answer.max_tokens"]]
    assert _save(client, ann, chance)["pipeline"]["answer"]["temperature"] == 0.2  # it is kept: another chat model may take it

    monkeypatch.setattr(library, "llm", OllamaProvider(ChatModelConfig(provider="ollama", model="a-model")))
    assert set(OF_THE_CHAT_MODEL) <= set(client.get(f"{API}/pipelines", headers=ann).json()["offered"])
    assert notes(chance) == notes(length) == []


def test_an_exported_file_is_saved_as_it_is(start):
    client = start()
    ann = _join(client, "ann")
    file = {"format": "rag-observatory/pipeline", "version": 1, "name": "From a friend", "pipeline": Pipeline().model_dump(mode="json")}
    r = client.post(f"{API}/pipelines", headers=ann, json=file)
    assert r.status_code == 201 and r.json()["entry"]["name"] == "From a friend"
    assert client.post(f"{API}/pipelines", headers=ann, json={**file, "version": 2}).status_code == 422


def test_an_old_copy_does_not_overwrite_what_another_tab_saved(start):
    client = start()
    ann = _join(client, "ann")
    entry = _save(client, ann)
    path = f"{API}/pipelines/{entry['id']}"
    assert client.put(path, headers=ann, json={"rev": entry["rev"], "name": "First"}).status_code == 200
    late = client.put(path, headers=ann, json={"rev": entry["rev"], "name": "Second"})
    assert (late.status_code, late.json()["code"]) == (409, "changed_elsewhere")
    assert late.json()["message"].startswith("This pipeline was changed in another tab or on another device.")
    assert _list(client, ann)[0]["name"] == "First"


def test_there_are_only_so_many_and_a_deleted_one_makes_room(start):
    client = start(RAG_PIPELINES__PER_ACCOUNT="2")
    ann, bob = _join(client, "ann"), _join(client, "bob")
    entries = [_save(client, ann, name=f"P{n}") for n in range(2)]
    r = client.post(f"{API}/pipelines", headers=ann, json={"name": "P3", "pipeline": {}})
    assert (r.status_code, r.json()["code"]) == (409, "too_many_pipelines")
    assert r.json()["message"] == "An account can have up to 2 pipelines. Delete one first, or change one that you have."
    _save(client, bob)  # hers do not count for him
    client.delete(f"{API}/pipelines/{entries[0]['id']}", headers=ann)
    _save(client, ann, name="P3")


def test_names_and_settings_stand_in_no_column(start):
    client = start()
    ann = _join(client, "ann")
    doc_id = _add(client, ann, f"{words(60)} {SECRET}", name=f"{SECRET}.txt")
    entry = _save(client, ann, {**SHORT, "answer": {"add": f"Write like {SECRET}."}, "searching": {"only": {"documents": [doc_id]}}}, name=SECRET)
    _make(client, ann, entry["id"])
    with session_scope() as db:
        rows = [tuple(row) for table in (SavedPipeline, PassagePart) for row in db.execute(select(*table.__table__.columns))]
        assert len(rows) > 3
        for value in (value for row in rows for value in row):
            said = value if isinstance(value, bytes) else str(value).encode()
            assert SECRET.encode() not in said and doc_id.encode() not in said and b"w0000001" not in said


def test_one_that_was_sealed_with_another_key_is_left_alone_and_makes_room(start, monkeypatch):
    client = start(RAG_PIPELINES__PER_ACCOUNT="1")
    ann = _join(client, "ann")
    entry = _save(client, ann)
    monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
    assert _list(client, ann) == []
    r = client.post(f"{API}/search", headers=ann, json={"query": "x", "pipeline": entry["id"]})
    assert (r.status_code, r.json()["code"]) == (409, "unreadable")
    assert _save(client, ann, name="New")["name"] == "New"
    with session_scope() as db:
        assert len(db.scalars(select(SavedPipeline.id)).all()) == 2


def test_what_is_counted_is_that_one_was_saved_and_nothing_of_it(start):
    client = start()
    ann = _join(client, "ann")
    entry = _save(client, ann, SHORT, name=SECRET)
    entry = client.put(f"{API}/pipelines/{entry['id']}", headers=ann, json={"rev": 1, "name": "Other"}).json()["entry"]
    client.put(f"{API}/pipelines/{entry['id']}", headers=ann, json={"rev": 2, "in_use": True})  # that saves nothing
    _add(client, ann, words(100))
    made = _make(client, ann, entry["id"])["made"]
    with session_scope() as db:
        events = [tuple(row) for row in db.execute(
            select(UsageEvent.name, UsageEvent.kind, UsageEvent.n).where(UsageEvent.name.in_(["pipeline_saved", "set_made"])))]
    assert sorted(events) == [("pipeline_saved", None, None), ("pipeline_saved", None, None), ("set_made", None, made)]


@pytest.mark.parametrize("most, cuts", [(2, [SHORT, LONGER, LONGEST])])
def test_an_account_has_only_so_many_sets_and_one_that_goes_makes_room(start, most, cuts):
    client = start(RAG_PIPELINES__SETS_PER_ACCOUNT=str(most))
    ann, bob = _join(client, "ann"), _join(client, "bob")
    _add(client, ann, words(60))
    entries = [_save(client, ann, cut, name=f"P{n}") for n, cut in enumerate(cuts)]
    assert [_make(client, ann, entry["id"])["state"] for entry in entries] == ["ready", "ready", "no_room"]
    refused = _make(client, ann, entries[2]["id"])
    assert refused["why"] == (
        "An account can have passages made for 2 ways of cutting, and you have 2. "
        "Delete one of those pipelines first, or have it cut like another one."
    )
    assert _make(client, bob, _save(client, bob, LONGEST)["id"])["state"] == "ready"  # hers do not count for him
    client.delete(f"{API}/pipelines/{entries[0]['id']}", headers=ann)
    assert _make(client, ann, entries[2]["id"])["state"] == "ready"
