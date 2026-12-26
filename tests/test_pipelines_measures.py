"""Test sets of an account: whose they are, what a mark in them says, their bounds, and what an import takes.

The library here is a small stand-in with files of known owners, and the text of a file comes from another one, put
where the code looks for the real part (``registry.SEGMENTS_OF``). Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from itertools import count
from types import SimpleNamespace
from typing import Any, Dict, Iterator, List, Optional

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from sqlalchemy import select
from starlette.requests import Request

from src.api.app import create_app
from src.api.routes import test_sets as routes
from src.auth.service import AuthError, delete_account, issue_token
from src.config import PROJECT_ROOT, get_settings, reset_settings_cache
from src.db.models import SavedTestSet, User
from src.db.session import reset_engine, session_scope
from src.evaluation import imported, sets
from src.evaluation.contracts import MarkedQuestion, SetOfQuestions
from src.pipelines import registry
from src.pipelines.contracts import Refused, Segment, SourceFile, ink
from src.pipelines.spec import Cleaning
from src.providers import reset_secret_store
from src.rag_pipeline import RAGPipeline
from tests.pipelines.standins import put_in_place

API = "/api/v1"
SETS = f"{API}/evaluate/test-sets"

PAGES = {
    "ann_lease": ["The rent is 900 euros. It is due on the first day.", "Cats are allowed. The rent is 900 euros."],
    "bob_diary": ["Zephyrine keeps forty jars of quince."],
    "house_rules": ["Quiet hours begin at ten."],
}
RENT, CATS, QUIET = "The rent is 900 euros.", "Cats are allowed.", "Quiet hours begin at ten."
SECRET = "Zephyrine keeps forty jars"

NO_FILE = (404, "not_found", "No such document.")
NO_SET = (404, "not_found", "There is no such test set.")


class Library:
    """As much of the server's library as test sets ask for."""

    library_notice: Optional[str] = None

    def __init__(self) -> None:
        self.files: Dict[str, Dict[str, Any]] = {}

    def add(self, doc_id: str, name: str, owner: Optional[str]) -> None:
        self.files[doc_id] = {"doc_id": doc_id, "document_name": name, "owner_id": owner, "added_at": len(self.files)}

    def document(self, doc_id: str) -> Optional[Dict[str, Any]]:
        return self.files.get(doc_id)

    def documents(self, viewer: Optional[str] = None) -> List[Dict[str, Any]]:
        return sorted((d for d in self.files.values() if d["owner_id"] in (None, viewer)), key=lambda d: -d["added_at"])


def segments(library: Any, doc_id: str, cleaning: Cleaning, *, viewer: Any) -> Optional[SourceFile]:
    document = library.document(doc_id)
    if document is None or document["owner_id"] not in (None, viewer):
        return None
    start, found = 0, []
    for page, text in enumerate(PAGES[doc_id], 1):
        found.append(Segment(doc_id, page, text, start, (), "pdf"))
        start += len(ink(text))
    return SourceFile(doc_id, None, {}, "read", tuple(found))


@pytest.fixture
def server(tmp_path, monkeypatch, database_url) -> Iterator[TestClient]:
    for name, value in {
        "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"), "RAG_PIPELINES__ENABLED": "true",
        "RAG_SECRET_KEY": Fernet.generate_key().decode(),
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_secret_store()
    reset_engine()
    put_in_place(monkeypatch, registry.SEGMENTS_OF.path, segments)
    with TestClient(create_app(init_pipeline=False)) as client:
        client.app.state.pipeline = Library()  # type: ignore[attr-defined]
        yield client
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


class Person:
    """An account, and what it asks the server. It is written into the database: hashing passwords takes most of a test."""

    def __init__(self, client: TestClient, name: str) -> None:
        with session_scope() as db:
            user = User(email=f"{name}@example.com", provider="google", email_verified=True)
            db.add(user)
            db.flush()
            self.id, token = user.id, issue_token(user)
        self.client, self.headers = client, {"Authorization": f"Bearer {token}"}

    def ask(self, method: str, path: str, body: Any = None) -> Any:
        return self.client.request(method, path, headers=self.headers, json=body)

    def make(self, *questions: Dict[str, Any], name: str = "Lease") -> Dict[str, Any]:
        r = self.ask("POST", SETS, {"name": name, "questions": list(questions)})
        assert r.status_code == 201, r.text
        return r.json()

    def take_in(self, set_id: str, text: str, form: str = "csv") -> Dict[str, Any]:
        r = self.ask("POST", f"{SETS}/{set_id}/import", {"form": form, "text": text})
        assert r.status_code == 200, r.text
        return r.json()

    def questions(self, set_id: str) -> List[Dict[str, Any]]:
        return self.ask("GET", f"{SETS}/{set_id}").json()["questions"]


