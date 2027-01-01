"""Every route there is: who may call it, what counts how often, and what each caller gets.

``CLASSES`` is the one place where that is written down. It is held against the routes of the server itself, in each form
it has: hosted with pipelines, hosted without, and on a machine of one's own with sign-in. A route that is added stands in
no class, and the first test here fails until somebody has thought about who may call it. The others walk every route as
nobody, as a member, as another one and as the admin, with ids of their own, of somebody else and of nobody, and with
bodies that no page would send.

New findings by mail is on here, with stand-ins for its mails: without it none of its routes is there.

Postgres with ``RAG_TEST_DATABASE_URL``.
"""

from __future__ import annotations

import base64
import json
import re
import secrets
from typing import Any, Callable, Dict, Iterator, List, Literal, NamedTuple, Set, Tuple

import fastapi.routing
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select, update

import src.api.ratelimit as ratelimit
from src import newsletter
from src.api.middleware import STRANGER_BYTES
from src.auth import emails
from src.config import Limit, LimitsSettings, get_settings
from src.db.models import RateLimit, UploadPart, User
from src.db.session import session_scope
from src.newsletter import findings
from tests.test_chat_model_from_environment import (  # noqa: F401
    ANTHROPIC,
    Provider,
    _made_up,
    give,
    nothing_set,
    provider,
)
from tests.test_study_api import API, MINE, People, _add, _people, start  # noqa: F401


class Class(NamedTuple):
    may: Literal["anyone", "signed in", "admin"]
    #: What counts it in src/api/ratelimit.py. "": nothing does.
    limit: str
    #: Why anyone may call it, or why nothing has to count it.
    why: str
    #: What else counts it, where it is counted twice.
    also: Tuple[str, ...] = ()


def anyone(limit: str, why: str, also: Tuple[str, ...] = ()) -> Class:
    return Class("anyone", limit, why, also)


def member(limit: str = "", why: str = "", also: Tuple[str, ...] = ()) -> Class:
    return Class("signed in", limit, why, also)


ADMIN = Class("admin", "", "The admin is counted where members are, and never refused.")
_ABOUT_THE_API = "What the API takes. The code is public, and the live site’s host sends no such address to the server."
_OF_ONE_ROW = "A row or two of their own, which costs no more than counting it would."
_FROM_MEMORY = "It is read from memory, in a few milliseconds."

