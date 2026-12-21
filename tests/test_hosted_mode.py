"""Hosted mode: everything in the database, torch-free models, several instances."""

from __future__ import annotations

import os
import subprocess
import sys

import numpy as np
import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.config import PROJECT_ROOT, get_settings, reset_settings_cache
from src.db.session import reset_engine
from src.providers import reset_secret_store

API = "/api/v1"
PENGUINS = "Penguins live in Antarctica."
CAMELS = "Camels live in deserts."

needs_models = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(),
    reason="run scripts/fetch_models.py first",
)


@pytest.fixture
def hosted_env(tmp_path, monkeypatch, database_url):
    for name, value in {
        "DATABASE_URL": database_url,
        "VFR_STORAGE": "database",
        "VFR_EMBEDDER__ENGINE": "onnx",
        "VFR_INGESTION__MAX_CHUNKS": "5",
        "VFR_SECRET_KEY": "0" * 43 + "=",
        "VFR_APP__PROJECT_ROOT": str(tmp_path / "read-only"),
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()
    yield tmp_path
    reset_settings_cache()
    reset_engine()
    reset_secret_store()


@pytest.fixture
def start(hosted_env):
    """Start instances that share one database, like a serverless host does."""
    clients = []

    def _start() -> TestClient:
        client = TestClient(create_app())
        client.__enter__()
        clients.append(client)
        return client

    yield _start
    for client in clients:
        client.__exit__(None, None, None)


def _ingest(client, *texts, reset=True):
    return client.post(f"{API}/ingest/text", json={"documents": list(texts), "reset": reset})


def _top(client, query):
    results = client.post(f"{API}/search", json={"query": query, "k": 1}).json()["results"]
    return results[0]["text"] if results else None


@needs_models
def test_documents_survive_a_restart(start):
    assert _ingest(start(), PENGUINS, CAMELS).status_code == 200
    fresh = start()
    assert _top(fresh, "penguins") == PENGUINS
    status = fresh.get(f"{API}/status").json()
    assert (status["documents_ingested"], status["hosted"], status["vector_store_backend"]) == (2, True, "database")


@needs_models
def test_running_instances_see_each_others_changes(start):
    a, b = start(), start()
    _ingest(a, PENGUINS)
    assert _top(b, "penguins") == PENGUINS
    _ingest(b, CAMELS, reset=False)
    assert _top(a, "camels") == CAMELS
    assert a.get(f"{API}/documents").json()["total_documents"] == 2

    a.delete(f"{API}/index?confirm=true")
    assert _top(b, "penguins") is None
    assert b.get(f"{API}/documents").json()["total_documents"] == 0


@needs_models
def test_settings_and_keys_are_shared_and_survive(start):
    a, b = start(), start()
    a.put(f"{API}/models/online/groq/key", json={"api_key": "gsk-secret-1234"})
    assert a.post(f"{API}/models/select", json={"provider": "groq", "model": "llama"}).status_code == 200
    a.patch(f"{API}/config/runtime/live", json={"retrieval_rrf_k": 42})

    for client in (b, start()):
        assert client.get(f"{API}/status").json()["rrf_k"] == 42
        assert client.app.state.pipeline.llm.name == "groq"
        assert client.app.state.pipeline.llm._api_key == "gsk-secret-1234"

    a.put(f"{API}/models/online/groq/key", json={"api_key": "gsk-rotated-9999"})
    b.get(f"{API}/status")
    assert b.app.state.pipeline.llm._api_key == "gsk-rotated-9999"


@needs_models
def test_corpus_limit_is_checked_before_any_work(start):
    client = start()
    _ingest(client, PENGUINS)
    r = _ingest(client, *[f"Document number {i}." for i in range(5)], reset=False)
    assert r.status_code == 400 and "up to 5 passages" in r.json()["message"]
    assert _top(client, "penguins") == PENGUINS


@needs_models
def test_what_needs_a_disk_is_absent(start, hosted_env):
    client = start()
    assert client.get(f"{API}/indexes").status_code == 404
    assert client.get(f"{API}/jobs").status_code == 404
    assert "ollama" not in [p["name"] for p in client.get(f"{API}/models/providers").json()["providers"]]
    _ingest(client, PENGUINS)
    asked = client.post(f"{API}/ask", json={"query": "penguins"})
    assert asked.status_code == 503 and "No chat model" in asked.json()["message"]
    assert "No chat model" in client.post(f"{API}/ask", json={"query": "penguins", "stream": True}).text
    assert not (hosted_env / "read-only").exists()  # nothing was written to disk


@needs_models
def test_hosted_entry_point_never_imports_the_heavy_stack(hosted_env):
    code = (
        "import sys; from fastapi.testclient import TestClient; from src.api.hosted import app\n"
        "with TestClient(app) as c:\n"
        "    assert c.get('/health').status_code == 200\n"
        "    assert c.get('/api/v1/status').status_code == 401\n"
        "heavy = {'torch', 'sentence_transformers', 'chromadb', 'faiss', 'transformers'} & set(sys.modules)\n"
        "assert not heavy, heavy"
    )
    env = {k: v for k, v in os.environ.items() if k != "VFR_AUTH__REQUIRED"}  # let the hosted default apply
    env["VFR_AUTH__JWT_SECRET"] = "x" * 40
    subprocess.run([sys.executable, "-c", code], check=True, cwd=PROJECT_ROOT, env=env)


def test_hosted_entry_point_mails_a_reset_link_before_it_answers():
    """A serverless instance may be paused once its response has gone; mail
    left for afterwards would then never be sent."""
    code = (
        "import src.api.app as real\n"
        "real.create_app = lambda: None  # the settings are what is checked here\n"
        "import src.api.hosted\n"
        "from src.config import get_settings, reset_settings_cache\n"
        "reset_settings_cache()\n"
        "assert get_settings().auth.reset_mail_before_response is True\n"
    )
    env = {k: v for k, v in os.environ.items() if k != "VFR_AUTH__RESET_MAIL_BEFORE_RESPONSE"}
    subprocess.run([sys.executable, "-c", code], check=True, cwd=PROJECT_ROOT, env=env)


def test_database_keys_need_an_explicit_encryption_key(hosted_env, monkeypatch):
    from src.providers import SecretStore

    monkeypatch.delenv("VFR_SECRET_KEY")
    with pytest.raises(RuntimeError, match="VFR_SECRET_KEY"):
        SecretStore()


@needs_models
def test_onnx_models_match_the_torch_ones():
    from src.embedder import Embedder
    from src.onnx_models import OnnxCrossEncoder, OnnxSentenceModel
    from src.reranker import CrossEncoderReranker

    texts = [PENGUINS, CAMELS, "Короткий текст", "word " * 600, "x"]
    expected = Embedder(device="cpu").encode(texts, show_progress=False)
    actual = OnnxSentenceModel(PROJECT_ROOT / "models" / "embedder").encode(texts)
    np.testing.assert_allclose(actual, expected, atol=1e-5)

    reranker = OnnxCrossEncoder(PROJECT_ROOT / "models" / "reranker")
    for question, best in (("where do penguins live", PENGUINS), ("which animal lives in the desert", CAMELS)):
        pairs = [(question, t) for t in texts]
        expected = CrossEncoderReranker(device="cpu").model.predict(pairs, show_progress_bar=False)
        assert texts[int(np.argmax(expected))] == texts[int(np.argmax(reranker.predict(pairs)))] == best
    assert get_settings().embedder.engine == "torch"


@needs_models
def test_questions_can_be_limited_to_some_files(start):
    client = start()
    body = {
        "documents": ["Rent is due on the first day of every month.", "The boiler needs a service every year.", "Bins go out on Tuesday night."],
        "metadatas": [{"document_name": name} for name in ("Lease", "Manual", "Rules")],
        "reset": True,
    }
    client.post(f"{API}/ingest/text", json=body)
    ids = {d["document_name"]: d["doc_id"] for d in client.get(f"{API}/documents").json()["documents"]}
    question = {"query": "When is the rent due?", "k": 3}

    everywhere = client.post(f"{API}/search", json=question).json()["results"]
    assert everywhere[0]["document_name"] == "Lease"

    only = client.post(f"{API}/search", json={**question, "document_ids": [ids["Rules"]]}).json()["results"]
    assert [r["document_name"] for r in only] == ["Rules"]

    both = client.post(f"{API}/search", json={**question, "document_ids": [ids["Rules"], ids["Manual"]]}).json()["results"]
    assert {r["document_name"] for r in both} == {"Rules", "Manual"}

    streamed = client.post(f"{API}/ask", json={"query": "rent", "stream": True, "document_ids": [ids["Manual"]]}).text
    assert '"document_name": "Manual"' in streamed and '"document_name": "Lease"' not in streamed