@pytest.fixture
def people(server) -> SimpleNamespace:
    library = server.app.state.pipeline
    admin, ann, bob = (Person(server, name) for name in ("admin", "ann", "bob"))
    library.add("house_rules", "house-rules.txt", None)
    library.add("ann_lease", "lease.pdf", ann.id)
    library.add("bob_diary", "diary.txt", bob.id)
    return SimpleNamespace(admin=admin, ann=ann, bob=bob, library=library)


def asks(question: str, *marks: Dict[str, Any], id: str = "q1", **more: Any) -> Dict[str, Any]:
    return {"id": id, "question": question, "marks": list(marks), **more}


def mark(quote: str = RENT, doc_id: str = "ann_lease", **more: Any) -> Dict[str, Any]:
    return {"doc_id": doc_id, "quote": quote, **more}


def refusal(r: Any) -> tuple:
    return r.status_code, r.json()["code"], r.json()["message"]


# --------------------------------------------------------------------------- #
# One account's, and nobody else's
# --------------------------------------------------------------------------- #


def test_somebody_elses_test_set_is_answered_as_one_that_never_was(people):
    made = people.ann.make(asks("What is the rent?", mark()))
    mine = made["entry"]["id"]
    for other in (people.bob, people.admin):  # the admin has no key to them either
        assert other.ask("GET", SETS).json()["test_sets"] == []
        for method, path, body in (
            ("GET", "", None), ("PUT", "", {"name": "Mine now", "rev": 1}), ("DELETE", "", None),
            ("POST", "/import", {"form": "csv", "text": "question\nWhose is it?"}),
        ):
            answers = [other.ask(method, f"{SETS}/{id_}{path}", body) for id_ in (mine, "never-was")]
            assert [refusal(r) for r in answers] == [NO_SET, NO_SET], (method, path)
            theirs, none = ({**r.json(), "request_id": None} for r in answers)
            assert theirs == none
    after = people.ann.ask("GET", f"{SETS}/{mine}").json()
    assert (after["entry"], after["questions"]) == (made["entry"], made["questions"])


def test_a_mark_in_a_file_one_may_not_read_is_refused_as_one_in_no_file(people):
    ids = ("bob_diary", "never_was")
    for doc_id in ids:
        r = people.ann.ask("POST", SETS, {"name": "Lease", "questions": [asks("Who?", mark(SECRET, doc_id))]})
        assert refusal(r) == NO_FILE
    assert people.ann.ask("GET", SETS).json()["test_sets"] == []

    entry = people.ann.make(asks("What is the rent?", mark()))["entry"]
    for doc_id in ids:
        body = {"name": "Lease", "rev": 1, "questions": [asks("Who?", mark(SECRET, doc_id))]}
        assert refusal(people.ann.ask("PUT", f"{SETS}/{entry['id']}", body)) == NO_FILE
    assert people.ann.ask("GET", SETS).json()["test_sets"] == [entry]


def test_an_import_says_the_same_of_a_file_one_may_not_read_and_of_none(people):
    set_id = people.ann.make()["entry"]["id"]
    for named in ("diary.txt", "bob_diary", "never.txt"):
        told = people.ann.take_in(set_id, f"question,answer,file,quote\nWho?,,{named},{SECRET}")
        assert told["added"] == 0
        assert told["problems"] == [{"line": 2, "message": f"You have no file called “{named}”."}]


def test_find_gives_the_places_of_a_quote_in_a_file_one_may_read(people):
    first, second = 0, len(ink(PAGES["ann_lease"][0] + CATS))
    length = len(ink(RENT))
    asked = {"doc_id": "ann_lease", "quote": "The rent  is\n900 euros."}  # other spaces are the same words
    assert people.ann.ask("POST", f"{API}/evaluate/find", asked).json()["places"] == [
        {"start": first, "end": first + length, "page": 1}, {"start": second, "end": second + length, "page": 2},
    ]
    for person in (people.ann, people.bob):
        shared = person.ask("POST", f"{API}/evaluate/find", {"doc_id": "house_rules", "quote": "at ten"}).json()
        assert len(shared["places"]) == 1
    assert people.ann.ask("POST", f"{API}/evaluate/find", {"doc_id": "ann_lease", "quote": "Dogs are"}).json()["places"] == []


@pytest.mark.parametrize("quote", [SECRET, "words that are nowhere", " \n"])
def test_find_says_the_same_of_a_file_one_may_not_read_and_of_none(people, quote):
    theirs, none = (people.ann.ask("POST", f"{API}/evaluate/find", {"doc_id": doc_id, "quote": quote}) for doc_id in ("bob_diary", "never"))
    assert refusal(theirs) == refusal(none) == NO_FILE
    assert {**theirs.json(), "request_id": None} == {**none.json(), "request_id": None}


def test_a_quote_that_stands_everywhere_gives_the_first_hundred_places(people, monkeypatch):
    monkeypatch.setitem(PAGES, "ann_lease", ["a" * 5000])
    places = people.ann.ask("POST", f"{API}/evaluate/find", {"doc_id": "ann_lease", "quote": "a"}).json()["places"]
    assert [place["start"] for place in places] == list(range(100))


