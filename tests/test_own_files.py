"""Whose files are whose.

Where people have accounts every file belongs to the account that adds it. Nobody adds one for everyone, and no account
removes another's, the admin's included. A file without an owner that is already stored (from before) is the admin's own:
to a member it is as if it were not there. Where nobody signs in there are no accounts, and every file is everyone's.

Hosted storage unless a test says otherwise; Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import event as on
from sqlalchemy import select, update

import src.api.ratelimit as ratelimit
import src.rag_pipeline as rag_pipeline
from src.api.app import create_app
from src.api.routes.export import _names
from src.cache.keys import CacheKeys
from src.config import reset_settings_cache
from src.database_store import SEALED
from src.db.models import Chunk, PassagePart, SourceText, UsageEvent, UsageOff
from src.db.session import get_engine, reset_engine, session_scope
from src.faiss_store import FAISSVectorStore
from src.identity import compute_doc_id
from src.indexing import IndexProfile
from src.pipelines import keeping
from src.providers import reset_secret_store
from tests.pipelines.standins import put_in_place
from tests.pipelines_run_parts import SHORT, Parts, WordEmbedder, put_all_in_place, words
from tests.test_evaluation_suggest import Quoting

API = "/api/v1"
WORD = "-".join(["made", "up", "word"])  # what everyone here signs in with
REFUSED = "Files belong to the account that adds them."

# What everyone's files say, and the names they go by. No word of one is in another.
OLD = "The harbour office kept a ledger of marmalade jars."  # stored without an owner
MINE = "The lighthouse keeper paints the railing each spring."  # the admin's
ANNS = "Ann flew a zeppelin over the quarry on Tuesday."
BOBS = "Bob keeps two camels behind the bakery."
NEW = "Otters use flat stones to open mussels."
BOOK = words(60)  # without an owner, and long enough for a pipeline to cut it its own way
HERS = words(60, first=1000)
HIS = words(60, first=2000)
LONG = words(300, first=5000)  # a file of several passages

Headers = Dict[str, str]
Start = Callable[..., TestClient]


class Shorter(WordEmbedder):
    """Another embedding model: its vectors are half as long."""

    dimension = WordEmbedder.dimension // 2

    def encode(self, texts: Any, **how: Any) -> Any:
        return super().encode(texts, **how)[:, : self.dimension]


@pytest.fixture
def parts(monkeypatch) -> Parts:
    return put_all_in_place(monkeypatch)


@pytest.fixture
def start(tmp_path, monkeypatch, database_url, parts) -> Iterator[Start]:
    """A server people sign in to, with pipelines and stored passages that are sealed. Hosted ones share one database,
    like instances of one site; a ``local`` one keeps files on disk and runs jobs."""
    clients: List[TestClient] = []
    key = Fernet.generate_key().decode()

    def _start(storage: str = "database", embedder: type = WordEmbedder, **env: str) -> TestClient:
        monkeypatch.setattr(rag_pipeline, "Embedder", embedder)
        for name, value in {
            "DATABASE_URL": database_url, "RAG_STORAGE": storage, "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_SECRET_KEY": key, "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"),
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


def _login(client: TestClient, name: str) -> Headers:
    r = client.post(f"{API}/auth/login", json={"email": f"{name}@example.com", "password": WORD})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _people(client: TestClient) -> List[Headers]:
    """The admin (the first account) and two members."""
    return [_join(client, name) for name in ("admin", "ann", "bob")]


def _id(client: TestClient, who: Headers) -> str:
    return client.get(f"{API}/auth/me", headers=who).json()["user"]["id"]


def _pipeline(client: TestClient) -> Any:
    return client.app.state.pipeline  # type: ignore[attr-defined]


def _named(text: str) -> str:
    return {OLD: "Quince ledger.txt", MINE: "Zephyr railing.txt", ANNS: "Zeppelin diary.txt", BOBS: "Camel notes.txt",
            NEW: "Otter notes.txt", BOOK: "Quillfeather book.txt", HERS: "Her long file.txt",
            HIS: "His long file.txt", LONG: "Ann's long file.txt"}.get(text, "Another.txt")


def _without_owner(client: TestClient, *texts: str) -> List[str]:
    """Files as they are stored from a time before they had owners. Their ids."""
    _pipeline(client).ingest_documents(list(texts), metadatas=[{"document_name": _named(text)} for text in texts])
    return [compute_doc_id(text) for text in texts]


def _add(client: TestClient, who: Headers, text: str, **more: Any) -> Any:
    body = {"documents": [text], "metadatas": [{"document_name": _named(text)}], "reset": False, **more}
    return client.post(f"{API}/ingest/text", headers=who, json=body)


def _added(client: TestClient, who: Headers, text: str, **more: Any) -> Dict[str, Any]:
    r = _add(client, who, text, **more)
    assert r.status_code == 200, r.text
    return r.json()


def _send(client: TestClient, who: Headers, route: str, text: str, tmp_path: Path, **how: bool) -> Any:
    """Add ``text`` by one of the routes that add. Of an upload in parts the last answer, and of a job what came of it."""
    name = _named(text)
    if route == "text":
        return _add(client, who, text, **how)
    form = {key: str(value).lower() for key, value in how.items()}
    if route in ("files", "job"):
        form["background"] = str(route == "job").lower()
        return client.post(f"{API}/ingest/files", headers=who, data=form, files={"files": (name, text.encode())})
    if route == "paths":
        path = tmp_path / name
        path.write_text(text, encoding="utf-8")
        return client.post(f"{API}/ingest/paths", headers=who, json={"paths": [str(path)], "reset": False, **how})
    assert route == "parts"
    r = client.post(f"{API}/ingest/uploads", headers=who, json={"filename": name, "size": len(text.encode())})
    assert r.status_code == 201, r.text
    upload = r.json()["upload_id"]
    assert client.put(f"{API}/ingest/uploads/{upload}/parts/0", headers=who, content=text.encode()).status_code == 200
    return client.post(f"{API}/ingest/uploads/{upload}/finish", headers=who, json=how)


def _finished(client: TestClient, who: Headers, answer: Any) -> Dict[str, Any]:
    assert answer.status_code == 202, answer.text
    for _ in range(600):
        job = client.get(f"{API}/ingest/jobs/{answer.json()['job']['job_id']}", headers=who).json()["job"]
        if job["status"] in ("succeeded", "failed"):
            assert job["status"] == "succeeded", job
            return job["result"]
        time.sleep(0.05)
    raise AssertionError("the job never ends")


def _wipe(client: TestClient, who: Headers) -> Any:
    return client.delete(f"{API}/index?confirm=true", headers=who)


def _list(client: TestClient, who: Headers) -> Dict[str, Dict[str, Any]]:
    r = client.get(f"{API}/documents", headers=who)
    assert r.status_code == 200, r.text
    return {doc["document_name"]: doc for doc in r.json()["documents"]}


def _found(client: TestClient, who: Headers, query: str, **more: Any) -> List[str]:
    r = client.post(f"{API}/search", headers=who, json={"query": query, "k": 10, **more})
    assert r.status_code == 200, r.text
    return [hit["text"] for hit in r.json()["results"]]


def _stored(client: TestClient) -> List[str]:
    """Every passage the server holds, read back from where it is kept."""
    return sorted(record["text"] for record in _pipeline(client)._open_default_store().records())


def _kept_texts() -> Dict[Optional[str], int]:
    """How many texts of files are kept, by whose they are."""
    with session_scope() as db:
        owners = list(db.scalars(select(SourceText.user_id)))
    return {owner: owners.count(owner) for owner in owners}


def _deleted(user_id: str) -> int:
    """The ``file_deleted`` events of an account."""
    with session_scope() as db:
        return len(list(db.scalars(select(UsageEvent.id).where(UsageEvent.user_id == user_id, UsageEvent.name == "file_deleted"))))


def _library_of_four(client: TestClient) -> List[Headers]:
    """A file without an owner, and one each of the admin, ann and bob."""
    admin, ann, bob = _people(client)
    _without_owner(client, OLD)
    for who, text in ((admin, MINE), (ann, ANNS), (bob, BOBS)):
        _added(client, who, text)
    return [admin, ann, bob]


# --------------------------------------------------------------------------- #
# The wipe
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("storage", ["database", "local"])
def test_the_admins_wipe_removes_the_admins_files_and_leaves_the_members(start, storage, caplog):
    client = start(storage)
    admin, ann, bob = _library_of_four(client)
    ids = {name: _id(client, who) for name, who in (("admin", admin), ("ann", ann), ("bob", bob))}
    assert _kept_texts() == {None: 1, ids["admin"]: 1, ids["ann"]: 1, ids["bob"]: 1}

    with caplog.at_level(logging.DEBUG):
        r = _wipe(client, admin)
    assert r.status_code == 200, r.text
    assert (r.json()["previous_chunks"], r.json()["not_cleaned"], r.json()["kept_of_others"]) == (2, 0, 2)
    assert _stored(client) == sorted([ANNS, BOBS]) and _list(client, admin) == {}
    assert set(_list(client, ann)) == {_named(ANNS)} and _found(client, ann, "zeppelin over the quarry") == [ANNS]
    assert _found(client, bob, "camels behind the bakery") == [BOBS]
    assert _kept_texts() == {ids["ann"]: 1, ids["bob"]: 1}
    assert (_deleted(ids["admin"]), _deleted(ids["ann"]), _deleted(ids["bob"])) == (2, 0, 0)
    said = [r.getMessage() for r in caplog.records]
    assert "Index reset: 2 files (2 passages) removed, 2 files of other accounts stayed" in said
    for text in (OLD, MINE, ANNS, BOBS):  # no name of a file in the log, and none of its words
        assert not [line for line in said if _named(text) in line or text in line]

    again = _wipe(client, admin)  # and a second one leaves them again
    assert (again.json()["previous_chunks"], again.json()["kept_of_others"]) == (0, 2)
    assert _stored(client) == sorted([ANNS, BOBS]) and _kept_texts() == {ids["ann"]: 1, ids["bob"]: 1}
    assert _deleted(ids["admin"]) == 2

    after = start(storage)  # and after a restart
    assert _found(after, _login(after, "ann"), "zeppelin") == [ANNS]


def test_a_wipe_with_nothing_of_anyone_elses_empties_the_library(start):
    client = start()
    admin, *_ = _people(client)
    _without_owner(client, OLD)
    _added(client, admin, MINE)
    r = _wipe(client, admin)
    assert (r.json()["previous_chunks"], r.json()["kept_of_others"]) == (2, 0)
    assert _stored(client) == [] and _kept_texts() == {} and _deleted(_id(client, admin)) == 2
    assert _found(client, admin, "harbour") == []
    _added(client, admin, NEW)
    assert _stored(client) == [NEW]


def test_a_member_cannot_replace_the_library(start, tmp_path):
    client = start()
    _, ann, _ = _library_of_four(client)
    for route in ("text", "files", "parts"):
        refused = _send(client, ann, route, NEW, tmp_path, reset=True)
        assert refused.status_code == 403 and refused.json()["message"].startswith("Only the admin account can replace")
    assert _send(client, ann, "paths", NEW, tmp_path, reset=True).status_code == 403
    assert _stored(client) == sorted([OLD, MINE, ANNS, BOBS]) and _deleted(_id(client, ann)) == 0


@pytest.mark.parametrize("storage", ["database", "local"])
def test_a_members_wipe_removes_their_own_files_alone_and_says_nothing_of_anyone_elses(start, storage, caplog):
    """Not another member's, not the admin's, not one without an owner (the admin's too). The answer tells a member no
    number of other people's files: 0, as where nobody signs in, whatever there is."""
    client = start(storage)
    admin, ann, bob = _library_of_four(client)
    _added(client, ann, NEW)
    ids = {name: _id(client, who) for name, who in (("admin", admin), ("ann", ann), ("bob", bob))}
    assert _kept_texts() == {None: 1, ids["admin"]: 1, ids["ann"]: 2, ids["bob"]: 1}

    with caplog.at_level(logging.DEBUG):
        r = _wipe(client, ann)
    assert r.status_code == 200, r.text
    assert (r.json()["previous_chunks"], r.json()["not_cleaned"], r.json()["kept_of_others"]) == (2, 0, 0)
    assert _stored(client) == sorted([OLD, MINE, BOBS]) and _list(client, ann) == {}
    assert _found(client, ann, "zeppelin over the quarry") == [] and _found(client, ann, "otters mussels") == []
    assert set(_list(client, admin)) == {_named(OLD), _named(MINE)} and set(_list(client, bob)) == {_named(BOBS)}
    assert OLD in _found(client, admin, "harbour office ledger") and _found(client, bob, "camels behind the bakery") == [BOBS]
    assert _kept_texts() == {None: 1, ids["admin"]: 1, ids["bob"]: 1}
    assert (_deleted(ids["admin"]), _deleted(ids["ann"]), _deleted(ids["bob"])) == (0, 2, 0)
    said = [r.getMessage() for r in caplog.records]
    assert "Index reset: 2 files (2 passages) removed, 3 files of other accounts stayed" in said  # the log, not the answer
    for text in (OLD, MINE, ANNS, NEW, BOBS):
        assert not [line for line in said if _named(text) in line or text in line]

    again = _wipe(client, ann)
    assert (again.status_code, again.json()["previous_chunks"], again.json()["kept_of_others"]) == (200, 0, 0)
    assert _stored(client) == sorted([OLD, MINE, BOBS]) and _deleted(ids["ann"]) == 2
    assert _wipe(client, admin).json()["kept_of_others"] == 1  # the admin is told: bob's file stayed


def test_a_members_wipe_clears_what_was_cached_for_them_and_nothing_cached_for_anyone_else(start):
    client = start("local", RAG_CACHE__BACKEND="memory")
    admin, ann, bob = _library_of_four(client)
    for who, query in ((admin, "lighthouse railing"), (ann, "zeppelin quarry"), (bob, "camels bakery")):
        assert _found(client, who, query)
    cached = _pipeline(client).cache._backend._store

    def of(who: Headers) -> List[str]:
        return sorted(key for key in cached if key.startswith(CacheKeys.of_account(_id(client, who))))

    admins, bobs = of(admin), of(bob)
    assert admins and bobs and of(ann) and any(ANNS in str(value) for _, value in cached.values())

    r = _wipe(client, ann)
    assert (r.status_code, r.json()["not_cleaned"]) == (200, 0), r.text
    assert of(ann) == [] and not [1 for _, value in cached.values() if ANNS in str(value)]
    assert (of(admin), of(bob)) == (admins, bobs)


def test_a_members_wipe_counts_where_adding_does_and_the_admin_is_never_refused(start, monkeypatch):
    """Deleting all one's files again and again is no way around the limit on adding, nor one to keep the server busy."""
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_800_000_000)  # so that no window ends between two requests
    client = start(RAG_LIMITS__ADDING="[2, 600]")
    admin, ann, _ = _people(client)
    _added(client, ann, ANNS)
    assert _wipe(client, ann).status_code == 200
    over = [_wipe(client, ann), _add(client, ann, NEW)]
    assert [r.status_code for r in over] == [429, 429]
    assert over[0].json()["message"].startswith("Too many changes to your files.")
    assert over[1].json()["message"].startswith("Too many files added.")
    assert _stored(client) == [] and all(_wipe(client, admin).status_code == 200 for _ in range(3))