CLASSES: Dict[str, Class] = {
    # ---- Open to anyone, and why ---- #
    "GET /health": anyone("", "Whether the server is there: no database, no library, nothing about anybody."),
    "GET /openapi.json": anyone("", _ABOUT_THE_API),
    "GET /docs": anyone("", _ABOUT_THE_API),
    "GET /docs/oauth2-redirect": anyone("", _ABOUT_THE_API),
    "GET /redoc": anyone("", _ABOUT_THE_API),
    "GET /auth/providers": anyone("", "The sign-in page asks which ways of signing in there are. It says what is set, and reads no database."),
    "POST /auth/signup": anyone("sign_up", "Nobody has an account yet."),
    "POST /auth/signup/confirm": anyone("sign_up_confirm", "The code in the mail is what lets them in."),
    "POST /auth/login": anyone("sign_in", "The password is what lets them in."),
    "POST /auth/logout": anyone("", "It answers the same to everyone. Only a token that this server has signed is looked up."),
    "POST /auth/reset/request": anyone("reset_request", "Whoever has forgotten a password cannot sign in. It answers the same to everyone."),
    "POST /auth/reset/confirm": anyone("reset_confirm", "The link in the mail is what lets them in."),
    "GET /auth/{provider}": anyone("oauth_start", "It sends a browser on to Google or GitHub."),
    "GET /auth/{provider}/callback": anyone("oauth_callback", "Google or GitHub sends the browser back here, and the cookie shows that it was sent from here."),
    "POST /usage": anyone("usage_by_visitors", "Reads of the public pages are counted too. It always answers 204, whatever was sent."),
    "POST /page-errors": anyone("page_errors", "A page that broke says so, whoever was reading it: three words from fixed lists, and nothing of them."),
    # ---- New findings by mail, only where it is on ---- #
    "POST /newsletter/ask": anyone("newsletter_ask", "Nobody needs an account to ask. It answers the same for every address.",
                                   also=("newsletter_ask_today",)),
    "POST /newsletter/confirm": anyone("newsletter_act", "The token in the confirming mail is what lets them in."),
    "POST /newsletter/stop": anyone("newsletter_act", "The token in the mail is what lets them in: a mail program has no other way."),
    # There where its signing secret is set, whether or not the feature is on.
    "POST /newsletter/events": anyone("newsletter_events", "The mail service's signature on a notice is what lets it in."),
    "GET /newsletter/mine": member(why=_OF_ONE_ROW),
    "PUT /newsletter/mine": member("newsletter_ask", also=("newsletter_ask_today",)),
    # ---- One's own account ---- #
    "GET /auth/me": member(why=_OF_ONE_ROW),
    "GET /auth/me/stats": member(why=_OF_ONE_ROW),
    "POST /auth/me/stats/reset": member(why=_OF_ONE_ROW),
    "POST /auth/sessions/end-all": member(why="Whoever does it is signed out by it."),
    "POST /auth/password": member("password_change"),
    "POST /auth/delete": member("account_deletion"),
    "GET /account/usage": member(why=_OF_ONE_ROW),
    "PUT /account/usage": member(why=_OF_ONE_ROW),
    # ---- One's own files, and the shared ones ---- #
    "POST /ingest/text": member("adding"),
    "POST /ingest/files": member("adding"),
    "GET /ingest/jobs": member(why=_FROM_MEMORY),
    "GET /ingest/jobs/{job_id}": member(why=_FROM_MEMORY),
    "POST /ingest/uploads": member("adding"),
    "PUT /ingest/uploads/{upload_id}/parts/{n}": member("upload_parts"),
    "POST /ingest/uploads/{upload_id}/finish": member("adding"),
    "DELETE /ingest/uploads/{upload_id}": member(why="Nobody can take back more uploads than they have begun, and beginning them is counted."),
    "GET /documents": member(why=_FROM_MEMORY),
    "GET /documents/{doc_id}": member(why=_FROM_MEMORY),
    "DELETE /documents/{doc_id}": member(why="Nobody can delete more files than they have added, and adding them is counted."),
    "DELETE /index": member("wiping"),
    "GET /documents/{doc_id}/passages": member("readings"),
    "GET /lab/vectors": member("readings"),
    "GET /status": member(why=_FROM_MEMORY),
    "GET /study/setup": member(why=_FROM_MEMORY),
    # ---- Asking ---- #
    "POST /search": member("searches"),
    "POST /ask": member("questions"),
    "POST /lab/embed": member("searches"),
    "POST /study/chunk-preview": member("previews"),
    "POST /conversations/sync": member("conversations"),
    "DELETE /conversations/{conversation_id}": member("conversations_deleted"),
    "DELETE /conversations": member("conversations_deleted"),
    # ---- Pipelines and measuring, only where they are on ---- #
    "GET /pipelines": member(why=_OF_ONE_ROW),
    "POST /pipelines": member("saving"),
    "PUT /pipelines/{pipeline_id}": member("saving"),
    "DELETE /pipelines/{pipeline_id}": member("saving"),
    "POST /pipelines/check": member("previews"),
    "POST /pipelines/{pipeline_id}/make": member("making"),
    "POST /pipelines/cut": member("previews"),
    "GET /pipelines/{pipeline_id}/export": member("previews"),
    "POST /pipelines/read": member("previews"),
    "GET /documents/copies": member("readings"),
    "GET /budget": member(why=_OF_ONE_ROW),
    "GET /evaluate/test-sets": member(why=_OF_ONE_ROW),
    "POST /evaluate/test-sets": member("saving"),
    "GET /evaluate/test-sets/{test_set_id}": member("readings"),
    "PUT /evaluate/test-sets/{test_set_id}": member("saving"),
    "DELETE /evaluate/test-sets/{test_set_id}": member("saving"),
    "POST /evaluate/test-sets/{test_set_id}/import": member("saving"),
    "POST /evaluate/test-sets/{test_set_id}/suggest": member("measuring"),
    "POST /evaluate/find": member("previews"),
    "GET /evaluate/runs": member(why=_OF_ONE_ROW),
    "POST /evaluate/runs": member("saving"),
    "POST /evaluate/runs/check": member("previews"),
    "GET /evaluate/runs/{run_id}": member("readings"),
    "DELETE /evaluate/runs/{run_id}": member("saving"),
    "POST /evaluate/runs/{run_id}/go": member("measuring"),
    "GET /evaluate/runs/{run_id}/export": member("previews"),
    "GET /evaluate/compare": member("measuring"),
    # ---- The admin's: what changes the server, or shows what others do ---- #
    **{route: ADMIN for route in (
        "POST /ingest/paths", "GET /cache/stats", "POST /cache/clear", "GET /dashboard/usage", "GET /dashboard/errors", "GET /traces/recent",
        "GET /metrics/snapshot", "GET /metrics/requests", "GET /metrics/cache", "GET /metrics/retrieval", "GET /metrics/ingestion",
        "GET /metrics/streams", "GET /metrics/models", "GET /metrics/indexes", "GET /metrics/prometheus",
        "GET /config/runtime", "PATCH /config/runtime/live",
        "GET /models/providers", "GET /models/offline/installed", "GET /models/offline/catalog", "POST /models/offline/install",
        "DELETE /models/offline/{name:path}", "GET /models/online/{provider}", "PUT /models/online/{provider}/key",
        "DELETE /models/online/{provider}/key", "GET /models/online/{provider}/key", "POST /models/online/{provider}/validate",
        "GET /models/active", "POST /models/select",
        "GET /admin/overview", "GET /admin/accounts",
        "GET /admin/newsletter", "POST /admin/newsletter/{slug}/test", "POST /admin/newsletter/{slug}/start",
        "POST /admin/newsletter/{slug}/next", "POST /admin/newsletter/{slug}/again",
        # Only on a machine of one's own.
        "GET /indexes/recipes", "POST /indexes/recipes/validate", "GET /indexes", "GET /indexes/{name}", "POST /indexes",
        "POST /indexes/benchmark", "POST /indexes/{name}/switch", "POST /indexes/activate-default", "DELETE /indexes/{name}",
        "GET /indexes/{name}/compatibility", "POST /indexes/{name}/export",
        "GET /jobs", "GET /jobs/{job_id}", "GET /jobs/{job_id}/stream", "POST /jobs/{job_id}/cancel",
    )},
}
#: Those of the admin's that ask more of the admin than the others do: a confirmed address too.
NAMES_PEOPLE = {
    "GET /admin/overview", "GET /admin/accounts", "GET /admin/newsletter", "POST /admin/newsletter/{slug}/test",
    "POST /admin/newsletter/{slug}/start", "POST /admin/newsletter/{slug}/next", "POST /admin/newsletter/{slug}/again",
}
#: What ends the session it is called with: these come last, each with an account of its own.
ENDS_THE_SESSION = {"POST /auth/logout", "POST /auth/sessions/end-all", "POST /auth/password", "POST /auth/delete"}

