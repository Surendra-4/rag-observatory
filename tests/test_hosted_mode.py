"""Hosted mode: everything in the database, torch-free models, several instances."""

from __future__ import annotations

import os
import subprocess
import sys
import types
from typing import List
from unittest.mock import MagicMock

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

import src.rag_pipeline as rag_pipeline
from src.api.app import create_app
from src.config import PROJECT_ROOT, get_settings, reset_settings_cache
from src.db.models import Chunk
from src.db.session import reset_engine, session_scope
from src.embedder import Embedder
from src.providers import reset_secret_store
from src.rag_pipeline import CHAT_MODEL_NOT_IN_USE
from src.state import SECRETS, DatabaseState

API = "/api/v1"
SAVED = "-".join(["gsk", "made", "up", "1234"])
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
        "RAG_STORAGE": "database",
        "RAG_EMBEDDER__ENGINE": "onnx",
        "RAG_INGESTION__MAX_CHUNKS": "5",
        "RAG_SECRET_KEY": "0" * 43 + "=",
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "read-only"),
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
    a.put(f"{API}/models/online/groq/key", json={"api_key": SAVED})
    assert a.post(f"{API}/models/select", json={"provider": "groq", "model": "llama"}).status_code == 200
    a.patch(f"{API}/config/runtime/live", json={"retrieval_rrf_k": 42})

    for client in (b, start()):
        assert client.get(f"{API}/status").json()["rrf_k"] == 42
        assert client.app.state.pipeline.llm.name == "groq"
        assert client.app.state.pipeline.llm._api_key == SAVED

    a.put(f"{API}/models/online/groq/key", json={"api_key": "gsk-rotated-9999"})
    b.get(f"{API}/status")
    assert b.app.state.pipeline.llm._api_key == "gsk-rotated-9999"


@needs_models
def test_an_instance_that_starts_without_the_keys_says_so_and_takes_them_later(start, monkeypatch):
    """It went on without a chat model for as long as it ran, and told everyone that none was set up."""
    a = start()
    _ingest(a, PENGUINS)
    a.put(f"{API}/models/online/groq/key", json={"api_key": SAVED})
    assert a.post(f"{API}/models/select", json={"provider": "groq", "model": "llama"}).status_code == 200

    read = DatabaseState.read

    def away(state):
        if state.key == SECRETS:
            raise OperationalError("SELECT value FROM app_state", {}, Exception("the server closed the connection"))
        return read(state)

    with monkeypatch.context() as patch:
        patch.setattr(DatabaseState, "read", away)
        reset_secret_store()
        b = start()
        told = b.get(f"{API}/models/active").json()
        assert told["provider"] == "ollama"
        assert told["problem"].startswith("The model saved here, llama from Groq, is not in use. The saved API keys")
        asked = b.post(f"{API}/ask", json={"query": "Where do penguins live?"})
        assert (asked.status_code, asked.json()["message"]) == (503, CHAT_MODEL_NOT_IN_USE)
        reasons = {left["step"]: left["reason"] for left in b.get(f"{API}/study/setup").json()["left_out"]}
        assert reasons["answer"] == "chat_model_not_in_use"
        assert _top(b, "penguins") == PENGUINS  # what needs no key works

    told = b.get(f"{API}/models/active").json()
    assert (told["provider"], told["model"], told["problem"]) == ("groq", "llama", None)
    assert b.app.state.pipeline.llm._api_key == SAVED


@pytest.fixture
def embedded(monkeypatch) -> List[List[str]]:
    """The passages that were embedded, call by call."""
    encode, calls = Embedder.encode, []

    def noted(self, texts, *args, **how):
        if how.get("input_type") == "passage":
            calls.append(list(texts))
        return encode(self, texts, *args, **how)

    monkeypatch.setattr(Embedder, "encode", noted)
    return calls


def _add_as_the_release_before(monkeypatch, client, *texts):
    """Passages that do not say which model made their vectors."""
    with monkeypatch.context() as patch:
        patch.setattr(rag_pipeline, "EMBEDDED_BY", "_nothing_that_is_read")
        assert _ingest(client, *texts, reset=False).status_code == 200


@needs_models
@pytest.mark.parametrize("sealed", ["false", "true"])
def test_only_the_first_start_finds_out_which_model_made_the_stored_vectors(start, monkeypatch, embedded, sealed):
    """Every start embedded up to eight passages again, a quarter of its processor time."""
    monkeypatch.setenv("RAG_DATABASE__ENCRYPT_PASSAGES", sealed)
    reset_settings_cache()
    _add_as_the_release_before(monkeypatch, start(), PENGUINS, CAMELS)
    embedded.clear()
    assert _top(start(), "penguins") == PENGUINS
    assert [sorted(call) for call in embedded] == [sorted([PENGUINS, CAMELS])]
    embedded.clear()
    again = start()
    assert _top(again, "camels") == CAMELS and embedded == []
    assert not any(doc["words_only"] for doc in again.get(f"{API}/documents").json()["documents"])

    # One that the release before adds later is not taken for tried.
    _add_as_the_release_before(monkeypatch, again, "Otters float on their backs.")
    embedded.clear()
    start()
    assert len(embedded) == 1
    start()
    assert len(embedded) == 1


