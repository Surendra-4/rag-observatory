"""Answers and new accounts only where the chat model may be used (src/where_offered.py).

With the name of a request header and a list of countries set, a request from anywhere else gets no call to a chat model
and makes no account, and all else stays open. With nothing set nothing is different. The lists here are made up: XA, XB
and XC are codes that ISO 3166-1 leaves to its users, and XZ is one that is not listed.

No request leaves the machine. Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import ast
import json
import logging
import re
from typing import Any, Callable, Dict, Iterator, List, Tuple

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select
from starlette.datastructures import Headers

import src.auth.oauth as oauth
import src.where_offered as where_offered
from src.auth import service
from src.auth.oauth import OAuthUser
from src.config import PROJECT_ROOT, Settings, reset_settings_cache
from src.db.models import Base, PendingSignup, RateLimit, SavedConversation, SavedTestRun, SiteError, Spent, UsageEvent, User
from src.db.session import session_scope
from src.providers import ChatModelConfig, list_provider_capabilities, make_chat_provider
from src.providers.registry import get_provider_class
from tests.test_chat_model_from_environment import (  # noqa: F401
    ANTHROPIC,
    Provider,
    _made_up,
    give,
    nothing_set,
    provider,
)
from tests.test_every_route import CLASSES, ENDS_THE_SESSION, FORMS, Ids, _belongings, _call, _routes, _suggests
from tests.test_study_api import API, MINE, People, _add, _people, start  # noqa: F401

NAMES = ("RAG_LLM__COUNTRY_HEADER", "RAG_LLM__COUNTRIES", "RAG_LLM__REGION_HEADER", "RAG_LLM__REGIONS_LEFT_OUT")
SET = {
    "RAG_LLM__COUNTRY_HEADER": "X-Test-Country", "RAG_LLM__COUNTRIES": "XA, xb,XC",
    "RAG_LLM__REGION_HEADER": "X-Test-Region", "RAG_LLM__REGIONS_LEFT_OUT": "XC-12,XC-7",
}
HERE = {"X-Test-Country": "XA"}
ELSEWHERE = {"X-Test-Country": "XZ"}
#: A pipeline that has the chat model help with a search, in two ways.
WITH_HELP = {"question": {"wordings": 2}, "second_reading": {"by": "chat_model"}, "sent": {"count": 3}}


@pytest.fixture(autouse=True)
def nothing_of_this_set(monkeypatch) -> Iterator[None]:
    for name in NAMES:
        monkeypatch.delenv(name, raising=False)
    reset_settings_cache()
    yield
    reset_settings_cache()


@pytest.fixture
def check_on(monkeypatch) -> Callable[..., None]:
    """Set the check, with what else is given. An empty value leaves a setting out."""

    def _on(**instead: str) -> None:
        for name, value in {**SET, **instead}.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()

    return _on


def _asked(there: Provider) -> int:
    """How many times a chat model was sent something. (A GET lists its models, and Ollama fetches one with /api/pull.)"""
    return sum(request.method == "POST" and not (request.url or "").endswith("/api/pull") for request in there.asked)


def _rows(table: Any) -> List[Any]:
    with session_scope() as db:
        return [{column.name: getattr(row, column.key) for column in table.__table__.columns} for row in db.scalars(select(table))]


# --------------------------------------------------------------------------- #
# The one decision
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("sent, offered", [
    ([], False),
    ([("x-test-country", "")], False),
    ([("x-test-country", "   ")], False),
    ([("x-test-country", "XA")], True),
    ([("x-test-country", "xa")], True),
    ([("x-test-country", " XB ")], True),
    ([("x-test-country", "XZ")], False),
    ([("x-test-country", "XAA")], False),
    ([("x-test-country", "XA, XB")], False),
    ([("x-test-country", "XA"), ("x-test-country", "XA")], False),  # a host that writes over it leaves one
    ([("x-other-country", "XA")], False),
    # XC has parts that are left out, so its part has to be told.
    ([("x-test-country", "XC")], False),
    ([("x-test-country", "XC"), ("x-test-region", "")], False),
    ([("x-test-country", "XC"), ("x-test-region", "12")], False),
    ([("x-test-country", "XC"), ("x-test-region", "7")], False),
    ([("x-test-country", "XC"), ("x-test-region", "XC-12")], False),
    ([("x-test-country", "XC"), ("x-test-region", "??")], False),
    ([("x-test-country", "XC"), ("x-test-region", "1"), ("x-test-region", "1")], False),
    ([("x-test-country", "XC"), ("x-test-region", "1")], True),
    ([("x-test-country", "XC"), ("x-test-region", "xc-1")], True),
    # XA has none, so its part does not matter.
    ([("x-test-country", "XA"), ("x-test-region", "12")], True),
])
def test_a_request_is_let_in_only_from_a_listed_place(check_on, sent, offered):
    check_on()
    headers = Headers(raw=[(name.encode(), value.encode()) for name, value in sent])
    assert where_offered.offered_to(headers) is offered


def test_without_the_header_that_tells_the_part_a_country_with_parts_left_out_is_refused(check_on):
    check_on(RAG_LLM__REGION_HEADER="")
    assert where_offered.offered_to(Headers({"x-test-country": "XC", "x-test-region": "1"})) is False
    assert where_offered.offered_to(Headers({"x-test-country": "XA"})) is True
    assert "RAG_LLM__REGION_HEADER is not set" in where_offered.to_say_at_the_start()[1]


@pytest.mark.parametrize("given", [{}, {"RAG_LLM__COUNTRY_HEADER": "X-Test-Country"}, {"RAG_LLM__COUNTRIES": "XA"}, {
    "RAG_LLM__REGION_HEADER": "X-Test-Region", "RAG_LLM__REGIONS_LEFT_OUT": "XC-12"}])
def test_with_one_of_the_two_or_neither_nobody_is_refused(monkeypatch, given):
    for name, value in given.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    assert where_offered.offered_to(Headers({})) is True and where_offered.offered_here()
    where_offered.check()
    said = where_offered.to_say_at_the_start()
    if "RAG_LLM__COUNTRY_HEADER" in given or "RAG_LLM__COUNTRIES" in given or "RAG_LLM__REGIONS_LEFT_OUT" in given:
        assert said and said[0] == logging.WARNING and "both" in said[1]
    else:
        assert said is None


def test_the_codes_are_read_in_capitals_and_the_log_names_no_country(check_on):
    check_on()
    llm = Settings().llm
    assert (llm.countries, llm.regions_left_out) == ("XA,XB,XC", "XC-12,XC-7")
    level, said = where_offered.to_say_at_the_start()
    assert level == logging.INFO and "3 countries" in said and not re.search(r"\bX[ABC]\b", said)


@pytest.mark.parametrize("name, value", [
    ("RAG_LLM__COUNTRIES", "XA,XBX"), ("RAG_LLM__COUNTRIES", "XA XB"), ("RAG_LLM__COUNTRIES", '["XA"]'), ("RAG_LLM__COUNTRIES", "12"),
    ("RAG_LLM__REGIONS_LEFT_OUT", "XC12"), ("RAG_LLM__REGIONS_LEFT_OUT", "XC-1234"), ("RAG_LLM__COUNTRY_HEADER", "X Test Country"),
    ("RAG_LLM__REGION_HEADER", "X-Test-Region:"),
])
def test_a_typo_stops_the_server_from_starting(monkeypatch, name, value):
    monkeypatch.setenv(name, value)
    with pytest.raises(ValidationError, match="RAG_LLM__"):
        Settings()


def test_outside_a_request_no_model_is_asked_where_the_check_is_on(check_on):
    """Where no header can be read the answer is no: a thread that forgot the request's context, say."""
    assert where_offered.offered_here()
    check_on()
    assert not where_offered.offered_here()
    with pytest.raises(where_offered.NotOffered) as refused:
        where_offered.check()
    assert (refused.value.status, refused.value.code, refused.value.message) == (451, "not_offered_here", where_offered.ANSWERS)