# --------------------------------------------------------------------------- #
# Keeping one
# --------------------------------------------------------------------------- #


def test_a_test_set_is_made_read_changed_and_deleted(people):
    ann = people.ann
    made = ann.make(asks("What is the rent?", mark(), answer="900 euros"), asks("Dogs?", id="q2", not_in_files=True))
    entry = made["entry"]
    assert (entry["name"], entry["questions"], entry["rev"]) == ("Lease", 2, 1)
    assert made["questions"][0] == {
        "id": "q1", "question": "What is the rent?", "answer": "900 euros", "not_in_files": False,
        "marks": [{"doc_id": "ann_lease", "quote": RENT, "degree": 3, "start": 0, "end": len(ink(RENT))}],
    }
    listed = ann.ask("GET", SETS).json()
    assert (listed["test_sets"], listed["most"], listed["most_questions"]) == ([entry], 10, 200)
    assert ann.questions(entry["id"]) == made["questions"]

    changed = ann.ask("PUT", f"{SETS}/{entry['id']}", {"name": "The lease", "rev": 1, "questions": made["questions"][:1]}).json()
    assert (changed["entry"]["name"], changed["entry"]["questions"], changed["entry"]["rev"]) == ("The lease", 1, 2)
    assert ann.questions(entry["id"]) == made["questions"][:1]

    assert ann.ask("DELETE", f"{SETS}/{entry['id']}").json()["deleted"] is True
    assert refusal(ann.ask("GET", f"{SETS}/{entry['id']}")) == refusal(ann.ask("DELETE", f"{SETS}/{entry['id']}")) == NO_SET


def test_a_change_to_an_old_copy_is_refused_and_changes_nothing(people):
    set_id = people.ann.make(asks("What is the rent?"))["entry"]["id"]
    address, new = f"{SETS}/{set_id}", [asks("Are cats allowed?")]
    assert people.ann.ask("PUT", address, {"name": "One", "rev": 1, "questions": new}).status_code == 200
    late = people.ann.ask("PUT", address, {"name": "Two", "rev": 1, "questions": []})
    assert late.status_code == 409 and late.json()["code"] == "changed_elsewhere"
    assert people.ann.ask("PUT", address, {"name": "Three", "questions": []}).status_code == 422  # of which copy?
    now = people.ann.ask("GET", address).json()
    assert (now["entry"]["name"], now["entry"]["rev"], now["questions"][0]["question"]) == ("One", 2, "Are cats allowed?")


def test_of_two_changes_at_the_same_moment_one_is_refused(people, monkeypatch):
    """The other one comes while this one is still looking for its quotes, after it has read the test set."""
    set_id = people.ann.make(asks("What is the rent?"))["entry"]["id"]
    sent = [MarkedQuestion(id="q1", question="Mine?")]
    real = sets._to_keep

    def slowly(*args: Any) -> Any:
        monkeypatch.setattr(sets, "_to_keep", real)
        sets.change(people.library, people.ann.id, set_id, 1, "The other", sent)
        return real(*args)

    monkeypatch.setattr(sets, "_to_keep", slowly)
    with pytest.raises(Refused) as refused:
        sets.change(people.library, people.ann.id, set_id, 1, "This one", sent)
    assert refused.value.code == "changed_elsewhere"
    assert [entry.name for entry in sets.listed(people.ann.id)] == ["The other"]


def test_a_new_name_alone_leaves_the_questions(people):
    made = people.ann.make(asks("What is the rent?", mark()))
    r = people.ann.ask("PUT", f"{SETS}/{made['entry']['id']}", {"name": "Rent", "rev": 1})
    assert (r.json()["entry"]["name"], r.json()["questions"]) == ("Rent", made["questions"])


def test_an_account_has_ten_test_sets_of_two_hundred_questions(people):
    ann = people.ann
    many = [asks(f"Question {n}?", id=f"q{n}") for n in range(201)]
    too_many = ann.ask("POST", SETS, {"name": "All", "questions": many})
    assert (too_many.status_code, too_many.json()["code"]) == (422, "too_many_questions")
    first = ann.make(*many[:200])["entry"]
    more = ann.ask("PUT", f"{SETS}/{first['id']}", {"name": "All", "rev": 1, "questions": many})
    assert (more.status_code, more.json()["code"]) == (422, "too_many_questions")
    for n in range(9):
        ann.make(name=f"Set {n}")
    eleventh = ann.ask("POST", SETS, {"name": "One more"})
    assert (eleventh.status_code, eleventh.json()["code"]) == (409, "too_many_test_sets")
    assert len(ann.ask("GET", SETS).json()["test_sets"]) == 10
    people.bob.make()  # his are counted for themselves
    ann.ask("DELETE", f"{SETS}/{first['id']}")
    ann.make()


