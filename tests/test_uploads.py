"""A file too big for one request is sent in parts and put together.

Parts wait in the database, because the instances of a serverless host share
nothing else. An upload belongs to whoever started it.
"""

from __future__ import annotations

import itertools
import json
import re
import threading
import time
from contextlib import contextmanager

import anyio
import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, func, select, update
from sqlalchemy.exc import IntegrityError

import src.api.routes.uploads as uploads
from src.api.app import create_app
from src.api.dependencies import get_ingest_lock
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.models import Upload, UploadPart
from src.db.session import get_engine, reset_engine, session_scope
from src.providers import reset_secret_store
from src.rag_pipeline import RAGPipeline

API = "/api/v1"
UP = f"{API}/ingest/uploads"
# Three sentences, sent 40 bytes at a time: enough parts to get the order wrong.
TEXT = (
    "Penguins live in Antarctica and eat fish. "
    "Camels live in deserts and store fat in their humps. "
    "Otters live in rivers and use stones as tools."
).encode()
PART = 40


@pytest.fixture(autouse=True)
def small_parts(monkeypatch):
    monkeypatch.setattr(uploads, "PART_BYTES", PART)


@pytest.fixture
def client(temp_dir, monkeypatch, database_url):
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(temp_dir))
    monkeypatch.setenv("RAG_INGESTION__MAX_UPLOAD_BYTES", "2000")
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
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture
def people(client):
    """The admin (first account) and two members."""
    return _signup(client, "admin@example.com"), _signup(client, "ann@example.com"), _signup(client, "bob@example.com")


def _parts(data: bytes = TEXT):
    return [data[i:i + PART] for i in range(0, len(data), PART)]


def _start(client, who, name="Animals.txt", data: bytes = TEXT):
    r = client.post(UP, headers=who, json={"filename": name, "size": len(data)})
    assert r.status_code == 201, r.text
    return r.json()


def _send(client, who, upload_id, n, part):
    return client.put(f"{UP}/{upload_id}/parts/{n}", headers={**who, "Content-Type": "application/octet-stream"}, content=part)


def _library(client, who):
    return {d["document_name"]: d for d in client.get(f"{API}/documents", headers=who).json()["documents"]}


def _waiting():
    with session_scope() as db:
        return db.execute(select(func.count()).select_from(Upload)).scalar_one(), db.execute(select(func.count()).select_from(UploadPart)).scalar_one()


def test_a_file_sent_in_parts_arrives_whole_and_private(client, people):
    _, ann, bob = people
    started = _start(client, ann)
    assert (started["part_size"], started["parts"]) == (PART, len(_parts())) and started["parts"] > 3

    # Out of order, and one of them twice: what counts is the number on each part.
    numbered = list(enumerate(_parts()))
    for n, part in reversed(numbered):
        assert _send(client, ann, started["upload_id"], n, part).json()["received"] == len(part)
    assert _send(client, ann, started["upload_id"], 0, numbered[0][1]).status_code == 200

    done = client.post(f"{UP}/{started['upload_id']}/finish", headers=ann, json={})
    assert done.status_code == 200, done.text
    assert (done.json()["successes"], done.json()["failures"], done.json()["documents_ingested"]) == (["Animals.txt"], [], 1)
    assert _waiting() == (0, 0)  # nothing is left behind

    # The whole text is there, in order, and only its owner can find it.
    found = client.post(f"{API}/search", headers=ann, json={"query": "stones as tools", "k": 3}).json()["results"]
    assert "".join(r["text"] for r in sorted(found, key=lambda r: r["chunk_index"])).replace(" ", "") == TEXT.decode().replace(" ", "")
    assert _library(client, ann)["Animals.txt"]["shared"] is False
    assert _library(client, bob) == {}
    assert client.post(f"{API}/search", headers=bob, json={"query": "stones as tools", "k": 3}).json()["results"] == []