@needs_models
def test_vectors_of_another_model_are_found_out_at_every_start(start, monkeypatch, embedded):
    _add_as_the_release_before(monkeypatch, start(), PENGUINS, CAMELS)
    with session_scope() as db:
        row = db.scalars(select(Chunk).order_by(Chunk.position)).first()
        row.embedding = (-np.frombuffer(row.embedding, dtype=np.float32)).tobytes()
    for _ in range(2):
        embedded.clear()
        listed = start().get(f"{API}/documents").json()["documents"]
        assert sorted(doc["words_only"] for doc in listed) == [False, True] and embedded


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
    env = {k: v for k, v in os.environ.items() if k != "RAG_AUTH__REQUIRED"}  # let the hosted default apply
    env["RAG_AUTH__JWT_SECRET"] = "x" * 40
    subprocess.run([sys.executable, "-c", code], check=True, cwd=PROJECT_ROOT, env=env)


@needs_models
def test_the_hosted_start_is_not_searched_for_garbage(hosted_env):
    """That took a seventh of its time. Afterwards the server collects as any other, and a library it no longer serves goes."""
    code = (
        "import gc, weakref\n"
        "from fastapi.testclient import TestClient; from src.api.hosted import app\n"
        "assert not gc.isenabled()\n"
        "with TestClient(app):\n"
        "    assert gc.isenabled()\n"
        "    pipeline = app.state.pipeline\n"
        "    pipeline.ingest_documents(['Penguins live in Antarctica.'])\n"
        "    before = weakref.ref(pipeline._library)\n"
        "    pipeline.ingest_documents(['Camels live in deserts.'])\n"
        "    assert before() is None\n"
    )
    subprocess.run([sys.executable, "-c", code], check=True, cwd=PROJECT_ROOT, env={**os.environ, "RAG_AUTH__JWT_SECRET": "x" * 40})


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
    env = {k: v for k, v in os.environ.items() if k != "RAG_AUTH__RESET_MAIL_BEFORE_RESPONSE"}
    subprocess.run([sys.executable, "-c", code], check=True, cwd=PROJECT_ROOT, env=env)


def test_the_hosted_defaults_leave_what_was_set_under_an_old_name():
    """Written beside it under the new name, a default would win over it."""
    code = (
        "import src.api.app as real\n"
        "real.create_app = lambda: None  # the settings are what is checked here\n"
        "import src.api.hosted\n"
        "from src.config import Settings\n"
        "s = Settings()\n"
        "print(s.storage, s.ingestion.max_chunks, s.ingestion.max_chunks_per_user, s.logging.format)"
    )
    env = {k: v for k, v in os.environ.items() if not k.startswith(("RAG_", "VFR_"))}
    env |= {"VFR_AUTH__JWT_SECRET": "x" * 40, "VFR_INGESTION__MAX_CHUNKS": "7", "VFR_LOGGING__FORMAT": "text"}
    done = subprocess.run([sys.executable, "-c", code], check=True, cwd=PROJECT_ROOT, env=env, capture_output=True, text=True)
    assert done.stdout.split() == ["database", "7", "1000", "text"]


def test_database_keys_need_an_explicit_encryption_key(hosted_env, monkeypatch):
    from src.providers import SecretStore

    monkeypatch.delenv("RAG_SECRET_KEY")
    with pytest.raises(RuntimeError, match="RAG_SECRET_KEY"):
        SecretStore()


@needs_models
def test_choosing_a_model_without_an_encryption_key_says_what_is_missing(start, monkeypatch):
    """The page shows the message, so whoever runs the server reads there what to set and where."""
    monkeypatch.delenv("RAG_SECRET_KEY")
    client = start()
    for answer in (
        client.get(f"{API}/models/providers"),
        client.put(f"{API}/models/online/groq/key", json={"api_key": SAVED}),
        client.post(f"{API}/models/select", json={"provider": "groq", "model": "llama"}),
        client.patch(f"{API}/config/runtime/live", json={"chat": {"provider": "groq", "model": "llama"}}),
    ):
        assert (answer.status_code, answer.json()["code"]) == (503, "service_unavailable"), answer.text
        assert answer.json()["message"].startswith("RAG_SECRET_KEY is not set on this server")
    assert client.get(f"{API}/config/runtime").json()["live"]["chat"]["provider"] == "ollama"  # nothing was saved


def test_onnx_runtime_reports_nothing_to_microsoft(tmp_path):
    """Left alone, it makes a lasting identifier of the machine as it loads, and sends it with a description of the
    machine some seconds later. The identifier shows whether that is on. ChromaDB loads the library on its own."""
    code = "import src, os, sys; assert 'onnxruntime' not in sys.modules; import onnxruntime; print(os.environ['ORT_DISABLE_TELEMETRY'])"
    env = {name: value for name, value in os.environ.items() if name not in ("ORT_DISABLE_TELEMETRY", "XDG_CACHE_HOME")}
    done = subprocess.run(
        [sys.executable, "-c", code], check=True, cwd=PROJECT_ROOT, env={**env, "HOME": str(tmp_path)}, capture_output=True, text=True,
    )
    assert done.stdout.split() == ["1"]
    assert [p for p in tmp_path.rglob("*") if "Microsoft" in p.parts] == []


@pytest.mark.parametrize("has_the_call", [True, False], ids=["with the call", "a version without it"])
def test_the_reports_are_off_before_a_model_is_loaded(tmp_path, monkeypatch, has_the_call):
    from src.onnx_models import OnnxSentenceModel

    done = []
    library = types.ModuleType("onnxruntime")
    library.InferenceSession = lambda *_, **__: done.append("session") or MagicMock()
    if has_the_call:
        library.disable_telemetry_events = lambda: done.append("off")
    monkeypatch.setitem(sys.modules, "onnxruntime", library)
    monkeypatch.setattr("tokenizers.Tokenizer", MagicMock())
    (tmp_path / "model.onnx").touch()

    OnnxSentenceModel(tmp_path)
    assert done == (["off", "session"] if has_the_call else ["session"])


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
