"""Conversations kept with the account: every device ends up with the same ones.

A browser hands in the turns the server does not have and is told what it is
missing; what it does with that is tested in the frontend. How often it may ask
is in ``test_ratelimit.py``. Postgres too with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import json
import logging
import threading
from typing import Any, Callable, Dict, Iterator, List, Optional

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update
from sqlalchemy.exc import OperationalError

from src import conversations
from src.api.app import create_app
from src.api.routes import conversations as routes
from src.auth import service
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.models import SavedConversation
from src.db.session import reset_engine, session_scope
from src.providers import reset_secret_store
from src.rag_pipeline import LIBRARY_UNAVAILABLE

API = "/api/v1"
# Made-up words, put together here so no scanner takes one for a real secret.
MINE = "-".join(["made", "up", "word"])
SERVER_WORD, OTHER_WORD = "a" * 40, "b" * 40
DAY = 24 * 60 * 60 * 1000

needs_the_model = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first",
)

Headers = Dict[str, str]
Start = Callable[..., TestClient]


class Library:
    """Stands in for the pipeline: the passages anyone may read."""

    library_notice: Optional[str] = None

    def __init__(self) -> None:
        self.stored: Dict[str, Dict[str, Any]] = {}

    def add(self, chunk_id: str, text: str) -> None:
        meta = {"document_id": "doc", "document_name": "Lease.pdf", "page_number": 2, "chunk_index": 4, "source_path": "/srv/x"}
        self.stored[chunk_id] = {"chunk_id": chunk_id, "text": text, "metadata": meta}

    def passages(self, viewer, chunk_ids):
        return {chunk_id: self.stored[chunk_id] for chunk_id in chunk_ids if chunk_id in self.stored}

    def document_passages(self, viewer, doc_id):
        return {}, [record for record in self.stored.values() if record["metadata"]["document_id"] == doc_id]


@pytest.fixture
def start(tmp_path, monkeypatch, database_url) -> Iterator[Start]:
    """Start a server people sign in to; ``env`` on top. Several share one database."""
    clients: List[TestClient] = []

    def _start(pipeline: bool = False, **env: str) -> TestClient:
        for name, value in {
            "DATABASE_URL": database_url,
            "RAG_STORAGE": "database",
            "RAG_EMBEDDER__ENGINE": "onnx",
            "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_SECRET_KEY": SERVER_WORD,
            "RAG_APP__PROJECT_ROOT": str(tmp_path),
            "RAG_LIMITS__ENABLED": "false",
            **env,
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_secret_store()
        app = create_app(init_pipeline=pipeline)
        client = TestClient(app)
        client.__enter__()
        clients.append(client)
        if not pipeline:
            app.state.pipeline = Library()
        return client

    reset_engine()
    yield _start
    for client in clients:
        client.__exit__(None, None, None)
    reset_engine()
    reset_settings_cache()
    reset_secret_store()


def _sign_up(c: TestClient, name: str = "ann") -> Headers:
    r = c.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": MINE})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _turn(id_: str, question: str = "How long can guests stay?", answer: str = "Three weeks [1].", **more: Any) -> Dict[str, Any]:
    return {"id": id_, "question": question, "mode": "answer", "answer": answer, "state": "done", "sources": [], **more}


def _passage(chunk_id: str, doc_id: str = "doc") -> Dict[str, Any]:
    return {"chunk_id": chunk_id, "doc_id": doc_id, "hybrid_score": 0.03, "rrf_score": 0.03, "vector_rank": 1, "bm25_rank": 2}


def _talk(id_: str, *turns: Dict[str, Any], at: int = 1_000, **more: Any) -> Dict[str, Any]:
    return {"id": id_, "at": at, "look_in": None, "turns": list(turns), **more}


def _sync(c: TestClient, who: Headers, *changed: Dict[str, Any], have: Optional[Dict[str, int]] = None) -> Dict[str, Any]:
    r = c.post(f"{API}/conversations/sync", headers=who, json={"have": have or {}, "changed": list(changed)})
    assert r.status_code == 200, r.text
    return r.json()


def _all(c: TestClient, who: Headers) -> Dict[str, List[str]]:
    """What a device that has nothing yet is given: the turns of each conversation, by id."""
    return {talk["id"]: [turn["id"] for turn in talk["turns"]] for talk in _sync(c, who)["conversations"]}


def _bodies() -> Dict[str, Optional[bytes]]:
    with session_scope() as db:
        return {id_: body for id_, body in db.execute(select(SavedConversation.id, SavedConversation.body))}


def _together(*jobs: Callable[[], Any]) -> List[Any]:
    """Run ``jobs`` at the same moment. What each returned, or raised."""
    gate, results = threading.Barrier(len(jobs)), [None] * len(jobs)

    def run(i: int, job: Callable[[], Any]) -> None:
        gate.wait()
        try:
            results[i] = job()
        except Exception as exc:  # shown by the assertion that follows
            results[i] = exc

    threads = [threading.Thread(target=run, args=(i, job)) for i, job in enumerate(jobs)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    return results


# --------------------------------------------------------------------------- #
# Two devices
# --------------------------------------------------------------------------- #


def test_what_is_asked_on_one_device_is_there_on_the_other(start):
    c = start()
    ann = _sign_up(c)
    first = _turn("t1", search_query="guests stay", cut_short="stopped")
    talk = _talk("c1", first, at=1_000, look_in={"id": "doc", "name": "Lease.pdf"})
    mine = _sync(c, ann, talk)
    assert (list(mine["saved"]), mine["conversations"], mine["deleted"], mine["dropped"]) == (["c1"], [], [], [])

    [theirs] = _sync(c, ann)["conversations"]
    assert theirs == {
        "id": "c1", "rev": mine["saved"]["c1"], "at": 1_000, "look_in": {"id": "doc", "name": "Lease.pdf"},
        "turns": [{**first, "error": None}],
    }

    # The other device goes on with it, sending only what is new.
    failed = _turn("t2", "And pets?", "", state="failed", error="The model took too long.")
    more = _sync(c, ann, _talk("c1", failed, at=2_000), have={"c1": theirs["rev"]})
    assert more["conversations"] == [] and more["saved"]["c1"] > theirs["rev"]

    [now] = _sync(c, ann, have=mine["saved"])["conversations"]
    assert [t["id"] for t in now["turns"]] == ["t1", "t2"]
    assert (now["at"], now["rev"], now["turns"][1]["error"]) == (2_000, more["saved"]["c1"], "The model took too long.")

    nothing_new = _sync(c, ann, have=more["saved"])
    assert {k: v for k, v in nothing_new.items() if k != "request_id"} == {
        "conversations": [], "saved": {}, "deleted": [], "dropped": [], "unreadable": False, "more": False,
    }


def test_sending_a_turn_twice_does_no_harm(start):
    """The answer to the first time was lost, so the browser does not know that it arrived."""
    c = start()
    ann = _sign_up(c)
    talk = _talk("c1", _turn("t1"))
    rev = _sync(c, ann, talk)["saved"]["c1"]
    [again] = _sync(c, ann, talk)["conversations"]
    assert (again["rev"], [t["id"] for t in again["turns"]]) == (rev, ["t1"])
    # What was saved first stays, whatever comes under the same id later.
    assert _sync(c, ann, _talk("c1", _turn("t1", answer="Something else.")), have={"c1": rev})["saved"] == {"c1": rev}
    assert _sync(c, ann)["conversations"][0]["turns"][0]["answer"] == "Three weeks [1]."


def test_questions_asked_on_two_devices_at_the_same_time_are_both_kept(start):
    c = start()
    ann = _sign_up(c)
    both = _sync(c, ann, _talk("c1", _turn("t1")))["saved"]
    assert list(_sync(c, ann, _talk("c1", _turn("phone")), have=both)["saved"]) == ["c1"]
    laptop = _sync(c, ann, _talk("c1", _turn("laptop")), have=both)
    # It was behind, so it is given all of it, not told that its copy is complete.
    assert laptop["saved"] == {}
    assert [t["id"] for t in laptop["conversations"][0]["turns"]] == ["t1", "phone", "laptop"]


def test_two_tabs_keep_the_order_they_asked_in(start):
    c = start()
    ann = _sign_up(c)
    have = _sync(c, ann, _talk("c1", _turn("t1")))["saved"]
    have = _sync(c, ann, _talk("c1", _turn("t3")), have=have)["saved"]  # its answer was in first
    _sync(c, ann, _talk("c1", _turn("t2", before="t3")), have=have)
    assert _all(c, ann) == {"c1": ["t1", "t2", "t3"]}


def test_newest_first_and_a_clock_that_is_ahead_does_not_stay_on_top(start, monkeypatch):
    c = start()
    ann = _sign_up(c)
    monkeypatch.setattr(conversations, "_now", lambda: 5 * DAY)
    _sync(c, ann, _talk("ahead", _turn("t1"), at=900 * DAY), _talk("old", _turn("t2"), at=DAY))
    monkeypatch.setattr(conversations, "_now", lambda: 6 * DAY)
    _sync(c, ann, _talk("new", _turn("t3"), at=6 * DAY))
    assert [(talk["id"], talk["at"]) for talk in _sync(c, ann)["conversations"]] == [("new", 6 * DAY), ("ahead", 5 * DAY), ("old", DAY)]
    # The same when one that is here already is asked in again.
    monkeypatch.setattr(conversations, "_now", lambda: 7 * DAY)
    _sync(c, ann, _talk("old", _turn("t4"), at=900 * DAY))
    assert [(talk["id"], talk["at"]) for talk in _sync(c, ann)["conversations"]][0] == ("old", 7 * DAY)


def test_each_account_has_its_own(start):
    c = start()
    ann, bob = _sign_up(c, "ann"), _sign_up(c, "bob")
    rev = _sync(c, ann, _talk("c1", _turn("t1")))["saved"]["c1"]
    assert _sync(c, bob)["conversations"] == []
    assert _sync(c, bob, _talk("c1", _turn("t2")), have={"c1": rev})["dropped"] == ["c1"]  # the same id: nothing of Ann's
    _sync(c, bob, _talk("c1", _turn("t2")))
    c.delete(f"{API}/conversations", headers=bob)
    assert (_all(c, ann), _all(c, bob)) == ({"c1": ["t1"]}, {})


def test_it_takes_an_account_even_where_nobody_has_to_sign_in(start):
    c = start(RAG_AUTH__REQUIRED="false")
    assert c.post(f"{API}/conversations/sync", json={}).status_code == 401
    assert c.delete(f"{API}/conversations").status_code == 401
    assert c.delete(f"{API}/conversations/c1").status_code == 401
    ann = _sign_up(c)
    _sync(c, ann, _talk("c1", _turn("t1")))
    assert _all(c, ann) == {"c1": ["t1"]}


# --------------------------------------------------------------------------- #
# Deleting, and making room
# --------------------------------------------------------------------------- #


def test_a_deleted_conversation_is_gone_everywhere_and_nothing_brings_it_back(start):
    c = start()
    ann = _sign_up(c)
    have = _sync(c, ann, _talk("c1", _turn("t1")), _talk("c2", _turn("t2")))["saved"]
    assert c.delete(f"{API}/conversations/c1", headers=ann).json()["deleted"] is True
    assert _bodies()["c1"] is None

    for late in (_talk("c1", _turn("t9")), _talk("c1", _turn("t1"), _turn("t9"))):
        told = _sync(c, ann, late, have=have)
        assert (told["deleted"], told["unreadable"]) == (["c1"], False)  # deleted, which is not the same as broken
        assert _sync(c, ann, late)["deleted"] == ["c1"]  # from a tab that does not know it was ever saved
    assert _all(c, ann) == {"c2": ["t2"]}
    # One that was still on its way when it was deleted.
    assert c.delete(f"{API}/conversations/c3", headers=ann).status_code == 200
    assert _sync(c, ann, _talk("c3", _turn("t3")))["deleted"] == ["c3"]


def test_deleting_all_of_them(start):
    c = start()
    ann = _sign_up(c)
    have = _sync(c, ann, _talk("c1", _turn("t1")), _talk("c2", _turn("t2")))["saved"]
    assert c.delete(f"{API}/conversations", headers=ann).status_code == 200
    assert _all(c, ann) == {}
    assert _sync(c, ann, have=have)["deleted"] == ["c1", "c2"]
    assert set(_bodies().values()) == {None}


def test_only_the_marks_of_the_latest_deletions_are_kept(start, monkeypatch):
    c = start()
    ann = _sign_up(c)
    monkeypatch.setattr(conversations, "KEEP_DELETED", 3)
    for i in range(5):
        monkeypatch.setattr(conversations, "_now", lambda i=i: 1_000 + i)
        assert c.delete(f"{API}/conversations/c{i}", headers=ann).status_code == 200
    assert sorted(_bodies()) == ["c2", "c3", "c4"]


def test_the_oldest_make_room_and_come_back_whole_when_asked_in_again(start):
    c = start()
    ann = _sign_up(c)
    have = _sync(c, ann, *(_talk(f"c{i}", _turn(f"t{i}"), at=1_000 + i) for i in range(conversations.KEEP)))["saved"]
    assert len(have) == conversations.KEEP
    new = _sync(c, ann, _talk("new", _turn("n1"), at=5_000), have=have)
    assert (new["dropped"], list(new["saved"])) == (["c0"], ["new"])
    assert len(_all(c, ann)) == conversations.KEEP

    # Another device goes on with the one that is gone. Its new turn alone would
    # pass for the whole conversation, so it is not taken; all of it is.
    late = _sync(c, ann, _talk("c0", _turn("t99"), at=6_000), have=have)
    assert (late["dropped"], "c0" in late["saved"]) == (["c0"], False)
    assert _sync(c, ann, _talk("c0", _turn("t0"), _turn("t99"), at=6_000), have=new["saved"])["dropped"] == []
    now = _all(c, ann)
    assert now["c0"] == ["t0", "t99"] and "c1" not in now and len(now) == conversations.KEEP

    # One that is older than all of them has no room, and its browser is told so.
    ancient = _sync(c, ann, _talk("ancient", _turn("a1"), at=1))
    assert (ancient["dropped"], ancient["saved"]) == (["ancient"], {})
    assert "ancient" not in _all(c, ann)


def test_of_a_long_conversation_the_latest_turns_are_kept(start):
    c = start()
    ann = _sign_up(c)
    long = "x" * 40_000
    have = _sync(c, ann, _talk("c1", _turn("t1", answer=long), _turn("t2", answer=long)))["saved"]
    have = _sync(c, ann, _talk("c1", _turn("t3", answer=long)), have=have)["saved"]
    assert _all(c, ann) == {"c1": ["t2", "t3"]}
    _sync(c, ann, _talk("c1", _turn("t4", answer="y" * 150_000)), have=have)  # cut, not refused
    [now] = _sync(c, ann)["conversations"]
    assert [(t["id"], len(t["answer"])) for t in now["turns"]] == [("t4", 100_000)]


def test_of_a_long_conversation_the_passages_of_the_first_answers_go_first(start):
    c = start()
    ann = _sign_up(c)
    turns = [_turn(f"t{i}", answer="x" * 24_500, sources=[_passage(f"p{i}-{n}") for n in range(10)]) for i in range(4)]
    _sync(c, ann, _talk("c1", *turns))  # 98,000 characters, and about 1,300 more with the passages of each
    [now] = _sync(c, ann)["conversations"]
    assert [(t["id"], len(t["sources"])) for t in now["turns"]] == [("t0", 0), ("t1", 0), ("t2", 0), ("t3", 10)]
    _sync(c, ann, _talk("c1", _turn("t4", answer="y" * 24_500, sources=[_passage("p4")])), have={"c1": now["rev"]})
    [now] = _sync(c, ann)["conversations"]
    assert [(t["id"], len(t["sources"])) for t in now["turns"]] == [("t1", 0), ("t2", 0), ("t3", 0), ("t4", 1)]


def test_more_than_fits_in_one_answer_comes_in_parts(start, monkeypatch):
    c = start()
    ann = _sign_up(c)
    monkeypatch.setattr(conversations, "ANSWER_BYTES", 1_500)
    _sync(c, ann, *(_talk(f"c{i}", _turn(f"t{i}", answer="x" * 1_000), at=1_000 + i) for i in range(5)))
    have: Dict[str, int] = {}
    parts = []
    while True:
        part = _sync(c, ann, have=have)
        have.update({talk["id"]: talk["rev"] for talk in part["conversations"]})
        parts.append([talk["id"] for talk in part["conversations"]])
        if not part["more"]:
            break
    assert parts == [["c4", "c3"], ["c2", "c1"], ["c0"]]


# --------------------------------------------------------------------------- #
# Passages
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("room, answers", [(50_000, 6), (1_000, 12)])
def test_an_answer_with_its_passages_stays_within_what_a_host_sends(start, monkeypatch, room, answers):
    """A passage stored by an earlier version can be as long as its file. Part of
    it goes along, and what does not fit into one answer comes with the next:
    one conversation at least, or a browser would never have them all."""
    c = start()
    ann = _sign_up(c)
    c.app.state.pipeline.add("long", "x" * 200_000)
    c.app.state.pipeline.add("short", "Guests may stay for three weeks.")
    for i in range(12):
        _sync(c, ann, _talk(f"c{i}", _turn("t1", sources=[_passage("long"), _passage("short")]), at=1_000 + i))
    monkeypatch.setattr(routes, "SENT_BYTES", room)

    have: Dict[str, int] = {}
    sizes, more = [], True
    while more and len(sizes) < 20:
        answer = c.post(f"{API}/conversations/sync", headers=ann, json={"have": have, "changed": []})
        got = answer.json()
        sizes.append(len(answer.content))
        for talk in got["conversations"]:
            assert [len(p["text"]) for p in talk["turns"][-1]["sources"]] == [routes.PASSAGE_CHARS, 32]
            have[talk["id"]] = talk["rev"]
        more = got["more"]
    one = routes.PASSAGE_CHARS + 1_000  # a conversation with its two passages
    assert (len(have), len(sizes)) == (12, answers) and max(sizes) < max(room, one) + 500


def test_a_long_conversation_with_all_its_passages_stays_within_what_a_host_sends(start):
    """All of it goes at once, or a browser would never get it: the earlier answers share what one answer may take."""
    c = start()
    ann = _sign_up(c)
    c.app.state.pipeline.add("long", "x" * 200_000)
    _sync(c, ann, _talk("c1", *(_turn(f"t{i}", sources=[_passage("long")] * 8) for i in range(40))))
    answer = c.post(f"{API}/conversations/sync", headers=ann, json={"have": {}, "changed": []})
    lengths = [[len(p["text"]) for p in turn["sources"]] for turn in answer.json()["conversations"][0]["turns"]]
    assert len(answer.content) < 2_100_000
    assert lengths[-1] == [routes.PASSAGE_CHARS] * 8 and all(len(of) == 8 and min(of) > 2_000 for of in lengths[:-1])
    assert all(p["chars"] == 200_000 for turn in answer.json()["conversations"][0]["turns"] for p in turn["sources"])


def test_passages_come_from_the_library_and_every_turn_has_its_own(start):
    c = start()
    ann = _sign_up(c)
    library: Library = c.app.state.pipeline  # type: ignore[attr-defined]
    library.add("p1", "Guests may stay for three weeks.")
    library.add("p2", "Pets need written consent.")
    have = _sync(c, ann, _talk("c1", _turn("t1", sources=[_passage("p1")])))["saved"]
    _sync(c, ann, _talk("c1", _turn("t2", sources=[_passage("p1"), _passage("p2")])), have=have)
    [talk] = _sync(c, ann)["conversations"]
    assert [[p["text"] for p in t["sources"]] for t in talk["turns"]] == [
        ["Guests may stay for three weeks."], ["Guests may stay for three weeks.", "Pets need written consent."],
    ]
    first = talk["turns"][1]["sources"][0]
    assert (first["text"], first["document_name"], first["page_number"], first["chunk_index"], first["vector_rank"]) == (
        "Guests may stay for three weeks.", "Lease.pdf", 2, 4, 1,
    )
    assert first["source_path"] is None and "srv" not in json.dumps(talk)  # not where the file sits on the server

    del library.stored["p1"]
    [talk] = _sync(c, ann)["conversations"]
    # Its place stays, so that "[2]" is still the second.
    assert [(p["text"], p["document_name"], p["doc_id"]) for p in talk["turns"][1]["sources"]] == [
        ("", None, "doc"), ("Pets need written consent.", "Lease.pdf", "doc"),
    ]


def test_an_answer_says_which_of_its_passages_were_cut_anew(start):
    """What the library gives for a passage that is gone: the one with its text, or the one at its place."""
    c = start()
    ann = _sign_up(c)
    library: Library = c.app.state.pipeline  # type: ignore[attr-defined]
    for chunk_id, text in {"doc:0:aaaaaaaa": "As it was.", "doc:5:bbbbbbbb": "Moved.", "doc:2:dddddddd": "Another text now."}.items():
        library.add(chunk_id, text)
    library.stored.update({"doc:1:bbbbbbbb": library.stored["doc:5:bbbbbbbb"], "doc:2:cccccccc": library.stored["doc:2:dddddddd"]})
    cited = ["doc:0:aaaaaaaa", "doc:1:bbbbbbbb", "doc:2:cccccccc", "doc:9:eeeeeeee"]
    unnamed = {**_passage(""), "chunk_id": None}
    _sync(c, ann, _talk("c1", _turn("t1", sources=[*map(_passage, cited), unnamed])))
    [talk] = _sync(c, ann)["conversations"]
    assert [(p["text"], p["cut_since"]) for p in talk["turns"][0]["sources"]] == [
        ("As it was.", False), ("Moved.", False), ("Another text now.", True), ("", False), ("", False),
    ]


def test_no_passage_passes_for_deleted_while_the_library_cannot_be_opened(start):
    c = start()
    ann = _sign_up(c)
    library: Library = c.app.state.pipeline  # type: ignore[attr-defined]
    library.library_notice = LIBRARY_UNAVAILABLE
    talk = _talk("c1", _turn("t1", sources=[_passage("p1")]))
    assert list(_sync(c, ann, talk)["saved"]) == ["c1"]  # handing in needs no library
    refused = c.post(f"{API}/conversations/sync", headers=ann, json={})
    assert (refused.status_code, refused.json()["message"]) == (503, LIBRARY_UNAVAILABLE)


@needs_the_model
def test_nobody_is_shown_a_passage_they_may_not_read(start):
    c = start(pipeline=True)
    ann, bob = _sign_up(c, "ann"), _sign_up(c, "bob")

    def add(who: Headers, text: str) -> str:
        assert c.post(f"{API}/ingest/text", headers=who, json={"documents": [text], "reset": False}).status_code == 200
        [hit] = c.post(f"{API}/search", headers=who, json={"query": text, "k": 1}).json()["results"]
        assert hit["text"] == text
        return hit["chunk_id"]

    # Stored before files had owners: the admin's, who Ann is here, and nobody else's.
    pipeline = c.app.state.pipeline
    pipeline.ingest_documents(["The office opens at nine."])
    old = pipeline.chunk_records[0]["chunk_id"]
    hers, his = add(ann, "Ann sold forty jars of quince."), add(bob, "Bob keeps two camels.")
    sources = [_passage(old), _passage(hers), _passage(his), _passage("made-up")]
    for who, seen in ((ann, ["The office opens at nine.", "Ann sold forty jars of quince.", "", ""]),
                      (bob, ["", "", "Bob keeps two camels.", ""])):
        _sync(c, who, _talk("c1", _turn("t1", sources=sources)))
        [talk] = _sync(c, who)["conversations"]
        assert [p["text"] for p in talk["turns"][0]["sources"]] == seen

    [mine] = [d["doc_id"] for d in c.get(f"{API}/documents", headers=bob).json()["documents"] if not d["shared"]]
    assert c.delete(f"{API}/documents/{mine}", headers=bob).status_code == 200
    assert [p["text"] for p in _sync(c, bob)["conversations"][0]["turns"][0]["sources"]] == ["", "", "", ""]


# --------------------------------------------------------------------------- #
# What the database holds
# --------------------------------------------------------------------------- #


def test_what_was_said_is_not_readable_in_the_database(start):
    c = start()
    ann = _sign_up(c)
    _sync(c, ann, _talk("c1", _turn("t1", "Quince?", "Forty jars."), look_in={"id": "doc", "name": "Ledger.pdf"}))
    [body] = _bodies().values()
    assert body and not any(word in body for word in (b"Quince", b"jars", b"Ledger", b"turns"))


def test_without_a_key_it_is_kept_as_it_is_and_still_opens_once_there_is_one(start):
    c = start(RAG_SECRET_KEY="")
    ann = _sign_up(c)
    have = _sync(c, ann, _talk("c1", _turn("t1", "Quince?")))["saved"]
    assert b"Quince?" in (_bodies()["c1"] or b"")
    later = start()
    _sync(later, ann, _talk("c1", _turn("t2")), have=have)
    assert b"Quince?" not in (_bodies()["c1"] or b"")
    assert _all(later, ann) == {"c1": ["t1", "t2"]}


def test_one_that_does_not_open_is_left_alone_and_does_not_hold_up_the_others(start, caplog):
    c = start()
    ann = _sign_up(c)
    have = _sync(c, ann, _talk("c1", _turn("t1")))["saved"]

    other = start(RAG_SECRET_KEY=OTHER_WORD)
    before = _bodies()["c1"]
    with caplog.at_level(logging.ERROR, logger="src.conversations"):
        told = _sync(other, ann, _talk("c1", _turn("t2")), _talk("c2", _turn("t3")), have=have)
    assert (told["unreadable"], list(told["saved"]), told["conversations"], told["dropped"]) == (True, ["c2"], [], [])
    assert "1 saved conversations of account" in caplog.text and "RAG_SECRET_KEY" in caplog.text
    assert _sync(other, ann)["unreadable"] is True and _all(other, ann) == {"c2": ["t3"]}
    assert _bodies()["c1"] == before

    back = start()  # with the right key again
    assert _sync(back, ann, _talk("c1", _turn("t2")), have=have)["saved"].keys() == {"c1"}
    assert _all(back, ann) == {"c1": ["t1", "t2"]}  # c2 was sealed with the other one

    # One changed in the database, which nothing shows before it is opened: the same.
    whole = _bodies()["c1"]
    assert whole is not None
    with session_scope() as db:
        db.execute(update(SavedConversation).where(SavedConversation.id == "c1").values(body=whole[:-1] + bytes([whole[-1] ^ 1])))
    changed = _bodies()["c1"]
    told = _sync(back, ann, _talk("c1", _turn("t4")), have=have)
    assert (told["unreadable"], "c1" in told["saved"]) == (True, False)
    assert _bodies()["c1"] == changed and "c1" not in _all(back, ann)


def test_ones_sealed_with_another_key_make_no_room_and_are_not_counted(start, monkeypatch):
    """The key was changed by mistake and people go on asking. What was there
    before must still be there when the right key is back."""
    monkeypatch.setattr(conversations, "KEEP", 3)
    c = start()
    ann = _sign_up(c)
    _sync(c, ann, *(_talk(f"old{i}", _turn(f"t{i}"), at=1_000 + i) for i in range(3)))
    before = _bodies()

    other = start(RAG_SECRET_KEY=OTHER_WORD)
    for i in range(4):
        told = _sync(other, ann, _talk(f"new{i}", _turn(f"n{i}"), at=5_000 + i))
        assert (told["unreadable"], told["dropped"], list(told["saved"])) == (True, [], [f"new{i}"])
    assert sorted(_all(other, ann)) == ["new1", "new2", "new3"]  # three of its own, as ever
    # Asked in again where it does not open: said, and left alone like the rest.
    late = _sync(other, ann, _talk("old1", _turn("t9")), have={"old1": 1})
    assert (late["unreadable"], late["saved"]) == (True, {})
    assert {id_: body for id_, body in _bodies().items() if id_.startswith("old")} == before

    start()  # with the right key again (the key is the process's, so every client here has it now)
    assert _all(c, ann) == {"old2": ["t2"], "old1": ["t1"], "old0": ["t0"]}
    assert _sync(c, ann)["unreadable"] is True  # those of the other key, now
    _sync(c, ann, _talk("old3", _turn("t3"), at=7_000))
    assert sorted(_all(c, ann)) == ["old1", "old2", "old3"]
    assert sorted(_bodies()) == ["new1", "new2", "new3", "old1", "old2", "old3"]


def test_a_body_moved_to_another_account_or_conversation_does_not_open(start):
    c = start()
    ann, bob = _sign_up(c, "ann"), _sign_up(c, "bob")
    _sync(c, ann, _talk("c1", _turn("t1", "Quince?")), _talk("c2", _turn("t2")))
    _sync(c, bob, _talk("c3", _turn("t3")))
    with session_scope() as db:
        quince = db.scalar(select(SavedConversation.body).where(SavedConversation.id == "c1"))
        db.execute(update(SavedConversation).where(SavedConversation.id != "c1").values(body=quince))
    assert _all(c, bob) == {} and _sync(c, bob)["unreadable"] is True
    assert _all(c, ann) == {"c1": ["t1"]}


# --------------------------------------------------------------------------- #
# What is refused
# --------------------------------------------------------------------------- #


def test_long_texts_are_cut_so_that_they_cannot_hold_up_the_rest(start):
    c = start()
    ann = _sign_up(c)
    long = _turn("t1", "q" * 9_000, "", state="failed", error="e" * 9_000, search_query="s" * 9_000)
    _sync(c, ann, _talk("c1", long, look_in={"id": "doc", "name": "n" * 9_000}))
    [talk] = _sync(c, ann)["conversations"]
    [turn] = talk["turns"]
    assert [len(turn[k]) for k in ("question", "error", "search_query")] == [2_000, 1_000, 2_000]
    assert len(talk["look_in"]["name"]) == 300


@pytest.mark.parametrize("wrong", [
    _talk("no spaces please", _turn("t1")),
    _talk("c" * 65, _turn("t1")),
    _talk("c1", _turn("../t1")),
    _talk("c1", _turn("t1", state="asking")),  # there is no answer yet
    _talk("c1", _turn("t1", mode="else")),
    _talk("c1", _turn("t1", sources=[{**_passage("p1"), "hybrid_score": None}])),
    _talk("c1", _turn("t1", sources=[_passage("p1")] * 101)),
    _talk("c1", _turn("t1"), at=-1),
    _talk("c1"),
    _talk("c1", *(_turn(f"t{i}", answer="x" * 100_000) for i in range(21))),
], ids=["id", "long id", "turn id", "state", "mode", "score", "sources", "time", "no turns", "too much"])
def test_what_no_browser_sends_is_refused(start, wrong):
    c = start()
    ann = _sign_up(c)
    r = c.post(f"{API}/conversations/sync", headers=ann, json={"have": {}, "changed": [wrong]})
    assert (r.status_code, r.json()["code"]) == (422, "validation_error"), r.text
    assert _all(c, ann) == {}


def test_a_number_that_json_does_not_have_is_refused(start):
    c = start()
    ann = _sign_up(c)
    talk = _talk("c1", _turn("t1", sources=[{**_passage("p1"), "hybrid_score": float("nan")}]))
    r = c.post(
        f"{API}/conversations/sync", headers={**ann, "Content-Type": "application/json"},
        content=json.dumps({"changed": [talk]}),
    )
    assert r.status_code == 422, r.text


# --------------------------------------------------------------------------- #
# At the same moment
# --------------------------------------------------------------------------- #


def test_nothing_is_lost_when_many_hand_in_at_once(start):
    c = start()
    ann = _sign_up(c)
    have = _sync(c, ann, _talk("c1", _turn("t0")))["saved"]
    jobs = [
        *(lambda i=i: _sync(c, ann, _talk("c1", _turn(f"t{i}")), have=have) for i in range(1, 9)),
        *(lambda: _sync(c, ann, _talk("same", _turn("s1"))) for _ in range(4)),  # new, from several tabs
    ]
    results = _together(*jobs)
    assert not [r for r in results if isinstance(r, Exception)]
    now = _all(c, ann)
    assert sorted(now["c1"]) == [f"t{i}" for i in range(9)] and now["same"] == ["s1"]


def test_nothing_is_left_of_an_account_deleted_meanwhile(start):
    c = start()
    ann, bob = _sign_up(c, "ann"), _sign_up(c, "bob")
    ann_id = c.get(f"{API}/auth/me", headers=ann).json()["user"]["id"]
    _sync(c, bob, _talk("c1", _turn("t1")))

    def hand_in(i: int) -> int:
        body = {"changed": [_talk(f"c{n}", _turn(f"t{i}-{n}")) for n in range(3)]}
        return c.post(f"{API}/conversations/sync", headers=ann, json=body).status_code

    def delete_her() -> None:
        with session_scope() as db:
            service.delete_account(db, ann_id)

    results = _together(*(lambda i=i: hand_in(i) for i in range(6)), delete_her)
    assert results[-1] is None and set(results[:-1]) <= {200, 401}, results
    with session_scope() as db:
        assert db.scalars(select(SavedConversation.user_id).where(SavedConversation.user_id == ann_id)).all() == []
    assert _all(c, bob) == {"c1": ["t1"]}


def test_a_database_that_cannot_be_asked_is_not_taken_for_a_sign_out(start, monkeypatch):
    """Told 401, a browser signs the person out and drops what it kept for the
    account, answers not yet handed in among it. Told 503, it tries again."""
    c = start()
    ann = _sign_up(c)

    def away(*args: Any, **kwargs: Any) -> None:
        raise OperationalError("select", {}, Exception("the server closed the connection unexpectedly"))

    with monkeypatch.context() as during:
        during.setattr(service, "account_for_token", away)
        hers: List[Callable[[], Any]] = [
            lambda: c.post(f"{API}/conversations/sync", headers=ann, json={"have": {}, "changed": [_talk("c1", _turn("t1"))]}),
            lambda: c.delete(f"{API}/conversations", headers=ann),
            lambda: c.get(f"{API}/auth/me", headers=ann),
            lambda: c.get(f"{API}/documents", headers=ann),
        ]
        for request in hers:
            answer = request()
            assert answer.status_code == 503, answer.text
            assert answer.json()["message"] == "The server could not check your sign-in just now. Try again in a moment."
        assert c.get(f"{API}/documents").status_code == 401  # nobody is still nobody
        # Where nobody has to sign in, a request that says who it is from does not go ahead as nobody's.
        assert start(RAG_AUTH__REQUIRED="false").get(f"{API}/documents", headers=ann).status_code == 503
    assert _sync(c, ann, _talk("c1", _turn("t1")))["saved"]  # the same sign-in, once the database is back


def test_a_request_let_in_just_before_its_account_went_keeps_nothing(start):
    """What the test above meets only now and then, every time: the account is
    gone by the time the request, already let in, comes to write."""
    c = start()
    ann = _sign_up(c)
    ann_id = c.get(f"{API}/auth/me", headers=ann).json()["user"]["id"]
    with session_scope() as db:
        service.delete_account(db, ann_id)
    late: List[Callable[[Any], Any]] = [
        lambda db: conversations.sync(db, ann_id, {}, [_talk("c1", _turn("t1"))]),
        lambda db: conversations.delete_one(db, ann_id, "c1"),
        lambda db: conversations.delete_all(db, ann_id),
    ]
    for request in late:
        with pytest.raises(service.AuthError) as refused, session_scope() as db:
            request(db)
        assert refused.value.status == 401
    assert _bodies() == {}