# --------------------------------------------------------------------------- #
# No way to a model goes around it
# --------------------------------------------------------------------------- #


def _ways_to_ask(llm: Any) -> Dict[str, Callable[[], Any]]:
    return {
        "generate": lambda: llm.generate("Fish?", ["Penguins eat fish."]),
        "stream_generate": lambda: list(llm.stream_generate("Fish?", ["Penguins eat fish."])),
        "complete": lambda: llm.complete("Fish?"),
        "reply": lambda: llm.reply("You answer.", "Fish?"),
    }


@pytest.mark.parametrize("name", [capabilities.name for capabilities in list_provider_capabilities()])
def test_every_chat_provider_sends_nothing_where_it_is_not_offered(check_on, provider, give, name):  # noqa: F811
    give(key=None, RAG_SECRET_KEY="")
    check_on()
    llm = get_provider_class(name)(ChatModelConfig(provider=name, model="some-model"), api_key=_made_up())
    for way, ask in _ways_to_ask(llm).items():
        with pytest.raises(where_offered.NotOffered):
            ask()
        assert provider.asked == [], (name, way)
    # And each way does send where it is offered: so the silence above is the check's.
    token = where_offered._here.set(True)
    try:
        for way, ask in _ways_to_ask(llm).items():
            before = _asked(provider)
            try:
                ask()
            except Exception:  # the stand-in answers as one provider does, and the others cannot read that
                pass
            assert _asked(provider) > before, (name, way)
    finally:
        where_offered._here.reset(token)