FORMS = {
    "hosted with pipelines": {"RAG_PIPELINES__ENABLED": "true"},
    "hosted without": {"RAG_PIPELINES__ENABLED": "false"},
    "a machine of one's own": {"RAG_STORAGE": "local", "RAG_VECTOR_STORE__BACKEND": "faiss", "RAG_PIPELINES__ENABLED": "false"},
}


def _routes(c: TestClient) -> List[str]:
    """Every method of every route, from the server itself, also of those that its description leaves out."""
    app: Any = c.app
    # Newer versions of FastAPI keep a router that was included as one, and have this to look inside. In older ones all routes are in a row.
    every = getattr(fastapi.routing, "iter_route_contexts", list)(app.routes)
    found = {f"{method} {route.path.removeprefix(API)}" for route in every for method in getattr(route, "methods", ()) or ()}
    described = {f"{method.upper()} {path.removeprefix(API)}" for path, methods in app.openapi()["paths"].items() for method in methods}
    found = {route for route in found if not route.startswith("HEAD ")}
    assert {_plain(route) for route in described} <= {_plain(route) for route in found}
    return sorted(found)


def _plain(route: str) -> str:
    return route.replace(":path}", "}")


# --------------------------------------------------------------------------- #
# How each is called
# --------------------------------------------------------------------------- #

TEXT = " ".join(f"Penguin number {n} eats {n + 2} fish a day." for n in range(12))


class Ids(Dict[str, str]):
    """Somebody's things by what they are. It keeps which of them a call was made with."""

    def __init__(self, *args: Any) -> None:
        super().__init__(*args)
        self.used: Set[str] = set()

    def __getitem__(self, name: str) -> str:
        self.used.add(name)
        return super().__getitem__(name)


