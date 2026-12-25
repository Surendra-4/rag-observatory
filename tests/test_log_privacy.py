"""The server's log holds no one's questions, passages or file names.

Whoever runs the server reads its log. With every logger at DEBUG, a person
adds a private file and a broken one, searches, asks, and asks a follow-up,
with every step of it shown and without, while the chat model fails with errors
that repeat the prompt back, as some providers' do. Nothing they typed, nothing
in their file, nothing of its name and no wording of the chat model's may turn up
in the log: it says how much, how many and which id instead. Nor may the address of
someone, a key, or the hash of a password, and an error is logged without its text.
"""

from __future__ import annotations

import ast
import json
import logging
import secrets
import warnings
from pathlib import Path
from typing import Dict, Iterator, List

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, text
from sqlalchemy.exc import DBAPIError, OperationalError

import src.jobs.index_jobs as index_jobs
import src.providers.online_base as online_base
from src.api.app import create_app
from src.api.errors import UNEXPECTED
from src.api.routes import uploads
from src.auth import service
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.session import get_engine, reset_engine, session_scope
from src.faiss_store import FAISSVectorStore
from src.indexing import IndexManager, IndexProfile
from src.indexing.registry import IndexRegistry
from src.jobs import Job, JobContext
from src.loaders.pdf_loader import PDFLoader
from src.logging_setup import configure_logging, where_it_failed, why_not
from src.observability import reset_metrics
from src.providers import ChatModelConfig
from src.providers.openai_compat import OpenAIProvider
from src.providers.secrets import SecretStore
from src.rag_pipeline import RAGPipeline
from src.vector_store import VectorStore

API = "/api/v1"
MINE, NEXT = "-".join(["made", "up", "word"]), "-".join(["another", "made", "up", "word"])
FILE_NAME = "Ann's quince ledger.txt"
BROKEN_FILE = "Ann's zeppelin divorce.pdf"
PASSAGE = "Ann sold forty jars of quince marmalade to the lighthouse keeper on Rottnest."
QUESTION = "How many jars of quince marmalade did Ann sell?"
EARLIER_ANSWER = "Ann sold forty jars to the lighthouse keeper of Rottnest [1]."
FOLLOW_UP = "And what did the zeppelin pilot pay?"
# Every word that is Ann's business, from her file, its name, her questions and the answers she was given.
ANNS_WORDS = ("quince", "marmalade", "lighthouse", "rottnest", "zeppelin", "pilot", "divorce", "ledger", "jars")

Headers = Dict[str, str]


class _EchoingProvider:
    """Stands in for ``requests``: every chat request fails with a 400 whose
    text repeats the messages it was sent."""

    exceptions = online_base.requests.exceptions

    class _Response:
        status_code = 400

        def __init__(self, text: str):
            self.text = text

        def json(self):
            return {"error": {"message": self.text}}

    def request(self, method, url, json=None, **kw):
        said = " | ".join(m["content"] for m in reversed((json or {}).get("messages", [])))
        return self._Response(f"Bad request: {said}")


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/accounts.db")
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(tmp_path))
    # Query expansion as the server builds it: both strategies, through the cache.
    monkeypatch.setenv("RAG_CACHE__BACKEND", "memory")
    monkeypatch.setenv("RAG_QUERY_EXPANSION__ENABLED", "true")
    monkeypatch.setenv("RAG_QUERY_EXPANSION__STRATEGIES", '["multi_query", "hyde"]')
    monkeypatch.setattr(online_base, "requests", _EchoingProvider())
    online_base.forget_what_models_need()
    reset_settings_cache()
    reset_engine()
    reset_metrics()
    app = create_app(init_pipeline=False)
    try:
        with TestClient(app) as c:
            pipeline = RAGPipeline(index_dir=str(tmp_path / "idx"))
            pipeline.llm = OpenAIProvider(ChatModelConfig(provider="openai", model="gpt-test"), api_key=secrets.token_urlsafe(12))
            app.state.pipeline = pipeline
            yield c
    finally:
        online_base.forget_what_models_need()
        reset_engine()
        reset_settings_cache()


