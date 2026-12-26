"""All of pipelines as one server, over the API, with every part as it is and the real model for vectors. Only the chat model is
scripted.

A member adds files, has them cut another way in slices that break off and go on, searches and asks, marks words, measures and has
answers judged, takes both elsewhere, changes the cut, replaces a file, deletes one, and then the account, in the middle of a
measurement: nothing is left of it. And whoever asks for what belongs to
somebody else gets, on every route, what an id gives that never was. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional, Tuple

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from src import spent
from src.config import PROJECT_ROOT
from src.db.models import PassagePart, SavedPipeline, SavedTestRun, SavedTestSet, SourceText, Spent, User
from src.db.session import get_engine, session_scope
from src.evaluation import measures, sets
from src.evaluation.marks import case_of
from src.pipelines import make, registry
from src.pipelines.contracts import ink
from src.pipelines.keeping import stand_in
from src.pipelines.spec import upgrade
from tests.evaluation_run_parts import by_the_rules
from tests.test_pipelines_api import ROUTES
from tests.test_pipelines_run import API, WORD, Headers, Model, _add, _events, _join, _post, server  # noqa: F401
from tests.test_pipelines_run_together import LEASE, NOTES

pytestmark = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first",
)

#: What the six tables hold for an account. ``spent``, the sixth, holds none.
OF_AN_ACCOUNT = (SourceText, SavedPipeline, PassagePart, SavedTestSet, SavedTestRun)
BY_HEADINGS = {"cutting": {"by": "headings", "size": 300, "overlap": 0}, "vectors": {"in_front": ["heading"]}}
BY_LENGTH = {"cutting": {"by": "length", "size": 200, "overlap": 0}}
PUMP = "340 euros"  # inside one passage in both ways of cutting. ANIMALS is so long that the second cuts it apart
ANIMALS = (
    "Cats are allowed. Dogs need the consent of the landlord, who may not refuse it without a reason. Snakes, spiders and other\n"
    "animals that can hurt people are not allowed at all."
)
RENT = "The rent is 900 euros."
OF_ONE_ALONE = "Zephyrine keeps forty jars of quince behind the boiler"


class Chat(Model):
    """The chat model: a stream for an answer, and a reply for what the desk asks. ``meanwhile`` is done once, while a reply is on
    its way."""

    meanwhile: Optional[Callable[[], None]] = None

    def reply(self, system: str, user: str, *, form: Any = None, max_tokens: int = 512, temperature: float = 0.2, note: Any = None) -> str:
        meanwhile, self.meanwhile = self.meanwhile, None
        if meanwhile:
            meanwhile()
        if note is not None:
            note.messages, note.model, note.tokens = [{"role": "user", "content": user}], self.model, {"prompt": 700, "answer": 40}
        return json.dumps(by_the_rules(user)) if form else re.search(r"^\[1\] (.*)$", user, re.M).group(1) + " [1]"  # type: ignore[union-attr]

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, history=(), note=None):
        yield from super().stream_generate(prompt, context, max_tokens, temperature, history=history, note=note)
        if note is not None:
            note.model, note.tokens = self.model, {"prompt": 640, "answer": 32}


@pytest.fixture
def site(server) -> Tuple[TestClient, Headers, Headers]:  # noqa: F811
    """The server with the bounds of the hosted site for a day, but slices of four passages. Ann and Bob are members: the first
    account, which is the admin's, is neither."""
    client = server(
        real_model=True, RAG_PIPELINES__SLICE_PASSAGES="4", RAG_PIPELINES__PASSAGES_PER_DAY="1500", RAG_PIPELINES__EXTRA_MODELS="1",
        RAG_PIPELINES__PASSAGES_PER_ACCOUNT_PER_DAY="1000", RAG_CHAT_BUDGET__CALLS_PER_DAY="100",
        RAG_CHAT_BUDGET__QUESTIONS_PER_ACCOUNT_PER_DAY="30", RAG_CHAT_BUDGET__MEASURING_PER_ACCOUNT_PER_DAY="10",
    )
    client.app.state.pipeline.llm = Chat()  # type: ignore[attr-defined]
    _join(client, "admin")
    return client, _join(client, "ann"), _join(client, "bob")