def test_a_provider_made_the_usual_way_is_refused_too(check_on, provider, give):  # noqa: F811
    give(**ANTHROPIC)
    check_on()
    with pytest.raises(where_offered.NotOffered):
        make_chat_provider(ChatModelConfig(provider="anthropic", model="some-model")).complete("Fish?")
    assert provider.asked == []


#: What could send an HTTP request, or is a client of a chat model that would send one itself.
_CLIENTS = ("requests", "httpx", "aiohttp", "urllib.request", "http.client", "socket", "anthropic", "openai", "groq",
            "google.genai", "google.generativeai", "ollama", "litellm", "langchain", "llama_index")
#: Code that goes into a file a person downloads and runs on their own machine. The server never imports it.
_DOWNLOADED = "src/pipelines/export/parts"


def _sources() -> Iterator[Tuple[str, ast.Module]]:
    for path in sorted((PROJECT_ROOT / "src").rglob("*.py")):
        name = path.relative_to(PROJECT_ROOT).as_posix()
        yield name, ast.parse(path.read_text(encoding="utf-8"))


def _imported(tree: ast.Module) -> Iterator[str]:
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            yield from (one.name for one in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            yield node.module
            yield from (f"{node.module}.{one.name}" for one in node.names)


def test_nothing_else_sends_a_request_that_could_ask_a_model():
    """Whoever writes a new way to reach a chat model writes it here, where the check is."""
    importing = set()
    for name, tree in _sources():
        imported = list(_imported(tree))
        if not name.startswith(_DOWNLOADED):
            assert not any(module.startswith(_DOWNLOADED.replace("/", ".")) for module in imported), name
            if any(module == client or module.startswith(f"{client}.") for module in imported for client in _CLIENTS):
                importing.add(name)
    # src/auth/oauth.py asks Google and GitHub who signs in.
    assert importing == {"src/auth/oauth.py", "src/providers/online_base.py", "src/providers/ollama.py"}


def test_each_request_that_a_provider_sends_is_checked_or_carries_no_question():
    sends, checks = {}, set()
    for name, tree in _sources():
        if not name.startswith("src/providers/"):
            continue
        for function in (node for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))):
            for call in (node for node in ast.walk(function) if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)):
                target = call.func.value  # type: ignore[attr-defined]
                if isinstance(target, ast.Name) and target.id == "requests":
                    sends.setdefault((name.rpartition("/")[2], function.name), set()).add(call.func.attr)  # type: ignore[attr-defined]
                if isinstance(target, ast.Name) and target.id == "where_offered" and call.func.attr == "check":  # type: ignore[attr-defined]
                    checks.add((name.rpartition("/")[2], function.name))
    assert sends == {
        ("online_base.py", "_request"): {"request"},  # every POST of the online providers
        ("ollama.py", "_stream"): {"post"},  # every question to Ollama
        # These list, fetch and remove models. No question and no passage goes with them.
        ("ollama.py", "validate_connection"): {"get"},
        ("ollama.py", "list_models"): {"get"},
        ("ollama.py", "install_model"): {"post"},
        ("ollama.py", "delete_model"): {"delete"},
    }
    assert checks == {("online_base.py", "_request"), ("ollama.py", "_stream")}


# --------------------------------------------------------------------------- #
# A server, as the live site is
# --------------------------------------------------------------------------- #