def test_an_incomplete_upload_is_refused_and_can_be_completed(client, people):
    _, ann, _ = people
    started = _start(client, ann)
    parts = _parts()
    for n, part in enumerate(parts[:-1]):
        _send(client, ann, started["upload_id"], n, part)

    early = client.post(f"{UP}/{started['upload_id']}/finish", headers=ann, json={})
    assert early.status_code == 400 and f"{len(parts) - 1} of {len(parts)} parts arrived" in early.json()["message"]
    assert _library(client, ann) == {}

    # A part of the wrong length is refused as it arrives, so the upload stays incomplete.
    assert _send(client, ann, started["upload_id"], len(parts) - 1, parts[-1] + b"!").status_code == 400
    assert client.post(f"{UP}/{started['upload_id']}/finish", headers=ann, json={}).status_code == 400

    _send(client, ann, started["upload_id"], len(parts) - 1, parts[-1])
    assert client.post(f"{UP}/{started['upload_id']}/finish", headers=ann, json={}).status_code == 200
    assert set(_library(client, ann)) == {"Animals.txt"}


def test_parts_are_checked_as_they_arrive(client, people):
    _, ann, _ = people
    started = _start(client, ann)
    upload_id = started["upload_id"]
    assert _send(client, ann, upload_id, started["parts"], b"x").status_code == 400  # past the end
    assert _send(client, ann, upload_id, -1, b"x").status_code == 400
    assert _send(client, ann, upload_id, 0, b"x" * (PART + 1)).status_code == 413  # too big for a part
    assert _send(client, ann, upload_id, 0, b"").status_code in (400, 422)  # nothing in it
    assert _waiting() == (1, 0)


def test_a_file_over_the_limit_is_refused_before_anything_is_sent(client, people):
    _, ann, _ = people
    refused = client.post(UP, headers=ann, json={"filename": "Huge.pdf", "size": 5 * 1024 * 1024})
    assert refused.status_code == 413  # about this one file, so the page goes on with the next
    assert refused.json()["message"] == "Huge.pdf is 5 MB. This server takes files up to 2 KB."
    assert client.post(UP, headers=ann, json={"filename": "Empty.txt", "size": 0}).status_code == 422
    # A path is cut down to the name: the file is written under it.
    started = client.post(UP, headers=ann, json={"filename": "../../etc/passwd", "size": 10}).json()
    with session_scope() as db:
        assert db.get(Upload, started["upload_id"]).filename == "passwd"
    assert client.get(f"{API}/status", headers=ann).json()["max_upload_bytes"] == 2000
    assert client.get(f"{API}/status", headers=ann).json()["upload_part_bytes"] == PART


def test_an_upload_is_its_senders_alone(client, people):
    admin, ann, bob = people
    started = _start(client, ann)
    upload_id = started["upload_id"]
    for who in (bob, admin):
        assert _send(client, who, upload_id, 0, _parts()[0]).status_code == 404
        assert client.post(f"{UP}/{upload_id}/finish", headers=who, json={}).status_code == 404
        assert client.delete(f"{UP}/{upload_id}", headers=who).status_code == 404
    assert client.delete(f"{UP}/nonexistent", headers=ann).status_code == 404

    # Without a login there is nothing to send to at all.
    assert client.post(UP, json={"filename": "a.txt", "size": 5}).status_code == 401
    assert client.put(f"{UP}/{upload_id}/parts/0", content=b"x").status_code == 401
    assert client.post(f"{UP}/{upload_id}/finish", json={}).status_code == 401
    assert client.delete(f"{UP}/{upload_id}").status_code == 401

    _send(client, ann, upload_id, 0, _parts()[0])
    assert client.delete(f"{UP}/{upload_id}", headers=ann).json()["cancelled"] is True
    assert _waiting() == (0, 0)
    assert client.post(f"{UP}/{upload_id}/finish", headers=ann, json={}).status_code == 404