def _id_of(name: str) -> str:
    with session_scope() as db:
        return db.scalar(select(User.id).where(User.email == f"{name}@example.com"))


def _file(client: TestClient, who: Headers, name: str, text: str, **query: str) -> Dict[str, Any]:
    r = client.post(f"{API}/ingest/files", headers=who, params=query, files=[("files", (name, text.encode()))])
    assert r.status_code == 200, r.text
    return r.json()


def _documents(client: TestClient, who: Headers) -> Dict[str, str]:
    return {d["document_name"]: d["doc_id"] for d in client.get(f"{API}/documents", headers=who).json()["documents"]}


def _rows(table: Any, account: str) -> List[Any]:
    with session_scope() as db:
        return list(db.execute(select(table).where(table.user_id == account)).scalars())


def _until_ready(client: TestClient, who: Headers, id_: str) -> List[Dict[str, Any]]:
    slices = []
    for _ in range(60):
        slices.append(_post(client, who, f"/pipelines/{id_}/make"))
        if slices[-1]["state"] == "ready":
            return slices
        assert slices[-1]["state"] == "making", slices[-1]
    raise AssertionError("it never ends")


def _entry(client: TestClient, who: Headers, id_: str) -> Dict[str, Any]:
    [entry] = [one for one in client.get(f"{API}/pipelines", headers=who).json()["pipelines"] if one["id"] == id_]
    return entry


def _save(client: TestClient, who: Headers, name: str, pipeline: Dict[str, Any]) -> str:
    assert _post(client, who, "/pipelines/check", pipeline=pipeline)["problems"] == []
    r = client.post(f"{API}/pipelines", headers=who, json={"name": name, "pipeline": pipeline})
    assert r.status_code == 201, r.text
    return r.json()["entry"]["id"]


def _marks(client: TestClient, who: Headers, set_id: str) -> List[Dict[str, Any]]:
    questions = client.get(f"{API}/evaluate/test-sets/{set_id}", headers=who).json()["questions"]
    return [mark for question in questions for mark in question["marks"]]


def _measured(client: TestClient, account: str, set_id: str, pipeline: Dict[str, Any]) -> Dict[str, Tuple[float, Tuple[int, ...]]]:
    """What a run does with each question, without a judge: search as the pipeline does, and hold the marks against it."""
    library = client.app.state.pipeline  # type: ignore[attr-defined]
    with session_scope() as db:
        user = db.get(User, account)
        desk = registry.FOR_MEASURING()(library, user)
    _, test_set = sets.read(library, account, set_id)
    found = {}
    for question in test_set.questions:
        outcome = registry.SEARCH()(library, upgrade(pipeline), question.question, viewer=account, desk=desk, k=5)
        case = case_of(question, outcome)
        score = measures.recall(case, 5)
        assert score.value is not None, score.why_none
        found[question.id] = (score.value, case.cut_apart)
    return found