def test_two_questions_with_one_id_are_refused(people):
    r = people.ann.ask("POST", SETS, {"name": "Lease", "questions": [asks("One?"), asks("Two?")]})
    assert (r.status_code, r.json()["code"]) == (422, "same_id")


def test_a_test_set_that_no_answer_could_carry_is_refused(people, monkeypatch):
    monkeypatch.setattr(sets, "SET_BYTES", 500)
    r = people.ann.ask("POST", SETS, {"name": "Lease", "questions": [asks("Long?", answer="x" * 600)]})
    assert (r.status_code, r.json()["code"]) == (413, "too_large")


def test_the_account_is_gone_before_its_test_set_is_written(people):
    with session_scope() as db:
        delete_account(db, people.ann.id)
    with pytest.raises(AuthError):
        sets.make(people.library, people.ann.id, SetOfQuestions(name="Lease"))
    with session_scope() as db:
        assert db.scalars(select(SavedTestSet.id)).all() == []


# --------------------------------------------------------------------------- #
# Marks, and what becomes of their files
# --------------------------------------------------------------------------- #


def test_of_several_places_a_mark_takes_the_one_that_was_pointed_at(people):
    second = len(ink(PAGES["ann_lease"][0] + CATS))
    made = people.ann.make(asks("What is the rent?", mark(start=second)), asks("The rent?", mark(), id="q2"))
    assert [question["marks"][0]["start"] for question in made["questions"]] == [second, 0]


def test_a_quote_that_is_not_in_its_file_is_kept_without_a_place(people):
    [question] = people.ann.make(asks("Dogs?", mark("Dogs are allowed.")))["questions"]
    assert (question["marks"][0]["quote"], question["marks"][0]["start"], question["marks"][0]["end"]) == ("Dogs are allowed.", None, None)


def test_the_same_words_marked_twice_are_one_mark(people):
    [question] = people.ann.make(asks("Rent?", mark(), mark("The rent is 900\neuros."), mark(CATS)))["questions"]
    assert [one["quote"] for one in question["marks"]] == [RENT, CATS]


def test_a_deleted_file_leaves_its_marks_without_a_place_and_the_set_can_still_be_changed(people):
    ann, second = people.ann, len(ink(PAGES["ann_lease"][0] + CATS))
    made = ann.make(asks("What is the rent?", mark(start=second)), asks("When is it quiet?", mark(QUIET, "house_rules"), id="q2"))
    address = f"{SETS}/{made['entry']['id']}"
    gone = people.library.files.pop("ann_lease")

    read = ann.ask("GET", address).json()
    rent, quiet = (question["marks"][0] for question in read["questions"])
    assert (rent["quote"], rent["start"], rent["end"], quiet["start"]) == (RENT, None, None, 0)
    again = ann.ask("PUT", address, {"name": "Lease", "rev": 1, "questions": read["questions"]})
    assert again.status_code == 200 and again.json()["questions"] == read["questions"]
    new = ann.ask("PUT", address, {"name": "Lease", "rev": 2, "questions": [asks("Cats?", mark(CATS))]})
    assert refusal(new) == NO_FILE  # a mark that was not there before needs its file

    people.library.files["ann_lease"] = gone  # the same file, added again: the mark is where it was
    assert ann.questions(made["entry"]["id"])[0]["marks"][0]["start"] == second


def test_marks_go_with_a_file_that_is_replaced(people, monkeypatch):
    ann = people.ann
    second = len(ink(PAGES["ann_lease"][0] + CATS))
    set_id = ann.make(asks("Rent?", mark(start=second), mark(CATS)), asks("Quiet?", mark(QUIET, "house_rules"), id="q2"))["entry"]["id"]
    other = ann.make(name="Nothing of that file")["entry"]
    monkeypatch.setitem(PAGES, "ann_lease_2", [f"{RENT} It is paid by the tenant.", f"No animals. As before: {RENT}"])
    people.library.add("ann_lease_2", "lease.pdf", ann.id)
    sets.follow(people.library, ann.id, "ann_lease", "ann_lease_2")
    del people.library.files["ann_lease"]

    rent, cats = ann.questions(set_id)[0]["marks"]
    now = len(ink(f"{RENT} It is paid by the tenant. No animals. As before:"))
    assert (rent["doc_id"], rent["start"]) == ("ann_lease_2", now)  # of its two places the one nearest to the old
    assert (cats["doc_id"], cats["start"]) == ("ann_lease_2", None)
    assert ann.questions(set_id)[1]["marks"][0]["start"] == 0
    assert {entry.id: entry.rev for entry in sets.listed(ann.id)} == {set_id: 2, other["id"]: 1}