def _call(route: str, ids: Ids) -> Dict[str, Any]:
    """A request that a page could send, as ``client.request`` takes it."""
    method, path = route.split(" ", 1)
    a_file = {"files": {"files": ("more.txt", b"Terns fly far.")}, "data": {"reset": "false"}}
    marked = lambda: {"id": "q1", "question": "How much?", "answer": "Two fish.", "marks": [{"doc_id": ids["doc"], "quote": "eats 2 fish"}]}  # noqa: E731
    sent: Dict[str, Callable[[], Dict[str, Any]]] = {
        "POST /auth/signup": lambda: {"json": {"email": "new@example.com", "password": MINE}},
        "POST /auth/signup/confirm": lambda: {"json": {"signup_id": "0" * 32, "code": "000000"}},
        "POST /auth/login": lambda: {"json": {"email": "ann@example.com", "password": MINE}},
        "POST /auth/reset/request": lambda: {"json": {"email": "nobody@example.com"}},
        "POST /auth/reset/confirm": lambda: {"json": {"token": "0" * 43, "password": MINE}},
        "POST /auth/password": lambda: {"json": {"current_password": MINE, "new_password": MINE + "s"}},
        "POST /auth/delete": lambda: {"json": {"password": MINE}},
        "POST /usage": lambda: {"json": {"events": [{"name": "page_read", "kind": "home"}]}},
        "POST /page-errors": lambda: {"json": {"page": "/ask", "kind": "TypeError"}},
        "PUT /account/usage": lambda: {"json": {"counted": True}},
        "POST /newsletter/ask": lambda: {"json": {"email": "reader@example.com"}},
        "POST /admin/newsletter/{slug}/test": lambda: {"json": {"email": "reader@example.com"}},
        "POST /newsletter/confirm": lambda: {"json": {"token": "0" * 43}},
        "POST /newsletter/stop": lambda: {"json": {"token": "0" * 43}},
        "PUT /newsletter/mine": lambda: {"json": {"on": True}},
        "POST /ingest/text": lambda: {"json": {"documents": ["Terns fly far."]}, "params": {"replaces": ids["doc"]}},
        "POST /ingest/files": lambda: {**a_file, "params": {"replaces": ids["doc"]}},
        "POST /ingest/paths": lambda: {"json": {"paths": ["x.txt"]}},
        "GET /admin/overview": lambda: {"params": {"days": 30}},
        "GET /admin/accounts": lambda: {"params": {"offset": 0, "limit": 5, "sort": "name", "order": "asc"}, "headers": {"X-Find": "ann"}},
        "POST /ingest/uploads": lambda: {"json": {"filename": "more.txt", "size": 10}},
        "PUT /ingest/uploads/{upload_id}/parts/{n}": lambda: {"content": b"0123456789", "headers": {"Content-Type": "application/octet-stream"}},
        "POST /ingest/uploads/{upload_id}/finish": lambda: {"json": {}},
        "GET /lab/vectors": lambda: {"params": {"document_ids": ids["doc"]}},
        "POST /search": lambda: {"json": {"query": "fish", "document_ids": [ids["doc"]], "return_trace": True, "return_steps": True, **_through(ids)}},
        "POST /ask": lambda: {"json": {
            "query": "And fish?", "document_ids": [ids["doc"]], "return_steps": True, "history": [{"question": "Penguins?", "answer": "Yes."}], **_through(ids)}},
        "POST /lab/embed": lambda: {"json": {"texts": ["fish"]}},
        "POST /study/chunk-preview": lambda: {"json": {"text": TEXT, "chunk_size": 100, "overlap": 10}},
        "POST /conversations/sync": lambda: {"json": {"have": {ids["conversation"]: 0}}},
        "POST /pipelines": lambda: {"json": {"name": "More", "pipeline": {"searching": {"only": {"documents": [ids["doc"]]}}}}},
        "PUT /pipelines/{pipeline_id}": lambda: {"json": {"rev": 1, "name": "Mine"}},
        "POST /pipelines/check": lambda: {"json": {"pipeline": {"searching": {"only": {"documents": [ids["doc"]]}}}}},
        "POST /pipelines/cut": lambda: {"json": {"doc_id": ids["doc"]}},
        "GET /pipelines/{pipeline_id}/export": lambda: {"params": {"as": "langchain", "typed": "without"}},
        "POST /pipelines/read": lambda: {"json": {"text": json.dumps({"format": "rag-observatory/pipeline", "version": 1, "name": "One", "pipeline": {}})}},
        "POST /evaluate/test-sets": lambda: {"json": {"name": "More", "questions": [marked()]}},
        "PUT /evaluate/test-sets/{test_set_id}": lambda: {"json": {"name": "Mine", "rev": 1, "questions": [marked()]}},
        "POST /evaluate/test-sets/{test_set_id}/import": lambda: {"json": {"form": "jsonl", "text": json.dumps({"question": "Who?", "answer": "Terns."})}},
        "POST /evaluate/test-sets/{test_set_id}/suggest": lambda: {"json": {"doc_ids": [ids["doc"]]}},
        "POST /evaluate/find": lambda: {"json": {"doc_id": ids["doc"], "quote": "eats 2 fish"}},
        "POST /evaluate/runs": lambda: {"json": {"test_set": ids["set"], "pipeline": ids["pipeline"], "metrics": ["recall"]}},
        "POST /evaluate/runs/check": lambda: {"json": {"test_set": ids["set"], "pipeline": ids["pipeline"], "metrics": ["recall"]}},
        "GET /evaluate/compare": lambda: {"params": {"a": ids["run"], "b": ids["other_run"]}},
        "DELETE /index": lambda: {"params": {"confirm": "true"}},
        "PATCH /config/runtime/live": lambda: {"json": {"retrieval_rrf_k": 60}},
        "POST /models/offline/install": lambda: {"json": {"name": "tinyllama"}},
        "PUT /models/online/{provider}/key": lambda: {"json": {"api_key": MINE}},
        "POST /models/select": lambda: {"json": {"provider": "groq", "model": "some-model"}},
        "POST /indexes/recipes/validate": lambda: {"json": {"recipe": "flat", "dim": 384}},
        "POST /indexes": lambda: {"json": {"name": "a", "index_type": "flat"}},
        "POST /indexes/benchmark": lambda: {"json": {"recipes": ["flat"], "k": 3, "persist": False}},
    }
    how = sent[route]() if route in sent else {}
    places = {
        "doc_id": "doc", "pipeline_id": "pipeline", "test_set_id": "set", "run_id": "run", "upload_id": "upload", "job_id": "job",
        "conversation_id": "conversation",
    }
    known = {"provider": "google" if "/auth/" in path else "groq", "n": "0", "name": "a", "slug": "otters"}
    filled = re.sub(r"\{(\w+)(?::path)?\}", lambda place: ids[places[place[1]]] if place[1] in places else known[place[1]], path)
    under = "" if path in ("/health", "/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc") else API
    return {"method": method, "url": under + filled, "follow_redirects": False, **how}


def _through(ids: Ids) -> Dict[str, str]:
    return {"pipeline": ids["pipeline"]} if get_settings().pipelines.enabled else {}


def _send(c: TestClient, route: str, who: Dict[str, str], ids: Ids) -> Any:
    call = _call(route, ids)
    return c.request(**{**call, "headers": {**call.pop("headers", {}), **who}})


def _ok(answer: Any) -> Dict[str, Any]:
    assert answer.status_code in (200, 201), answer.text
    return answer.json()