@pytest.mark.parametrize("route, storage", [
    ("text", "database"), ("files", "database"), ("paths", "database"), ("parts", "database"), ("job", "local"),
    ("files", "local"),
])
def test_adding_with_reset_removes_the_admins_files_and_leaves_the_members(start, tmp_path, route, storage, caplog):
    client = start(storage)
    admin, ann, bob = _library_of_four(client)
    with caplog.at_level(logging.DEBUG):
        answer = _send(client, admin, route, NEW, tmp_path, reset=True)
        result = _finished(client, admin, answer) if route == "job" else answer.json()
        assert route == "job" or answer.status_code == 200, answer.text
    assert (result["chunks"], result["chunks_replaced"], result["not_cleaned"]) == (1, 2, 0)
    assert _stored(client) == sorted([ANNS, BOBS, NEW]) and set(_list(client, admin)) == {_named(NEW)}
    assert _found(client, ann, "zeppelin over the quarry") == [ANNS] and _found(client, admin, "otters mussels") == [NEW]
    ids = [_id(client, who) for who in (admin, ann, bob)]
    assert _kept_texts() == {ids[0]: 1, ids[1]: 1, ids[2]: 1}
    assert [_deleted(account) for account in ids] == [2, 0, 0]
    said = [r.getMessage() for r in caplog.records]
    assert "The library was replaced: 2 files (2 passages) removed, 2 files of other accounts stayed" in said
    assert not [line for line in said for text in (OLD, MINE, ANNS, BOBS) if _named(text) in line or text in line]


