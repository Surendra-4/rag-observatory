"""The server's log holds no one's questions, passages or file names.

Whoever runs the server reads its log. With every logger at DEBUG, a person
adds a private file and a broken one, searches, asks, and asks a follow-up,
while the chat model fails with errors that repeat the prompt back, as some
providers' do. Nothing they typed, nothing in their file and nothing of its
name may turn up in the log: it says how much, how many and which id instead.
"""

from __future__ import annotations

import logging
import secrets
from pathlib import Path
from typing import Dict, Iterator

import pytest
from fastapi.testclient import TestClient

import src.providers.online_base as online_base
from src.api.app import create_app
from src.api.routes import uploads
from src.config import reset_settings_cache
from src.db.session import reset_engine
from src.loaders.pdf_loader import PDFLoader
from src.observability import reset_metrics
from src.providers import ChatModelConfig
from src.providers.openai_compat import OpenAIProvider
from src.rag_pipeline import RAGPipeline

API = "/api/v1"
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
    monkeypatch.setenv("VFR_AUTH__REQUIRED", "true")
    monkeypatch.setenv("VFR_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("VFR_APP__PROJECT_ROOT", str(tmp_path))
    # Query expansion as the server builds it: both strategies, through the cache.
    monkeypatch.setenv("VFR_CACHE__BACKEND", "memory")
    monkeypatch.setenv("VFR_QUERY_EXPANSION__ENABLED", "true")
    monkeypatch.setenv("VFR_QUERY_EXPANSION__STRATEGIES", '["multi_query", "hyde"]')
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
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": "password1"})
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
        r = client.post(f"{API}/ask", headers=ann, json={"query": FOLLOW_UP, "k_docs": 3, "history": history, "stream": stream})
        assert r.status_code == 200

    # The log was written, at every level, and says what happened.
    log = caplog.text
    assert {"DEBUG", "INFO", "WARNING", "ERROR"} <= {r.levelname for r in caplog.records}
    for line in ("Loading file 1 of 2", "Failed to ingest file 2 of 2 (LoaderError)", "multi_query failed (ProviderError)",
                 "hyde[0] failed (ProviderError)", "cache hit (chars=", "Could not rewrite a follow-up question (ProviderError)",
                 "openai generate failed (ProviderError, HTTP 400)", f"search chars={len(QUESTION)}"):
        assert line in log, line
    assert not _leaks(log)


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


def test_a_pdf_page_that_cannot_be_read_is_not_named(tmp_path, caplog, monkeypatch):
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
