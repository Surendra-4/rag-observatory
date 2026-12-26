"""What the tests of measuring share: a small library with owners, a search over it, a chat model that answers and judges by
rules, and a clock that only the test moves. None of it asks a model or takes real time.
"""

from __future__ import annotations

import re
from collections import Counter
from types import SimpleNamespace
from typing import Any, Callable, Dict, Iterator, List, Mapping, Optional, Sequence, Tuple

import numpy as np
from fastapi.testclient import TestClient

from src.auth.service import issue_token
from src.config import get_settings
from src.db.models import User
from src.db.session import session_scope
from src.evaluation import going, runs
from src.pipelines import registry
from src.pipelines.contracts import Found, NotNow, Outcome, Purpose, Refused, Reply, Segment, SourceFile, ink
from src.pipelines.spec import Cleaning, Pipeline
from src.providers import ProviderError
from tests.pipelines.standins import WordVectors, by_meaning, put_in_place, sending, set_of

API = "/api/v1/evaluate"

RENT = "The rent is 900 euros."
DUE = "It is due on the first day of each month."
CATS = "Cats are allowed in the flat."
DOGS = "Dogs need the consent of Maria Keller."
QUIET = "Quiet hours begin at ten in the evening."
QUINCE = "Zephyrine keeps forty jars of quince."


# --------------------------------------------------------------------------- #
# The files, and searching them
# --------------------------------------------------------------------------- #


class Library:
    """As much of the server's library as measuring asks for."""

    library_notice: Optional[str] = None
    chat_model_missing = None

    def __init__(self) -> None:
        self.files: Dict[str, Dict[str, Any]] = {}
        self.llm = SimpleNamespace(name="scripted", model="judge-1")
        self.read_for: List[Any] = []  # who the text of a file was read for

    @property
    def settings(self) -> Any:
        return get_settings()

    def add(self, doc_id: str, name: str, owner: Optional[str], *pages: Sequence[str]) -> None:
        """Each page is a list of passages."""
        self.files[doc_id] = {"name": name, "owner": owner, "pages": [list(page) for page in pages], "at": len(self.files)}

    def document(self, doc_id: str) -> Optional[Dict[str, Any]]:
        file = self.files.get(doc_id)
        return file and {"doc_id": doc_id, "document_name": file["name"], "owner_id": file["owner"], "added_at": file["at"]}

    def documents(self, viewer: Optional[str] = None) -> List[Dict[str, Any]]:
        known = [self.document(doc_id) for doc_id in self.files]
        return [document for document in known if document and document["owner_id"] in (None, viewer)]

    def embed_queries(self, viewer: Any, texts: Sequence[str]) -> List[np.ndarray]:
        return list(WordVectors()(texts))

    def segments_of(self, library: Any, doc_id: str, cleaning: Cleaning, *, viewer: Any) -> Optional[SourceFile]:
        self.read_for.append(viewer)
        file = self.files.get(doc_id)
        if file is None or file["owner"] not in (None, viewer):
            return None
        start, found = 0, []
        for number, page in enumerate(file["pages"], 1):
            text = " \n".join(page)
            found.append(Segment(doc_id, number, text, start, (), "pdf"))
            start += len(ink(text))
        return SourceFile(doc_id, file["name"], {}, "read", tuple(found))


class SearchIt:
    """``run.search`` over the files that the asker may read, by the words of the question."""

    def __init__(self, clock: "Clock") -> None:
        self.clock, self.asked = clock, []  # type: ignore[var-annotated]
        self.takes_s, self.rewords, self.sends = 0.0, False, True
        self.goes_on_without = True  # a reply, as the real one does: the question is then searched for as it is
        self.trouble: List[Exception] = []

    def __call__(
        self, library: Any, pipeline: Pipeline, question: str, *, viewer: Any, desk: Any, document_ids: Any = None,
        k: Optional[int] = None, steps: Any = None,
    ) -> Outcome:
        self.asked.append((viewer, question))
        self.clock.passes(self.takes_s)
        if self.trouble:
            raise self.trouble.pop(0)
        if self.rewords:
            try:
                question = desk.ask("question", "Say it in other words.", question, max_tokens=50).text
            except (Refused, ProviderError):
                if not self.goes_on_without:
                    raise
        files = {
            doc_id: {
                "name": file["name"], "kind": "pdf", "added_at": 0, "labels": (),
                "passages": [(number, (), text) for number, page in enumerate(file["pages"], 1) for text in page],
            } for doc_id, file in library.files.items() if file["owner"] in (None, viewer)
        }
        passages = set_of(files)
        hits = by_meaning(passages, question, np.ones(len(passages), dtype=bool))[:10] if len(passages) else []
        sent = [sending(passages, hit.row) for hit in hits[:pipeline.sent.count]] if self.sends else []
        return Outcome(question, [{"text": one.text} for one in sent], Found(hits, sent), passages, {"question": 1.0, "searching": 12.0, "sent": 0.4})


