"""What goes wrong is said: to the person, in the answer they get, or to whoever
runs the server, in its log. Nothing passes for done, or for empty, that is not.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, Iterator, List, Tuple

import numpy as np
import pytest
import requests
from fastapi.testclient import TestClient
from pypdf import PageObject, PdfWriter
from sqlalchemy.exc import OperationalError

import src.api.sync as sync
import src.providers.ollama as ollama
import src.providers.online_base as online_base
import src.providers.secrets as secrets_module
from src.api.app import create_app
from src.api.dependencies import get_index_manager, get_pipeline, get_runtime_config
from src.api.errors import UNEXPECTED
from src.api.routes import ingest
from src.config import Settings, reset_settings_cache
from src.db.session import reset_engine
from src.indexing import IndexManager, IndexProfile, IndexRegistry
from src.jobs import index_jobs
from src.jobs.base import Job, JobContext
from src.loaders.base import unread_pages
from src.loaders.sqlite_loader import SQLiteLoader
from src.providers import ChatModelConfig, ProviderUnavailableError, SecretStore, SecretsUnreadable
from src.providers.ollama import OllamaProvider
from src.providers.openai_compat import OpenAIProvider
from src.rag_pipeline import NO_TEXT, UNREAD_CHARACTERS, RAGPipeline
from src.runtime_config import RuntimeConfigStore

API = "/api/v1"
MADE_UP = "-".join(["made", "up", "word"])
PASSAGE = "Penguins eat fish, krill and squid."
QUESTION = "What do penguins eat?"
AWAY = OperationalError("SELECT value FROM app_state", {}, Exception("the server closed the connection"))


def _raises(error: Exception):
    def fails(*args, **kwargs):
        raise error
    return fails


@pytest.fixture(scope="module")
def library(tmp_path_factory) -> RAGPipeline:
    pipeline = RAGPipeline(index_dir=str(tmp_path_factory.mktemp("told")), settings=Settings(), enable_cache=False)
    pipeline.ingest_documents([PASSAGE])
    return pipeline


@pytest.fixture
def client(library, tmp_path, monkeypatch) -> Iterator[TestClient]:
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/accounts.db")
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(tmp_path))
    reset_settings_cache()
    reset_engine()
    app = create_app(init_pipeline=False)
    app.dependency_overrides[get_pipeline] = lambda: library
    try:
        with TestClient(app) as c:
            yield c
    finally:
        reset_engine()
        reset_settings_cache()


# --------------------------------------------------------------------------- #
# Adding files
# --------------------------------------------------------------------------- #


def _add(client: TestClient, *files: Tuple[str, bytes]) -> Dict[str, Any]:
    r = client.post(f"{API}/ingest/files", files=[("files", f) for f in files], data={"reset": "false"})
    assert r.status_code == 200, r.text
    return r.json()


def _pdf(path: Path, pages: int) -> bytes:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=72, height=72)
    with open(path, "wb") as out:
        writer.write(out)
    return path.read_bytes()


def test_a_file_that_holds_no_text_is_not_said_to_be_added(client, tmp_path):
    """A scan came back as added, and the page said "No new text was found", as of a file that was there already."""
    told = _add(client, ("Scan.pdf", _pdf(tmp_path / "scan.pdf", 2)), ("Otters.txt", b"Otters hold hands."), ("Blank.txt", b" \n"))
    assert (told["successes"], told["chunks"], told["incomplete"]) == (["Otters.txt"], 1, [])
    assert told["failures"] == [{"path": "Scan.pdf", "reason": NO_TEXT}, {"path": "Blank.txt", "reason": NO_TEXT}]


def test_pages_that_could_not_be_read_are_named(read_here, client, tmp_path, monkeypatch):
    texts = iter(["Seals bark.", ValueError("bad font"), "Walruses whistle."] * 2)

    def extract(page, **how):
        text = next(texts)
        if isinstance(text, Exception):
            raise text
        return text

    monkeypatch.setattr(PageObject, "extract_text", extract)
    told = _add(client, ("Sounds.pdf", _pdf(tmp_path / "sounds.pdf", 3)))
    assert (told["successes"], told["failures"]) == (["Sounds.pdf"], [])
    assert told["incomplete"] == [{"path": "Sounds.pdf", "reason": "Page 2 of 3 could not be read, so it is missing."}]


def test_characters_that_could_not_be_read_are_told(client):
    told = _add(client, ("Desserts.txt", "Crème brûlée is a dessert.".encode("latin-1")))
    assert (told["successes"], told["chunks"]) == (["Desserts.txt"], 1)
    assert told["incomplete"] == [{"path": "Desserts.txt", "reason": UNREAD_CHARACTERS}]


def test_a_picture_that_could_not_be_read_says_what_is_missing_on_the_server(read_here, client, tmp_path, monkeypatch):
    from PIL import Image

    monkeypatch.setattr("src.loaders.image_ocr_loader.shutil.which", lambda name: "/usr/bin/tesseract")
    monkeypatch.setattr("pytesseract.image_to_string", _raises(RuntimeError("no such language")))
    Image.new("RGB", (10, 10)).save(tmp_path / "sign.png")
    [failure] = _add(client, ("Sign.png", (tmp_path / "sign.png").read_bytes()))["failures"]
    assert failure["path"] == "Sign.png"
    assert failure["reason"].startswith("It could not be read. The server's text recognition (Tesseract) failed with the language setting 'eng'")


def test_the_rows_left_out_of_a_table_are_told(tmp_path, monkeypatch, read_here):
    import sqlite3

    monkeypatch.setattr(SQLiteLoader, "MAX_ROWS_PER_TABLE", 2)
    path = tmp_path / "birds.db"
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE auks (name TEXT)")
        db.execute("CREATE TABLE gulls (name TEXT)")
        db.executemany("INSERT INTO auks VALUES (?)", [("puffin",), ("razorbill",), ("guillemot",)])
        db.executemany("INSERT INTO gulls VALUES (?)", [("herring",), ("ivory",)])
    db.close()
    document = SQLiteLoader().load(path)
    assert document.problem == "Only the first 2 rows were read of: auks."
    assert [page.metadata["row_count"] for page in document.pages] == [2, 2]


def test_unread_pages_in_words():
    assert unread_pages([], 3) is None
    assert unread_pages([1], 1) == "It could not be read."
    assert unread_pages([1, 2], 2) == "None of its 2 pages could be read."
    assert unread_pages([2, 5], 9) == "Pages 2, 5 of 9 could not be read, so they are missing."
    assert unread_pages(list(range(1, 14)), 20).startswith("Pages 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 and 3 more of 20 ")


def test_a_blank_text_is_not_said_to_be_added(client):
    r = client.post(f"{API}/ingest/text", json={"documents": ["Terns fly far.", "  "], "reset": False}).json()
    assert (r["successes"], r["failures"]) == (["text:0"], [{"path": "text:1", "reason": "It holds no text."}])


def test_files_left_behind_on_the_server_are_logged(tmp_path, monkeypatch, caplog):
    folder = tmp_path / "rag_upload_1"
    folder.mkdir()
    monkeypatch.setattr(ingest.shutil, "rmtree", lambda *args, **kwargs: None)
    ingest.remove_uploaded(folder)
    assert f"Could not fully remove {folder}" in caplog.text


# --------------------------------------------------------------------------- #
# A streamed answer
# --------------------------------------------------------------------------- #


def _stream(client: TestClient) -> List[Tuple[str, Dict[str, Any]]]:
    r = client.post(f"{API}/ask", json={"query": QUESTION, "stream": True})
    assert r.status_code == 200
    events = [block.split("\n") for block in r.text.strip().split("\n\n")]
    return [(name.removeprefix("event: "), json.loads(data.removeprefix("data: "))) for name, data in events]


def test_a_search_that_fails_ends_the_stream_with_an_error(client, library, monkeypatch, caplog):
    """The connection was cut, and the page could only say that it was."""
    monkeypatch.setattr(library, "search", _raises(RuntimeError(f"cannot search for {QUESTION}")))
    events = _stream(client)
    assert [name for name, _ in events] == ["error", "done"]
    assert events[0][1]["message"] == UNEXPECTED
    [record] = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert events[0][1]["request_id"] in record.getMessage() and "RuntimeError" in record.getMessage()
    assert "generate" in record.getMessage()  # where it came from
    assert QUESTION not in caplog.text


@pytest.mark.parametrize("error, told, logged", [
    (ProviderUnavailableError("Ollama not reachable.", provider="ollama"), "Ollama not reachable.",
     "ollama failed while answering (ProviderUnavailableError, HTTP None)"),
    (KeyError(QUESTION), UNEXPECTED, "a streamed answer failed (KeyError)"),
])
def test_a_model_that_fails_while_it_streams_is_logged(client, library, monkeypatch, caplog, error, told, logged):
    monkeypatch.setattr(library, "llm", SimpleNamespace(name="ollama", model="m", stream_generate=_raises(error)))
    events = _stream(client)
    assert [name for name, _ in events] == ["sources", "error", "done"]
    assert events[1][1]["message"] == told
    assert logged in caplog.text and QUESTION not in caplog.text


# --------------------------------------------------------------------------- #
# Chat models
# --------------------------------------------------------------------------- #


class _Reply:
    status_code = 200

    def __init__(self, *lines: Any, body: Any = None):
        self.lines, self.body = lines, body

    def raise_for_status(self) -> None:
        pass

    def json(self) -> Any:
        return self.body

    def iter_lines(self) -> Iterator[bytes]:
        for line in self.lines:
            if isinstance(line, Exception):
                raise line
            yield line


def _wire(monkeypatch, module, reply: Any) -> None:
    answer = _raises(reply) if isinstance(reply, Exception) else lambda *args, **kwargs: reply
    monkeypatch.setattr(module, "requests", SimpleNamespace(exceptions=requests.exceptions, get=answer, post=answer, request=answer))


@pytest.mark.parametrize("end", [[], [requests.exceptions.ChunkedEncodingError("cut")]], ids=["just-ends", "breaks"])
def test_a_download_that_is_cut_off_is_not_said_to_be_done(client, monkeypatch, end):
    _wire(monkeypatch, ollama, _Reply(b'{"status":"downloading","total":100,"completed":50}', *end))
    text = client.post(f"{API}/models/offline/install", json={"name": "tinyllama"}).text
    assert "event: done" not in text
    assert "The download of tinyllama stopped before it was complete." in text


def test_an_unexpected_error_in_a_download_is_logged(client, monkeypatch, caplog):
    monkeypatch.setattr(OllamaProvider, "install_model", _raises(KeyError("/srv/secret/place")))
    text = client.post(f"{API}/models/offline/install", json={"name": "tinyllama"}).text
    assert UNEXPECTED in text and "/srv/secret/place" not in text
    assert "install failed for tinyllama" in caplog.text


def test_a_list_of_models_that_is_not_the_providers_own_says_so(monkeypatch):
    provider = OpenAIProvider(ChatModelConfig(provider="openai", model="m"), api_key="k" * 20)
    _wire(monkeypatch, online_base, requests.exceptions.ConnectionError(f"refused, key {'k' * 20}"))
    assert provider.list_models() == list(OpenAIProvider.STATIC_MODELS)
    assert "the current one could not be fetched. OpenAI unreachable" in (provider.list_problem or "")
    assert "k" * 20 not in (provider.list_problem or "")

    _wire(monkeypatch, online_base, _Reply(body={"hello": "world"}))
    assert provider.list_models() == [] and "Is the base URL right?" in (provider.list_problem or "")
    assert "Is the base URL right?" in provider.validate_connection().message

    _wire(monkeypatch, online_base, _Reply(body={"data": [{"id": "gpt-4o"}]}))
    assert [m.id for m in provider.list_models()] == ["gpt-4o"] and provider.list_problem is None


def test_a_catalog_that_does_not_know_what_is_installed_says_so(client, monkeypatch):
    _wire(monkeypatch, ollama, requests.exceptions.ConnectionError("refused"))
    told = client.get(f"{API}/models/offline/catalog").json()
    assert told["models"] and told["problem"].startswith("Which of these are installed is not known.")
    _wire(monkeypatch, ollama, _Reply(body={"models": []}))
    assert client.get(f"{API}/models/offline/catalog").json()["problem"] is None


# --------------------------------------------------------------------------- #
# Saved keys and settings
# --------------------------------------------------------------------------- #


@pytest.fixture
def keys(tmp_path, monkeypatch) -> SecretStore:
    store = SecretStore(path=tmp_path / "secrets.json", key_path=tmp_path / "secret.key")
    monkeypatch.setattr(secrets_module, "_STORE", store)
    return store


def test_keys_that_cannot_be_read_are_not_written_over(keys, monkeypatch):
    """Read as none at all, the next key to be saved was written in the place of all the others."""
    keys.set_secret("openai", "sk-openai-1")
    monkeypatch.setattr(keys._state, "shared", True, raising=False)  # as in the database: read again each time
    before = keys.path.read_text()
    with monkeypatch.context() as patch:
        patch.setattr(keys._state, "read", _raises(AWAY))
        for asked in (lambda: keys.set_secret("groq", "gsk-1"), lambda: keys.get_secret("openai"), keys.describe):
            with pytest.raises(SecretsUnreadable, match="could not be read just now"):
                asked()
    assert keys.path.read_text() == before
    assert keys.get_secret("openai") == "sk-openai-1"


def test_a_file_of_keys_that_cannot_be_read_is_told_and_kept(tmp_path, client, library, monkeypatch):
    """Whoever only uses a local model goes on with it. What needs a saved key says why it cannot be done."""
    path = tmp_path / "var" / "secrets.json"
    path.parent.mkdir(exist_ok=True)
    path.write_text("{cut short")
    monkeypatch.setattr(secrets_module, "_STORE", None)
    runtime = RuntimeConfigStore(Settings(), path=tmp_path / "runtime.json")
    client.app.dependency_overrides[get_runtime_config] = lambda: runtime
    monkeypatch.setattr(library, "set_chat_provider", lambda chat: None)
    _wire(monkeypatch, ollama, _Reply(body={"models": [{"name": "phi3:mini"}]}))

    def select(provider: str, model: str) -> Any:
        return client.post(f"{API}/models/select", json={"provider": provider, "model": model})

    told = client.get(f"{API}/models/providers")
    assert told.status_code == 200 and "secrets.json, cannot be read" in told.json()["problem"]
    assert {"ollama", "openai"} <= {p["name"] for p in told.json()["providers"]}
    assert not any(p["key_configured"] or p["key_unreadable"] for p in told.json()["providers"])
    assert [m["id"] for m in client.get(f"{API}/models/offline/installed").json()["models"]] == ["phi3:mini"]
    assert client.get(f"{API}/models/offline/catalog").json()["problem"] is None
    assert select("ollama", "phi3:mini").status_code == 200

    for answer in (client.get(f"{API}/models/online/openai/key"), client.get(f"{API}/models/online/openai"),
                   client.put(f"{API}/models/online/openai/key", json={"api_key": MADE_UP}),
                   client.delete(f"{API}/models/online/openai/key"), select("openai", "gpt-4o")):
        assert answer.status_code == 503
        assert "secrets.json, cannot be read" in answer.json()["message"]
    assert path.read_text() == "{cut short"
    assert runtime.live.chat.provider == "ollama"

    path.unlink()  # moved away: nobody has to start the server again
    assert client.get(f"{API}/models/providers").json()["problem"] is None


def test_a_key_that_does_not_open_is_told_and_kept(keys, client, tmp_path, monkeypatch):
    keys.set_secret("openai", "sk-openai-1")
    saved = json.loads(keys.path.read_text())["secrets"]["openai"]
    other = SecretStore(path=keys.path, key_path=tmp_path / "another.key")
    monkeypatch.setattr(secrets_module, "_STORE", other)

    told = {p["name"]: p for p in client.get(f"{API}/models/providers").json()["providers"]}
    assert (told["openai"]["key_configured"], told["openai"]["key_unreadable"]) == (False, True)
    assert told["groq"]["key_unreadable"] is False
    assert client.get(f"{API}/models/online/openai/key").json()["unreadable"] is True

    other.set_secret("groq", "gsk-groq-1")
    assert json.loads(keys.path.read_text())["secrets"]["openai"] == saved
    assert SecretStore(path=keys.path, key_path=tmp_path / "secret.key").get_secret("openai") == "sk-openai-1"
    other.set_secret("openai", "sk-openai-2")
    assert other.get_secret("openai") == "sk-openai-2" and "unreadable" not in other.describe()["openai"]


def test_saved_settings_that_are_not_in_use_are_told(client, tmp_path):
    path = tmp_path / "runtime.json"

    def told(saved: str) -> Any:
        path.write_text(saved)
        runtime = RuntimeConfigStore(Settings(), path=path)
        client.app.dependency_overrides[get_runtime_config] = lambda: runtime
        problem = client.get(f"{API}/config/runtime").json()["problem"]
        runtime.update_live({"retrieval_rrf_k": 61})
        assert client.get(f"{API}/config/runtime").json()["problem"] is None  # written over
        return problem

    assert told(json.dumps({"version": 1, "live": {"retrieval_rrf_k": 42}})) is None
    assert "could not be read" in told("{cut short")
    assert "retrieval_rrf_k must be a whole number" in told(json.dumps({"version": 1, "live": {"retrieval_rrf_k": "abc"}}))


class _Pipeline:
    corpus_version = 0

    def __init__(self) -> None:
        self.llm = SimpleNamespace(config=None)

    def set_chat_provider(self, chat: ChatModelConfig) -> None:
        self.llm = SimpleNamespace(config=chat)

    def apply_live_settings(self, live: Any) -> None:
        self.live = live


@pytest.mark.parametrize("part", ["settings", "keys"])
def test_an_instance_that_could_not_read_a_change_tries_again(tmp_path, monkeypatch, part):
    """It went on with its old settings, for good: the change counted as seen."""
    versions = {"runtime_config": 1}
    monkeypatch.setattr(sync, "versions", lambda: dict(versions))
    pipeline, runtime = _Pipeline(), RuntimeConfigStore(Settings(), path=tmp_path / "runtime.json")
    instance = sync.InstanceSync(pipeline, runtime, threading.Lock())
    RuntimeConfigStore(Settings(), path=tmp_path / "runtime.json").update_live({"retrieval_rrf_k": 42})  # another instance
    versions["runtime_config"] = 2

    with monkeypatch.context() as patch:
        if part == "settings":
            patch.setattr(runtime._state, "read", _raises(AWAY))
            with pytest.raises(OperationalError):
                instance()
        else:  # only the chat model needs them: everything else goes on, with the new settings
            patch.setattr(pipeline, "set_chat_provider", _raises(SecretsUnreadable("Not just now.")))
            instance()
            assert (pipeline.chat_model_problem, pipeline.live.retrieval_rrf_k) == ("Not just now.", 42)
    assert pipeline.llm.config is None
    instance()
    assert pipeline.live.retrieval_rrf_k == 42 and pipeline.chat_model_problem is None
    assert pipeline.llm.config == runtime.live.chat


def test_why_a_model_is_not_in_use_quotes_only_what_is_written_for_people(tmp_path):
    pipeline, runtime = _Pipeline(), RuntimeConfigStore(Settings(), path=tmp_path / "runtime.json")
    pipeline.set_chat_provider = _raises(KeyError("/srv/secret/place"))  # type: ignore[method-assign]
    sync.apply_runtime_config(pipeline, runtime)
    assert pipeline.chat_model_problem == "The server's log says why (KeyError)."


def test_the_model_that_answers_is_named_and_not_the_one_that_was_saved(client, library, tmp_path, monkeypatch):
    """With keys that could not be read at the start, the saved provider was named beside the local model."""
    path = tmp_path / "var" / "secrets.json"
    path.parent.mkdir(exist_ok=True)
    monkeypatch.setattr(secrets_module, "_STORE", None)
    monkeypatch.setattr(library, "chat_model_problem", None)
    runtime, local = RuntimeConfigStore(Settings(), path=tmp_path / "runtime.json"), library.llm.config
    client.app.dependency_overrides[get_runtime_config] = lambda: runtime

    def active() -> Tuple[Any, ...]:
        told = client.get(f"{API}/models/active").json()
        return told["provider"], told["model"], told["location"], told["base_url"], told["problem"]

    try:
        assert active() == ("ollama", local.model, "offline", local.base_url, None)
        runtime.update_live({"chat": {"provider": "groq", "model": "llama"}})
        path.write_text("{cut short")
        monkeypatch.setattr(secrets_module, "_STORE", None)
        sync.apply_runtime_config(library, runtime)  # as the server does when it starts
        *answers, problem = active()
        assert answers == ["ollama", local.model, "offline", local.base_url]
        assert problem.startswith("The model saved here, llama from Groq, is not in use. The file with the saved API keys")

        path.unlink()
        r = client.post(f"{API}/models/select", json={"provider": "groq", "model": "llama"})
        assert r.status_code == 200 and active() == ("groq", "llama", "online", None, None)
    finally:
        library.set_chat_provider(local)


@pytest.mark.parametrize("choose", [
    lambda client: client.post(f"{API}/models/select", json={"provider": "ollama", "model": "phi3:mini"}),
    lambda client: client.patch(f"{API}/config/runtime/live", json={"chat": {"model": "phi3:mini"}}),
], ids=["select", "settings"])
def test_a_model_that_could_not_be_taken_is_not_said_to_be_in_use(client, library, tmp_path, monkeypatch, choose):
    runtime = RuntimeConfigStore(Settings(), path=tmp_path / "runtime.json")
    client.app.dependency_overrides[get_runtime_config] = lambda: runtime
    monkeypatch.setattr(library, "set_chat_provider", _raises(SecretsUnreadable("The saved API keys could not be read.")))
    answer = choose(client)
    assert (answer.status_code, answer.json()["message"]) == (503, "The saved API keys could not be read.")


# --------------------------------------------------------------------------- #
# Indexes and the cache
# --------------------------------------------------------------------------- #


def test_a_list_of_indexes_that_could_not_be_read_does_not_pass_for_an_empty_one(client, tmp_path):
    path = tmp_path / "registry.json"

    def told(saved: str) -> Any:
        path.write_text(saved)
        manager = IndexManager(registry=IndexRegistry(path=path), indices_root=tmp_path / "named")
        client.app.dependency_overrides[get_index_manager] = lambda: manager
        return client.get(f"{API}/indexes").json()

    good = IndexProfile(name="good", backend="faiss", index_type="flat", embedding_model="m").to_dict()
    assert told(json.dumps({"version": 1, "profiles": {"good": good}}))["problem"] is None
    for saved in ("{cut short", json.dumps({"version": 99, "profiles": {}})):
        assert (told(saved)["indexes"], "could not be read" in told(saved)["problem"]) == ([], True)
    some = told(json.dumps({"version": 1, "profiles": {"good": good, "broken": 5}}))
    assert [i["name"] for i in some["indexes"]] == ["good"] and "missing here: broken." in some["problem"]


def _index(name: str) -> IndexProfile:
    return IndexProfile(name=name, backend="faiss", index_type="flat", embedding_model="m")


@pytest.mark.parametrize("saved", [
    "{cut short",
    json.dumps({"version": 99, "profiles": {"old": {}}}),
    json.dumps({"version": 1, "profiles": {"kept": _index("kept").to_dict(), "broken": 5}}),
], ids=["unreadable", "other-version", "one-entry"])
def test_a_list_of_indexes_that_could_not_be_read_is_kept_when_a_new_one_is_written(tmp_path, caplog, saved):
    path = tmp_path / "registry.json"
    path.write_text(saved)
    registry = IndexRegistry(path=path)
    before = registry.problem
    registry.register(_index("new"))
    [aside] = [p for p in tmp_path.iterdir() if p != path]
    assert re.fullmatch(r"registry\.unreadable-\d{8}T\d{6}Z\.json", aside.name) and aside.read_text() == saved
    assert registry.problem == f"{before} The list that could not be read is kept on the server as {aside.name}."
    assert f"was moved to {aside}" in caplog.text

    registry.register(_index("newer"))  # once is enough
    assert [p for p in tmp_path.iterdir() if p != path] == [aside]
    again = IndexRegistry(path=path)
    assert again.problem is None and {"new", "newer"} <= set(again.names())


def test_lists_set_aside_in_the_same_second_are_all_kept(tmp_path, monkeypatch):
    monkeypatch.setattr("src.indexing.registry.time.strftime", lambda *args: "20261224T150000Z")
    path = tmp_path / "registry.json"
    for saved in ("{one", "{two", "{three"):
        path.write_text(saved)
        IndexRegistry(path=path).register(_index("new"))
    assert sorted(p.read_text() for p in tmp_path.glob("registry.unreadable-*")) == ["{one", "{three", "{two"]


def test_a_list_stays_in_its_place_when_the_new_one_cannot_be_written(tmp_path, monkeypatch):
    path = tmp_path / "registry.json"
    path.write_text("{cut short")
    registry = IndexRegistry(path=path)
    replace = os.replace

    def full(source, target):
        if str(source).endswith(".tmp"):
            raise OSError("No space left on device")
        replace(source, target)

    with monkeypatch.context() as patch:
        patch.setattr(os, "replace", full)
        with pytest.raises(OSError):
            registry.register(_index("new"))
    assert path.read_text() == "{cut short" and registry.names() == []
    assert "kept on the server" not in (registry.problem or "")
    registry.register(_index("new"))
    assert "kept on the server" in (registry.problem or "")


@pytest.fixture
def indexed(library, tmp_path, monkeypatch) -> Iterator[Any]:
    """The library with a file of its own, and that file's text in a stored index and in an export of it."""
    manager = IndexManager(
        registry=IndexRegistry(path=tmp_path / "registry.json"), indices_root=tmp_path / "named", exports_root=tmp_path / "exports",
    )
    kept = "Lobsters taste with their feet."
    library.ingest_documents([PASSAGE, kept], reset=True)
    texts, ids, metadatas = library.iter_chunk_records()
    manager.create_index(_index("all"), texts, library.get_corpus_embeddings(ids), metadatas, ids)
    manager.export_index("all", tmp_path / "exports")
    monkeypatch.setattr(library, "index_manager", manager)
    [doc_id] = [meta["document_id"] for text, meta in zip(texts, metadatas) if text == kept]
    yield SimpleNamespace(manager=manager, delete=f"{API}/documents/{doc_id}")
    library.index_manager = None
    library.ingest_documents([PASSAGE], reset=True)