@pytest.fixture
def site(start, give, provider) -> Callable[..., Tuple[TestClient, People]]:  # noqa: F811
    """A server with pipelines and people, who signed up before or from a listed place."""

    def _site(on: bool = True, form: str = "hosted with pipelines", **env: str) -> Tuple[TestClient, People]:
        _suggests(provider)
        give(**ANTHROPIC)
        c = start(**{
            **FORMS[form], **(SET if on else {}), "RAG_AUTH__GOOGLE_CLIENT_ID": _made_up(), "RAG_AUTH__GOOGLE_CLIENT_SECRET": _made_up(),
            "RAG_LIMITS__ENABLED": "false", **env,
        })
        c.headers.update(HERE)
        people = _people(c)
        del c.headers["x-test-country"]
        return c, people

    return _site


def _from(headers: Dict[str, str], who: Dict[str, str]) -> Dict[str, str]:
    return {**who, **headers}


def _ok(answer: Any) -> Dict[str, Any]:
    assert answer.status_code in (200, 201), answer.text
    return answer.json()


def _refused(answer: Any, message: str = where_offered.ANSWERS) -> None:
    assert answer.status_code == 451, answer.text
    assert (answer.json()["code"], answer.json()["message"]) == ("not_offered_here", message)


def _mine(c: TestClient, who: Dict[str, str]) -> Dict[str, str]:
    """A file, a pipeline that has the chat model help, a test set and a run that writes answers, made from a listed place."""
    c.headers.update(HERE)
    text = " ".join(f"Penguin number {n} eats {n + 2} fish a day, and sleeps {n} hours." for n in range(40))
    ids = {"doc": _add(c, who, "penguins.txt", text)}
    ids["pipeline"] = _ok(c.post(f"{API}/pipelines", headers=who, json={"name": "Helped", "pipeline": WITH_HELP}))["entry"]["id"]
    question = {"id": "q1", "question": "How much?", "answer": "Two fish.", "marks": [{"doc_id": ids["doc"], "quote": "eats 2 fish"}]}
    ids["set"] = _ok(c.post(f"{API}/evaluate/test-sets", headers=who, json={"name": "Mine", "questions": [question]}))["entry"]["id"]
    run = {"test_set": ids["set"], "metrics": ["citations_present"]}
    ids["run"] = _ok(c.post(f"{API}/evaluate/runs", headers=who, json=run))["id"]
    del c.headers["x-test-country"]
    return ids


def test_from_elsewhere_no_question_reaches_the_model_and_nothing_is_counted_or_kept(site, provider):  # noqa: F811
    c, people = site(RAG_LIMITS__ENABLED="true", RAG_CHAT_BUDGET__CALLS_PER_DAY="100", RAG_CHAT_BUDGET__TOKENS_PER_DAY="100000",
                     RAG_CHAT_BUDGET__CALLS_PER_MINUTE="10")
    ids = _mine(c, people.ann)
    ann = _from(ELSEWHERE, people.ann)
    before = {table: _rows(table) for table in (Spent, SiteError, UsageEvent, SavedConversation, SavedTestRun, PendingSignup, User)}
    counted_before = {row["key"].split(":")[0] for row in _rows(RateLimit)}
    provider.asked.clear()

    question = {"query": "How much does a penguin eat?"}
    follow_up = {**question, "history": [{"question": "Penguins?", "answer": "Yes."}], "return_steps": True}
    for body in (question, {**question, "stream": True}, follow_up, {**follow_up, "pipeline": ids["pipeline"], "stream": True}):
        _refused(c.post(f"{API}/ask", headers=ann, json=body))
    _refused(c.post(f"{API}/evaluate/test-sets/{ids['set']}/suggest", headers=ann, json={"doc_ids": [ids["doc"]]}))
    asking = [
        {"metrics": ["citations_present"]},  # answers are written
        {"metrics": ["faithfulness"], "judged": 1},  # and judged
        {"metrics": ["recall"], "pipeline": ids["pipeline"]},  # the pipeline asks while it searches
    ]
    for path in ("/evaluate/runs", "/evaluate/runs/check"):
        for run in asking:
            _refused(c.post(f"{API}{path}", headers=ann, json={"test_set": ids["set"], **run}))
    _refused(c.post(f"{API}/evaluate/runs/{ids['run']}/go", headers=ann))
    for who in ({}, ann):
        _refused(c.post(f"{API}/auth/signup", headers=_from(ELSEWHERE, who), json={"email": "new@example.com", "password": MINE}),
                 where_offered.ACCOUNTS)
    _refused(c.post(f"{API}/auth/signup/confirm", headers=ELSEWHERE, json={"signup_id": "0" * 32, "code": "00000000"}),
             where_offered.ACCOUNTS)
    # Without any header, and with one that no host sends, it is the same.
    for headers in ({}, {"X-Test-Country": ""}, {"X-Test-Country": "XC"}):
        _refused(c.post(f"{API}/ask", headers=_from(headers, people.ann), json=question))

    assert provider.asked == []
    assert {table: _rows(table) for table in before} == before
    counted = {row["key"].split(":")[0] for row in _rows(RateLimit)} - counted_before
    assert counted & {"questions", "questions_per_day", "chat_questions", "chat_measuring", "chat_calls", "chat_tokens",
                      "sign_up_per_caller", "sign_up_confirm_per_caller"} == set()
    # From a listed place the same calls do all of that.
    provider.asked.clear()
    _ok(c.post(f"{API}/ask", headers=_from(HERE, people.ann), json=follow_up))
    assert _asked(provider) == 2 and _rows(Spent) != before[Spent]  # the follow-up restated, and the answer