# --------------------------------------------------------------------------- #
# The chat model
# --------------------------------------------------------------------------- #

_BLOCK = re.compile(r"^=== (\w{12}) (question|passages|answer|right answer) begin ===\n(.*?)\n^=== \1 \2 end ===$", re.S | re.M)


def blocks(user: str) -> Dict[str, str]:
    """What stands between the marks of a message."""
    return {what: text for _, what, text in _BLOCK.findall(user)}


def numbered(passages: str) -> List[str]:
    return [text.strip() for text in re.split(r"(?:\A|\n\n)\[\d+\] ", passages) if text.strip()]


def _statements(text: str) -> List[Tuple[str, List[int]]]:
    """Its sentences, each with the numbers it cites."""
    parts = re.split(r"(?<=[.!?])\s+(?!\[)", text.strip())
    return [(re.sub(r"\s*\[\d+\]", "", part).strip(), [int(n) for n in re.findall(r"\[(\d+)\]", part)]) for part in parts if part.strip()]


def by_the_rules(user: str) -> Dict[str, Any]:
    """A judgement of what the message holds: a statement is supported by a passage that holds its words, and stands in the
    other answer if that one has its words. It takes no order from anything."""
    said = blocks(user)
    passages, right = numbered(said["passages"]), said.get("right answer")

    def support(text: str) -> Dict[str, Any]:
        by = [n for n, passage in enumerate(passages, 1) if ink(text.rstrip(".")) in ink(passage)]
        return {"statement": text, "supported_by": by, "only_together": False}

    given = [
        {**support(text), "cites": [n for n in cites if n <= len(passages)], **({} if right is None else {"in_right_answer": ink(text) in ink(right)})}
        for text, cites in _statements(said["answer"])
    ]
    form = {
        "answer_statements": given, "useful_passages": [n for n, passage in enumerate(passages, 1) if ink(passage) in ink(right or said["answer"])],
        "questions": [said["question"], said["question"] + " Please.", "What does the file say?"], "evasive": False, "says_not_there": False,
    }
    if right is not None:
        form["right_answer_statements"] = [{**support(text), "in_answer": ink(text) in ink(said["answer"])} for text, _ in _statements(right)]
        form["names"] = re.findall(r"\b[A-Z][a-z]+ [A-Z][a-z]+\b|\b\d+\b", right)
    return form


class Chat:
    """A desk with so many calls. It writes the first passage as the answer, and judges by the rules above."""

    def __init__(self, clock: "Clock") -> None:
        self.clock = clock
        self.calls: Optional[int] = None  # None: no limit
        self.asked: List[Dict[str, Any]] = []
        self.opened_for: List[str] = []
        self.takes_s, self.wait_s = 0.0, 3600
        self.trouble: List[BaseException] = []
        self.meanwhile: Optional[Callable[[], None]] = None  # done once, while a call is on its way
        self.writes: Callable[[str], str] = lambda user: f"{re.search(r'^.1. (.*)$', user, re.M).group(1)} [1]"  # type: ignore[union-attr]
        self.judges: Callable[[str], Any] = by_the_rules

    def open(self, library: Any, user: Any) -> "Chat":
        self.opened_for.append(user.id)
        return self

    def left(self, purpose: Purpose) -> Optional[int]:
        return self.calls

    def ask(
        self, purpose: Purpose, system: str, user: str, *, form: Optional[Mapping[str, Any]] = None, max_tokens: int = 512,
        temperature: float = 0.2,
    ) -> Reply:
        if self.calls == 0:
            raise NotNow(self.wait_s, "Measuring has used its share of the chat model for today.")
        if self.trouble:
            raise self.trouble.pop(0)
        self.asked.append({"purpose": purpose, "system": system, "user": user, "form": form, "max_tokens": max_tokens, "temperature": temperature})
        self.calls = None if self.calls is None else self.calls - 1
        self.clock.passes(self.takes_s)
        meanwhile, self.meanwhile = self.meanwhile, None
        if meanwhile:
            meanwhile()
        if purpose == "answer":
            return Reply(self.writes(user), None, read=100, wrote=10, model="judge-1")
        if purpose == "question":
            return Reply(f"{user} (reworded)", None, read=30, wrote=5, model="judge-1")
        said = self.judges(user)
        return Reply(str(said), said if isinstance(said, dict) else None, read=2000, wrote=400, model="judge-1")

    def of(self, purpose: str) -> List[Dict[str, Any]]:
        return [one for one in self.asked if one["purpose"] == purpose]

    def twice(self) -> List[Any]:
        """What was asked more than once."""
        return [what for what, times in Counter((one["purpose"], one["system"], one["user"]) for one in self.asked).items() if times > 1]