def test_a_deleted_file_whose_text_is_all_gone_says_nothing_more(client, indexed):
    assert client.delete(indexed.delete).json()["not_cleaned"] == 0
    assert list(indexed.manager.indices_root.iterdir()) == list(indexed.manager.exports_root.iterdir()) == []


def test_text_left_in_a_stored_index_is_told_to_whoever_deleted_it(client, indexed, monkeypatch, caplog):
    unlink = Path.unlink

    def held_open(path, *args, **kwargs):
        if path.suffix == ".zip":
            raise PermissionError("in use")
        unlink(path, *args, **kwargs)

    with monkeypatch.context() as patch:  # as when another program has the files open
        patch.setattr(shutil, "rmtree", lambda *args, **kwargs: None)
        patch.setattr(Path, "unlink", held_open)
        told = client.delete(indexed.delete).json()
    assert (told["deleted"], told["chunks_removed"], told["not_cleaned"]) == (True, 1, 2)
    assert f"Could not fully remove {indexed.manager.indices_root / 'all'}" in caplog.text
    assert "Could not remove index export" in caplog.text


def test_text_that_went_at_the_second_try_is_not_said_to_be_left(client, indexed, monkeypatch):
    rmtree, tries = shutil.rmtree, []

    def busy_once(folder, *args, **kwargs):
        if Path(folder).name == "all" and not tries:
            tries.append(folder)
            return
        rmtree(folder, *args, **kwargs)

    monkeypatch.setattr(shutil, "rmtree", busy_once)
    assert client.delete(indexed.delete).json()["not_cleaned"] == 0 and len(tries) == 1