def test_test_sets_of_one_second_stand_in_the_order_they_were_changed_in(people, monkeypatch):
    """The times are whole seconds, and between equal ones the ids went, which are made up. A file that is replaced changes every
    set with a mark in it at once: their order stays."""
    ann, numbers = people.ann, count(1)
    monkeypatch.setattr(sets, "uuid", SimpleNamespace(uuid4=lambda: uuid.UUID(int=next(numbers))))
    monkeypatch.setattr(sets, "_seconds", lambda: 1_790_000_000)
    ids = [ann.make(asks("Rent?", mark()), name=name)["entry"]["id"] for name in ("one", "two", "three")]

    def listed() -> List[str]:
        return [entry["name"] for entry in ann.ask("GET", SETS).json()["test_sets"]]

    assert listed() == ["three", "two", "one"]
    assert ann.ask("PUT", f"{SETS}/{ids[0]}", {"name": "one, changed", "rev": 1}).status_code == 200
    assert listed() == ["one, changed", "three", "two"]
    monkeypatch.setitem(PAGES, "ann_lease_2", PAGES["ann_lease"])
    people.library.add("ann_lease_2", "lease.pdf", ann.id)
    sets.follow(people.library, ann.id, "ann_lease", "ann_lease_2")
    assert listed() == ["one, changed", "three", "two"] and ann.questions(ids[1])[0]["marks"][0]["doc_id"] == "ann_lease_2"


def test_while_the_library_cannot_be_read_no_mark_is_said_to_be_gone(people):
    set_id = people.ann.make(asks("Rent?", mark()))["entry"]["id"]
    people.library.library_notice = "The files cannot be read just now."
    for method, path, body in (
        ("GET", f"{SETS}/{set_id}", None), ("PUT", f"{SETS}/{set_id}", {"name": "Lease", "rev": 1}),
        ("POST", SETS, {"name": "Lease"}), ("POST", f"{SETS}/{set_id}/import", {"form": "csv", "text": "Rent?"}),
        ("POST", f"{API}/evaluate/find", {"doc_id": "ann_lease", "quote": RENT}),
    ):
        r = people.ann.ask(method, path, body)
        assert (r.status_code, r.json()["message"]) == (503, "The files cannot be read just now."), (method, path)
    assert len(people.ann.ask("GET", SETS).json()["test_sets"]) == 1


# --------------------------------------------------------------------------- #
# What is stored
# --------------------------------------------------------------------------- #


def test_nothing_of_it_can_be_read_in_the_database_and_nothing_stands_in_the_log(people, caplog):
    caplog.set_level(logging.DEBUG)
    made = people.ann.make(asks("How many jars of quince?", mark(CATS), answer="Forty marmalades"), name="Orchard ledger")
    set_id = made["entry"]["id"]
    people.ann.ask("GET", f"{SETS}/{set_id}")
    people.ann.take_in(set_id, "question,answer,file,quote\nWhich zeppelin?,A pilot,lease.pdf,lighthouse\nWhich orchard?")
    people.ann.ask("PUT", f"{SETS}/{set_id}", {"name": "Orchard ledger", "rev": 1, "questions": [asks("Quince?", mark("Quince", "never"))]})
    people.ann.ask("POST", f"{API}/evaluate/find", {"doc_id": "ann_lease", "quote": "lighthouse marmalade"})
    said = caplog.text.lower()
    with session_scope() as db:
        [row] = db.scalars(select(SavedTestSet)).all()
        stored = (row.head + row.body).lower()
    for word in ("orchard", "ledger", "quince", "marmalade", "cats", "zeppelin", "pilot", "lighthouse"):
        assert word not in said and word.encode() not in stored


def test_one_that_was_saved_with_another_key_says_so_is_left_alone_and_can_be_deleted(people, monkeypatch):
    set_id = people.ann.make(asks("Rent?", mark()))["entry"]["id"]
    before = _row(set_id).body
    monkeypatch.setenv("RAG_SECRET_KEY", Fernet.generate_key().decode())
    reset_settings_cache()
    [entry] = people.ann.ask("GET", SETS).json()["test_sets"]
    assert (entry["id"], entry["name"], entry["questions"]) == (set_id, sets.UNREADABLE, 0)
    for method, path, body in (
        ("GET", "", None), ("PUT", "", {"name": "Lease", "rev": 1, "questions": []}), ("POST", "/import", {"form": "csv", "text": "Rent?"}),
    ):
        r = people.ann.ask(method, f"{SETS}/{set_id}{path}", body)
        assert (r.status_code, r.json()["code"]) == (409, "unreadable"), method
    assert _row(set_id).body == before
    assert people.ann.ask("DELETE", f"{SETS}/{set_id}").status_code == 200


def _row(set_id: str) -> SavedTestSet:
    with session_scope() as db:
        return db.scalars(select(SavedTestSet).where(SavedTestSet.id == set_id)).one()


# --------------------------------------------------------------------------- #
# Bringing questions in
# --------------------------------------------------------------------------- #