def test_what_stands_open_from_elsewhere(site, provider):  # noqa: F811
    """The pages to read, one's own account and files, passages without an answer, and measuring the search."""
    c, people = site(RAG_CHAT_BUDGET__CALLS_PER_DAY="100")
    ids = _mine(c, people.ann)
    ann = _from(ELSEWHERE, people.ann)
    provider.asked.clear()

    _ok(c.get("/health", headers=ELSEWHERE))
    _ok(c.post(f"{API}/auth/login", headers=ELSEWHERE, json={"email": "ann@example.com", "password": MINE}))
    assert ids["doc"] in [one["doc_id"] for one in _ok(c.get(f"{API}/documents", headers=ann))["documents"]]
    assert _ok(c.post(f"{API}/search", headers=ann, json={"query": "penguin fish", "return_steps": True}))["results"]
    run = {"test_set": ids["set"], "metrics": ["recall"]}
    assert _ok(c.post(f"{API}/evaluate/runs/check", headers=ann, json=run))["calls"] == 0
    begun = _ok(c.post(f"{API}/evaluate/runs", headers=ann, json=run))["id"]
    assert _ok(c.post(f"{API}/evaluate/runs/{begun}/go", headers=ann))["entry"]["state"] == "done"
    assert _ok(c.post(f"{API}/evaluate/runs/{begun}/go", headers=ann))["entry"]["state"] == "done"  # a done one, again

    budget = _ok(c.get(f"{API}/budget", headers=ann))
    nothing = {"left": 0, "of": 0, "resets_at": None}
    assert (budget["calls"], budget["yours"], budget["why"]) == (
        nothing, {"questions": nothing, "measuring": nothing}, where_offered.ANSWERS)
    setup = _ok(c.get(f"{API}/study/setup", headers=ann))
    assert {"step": "answer", "reason": "not_offered_here", "why": where_offered.ANSWERS} in setup["left_out"]
    assert setup["search"]["question_rewriting"]["follow_ups"] is False and setup["chat_model"]["provider"] == "anthropic"

    assert c.delete(f"{API}/documents/{ids['doc']}", headers=ann).status_code == 200
    assert c.post(f"{API}/auth/delete", headers=ann, json={"password": MINE}).status_code == 200
    assert provider.asked == []

    # From a listed place the budget is as ever.
    here = _ok(c.get(f"{API}/budget", headers=_from(HERE, people.bob)))
    assert "why" not in here and here["calls"]["of"] == 100 and here["calls"]["resets_at"]


def test_a_run_that_writes_answers_is_kept_as_it_was_until_it_goes_on_from_a_listed_place(site, provider):  # noqa: F811
    c, people = site()
    ids = _mine(c, people.ann)
    kept = _rows(SavedTestRun)
    provider.asked.clear()
    _refused(c.post(f"{API}/evaluate/runs/{ids['run']}/go", headers=_from(ELSEWHERE, people.ann)))
    assert _rows(SavedTestRun) == kept and provider.asked == []
    went = _ok(c.post(f"{API}/evaluate/runs/{ids['run']}/go", headers=_from(HERE, people.ann)))
    assert went["entry"]["state"] == "done" and _asked(provider) == 1 and went["results"][0]["answer"]