def _signup(client: TestClient, email: str) -> Headers:
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": MINE})
    assert r.status_code == 201
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _leaks(log: str) -> list:
    return [word for word in ANNS_WORDS if word in log.lower()]


def test_nothing_a_person_typed_or_added_reaches_the_log(client, caplog):
    _signup(client, "admin@example.com")
    ann = _signup(client, "ann@example.com")
    caplog.set_level(logging.DEBUG)

    files = [("files", (FILE_NAME, PASSAGE.encode(), "text/plain")), ("files", (BROKEN_FILE, b"%PDF-1.4 not really", "application/pdf"))]
    added = client.post(f"{API}/ingest/files", headers=ann, files=files, data={"reset": "false"}).json()
    assert (added["successes"], [f["path"] for f in added["failures"]]) == ([FILE_NAME], [BROKEN_FILE])

    # k=2: not the search the answer below makes, so its rewordings come from the cache.
    assert client.post(f"{API}/search", headers=ann, json={"query": QUESTION, "k": 2, "return_trace": True}).status_code == 200
    answer = client.post(f"{API}/ask", headers=ann, json={"query": QUESTION, "k_docs": 3}).json()
    assert "quince" in answer["answer"]  # the provider's error, repeating the prompt, went back to Ann
    history = [{"question": QUESTION, "answer": EARLIER_ANSWER}]
    for stream in (False, True):
        for steps in (False, True):
            asked = {"query": FOLLOW_UP, "k_docs": 3, "history": history, "stream": stream, "return_steps": steps}
            r = client.post(f"{API}/ask", headers=ann, json=asked)
            assert r.status_code == 200 and ('"word_search"' in r.text) is steps
    searched = client.post(f"{API}/search", headers=ann, json={"query": QUESTION, "return_steps": True}).json()["steps"]
    assert [(p["document_name"], p["text"]) for p in searched["passages"].values()] == [(FILE_NAME, PASSAGE)]

    # The log was written, at every level, and says what happened.
    log = caplog.text
    assert {"DEBUG", "INFO", "WARNING", "ERROR"} <= {r.levelname for r in caplog.records}
    for line in ("Loading file 1 of 2", "Failed to ingest file 2 of 2 (LoaderError)", "multi_query failed (ProviderError)",
                 "hyde[0] failed (ProviderError)", "cache hit (chars=", "Could not rewrite a follow-up question (ProviderError)",
                 "openai generate failed (ProviderError, HTTP 400)", f"search chars={len(QUESTION)}"):
        assert line in log, line
    assert not _leaks(log)


def test_nothing_the_chat_model_wrote_for_a_person_reaches_the_log(client, caplog, monkeypatch):
    """Its rewordings, its imagined answer, the restated question and the answer: all in the steps, none in the log."""
    restated, wrote = "What did the wombat pay for the harpsichord?", "The price a wombat gave for its harpsichord."
    monkeypatch.setattr(OpenAIProvider, "stream_generate", lambda self, *asked, **how: iter([restated]))
    monkeypatch.setattr(OpenAIProvider, "complete", lambda self, *asked, **how: wrote)
    _signup(client, "admin@example.com")
    ann = _signup(client, "ann@example.com")
    client.post(f"{API}/ingest/text", headers=ann, json={"documents": [PASSAGE], "reset": False})
    caplog.set_level(logging.DEBUG)

    asked = {"query": FOLLOW_UP, "history": [{"question": QUESTION, "answer": EARLIER_ANSWER}], "return_steps": True}
    answer = client.post(f"{API}/ask", headers=ann, json=asked).json()
    reworded = answer["steps"]["question"]["reworded"]
    assert (answer["search_query"], answer["answer"]) == (restated, wrote)
    assert (reworded["phrasings"], reworded["imagined_answers"]) == ([restated, wrote], [wrote])
    assert "path=/api/v1/ask status=200" in caplog.text
    assert not _leaks(caplog.text) and not [word for word in ("wombat", "harpsichord") if word in caplog.text.lower()]