def test_the_admins_same_file_added_with_reset_counts_as_removed_and_added(start):
    client = start()
    admin, ann, _ = _people(client)
    _added(client, admin, MINE)
    _added(client, ann, ANNS)
    assert _added(client, admin, MINE, reset=True)["chunks_replaced"] == 1
    assert _stored(client) == sorted([ANNS, MINE]) and _deleted(_id(client, admin)) == 1


def test_nothing_is_counted_for_an_admin_with_counting_off(start):
    client = start()
    admin, ann, _ = _library_of_four(client)
    with session_scope() as db:
        db.add(UsageOff(user_id=_id(client, admin)))
    assert _wipe(client, admin).status_code == 200
    assert _deleted(_id(client, admin)) == 0 and _stored(client) == sorted([ANNS, BOBS])
    assert _added(client, admin, MINE)["chunks"] == 1
    assert _added(client, admin, NEW, reset=True)["chunks_replaced"] == 1
    assert _deleted(_id(client, admin)) == 0


# --------------------------------------------------------------------------- #
# Two servers on one database
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("how", ["wipe", "reset", "a member's wipe"])
@pytest.mark.parametrize("when", ["before the request", "after what is stored was looked at"])
def test_a_file_that_a_member_adds_on_another_server_meanwhile_stays(start, monkeypatch, how, when):
    one, two = start(), start()
    admin, ann, bob = _people(one)
    _added(one, bob if how == "a member's wipe" else admin, MINE)
    added: List[int] = []

    def ann_adds() -> None:
        added.append(_add(two, ann, ANNS).status_code)

    if when == "before the request":
        ann_adds()
    else:
        pipeline = _pipeline(one)
        real = pipeline._split

        def split(by: Optional[str]) -> Any:
            share = real(by)
            if not added:
                ann_adds()
            return share

        monkeypatch.setattr(pipeline, "_split", split)

    r = _add(one, admin, NEW, reset=True) if how == "reset" else _wipe(one, bob if how == "a member's wipe" else admin)
    assert r.status_code == 200, r.text
    assert added == [200]
    left = sorted([ANNS, NEW]) if how == "reset" else [ANNS]
    assert _stored(one) == left and _stored(two) == left
    assert _found(two, ann, "zeppelin") == [ANNS] and set(_list(one, ann)) == {_named(ANNS)}


# --------------------------------------------------------------------------- #
# What is made from files
# --------------------------------------------------------------------------- #


def test_named_indexes_and_the_cache_hold_nothing_of_what_went_and_serve_what_stayed(start):
    client = start("local", RAG_CACHE__BACKEND="memory")
    admin, ann, _ = _library_of_four(client)
    pipeline, manager = _pipeline(client), client.app.state.index_manager
    texts, ids, metadatas = pipeline.iter_chunk_records()
    for name, wanted in (("everything", {OLD, MINE, ANNS, BOBS}), ("members", {ANNS, BOBS})):
        rows = [at for at, text in enumerate(texts) if text in wanted]
        profile = IndexProfile(name=name, backend="faiss", index_type="flat", embedding_model=pipeline.embedder.model_name)
        manager.create_index(
            profile, [texts[i] for i in rows], pipeline.get_corpus_embeddings([ids[i] for i in rows]),
            [metadatas[i] for i in rows], [ids[i] for i in rows],
        )
    for who, query in ((admin, "harbour office ledger"), (admin, "lighthouse railing"), (ann, "zeppelin quarry")):
        assert _found(client, who, query)
    cached = pipeline.cache._backend._store
    assert any(OLD in str(value) or MINE in str(value) for _, value in cached.values())

    assert _wipe(client, admin).status_code == 200
    assert not manager.index_dir("everything").exists() and manager.index_dir("members").exists()
    assert not [1 for _, value in cached.values() if OLD in str(value) or MINE in str(value)]
    assert _found(client, ann, "zeppelin quarry") == [ANNS] and _found(client, admin, "harbour office ledger") == []
    switched = client.post(f"{API}/indexes/members/switch", headers=admin)
    assert switched.status_code == 200, switched.text
    assert _pipeline(client).active_index_name == "members"
    assert _found(client, ann, "zeppelin quarry") == [ANNS]  # through the index that stayed, and her own alone