@pytest.mark.parametrize("pipeline", [WITH_HELP, {**WITH_HELP, "steps": {"mode": "model_decides", "rounds": 2}}])
def test_a_search_through_a_pipeline_goes_on_without_the_models_help(site, provider, pipeline):  # noqa: F811
    c, people = site()
    _mine(c, people.ann)
    search = {"query": "How much does a penguin eat?", "draft": pipeline, "return_steps": True}
    provider.asked.clear()
    helped = _ok(c.post(f"{API}/search", headers=_from(HERE, people.ann), json=search))
    assert _asked(provider) >= 2 and helped["spent"]["left_today"] is None
    provider.asked.clear()
    alone = _ok(c.post(f"{API}/search", headers=_from(ELSEWHERE, people.ann), json=search))
    assert provider.asked == [] and alone["results"] and alone["spent"]["calls"] == [] and alone["spent"]["left_today"] == 0
    steps = alone["steps"]
    said = [*steps["question"]["reworded"].get("errors", []), steps["second_reading"].get("problem"), *(
        one["why"] for one in steps.get("rounds", {}).get("rounds", []))]
    assert where_offered.ANSWERS in " ".join(filter(None, said)), steps


def test_a_search_is_reworded_only_where_the_model_may_be_asked(site, provider):  # noqa: F811
    """Rewording runs in a thread of its own, which is given the request's context."""
    c, people = site(RAG_QUERY_EXPANSION__ENABLED="true")
    _mine(c, people.ann)
    search = {"query": "How much does a penguin eat?", "return_steps": True}
    provider.asked.clear()
    reworded = _ok(c.post(f"{API}/search", headers=_from(HERE, people.ann), json=search))["steps"]["question"]["reworded"]
    assert _asked(provider) == 1 and reworded["ran"] and reworded["errors"] == []
    provider.asked.clear()
    reworded = _ok(c.post(f"{API}/search", headers=_from(ELSEWHERE, people.ann), json=search))["steps"]["question"]["reworded"]
    assert provider.asked == [] and (reworded["ran"], reworded["reason"]) == (False, "not_offered_here")


def test_a_streamed_answer_from_a_listed_place_is_whole(site, provider):  # noqa: F811
    """The words come after the route has returned, in threads that carry what was decided."""
    c, people = site()
    _mine(c, people.ann)
    said = c.post(f"{API}/ask", headers=_from(HERE, people.ann), json={"query": "Fish?", "stream": True, "history": [
        {"question": "Penguins?", "answer": "Yes."}]})
    assert said.status_code == 200 and "event: token" in said.text and "event: error" not in said.text, said.text


# --------------------------------------------------------------------------- #
# Accounts
# --------------------------------------------------------------------------- #


def test_an_empty_sign_up_shows_whether_the_header_that_was_sent_is_believed(site):
    """What DEPLOYMENT.md has whoever runs a server try: refused before the body is looked at, and nothing is written."""
    c, _ = site(RAG_LIMITS__ENABLED="true")
    counted = _rows(RateLimit)
    _refused(c.post(f"{API}/auth/signup", headers=ELSEWHERE, json={}), where_offered.ACCOUNTS)
    assert c.post(f"{API}/auth/signup", headers=HERE, json={}).status_code == 422 and _rows(RateLimit) == counted


def test_google_and_github_make_an_account_only_from_a_listed_place(site, monkeypatch, caplog):
    c, _ = site()
    email = {"now": "new@example.com"}
    monkeypatch.setattr(oauth, "exchange_code", lambda by, code: _made_up())
    monkeypatch.setattr(oauth, "fetch_user", lambda by, token: OAuthUser(email=email["now"], name=None, avatar_url=None))

    def back(headers: Dict[str, str]) -> str:
        answer = c.get(f"{API}/auth/google/callback", params={"state": "abc", "code": "def"}, follow_redirects=False,
                       headers={**headers, "Cookie": "rag_oauth_state=abc"})
        assert answer.status_code == 307, answer.text
        return answer.headers["location"]

    people = len(_rows(User))
    caplog.set_level(logging.WARNING)
    assert back(ELSEWHERE).endswith("/login?error=not_offered_here")
    assert back({}).endswith("/login?error=not_offered_here")
    assert len(_rows(User)) == people and not [r for r in caplog.records if "OAuth" in r.getMessage()]
    assert "access_token=" in back(HERE) and len(_rows(User)) == people + 1
    # Whoever has an account signs in from anywhere.
    assert "access_token=" in back(ELSEWHERE)
    email["now"] = "ann@example.com"
    assert "access_token=" in back(ELSEWHERE) and len(_rows(User)) == people + 1