def test_every_line_that_does_not_fit_is_named_and_the_rest_is_taken(people):
    ann = people.ann
    set_id = ann.make()["entry"]["id"]
    told = ann.take_in(set_id, "\n".join([
        "question,right answer,file,quoted words",
        f"What is the rent?,900 euros,lease.pdf,{RENT}",
        ",900 euros,lease.pdf,The rent",
        "Who keeps quince?,Zephyrine,diary.txt,Zephyrine keeps",
        "Are dogs allowed?,No,lease.pdf,Dogs are not allowed",
        "Which day?,The first,lease.pdf,",
        "Which hour?,Ten,,Quiet hours",
        "",
        f'"Two lines,\nand a comma?",,LEASE.PDF,{CATS}',
        f"{'x' * 2001},,,",
        "When is it quiet?,,house-rules.txt,at ten",
    ]))
    assert told["added"] == 3
    assert told["problems"] == [
        {"line": 3, "message": "There is no question in this line."},
        {"line": 4, "message": "You have no file called “diary.txt”."},
        {"line": 5, "message": "These words are not in “lease.pdf”."},
        {"line": 6, "message": "It names a file and quotes no words of it."},
        {"line": 7, "message": "It quotes words and does not say from which file."},
        {"line": 11, "message": "The question has 2,001 characters. It can have up to 2,000."},
    ]
    taken = ann.questions(set_id)
    assert [question["question"] for question in taken] == ["What is the rent?", "Two lines,\nand a comma?", "When is it quiet?"]
    assert taken[0]["answer"] == "900 euros" and taken[1]["answer"] is None
    assert taken[1]["marks"][0] == {"doc_id": "ann_lease", "quote": CATS, "degree": 3, "start": len(ink(PAGES["ann_lease"][0])),
                                    "end": len(ink(PAGES["ann_lease"][0] + CATS))}


def test_columns_go_by_their_names_or_else_by_their_order(people):
    ann = people.ann
    by_name = ann.make()["entry"]["id"]
    told = ann.take_in(by_name, f"Quote;Notes;FILE;Degree;Question\n{RENT};mine;lease.pdf;2;Rent?")
    assert (told["added"], told["problems"]) == (1, [])
    [question] = ann.questions(by_name)
    assert (question["question"], question["answer"], question["marks"][0]["degree"]) == ("Rent?", None, 2)
    by_order = ann.make()["entry"]["id"]
    assert ann.take_in(by_order, f"Rent?,900,lease.pdf,{RENT}")["added"] == 1
    assert ann.questions(by_order)[0]["marks"][0]["start"] == 0


def test_lines_with_the_same_question_are_one_and_the_same_file_twice_adds_nothing(people):
    ann = people.ann
    set_id = ann.make()["entry"]["id"]
    text = f"question,answer,file,quote\nWhat holds?,Two things,lease.pdf,{RENT}\nWhat holds?,,lease.pdf,{CATS}"
    assert ann.take_in(set_id, text)["added"] == 1
    [question] = ann.questions(set_id)
    assert (question["answer"], [one["quote"] for one in question["marks"]]) == ("Two things", [RENT, CATS])
    rev = _row(set_id).rev
    assert (ann.take_in(set_id, text)["added"], ann.questions(set_id), _row(set_id).rev) == (0, [question], rev)
    other = ann.take_in(set_id, "What holds?,Something else")
    assert other["problems"] == [{"line": 1, "message": "This question is there already, with another right answer."}]


def test_json_lines_are_taken_in_the_sites_own_form_and_in_that_of_ragas(people):
    ann = people.ann
    set_id = ann.make()["entry"]["id"]
    own = {"id": "x", "question": "Rent?", "answer": None, "not_in_files": False, "marks": [mark(), mark(QUIET, "house_rules", degree=1)]}
    told = ann.take_in(set_id, "\n".join([
        json.dumps(own),
        json.dumps({"user_input": "Cats?", "reference": "Yes", "retrieved_contexts": ["…"], "file": "lease.pdf", "quote": CATS}),
        json.dumps({"question": "Dogs?", "not_in_files": True}),
        "{not json",
        '["a", "list"]',
        json.dumps({"question": ["a list"]}),
        json.dumps({"question": "How much?", "answer": 900}),
        json.dumps({"question": "One bad mark?", "marks": [mark(), mark("Nowhere.")]}),
        json.dumps({"question": "Which degree?", "file": "lease.pdf", "quote": CATS, "degree": 4}),
        json.dumps({"question": "Both?", "not_in_files": True, "file": "lease.pdf", "quote": CATS}),
        "[" * 100_000,
    ]), form="jsonl")
    assert told["added"] == 4
    assert told["problems"] == [
        {"line": 4, "message": "This line is not JSON."},
        {"line": 5, "message": "This line is no object with a question in it."},
        {"line": 6, "message": "“question” is no text."},
        {"line": 8, "message": "These words are not in “ann_lease”."},
        {"line": 9, "message": "The degree is 3 (it answers the question), 2 (it helps) or 1 (it touches it)."},
        {"line": 10, "message": "It says that the files do not have the answer, and quotes them."},
        {"line": 11, "message": "This line is not JSON."},
    ]
    taken = ann.questions(set_id)
    assert [(q["question"], q["answer"], q["not_in_files"], len(q["marks"])) for q in taken] == [
        ("Rent?", None, False, 2), ("Cats?", "Yes", False, 1), ("Dogs?", None, True, 0), ("How much?", "900", False, 0),
    ]
    assert taken[0]["marks"][1]["degree"] == 1