def test_nobody_shares_an_upload_and_replacing_stays_with_the_admin_who_takes_their_own(client, people):
    admin, ann, _ = people

    def upload(who, name, **finish):
        started = _start(client, who, name=name)
        for n, part in enumerate(_parts()):
            _send(client, who, started["upload_id"], n, part)
        return client.post(f"{UP}/{started['upload_id']}/finish", headers=who, json=finish)

    assert upload(ann, "Mine.txt").status_code == 200
    assert upload(ann, "For all.txt", share=True).status_code == 403
    assert upload(ann, "Only this.txt", reset=True).status_code == 403
    assert set(_library(client, ann)) == {"Mine.txt"}

    refused = upload(admin, "For all.txt", share=True)
    assert (refused.status_code, refused.json()["message"]) == (403, "Files belong to the account that adds them.")
    assert upload(admin, "Handbook.txt").status_code == 200
    assert "Handbook.txt" not in _library(client, ann)
    assert upload(admin, "Fresh start.txt", reset=True).status_code == 200
    assert set(_library(client, admin)) == {"Fresh start.txt"} and set(_library(client, ann)) == {"Mine.txt"}


def test_abandoned_uploads_are_swept_and_one_person_cannot_hoard(client, people, monkeypatch):
    _, ann, bob = people
    old = _start(client, ann)
    _send(client, ann, old["upload_id"], 0, _parts()[0])
    with session_scope() as db:
        db.execute(update(Upload).where(Upload.id == old["upload_id"]).values(heard_at=int(time.time()) - 2 * 60 * 60))

    _start(client, bob)  # anyone's next upload sweeps what was left over an hour ago
    assert _waiting() == (1, 0)
    assert client.post(f"{UP}/{old['upload_id']}/finish", headers=ann, json={}).status_code == 404

    # Allowed: what WAITING_BYTES says, or one file as large as the server takes (2000 bytes) if that is more.
    monkeypatch.setattr(uploads, "WAITING_BYTES", 3000)
    _start(client, ann, data=b"x" * 1400)
    _start(client, ann, data=b"x" * 1400)
    full = client.post(UP, headers=ann, json={"filename": "Third.txt", "size": 1400})
    assert full.status_code == 429 and "still waiting to finish" in full.json()["message"]
    assert full.json()["code"] == "busy"  # not "too_many_requests": that one is the rate limiter's
    assert client.post(UP, headers=bob, json={"filename": "Mine.txt", "size": 10}).status_code == 201  # someone else's is their own


def _finish(client, who, upload_id, **body):
    return client.post(f"{UP}/{upload_id}/finish", headers=who, json=body)


def _send_all(client, who, upload_id, data: bytes = TEXT):
    for n, part in enumerate(_parts(data)):
        assert _send(client, who, upload_id, n, part).status_code == 200


def _create(client, who, name, size):
    # Sent as ASCII JSON, with control characters escaped as JSON allows.
    return client.post(UP, headers={**who, "Content-Type": "application/json"},
                       content=json.dumps({"filename": name, "size": size}).encode())


# --------------------------------------------------------------------------- #
# What may be stored: exact parts, and allowances for a person and the server
# --------------------------------------------------------------------------- #


def test_a_part_must_be_exactly_as_long_as_the_file_size_implies(client, people):
    _, ann, _ = people
    upload_id = _start(client, ann)["upload_id"]
    parts = _parts()
    last = len(parts) - 1
    assert len(parts[last]) < PART  # 141 bytes: three full parts and a short one
    for n, wrong in [(0, parts[0][:-1]), (1, b"x"), (last, parts[last] + b"!"), (last, parts[last][:-1]), (last, parts[0])]:
        refused = _send(client, ann, upload_id, n, wrong)
        assert refused.status_code == 400, (n, len(wrong))
        assert refused.json()["message"] == f"Part {n} of Animals.txt should be {len(parts[n])} bytes, not {len(wrong)}."
    assert _waiting() == (1, 0)  # none of them was stored


def test_a_file_said_to_be_one_byte_cannot_store_megabytes(client, people, monkeypatch):
    monkeypatch.setattr(uploads, "PART_BYTES", 3 * 1024 * 1024)
    _, ann, _ = people
    started = client.post(UP, headers=ann, json={"filename": "a.txt", "size": 1}).json()
    assert started["parts"] == 1
    assert _send(client, ann, started["upload_id"], 0, b"x" * uploads.PART_BYTES).status_code == 400
    assert _waiting() == (1, 0)
    assert _send(client, ann, started["upload_id"], 0, b"x").status_code == 200


