"""Adding files in the background, on a server that runs jobs.

The request saves the files and answers 202 with a job. The job waits for the
ingest lock, adds them exactly as the request would have, removes what it
saved, and keeps the outcome for whoever sent them, and for no one else. The
hosted site runs no jobs, so there the request does the work as before.
"""

from __future__ import annotations

import json
import threading
import time

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

import src.api.routes.uploads as uploads
from src.api.app import create_app
from src.config import get_settings, reset_settings_cache
from src.db.models import Upload, UploadPart
from src.db.session import reset_engine, session_scope
from src.jobs import JobFailed, JobRegistry, JobStatus
from src.rag_pipeline import RAGPipeline

API = "/api/v1"
FILES = f"{API}/ingest/files"
JOBS = f"{API}/ingest/jobs"
UP = f"{API}/ingest/uploads"
DIARY = b"Penguins live in Antarctica and eat fish. Camels live in deserts."
UNEXPECTED = "Something went wrong on the server. If it keeps happening, tell the admin and quote the reference."


class FakePipeline:
    """Stands in for the real one: notes what it was given, where, and how many
    files it was adding at once, and answers as ``outcome`` says."""

    def __init__(self, outcome=None, pause: float = 0.0):
        self.outcome = outcome or (lambda paths: {"successes": [str(p) for p in paths], "failures": [], "chunks": 2 * len(paths)})
        self.pause = pause
        self.added: dict = {}
        self.folders: list = []
        self.calls = 0
        self.most_at_once = 0
        self._busy = 0
        self._count = threading.Lock()
        self.corpus_fingerprint = "fingerprint"

    @property
    def settings(self):
        return get_settings()

    def ingest_files(self, paths, reset, owner_id=None, owner_cap=None):
        with self._count:
            self._busy += 1
            self.calls += 1
            self.most_at_once = max(self.most_at_once, self._busy)
        try:
            time.sleep(self.pause)
            self.folders.append(paths[0].parent)
            self.added.update({p.name: p.read_bytes() for p in paths})
            return {"replaced": 0, **self.outcome(paths)}
        finally:
            with self._count:
                self._busy -= 1

    def documents(self, viewer=None):
        return []


@pytest.fixture
def serve(temp_dir, monkeypatch, database_url):
    """Start a server with ``pipeline``: signed-in or open, local or hosted."""
    clients = []

    def _serve(pipeline, *, auth: bool = True, storage: str = "local") -> TestClient:
        monkeypatch.setenv("DATABASE_URL", database_url)
        monkeypatch.setenv("RAG_AUTH__REQUIRED", str(auth).lower())
        monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
        monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(temp_dir))
        monkeypatch.setenv("RAG_STORAGE", storage)
        reset_settings_cache()
        reset_engine()
        client = TestClient(create_app(init_pipeline=False))
        client.__enter__()
        client.app.state.pipeline = pipeline
        clients.append(client)
        return client

    yield _serve
    for client in clients:
        client.__exit__(None, None, None)
    reset_engine()
    reset_settings_cache()


def _signup(client, email):
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": "password1"})
    assert r.status_code == 201
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def _people(client):
    """The admin (first account) and two members."""
    return _signup(client, "admin@example.com"), _signup(client, "ann@example.com"), _signup(client, "bob@example.com")


def _add(client, who=None, *files, background=True, reset=False):
    files = files or (("Diary.txt", DIARY),)
    return client.post(
        FILES, headers=who or {}, files=[("files", f) for f in files],
        data={"reset": str(reset).lower(), "background": str(background).lower()},
    )


def _started(client, who=None, *files, **kwargs) -> str:
    r = _add(client, who, *files, **kwargs)
    assert r.status_code == 202, r.text
    return r.json()["job"]["job_id"]


def _job(client, who, job_id):
    r = client.get(f"{JOBS}/{job_id}", headers=who or {})
    assert r.status_code == 200, r.text
    return r.json()["job"]