# --------------------------------------------------------------------------- #
# Time, and people
# --------------------------------------------------------------------------- #


class Clock:
    def __init__(self) -> None:
        self.at = 1_798_200_000.0

    def passes(self, seconds: float) -> None:
        self.at += seconds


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
        return self.client.request(method, f"{API}{path}", headers=self.headers, json=body)

    def told(self, method: str, path: str, body: Any = None) -> Dict[str, Any]:
        """Its answer, which has to be one."""
        r = self.ask(method, path, body)
        assert r.status_code in (200, 201), r.text
        return r.json()

    def make_set(self, *questions: Mapping[str, Any], name: str = "Lease") -> str:
        return self.told("POST", "/test-sets", {"name": name, "questions": list(questions)})["entry"]["id"]

    def begin(self, test_set: str, metrics: Sequence[str] = ("recall",), **more: Any) -> str:
        return self.told("POST", "/runs", {"test_set": test_set, "metrics": list(metrics), **more})["id"]

    def go(self, run_id: str) -> Dict[str, Any]:
        return self.told("POST", f"/runs/{run_id}/go")

    def to_the_end(self, run_id: str, most: int = 20) -> Dict[str, Any]:
        for _ in range(most):
            if self.go(run_id)["entry"]["state"] == "done":
                return self.told("GET", f"/runs/{run_id}")
        raise AssertionError("it does not come to an end")


def asks(question: str, right: Optional[str] = None, *marks: Tuple[str, str], id: str = "q1", **more: Any) -> Dict[str, Any]:
    return {"id": id, "question": question, "answer": right, "marks": [{"doc_id": doc_id, "quote": quote} for doc_id, quote in marks], **more}


def three_questions() -> List[Dict[str, Any]]:
    return [
        asks("How much is the rent?", RENT, ("ann_lease", RENT), id="q1"),
        asks("Are cats allowed in the flat?", CATS, ("ann_lease", CATS), id="q2"),
        asks("Who gives consent for dogs?", DOGS, ("ann_lease", DOGS), id="q3"),
    ]


def furnished(client: TestClient, monkeypatch: Any) -> Iterator[SimpleNamespace]:
    """The server with its files, its people, and stand-ins for the parts that others write."""
    clock, library = Clock(), Library()
    search, chat, pipelines = SearchIt(clock), Chat(clock), {}  # type: ignore[var-annotated]

    def one(db: Any, user_id: str, id_: str) -> Any:
        if (user_id, id_) not in pipelines:
            raise Refused("There is no such pipeline.", code="not_found", status=404)
        return pipelines[user_id, id_]

    monkeypatch.setattr(runs, "now", lambda: int(clock.at))
    monkeypatch.setattr(going, "_clock", lambda: clock.at)
    for path, part in (
        (registry.SEGMENTS_OF.path, library.segments_of), (registry.SEARCH.path, search), (registry.FOR_MEASURING.path, chat.open),
        ("src.pipelines.store:one", one),
    ):
        put_in_place(monkeypatch, path, part)
    client.app.state.pipeline = library  # type: ignore[attr-defined]
    admin, ann, bob = (Person(client, name) for name in ("admin", "ann", "bob"))
    library.add("house_rules", "house-rules.txt", None, [QUIET])
    library.add("ann_lease", "lease.pdf", ann.id, [RENT, DUE], [CATS, DOGS])
    library.add("bob_diary", "diary.txt", bob.id, [QUINCE])

    def save(who: Person, id_: str, pipeline: Pipeline = Pipeline(), name: str = "Mine") -> str:
        pipelines[who.id, id_] = SimpleNamespace(name=name, pipeline=pipeline)
        return id_

    yield SimpleNamespace(
        admin=admin, ann=ann, bob=bob, library=library, search=search, chat=chat, clock=clock, save=save, pipelines=pipelines, client=client,
    )