def test_a_file_as_large_as_the_server_takes_is_accepted_when_nothing_is_waiting(client, people, monkeypatch):
    _, ann, _ = people
    monkeypatch.setattr(uploads, "WAITING_BYTES", 100)  # less than the server's 2000-byte limit
    _start(client, ann, name="Largest.txt", data=b"x" * 2000)
    # With that one waiting, nothing more fits.
    assert client.post(UP, headers=ann, json={"filename": "More.txt", "size": 1}).status_code == 429


def test_one_person_may_have_only_so_many_uploads_waiting(client, people, monkeypatch):
    _, ann, bob = people
    monkeypatch.setattr(uploads, "WAITING_UPLOADS", 3)
    for _ in range(3):
        _start(client, ann, data=b"x")
    refused = client.post(UP, headers=ann, json={"filename": "Fourth.txt", "size": 1})
    assert refused.status_code == 429 and "still waiting to finish" in refused.json()["message"]
    assert client.post(UP, headers=bob, json={"filename": "Mine.txt", "size": 1}).status_code == 201


def _went_silent(seconds, *upload_ids):
    """As if no new part of these had come for so long."""
    with session_scope() as db:
        db.execute(
            update(Upload).where(Upload.id.in_(upload_ids)).values(heard_at=int(time.time()) - seconds),
            execution_options={"synchronize_session": False},
        )