def test_deleting_everything_tells_what_is_left_too(client, indexed, monkeypatch):
    monkeypatch.setattr(shutil, "rmtree", lambda *args, **kwargs: None)
    told = client.delete(f"{API}/index?confirm=true").json()
    assert (told["cleared"], told["not_cleaned"]) == (True, 1)


def _in_use(monkeypatch) -> None:
    """Another program has the files of the stored index open, which keeps its folder from being removed."""
    rmtree = shutil.rmtree
    monkeypatch.setattr(shutil, "rmtree", lambda path, *a, **k: None if Path(path).name == "all" else rmtree(path, *a, **k))


@pytest.mark.parametrize("in_use", [False, True])
def test_a_deleted_index_whose_files_are_left_says_so(client, indexed, monkeypatch, in_use):
    client.app.dependency_overrides[get_index_manager] = lambda: indexed.manager
    if in_use:
        _in_use(monkeypatch)
    told = client.delete(f"{API}/indexes/all").json()
    assert (told["action"], told["not_cleaned"]) == ("deleted", int(in_use))
    assert indexed.manager.index_dir("all").exists() is in_use and indexed.manager.registry.names() == []


@pytest.mark.parametrize("in_use", [False, True])
@pytest.mark.parametrize("kind", ["text", "files", "paths"])
def test_replacing_the_library_tells_what_is_left_of_the_old_one(client, indexed, tmp_path, monkeypatch, kind, in_use):
    if in_use:
        _in_use(monkeypatch)
    (tmp_path / "Auks.txt").write_text("Auks fly under water.")
    how: Dict[str, Any] = {
        "text": {"json": {"documents": ["Auks fly under water."], "reset": True}},
        "files": {"files": [("files", ("Auks.txt", b"Auks fly under water."))], "data": {"reset": "true"}},
        "paths": {"json": {"paths": [str(tmp_path / "Auks.txt")], "reset": True}},
    }[kind]
    told = client.post(f"{API}/ingest/{kind}", **how).json()
    assert (told["chunks"], told["not_cleaned"]) == (1, int(in_use))