def test_no_account_is_made_by_any_other_way_either(site):
    """The service that makes accounts asks too, so a route that forgot would still make none."""
    site()
    with session_scope() as db, pytest.raises(where_offered.NotOffered):
        service.add_local_user(db, email="x@example.com", name=None, password_hash=_made_up(), email_verified=True)
    with session_scope() as db, pytest.raises(where_offered.NotOffered):
        service.upsert_oauth_user(db, email="y@example.com", provider="google", name=None, avatar_url=None)


# --------------------------------------------------------------------------- #
# Every route
# --------------------------------------------------------------------------- #

#: The routes that ask a chat model from a listed place, in each form of the server. A route that is added and asks one is
#: named here, with what it does from elsewhere in ``REFUSED``, or the test below fails.
ASKS = {
    "hosted with pipelines": {
        "POST /ask", "POST /search", "POST /evaluate/test-sets/{test_set_id}/suggest", "POST /evaluate/runs/{run_id}/go",
    },
    "a machine of one's own": {"POST /ask"},
}
#: Those that are refused from elsewhere. A search is not: it goes on without the model.
REFUSED = {
    "hosted with pipelines": {
        "POST /ask", "POST /evaluate/test-sets/{test_set_id}/suggest", "POST /evaluate/runs/{run_id}/go", "POST /evaluate/runs",
        "POST /evaluate/runs/check", "POST /auth/signup", "POST /auth/signup/confirm",
    },
    "a machine of one's own": {"POST /ask", "POST /auth/signup", "POST /auth/signup/confirm"},
}


@pytest.mark.parametrize("form", ASKS)
def test_each_route_that_asks_a_model_is_known_and_none_asks_it_from_elsewhere(site, provider, form):  # noqa: F811
    c, people = site(form=form)
    c.headers.update(HERE)
    ids = _belongings(c, people.ann, "ann")
    if form == "hosted with pipelines":  # a pipeline that asks the model, and a run that has answers still to write
        ids.update(_mine(c, people.ann))
        c.headers.update(HERE)
        _ok(c.put(f"{API}/pipelines/{ids['pipeline']}", headers=people.ann, json={"rev": 1, "in_use": True}))
    del c.headers["x-test-country"]
    routes = [route for route in _routes(c) if route not in ENDS_THE_SESSION - {"POST /auth/logout"}]
    last = lambda route: route.startswith(("DELETE", "POST /ingest", "PUT /ingest"))  # noqa: E731  # they change the files

    def walk(where: Dict[str, str], some: List[str]) -> Dict[str, Tuple[int, str, int]]:
        seen = {}
        for route in some:
            who = {"anyone": {}, "signed in": people.ann, "admin": people.admin}[CLASSES[route].may]
            call = _call(route, Ids(ids))
            before = _asked(provider)
            answer = c.request(**{**call, "headers": {**call.pop("headers", {}), **who, **where}})
            code = answer.json().get("code", "") if answer.headers.get("content-type", "").startswith("application/json") else ""
            seen[route] = answer.status_code, code, _asked(provider) - before
        return seen

    others = [route for route in routes if not last(route)]
    elsewhere = walk(ELSEWHERE, others)
    assert {route for route, (_, _, asked) in elsewhere.items() if asked} == set()
    assert {route for route, (status, code, _) in elsewhere.items() if code == "not_offered_here"} == REFUSED[form]
    here = walk(HERE, others)
    assert {route for route, (_, _, asked) in here.items() if asked} == ASKS[form]
    assert not [route for route, (_, code, _) in here.items() if code == "not_offered_here"]
    changing = [route for route in routes if last(route)]
    assert not any(asked for _, _, asked in [*walk(ELSEWHERE, changing).values(), *walk(HERE, changing).values()])


# --------------------------------------------------------------------------- #
# With nothing set
# --------------------------------------------------------------------------- #


def _said(answer: Any) -> Any:
    """An answer without what is another one every time: ids, times, and how many calls are left after those before."""
    text = re.sub(r'"(request_id|\w*_ms|ms|updated_at|made_at|resets_at|left_today|calls_left)": ?("[^"]*"|[\d.e+-]+)',
                  r'"\1": 0', answer.text)
    return json.loads(text)


def _difference(one: Any, other: Any, at: str = "") -> str:
    """Where two answers differ first, and "" if nowhere."""
    if isinstance(one, dict) and isinstance(other, dict) and one.keys() == other.keys():
        return next(filter(None, (_difference(one[name], other[name], f"{at}.{name}") for name in one)), "")
    if isinstance(one, list) and isinstance(other, list) and len(one) == len(other):
        return next(filter(None, (_difference(a, b, f"{at}.{n}") for n, (a, b) in enumerate(zip(one, other)))), "")
    return "" if one == other else f"{at}: {one!r:.300} and {other!r:.300}"