def test_two_questions_with_the_same_words_are_both_kept(people):
    """They can be made by hand, and an import must not lose one."""
    made = people.ann.make(asks("Rent?", answer="900"), asks("Rent?", id="q2", answer="950"))
    assert people.ann.take_in(made["entry"]["id"], "Rent?\nCats?")["added"] == 1
    assert people.ann.questions(made["entry"]["id"])[:2] == made["questions"]


@pytest.mark.parametrize("cell", ["=1+1", "+49 30 1234", "-5 degrees", "@SUM(A1)", "=HYPERLINK(\"http://x\",\"y\")", "'=1"])
def test_a_cell_that_a_spreadsheet_would_work_out_is_text_in_and_out(people, monkeypatch, cell):
    monkeypatch.setitem(PAGES, "ann_lease", [f"Before {cell} after"])
    set_id = people.ann.make()["entry"]["id"]
    quoted = '"' + cell.replace('"', '""') + '"'
    told = people.ann.take_in(set_id, f"{quoted},{quoted},lease.pdf,{quoted}\n")
    assert (told["added"], told["problems"]) == (1, [])
    [question] = people.ann.questions(set_id)
    assert (question["question"], question["answer"], question["marks"][0]["quote"]) == (cell, cell, cell)
    r = people.ann.ask("POST", f"{SETS}/{set_id}/import", {"form": "jsonl", "text": json.dumps({"question": f"{cell} again"})})
    assert r.json()["added"] == 1 and people.ann.questions(set_id)[1]["question"] == f"{cell} again"


def test_a_full_test_set_takes_no_more_and_says_from_which_line_on(people):
    ann = people.ann
    set_id = ann.make(*(asks(f"Question {n}?", id=f"q{n}") for n in range(199)))["entry"]["id"]
    told = ann.take_in(set_id, "One?\nQuestion 5?\nTwo?\nThree?\n")
    assert told["added"] == 1
    assert told["problems"] == [
        {"line": 3, "message": "A test set holds up to 200 questions. This line and those after it were left out."},
    ]
    assert len(ann.questions(set_id)) == 200


def test_a_question_has_ten_marks_at_most(people, monkeypatch):
    monkeypatch.setitem(PAGES, "ann_lease", [" ".join(f"Fact {n}." for n in range(100, 112))])
    set_id = people.ann.make()["entry"]["id"]
    told = people.ann.take_in(set_id, "\n".join(f"Facts?,,lease.pdf,Fact {n}." for n in range(100, 112)))
    assert [problem["line"] for problem in told["problems"]] == [11, 12]
    assert told["problems"][0]["message"] == "A question can have up to 10 quotes, and this one has them already."
    assert len(people.ann.questions(set_id)[0]["marks"]) == 10


def test_of_many_lines_that_do_not_fit_the_first_are_named_and_the_others_counted(people):
    set_id = people.ann.make()["entry"]["id"]
    told = people.ann.take_in(set_id, "question,answer\n" + ",no question\n" * 250)
    assert len(told["problems"]) == imported.NAMED + 1
    assert told["problems"][-1] == {"line": imported.NAMED + 2, "message": "150 more lines do not fit, from this one on."}


def test_an_import_reads_so_many_lines_and_no_more(people, monkeypatch):
    monkeypatch.setattr(imported, "LINES", 3)
    set_id = people.ann.make()["entry"]["id"]
    told = people.ann.take_in(set_id, "One?\nTwo?\nThree?\nFour?\nFive?")
    assert told["added"] == 3
    assert told["problems"] == [{"line": 4, "message": "An import reads up to 3 lines. This one and those after it were left out."}]


def test_a_quotation_mark_that_is_never_closed_costs_its_own_rows_and_no_server(people):
    set_id = people.ann.make()["entry"]["id"]
    told = people.ann.take_in(set_id, 'question,answer\nRent?,900\n"Open?,1\n' + "x" * 200_000 + "\nCats?,Yes")
    assert told["problems"][0] == {"line": 3, "message": "This line cannot be read as CSV."}
    assert [question["question"] for question in people.ann.questions(set_id)][0] == "Rent?"


def test_halves_of_characters_and_zeros_do_no_harm(people):
    set_id = people.ann.make()["entry"]["id"]
    assert people.ann.take_in(set_id, '{"question": "Half \\ud83d?"}\n{"question": "Zero\\u0000?"}', form="jsonl")["added"] == 2
    assert people.ann.take_in(set_id, "\ufeffquestion\nNul\x00l?")["added"] == 1
    assert [question["question"] for question in people.ann.questions(set_id)] == ["Half ??", "Zero?", "Null?"]