def test_the_whole_way_of_a_member(site, monkeypatch):
    client, ann, bob = site
    me, him = _id_of("ann"), _id_of("bob")
    _file(client, bob, "diary.txt", OF_ONE_ALONE + ".")
    for name, text in (("lease.md", LEASE), ("notes.txt", NOTES)):
        _file(client, ann, name, text)
    files = _documents(client, ann)
    assert set(files) == {"lease.md", "notes.txt"} and len(_rows(SourceText, me)) == 2

    # Another cut, in slices. One breaks off in the middle, as if the server had gone, and the next goes on.
    id_ = _save(client, ann, "By headings", BY_HEADINGS)
    first = _post(client, ann, f"/pipelines/{id_}/make")
    assert first["state"] == "making" and 0 < first["made"] < first["of"]
    with monkeypatch.context() as broken:
        broken.setattr(make._Slice, "_give_vectors", lambda *_: (_ for _ in ()).throw(RuntimeError("the lights went out")))
        assert client.post(f"{API}/pipelines/{id_}/make", headers=ann).status_code == 500
    slices = _until_ready(client, ann, id_)
    assert slices[0]["made"] > first["made"] and _entry(client, ann, id_)["set"]["state"] == "ready"
    of = slices[-1]["of"]
    with session_scope() as db:
        assert spent.of_today(db, spent.PASSAGES_MADE) == of  # each once: what broke off was given back

    # Searching and asking through it, and what that took.
    found = _post(client, ann, "/search", query="How much does the new pump cost?", pipeline=id_, return_steps=True)
    assert PUMP in " ".join(result["text"] for result in found["results"]) and OF_ONE_ALONE not in json.dumps(found)
    answer = _post(client, ann, "/ask", query="May I have a dog?", pipeline=id_)
    assert answer["answer"] == "It says so [1]." and any("Dogs need the consent" in source["text"] for source in answer["sources"])
    assert [call["for"] for call in answer["spent"]["calls"]] == ["answer"] and answer["spent"]["left_today"] == 29
    streamed = dict(_events(client, ann, query="And a cat?", pipeline=id_, history=[{"question": "May I have a dog?", "answer": "Yes [1]."}]))
    assert [call["for"] for call in streamed["done"]["spent"]["calls"]] == ["follow_up", "answer"]
    assert (streamed["done"]["spent"]["read"], streamed["done"]["spent"]["wrote"]) == (1280, 64)
    budget = client.get(f"{API}/budget", headers=ann).json()
    assert (budget["calls"]["left"], budget["yours"]["questions"]["left"], budget["passages"]["left"]) == (97, 27, 1500 - of)
    assert client.get(f"{API}/budget", headers=bob).json()["yours"]["questions"]["left"] == 30

    # Marks, and a search measured with them.
    r = client.post(f"{API}/evaluate/test-sets", headers=ann, json={"name": "Mine", "questions": [
        {"id": "pump", "question": "How much does the new pump cost?", "marks": [{"doc_id": files["notes.txt"], "quote": PUMP}]},
        {"id": "animals", "question": "Which animals are allowed?", "marks": [{"doc_id": files["lease.md"], "quote": ANIMALS}]},
    ]})
    assert r.status_code == 201, r.text
    set_id, placed = r.json()["entry"]["id"], _marks(client, ann, r.json()["entry"]["id"])
    assert [ink(text)[mark["start"]:mark["end"]] for text, mark in zip((NOTES, LEASE), placed)] == [ink(PUMP), ink(ANIMALS)]
    assert _measured(client, me, set_id, BY_HEADINGS) == {"pump": (1.0, ()), "animals": (1.0, ())}

    # The same as a run, with an answer that is written and judged. It goes with neither the pipeline nor its passages.
    run = _run(client, ann, {"test_set": set_id, "pipeline": id_, "metrics": ["recall", "faithfulness"], "k": 5, "judged": 1})
    assert run["entry"]["pipeline_name"] == "By headings" and run["entry"]["averages"]["recall"] == 1.0
    [judged, plain] = run["results"]
    assert judged["answer"].endswith("[1]") and judged["scores"]["faithfulness"] == 1.0 and plain["answer"] is None
    assert judged["verdict"]["claims"][-1]["cites"] == [1] and all(claim["passages"] for claim in judged["verdict"]["claims"])
    assert (budget["yours"]["measuring"]["left"], client.get(f"{API}/budget", headers=ann).json()["yours"]["measuring"]["left"]) == (10, 8)
    taken = client.get(f"{API}/evaluate/runs/{run['entry']['id']}/export?as=csv", headers=ann).json()
    assert "How much does the new pump cost?" in taken["text"] and "notes.txt" in taken["text"]
    file = client.get(f"{API}/pipelines/{id_}/export?as=file", headers=ann).json()
    assert upgrade(_post(client, ann, "/pipelines/read", text=file["text"])["pipeline"]["pipeline"]) == upgrade(BY_HEADINGS)

    # Cut in another way: the passages of the first go at once, and the same marks judge the new ones. One is cut apart now.
    entry = _entry(client, ann, id_)
    r = client.put(f"{API}/pipelines/{id_}", headers=ann, json={"rev": entry["rev"], "pipeline": BY_LENGTH})
    assert r.status_code == 200 and r.json()["entry"]["set"]["state"] == "to_make" and _rows(PassagePart, me) == []
    assert client.post(f"{API}/search", headers=ann, json={"query": "dogs", "pipeline": id_}).json()["code"] == "not_made"
    _until_ready(client, ann, id_)
    assert _marks(client, ann, set_id) == placed
    again = _measured(client, me, set_id, BY_LENGTH)
    assert again["pump"] == (1.0, ()) and again["animals"] == (0.0, (0,))

    # A changed file takes the place of the old one. Its marks go along, and the pipelines that look in it alone.
    only = _save(client, ann, "Only the lease", {"searching": {"only": {"documents": [files["lease.md"]]}}, "sent": {"count": 5}})
    changed = "# Before all\n\nThis is a new beginning.\n\n" + LEASE.replace(RENT, "The rent is 950 euros.")
    replaced = _file(client, ann, "lease.md", changed, replaces=files["lease.md"])["replaced"]
    lease = replaced["by"]
    assert replaced["doc_id"] == files["lease.md"] != lease and _documents(client, ann) == {**files, "lease.md": lease}
    [_, animals] = _marks(client, ann, set_id)
    assert animals["doc_id"] == lease and ink(changed)[animals["start"]:animals["end"]] == ink(ANIMALS)
    entry = _entry(client, ann, only)
    assert entry["pipeline"]["searching"]["only"]["documents"] == [lease] and entry["rev"] == 2
    assert _post(client, ann, "/pipelines/check", pipeline=entry["pipeline"])["problems"] == []
    results = _post(client, ann, "/search", query="What is the rent?", pipeline=only)["results"]
    assert {result["doc_id"] for result in results} == {lease} and "950 euros" in " ".join(result["text"] for result in results)
    _until_ready(client, ann, id_)

    # A deleted file takes its text and its parts along. A pipeline that names it goes on with what is left, and is told so.
    both = _save(client, ann, "Two files", {"searching": {"only": {"documents": [files["notes.txt"], lease]}}})
    assert client.delete(f"{API}/documents/{files['notes.txt']}", headers=ann).status_code == 200
    gone = stand_in(files["notes.txt"])
    assert not [row for table in (SourceText, PassagePart) for row in _rows(table, me) if row.document == gone]
    assert [mark["start"] is None for mark in _marks(client, ann, set_id)] == [True, False]
    assert _post(client, ann, "/pipelines/check", pipeline=_entry(client, ann, both)["pipeline"])["problems"] == [
        {"field": "searching.only.documents", "message": make.NO_SUCH_FILE}]
    assert {result["doc_id"] for result in _post(client, ann, "/search", query="the boiler and the rent", pipeline=both)["results"]} == {lease}

    # And the account, while an answer of a run is on its way: no row and no byte of hers, and all of his.
    kept = client.get(f"{API}/evaluate/runs/{run['entry']['id']}", headers=ann).json()
    assert kept["results"] == run["results"] and any(place["text"] is None for place in kept["texts"].values())  # notes.txt is gone
    going_on = _post_new(client, ann, "/evaluate/runs", test_set=set_id, metrics=["recall", "faithfulness"], judged=2)["id"]
    his, his_files = {table: len(_rows(table, him)) for table in OF_AN_ACCOUNT}, _documents(client, bob)
    hers = [bytes(row.body) for table in OF_AN_ACCOUNT for row in _rows(table, me)]
    assert len(hers) >= 8 and his[SourceText] == 1 and len(_rows(SavedTestRun, me)) == 2
    done: List[int] = []
    client.app.state.pipeline.llm.meanwhile = lambda: done.append(  # type: ignore[attr-defined]
        client.post(f"{API}/auth/delete", headers=ann, json={"password": WORD}).status_code)
    r = client.post(f"{API}/evaluate/runs/{going_on}/go", headers=ann)
    assert done == [200] and (r.status_code, r.json()["code"]) == (404, "not_found")
    with session_scope() as db:
        for table in OF_AN_ACCOUNT:
            assert db.scalar(select(func.count()).select_from(table)) == his[table], table.__tablename__
        assert set(Spent.__table__.columns.keys()) == {"day", "what", "n"}
    assert {table: len(_rows(table, him)) for table in his} == his and _documents(client, bob) == his_files != {}
    for data in _on_the_disk():
        assert not [body for body in hers if body[len(body) // 2:len(body) // 2 + 24] in data]


def _post_new(client: TestClient, who: Headers, path: str, **body: Any) -> Dict[str, Any]:
    r = client.post(f"{API}{path}", headers=who, json=body)
    assert r.status_code == 201, r.text
    return r.json()


def _run(client: TestClient, who: Headers, body: Dict[str, Any]) -> Dict[str, Any]:
    """A run, to its end."""
    id_ = _post_new(client, who, "/evaluate/runs", **body)["id"]
    for _ in range(20):
        if _post(client, who, f"/evaluate/runs/{id_}/go")["entry"]["state"] == "done":
            return client.get(f"{API}/evaluate/runs/{id_}", headers=who).json()
    raise AssertionError("it does not come to an end")


def _on_the_disk() -> Iterator[bytes]:
    """What SQLite's files hold. When Postgres writes over the room of a row is up to it."""
    engine = get_engine()
    if engine.dialect.name == "sqlite":
        for path in Path(str(engine.url.database)).parent.glob(f"{Path(str(engine.url.database)).name}*"):
            yield path.read_bytes()


def test_on_every_route_what_is_somebody_elses_answers_as_what_never_was(site):
    client, ann, bob = site
    _file(client, ann, "lease.md", LEASE)
    _file(client, bob, "his.md", LEASE + "\n\nAnd this is his own.")
    hers = _documents(client, ann)["lease.md"]
    pipeline = _save(client, ann, OF_ONE_ALONE, BY_LENGTH)
    _until_ready(client, ann, pipeline)
    made = client.post(f"{API}/evaluate/test-sets", headers=ann, json={"name": OF_ONE_ALONE, "questions": [
        {"id": "q1", "question": OF_ONE_ALONE, "marks": [{"doc_id": hers, "quote": RENT}]}]})
    test_set = made.json()["entry"]["id"]
    run = _run(client, ann, {"test_set": test_set, "pipeline": pipeline, "metrics": ["recall"]})["entry"]["id"]
    his_set = _post_new(client, bob, "/evaluate/test-sets", name="His", questions=[{"id": "q1", "question": "Rent?"}])["entry"]["id"]

    def everything(who: Headers) -> str:
        said = [client.get(f"{API}{path}", headers=who).json() for path in (
            "/pipelines", "/evaluate/test-sets", f"/evaluate/test-sets/{test_set}", "/evaluate/runs", f"/evaluate/runs/{run}")]
        return re.sub(r'"request_id": "[^"]*"', "", json.dumps(said))

    before = everything(ann)
    theirs = {"p1": pipeline, "t1": test_set, "r1": run, "doc_1": hers}
    nobodys = {"p1": "0123456789abcdef" * 2, "t1": "fedcba9876543210" * 2, "r1": "00112233445566778899" * 2, "doc_1": "doc_0123456789abcdef"}
    mark = {"doc_id": "doc_1", "quote": RENT}
    asked = [
        *ROUTES,  # all of the seven routers: test_the_list_of_routes_here_is_whole
        ("POST", "/ask", {"query": "rent", "pipeline": "p1"}), ("POST", "/ask", {"query": "rent", "pipeline": "p1", "stream": True}),
        ("POST", "/search", {"query": "rent", "pipeline": "p1"}), ("POST", "/search", {"query": "rent", "document_ids": ["doc_1"]}),
        ("POST", "/search", {"query": "rent", "draft": {"searching": {"only": {"documents": ["doc_1"]}}}}),
        ("POST", "/pipelines/check", {"pipeline": {"searching": {"only": {"documents": ["doc_1"]}}}}),
        ("POST", "/pipelines", {"name": "Mine", "pipeline": {"searching": {"only": {"documents": ["doc_1"]}}}}),
        ("POST", "/pipelines/cut", {"doc_id": "doc_1"}), ("POST", "/pipelines/cut", {"doc_id": "doc_1", "cutting": {"by": "meaning"}}),
        ("POST", "/evaluate/find", {"doc_id": "doc_1", "quote": RENT}),
        *(("POST", path, {"test_set": his_set, "pipeline": "p1", "metrics": ["recall"]}) for path in ("/evaluate/runs", "/evaluate/runs/check")),
        *(("POST", path, {"test_set": "t1", "metrics": ["recall"]}) for path in ("/evaluate/runs", "/evaluate/runs/check")),
        ("POST", f"/evaluate/test-sets/{his_set}/suggest", {"doc_ids": ["doc_1"]}), ("GET", "/evaluate/runs/r1/export?as=csv", None),
        ("GET", "/evaluate/compare?a=r1&b=r1", None), ("GET", "/pipelines/p1/export?as=file", None),
        ("POST", "/evaluate/test-sets", {"name": "Mine", "questions": [{"id": "q1", "question": "Rent?", "marks": [mark]}]}),
        ("POST", "/ingest/text?replaces=doc_1", {"documents": ["Something else."]}),
        ("PUT", "/pipelines/p1", {"rev": 1, "in_use": True}), ("PUT", "/evaluate/test-sets/t1", {"name": "Mine", "rev": 1, "questions": []}),
    ]

    def said(ids: Dict[str, str], method: str, path: str, body: Any) -> Tuple[int, str]:
        for name, id_ in ids.items():  # whole names only: "p1" stands in no other word here
            path = re.sub(rf"\b{name}\b", id_, path)
            body = json.loads(re.sub(rf"\b{name}\b", id_, json.dumps(body)))
        r = client.request(method, f"{API}{path}", headers=bob, json=body)
        text = re.sub(r'"(request_id|id)": ?"[^"]*"|"\w+_ms": ?[\d.]+|"updated_at": ?\d+', "", r.text)
        return r.status_code, text.replace(ids["doc_1"], "doc_1")

    answers = {}
    for method, path, body in asked:
        got, expected = said(theirs, method, path, body), said(nobodys, method, path, body)
        if (method, path) in {("POST", "/pipelines"), ("POST", "/evaluate/test-sets")} and expected[0] == 201:
            continue  # it names nothing of anybody's
        assert got == expected, f"{method} {path} {body}"
        assert OF_ONE_ALONE not in got[1], path
        answers[method, path, json.dumps(body)] = got[0]
    refused = [status for (_, path, body), status in answers.items() if re.search(r"\b(p1|t1|r1|doc_1)\b", path + body)]
    assert set(refused) <= {200, 404} and refused.count(404) >= 25
    assert everything(ann) == before and _documents(client, ann) == {"lease.md": hers}

    pairs = client.get(f"{API}/documents/copies?alike=80", headers=bob).json()["pairs"]  # his file says what hers does
    assert hers not in json.dumps(pairs)
    _add(client, bob, LEASE, "again.md")
    copied = client.get(f"{API}/documents/copies?alike=80", headers=bob).json()["pairs"]
    assert copied and hers not in json.dumps(copied) and set(_documents(client, bob)) >= {"his.md", "again.md"}