def test_a_folder_that_stays_at_the_start_is_not_logged_as_removed(tmp_path, monkeypatch, caplog):
    caplog.set_level(logging.INFO)
    manager = IndexManager(registry=IndexRegistry(path=tmp_path / "registry.json"), indices_root=tmp_path / "named")
    left = tmp_path / "named" / f".x.{'0' * 32}.aside"
    left.mkdir()
    with monkeypatch.context() as patch:
        patch.setattr(shutil, "rmtree", lambda *args, **kwargs: None)
        assert manager.remove_condemned_folders() == []
    assert f"Could not fully remove {left}" in caplog.text and "Removed 1 index folders" not in caplog.text
    assert manager.remove_condemned_folders() == ["x"] and "Removed 1 index folders" in caplog.text


def test_an_index_that_could_not_be_measured_says_why(tmp_path, monkeypatch):
    manager = IndexManager(registry=IndexRegistry(path=tmp_path / "registry.json"), indices_root=tmp_path / "named")
    vectors = np.eye(4, dtype=np.float32)

    def build(name: str) -> Dict[str, Any]:
        return index_jobs.build_index_job(
            JobContext(Job("index_build")), manager=manager, texts=list("abcd"), embeddings=vectors, ids=list("abcd"),
            profile=IndexProfile(name=name, backend="faiss", index_type="flat", embedding_model="synthetic"),
        )

    assert "not_measured_because" not in build("fine")
    monkeypatch.setattr(index_jobs, "measure_index", _raises(MemoryError("vectors")))
    assert build("heavy")["not_measured_because"] == "Measuring it failed (MemoryError)."


def test_a_cache_that_was_not_cleared_is_not_said_to_be(client, library, monkeypatch):
    assert client.post(f"{API}/cache/clear").json()["message"] == "Cache cleared"
    monkeypatch.setattr(library.cache, "_backend", SimpleNamespace(clear=_raises(ConnectionError("Redis is away"))))
    answer = client.post(f"{API}/cache/clear")
    assert answer.status_code == 503 and "could not be cleared" in answer.json()["message"]