# --------------------------------------------------------------------------- #
# A stored library that cannot be served
# --------------------------------------------------------------------------- #


def _sealed(start: Start, **env: str) -> TestClient:
    return start(RAG_DATABASE__ENCRYPT_PASSAGES="true", **env)


def _damage(text_of: str, client: TestClient, column: str) -> None:
    """Change one sealed row in the database, that of the passage ``text_of``."""
    store = _pipeline(client).vector_store
    row = store._stored_ids([next(cid for cid, text in zip(store.ids, store.documents) if text == text_of)])[-1]
    value: Any = {"embedding": b"0" * 64, "text": "AAAA", "details": {SEALED: "AAAA"}}[column]
    with session_scope() as db:
        changed = db.execute(update(Chunk).where(Chunk.chunk_id == row).values({column: value}))
        assert changed.rowcount == 1  # type: ignore[attr-defined]


@pytest.mark.parametrize("how", ["wipe", "reset"])
@pytest.mark.parametrize("column", ["embedding", "text"])
def test_a_passage_that_no_longer_opens_goes_and_the_other_members_stay(start, how, column):
    client = _sealed(start)
    admin, ann, bob = _library_of_four(client)
    _damage(ANNS, client, column)
    after = _sealed(start)
    admin, bob = _login(after, "admin"), _login(after, "bob")
    assert "could not be decrypted" in _pipeline(after).library_problem

    r = _wipe(after, admin) if how == "wipe" else _add(after, admin, NEW, reset=True)
    assert r.status_code == 200, r.text
    assert how == "reset" or r.json()["kept_of_others"] == 1
    assert _pipeline(after).library_problem is None
    assert _stored(after) == sorted([BOBS, *([NEW] if how == "reset" else [])])
    assert _found(after, bob, "camels") == [BOBS]
    assert _deleted(_id(after, admin)) == 3  # the admin's own two, and ann's one file, of which nothing is left
    assert _id(after, _login(after, "ann")) not in _kept_texts() and _id(after, bob) in _kept_texts()


def _kept_under(table: Any) -> set:
    """The names, as the table has them, of the files that something is kept of."""
    with session_scope() as db:
        return set(db.scalars(select(table.document).where(table.document != "")))


def _made_a_set(client: TestClient, who: Headers) -> None:
    """A pipeline of theirs that has cut their files its own way."""
    r = client.post(f"{API}/pipelines", headers=who, json={"name": "Mine", "pipeline": SHORT})
    assert r.status_code == 201, r.text
    for _ in range(50):
        made = client.post(f"{API}/pipelines/{r.json()['entry']['id']}/make", headers=who)
        assert made.status_code == 200, made.text
        if made.json()["state"] != "making":
            return
    raise AssertionError("it never ends")


@pytest.mark.parametrize("column", ["embedding", "text", "details"])
@pytest.mark.parametrize("how", ["wipe", "reset"])
def test_a_members_file_that_loses_a_passage_goes_whole_with_all_that_was_made_of_it(start, how, column, caplog):
    """Where the row still says which file it is of, by that; where it does not, by the place it leaves empty."""
    client = _sealed(start)
    admin, ann, bob = _people(client)
    for who, text in ((admin, MINE), (ann, LONG), (ann, ANNS), (bob, BOBS)):
        _added(client, who, text)
    _made_a_set(client, ann)
    lost, stays = (compute_doc_id(text, owner=_id(client, ann)) for text in (LONG, ANNS))
    passages = [r["text"] for r in _pipeline(client).chunk_records if r["metadata"]["document_id"] == lost]
    assert len(passages) >= 3
    assert {keeping.stand_in(lost), keeping.stand_in(stays)} <= _kept_under(SourceText) & _kept_under(PassagePart)
    _damage(passages[1], client, column)  # one passage, and not the last

    after = _sealed(start)
    admin, ann = _login(after, "admin"), _login(after, "ann")
    with caplog.at_level(logging.WARNING):
        r = _wipe(after, admin) if how == "wipe" else _add(after, admin, NEW, reset=True)
    assert r.status_code == 200, r.text
    assert how == "reset" or (r.json()["kept_of_others"], r.json()["not_cleaned"]) == (2, 0)
    assert _stored(after) == sorted([ANNS, BOBS, *([NEW] if how == "reset" else [])])  # no passage of it stays
    assert set(_list(after, ann)) == {_named(ANNS)}
    assert keeping.stand_in(lost) not in _kept_under(SourceText) | _kept_under(PassagePart)
    assert keeping.stand_in(stays) in _kept_under(SourceText) & _kept_under(PassagePart)
    assert _deleted(_id(after, admin)) == 2  # the admin's own, and the one that went whole
    assert ("could not be told to be of a file" in caplog.text) == (column == "details")


@pytest.mark.parametrize("key", ["another", "none"])
@pytest.mark.parametrize("how", ["wipe", "reset"])
def test_without_the_key_the_files_were_sealed_with_everything_goes(start, how, key):
    client = _sealed(start)
    _library_of_four(client)
    if key == "another":
        other = _sealed(start, RAG_SECRET_KEY=Fernet.generate_key().decode())
    else:  # with the option still on the server would not start at all
        other = start(RAG_SECRET_KEY="", RAG_DATABASE__ENCRYPT_PASSAGES="false")
    admin = _login(other, "admin")
    assert ("different key" if key == "another" else "no key") in _pipeline(other).library_problem

    r = _wipe(other, admin) if how == "wipe" else _add(other, admin, NEW, reset=True)
    assert r.status_code == 200, r.text
    assert _stored(other) == ([] if how == "wipe" else [NEW]) and _pipeline(other).library_problem is None
    assert how == "reset" or r.json()["kept_of_others"] == 0
    assert _kept_texts() == ({} if how == "wipe" else {_id(other, admin): 1})
    assert _deleted(_id(other, admin)) == 0  # nothing says how many files there were