def test_a_file_that_cannot_be_put_together_is_not_named(client, caplog, monkeypatch):
    _signup(client, "admin@example.com")
    ann = _signup(client, "ann@example.com")
    started = client.post(f"{API}/ingest/uploads", headers=ann, json={"filename": BROKEN_FILE, "size": 5}).json()
    part = client.put(f"{API}/ingest/uploads/{started['upload_id']}/parts/0",
                      headers={**ann, "Content-Type": "application/octet-stream"}, content=b"%PDF-")
    assert part.status_code == 200
    # Its folder is gone before the file is written there.
    monkeypatch.setattr(uploads.tempfile, "mkdtemp", lambda prefix: str(Path(client.app.state.pipeline.index_dir) / "gone"))
    caplog.set_level(logging.DEBUG)

    r = client.post(f"{API}/ingest/uploads/{started['upload_id']}/finish", headers=ann, json={})
    assert r.status_code == 500
    assert f"Could not put upload {started['upload_id']} together: No such file or directory" in caplog.text
    assert not _leaks(caplog.text)


def test_a_pdf_page_that_cannot_be_read_is_not_named(tmp_path, caplog, monkeypatch, read_here):
    from pypdf import PageObject, PdfReader, PdfWriter

    path = tmp_path / BROKEN_FILE
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    with open(path, "wb") as out:
        writer.write(out)

    def fails(*args, **kwargs):
        raise ValueError(f"cannot read {path}")

    monkeypatch.setattr(PageObject, "extract_text", fails)
    monkeypatch.setattr(PdfReader, "metadata", property(fails))
    caplog.set_level(logging.DEBUG)

    PDFLoader().load(path)
    assert "Failed to extract page 1 of a PDF (ValueError)" in caplog.text
    assert "Could not read PDF metadata (ValueError)" in caplog.text
    assert not _leaks(caplog.text)


# --------------------------------------------------------------------------- #
# Errors, addresses and keys
# --------------------------------------------------------------------------- #


def _as_a_web_server_would(exc: Exception) -> str:
    """What ``uvicorn`` writes of an error that reaches it, with the formatter of the standard library."""
    record = logging.getLogger("uvicorn.error").makeRecord(
        "uvicorn.error", logging.ERROR, __file__, 1, "Exception in ASGI application\n", (), (type(exc), exc, exc.__traceback__),
    )
    return logging.Formatter().format(record)


def test_an_error_is_logged_without_its_text():
    configure_logging()
    try:
        try:
            {}[QUESTION]
        except KeyError as exc:
            raise RuntimeError(f"could not answer {QUESTION}") from exc
    except RuntimeError as exc:
        for said in (where_it_failed(exc), _as_a_web_server_would(exc)):
            assert "builtins.KeyError\nwhich led to\n" in said and said.endswith("builtins.RuntimeError")
            assert "in test_an_error_is_logged_without_its_text" in said
            assert not _leaks(said)


def test_an_unforeseen_error_is_logged_without_its_text_and_goes_no_further(client, caplog, monkeypatch):
    """The web server would have written it down again, in full."""
    _signup(client, "admin@example.com")
    ann = _signup(client, "ann@example.com")
    client.post(f"{API}/ingest/text", headers=ann, json={"documents": [PASSAGE], "reset": False})

    def fails(question, **how):
        raise RuntimeError(f"cannot answer {question}")

    monkeypatch.setattr(client.app.state.pipeline, "ask", fails)
    r = client.post(f"{API}/ask", headers=ann, json={"query": QUESTION})  # raises here what the app lets out
    assert (r.status_code, r.json()["message"]) == (500, UNEXPECTED)
    assert r.json()["request_id"] == r.headers["X-Request-ID"]
    assert "unhandled exception path=/api/v1/ask" in caplog.text and "builtins.RuntimeError" in caplog.text
    assert not _leaks(caplog.text)