def _confirmed(c: TestClient, name: str) -> Dict[str, str]:
    """The same account with its address confirmed, signed in anew: what ends the token from before."""
    with session_scope() as db:
        db.execute(update(User).where(User.email == f"{name}@example.com").values(email_verified=True))
    token = _ok(c.post(f"{API}/auth/login", json={"email": f"{name}@example.com", "password": MINE}))["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _belongings(c: TestClient, who: Dict[str, str], name: str) -> Ids:
    """One of everything that belongs to an account."""
    ids = Ids({"doc": _add(c, who, f"{name}.txt", f"{TEXT} So says {name}."), "job": "0" * 32})
    ids["upload"] = _ok(c.post(f"{API}/ingest/uploads", headers=who, json={"filename": "part.txt", "size": 10}))["upload_id"]
    ids["conversation"] = f"of-{name}"
    turn = {"id": f"turn-{name}", "question": "Fish?", "mode": "answer", "answer": "Yes [1].", "state": "done", "sources": []}
    _ok(c.post(f"{API}/conversations/sync", headers=who, json={"changed": [{"id": ids["conversation"], "at": 1, "turns": [turn]}]}))
    if get_settings().pipelines.enabled:
        def made(what: str, body: Any) -> Dict[str, Any]:
            return _ok(c.post(f"{API}{what}", headers=who, json=body))

        ids["pipeline"] = made("/pipelines", {"name": "Mine", "pipeline": {"sent": {"count": 2}}})["entry"]["id"]
        question = {"id": "q1", "question": "How much?", "answer": "Two fish.", "marks": [{"doc_id": ids["doc"], "quote": "eats 2 fish"}]}
        ids["set"] = made("/evaluate/test-sets", {"name": "Mine", "questions": [question]})["entry"]["id"]
        for run in ("run", "other_run"):
            ids[run] = made("/evaluate/runs", {"test_set": ids["set"], "metrics": ["recall"]})["id"]
            made(f"/evaluate/runs/{ids[run]}/go", None)
    else:
        ids.update({name: "0" * 32 for name in ("pipeline", "set", "run", "other_run")})
    ids.used.clear()
    return ids


def _suggests(there: Provider) -> None:
    """The chat model answers a question, and gives a test question in its form when it is asked for some."""
    def says(request: Any) -> Tuple[int, Any]:
        asked = there.body(request) if request.method == "POST" else {}
        if "You write test questions" in asked.get("system", ""):
            one = {"passage": 1, "question": "How much does a penguin eat?", "answer": "Two fish.", "quote": "Penguin number"}
            return there.answers(request, json.dumps({"questions": [one]}))
        return there.answers(request)

    there.says = says


@pytest.fixture
def mails_by(tmp_path, monkeypatch) -> Iterator[None]:
    """New findings by mail is there without a mail server: its mails are stand-ins, and its findings made up."""
    file = tmp_path / "findings.json"
    file.write_text(json.dumps([{"slug": "otters", "title": "Otters", "date": "2026-12-20", "verdict": "Yes.", "rest": "Often.", "figure": None}]))
    monkeypatch.setattr(findings, "FILE", file)
    monkeypatch.setattr(newsletter, "is_on", lambda settings=None: True)
    monkeypatch.setattr(emails, "send_newsletter_confirm", lambda address, link, **how: True)
    yield
    findings._read.cache_clear()


@pytest.fixture
def site(start, give, provider, mails_by) -> Iterator[Callable[..., Tuple[TestClient, People]]]:  # noqa: F811
    """A server as the live site is, with people. Nobody is counted unless ``limits`` are on."""

    def _site(form: str = "hosted with pipelines", limits: bool = False, people: bool = True) -> Tuple[TestClient, People]:
        _suggests(provider)
        give(**ANTHROPIC)
        c = start(
            **FORMS[form], RAG_LIMITS__ENABLED=str(limits).lower(), RAG_AUTH__GOOGLE_CLIENT_ID=_made_up(),
            RAG_AUTH__GOOGLE_CLIENT_SECRET=_made_up(), RAG_NEWSLETTER__ENABLED="true", RAG_AUTH__RESET_FLOOR_SECONDS="0.5",
            RAG_NEWSLETTER__EVENTS_SECRET=base64.b64encode(secrets.token_bytes(32)).decode(),
        )
        return c, _people(c) if people else People({}, {}, {})

    yield _site


# --------------------------------------------------------------------------- #
# The classes
# --------------------------------------------------------------------------- #


def test_every_route_of_the_server_stands_in_one_class_and_nothing_else_does(site):
    """Whoever adds a route says here who may call it, and what counts how often."""
    seen: Set[str] = set()
    for form in FORMS:
        c, _ = site(form, people=False)
        routes = _routes(c)
        assert [route for route in routes if route not in CLASSES] == [], form
        seen.update(routes)
    assert set(CLASSES) - seen == set() and len(seen) > 90
    for route, its in CLASSES.items():
        assert its.may == "signed in" and its.limit or its.why, route  # else somebody has to say why
        assert all(limit in ratelimit._ACTIONS for limit in (its.limit, *its.also) if limit), route


@pytest.mark.parametrize("form", FORMS)
def test_each_route_lets_in_whom_its_class_says_and_nobody_else(site, form):
    c, people = site(form)
    theirs = _belongings(c, people.ann, "ann")
    wrong = []
    for route in sorted(NAMES_PEOPLE):  # with the address unconfirmed not even the admin is told anyone's name
        answer = _send(c, route, people.admin, theirs)
        if answer.status_code != 403:
            wrong.append((route, "the admin, unconfirmed", answer.status_code, 403))
    people = people._replace(admin=_confirmed(c, "admin"))
    for route in _routes(c):
        its = CLASSES[route]
        for who, headers in {"nobody": {}, "a token that is none": {"Authorization": "Bearer x.y.z"}, "a member": people.ann}.items():
            if who == "a member" and (route in ENDS_THE_SESSION or route.startswith("DELETE") and its.may != "admin"):
                continue  # these work, as the other tests here see
            answer = _send(c, route, headers, theirs)
            turned_away = (answer.status_code, answer.json()["code"]) if answer.status_code in (401, 403) else None
            expected = {"anyone": None, "signed in": None if who == "a member" else (401, "unauthorized"),
                        "admin": (403, "forbidden") if who == "a member" else (401, "unauthorized")}[its.may]
            by_what_is_sent = ("POST /auth/login", "POST /auth/signup/confirm", "POST /auth/reset/confirm", "POST /newsletter/events")
            if route in by_what_is_sent and turned_away:
                assert turned_away[1] != "unauthorized"  # what was typed or signed is wrong, and not who sends it
                turned_away = None
            if turned_away != expected:
                wrong.append((route, who, answer.status_code, expected))
        if its.may == "admin" and not route.endswith("/stream"):
            if _send(c, route, people.admin, theirs).status_code in (401, 403):
                wrong.append((route, "the admin", "turned away", None))
    assert wrong == []


# --------------------------------------------------------------------------- #
# Whose things
# --------------------------------------------------------------------------- #


def _made_up_id(like: str) -> str:
    """An id of the same shape that nothing has."""
    return like[:-6] + "".join("0" if sign != "0" else "1" for sign in like[-6:])


def _said(answer: Any, id_: str) -> Tuple[int, Any]:
    """An answer without what is another one every time, and with the id that was asked for taken out."""
    text = re.sub(r'"(request_id|\w*_ms|ms|job_id|updated_at|made_at)": ?("[^"]*"|[\d.e-]+)', r'"\1": 0', answer.text.replace(id_, "ID"))
    return answer.status_code, text


def test_somebody_elses_id_answers_exactly_as_one_that_never_was(site):
    """Wherever a route takes an id: in its address, behind it, or in the body. As another member, and as the admin, who may
    not read what people keep for themselves either."""
    c, people = site()
    anns = _belongings(c, people.ann, "ann")
    told, tried = [], 0
    for who, headers in {"bob": people.bob, "admin": people.admin}.items():
        own = _belongings(c, headers, who)
        for route in _routes(c):
            if CLASSES[route].may != "signed in" or route in ENDS_THE_SESSION:
                continue
            own.used.clear()
            _call(route, own)
            for kind in sorted(own.used):
                answers = []
                for id_ in (anns.get(kind, ""), _made_up_id(anns.get(kind, ""))):
                    answers.append(_said(_send(c, route, headers, Ids({**own, kind: id_})), id_))
                tried += 1
                if answers[0] != answers[1] or "says ann" in answers[0][1]:
                    told.append((route, who, kind, answers))
    assert told == [] and tried > 60
    # Nothing of hers is gone, or any different, and each of these calls works for her.
    order = ["GET", "PUT", "POST", "DELETE"]  # what is there, then its parts, then what is made of them
    for route in sorted(_routes(c), key=lambda route: (order.index(route.split()[0]) if route.split()[0] in order else 0, "test-sets" in route, route)):
        if CLASSES[route].may == "signed in" and route not in ENDS_THE_SESSION | {"GET /ingest/jobs/{job_id}", "POST /ingest/text", "POST /ingest/files"}:
            answer = _send(c, route, people.ann, anns)
            if route == "DELETE /ingest/uploads/{upload_id}":
                assert answer.status_code == 404  # it was finished just now
                continue
            assert 200 <= answer.status_code < 300, (route, answer.status_code, answer.text)


def test_a_full_server_does_not_say_which_uploads_there_are(site, monkeypatch):
    """The part that is here already may come again also where there is no room: its owner's, and nobody else's."""
    c, people = site()
    theirs = _ok(c.post(f"{API}/ingest/uploads", headers=people.ann, json={"filename": "part.txt", "size": 10}))["upload_id"]
    part = "PUT /ingest/uploads/{upload_id}/parts/{n}"
    assert _send(c, part, people.ann, Ids({"upload": theirs})).status_code == 200
    monkeypatch.setattr("src.api.routes.uploads._is_full", lambda db, size: True)
    assert _send(c, part, people.ann, Ids({"upload": theirs})).status_code == 200
    of_ann, of_nobody = (_said(_send(c, part, people.bob, Ids({"upload": id_})), id_) for id_ in (theirs, _made_up_id(theirs)))
    assert of_ann == of_nobody and of_ann[0] == 429
    with session_scope() as db:
        assert len(db.execute(select(UploadPart.n)).all()) == 1


# --------------------------------------------------------------------------- #
# How often
# --------------------------------------------------------------------------- #


def _counted(c: TestClient, route: str, who: Dict[str, str], ids: Ids) -> Tuple[Set[str], Any]:
    """The rules that a request was counted under."""
    ratelimit._here.clear()
    with session_scope() as db:
        db.execute(delete(RateLimit))
    if route.endswith("/callback"):
        came_from_here = {**who, "Cookie": "rag_oauth_state=abc"}
        answer = c.get(f"{API}/auth/google/callback", params={"state": "abc", "code": "def"}, headers=came_from_here, follow_redirects=False)
    else:
        answer = _send(c, route, who, ids)
    with session_scope() as db:
        keys = [*db.scalars(select(RateLimit.key)), *ratelimit._here]
    return {key.split(":")[0] for key in keys} & set(LimitsSettings.model_fields), answer


def test_each_route_is_counted_by_what_its_class_says_and_refuses_when_it_is_too_much(site, monkeypatch):
    c, people = site(limits=True)
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_800_000_000)  # so that no window ends between two requests
    ids = _belongings(c, people.ann, "ann")
    wrong = []
    order = sorted(_routes(c), key=lambda route: (route in ENDS_THE_SESSION, route.startswith("DELETE"), route))
    for route in order:
        its = CLASSES[route]
        if its.may == "admin":
            continue
        who = {} if its.may == "anyone" else people.ann
        if route in ENDS_THE_SESSION and its.may != "anyone":
            name = route.rpartition("/")[2]
            r = c.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": MINE})
            who = {"Authorization": f"Bearer {_ok(r)['access_token']}"}  # an account of its own
        counted, _ = _counted(c, route, who, ids)
        rules = {name for action in (its.limit, *its.also) if action for name, _ in ratelimit._ACTIONS[action].rules}
        if not (counted <= rules and bool(counted) == bool(rules)):
            wrong.append((route, sorted(counted), sorted(rules)))
    assert wrong == []