def test_a_members_passages_that_are_not_sealed_stay_when_the_sealed_ones_cannot_be_opened(start):
    sealing = _sealed(start)
    admin, ann, _ = _people(sealing)
    _added(sealing, admin, MINE)
    plain = start(RAG_DATABASE__ENCRYPT_PASSAGES="false")  # the option turned off again: what comes now is stored as it is
    _added(plain, _login(plain, "ann"), ANNS)
    with session_scope() as db:
        assert ANNS in set(db.scalars(select(Chunk.text)))
    other = start(RAG_SECRET_KEY=Fernet.generate_key().decode())
    admin, ann = _login(other, "admin"), _login(other, "ann")
    assert "different key" in _pipeline(other).library_problem

    r = _wipe(other, admin)
    assert (r.status_code, r.json()["kept_of_others"]) == (200, 1), r.text
    assert _pipeline(other).library_problem is None and _stored(other) == [ANNS]
    assert _found(other, ann, "zeppelin") == [ANNS]
    # Nothing says which file the admin's rows were of, and what was kept of it is sealed with the other key: it goes
    # all the same. So does the other text sealed with that key, which nobody can read now.
    assert _kept_texts() == {}


def _row_of(text: str, client: TestClient) -> str:
    """The id the passage ``text`` is stored under in the database."""
    store = _pipeline(client).vector_store
    return store._stored_ids([next(cid for cid, said in zip(store.ids, store.documents) if said == text)])[-1]


def _rows() -> set:
    """The ids of every row of passages in the database, whether or not it opens."""
    with session_scope() as db:
        return set(db.scalars(select(Chunk.chunk_id)))


@pytest.mark.parametrize("column", ["embedding", "text", "details"])
def test_a_members_wipe_takes_nothing_that_cannot_be_read_unless_it_still_says_it_is_theirs(start, column):
    """A row that does not open may be anyone's. Of hers it takes one whose own record of whose it is still opens; another
    account's, and one without an owner, stay as they are, and so does the library's problem. That is the admin's way out."""
    client = _sealed(start)
    admin, ann, bob = _people(client)
    _without_owner(client, OLD)
    for who, text in ((admin, MINE), (ann, ANNS), (ann, NEW), (bob, BOBS)):
        _added(client, who, text)
    rows = {text: _row_of(text, client) for text in (OLD, MINE, ANNS, NEW, BOBS)}
    assert _rows() == set(rows.values())
    for text in (OLD, NEW, BOBS):  # one without an owner, one of hers, and bob's
        _damage(text, client, column)
    after = _sealed(start)
    ann = _login(after, "ann")
    assert _pipeline(after).library_problem

    r = _wipe(after, ann)
    assert (r.status_code, r.json()["kept_of_others"], r.json()["not_cleaned"]) == (200, 0, 0), r.text
    told = column != "details"  # where the row's record of what it is still opens
    assert _rows() == {rows[OLD], rows[MINE], rows[BOBS], *(() if told else (rows[NEW],))}
    assert _deleted(_id(after, ann)) == (2 if told else 1)
    assert _pipeline(after).library_problem
    kept = _kept_texts()
    assert None in kept and _id(after, _login(after, "bob")) in kept and (_id(after, ann) in kept) == (not told)


@pytest.mark.parametrize("key", ["another", "none"])
def test_without_the_key_the_files_were_sealed_with_a_members_wipe_takes_nothing(start, key):
    client = _sealed(start)
    _library_of_four(client)
    if key == "another":
        other = _sealed(start, RAG_SECRET_KEY=Fernet.generate_key().decode())
    else:
        other = start(RAG_SECRET_KEY="", RAG_DATABASE__ENCRYPT_PASSAGES="false")
    ann = _login(other, "ann")
    assert ("different key" if key == "another" else "no key") in _pipeline(other).library_problem
    before, kept = _rows(), _kept_texts()
    assert len(before) == 4 and len(kept) == 4

    r = _wipe(other, ann)
    assert (r.status_code, r.json()["previous_chunks"], r.json()["kept_of_others"]) == (200, 0, 0), r.text
    assert _rows() == before and _kept_texts() == kept and _deleted(_id(other, ann)) == 0
    assert _pipeline(other).library_problem


@pytest.mark.parametrize("fault", ["saved index files", "vectors"])
def test_a_members_wipe_takes_nothing_of_a_library_on_disk_that_cannot_be_read(start, monkeypatch, tmp_path, fault):
    env = {"RAG_VECTOR_STORE__BACKEND": "faiss"}
    client = start("local", **env)
    _library_of_four(client)
    [saved] = (tmp_path / "data").rglob("*.faiss")
    if fault == "saved index files":
        saved.write_bytes(b"not an index")
    else:
        monkeypatch.setattr(FAISSVectorStore, "get_embeddings", lambda store, ids: None)
    after = start("local", **env)
    ann = _login(after, "ann")
    assert _pipeline(after).library_problem
    kept = _kept_texts()
    assert len(kept) == 4

    r = _wipe(after, ann)
    assert (r.status_code, r.json()["previous_chunks"], r.json()["kept_of_others"]) == (200, 0, 0), r.text
    if fault == "saved index files":
        assert saved.read_bytes() == b"not an index"
    else:
        assert _stored(after) == sorted([OLD, MINE, ANNS, BOBS])
    assert _kept_texts() == kept and _deleted(_id(after, ann)) == 0
    # The admin's is still the way out.
    assert _wipe(after, _login(after, "admin")).status_code == 200
    assert _pipeline(after).library_problem is None and _stored(after) == []


@pytest.mark.parametrize("storage, backend", [("database", ""), ("local", "chromadb"), ("local", "faiss")])
def test_in_a_library_of_another_embedding_model_a_members_wipe_takes_their_own_files(start, storage, backend):
    env = {"RAG_VECTOR_STORE__BACKEND": backend} if backend else {}
    client = start(storage, **env)
    _library_of_four(client)
    other = start(storage, embedder=Shorter, **env)
    ann = _login(other, "ann")
    assert "different embedding model" in _pipeline(other).library_problem

    r = _wipe(other, ann)
    assert (r.status_code, r.json()["previous_chunks"], r.json()["kept_of_others"]) == (200, 1, 0), r.text
    assert _stored(other) == sorted([OLD, MINE, BOBS]) and "different embedding model" in _pipeline(other).library_problem
    assert _deleted(_id(other, ann)) == 1


def test_a_library_on_disk_whose_vectors_cannot_be_read_back_goes_whole(start, monkeypatch):
    env = {"RAG_VECTOR_STORE__BACKEND": "faiss"}
    client = start("local", **env)
    _library_of_four(client)
    monkeypatch.setattr(FAISSVectorStore, "get_embeddings", lambda store, ids: None)
    after = start("local", **env)
    admin = _login(after, "admin")
    assert "vectors could not be read back" in _pipeline(after).library_problem

    r = _wipe(after, admin)
    assert (r.status_code, r.json()["kept_of_others"]) == (200, 0), r.text
    assert _pipeline(after).library_problem is None and _stored(after) == []