def test_a_sign_up_that_cannot_be_written_is_logged_without_what_was_typed(client, caplog):
    """The statement was logged with its values: the address, and the hash of the password."""
    def read_only(connection, *_):
        connection.execute("PRAGMA query_only = ON")

    event.listen(get_engine(), "checkout", read_only)
    r = client.post(f"{API}/auth/signup", json={"email": "ann.quince@example.com", "password": MINE})
    assert r.status_code == 500
    assert "sqlalchemy.exc.OperationalError" in caplog.text
    assert not _leaks(caplog.text) and "$2b$" not in caplog.text and "example.com" not in caplog.text


def test_statements_are_logged_without_their_values(client):
    try:
        with get_engine().connect() as db:
            db.execute(text("SELECT :typed FROM nowhere"), {"typed": QUESTION})
    except DBAPIError as exc:
        assert "nowhere" in str(exc) and not _leaks(str(exc))


@pytest.mark.parametrize("said, told", [
    ('connection to server at "db.quince.example" (10.0.0.7), port 5432 failed: FATAL:  password authentication failed for user "ann"',
     "it refuses the user or the password (OperationalError)"),
    ('could not translate host name "db.quince.example" to address: Name or service not known',
     "there is no server of that name (OperationalError)"),
    ("something about the quince", "OperationalError"),
])
def test_why_a_database_cannot_be_used_is_said_without_where_it_is(said, told):
    assert why_not(OperationalError("SELECT 1", {}, Exception(said))) == told


@pytest.mark.parametrize("error, told", [
    (OSError(28, "No space left on device", "/disk/quince.txt"), "its disk is full (OSError)"),
    (PermissionError(13, "Permission denied", "/named/quince"), "the user may not do that (PermissionError)"),
    (FileNotFoundError(2, "No such file or directory", "/ssl/disk is full/quince"), "FileNotFoundError"),
    (KeyError(QUESTION), "KeyError"),
])
def test_why_a_file_cannot_be_used_is_said_without_which_it_is(error, told):
    assert why_not(error) == told


def _quoting(*_: object, **__: object) -> None:
    """Fails as a library does that quotes what it was given."""
    raise RuntimeError(f"cannot take {PASSAGE!r}")


def test_a_chroma_library_that_fails_is_logged_without_what_is_in_it(tmp_path, caplog, monkeypatch):
    rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
    rag.ingest_documents([PASSAGE, "Camels cross the desert."])
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(VectorStore, "_clear", _quoting)
    gone = next(doc["doc_id"] for doc in rag.documents(None) if doc["chunk_count"])
    assert rag.delete_documents([gone]).not_cleaned == 1
    monkeypatch.setattr(rag.vector_store.collection, "get", _quoting)
    assert rag.vector_store.get_embeddings(["any"]) is None
    monkeypatch.setattr(rag.vector_store.collection, "count", _quoting)
    rag.vector_store.get_stats()
    for line in ("could not all be cleared out of the files", "get_embeddings failed (RuntimeError)", "could not be counted (RuntimeError)"):
        assert line in caplog.text, line
    assert not _leaks(caplog.text)


def test_a_faiss_library_that_cannot_be_read_is_logged_without_what_is_in_it(tmp_path, caplog, monkeypatch):
    """The admin is told in full where the library is shown; the log is read by others too."""
    monkeypatch.setenv("RAG_VECTOR_STORE__BACKEND", "faiss")
    reset_settings_cache()
    configure_logging()  # as every server does: an error is logged by its kind and place then
    try:
        RAGPipeline(index_dir=str(tmp_path / "idx")).ingest_documents([PASSAGE])
        monkeypatch.setattr(FAISSVectorStore, "_load", _quoting)
        caplog.set_level(logging.DEBUG)
        rag = RAGPipeline(index_dir=str(tmp_path / "idx"))
        assert "quince" in (rag.library_problem or "")
        said = [logging.Formatter("%(message)s").format(record) for record in caplog.records]
        assert any(line.startswith("Failed to load FAISS index") and line.endswith(": RuntimeError") for line in said)
        assert any(line.startswith("Not serving the stored library") and "builtins.RuntimeError" in line for line in said)
        assert not _leaks("\n".join(said))
    finally:
        reset_settings_cache()