def test_what_is_over_a_limit_is_refused_and_says_when_to_come_back(site, monkeypatch):
    c, people = site(limits=True)
    monkeypatch.setattr(ratelimit, "_now", lambda: 1_800_000_000)
    ids = _belongings(c, people.ann, "ann")
    limits = get_settings().limits
    for name, rule in limits:
        if isinstance(rule, Limit):
            monkeypatch.setattr(limits, name, Limit(1, rule.seconds))
    seen = 0
    for route in _routes(c):
        its = CLASSES[route]
        # The newsletter's switch is counted for the network too, as asking is: see tests/test_newsletter.py.
        if its.may != "signed in" or not its.limit or route in ENDS_THE_SESSION | {"PUT /newsletter/mine"}:
            continue
        _counted(c, route, people.bob, ids)  # an account of its own is counted, whatever the ids are
        again = _send(c, route, people.bob, ids)
        assert (again.status_code, again.json()["code"]) == (429, "too_many_requests"), route
        assert int(again.headers["Retry-After"]) > 0 and "Try again in" in again.json()["message"]
        assert _send(c, route, people.ann, ids).status_code != 429, route  # and nobody else is
        seen += 1
    assert seen > 25


# --------------------------------------------------------------------------- #
# What no page would send
# --------------------------------------------------------------------------- #