def test_of_two_files_with_one_name_the_newest_that_holds_the_words_is_taken(people, monkeypatch):
    monkeypatch.setitem(PAGES, "ann_new", ["The rent is 950 euros."])
    people.library.add("ann_new", "lease.pdf", people.ann.id)
    set_id = people.ann.make()["entry"]["id"]
    assert people.ann.take_in(set_id, f"Old?,,lease.pdf,{RENT}\nNew?,,lease.pdf,The rent is 950 euros.\nBoth?,,lease.pdf,The rent is")["added"] == 3
    assert [question["marks"][0]["doc_id"] for question in people.ann.questions(set_id)] == ["ann_lease", "ann_new", "ann_new"]


def test_a_huge_file_is_refused_before_it_is_read_whole(people):
    """The answer comes from the length that is announced or, without one, as soon as too much has arrived."""
    read: List[int] = []

    async def receive() -> Dict[str, Any]:
        read.append(1_000_000)
        return {"type": "http.request", "body": b"x" * read[-1], "more_body": True}  # and it never ends

    def sent(*headers: Any) -> None:
        read.clear()
        scope = {"type": "http", "method": "POST", "path": "/", "headers": list(headers)}
        with pytest.raises(Refused) as refused:
            asyncio.run(routes._as_far_as_it_fits(Request(scope, receive)))
        assert (refused.value.status, refused.value.code) == (413, "too_large")

    sent((b"content-length", str(routes.IMPORT_BYTES + 1).encode()))
    assert read == []
    sent()
    assert sum(read) <= routes.IMPORT_BYTES + 1_000_000


def test_a_text_that_is_too_long_is_refused_in_words_for_a_person(people):
    set_id = people.ann.make()["entry"]["id"]
    r = people.ann.ask("POST", f"{SETS}/{set_id}/import", {"form": "csv", "text": "x" * 2_000_001})
    assert refusal(r) == (413, "too_large", "This is too much for one import, which takes up to 2,000,000 characters.")
    for body in ({"form": "xlsx", "text": "Rent?"}, {"form": "csv"}, [], {"form": "csv", "text": "Rent?", "more": 1}):
        r = people.ann.ask("POST", f"{SETS}/{set_id}/import", body)
        assert (r.status_code, r.json()["code"]) == (422, "validation_error")


def test_the_import_describes_what_it_takes(server):
    route = server.app.openapi()["paths"][f"{API}/evaluate/test-sets/{{test_set_id}}/import"]["post"]
    schema = route["requestBody"]["content"]["application/json"]["schema"]
    assert set(schema["properties"]) == {"form", "text"}


# --------------------------------------------------------------------------- #
# With the server's own library
# --------------------------------------------------------------------------- #


@pytest.mark.skipif(not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first")
def test_with_the_real_library_a_mark_goes_with_its_file_and_nobody_elses_can_be_read(server, monkeypatch):
    """The library of the other tests is a stand-in: this one holds it to the real one. The text of a file is put together
    from its passages, which here is one."""
    library = RAGPipeline(settings=get_settings())
    server.app.state.pipeline = library

    def from_passages(library: Any, doc_id: str, cleaning: Cleaning, *, viewer: Any) -> Optional[SourceFile]:
        found = library.document_passages(viewer, doc_id)
        if found is None:
            return None
        [passage] = found[1]
        return SourceFile(doc_id, None, {}, "put_together", (Segment(doc_id, None, passage["text"], 0, (), ""),))

    put_in_place(monkeypatch, registry.SEGMENTS_OF.path, from_passages)
    ann, bob = Person(server, "ann"), Person(server, "bob")
    for person, text in ((ann, PAGES["ann_lease"][0]), (bob, PAGES["bob_diary"][0])):
        r = person.ask("POST", f"{API}/ingest/text", {"documents": [text]})
        assert r.status_code == 200, r.text
    [mine], [theirs] = ([d["doc_id"] for d in person.ask("GET", f"{API}/documents").json()["documents"]] for person in (ann, bob))

    assert ann.ask("POST", f"{API}/evaluate/find", {"doc_id": mine, "quote": RENT}).json()["places"][0]["start"] == 0
    assert refusal(ann.ask("POST", f"{API}/evaluate/find", {"doc_id": theirs, "quote": SECRET})) == NO_FILE
    assert refusal(ann.ask("POST", SETS, {"name": "Lease", "questions": [asks("Who?", mark(SECRET, theirs))]})) == NO_FILE
    set_id = ann.make(asks("Rent?", mark(doc_id=mine)))["entry"]["id"]
    assert ann.take_in(set_id, f"question,file,quote\nWhen?,{mine},the first day\nWho?,{theirs},{SECRET}")["added"] == 1
    assert [q["marks"][0]["start"] is None for q in ann.questions(set_id)] == [False, False]
    assert ann.ask("DELETE", f"{API}/documents/{mine}").status_code == 200
    assert [q["marks"][0]["start"] is None for q in ann.questions(set_id)] == [True, True]
