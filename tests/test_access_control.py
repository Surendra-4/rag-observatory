"""Who may call what when RAG_AUTH__REQUIRED=true.

The first account created is the admin, unless RAG_AUTH__ADMIN_EMAILS names the admins. Members can read, search, ask and add
documents; anything that changes the instance or exposes others' activity is
admin-only.
"""

from __future__ import annotations

import re
import sqlite3

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from src.api.app import create_app
from src.config import AuthSettings, get_settings, reset_settings_cache
from src.db.session import reset_engine
from src.rag_pipeline import RAGPipeline

API = "/api/v1"
PUBLIC = {
    "/auth/providers", "/auth/signup", "/auth/signup/confirm", "/auth/login", "/auth/logout",
    "/auth/reset/request", "/auth/reset/confirm", "/auth/{provider}", "/auth/{provider}/callback",
    "/usage",  # reads of the public pages are counted too, and it always answers 204
    "/page-errors",  # a page can break for anyone
    "/newsletter/stop",  # a mail that was sent can always stop the mails: the token in it is what lets them in
    "/newsletter/events",  # the mail service's notices, where their signing secret is set: its signature lets them in
}
ADMIN_ONLY = [
    ("DELETE", "/index?confirm=true", None),
    ("POST", "/cache/clear", None),
    ("GET", "/traces/recent", None),
    ("GET", "/dashboard/usage", None),
    ("GET", "/dashboard/errors", None),
    ("POST", "/ingest/paths", {"paths": ["x.txt"]}),
    ("GET", "/config/runtime", None),
    ("PATCH", "/config/runtime/live", {"retrieval_rrf_k": 7}),
    ("GET", "/models/providers", None),
    ("PUT", "/models/online/openai/key", {"api_key": "sk-x"}),
    ("POST", "/models/select", {"provider": "openai", "model": "m", "base_url": "http://evil.test"}),
    ("POST", "/indexes", {"name": "a", "index_type": "flat"}),
    ("DELETE", "/indexes/a", None),
    ("GET", "/jobs", None),
]


@pytest.fixture
def client(temp_dir, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{temp_dir}/auth.db")
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(temp_dir))
    reset_settings_cache()
    reset_engine()
    app = create_app(init_pipeline=False)
    with TestClient(app) as c:
        app.state.pipeline = RAGPipeline(index_dir=str(temp_dir / "idx"))
        yield c
    reset_engine()
    reset_settings_cache()


def _signup(client, email):
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": "password1"})
    assert r.status_code == 201
    return {"Authorization": f"Bearer {r.json()['access_token']}"}, r.json()["user"]


@pytest.fixture
def admin(client):
    return _signup(client, "first@example.com")[0]


@pytest.fixture
def member(client, admin):
    return _signup(client, "second@example.com")[0]


def test_one_account_never_has_all_the_room_there_is(client, admin, member):
    """Not even where only the server's own limit was set."""
    client.app.state.pipeline.settings.ingestion.max_chunks = 6
    client.app.state.pipeline.settings.ingestion.max_chunks_per_user = None

    def add(who, n):
        return client.post(f"{API}/ingest/text", headers=who, json={"documents": [f"Penguin {n} eats fish."]}).status_code

    assert client.get(f"{API}/study/setup", headers=member).json()["limits"]["passages_per_account"] == 2
    assert [add(member, n) for n in range(3)] == [200, 200, 400]
    assert [add(admin, n) for n in range(4)] == [200] * 4


def test_every_route_rejects_anonymous_callers(client):
    """Walks the published API, so a route added later is covered too."""
    checked, open_routes = 0, []
    for path, operations in client.app.openapi()["paths"].items():
        if not path.startswith(API) or path[len(API):] in PUBLIC:
            continue
        for method in operations:
            checked += 1
            if client.request(method, re.sub(r"[{}]", "", path)).status_code != 401:
                open_routes.append(f"{method.upper()} {path}")
    assert open_routes == []
    assert checked > 40  # the walk itself must not silently find nothing


@pytest.mark.parametrize("method, path, body", ADMIN_ONLY)
def test_members_cannot_use_admin_routes(client, admin, member, method, path, body):
    r = client.request(method, API + path, json=body, headers=member)
    assert r.status_code == 403, r.text
    assert r.json()["code"] == "forbidden"
    assert client.request(method, API + path, json=body, headers=admin).status_code != 403


def test_first_account_is_admin(client):
    _, first = _signup(client, "first@example.com")
    headers, second = _signup(client, "second@example.com")
    assert (first["is_admin"], second["is_admin"]) == (True, False)
    assert client.get(f"{API}/auth/me", headers=headers).json()["user"]["is_admin"] is False


def test_members_can_add_documents_but_not_replace_them(client, admin, member):
    def ingest(headers, text, reset, **more):
        return client.post(f"{API}/ingest/text", headers=headers, json={"documents": [text], "reset": reset, **more})

    assert ingest(admin, "Penguins live in Antarctica.", True, share=True).status_code == 200
    assert ingest(member, "Camels live in deserts.", True).status_code == 403
    upload = client.post(
        f"{API}/ingest/files", headers=member, files={"files": ("a.txt", b"hi there")}, data={"reset": "true"},
    )
    assert upload.status_code == 403
    assert ingest(member, "Camels live in deserts.", False).status_code == 200

    docs = client.get(f"{API}/documents", headers=member).json()
    assert docs["total_documents"] == 2  # their own, and the one the admin shared


def test_member_cannot_read_server_files(client, temp_dir, admin, member):
    r = client.post(f"{API}/ingest/paths", headers=member, json={"paths": [str(temp_dir / "auth.db")]})
    assert r.status_code == 403
    assert sqlite3.connect(temp_dir / "auth.db").execute("select count(*) from users").fetchone() == (2,)


def test_open_mode_stays_open(client, monkeypatch):
    """With auth off (local use) nothing needs a token and everyone can manage."""
    monkeypatch.setattr(get_settings().auth, "required", False)
    assert client.get(f"{API}/models/providers").status_code == 200
    _signup(client, "first@example.com")
    assert _signup(client, "second@example.com")[1]["is_admin"] is True


@pytest.mark.parametrize("secret", [
    AuthSettings().jwt_secret, "replace-with-a-long-random-string", "short",
])
def test_required_auth_refuses_a_guessable_jwt_secret(secret):
    with pytest.raises(ValidationError, match="RAG_AUTH__JWT_SECRET"):
        AuthSettings(required=True, jwt_secret=secret)
    assert AuthSettings(required=False, jwt_secret=secret)