DEEP = "[" * 2000 + "]" * 2000
#: Whole bodies, as the bytes they are.
BODIES: Dict[str, bytes] = {
    "nothing": b"", "null": b"null", "a list": b"[]", "a text": b'"text"', "a number": b"1e999", "not a number": b"NaN", "cut off": b'{"query": "fi',
    "not text": b"\xff\xfe\x00", "deep": DEEP.encode(), "deep inside": b'{"query": ' + DEEP.encode() + b"}", "other names": b'{"__proto__": {}, "x": 1}',
}
#: What stands in a field in place of what belongs there.
VALUES: List[Any] = [
    None, True, -1, 10**30, 1.5, "", " ", "\x00", "a\x00b", "\ud800", "\u202e", "x" * 300_000, "✨" * 5000, [], [None], [[]], ["\ud800"], ["\x00"], {}, {"\x00": "\ud800"},
    {"a": {"b": []}},
]
ADDRESSES = ["%00", "%ED%A0%80", "%2E%2E%2F%2E%2E%2Fetc", "x" * 3000, "%F0%9F%90%A7", "null", "-1", "1e9", "'%20OR%201=1--", "%0A"]


def _fields(body: Any, at: Tuple[Any, ...] = ()) -> Iterator[Tuple[Any, ...]]:
    if at:
        yield at
    for name, value in body.items() if isinstance(body, dict) else enumerate(body) if isinstance(body, list) else ():
        yield from _fields(value, (*at, name))


def _with(body: Any, at: Tuple[Any, ...], value: Any) -> Any:
    if not at:
        return value
    copy = dict(body) if isinstance(body, dict) else list(body)
    copy[at[0]] = _with(body[at[0]], at[1:], value)
    return copy