def test_with_nothing_set_every_answer_is_what_it_was_without_the_check(site, provider, monkeypatch):  # noqa: F811
    c, people = site(on=False, RAG_CHAT_BUDGET__CALLS_PER_DAY="1000", RAG_QUERY_EXPANSION__ENABLED="true")
    ids = _mine(c, people.ann)
    question = {"query": "How much does a penguin eat?", "return_steps": True}
    calls = [
        ("POST", "/search", question), ("POST", "/search", {**question, "draft": WITH_HELP}), ("POST", "/ask", question),
        ("POST", "/ask", {**question, "history": [{"question": "Penguins?", "answer": "Yes."}]}),
        ("GET", "/study/setup", None), ("GET", "/auth/providers", None),
        ("POST", "/evaluate/runs/check", {"test_set": ids["set"], "metrics": ["faithfulness"]}),
    ]

    def all_of_them(headers: Dict[str, str]) -> List[Any]:
        c.post(f"{API}/search", headers=_from(headers, people.ann), json=question)  # the first fills what is kept
        said = []
        for method, path, body in calls:
            answer = c.request(method, f"{API}{path}", headers=_from(headers, people.ann), json=body)
            assert answer.status_code == 200, (path, answer.text)
            said.append(_said(answer))
        provider.asked.clear()
        return said

    def budget() -> Any:
        answer = _ok(c.get(f"{API}/budget", headers=people.ann))
        assert "why" not in answer
        return sorted(answer)

    plain = all_of_them({})
    shape = budget()
    # Whatever the header says, and when the one decision cannot even be reached.
    monkeypatch.setattr(where_offered, "offered_to", lambda headers: pytest.fail("looked at a request with nothing set"))
    for headers in (ELSEWHERE, HERE, {"X-Test-Country": "not a code"}):
        assert _difference(all_of_them(headers), plain) == ""
    # And with the check taken out of the code.
    monkeypatch.setattr(where_offered, "offered_here", lambda: True)
    monkeypatch.setattr(where_offered, "check", lambda *message: None)
    assert _difference(all_of_them({}), plain) == "" and budget() == shape
    assert c.post(f"{API}/auth/signup", json={"email": "new@example.com", "password": MINE}).status_code == 201


# --------------------------------------------------------------------------- #
# Nothing keeps where a request came from
# --------------------------------------------------------------------------- #


def test_the_country_is_in_no_log_and_in_no_table(site, caplog):
    c, _ = site(RAG_LIMITS__ENABLED="true")
    caplog.set_level(logging.DEBUG)
    xc = {"X-Test-Country": "XC", "X-Test-Region": "QQ9"}
    token = _ok(c.post(f"{API}/auth/signup", headers=xc, json={"email": "new@example.com", "password": MINE}))["access_token"]
    who = {"Authorization": f"Bearer {token}"}
    _add(c, {**who, **xc}, "fish.txt", "Penguins eat fish.")
    _ok(c.post(f"{API}/ask", headers={**who, **xc}, json={"query": "Fish?"}))
    _ok(c.post(f"{API}/search", headers={**who, **xc}, json={"query": "Fish?"}))
    _refused(c.post(f"{API}/ask", headers={**who, "X-Test-Country": "XZ", "X-Test-Region": "QQ8"}, json={"query": "Fish?"}))
    _refused(c.post(f"{API}/auth/signup", headers={"X-Test-Country": "XZ", "X-Test-Region": "QQ8"}, json={
        "email": "other@example.com", "password": MINE}), where_offered.ACCOUNTS)
    told = re.compile(r"(?<![A-Za-z0-9+/_])(XZ|XC|QQ9|QQ8)(?![A-Za-z0-9+/_=])")  # not a part of a key, hash or ciphertext
    lines = [record.getMessage() for record in caplog.records]
    assert any("path=/api/v1/ask status=451" in line for line in lines)  # the request log was read
    assert not [line for line in lines if told.search(line)]
    with session_scope() as db:
        for table in Base.metadata.sorted_tables:
            for row in db.execute(select(table)):
                for value in row:
                    assert not (isinstance(value, str) and told.search(value)), table.name
                    assert not (isinstance(value, (dict, list)) and told.search(str(value))), table.name