@pytest.mark.parametrize("storage, backend", [("database", ""), ("local", "chromadb"), ("local", "faiss")])
def test_a_library_of_another_embedding_model_keeps_the_members_files(start, storage, backend):
    env = {"RAG_VECTOR_STORE__BACKEND": backend} if backend else {}
    client = start(storage, **env)
    admin, ann, _ = _library_of_four(client)
    other = start(storage, embedder=Shorter, **env)
    admin = _login(other, "admin")
    assert "different embedding model" in _pipeline(other).library_problem
    assert "only switching back helps" in _pipeline(other).library_problem

    refused = _add(other, admin, NEW, reset=True)
    assert refused.status_code == 400, refused.text
    assert "another embedding model made them. Nothing was stored." in refused.json()["message"]
    assert _stored(other) == sorted([OLD, MINE, ANNS, BOBS]) and _deleted(_id(other, admin)) == 0

    r = _wipe(other, admin)
    assert (r.status_code, r.json()["previous_chunks"], r.json()["kept_of_others"]) == (200, 2, 2), r.text
    assert _stored(other) == sorted([ANNS, BOBS]) and "different embedding model" in _pipeline(other).library_problem
    assert _deleted(_id(other, admin)) == 2

    back = start(storage, **env)  # the model the files were made with
    ann = _login(back, "ann")
    assert _pipeline(back).library_problem is None and _found(back, ann, "zeppelin") == [ANNS]


def test_a_library_of_another_model_with_nothing_of_anyone_elses_goes_and_the_new_files_come(start):
    client = start()
    admin, *_ = _people(client)
    _without_owner(client, OLD)
    _added(client, admin, MINE)
    other = start(embedder=Shorter)
    admin = _login(other, "admin")
    assert _added(other, admin, NEW, reset=True)["chunks_replaced"] == 2
    assert _stored(other) == [NEW] and _pipeline(other).library_problem is None


def test_a_library_that_goes_whole_does_not_take_a_file_added_meanwhile(start, monkeypatch):
    """One server has another embedding model already, as while a change of it is rolled out, and the admin wipes there:
    nothing there is anyone else's. A member adds a file on the other in that very moment."""
    one = start()
    admin, ann, _ = _people(one)
    _added(one, admin, MINE)
    other = start(embedder=Shorter)
    pipeline = _pipeline(other)
    real, added = pipeline._split, []

    def split(by: Optional[str]) -> Any:
        share = real(by)
        if not added:
            added.append(_add(one, ann, ANNS).status_code)
        return share

    monkeypatch.setattr(pipeline, "_split", split)
    r = _wipe(other, _login(other, "admin"))
    assert (r.status_code, r.json()["kept_of_others"], added) == (200, 1, [200]), r.text
    assert _stored(one) == [ANNS]


def test_saved_index_files_that_do_not_load_take_everything_with_them(start, tmp_path):
    env = {"RAG_VECTOR_STORE__BACKEND": "faiss"}
    client = start("local", **env)
    _library_of_four(client)
    [saved] = (tmp_path / "data").rglob("*.faiss")
    saved.write_bytes(b"not an index")
    after = start("local", **env)
    admin = _login(after, "admin")
    assert "could not be read" in _pipeline(after).library_problem

    r = _wipe(after, admin)
    assert (r.status_code, r.json()["kept_of_others"]) == (200, 0), r.text
    assert _pipeline(after).library_problem is None and _stored(after) == [] and _kept_texts() == {}


# --------------------------------------------------------------------------- #
# Where nobody signs in
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("who", ["nobody", "someone signed in"])
@pytest.mark.parametrize("storage", ["database", "local"])
def test_where_nobody_signs_in_every_file_is_everyones_and_the_wipe_takes_all(start, storage, who):
    client = start(storage, RAG_AUTH__REQUIRED="false")
    ann = _join(client, "ann")  # someone who signs in all the same, and keeps a file to themselves
    _added(client, ann, ANNS)
    _added(client, {}, MINE)
    assert _added(client, ann, OLD, share=True)["chunks"] == 1
    assert {name: doc["shared"] for name, doc in _list(client, {}).items()} == {_named(MINE): True, _named(OLD): True}
    assert client.get(f"{API}/documents/{compute_doc_id(OLD)}").json()["visibility"] == "shared"
    r = _wipe(client, {} if who == "nobody" else ann)
    assert (r.status_code, r.json()["previous_chunks"], r.json()["kept_of_others"]) == (200, 3, 0), r.text
    assert _stored(client) == []


@pytest.mark.parametrize("storage", ["database", "local"])
def test_where_nobody_signs_in_reset_replaces_everything(start, storage):
    client = start(storage, RAG_AUTH__REQUIRED="false")
    ann = _join(client, "ann")
    _added(client, ann, ANNS)
    _added(client, {}, MINE)
    assert _added(client, {}, NEW, reset=True)["chunks_replaced"] == 2
    assert _stored(client) == [NEW]


# --------------------------------------------------------------------------- #
# Nobody adds a file for everyone
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("route, storage", [
    ("text", "database"), ("files", "database"), ("paths", "database"), ("parts", "database"), ("job", "local"),
])
def test_asking_for_a_file_for_everyone_is_refused_to_everyone(start, tmp_path, route, storage):
    client = start(storage)
    admin, ann, _ = _people(client)
    for who in (admin, ann):
        r = _send(client, who, route, NEW, tmp_path, share=True)
        if route == "paths" and who == ann:  # a member cannot name files on the server's disk at all
            assert r.status_code == 403
            continue
        assert (r.status_code, r.json()["code"], r.json()["message"]) == (403, "forbidden", REFUSED), r.text
    assert _stored(client) == [] and _kept_texts() == {}


def test_what_is_added_is_the_callers_own(start, tmp_path):
    client = start()
    admin, ann, _ = _people(client)
    for route, who, text in (("text", admin, MINE), ("files", admin, OLD), ("paths", admin, NEW), ("parts", ann, ANNS)):
        assert _send(client, who, route, text, tmp_path).status_code == 200
    owner = {record["text"]: record["metadata"]["owner_id"] for record in _pipeline(client).chunk_records}
    assert owner == {MINE: _id(client, admin), OLD: _id(client, admin), NEW: _id(client, admin), ANNS: _id(client, ann)}
    assert {doc["shared"] for doc in [*_list(client, admin).values(), *_list(client, ann).values()]} == {False}


# --------------------------------------------------------------------------- #
# A file without an owner is the admin's own
# --------------------------------------------------------------------------- #



def _old_book(client: TestClient) -> List[Any]:
    """The admin, two members, a book without an owner and a file of each of the three."""
    admin, ann, bob = _people(client)
    [book] = _without_owner(client, BOOK)
    for who, text in ((admin, HIS), (ann, HERS), (bob, BOBS)):
        _added(client, who, text)
    return [admin, ann, bob, book]