@pytest.mark.parametrize("form", ["hosted with pipelines", "a machine of one's own"])
def test_no_made_up_input_is_a_failure_of_the_server(site, form, monkeypatch):
    """Whatever the body, the address or what stands behind it: an answer that says so, and never a 500."""
    c, people = site(form)
    people = people._replace(admin=_confirmed(c, "admin"))  # so that what only a confirmed admin reaches is tried too
    ids = _belongings(c, people.admin, "admin")
    failed: List[Tuple[Any, ...]] = []
    tried = 0

    def send(route: str, what: str, call: Dict[str, Any]) -> None:
        nonlocal tried
        tried += 1
        headers = {**call.pop("headers", {}), **people.admin}
        answer = c.request(**call, headers=headers)
        if answer.status_code in (500, 501, 502, 504):
            failed.append((route, what, answer.status_code, answer.text[:200]))

    for route in _routes(c):
        if route in ENDS_THE_SESSION | {"DELETE /index"} or route.endswith(("/stream", "/benchmark", "/install")):
            continue
        method, path = route.split(" ", 1)
        call = _call(route, ids)
        body = call.pop("json", None)
        if method != "GET":
            plain = {name: value for name, value in call.items() if name not in ("files", "data", "content")}
            for what, content in BODIES.items():
                send(route, f"a body: {what}", {**plain, "content": content, "headers": {"Content-Type": "application/json"}})
        for at in _fields(body) if body is not None else ():
            for value in VALUES:
                content = json.dumps(_with(body, at, value)).encode()
                send(route, f"{at} = {value!r:.40}", {**call, "content": content, "headers": {"Content-Type": "application/json"}})
        for name in call.get("params", {}):
            for value in ("", "\x00", "-1", "x" * 3000, "🐧", "1e9"):
                send(route, f"?{name}={value!r:.40}", {**call, "params": {**call["params"], name: value}, "json": body})
        for place in re.findall(r"\{\w+(?::path)?\}", path):
            for value in ADDRESSES:
                url = API + re.sub(r"\{\w+(?::path)?\}", lambda found: value if found[0] == place else "0", path)
                send(route, f"{place} = {value:.40}", {**call, "url": url, "json": body})
    assert failed == [] and tried > 1500


PIECE = 10_000


def _sends_without_end(c: TestClient, method: str, path: str, token: bytes) -> Tuple[int, List[Dict[str, Any]]]:
    """How many bytes the server takes of a body that has no end, and what it answers. As the web server hands it over,
    since the test client reads a body to its end by itself."""
    read, told = 0, []  # type: ignore[var-annotated]

    async def receive() -> Dict[str, Any]:
        nonlocal read
        read += PIECE
        assert read < 5_000_000, "it reads on and on"
        return {"type": "http.request", "body": b" " * PIECE, "more_body": True}

    async def send(message: Dict[str, Any]) -> None:
        told.append(message)

    async def call() -> None:
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http", "path": path, "raw_path": path.encode(),
            "query_string": b"", "root_path": "", "headers": [(b"content-type", b"application/json"), (b"authorization", token)], "state": {},
            "client": ("testclient", 1), "server": ("testserver", 80),
        }
        await c.app(scope, receive, send)  # type: ignore[arg-type]

    assert c.portal is not None
    c.portal.call(call)
    return read, told


@pytest.mark.parametrize("path, code", [
    ("/auth/login", 413), ("/auth/signup", 413), ("/ask", 401), ("/ingest/text", 401), ("/evaluate/test-sets/x/import", 401), ("/account/usage", 401),
    ("/newsletter/events", 413),  # the mail service has no token: it is read as far as a notice goes
])
def test_a_request_of_nobody_is_read_only_so_far(site, path, code):
    """FastAPI reads the whole body before it asks who sent it. Without an account nobody can make the server hold more."""
    c, people = site()
    for token in (b"", b"Bearer x.y.z"):
        read, told = _sends_without_end(c, "PUT" if path == "/account/usage" else "POST", f"{API}{path}", token)
        assert told[0]["status"] == code and read <= STRANGER_BYTES + PIECE
        assert json.loads(told[1]["body"])["code"] == {413: "payload_too_large", 401: "unauthorized"}[code]
    whole = json.dumps({"documents": ["Fish. " * (STRANGER_BYTES // 6 + 100)]}).encode()
    assert len(whole) > STRANGER_BYTES
    assert c.post(f"{API}/ingest/text", content=whole, headers={"Content-Type": "application/json", **people.ann}).status_code == 200


@pytest.mark.parametrize("sent, taken", [("abc-123", True), ("x" * 200, True), ("x" * 201, False), ("two words", False), ("", False)])
def test_an_id_that_comes_with_a_request_is_taken_only_if_it_looks_like_one(site, sent, taken):
    c, _ = site("hosted without")
    answer = c.get("/health", headers={"X-Request-ID": sent})
    assert (answer.json()["request_id"] == sent) is taken and answer.headers["X-Request-ID"] == answer.json()["request_id"]


def test_what_is_not_there_answers_alike_whoever_asks(site):
    """A path that no route has says so, and does not say whether one is signed in."""
    c, people = site("hosted without")
    for path in ("/api/v1/pipelines", "/api/v1/evaluate/runs", "/api/v1/indexes", "/api/v1/nothing", "/api/v2/ask", "/api/v1/../v1/documents/x/y"):
        answers = {c.get(path, headers=who).status_code for who in ({}, people.ann, people.admin)}
        assert answers == {404}, path
