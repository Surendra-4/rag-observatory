"""Pipelines behind their setting: off, the server is what it was; on, every route is there, for accounts alone, and what
nobody has written yet says so in the site's own form of error.

The parts that packages fill in later are put in place by the tests themselves (``standins.put_in_place``), so these
go on holding once the real ones are there. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from types import SimpleNamespace
from typing import Any, Callable, Dict, Iterator, List, Tuple

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event as on
from sqlalchemy import select

from src import usage
from src.api.app import create_app
from src.api.schemas import AskRequest, SearchRequest
from src.config import PROJECT_ROOT, get_settings, reset_settings_cache
from src.db.models import UsageEvent
from src.db.session import get_engine, reset_engine, session_scope
from src.pipelines import registry
from src.pipelines.contracts import Refused
from src.pipelines.spec import Pipeline, Sent
from src.providers import reset_secret_store
from src.retrieval_trace import Steps
from tests.pipelines.standins import ListDesk, put_in_place
from tests.test_tables import NEW as NEW_TABLES

needs_models = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first",
)

API = "/api/v1"
WORD = "-".join(["made", "up", "word"])  # what everyone here signs in with
CAMELS = "Camels live in deserts and store fat in their humps."
QUESTION = "Where do camels live?"

#: Every new route: how it is asked, and what it takes at least.
ROUTES: List[Tuple[str, str, Any]] = [
    ("GET", "/pipelines", None),
    ("POST", "/pipelines", {"name": "Mine", "pipeline": {}}),
    ("PUT", "/pipelines/p1", {"rev": 1, "in_use": True}),
    ("DELETE", "/pipelines/p1", None),
    ("POST", "/pipelines/check", {"pipeline": {}}),
    ("POST", "/pipelines/p1/make", None),
    ("POST", "/pipelines/cut", {"text": CAMELS}),
    ("GET", "/pipelines/p1/export?as=langchain", None),
    ("POST", "/pipelines/read", {"text": json.dumps({"format": "rag-observatory/pipeline", "version": 1, "name": "Mine", "pipeline": {}})}),
    ("GET", "/evaluate/runs/r1/export", None),
    ("GET", "/documents/copies", None),
    ("GET", "/budget", None),
    ("GET", "/evaluate/test-sets", None),
    ("POST", "/evaluate/test-sets", {"name": "Lease", "questions": [{"id": "q1", "question": QUESTION, "marks": [
        {"doc_id": "doc_1", "quote": "in deserts"}]}]}),
    ("GET", "/evaluate/test-sets/t1", None),
    ("PUT", "/evaluate/test-sets/t1", {"name": "Lease", "rev": 1}),
    ("DELETE", "/evaluate/test-sets/t1", None),
    ("POST", "/evaluate/test-sets/t1/import", {"form": "csv", "text": "question,answer,file,quote"}),
    ("POST", "/evaluate/test-sets/t1/suggest", {}),
    ("POST", "/evaluate/find", {"doc_id": "doc_1", "quote": "in deserts"}),
    ("GET", "/evaluate/runs", None),
    ("POST", "/evaluate/runs", {"test_set": "t1", "metrics": ["recall"]}),
    ("POST", "/evaluate/runs/check", {"test_set": "t1", "metrics": ["recall"]}),
    ("GET", "/evaluate/runs/r1", None),
    ("DELETE", "/evaluate/runs/r1", None),
    ("POST", "/evaluate/runs/r1/go", None),
    ("GET", "/evaluate/compare?a=r1&b=r2", None),
]

Headers = Dict[str, str]
Start = Callable[..., TestClient]


@pytest.fixture
def start(tmp_path, monkeypatch, database_url) -> Iterator[Start]:
    clients: List[TestClient] = []

    def _start(pipelines: bool, library: bool = False, **env: str) -> TestClient:
        for name, value in {
            "DATABASE_URL": database_url,
            "RAG_STORAGE": "database",
            "RAG_EMBEDDER__ENGINE": "onnx",
            "RAG_AUTH__REQUIRED": "true",
            "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_APP__PROJECT_ROOT": str(tmp_path / "data"),
            **({"RAG_PIPELINES__ENABLED": "true"} if pipelines else {}),
            **env,
        }.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        reset_secret_store()
        client = TestClient(create_app(init_pipeline=library))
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


def _join(client: TestClient, name: str = "ann") -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": WORD})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _ask(client: TestClient, who: Headers, method: str, path: str, body: Any):
    return client.request(method, f"{API}{path}", headers=who, json=body)


class _Model:
    """A chat model that always writes the same."""

    name, model, config = "scripted", "scripted", None
    capabilities = SimpleNamespace(label="Scripted")

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, *, note=None, **_):
        if note is not None:
            note.messages = [{"role": "user", "content": prompt}]
        yield "In deserts [1]."

    def generate(self, prompt, context=None, **how):
        return "".join(self.stream_generate(prompt, context, **how))


def _with_camels(client: TestClient) -> Headers:
    """An account with a file, on a server with a chat model."""
    client.app.state.pipeline.llm = _Model()  # type: ignore[attr-defined]
    who = _join(client)
    r = client.post(f"{API}/ingest/text", headers=who, json={"documents": [CAMELS]})
    assert r.status_code == 200, r.text
    return who


def _events(text: str) -> List[Tuple[str, Dict[str, Any]]]:
    return [(name, json.loads(data)) for name, data in re.findall(r"^event: (\w+)\ndata: (.*)$", text, re.M)]


# --------------------------------------------------------------------------- #
# Off, as it is unless somebody turns it on
# --------------------------------------------------------------------------- #


def test_it_is_off_unless_it_is_turned_on(start):
    start(False)
    assert get_settings().pipelines.enabled is False


def test_off_no_route_of_it_is_there_and_the_server_does_not_say_a_word_of_it(start):
    client = start(False)
    who = _join(client)
    paths = client.app.openapi()["paths"]  # type: ignore[attr-defined]
    for method, path, body in ROUTES:
        plain = path.partition("?")[0]
        assert not any(re.fullmatch(re.sub(r"\\{\w+\\}", r"[^/]+", re.escape(known)), f"{API}{plain}") for known in paths
                       if known != f"{API}/documents/{{doc_id}}"), path
        if plain != "/documents/copies":  # that is the id of a document then, as ever
            r = _ask(client, who, method, path, body)
            assert (r.status_code, r.json()["code"], r.json()["message"]) == (404, "not_found", "Not Found"), path
    described = client.app.openapi()["components"]["schemas"]  # type: ignore[attr-defined]
    assert not {"Pipeline", "Cutting", "Only", "Spent", "SpentCall"} & set(described)
    for model, field in (("AskRequest", "pipeline"), ("SearchRequest", "draft"), ("AskResponse", "spent"), ("ProvidersAvailable", "pipelines")):
        assert field not in described[model]["properties"]
    assert set(client.get(f"{API}/auth/providers").json()) == {
        "password", "google", "github", "auth_required", "password_reset", "confirm_email", "usage_counted", "newsletter",
        "request_id",
    }


def test_off_nothing_of_it_is_loaded():
    code = (
        "import sys; from src.api.app import create_app; create_app(init_pipeline=False); "
        "print([m for m in sorted(sys.modules) if m.startswith(('src.evaluation', 'src.api.pipeline', 'src.chat_desk', 'src.spent')) "
        "or m.startswith('src.api.routes.') and m.rpartition('.')[2] in ('pipelines', 'cut', 'copies', 'export', 'budget', 'test_sets', 'evaluate') "
        "or m.startswith('src.pipelines.') and m.rpartition('.')[2] not in ('spec', 'contracts', 'registry')])"
    )
    ran = subprocess.run([sys.executable, "-c", code], cwd=PROJECT_ROOT, capture_output=True, text=True, timeout=120)
    assert ran.returncode == 0, ran.stderr
    assert ran.stdout.strip().splitlines()[-1] == "[]"


@pytest.mark.parametrize("sent", ["p1", 5, None, {"cutting": {"by": "magic"}}, "x" * 5000])
def test_off_a_request_that_names_a_pipeline_is_what_it_was_an_unknown_field_that_is_passed_over(start, sent):
    start(False)
    search = SearchRequest.model_validate({"query": "x", "pipeline": sent, "draft": sent})
    assert (search.pipeline, search.draft) == (None, None)
    assert AskRequest.model_validate({"query": "x", "pipeline": sent}).pipeline is None


@needs_models
def test_off_a_question_goes_the_way_it_did_and_no_new_table_is_touched(start, monkeypatch):
    """Even where the parts are there already: the setting alone decides."""
    client = start(False, library=True)
    for part in (registry.THROUGH, registry.FOR_A_QUESTION):
        put_in_place(monkeypatch, part.path, lambda *args: pytest.fail("it was called"))
    seen: List[str] = []
    on.listen(get_engine(), "before_cursor_execute", lambda conn, cursor, sql, *rest: seen.append(sql))
    who = _with_camels(client)
    found = client.post(f"{API}/search", headers=who, json={"query": QUESTION, "pipeline": "p1", "draft": {}, "return_steps": True}).json()
    assert found["results"][0]["text"] == CAMELS
    assert set(found) == {"query", "results", "trace", "steps", "request_id"}
    assert not {"narrowed", "chosen", "rounds"} & set(found["steps"])
    asked = len(seen)
    client.post(f"{API}/search", headers=who, json={"query": QUESTION})
    # Whose the files without an owner are: asked once of a request that reads the library, whether there is such a file or not.
    assert len([sql for sql in seen[asked:] if "ORDER BY users.created_at" in sql]) == 1
    answer = client.post(f"{API}/ask", headers=who, json={"query": QUESTION, "pipeline": "p1"}).json()
    assert set(answer) == {"question", "search_query", "answer", "cut_short", "sources", "metrics", "request_id"}
    streamed = _events(client.post(f"{API}/ask", headers=who, json={"query": QUESTION, "stream": True}).text)
    assert set(dict(streamed)["done"]) == {"request_id", "answer", "cut_short", "metrics"}
    [doc] = client.get(f"{API}/documents", headers=who).json()["documents"]
    assert seen and not [sql for sql in seen for table in NEW_TABLES if re.search(rf"\b{table}\b", sql)]
    del seen[:]
    assert client.delete(f"{API}/documents/{doc['doc_id']}", headers=who).status_code == 200
    # The one exception: a file that goes takes its text along, and what pipelines made of it, since they may have been on.
    named = [re.match(r"(\w+) .*?\b(\w+)\b(?= *\n?WHERE)", sql, re.DOTALL) for sql in seen if re.search("|".join(NEW_TABLES), sql)]
    assert [found and found.groups() for found in named] == [
        ("DELETE", "source_texts"), ("DELETE", "passage_parts"), ("SELECT", "source_texts"), ("SELECT", "passage_parts")]


# --------------------------------------------------------------------------- #
# On
# --------------------------------------------------------------------------- #


def test_on_the_server_says_so_before_anyone_signs_in(start):
    client = start(True)
    assert client.get(f"{API}/auth/providers").json()["pipelines"] is True
    described = client.app.openapi()["components"]["schemas"]  # type: ignore[attr-defined]
    assert {"Pipeline", "Spent"} <= set(described) and "pipeline" in described["AskRequest"]["properties"]


@pytest.mark.parametrize("required", ["true", "false"])
def test_on_every_route_takes_an_account_also_on_an_open_server(start, required):
    client = start(True, RAG_AUTH__REQUIRED=required)
    for method, path, body in ROUTES:
        r = _ask(client, {}, method, path, body)
        assert (r.status_code, r.json()["code"]) == (401, "unauthorized"), path


def test_the_list_of_routes_here_is_whole(start):
    paths = start(True).app.openapi()["paths"]  # type: ignore[attr-defined]
    reset_settings_cache()
    new = {(method.upper(), path) for path, ops in paths.items() for method, op in ops.items() if {"pipelines", "evaluate"} & set(op["tags"])}
    asked = {(method, re.sub(r"/(p1|t1|r1)\b", "/{}", f"{API}{path.partition('?')[0]}")) for method, path, _ in ROUTES}
    assert {(method, re.sub(r"\{\w+\}", "{}", path)) for method, path in new} == asked


def test_on_what_is_not_there_yet_says_so_in_the_sites_own_form(start):
    """A route that somebody has filled in answers for itself, and is no longer looked at here."""
    client = start(True, library=False)
    client.app.state.pipeline = SimpleNamespace(settings=get_settings())  # type: ignore[attr-defined]
    who = _join(client)
    for method, path, body in ROUTES:
        r = _ask(client, who, method, path, body)
        assert r.status_code != 422, f"{path}: {r.text}"
        if r.status_code == 501:
            assert set(r.json()) == {"code", "message", "details", "request_id"}
            assert r.json()["code"] == "not_there_yet" and r.json()["message"].endswith(" is not there yet."), path


# ---- The place where `run` branches ---- #


class _Through:
    """A library through a pipeline, as ``run.through`` gives it."""

    def __init__(self, library: Any) -> None:
        self._library, self.asked_for = library, []

    def __getattr__(self, name: str) -> Any:
        return getattr(self._library, name)

    def search(self, query: str, k: Any = None, **how: Any) -> Any:
        self.asked_for.append(k)
        return self._library.search(query, k=k or 1, **how)

    def ask(self, question: str, k_docs: Any = None, **how: Any) -> Any:
        self.asked_for.append(k_docs)
        return self._library.ask(question, k_docs=k_docs or 1, **how)


@needs_models
def test_on_a_request_that_names_a_pipeline_goes_through_it_and_any_other_does_not(start, monkeypatch):
    client = start(True, library=True)
    who = _with_camels(client)
    calls: List[Tuple[Any, ...]] = []
    made: List[_Through] = []

    def through(library, chosen, user, spending):
        calls.append((library, chosen, user.email, spending))
        made.append(_Through(library))
        return made[-1]

    put_in_place(monkeypatch, registry.FOR_A_QUESTION.path, None)
    put_in_place(monkeypatch, registry.THROUGH.path, through)
    for path, body in (("/search", {}), ("/ask", {}), ("/ask", {"stream": True})):
        assert client.post(f"{API}{path}", headers=who, json={"query": QUESTION, **body}).status_code == 200
    assert calls == []

    library = client.app.state.pipeline  # type: ignore[attr-defined]
    draft = Pipeline(sent=Sent(count=2))
    asked = [
        ("/search", {"pipeline": "p1"}, "p1", None), ("/search", {"pipeline": "p1", "draft": draft.model_dump(), "k": 4}, draft, 4),
        ("/ask", {"pipeline": "p1"}, "p1", None), ("/ask", {"pipeline": "p1", "k_docs": 2, "stream": True}, "p1", 2),
    ]
    for path, body, chosen, k in asked:
        r = client.post(f"{API}{path}", headers=who, json={"query": QUESTION, **body})
        assert r.status_code == 200, r.text
        assert calls.pop() == (library, chosen, "ann@example.com", None)
        assert made[-1].asked_for == [k]  # how many are sent is for the pipeline to say, unless the request does
        assert "spent" not in r.json() if "stream" not in body else CAMELS in r.text


@needs_models
@pytest.mark.parametrize("stream", [False, True])
def test_on_a_pipeline_that_cannot_be_used_is_an_error_and_never_an_answer_of_another(start, monkeypatch, stream):
    client = start(True, library=True)
    who = _with_camels(client)
    put_in_place(monkeypatch, registry.THROUGH.path, None)
    body = {"query": QUESTION, "pipeline": "p1", "stream": stream}
    r = client.post(f"{API}/ask", headers=who, json=body)
    assert (r.status_code, r.json()["code"], r.json()["message"]) == (501, "not_there_yet", "Asking through a pipeline is not there yet.")

    def none_such(*args: Any) -> None:
        raise Refused("There is no such pipeline.", code="not_found", status=404)

    put_in_place(monkeypatch, registry.THROUGH.path, none_such)
    r = client.post(f"{API}/ask", headers=who, json=body)
    assert (r.status_code, r.json()["code"]) == (404, "not_found")
    r = client.post(f"{API}/search", headers=who, json={"query": QUESTION, "draft": {"cutting": {"by": "magic"}}})
    assert (r.status_code, r.json()["code"]) == (422, "validation_error")


# ---- The place where `desk` notes what was spent ---- #


@needs_models
def test_on_the_desk_is_told_of_every_call_and_the_answer_says_what_it_took(start, monkeypatch):
    client = start(True, library=True)
    who = _with_camels(client)
    desks: List[ListDesk] = []

    def opens(library: Any, user: Any) -> ListDesk:
        desks.append(ListDesk(left=9))
        return desks[-1]

    put_in_place(monkeypatch, registry.FOR_A_QUESTION.path, opens)
    history = [{"question": "What are camels?", "answer": "Animals."}]
    whole = client.post(f"{API}/ask", headers=who, json={"query": "And where do they live?", "history": history}).json()
    streamed = dict(_events(client.post(
        f"{API}/ask", headers=who, json={"query": "And where do they live?", "history": history, "stream": True},
    ).text))["done"]
    each = [("turn", "follow_up"), ("noted", "follow_up"), ("turn", "answer"), ("noted", "answer")]
    assert [desk.told_of for desk in desks] == [each, each]
    # How long the text is goes with it, the same either way: question, passage and the turn before.
    assert desks[0].reads == desks[1].reads
    assert dict(desks[0].reads)["answer"] == len("And where do they live?" + CAMELS + "What are camels?" + "Animals.")
    for spent in (whole["spent"], streamed["spent"]):
        assert [call["for"] for call in spent["calls"]] == ["follow_up", "answer"]
        assert (spent["read"], spent["wrote"], spent["cost"], spent["left_today"]) == (200, 20, None, 9)
        assert [stage["stage"] for stage in spent["stages"]] == ["searching", "writing"]

    client.post(f"{API}/search", headers=who, json={"query": QUESTION})
    assert len(desks) == 2  # a search asks no chat model


@needs_models
def test_on_a_streamed_answer_says_that_it_waits_before_it_does(start, monkeypatch):
    client = start(True, library=True)
    who = _with_camels(client)
    put_in_place(monkeypatch, registry.FOR_A_QUESTION.path, lambda library, user: ListDesk(wait_s=(12, 3)))
    events = _events(client.post(f"{API}/ask", headers=who, json={"query": QUESTION, "stream": True}).text)
    assert [name for name, _ in events] == ["sources", "waiting", "waiting", "token", "done"]
    assert [(said["for"], said["wait_s"]) for name, said in events if name == "waiting"] == [("answer", 12), ("answer", 3)]


@needs_models
def test_on_a_question_with_no_call_left_is_told_so_and_keeps_its_passages(start, monkeypatch):
    client = start(True, library=True)
    who = _with_camels(client)
    put_in_place(monkeypatch, registry.FOR_A_QUESTION.path, lambda library, user: ListDesk(left=0))
    r = client.post(f"{API}/ask", headers=who, json={"query": QUESTION})
    assert (r.status_code, r.json()["code"], r.headers["Retry-After"]) == (429, "not_now", "60")
    events = _events(client.post(f"{API}/ask", headers=who, json={"query": QUESTION, "stream": True, "return_steps": True}).text)
    told = dict(events)
    assert told["sources"]["sources"][0]["text"] == CAMELS
    assert (told["error"]["message"], told["error"]["code"]) == ("The chat model is used up for now.", "not_now")
    assert told["error"]["details"] == {"retry_after_s": 60} and told["done"]["answer"] == ""


@needs_models
def test_on_a_follow_up_with_no_call_to_restate_it_says_so_to_a_program_too(start, monkeypatch):
    """The page waits for as long as it says, and asks again. Without the code it has a sentence and nothing to go by. The
    passages are there meanwhile, found with the question before it in front."""
    client = start(True, library=True)
    who = _with_camels(client)
    put_in_place(monkeypatch, registry.FOR_A_QUESTION.path, lambda library, user: ListDesk(left=0))
    asked = {"query": "And where do they live?", "history": [{"question": "What are camels?", "answer": "Animals."}]}
    r = client.post(f"{API}/ask", headers=who, json=asked)
    assert (r.status_code, r.json()["code"], r.json()["details"]) == (429, "not_now", {"retry_after_s": 60})
    events = _events(client.post(f"{API}/ask", headers=who, json={**asked, "stream": True}).text)
    assert [name for name, _ in events] == ["sources", "error", "done"]
    assert (events[0][1]["search_query"], len(events[0][1]["sources"])) == ("What are camels? And where do they live?", 1)
    assert (events[1][1]["code"], events[1][1]["details"]) == ("not_now", {"retry_after_s": 60})


# --------------------------------------------------------------------------- #
# The three steps, and what is counted
# --------------------------------------------------------------------------- #


def test_the_three_steps_are_there_through_a_pipeline_alone():
    assert not {"narrowed", "chosen", "rounds"} & set(Steps("?", {}).to_dict(timings=True))
    steps = Steps("?", {"rounds": {"mode": "names"}}, through_a_pipeline=True)
    steps.ran("chosen", by=["sent.variety"], characters=900)
    shown = steps.to_dict(timings=False)
    assert shown["narrowed"] == {"ran": False, "reason": "not_chosen", "by": [], "searched": None, "of": None}
    assert (shown["chosen"]["ran"], shown["chosen"]["reason"], shown["chosen"]["by"]) == (True, None, ["sent.variety"])
    assert shown["rounds"]["mode"] == "names" and "latency_ms" not in shown["rounds"]  # members are told no times


#: As in tests/test_usage.py: who sends it, the words and the numbers. The Privacy page says all of this where pipelines are
#: on, and frontend/tests/components/PrivacyPage.test.tsx holds it to the server's list.
MAY_BE_STORED = {
    "pipeline_saved": ("server", set(), set()),
    "set_made": ("server", set(), {"n", "ms"}),
    "pipeline_exported": ("page", {"file", "link", "langchain", "llamaindex"}, set()),
    "measured": ("server", {"searches", "answers"}, {"n", "ms"}),
    "test_set_made": ("page", {"by_hand", "asked_before", "imported", "suggested"}, set()),
}


def _counted() -> List[Tuple[Any, ...]]:
    with session_scope() as db:
        rows = db.execute(select(UsageEvent.name, UsageEvent.kind).where(UsageEvent.name != "signed_in"))
        return sorted(tuple(row) for row in rows)


def test_what_is_counted_is_what_it_was_and_these_only_where_it_is_on(start):
    start(False)
    assert usage.what_is_counted() is usage.EVENTS and usage.public_pages() == usage.PUBLIC_PAGES
    start(True)
    counted = usage.what_is_counted()
    assert {name: (e.sent_by, set(e.kinds), set(e.numbers)) for name, e in counted.items() if name not in usage.EVENTS} == MAY_BE_STORED
    assert set(counted["page_read"].kinds) - set(usage.PAGES) == {"build", "evaluate", "shared"}
    assert {name: event for name, event in counted.items() if name in usage.EVENTS and name != "page_read"} == {
        name: event for name, event in usage.EVENTS.items() if name != "page_read"}
    assert all(len(word) <= 20 for name, event in counted.items() for word in (name, *event.kinds))  # as wide as the columns


def test_a_page_can_tell_of_them_only_where_it_is_on(start):
    told = {"events": [{"name": "pipeline_exported", "kind": "link"}, {"name": "page_read", "kind": "build"},
                       {"name": "pipeline_saved"}, {"name": "test_set_made", "kind": "by_hand"}, {"name": "page_read", "kind": "ask"}]}
    client = start(False)
    who = _join(client)
    assert client.post(f"{API}/usage", headers=who, json=told).status_code == 204
    assert _counted() == [("page_read", "ask")]
    assert start(True).post(f"{API}/usage", headers=who, json=told).status_code == 204
    assert _counted() == [("page_read", "ask"), ("page_read", "ask"), ("page_read", "build"), ("pipeline_exported", "link"),
                          ("test_set_made", "by_hand")]