def _finished(client, who, job_id, timeout=60.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        job = _job(client, who, job_id)
        if job["status"] in ("succeeded", "failed"):
            return job
        time.sleep(0.02)
    raise AssertionError(f"job {job_id} did not finish")


def _until(check, timeout=10.0):
    deadline = time.time() + timeout
    while not check():
        assert time.time() < deadline, "timed out"
        time.sleep(0.01)


def _waiting():
    with session_scope() as db:
        return db.execute(select(func.count()).select_from(Upload)).scalar_one(), db.execute(select(func.count()).select_from(UploadPart)).scalar_one()


# --------------------------------------------------------------------------- #
# The same work as in the request
# --------------------------------------------------------------------------- #


def test_in_the_background_or_not_the_answer_is_the_same(serve, temp_dir):
    client = serve(RAGPipeline(index_dir=str(temp_dir / "idx")), auth=False)
    files = (
        ("Animals.txt", b"Penguins live in Antarctica and eat fish. Otters use stones as tools."),
        ("Plants.md", b"# Plants\n\nCacti store water in their stems."),
        ("Notes.xyz", b"Nothing reads this."),
    )
    for _ in range(2):  # twice, so that what it replaces is there already, as it is for the job
        direct = _add(client, None, *files, background=False, reset=True)
        assert direct.status_code == 200, direct.text

    started = _add(client, None, *files, reset=True)
    assert started.status_code == 202, started.text
    assert started.json()["job"]["files"] == ["Animals.txt", "Plants.md", "Notes.xyz"]
    job = _finished(client, None, started.json()["job"]["job_id"])

    assert (job["status"], job["message"], job["error"]) == ("succeeded", "Done", None)
    assert job["result"]["request_id"] == started.json()["request_id"]
    same = lambda answer: {k: v for k, v in answer.items() if k != "request_id"}  # noqa: E731
    assert same(job["result"]) == same(direct.json())
    assert job["result"]["successes"] == ["Animals.txt", "Plants.md"]
    assert job["result"]["chunks"] == job["result"]["chunks_replaced"] > 0
    # Said as plainly: about the file by its own name, never the folder it waited in.
    [failure] = job["result"]["failures"]
    assert failure["path"] == "Notes.xyz" and "_upload_" not in failure["reason"]


def test_a_job_waits_for_the_lock_and_never_adds_alongside_anything_else(serve):
    pipeline = FakePipeline(pause=0.2)
    client = serve(pipeline, auth=False)
    lock = client.app.state.ingest_lock

    with lock:  # another file is being added, for as long as this block lasts
        first = _started(client, None, ("a.txt", b"a"))
        second = _started(client, None, ("b.txt", b"b"))
        _until(lambda: _job(client, None, first)["message"] == "Waiting to start")
        assert _job(client, None, first)["status"] == "running"
        assert _job(client, None, second)["status"] == "pending"  # queued behind the first
        time.sleep(0.3)
        assert pipeline.calls == 0

    # A file added in the request at the same time waits its turn as well.
    direct = _add(client, None, ("c.txt", b"c"), background=False)
    assert direct.status_code == 200
    assert [_finished(client, None, j)["status"] for j in (first, second)] == ["succeeded", "succeeded"]
    assert pipeline.calls == 3 and pipeline.most_at_once == 1
    assert sorted(pipeline.added) == ["a.txt", "b.txt", "c.txt"]


# --------------------------------------------------------------------------- #
# Whose it is
# --------------------------------------------------------------------------- #


def _refuse(paths):
    raise ValueError(f"{paths[0]} would take you over your 1,000 passages.")


def test_only_whoever_started_a_job_sees_it_or_its_outcome(serve):
    pipeline = FakePipeline()
    client = serve(pipeline)
    admin, ann, bob = _people(client)
    added = _started(client, ann)
    assert _finished(client, ann, added)["result"]["successes"] == ["Diary.txt"]
    pipeline.outcome = _refuse
    refused = _started(client, ann, ("Secret plans.txt", b"x"))
    assert _finished(client, ann, refused)["error"] == "Secret plans.txt would take you over your 1,000 passages."

    assert [j["job_id"] for j in client.get(JOBS, headers=ann).json()["jobs"]] == [refused, added]
    for someone_else in (bob, admin):
        for job_id in (added, refused):
            r = client.get(f"{JOBS}/{job_id}", headers=someone_else)
            assert r.status_code == 404 and r.json()["message"] == "No such job."
        assert client.get(JOBS, headers=someone_else).json()["jobs"] == []
    assert client.get(JOBS).status_code == 401

    # The admin's list of jobs is of the work on indexes: not even that somebody was adding files at that time is in it.
    build = client.app.state.job_registry.submit("index_build", lambda ctx: {"index_name": "x"})
    hers = _started(client, admin)
    _finished(client, admin, hers)
    for query in ("", "?type=ingest_files", "?limit=1"):
        jobs = client.get(f"{API}/jobs{query}", headers=admin).json()["jobs"]
        assert [job["id"] for job in jobs] == ([] if "type" in query else [build.id])
    for job_id in (added, refused, hers):
        for path in (f"/jobs/{job_id}", f"/jobs/{job_id}/stream"):
            r = client.get(API + path, headers=admin)
            assert (r.status_code, r.json()["message"]) == (404, f"No such job: {job_id}")


def test_the_admin_cannot_stop_someone_elses_job(serve):
    pipeline = FakePipeline()
    client = serve(pipeline)
    admin, ann, _ = _people(client)
    with client.app.state.ingest_lock:
        first = _started(client, ann)
        waiting = _started(client, ann, ("Later.txt", b"later"))
        for job_id in (first, waiting):
            assert client.post(f"{API}/jobs/{job_id}/cancel", headers=admin).status_code == 404
    assert [_finished(client, ann, j)["status"] for j in (first, waiting)] == ["succeeded", "succeeded"]
    assert sorted(pipeline.added) == ["Diary.txt", "Later.txt"]
    assert not any(folder.exists() for folder in pipeline.folders)


def test_on_a_server_without_sign_in_anyone_may_follow_a_job_but_only_one_adding_files(serve):
    client = serve(FakePipeline(), auth=False)
    job_id = _started(client)
    assert _finished(client, None, job_id)["status"] == "succeeded"
    assert [j["job_id"] for j in client.get(JOBS).json()["jobs"]] == [job_id]

    build = client.app.state.job_registry.submit("index_build", lambda ctx: {"index_name": "x"})
    assert client.get(f"{JOBS}/{build.id}").status_code == 404
    assert [j["job_id"] for j in client.get(JOBS).json()["jobs"]] == [job_id]


def test_jobs_finished_over_an_hour_ago_are_not_listed(serve):
    client = serve(FakePipeline(), auth=False)
    old, recent = _started(client), _started(client)
    for job_id in (old, recent):
        _finished(client, None, job_id)
    client.app.state.job_registry.get(old).finished_at = time.time() - 61 * 60
    assert [j["job_id"] for j in client.get(JOBS).json()["jobs"]] == [recent]


# --------------------------------------------------------------------------- #
# What is left behind
# --------------------------------------------------------------------------- #


def _unreadable(paths):
    return {"successes": [], "failures": [{"path": str(p), "reason": f"LoaderError: No loader registered for {p}"} for p in paths], "chunks": 0}


def _crash(paths):
    raise RuntimeError(f"index file {paths[0]} is corrupt")


@pytest.mark.parametrize("outcome, status, failures, error", [
    (None, "succeeded", [], None),
    (_unreadable, "succeeded", [{"path": "Diary.txt", "reason": "No loader registered for Diary.txt"}], None),
    (_refuse, "failed", None, "Diary.txt would take you over your 1,000 passages."),
    (_crash, "failed", None, UNEXPECTED),
])
def test_the_saved_files_are_removed_whatever_happens(serve, outcome, status, failures, error):
    pipeline = FakePipeline(outcome)
    client = serve(pipeline, auth=False)
    job = _finished(client, None, _started(client))

    assert (job["status"], job["error"]) == (status, error)
    assert (job["result"] or {}).get("failures") == failures
    [folder] = pipeline.folders
    assert pipeline.added == {"Diary.txt": DIARY}
    assert not folder.exists()


# --------------------------------------------------------------------------- #
# Files sent in parts
# --------------------------------------------------------------------------- #


def _upload(client, who, name="Animals.txt", data=DIARY):
    started = client.post(UP, headers=who, json={"filename": name, "size": len(data)}).json()
    size = started["part_size"]
    for n in range(started["parts"]):
        sent = client.put(f"{UP}/{started['upload_id']}/parts/{n}", headers={**who, "Content-Type": "application/octet-stream"}, content=data[n * size:(n + 1) * size])
        assert sent.status_code == 200
    return started["upload_id"]


def test_an_upload_finished_in_the_background_is_added_once(serve, monkeypatch):
    monkeypatch.setattr(uploads, "PART_BYTES", 16)
    pipeline = FakePipeline()
    client = serve(pipeline)
    _, ann, _ = _people(client)
    upload_id = _upload(client, ann)

    with client.app.state.ingest_lock:  # the job cannot start adding yet
        started = client.post(f"{UP}/{upload_id}/finish", headers=ann, json={"background": True})
        assert started.status_code == 202, started.text
        assert started.json()["job"]["files"] == ["Animals.txt"]
        # Taken before the answer: nothing is left to finish a second time, in the background or not.
        assert _waiting() == (0, 0)
        for again in ({"background": True}, {}):
            r = client.post(f"{UP}/{upload_id}/finish", headers=ann, json=again)
            assert r.status_code == 404 and r.json()["message"] == "No such upload."

    job = _finished(client, ann, started.json()["job"]["job_id"])
    assert job["result"]["successes"] == ["Animals.txt"]
    assert pipeline.calls == 1 and pipeline.added == {"Animals.txt": DIARY}
    assert not pipeline.folders[0].exists()


# --------------------------------------------------------------------------- #
# The hosted site
# --------------------------------------------------------------------------- #


def test_the_hosted_site_ignores_background_and_answers_in_the_request(serve, monkeypatch):
    monkeypatch.setattr(uploads, "PART_BYTES", 16)
    pipeline = FakePipeline()
    client = serve(pipeline, auth=False, storage="database")
    assert getattr(client.app.state, "job_registry", None) is None

    direct = _add(client)
    assert direct.status_code == 200 and direct.json()["successes"] == ["Diary.txt"]
    finished = client.post(f"{UP}/{_upload(client, {})}/finish", json={"background": True})
    assert finished.status_code == 200 and finished.json()["successes"] == ["Animals.txt"]
    assert pipeline.calls == 2 and not any(folder.exists() for folder in pipeline.folders)
    assert client.get(JOBS).json()["jobs"] == []
    assert client.get(f"{JOBS}/job_0123456789ab").status_code == 404


# --------------------------------------------------------------------------- #
# The registry underneath
# --------------------------------------------------------------------------- #


def _terminal(job, timeout=5.0):
    _until(lambda: job.status.is_terminal, timeout)
    return job


def test_jobs_in_a_queue_run_one_at_a_time_and_leave_the_pool_free():
    registry = JobRegistry(max_workers=1)
    release = threading.Event()
    ran = []

    def wait(ctx, name):
        ran.append(name)
        release.wait(5)
        return name

    try:
        first = registry.submit("adding", wait, queue="adding", name="first")
        second = registry.submit("adding", wait, queue="adding", name="second")
        build = registry.submit("index_build", lambda ctx: "built")
        assert _terminal(build).result == "built"  # the pool's only thread was free
        _until(lambda: ran == ["first"])
        assert second.status == JobStatus.PENDING
        release.set()
        assert [_terminal(j).result for j in (first, second)] == ["first", "second"]
    finally:
        release.set()
        registry.shutdown()


def test_a_personal_job_keeps_its_outcome_out_of_the_shared_views():
    registry = JobRegistry()

    def fail(ctx):
        raise JobFailed("Diary.txt could not be read.")

    try:
        done = _terminal(registry.submit("adding", lambda ctx: {"successes": ["Diary.txt"]}, owner="ann", private={"files": ["Diary.txt"]}))
        failed = _terminal(registry.submit("adding", fail, owner="ann", private={"files": ["Diary.txt"]}))
        assert done.result == {"successes": ["Diary.txt"]}
        assert (failed.status, failed.error) == (JobStatus.FAILED, "Diary.txt could not be read.")
        for job in (done, failed):
            shared = json.dumps([job.to_dict(include_history=True), list(job.stream())])
            assert "Diary" not in shared

        held = threading.Event()
        waiting = registry.submit("adding", lambda ctx: held.wait(5), owner="ann", private={})
        assert registry.cancel(waiting.id) is False and not waiting.cancel_requested
        held.set()
        assert _terminal(waiting).status == JobStatus.SUCCEEDED
    finally:
        registry.shutdown()
