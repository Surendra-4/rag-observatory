"""What an error tells whoever sent the request: enough to act on, nothing about the server."""

from __future__ import annotations

import threading
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.api.dependencies import get_ingest_lock, get_pipeline
from src.api.errors import plain_reason
from src.rag_pipeline import RAGPipeline

API = "/api/v1"


@pytest.fixture(scope="module")
def pipeline(tmp_path_factory) -> RAGPipeline:
    rag = RAGPipeline(index_dir=str(tmp_path_factory.mktemp("errors")), enable_cache=False)
    rag.ingest_documents(["Penguins live in Antarctica and eat krill."])
    return rag


@pytest.fixture
def client(pipeline) -> Iterator[TestClient]:
    app = create_app(init_pipeline=False)
    lock = threading.Lock()
    app.dependency_overrides[get_pipeline] = lambda: pipeline
    app.dependency_overrides[get_ingest_lock] = lambda: lock
    # Unexpected errors come back as responses, as they do on a real server.
    with TestClient(app, raise_server_exceptions=False) as c:
        yield c
    app.dependency_overrides.clear()


@pytest.mark.parametrize("raw, path, plain", [
    (
        "LoaderError: Could not open PDF /private/var/folders/ab/T/rag_upload_x1/Broken scan.pdf: Stream has ended unexpectedly",
        "/private/var/folders/ab/T/rag_upload_x1/Broken scan.pdf",
        "Could not open PDF Broken scan.pdf: Stream has ended unexpectedly",
    ),
    # A folder with a space in its name is only caught because the file is known.
    ("LoaderError: Could not read /srv/My Files/tmp 7/notes.txt: bad", "/srv/My Files/tmp 7/notes.txt", "Could not read notes.txt: bad"),
    ("LoaderError: No loader registered for /tmp/rag_upload_9/upload.bin", None, "No loader registered for upload.bin"),
    ("ValueError: Could not open C:\\Users\\app\\uploads\\report.docx: locked", None, "Could not open report.docx: locked"),
    ("zipfile.BadZipFile: File is not a zip file", None, "zipfile.BadZipFile: File is not a zip file"),  # not an Error by name: left
    ("docx.opc.exceptions.PackageNotFoundError: Package not found at '/tmp/u/a.docx'", None, "Package not found at 'a.docx'"),
    ("It is 3/4 full and costs 5 / 10", None, "It is 3/4 full and costs 5 / 10"),  # not paths
    ("See https://example.com/a/b for more", None, "See https://example.com/a/b for more"),
    ("Nothing to change here.", "/tmp/x/file.txt", "Nothing to change here."),
])
def test_a_reason_is_given_without_the_servers_paths_or_class_names(raw, path, plain):
    assert plain_reason(raw, path) == plain


def test_a_file_that_cannot_be_read_is_named_without_saying_where_the_server_put_it(client):
    sent = client.post(f"{API}/ingest/files", files=[("files", ("Broken scan.pdf", b"%PDF-1.7 not really", "application/pdf"))])
    assert sent.status_code == 200
    [failure], [technical] = sent.json()["failures"], sent.json()["technical"]
    for told in (failure, technical):  # in words for people, and in the program's own for who runs the server
        assert told["path"] == "Broken scan.pdf"
        assert "/" not in told["reason"] and "\\" not in told["reason"] and "Error:" not in told["reason"]
    assert failure["reason"].startswith("It could not be read as a PDF.")
    assert technical["reason"].startswith("Could not open PDF Broken scan.pdf: ")


def test_an_unexpected_failure_says_nothing_about_the_server(client, pipeline, monkeypatch):
    def broken(*args, **kwargs):
        raise RuntimeError("could not read /srv/app/indices/rag_system/secret.bin with key hunter2")

    monkeypatch.setattr(pipeline, "search", broken)
    failed = client.post(f"{API}/search", json={"query": "penguins"})
    assert failed.status_code == 500
    body = failed.json()
    assert body["code"] == "internal_error" and body["request_id"]
    assert body["message"].startswith("Something went wrong on the server.")
    for secret in ("RuntimeError", "/srv/", "hunter2", "secret.bin"):
        assert secret not in failed.text


def test_a_rejected_request_is_told_where_it_is_wrong_not_shown_what_it_sent(client):
    huge = "x" * 200_000
    refused = client.post(f"{API}/search", json={"query": 7, "k": huge})
    assert refused.status_code == 422
    errors = refused.json()["details"]["errors"]
    assert {tuple(e["loc"]) for e in errors} == {("body", "query"), ("body", "k")}
    assert all(set(e) == {"type", "loc", "msg"} for e in errors)
    assert len(refused.text) < 2_000  # the 200,000 characters are not sent back


def test_text_that_cannot_be_written_back_is_still_a_normal_refusal(client):
    # A lone surrogate cannot be encoded as UTF-8, so echoing it used to break the error reply itself.
    refused = client.post(
        f"{API}/search", content=b'{"query": "\\ud800", "k": "many"}', headers={"Content-Type": "application/json"},
    )
    assert refused.status_code == 422
    assert refused.json()["code"] == "validation_error"