def test_to_a_member_a_file_without_an_owner_is_not_there(start):
    client = start()
    admin, ann, bob, book = _old_book(client)
    name, first = _named(BOOK), BOOK.split()[0]
    unread = lambda r: name not in r.text and first not in r.text and book not in r.text  # noqa: E731

    listed = client.get(f"{API}/documents", headers=ann)
    assert unread(listed) and listed.json()["total_documents"] == 1
    status = client.get(f"{API}/status", headers=ann).json()
    assert (status["documents_ingested"], status["chunks_indexed"]) == (1, len(_found(client, ann, BOOK)))
    for query in (BOOK, first):
        searched = client.post(f"{API}/search", headers=ann, json={"query": query, "k": 10, "return_steps": True})
        assert searched.status_code == 200
        assert name not in searched.text and book not in searched.text
        assert not [hit for hit in searched.json()["results"] if hit["metadata"]["document_id"] == book]
    assert _found(client, ann, BOOK, document_ids=[book]) == []
    for streamed in (False, True):
        asked = client.post(f"{API}/ask", headers=ann, json={"query": first, "k_docs": 10, "stream": streamed})
        assert name not in asked.text and book not in asked.text
    for path in (f"/documents/{book}", f"/documents/{book}/passages"):
        page = client.get(f"{API}{path}", headers=ann)
        assert (page.status_code, page.json()["message"]) == (404, "No such document.")
    assert unread(client.get(f"{API}/lab/vectors", headers=ann))
    assert client.get(f"{API}/lab/vectors?document_ids={book}", headers=ann).json()["passages"] == []
    find = client.post(f"{API}/evaluate/find", headers=ann, json={"doc_id": book, "quote": first})
    assert find.status_code == 404
    assert _names(_pipeline(client), _id(client, ann), [book]) == {}
    assert book not in {document["doc_id"] for document in _pipeline(client).documents(_id(client, ann))}
    assert _pipeline(client).documents(None) == [] and _pipeline(client).visible_document_ids(None) == frozenset()

    # A passage named in a saved conversation gives no words and no name.
    chunk = next(record["chunk_id"] for record in _pipeline(client).chunk_records if record["metadata"]["document_id"] == book)
    source = {"chunk_id": chunk, "doc_id": book, "hybrid_score": 0.03, "rrf_score": 0.03, "vector_rank": 1, "bm25_rank": 2}
    turn = {"id": "t1", "question": "Old?", "mode": "answer", "answer": "Yes.", "state": "done", "sources": [source]}
    saved = {"changed": [{"id": "c1", "at": 1, "look_in": None, "turns": [turn]}]}
    kept = client.post(f"{API}/conversations/sync", headers=ann, json=saved)
    assert kept.status_code == 200, kept.text
    back = client.post(f"{API}/conversations/sync", headers=ann, json={}).json()["conversations"]
    assert [(source["text"], source["document_name"]) for source in back[0]["turns"][0]["sources"]] == [("", None)]

    gone = client.delete(f"{API}/documents/{book}", headers=ann)
    assert (gone.status_code, gone.json()["message"]) == (404, "No such document.")
    replaced = client.post(f"{API}/ingest/text?replaces={book}", headers=ann, json={"documents": [NEW], "reset": False})
    assert (replaced.status_code, replaced.json()["message"]) == (404, "No such document.")
    assert BOOK.split()[0] in " ".join(_stored(client))


def test_the_admin_reads_and_deletes_a_file_without_an_owner_as_one_of_their_own(start):
    client = start()
    admin, ann, _, book = _old_book(client)
    name, first = _named(BOOK), BOOK.split()[0]

    listed = _list(client, admin)[name]
    assert (listed["shared"], listed["can_delete"]) == (False, True)
    assert client.get(f"{API}/documents", headers=admin).json()["total_documents"] == 2
    assert any(first in text for text in _found(client, admin, BOOK))
    assert client.get(f"{API}/documents/{book}", headers=admin).json()["visibility"] == "private"
    assert client.get(f"{API}/documents/{book}/passages", headers=admin).json()["total"] >= 1
    assert book in client.get(f"{API}/lab/vectors", headers=admin).text
    find = client.post(f"{API}/evaluate/find", headers=admin, json={"doc_id": book, "quote": first})
    assert find.status_code == 200 and find.json()["places"]
    assert _names(_pipeline(client), _id(client, admin), [book]) == {book: name}

    assert client.delete(f"{API}/documents/{book}", headers=admin).status_code == 200
    assert name not in _list(client, admin) and _deleted(_id(client, admin)) == 1
    assert _found(client, ann, HERS)  # and hers is as it was


def test_passages_that_say_the_same_are_compared_among_the_files_one_may_read(start):
    client = start()
    admin, ann, _ = _people(client)
    _without_owner(client, ANNS)
    for who in (admin, ann):  # the words of the file without an owner, but for one mark
        _added(client, who, ANNS.replace(".", "!"))
    assert len(client.get(f"{API}/documents/copies", headers=admin).json()["pairs"]) == 1
    assert client.get(f"{API}/documents/copies", headers=ann).json()["pairs"] == []


def test_the_admin_who_adds_a_file_without_an_owner_again_has_it_once(start):
    client = start()
    admin, ann, _ = _people(client)
    [book] = _without_owner(client, OLD)
    again = _added(client, admin, OLD)
    assert (again["chunks"], [(one["doc_id"], one["document_name"]) for one in again["already_here"]]) == (0, [(book, _named(OLD))])
    assert client.get(f"{API}/documents", headers=admin).json()["total_documents"] == 1
    uploaded = client.post(f"{API}/ingest/files", headers=admin, files={"files": ("again.txt", OLD.encode())}, data={"reset": "false"})
    assert uploaded.status_code == 200 and uploaded.json()["chunks"] == 0
    assert [one["doc_id"] for one in uploaded.json()["already_here"]] == [book]

    assert _added(client, ann, OLD)["chunks"] == 1  # a member's is a file of their own
    assert set(_kept_texts()) == {None, _id(client, ann)}


def test_the_admin_puts_a_newer_version_in_the_place_of_a_file_without_an_owner(start):
    client = start()
    admin, ann, _ = _people(client)
    [book] = _without_owner(client, OLD)
    _added(client, ann, ANNS)
    r = client.post(f"{API}/ingest/text?replaces={book}", headers=admin, json={"documents": [NEW], "reset": False})
    assert r.status_code == 200, r.text
    assert (r.json()["chunks"], r.json()["chunks_replaced"]) == (1, 1)
    assert _stored(client) == sorted([ANNS, NEW]) and len(_list(client, admin)) == 1
    assert set(_kept_texts()) == {_id(client, admin), _id(client, ann)}