def test_an_index_that_fails_is_logged_without_what_is_in_it(tmp_path, caplog, monkeypatch):
    caplog.set_level(logging.DEBUG)
    listed, named = tmp_path / "registry.json", tmp_path / "named"
    manager = IndexManager(registry=IndexRegistry(listed), indices_root=named)
    monkeypatch.setattr(index_jobs, "measure_index", _quoting)
    monkeypatch.setattr(manager.registry, "record_metrics", _quoting)
    index_jobs.build_index_job(
        JobContext(Job("index_build")), manager=manager, texts=[PASSAGE], embeddings=np.ones((1, 4), dtype=np.float32), ids=["a"],
        profile=IndexProfile(name="all", backend="faiss", index_type="flat", embedding_model="made-up"),
    )
    saved = json.loads(listed.read_text())
    monkeypatch.setattr(IndexProfile, "from_dict", _quoting)
    IndexRegistry(listed)
    listed.write_text(json.dumps(saved) + PASSAGE)
    IndexRegistry(listed)
    (named / "all" / "_documents.json").write_text(PASSAGE)
    monkeypatch.setattr("src.indexing.manager._sidecar_documents", _quoting)
    assert manager.forget_documents({"doc_1"}) == ["all"]  # it cannot be told what it holds, so it goes
    for line in ("Could not measure index 'all': RuntimeError", "Could not save the measurements of index 'all': RuntimeError",
                 "Skipping malformed index profile 'all': RuntimeError", "(starting empty): JSONDecodeError", "Cannot tell which documents"):
        assert line in caplog.text, line
    assert not _leaks(caplog.text)


def _errors_given_to_the_log(tree: ast.AST) -> List[int]:
    """The lines on which a logger is given a caught error itself, or its text: not its kind, by a function that takes it out."""
    found = []
    for handler in ast.walk(tree):
        if not isinstance(handler, ast.ExceptHandler) or handler.name is None:
            continue
        for call in ast.walk(handler):
            if not (isinstance(call, ast.Call) and isinstance(call.func, ast.Attribute) and "logger" in ast.unparse(call.func.value)):
                continue
            waiting: List[ast.AST] = [*call.args, *(word.value for word in call.keywords)]
            while waiting:
                part = waiting.pop()
                if isinstance(part, ast.Name) and part.id == handler.name:
                    found.append(call.lineno)
                elif isinstance(part, ast.Call) and ast.unparse(part.func) not in ("str", "repr", "format"):
                    continue  # type(exc), why_not(exc) and the like
                elif not isinstance(part, ast.Attribute):  # exc.status_code is no text; what is one has a name that says so
                    waiting.extend(ast.iter_child_nodes(part))
    return found


def test_no_line_of_the_log_is_given_an_error_itself():
    assert _errors_given_to_the_log(ast.parse(
        "try: go()\nexcept Exception as exc:\n logger.error('%s', exc)\n logger.info(f'{exc}')\n logger.info('%s', str(exc))\n"
        " logger.info('%s', type(exc).__name__)\n logger.info('%s', why_not(exc))\n"
    )) == [3, 4, 5]
    source = PROJECT_ROOT / "src"
    assert [
        f"{path.relative_to(source)}:{line}" for path in sorted(source.rglob("*.py"))
        for line in _errors_given_to_the_log(ast.parse(path.read_text(encoding="utf-8")))
    ] == []