def test_files_that_are_announced_and_not_sent_keep_nobody_out(client, people):
    """Three accounts announced two of the largest files each and sent nothing, and nobody could send one for an hour."""
    admin, ann, bob = people
    crowd = [admin, ann, *(_signup(client, f"n{n}@example.com") for n in range(3))]
    size = uploads.upload_limit()
    for who in crowd:
        for _ in range(uploads.WAITING_BYTES // size if size > 2000 else 3):
            assert client.post(UP, headers=who, json={"filename": "big.pdf", "size": size}).status_code == 201
    started = _start(client, bob)
    _send_all(client, bob, started["upload_id"])
    assert _finish(client, bob, started["upload_id"]).status_code == 200


def test_the_server_as_a_whole_holds_only_so_much_and_what_went_silent_makes_room(client, people, monkeypatch):
    admin, ann, bob = people
    # Each person may have 2000 bytes waiting (the server's limit), and the whole server here holds three parts and a bit.
    monkeypatch.setattr(uploads, "WAITING_BYTES", 100)
    monkeypatch.setattr(uploads, "upload_limit", lambda settings=None: 130)
    monkeypatch.setattr(uploads, "SERVER_TIMES", 1)
    hers = _start(client, ann, data=b"x" * 130)["upload_id"]
    his = _start(client, bob, data=b"y" * 130)["upload_id"]  # announced only, so there is room for both
    for n in range(3):
        assert _send(client, ann, hers, n, b"x" * PART).status_code == 200
    busy = "The server is busy with other uploads. Try again in a few minutes."
    refused = _send(client, bob, his, 0, b"y" * PART)
    assert (refused.status_code, refused.json()["message"], refused.json()["code"]) == (429, busy, "busy")
    refused = client.post(UP, headers=admin, json={"filename": "Mine.txt", "size": 11})
    assert (refused.status_code, refused.json()["message"]) == (429, busy)
    assert _send(client, ann, hers, 0, b"x" * PART).status_code == 200  # there already: it takes no room
    assert client.post(UP, headers=admin, json={"filename": "Mine.txt", "size": 10}).status_code == 201  # what is left fits

    _went_silent(uploads.SILENT_SECONDS - 5, hers)
    assert _send(client, bob, his, 0, b"y" * PART).status_code == 429
    _went_silent(uploads.SILENT_SECONDS + 5, hers, his)  # his is being sent now
    assert _send(client, bob, his, 0, b"y" * PART).status_code == 200
    assert _finish(client, ann, hers).status_code == 404
    _went_silent(uploads.SILENT_SECONDS + 5, his)
    assert client.post(UP, headers=admin, json={"filename": "Mine.txt", "size": 120}).status_code == 201
    assert _finish(client, bob, his).status_code == 404


def test_one_accounts_own_uploads_make_room_once_they_are_silent(client, people):
    """As after a closed tab: the parts sent until then stood in the way for an hour."""
    _, ann, _ = people
    waiting = [_start(client, ann, data=b"x")["upload_id"] for _ in range(uploads.WAITING_UPLOADS)]
    assert client.post(UP, headers=ann, json={"filename": "Next.txt", "size": 1}).status_code == 429
    _went_silent(uploads.SILENT_SECONDS + 5, *waiting[:2])
    assert client.post(UP, headers=ann, json={"filename": "Next.txt", "size": 1}).status_code == 201
    assert _waiting()[0] == uploads.WAITING_UPLOADS - 1


def test_a_part_sent_again_is_not_written_again_and_does_not_count_as_sending(client, people):
    """Postgres keeps what is replaced for a while: one part of 3 MB sent 40 times took 130 MB."""
    _, ann, _ = people
    upload_id = _start(client, ann)["upload_id"]
    first, second = _parts()[:2]
    assert _send(client, ann, upload_id, 0, first).status_code == 200
    _went_silent(60, upload_id)
    with session_scope() as db:
        before = db.execute(select(Upload.heard_at)).scalar_one()
    written = []
    listener = lambda conn, cursor, sql, *rest: written.append(sql) if sql.startswith(("INSERT", "DELETE")) else None  # noqa: E731
    event.listen(get_engine(), "before_cursor_execute", listener)
    try:
        for _ in range(3):
            again = _send(client, ann, upload_id, 0, first)
            assert (again.status_code, again.json()["received"]) == (200, PART)
        other = _send(client, ann, upload_id, 0, second)
    finally:
        event.remove(get_engine(), "before_cursor_execute", listener)
    assert not [sql for sql in written if "upload" in sql]
    assert (other.status_code, other.json()["message"]) == (
        409, "Part 0 of Animals.txt is here already and was not the same. Start the upload again.",
    )
    with session_scope() as db:
        assert db.execute(select(Upload.heard_at)).scalar_one() == before
    _send_all(client, ann, upload_id)
    with session_scope() as db:
        assert db.execute(select(Upload.heard_at)).scalar_one() > before
    assert _finish(client, ann, upload_id).status_code == 200


def test_a_part_that_arrives_twice_at_once_is_stored_once(client, people):
    _, ann, _ = people
    for turn in range(5):
        upload_id = _start(client, ann, name=f"{turn}.txt")["upload_id"]
        go, answers = threading.Barrier(4), []

        def send(upload_id=upload_id, go=go, answers=answers):
            go.wait()
            answers.append(_send(client, ann, upload_id, 0, _parts()[0]).status_code)

        threads = [threading.Thread(target=send) for _ in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert answers == [200] * 4
    assert _waiting() == (5, 5)


# --------------------------------------------------------------------------- #
# File names
# --------------------------------------------------------------------------- #


def test_an_odd_file_name_ends_in_a_normal_answer_and_leaves_nothing_behind(client, people):
    _, ann, _ = people
    for i, sent in enumerate(["..", "a/..", "a\\..", ".", " ", "...", "a\x00b.txt", "\x00", "tab\t.txt"]):
        data = TEXT + f" Copy {i}.".encode()  # different text, so different documents
        started = _create(client, ann, sent, len(data))
        assert started.status_code == 201, (sent, started.text)
        _send_all(client, ann, started.json()["upload_id"], data)
        done = _finish(client, ann, started.json()["upload_id"])
        assert done.status_code == 200, (sent, done.text)
        assert _waiting() == (0, 0), sent
    assert set(_library(client, ann)) == {"ab.txt", "tab.txt"}  # the others have no type to be read as


def test_ordinary_file_names_are_what_people_see_in_their_library(client, people):
    _, ann, _ = people
    names = {
        "Annual report 2024.txt": "Annual report 2024.txt",
        "Café notes – été.txt": "Café notes – été.txt",
        "日本語のメモ.txt": "日本語のメモ.txt",
        "notes.v2.final.txt": "notes.v2.final.txt",
        "C:\\Users\\ann\\From Windows.txt": "From Windows.txt",
    }
    for i, sent in enumerate(names):
        data = TEXT + f" Copy {i}.".encode()  # different text, so five documents
        started = _start(client, ann, name=sent, data=data)
        _send_all(client, ann, started["upload_id"], data)
        assert _finish(client, ann, started["upload_id"]).status_code == 200
    assert set(_library(client, ann)) == set(names.values())


def test_a_name_too_long_for_the_file_system_is_cut_and_keeps_its_suffix(client, people):
    _, ann, _ = people
    sent = "ü" * 251 + ".txt"  # 255 characters, which the request allows, but 506 bytes
    started = _create(client, ann, sent, len(TEXT)).json()
    _send_all(client, ann, started["upload_id"])
    done = _finish(client, ann, started["upload_id"])
    assert done.status_code == 200, done.text
    (name,) = _library(client, ann)
    assert name.endswith(".txt") and sent.startswith(name[:-4]) and len(name.encode()) <= 255
    assert _waiting() == (0, 0)


def test_the_one_request_upload_saves_files_under_the_same_safe_names(client, people):
    _, ann, _ = people
    files = [("files", ("..", b"No name to speak of.")), ("files", ("ü" * 251 + ".txt", TEXT))]
    done = client.post(f"{API}/ingest/files", headers=ann, files=files, data={"reset": "false"})
    assert done.status_code == 200, done.text
    assert [f["path"] for f in done.json()["failures"]] == ["upload.bin"]
    assert done.json()["successes"][0].endswith(".txt")


def test_an_uploaded_file_can_be_told_by_the_folder_it_waited_in(client, people):
    """The website goes by it (``fileOrigin``): it says "Uploaded" there, and shows any other path."""
    _, ann, _ = people
    upload_id = _start(client, ann)["upload_id"]
    _send_all(client, ann, upload_id)
    assert _finish(client, ann, upload_id).status_code == 200
    files = [("files", ("Plants.txt", b"Cacti store water in their stems."))]
    assert client.post(f"{API}/ingest/files", headers=ann, files=files, data={"reset": "false"}).status_code == 200
    paths = [d["source_path"] for d in client.get(f"{API}/documents", headers=ann).json()["documents"]]
    assert len(paths) == 2 and all(re.search(r"[\\/]rag_upload_\w{8}[\\/]", path) for path in paths), paths


# --------------------------------------------------------------------------- #
# Finishing happens once
# --------------------------------------------------------------------------- #


def _documents(client, who):
    return [d["document_name"] for d in client.get(f"{API}/documents", headers=who).json()["documents"]]


def test_finishing_twice_adds_the_file_once(client, people):
    _, ann, _ = people
    upload_id = _start(client, ann)["upload_id"]
    _send_all(client, ann, upload_id)
    assert _finish(client, ann, upload_id).status_code == 200
    again = _finish(client, ann, upload_id)
    assert again.status_code == 404 and again.json()["message"] == "No such upload."
    assert _documents(client, ann) == ["Animals.txt"]


def test_two_finishes_at_the_same_moment_add_the_file_once(client, people, monkeypatch):
    _, ann, _ = people
    upload_id = _start(client, ann)["upload_id"]
    _send_all(client, ann, upload_id)

    # As on two instances of a hosted server: each request has its own lock.
    client.app.dependency_overrides[get_ingest_lock] = lambda: threading.Lock()
    # Neither goes on until both have read every part.
    both_have_read = threading.Barrier(2, timeout=10)
    reads = itertools.count()
    real_scope = uploads.session_scope

    @contextmanager
    def scope():
        with real_scope() as db:
            yield db
        if next(reads) < 2:
            both_have_read.wait()

    monkeypatch.setattr(uploads, "session_scope", scope)
    answers = []
    threads = [threading.Thread(target=lambda: answers.append(_finish(client, ann, upload_id))) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)

    assert sorted(a.status_code for a in answers) == [200, 404], [a.text for a in answers]
    assert [a.json()["message"] for a in answers if a.status_code == 404] == ["No such upload."]
    assert _documents(client, ann) == ["Animals.txt"]
    assert _waiting() == (0, 0)


def test_finishing_while_the_server_is_busy_keeps_the_upload_for_later(client, people, monkeypatch):
    monkeypatch.setattr(uploads, "BUSY_WAIT_SECONDS", 0)
    _, ann, _ = people
    upload_id = _start(client, ann)["upload_id"]
    _send_all(client, ann, upload_id)

    # Another file is being added, and takes a while.
    holding, done_adding = threading.Event(), threading.Event()

    def adding_another_file():
        with client.app.state.ingest_lock:
            holding.set()
            done_adding.wait(timeout=5)

    other = threading.Thread(target=adding_another_file)
    other.start()
    holding.wait()
    busy = _finish(client, ann, upload_id)
    done_adding.set()
    other.join()

    assert busy.status_code == 503
    assert busy.json()["message"] == "The server is busy adding other files. Try again in a few minutes."
    assert _waiting() == (1, len(_parts()))
    assert _finish(client, ann, upload_id).json()["successes"] == ["Animals.txt"]
    assert _waiting() == (0, 0)


# --------------------------------------------------------------------------- #
# Leftovers and large bodies
# --------------------------------------------------------------------------- #


def test_parts_whose_upload_is_gone_are_swept(client, people, monkeypatch):
    _, ann, _ = people
    # What a part that arrived just as its upload was cancelled would leave.
    try:
        with session_scope() as db:
            db.add(UploadPart(upload_id="f" * 32, n=0, data=b"x" * PART))
    except IntegrityError:
        # Postgres refuses a part without its upload outright, so there is
        # never anything to sweep there. SQLite does not check, hence the sweep.
        assert _waiting() == (0, 0)
        return
    assert _waiting() == (0, 1)
    # Anyone's next upload sweeps them, even one that is itself refused.
    monkeypatch.setattr(uploads, "WAITING_UPLOADS", 0)
    assert client.post(UP, headers=ann, json={"filename": "a.txt", "size": 1}).status_code == 429
    assert _waiting() == (0, 0)


def test_a_body_larger_than_a_part_is_refused_without_reading_the_rest(client, people):
    _, ann, _ = people
    upload_id = _start(client, ann)["upload_id"]
    url = f"{UP}/{upload_id}/parts/0"

    # Content-Length says it is too big: refused before any of it is read.
    refused = _send(client, ann, upload_id, 0, b"x" * (PART + 1))
    assert refused.status_code == 413 and refused.json()["message"] == "A part holds up to 1 KB."

    # No Content-Length: refused as soon as more than a part has arrived. httpx's
    # ASGI transport hands the body over a chunk at a time, as a server does.
    chunk, pulled = 16, []

    async def body():
        for i in range(1000):
            pulled.append(i)
            yield b"x" * chunk

    async def send():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=client.app), base_url="http://test") as c:
            return await c.put(url, headers={**ann, "Content-Type": "application/octet-stream"}, content=body())

    streamed = anyio.run(send)
    assert streamed.status_code == 413
    assert len(pulled) <= PART // chunk + 2  # not the 1000 chunks that were on offer
    assert _waiting() == (1, 0)