def test_a_members_pipeline_takes_nothing_of_a_file_without_an_owner_and_takes_none_of_the_admins_away(start):
    client = start()
    admin, ann, _, book = _old_book(client)

    def save(who: Headers, pipeline: Dict[str, Any]) -> Any:
        return client.post(f"{API}/pipelines", headers=who, json={"name": "Mine", "pipeline": pipeline})

    def make(who: Headers, id_: str) -> Dict[str, Any]:
        for _ in range(50):
            r = client.post(f"{API}/pipelines/{id_}/make", headers=who)
            assert r.status_code == 200, r.text
            if r.json()["state"] != "making":
                return r.json()
        raise AssertionError("it never ends")

    def made_of() -> Dict[str, int]:
        """The rows of sets that are made of files, by whose the file is."""
        with session_scope() as db:
            owners = list(db.scalars(select(PassagePart.user_id).where(PassagePart.document != "")))
        return {owner: owners.count(owner) for owner in owners}

    only = {"searching": {"only": {"documents": [book]}}}
    assert save(ann, only).status_code == 404
    assert client.post(f"{API}/pipelines/cut", headers=ann, json={"doc_id": book}).status_code == 404

    admins = save(admin, SHORT).json()["entry"]["id"]
    assert make(admin, admins)["state"] == "ready"
    of_the_old_one = made_of()[""]
    assert of_the_old_one > 0

    anns = save(ann, SHORT).json()["entry"]["id"]  # the same cut, so the same set key
    assert make(ann, anns)["state"] == "ready"
    assert made_of()[""] == of_the_old_one  # the admin's passages are as they were
    found = client.post(f"{API}/search", headers=ann, json={"query": BOOK.split()[0], "k": 10, "pipeline": anns})
    assert found.status_code == 200, found.text
    assert {hit["metadata"]["document_id"] for hit in found.json()["results"]} <= {compute_doc_id(HERS, owner=_id(client, ann))}
    assert client.post(f"{API}/pipelines/cut", headers=admin, json={"doc_id": book}).status_code == 200
    found = client.post(f"{API}/search", headers=admin, json={"query": BOOK.split()[0], "k": 10, "pipeline": admins})
    assert book in {hit["metadata"]["document_id"] for hit in found.json()["results"]}
    assert save(admin, only).status_code == 201


def test_a_member_is_asked_of_and_answered_with_the_same_database_calls_whether_or_not_there_is_such_a_file(start):
    """Else how long it takes would say that there is a file without an owner, or that the admin has the one in hand."""
    client = start(RAG_LIMITS__ENABLED="false")
    _, ann, _ = _people(client)
    _added(client, ann, ANNS)
    book, never = compute_doc_id(BOOK), "doc_0123456789abcdef"
    ways: Dict[str, Callable[[str], Any]] = {
        "its page": lambda id_: client.get(f"{API}/documents/{id_}", headers=ann),
        "its passages": lambda id_: client.get(f"{API}/documents/{id_}/passages", headers=ann),
        "delete it": lambda id_: client.delete(f"{API}/documents/{id_}", headers=ann),
        "find in it": lambda id_: client.post(f"{API}/evaluate/find", headers=ann, json={"doc_id": id_, "quote": "w"}),
        "cut it": lambda id_: client.post(f"{API}/pipelines/cut", headers=ann, json={"doc_id": id_}),
        "replace it": lambda id_: client.post(
            f"{API}/ingest/text?replaces={id_}", headers=ann, json={"documents": [NEW], "reset": False},
        ),
        "the list": lambda id_: client.get(f"{API}/documents", headers=ann),
        "a search": lambda id_: client.post(f"{API}/search", headers=ann, json={"query": "zeppelin", "k": 5}),
        "vectors": lambda id_: client.get(f"{API}/lab/vectors", headers=ann),
    }
    seen: List[str] = []
    on.listen(get_engine(), "before_cursor_execute", lambda conn, cursor, sql, *rest: seen.append(sql))

    def asked(request: Callable[[], Any]) -> Any:
        del seen[:]
        answer = request()
        return answer.status_code, list(seen)

    for request in ways.values():
        request(never)  # what is done once is done
    without = {way: asked(lambda: request(never)) for way, request in ways.items()}
    added_without = asked(lambda: _add(client, ann, HERS))
    assert added_without[0] == 200
    _without_owner(client, BOOK)
    for way, request in ways.items():
        there, not_there = asked(lambda: request(book)), asked(lambda: request(never))
        assert there == not_there == without[way], way
        assert there[0] == (200 if way in ("the list", "a search", "vectors") else 404), way
        assert len([sql for sql in there[1] if "ORDER BY users.created_at" in sql]) == 1, way  # asked, and once
    assert asked(lambda: _add(client, ann, BOOK)) == added_without  # adding the very words of the admin's file


def test_a_member_cannot_have_a_file_without_an_owner_cut_nor_questions_suggested_from_it(start, monkeypatch):
    desk = Quoting()
    put_in_place(monkeypatch, "src.chat_desk:for_measuring", lambda library, user: desk)
    client = start()
    admin, ann, _ = _people(client)
    [old] = _without_owner(client, OLD)
    _added(client, ann, ANNS)

    def cut(who: Headers) -> Any:
        return client.post(f"{API}/pipelines/cut", headers=who, json={"doc_id": old})

    refused = cut(ann)
    assert (refused.status_code, refused.json()["message"]) == (404, "No such document.")
    assert "marmalade" not in refused.text
    assert "marmalade" in cut(admin).text

    def suggest(who: Headers, **body: Any) -> Any:
        made = client.post(f"{API}/evaluate/test-sets", headers=who, json={"name": "Mine", "questions": []})
        assert made.status_code == 201, made.text
        return client.post(f"{API}/evaluate/test-sets/{made.json()['entry']['id']}/suggest", headers=who, json=body)

    refused = suggest(ann, doc_ids=[old])
    assert (refused.status_code, refused.json()["message"]) == (404, "No such document.")
    assert desk.asked == []  # no passage of it went to the model
    assert suggest(ann).status_code == 200  # from what she may read, and from that alone
    assert "zeppelin" in desk.asked[-1]["user"] and "marmalade" not in desk.asked[-1]["user"]
    assert suggest(admin, doc_ids=[old]).status_code == 200 and "marmalade" in desk.asked[-1]["user"]


def test_the_admins_page_counts_the_admin_among_those_with_files_and_no_shared_files(start):
    client = start()
    _people(client)
    _without_owner(client, OLD)
    held = _pipeline(client).holdings()
    assert (held.files, held.passages, held.owners, held.unowned) == (1, 1, frozenset(), 1)
    from src.admin_view import overview

    with session_scope() as db:
        page = overview(db, 7, held)
    assert page["accounts"]["with_files"] == 1 and "shared_files" not in page["library"]