def test_the_address_of_a_database_is_not_logged(monkeypatch, caplog):
    caplog.set_level(logging.INFO)
    monkeypatch.setenv("DATABASE_URL", "postgresql://ann:zeppelin@db.quince.example/ledger?sslpassword=divorce")
    reset_engine()
    try:
        get_engine()
        assert "DB engine ready (postgresql)" in caplog.text and not _leaks(caplog.text)
    finally:
        reset_engine()


def test_an_account_is_logged_by_its_id(client, caplog):
    address = "ann.quince@example.com"
    caplog.set_level(logging.DEBUG)
    ann = _signup(client, address)
    client.post(f"{API}/auth/me/stats/reset", headers=ann)
    with session_scope() as db:
        service.upsert_oauth_user(db, email="lighthouse@example.com", provider="google", name=None, avatar_url=None)
    client.post(f"{API}/auth/reset/request", json={"email": address})
    with session_scope() as db:
        _, token = service.begin_password_reset(db, address)
    assert client.post(f"{API}/auth/reset/confirm", json={"token": token, "password": NEXT}).status_code == 200
    me = client.get(f"{API}/auth/me", headers=ann)
    assert me.status_code == 401  # signed out by the new password
    for line in ("Created local user ", "Created google OAuth user ", "Reset stats for user ", "Password reset completed for user "):
        [said] = [r.getMessage() for r in caplog.records if r.getMessage().startswith(line)]
        assert len(said) > len(line) + 8
    assert "example.com" not in caplog.text and not _leaks(caplog.text)


def test_no_part_of_a_providers_key_is_logged(tmp_path, caplog):
    caplog.set_level(logging.DEBUG)
    SecretStore(path=tmp_path / "secrets.json").set_secret("openai", "sk-made-up-quince")
    assert "Stored API key for provider=openai" in caplog.text and not _leaks(caplog.text)


def test_what_is_in_a_workbook_is_in_no_warning(tmp_path):
    """``openpyxl`` warns of a number that is no date, and quotes it."""
    from openpyxl import Workbook

    from src.loaders.base import Allowance
    from src.loaders.xlsx_loader import XLSXLoader

    book = Workbook()
    book.active["A1"] = 41234567890123
    book.active["A1"].number_format = "yyyy-mm-dd"
    book.save(tmp_path / "pay.xlsx")
    with warnings.catch_warnings(record=True) as warned:
        warnings.simplefilter("always")
        assert XLSXLoader().read(tmp_path / "pay.xlsx", Allowance()).pages[0].text == "#VALUE!"
    assert not [w for w in warned if "41234567890123" in str(w.message)]


def test_what_libraries_say_of_a_file_is_not_logged(client, caplog, read_here, tmp_path):
    from PIL import Image

    _signup(client, "admin@example.com")
    ann = _signup(client, "ann@example.com")
    caplog.set_level(logging.DEBUG)
    odd = b"%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R/Quince 1/Quince 2>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[]/Count 0>>\nendobj\n" \
          b"trailer\n<</Root 1 0 R/Size 3/Zeppelin (divorce)/Zeppelin (pilot)>>\nstartxref\n9\n%%EOF"
    Image.new("RGB", (4, 4)).save(tmp_path / "a.tiff", tiffinfo={270: "quince marmalade"})
    files = [("files", ("a.pdf", odd)), ("files", ("a.tiff", (tmp_path / "a.tiff").read_bytes()))]
    client.post(f"{API}/ingest/files", headers=ann, files=files, data={"reset": "false"})
    assert "Loading file 2 of 2" in caplog.text and not _leaks(caplog.text)


def test_requests_are_logged_once_without_their_caller_or_query(client, caplog):
    """The web server's own line has both: the address of whoever asks, and the code a Google sign-in comes back with."""
    caplog.set_level(logging.DEBUG)
    client.get("/health?code=quince")
    ours = [r.getMessage() for r in caplog.records if not r.name.startswith("httpx")]  # that is the caller here
    assert "request method=GET path=/health status=200" in ours[-1] and "quince" not in " ".join(ours)
    assert not logging.getLogger("uvicorn.access").isEnabledFor(logging.INFO)