# --------------------------------------------------------------------------- #
# Hosted mode: the parts may arrive at one instance and be finished by another
# --------------------------------------------------------------------------- #

needs_models = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(),
    reason="run scripts/fetch_models.py first",
)


@needs_models
def test_another_instance_can_finish_what_one_received(tmp_path, monkeypatch, database_url):
    for name, value in {
        "DATABASE_URL": database_url,
        "RAG_STORAGE": "database",
        "RAG_EMBEDDER__ENGINE": "onnx",
        "RAG_SECRET_KEY": "0" * 43 + "=",
        "RAG_APP__PROJECT_ROOT": str(tmp_path / "read-only"),
    }.items():
        monkeypatch.setenv(name, value)
    reset_settings_cache()
    reset_engine()
    reset_secret_store()
    try:
        with TestClient(create_app()) as one, TestClient(create_app()) as two:
            started = _start(one, {})
            for n, part in enumerate(_parts()):
                assert _send(one if n % 2 else two, {}, started["upload_id"], n, part).status_code == 200
            assert two.post(f"{UP}/{started['upload_id']}/finish", json={}).status_code == 200
            assert set(_library(one, {})) == {"Animals.txt"}  # the first instance notices
            assert one.get(f"{API}/status").json()["hosted"] is True
    finally:
        reset_settings_cache()
        reset_engine()
        reset_secret_store()
