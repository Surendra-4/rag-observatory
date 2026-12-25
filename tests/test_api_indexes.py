"""
API tests for the index + jobs routes. Uses a real (small) pipeline
so /indexes create → background build job → /jobs status works end-to-end.
"""

from __future__ import annotations

import json
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.api.dependencies import (
    get_index_manager,
    get_job_registry,
    get_pipeline,
    get_runtime_config,
)
from src.cache.memory import MemoryCache
from src.cache.safe import SafeCache
from src.config import Settings, get_settings
from src.faiss_store import FAISSVectorStore
from src.indexing import IndexManager, IndexRegistry
from src.jobs import JobRegistry, index_jobs
from src.rag_pipeline import RAGPipeline
from src.runtime_config import RuntimeConfigStore

GOLDEN_DOCS = [
    "Photosynthesis converts light energy into chemical energy in chloroplasts.",
    "Mitochondria generate ATP via oxidative phosphorylation in eukaryotic cells.",
    "Reciprocal rank fusion combines ranked lists from multiple retrievers.",
    "BM25 is a sparse keyword retrieval algorithm based on TF-IDF.",
    "Vector embeddings map text to a continuous high-dimensional space.",
]


@pytest.fixture(scope="module")
def pipeline(tmp_path_factory) -> RAGPipeline:
    persist = tmp_path_factory.mktemp("idx_api_pipeline")
    rag = RAGPipeline(index_dir=str(persist), enable_cache=False)
    rag.ingest_documents(GOLDEN_DOCS)
    return rag


@pytest.fixture
def client(pipeline, tmp_path) -> Iterator[TestClient]:
    pipeline.activate_default_index()  # shared by every test here: an earlier one may have left its index live
    manager = IndexManager(
        registry=IndexRegistry(path=tmp_path / "reg.json"),
        indices_root=tmp_path / "named",
    )
    jobs = JobRegistry(max_workers=2)
    runtime = RuntimeConfigStore(Settings(), path=tmp_path / "runtime.json")

    app = create_app(init_pipeline=False)
    app.dependency_overrides[get_pipeline] = lambda: pipeline
    app.dependency_overrides[get_index_manager] = lambda: manager
    app.dependency_overrides[get_job_registry] = lambda: jobs
    app.dependency_overrides[get_runtime_config] = lambda: runtime
    with TestClient(app) as c:
        c._manager = manager  # type: ignore[attr-defined]
        c._jobs = jobs        # type: ignore[attr-defined]
        yield c
    app.dependency_overrides.clear()
    jobs.shutdown(wait=False)


@pytest.fixture
def library(client, tmp_path) -> RAGPipeline:
    """A library for one test to change, served in place of the shared one."""
    own = RAGPipeline(index_dir=str(tmp_path / "library"), enable_cache=False)
    own.ingest_documents(GOLDEN_DOCS[:3])
    client.app.dependency_overrides[get_pipeline] = lambda: own
    return own


def _wait_job(client, job_id, timeout=20):
    deadline = time.time() + timeout
    while time.time() < deadline:
        r = client.get(f"/api/v1/jobs/{job_id}")
        if r.json()["job"]["status"] in ("succeeded", "failed", "cancelled"):
            return r.json()["job"]
        time.sleep(0.05)
    raise AssertionError("job did not finish in time")


def _build(client, name, **body):
    r = client.post("/api/v1/indexes", json={"name": name, "index_type": "flat", **body})
    assert r.status_code == 202, r.json()
    return _wait_job(client, r.json()["job_id"])


@contextmanager
def _rebuilding(client, monkeypatch, name, **body) -> Iterator[str]:
    """While this block runs, a rebuild of ``name`` has written its files and not
    ended. Gives its job; it goes on when the block is left."""
    manager = client._manager
    build_store = manager._build_store
    written, go_on = threading.Event(), threading.Event()

    def build_store_and_wait(profile, *, persist_directory):
        store = build_store(profile, persist_directory=persist_directory)
        add_documents = store.add_documents

        def add_and_wait(**kwargs):
            add_documents(**kwargs)
            written.set()
            assert go_on.wait(timeout=20)

        store.add_documents = add_and_wait
        return store

    with monkeypatch.context() as patch:
        patch.setattr(manager, "_build_store", build_store_and_wait)
        r = client.post("/api/v1/indexes", json={"name": name, "index_type": "flat", "overwrite": True, **body})
        assert r.status_code == 202, r.json()
        try:
            assert written.wait(timeout=20)
            yield r.json()["job_id"]
        finally:
            go_on.set()


def _vectors_in_use(pipeline) -> int:
    return pipeline.vector_store.get_stats()["total_documents"]


# --------------------------------------------------------------------------- #
# Recipes
# --------------------------------------------------------------------------- #


def test_list_recipes(client):
    r = client.get("/api/v1/indexes/recipes")
    assert r.status_code == 200
    ids = {rec["id"] for rec in r.json()["recipes"]}
    assert {"flat", "hnsw", "ivf_pq", "opq_ivf_pq"} <= ids


def test_list_recipes_basic_mode(client):
    r = client.get("/api/v1/indexes/recipes", params={"mode": "basic"})
    ids = {rec["id"] for rec in r.json()["recipes"]}
    assert ids == {"flat", "hnsw", "ivf", "pq"}


def test_validate_recipe_ok(client):
    r = client.post("/api/v1/indexes/recipes/validate",
                    json={"recipe": "ivf_pq", "params": {"nlist": 64, "pq_m": 8}, "dim": 384,
                          "n_vectors": 5000})
    assert r.status_code == 200
    v = r.json()["validation"]
    assert v["ok"] is True
    assert v["estimate"]["memory_bytes"] > 0


def test_validate_recipe_reports_errors(client):
    r = client.post("/api/v1/indexes/recipes/validate",
                    json={"recipe": "pq", "params": {"pq_m": 7}, "dim": 384})
    v = r.json()["validation"]
    assert v["ok"] is False
    assert any(e["field"] == "pq_m" for e in v["errors"])


def test_a_dimension_no_model_here_makes_is_not_checked(client):
    """FAISS makes the table of codes for it when it is asked whether it would."""
    asked = {"recipe": "pq", "params": {"pq_m": 8, "pq_nbits": 1}}
    assert client.post("/api/v1/indexes/recipes/validate", json={**asked, "dim": 4096}).status_code == 200
    assert client.post("/api/v1/indexes/recipes/validate", json={**asked, "dim": 4104}).status_code == 422


# --------------------------------------------------------------------------- #
# Build → job → list/switch/delete
# --------------------------------------------------------------------------- #


def test_create_index_runs_as_job(client):
    r = client.post("/api/v1/indexes", json={
        "name": "flat_idx", "backend": "faiss", "index_type": "flat", "make_active": True,
    })
    assert r.status_code == 202
    job_id = r.json()["job_id"]

    job = _wait_job(client, job_id)
    assert job["status"] == "succeeded"
    assert job["result"]["index_name"] == "flat_idx"
    assert job["result"]["num_vectors"] == len(GOLDEN_DOCS)

    # It now appears in the listing and is active.
    r2 = client.get("/api/v1/indexes")
    names = {i["name"] for i in r2.json()["indexes"]}
    assert "flat_idx" in names
    assert r2.json()["active"] == "flat_idx"


def test_create_index_reuses_ingest_embeddings(client, pipeline, monkeypatch):
    """The build must reuse the ingest-time vectors (no re-embedding) and the
    resulting index must still switch + search correctly."""
    calls = {"n": 0}
    real_encode = pipeline.embedder.encode

    def counting_encode(*a, **k):
        calls["n"] += 1
        return real_encode(*a, **k)

    monkeypatch.setattr(pipeline.embedder, "encode", counting_encode)

    jid = client.post("/api/v1/indexes",
                      json={"name": "reuse_idx", "index_type": "flat"}).json()["job_id"]
    job = _wait_job(client, jid)
    assert job["status"] == "succeeded"
    assert job["result"]["num_vectors"] == len(GOLDEN_DOCS)
    # Phase 1 (re-embed) was skipped → the embedder was never invoked by the build.
    assert calls["n"] == 0

    # The reused-embedding index is self-consistent: it switches in and serves
    # the same chunk-id space as the default store.
    client.post("/api/v1/indexes/activate-default")
    before = client.post("/api/v1/search", json={"query": "reciprocal rank fusion", "k": 3}).json()
    assert client.post("/api/v1/indexes/reuse_idx/switch").status_code == 200
    after = client.post("/api/v1/search", json={"query": "reciprocal rank fusion", "k": 3}).json()
    assert after["results"][0]["chunk_id"] == before["results"][0]["chunk_id"]
    client.post("/api/v1/indexes/activate-default")


def test_create_index_falls_back_to_reembedding(client, pipeline, monkeypatch):
    """When the cached vectors can't be retrieved, the build re-embeds the
    corpus and still succeeds."""
    monkeypatch.setattr(pipeline, "get_corpus_embeddings", lambda ids: None)
    calls = {"n": 0}
    real_encode = pipeline.embedder.encode

    def counting_encode(*a, **k):
        calls["n"] += 1
        return real_encode(*a, **k)

    monkeypatch.setattr(pipeline.embedder, "encode", counting_encode)

    jid = client.post("/api/v1/indexes",
                      json={"name": "fallback_idx", "index_type": "flat"}).json()["job_id"]
    job = _wait_job(client, jid)
    assert job["status"] == "succeeded"
    assert job["result"]["num_vectors"] == len(GOLDEN_DOCS)
    # Re-embed path ran → the embedder was invoked at least once during the build.
    assert calls["n"] >= 1


def test_create_index_no_corpus_400(client, tmp_path):
    # A fresh pipeline with nothing ingested.
    empty = RAGPipeline(index_dir=str(tmp_path / "empty"), enable_cache=False)
    client.app.dependency_overrides[get_pipeline] = lambda: empty
    r = client.post("/api/v1/indexes", json={"name": "x", "index_type": "flat"})
    assert r.status_code == 400


@pytest.mark.parametrize("index_type, params, setting, says", [
    ("pq", {"pq_m": 7}, "pq_m", "must divide"),                  # 384 is not divisible by 7
    ("ivf", {}, "nlist", "Set nlist to 5 or less"),              # five passages cannot make 100 cells
    ("ivf", {"nlist": "many"}, "nlist", "Cells (nlist) must be a whole number."),
    ("pq", {"pq_m": 0}, "pq_m", "must be from 1 to 96, not 0"),
    ("hnsw", {"M": float("inf")}, "M", "must be a whole number"),  # what 1e400 is read as
    ("hnsw", {"efConstrution": 400}, "efConstrution", "has no setting called 'efConstrution'"),
    ("bogus", {}, "recipe", "no recipe called 'bogus'"),
])
def test_a_refused_recipe_says_why_in_words(client, index_type, params, setting, says):
    body = json.dumps({"name": "bad", "index_type": index_type, "build_params": params}).replace("Infinity", "1e400")
    r = client.post("/api/v1/indexes", content=body, headers={"Content-Type": "application/json"})
    assert r.status_code == 400
    body = r.json()
    assert body["code"] == "recipe_invalid"
    assert says in body["message"] and "{" not in body["message"]
    assert [e["field"] for e in body["details"]["recipe_errors"]] == [setting]
    assert client.get("/api/v1/jobs").json()["jobs"] == []


def test_an_index_is_listed_with_the_settings_it_was_built_with(client):
    """The defaults too, and each as what it is: one that shapes the index, or one a search goes by."""
    sent = {"M": 8, "efSearch": 32}
    assert _build(client, "listed", index_type="hnsw", build_params=sent, search_params=sent)["status"] == "succeeded"
    index = client.get("/api/v1/indexes/listed").json()["index"]
    assert (index["build_params"], index["search_params"]) == ({"M": 8, "efConstruction": 200}, {"efSearch": 32})


def test_an_index_in_chromadb_is_not_checked_as_a_faiss_recipe(client):
    # Too few passages for FAISS's cells, and a setting that ChromaDB has no use for.
    job = _build(client, "in_chromadb", backend="chromadb", index_type="ivf", build_params={"nlist": 100})
    assert job["status"] == "succeeded"
    index = client.get("/api/v1/indexes/in_chromadb").json()["index"]
    assert index["build_params"] == index["search_params"] == {}


@pytest.mark.parametrize("name", ["my index", "../up", "-first", "naïve", "abc\n"])
def test_an_unusable_name_is_refused_before_anything_is_built(client, name):
    r = client.post("/api/v1/indexes", json={"name": name, "index_type": "flat"})
    assert r.status_code == 400
    assert "letters" in r.json()["message"] and "^" not in r.json()["message"]
    assert client.get("/api/v1/jobs").json()["jobs"] == []


@pytest.mark.parametrize("overwrite", [False, True])
def test_a_name_that_differs_only_in_case_is_taken(client, overwrite):
    """On macOS and Windows both would be one folder, and deleting one would take the other's files."""
    _build(client, "Mine")
    r = client.post("/api/v1/indexes", json={"name": "mine", "index_type": "flat", "overwrite": overwrite})
    assert r.status_code == 409 and "'Mine'" in r.json()["message"]
    assert [i["name"] for i in client.get("/api/v1/indexes").json()["indexes"]] == ["Mine"]
    assert _build(client, "Mine", overwrite=True)["status"] == "succeeded"  # its own name is


def test_switch_and_delete_index(client):
    # Build two indexes.
    for name in ("idx_a", "idx_b"):
        jid = client.post("/api/v1/indexes",
                          json={"name": name, "index_type": "flat"}).json()["job_id"]
        _wait_job(client, jid)

    r = client.post("/api/v1/indexes/idx_b/switch")
    assert r.status_code == 200
    assert r.json()["active"] == "idx_b"

    r = client.request("DELETE", "/api/v1/indexes/idx_a")
    assert r.status_code == 200
    assert r.json()["action"] == "deleted"
    names = {i["name"] for i in client.get("/api/v1/indexes").json()["indexes"]}
    assert "idx_a" not in names


def test_get_unknown_index_404(client):
    assert client.get("/api/v1/indexes/ghost").status_code == 404


# --------------------------------------------------------------------------- #
# "Active" means the index that answers
# --------------------------------------------------------------------------- #


def test_make_active_puts_the_new_index_live(client, pipeline):
    job = _build(client, "asked_for", make_active=True)
    assert job["status"] == "succeeded" and job["result"]["made_active"] is True
    assert pipeline.active_index_name == "asked_for"
    assert Path(pipeline.vector_store.persist_directory).name == "asked_for"  # not only its name: its vectors
    assert client.get("/api/v1/status").json()["active_index_name"] == "asked_for"
    assert client.get("/api/v1/indexes").json()["active"] == "asked_for"
    found = client.post("/api/v1/search", json={"query": "reciprocal rank fusion", "k": 3}).json()
    assert "rank fusion" in found["results"][0]["text"]


def _reported_active(client):
    """The name of the live index, which every route that tells it must agree on."""
    names = {
        client.get("/api/v1/indexes").json()["active"],
        client.get("/api/v1/status").json()["active_index_name"],
        client.get("/api/v1/metrics/indexes").json()["active_index"],
    }
    assert len(names) == 1, names
    return names.pop()


def test_only_the_index_that_answers_is_reported_active(client, pipeline):
    for name in ("first", "second"):
        assert _build(client, name)["result"]["made_active"] is False
        assert _reported_active(client) is None  # built, and nothing searches it

    assert client.post("/api/v1/indexes/second/switch").json()["active"] == "second"
    assert _reported_active(client) == "second"
    # Back to the default index, not over to the other named one.
    assert client.delete("/api/v1/indexes/second").json()["active"] is None
    assert _reported_active(client) is None


def test_an_index_that_went_stale_while_it_was_built_is_kept_but_not_put_live(client, library, monkeypatch):
    manager = client._manager
    create_index = manager.create_index

    def create_index_while_a_file_is_added(*args, **kwargs):
        profile = create_index(*args, **kwargs)
        library.ingest_documents(["A file added while the index was being built."], reset=False)
        return profile

    monkeypatch.setattr(manager, "create_index", create_index_while_a_file_is_added)
    job = _build(client, "stale", make_active=True)
    assert job["status"] == "succeeded"
    assert job["result"]["made_active"] is False
    assert "library changed" in job["result"]["not_active_because"]
    assert "library changed" in job["message"]  # what the list of jobs shows
    assert manager.registry.exists("stale") and library.active_index_name is None


def test_an_index_that_misses_a_file_added_while_the_passages_were_read_does_not_count_as_current(client, library, monkeypatch):
    read = library.iter_chunk_records

    def read_just_before_a_file_is_added():
        records = read()
        library.ingest_documents(["A file added right after the passages were read."], reset=False)
        return records

    monkeypatch.setattr(library, "iter_chunk_records", read_just_before_a_file_is_added)
    job = _build(client, "misses_one", make_active=True)
    assert job["result"]["num_vectors"] == 3 and job["result"]["made_active"] is False
    report = client.get("/api/v1/indexes/misses_one/compatibility").json()["report"]
    assert [issue["field"] for issue in report["issues"]] == ["corpus_fingerprint"]
    assert library.active_index_name is None


def test_an_index_that_is_being_built_again_by_the_time_it_should_go_live_is_not_put_live(client, pipeline, monkeypatch):
    measure_index = index_jobs.measure_index

    def measure_while_the_next_build_begins(*args, **kwargs):
        client._manager._start_writing("twice", overwrite=True)
        return measure_index(*args, **kwargs)

    monkeypatch.setattr(index_jobs, "measure_index", measure_while_the_next_build_begins)
    job = _build(client, "twice", make_active=True)
    assert job["status"] == "succeeded" and job["result"]["made_active"] is False
    assert "is being built right now" in job["result"]["not_active_because"]
    assert pipeline.active_index_name is None


@pytest.mark.parametrize("lost", ["index.faiss", "index.json"])
def test_an_index_that_lost_a_file_does_not_go_live(client, pipeline, lost):
    """With one of its two files it opened as an empty index, and searches went on by words alone."""
    _build(client, "halved")
    folder = client._manager.index_dir("halved")
    (folder / lost).unlink()
    r = client.post("/api/v1/indexes/halved/switch")
    assert r.status_code == 404
    assert "Build it again" in r.json()["message"] and str(folder.parent) not in r.json()["message"]
    assert pipeline.active_index_name is None and _vectors_in_use(pipeline) == len(GOLDEN_DOCS)


def test_an_index_that_holds_another_number_of_vectors_than_it_was_built_with_does_not_go_live(client, pipeline):
    _build(client, "emptied")
    folder = client._manager.index_dir("emptied")
    for file in ("index.faiss", "index.json"):  # as after a delete that was cut short
        (folder / file).unlink()
    assert client.post("/api/v1/indexes/emptied/switch").status_code == 404
    assert pipeline.active_index_name is None


# --------------------------------------------------------------------------- #
# A rebuild takes the old index's place only once it works
# --------------------------------------------------------------------------- #


def test_a_backend_that_does_not_exist_is_refused_and_the_index_stays(client, pipeline):
    _build(client, "kept")
    r = client.post("/api/v1/indexes", json={"name": "kept", "backend": "fiass", "index_type": "flat", "overwrite": True})
    assert r.status_code == 422
    assert len(client.get("/api/v1/jobs").json()["jobs"]) == 1  # the one that built it
    assert client.post("/api/v1/indexes/kept/switch").status_code == 200
    assert _vectors_in_use(pipeline) == len(GOLDEN_DOCS)


def test_a_rebuild_that_fails_leaves_the_old_index_as_it_was(client, pipeline, monkeypatch):
    _build(client, "kept")
    before = client._manager.registry.get("kept")

    def disk_full(self):
        raise OSError(28, "No space left on device")

    with monkeypatch.context() as patch:
        patch.setattr(FAISSVectorStore, "_persist", disk_full)
        assert _build(client, "kept", index_type="hnsw", overwrite=True)["status"] == "failed"
    assert client._manager.registry.get("kept") is before
    assert client.post("/api/v1/indexes/kept/switch").status_code == 200
    assert _vectors_in_use(pipeline) == len(GOLDEN_DOCS)


def test_a_cancelled_rebuild_changes_nothing(client, pipeline, monkeypatch):
    _build(client, "kept")
    before = client._manager.registry.get("kept")
    with _rebuilding(client, monkeypatch, "kept", index_type="hnsw", make_active=True) as job_id:
        assert client.post(f"/api/v1/jobs/{job_id}/cancel").status_code == 200
    assert _wait_job(client, job_id)["status"] == "cancelled"
    assert client._manager.registry.get("kept") is before and pipeline.active_index_name is None
    assert client.post("/api/v1/indexes/kept/switch").status_code == 200
    assert _vectors_in_use(pipeline) == len(GOLDEN_DOCS)


def test_a_build_cancelled_while_it_is_measured_does_not_go_live(client, pipeline, monkeypatch):
    measure_index = index_jobs.measure_index

    def cancel_and_measure(*args, **kwargs):
        [job] = client._jobs.list_jobs()
        assert client._jobs.cancel(job.id)
        return measure_index(*args, **kwargs)

    monkeypatch.setattr(index_jobs, "measure_index", cancel_and_measure)
    assert _build(client, "cancelled", make_active=True)["status"] == "cancelled"
    assert pipeline.active_index_name is None
    assert client._manager.registry.exists("cancelled")  # it was built by then


# --------------------------------------------------------------------------- #
# What an index works out goes with the account it was worked out for
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("ask", [
    ("/api/v1/indexes", {"name": "of_ann", "index_type": "flat"}),
    ("/api/v1/indexes/benchmark", {"recipes": ["flat"], "k": 3, "persist": False}),
], ids=["build", "benchmark"])
@pytest.mark.parametrize("stored", [True, False], ids=["stored vectors", "vectors worked out again"])
def test_no_vector_of_an_index_stays_cached_when_its_owner_is_deleted(client, tmp_path, monkeypatch, ask, stored):
    cache = MemoryCache()
    library = RAGPipeline(index_dir=str(tmp_path / "cached"), cache=SafeCache(cache), enable_cache=True)
    library.ingest_documents(["Ann keeps a private note on penguins."], owner_id="ann")
    client.app.dependency_overrides[get_pipeline] = lambda: library
    if not stored:
        monkeypatch.setattr(library, "get_corpus_embeddings", lambda ids: None)
    path, body = ask
    assert _wait_job(client, client.post(path, json=body).json()["job_id"])["status"] == "succeeded"

    assert any(key.startswith("rag:emb:") for key in cache._store)  # from adding the file
    library.forget_account("ann")
    assert [key for key in cache._store if key.startswith("rag:emb:")] == []


# --------------------------------------------------------------------------- #
# Compatibility
# --------------------------------------------------------------------------- #


def test_compatibility_reuse_for_matching_index(client):
    jid = client.post("/api/v1/indexes",
                      json={"name": "compat_idx", "index_type": "hnsw"}).json()["job_id"]
    _wait_job(client, jid)
    r = client.get("/api/v1/indexes/compat_idx/compatibility")
    assert r.status_code == 200
    report = r.json()["report"]
    # Built over the same corpus with the same embedder → reusable, and a
    # switch will succeed. "Check" and "Use" must agree.
    assert report["compatible"] is True
    assert report["action"] == "reuse"


# --------------------------------------------------------------------------- #
# The live index can't be pulled out from under retrieval
# --------------------------------------------------------------------------- #


def test_deleting_or_overwriting_the_live_index(client, pipeline):
    body = {"name": "live_idx", "index_type": "flat"}
    _wait_job(client, client.post("/api/v1/indexes", json=body).json()["job_id"])
    assert client.post("/api/v1/indexes/live_idx/switch").status_code == 200

    assert client.post("/api/v1/indexes", json={**body, "overwrite": True}).status_code == 409

    assert client.delete("/api/v1/indexes/live_idx").status_code == 200
    assert pipeline.active_index_name is None


def test_an_index_being_rebuilt_cannot_be_used_deleted_or_exported(client, pipeline, monkeypatch):
    _build(client, "busy_idx")
    with _rebuilding(client, monkeypatch, "busy_idx") as job_id:
        for method, path in (("POST", "busy_idx/switch"), ("DELETE", "busy_idx"), ("POST", "busy_idx/export")):
            r = client.request(method, f"/api/v1/indexes/{path}")
            assert r.status_code == 409, (path, r.json())
            assert r.json()["message"] == "Index 'busy_idx' is being built right now. Try again when that has finished."
        assert pipeline.active_index_name is None
    assert _wait_job(client, job_id)["status"] == "succeeded"

    assert client.post("/api/v1/indexes/busy_idx/switch").status_code == 200
    assert _vectors_in_use(pipeline) == len(GOLDEN_DOCS)
    assert client.delete("/api/v1/indexes/busy_idx").status_code == 200
    assert pipeline.active_index_name is None


def test_server_start_removes_only_what_a_stop_left_behind(monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings().app, "project_root", tmp_path)
    named = tmp_path / "indices" / "named"
    unfinished = f".unfinished.{'0' * 32}.aside"  # a build that was still being written
    for folder in (unfinished, "marked", "unlisted"):
        (named / folder).mkdir(parents=True)
        (named / folder / "index.json").write_text('{"documents": ["secret"]}')
    (named / ".marked.forgotten").touch()         # an earlier version's sign of the same

    with TestClient(create_app(init_pipeline=False)) as c:
        assert isinstance(c.app.state.index_manager, IndexManager)  # type: ignore[attr-defined]
        assert [p.name for p in named.iterdir()] == ["unlisted"]  # not in the registry, but whole


# --------------------------------------------------------------------------- #
# Jobs API
# --------------------------------------------------------------------------- #


def test_jobs_list_and_get(client):
    jid = client.post("/api/v1/indexes",
                      json={"name": "for_jobs", "index_type": "flat"}).json()["job_id"]
    _wait_job(client, jid)

    r = client.get("/api/v1/jobs")
    assert r.status_code == 200
    assert any(j["id"] == jid for j in r.json()["jobs"])

    r2 = client.get(f"/api/v1/jobs/{jid}")
    assert r2.status_code == 200
    assert "history" in r2.json()["job"]


def test_job_stream_sse(client):
    jid = client.post("/api/v1/indexes",
                      json={"name": "for_stream", "index_type": "flat"}).json()["job_id"]
    r = client.get(f"/api/v1/jobs/{jid}/stream")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")
    assert "event: done" in r.text


def test_cancel_unknown_job_404(client):
    assert client.post("/api/v1/jobs/nope/cancel").status_code == 404


# --------------------------------------------------------------------------- #
# Benchmark
# --------------------------------------------------------------------------- #


def test_benchmark_recipes_runs_as_job(client):
    r = client.post("/api/v1/indexes/benchmark",
                    json={"recipes": ["flat", "hnsw"], "k": 3, "persist": False})
    assert r.status_code == 202
    job = _wait_job(client, r.json()["job_id"])
    assert job["status"] == "succeeded"
    recipes = {res["recipe"] for res in job["result"]["results"]}
    assert recipes == {"flat", "hnsw"}
    # Flat is exact → perfect recall on the self-retrieval benchmark.
    flat = next(res for res in job["result"]["results"] if res["recipe"] == "flat")
    assert flat["recall_at_k"] == 1.0


@pytest.mark.parametrize("bad, says", [
    ({"pq": {"pq_m": 0}}, "must be from 1 to 96, not 0"),
    ({"pq": {"pq_m": float("inf")}}, "must be a whole number"),
    ({"pq": {"pq_bits": 4}}, "no setting called 'pq_bits'"),
], ids=["out of range", "not a number", "misspelt"])
def test_one_bad_recipe_does_not_lose_the_comparison(client, bad, says):
    body = json.dumps({"recipes": ["flat", "pq", "hnsw"], "k": 3, "persist": False, "params": bad}).replace("Infinity", "1e400")
    r = client.post("/api/v1/indexes/benchmark", content=body, headers={"Content-Type": "application/json"})
    job = _wait_job(client, r.json()["job_id"])
    assert job["status"] == "succeeded", job["error"]
    assert [result["recipe"] for result in job["result"]["results"]] == ["flat", "hnsw"]
    [skipped] = job["result"]["skipped"]
    assert skipped["recipe"] == "pq" and says in skipped["reason"]


def test_a_benchmark_measures_the_stored_vectors(client, pipeline, monkeypatch):
    """Working them out again takes most of its time, and the library has them."""
    def encode(*args, **kwargs):
        raise AssertionError("worked out a vector the library has")

    monkeypatch.setattr(pipeline.embedder, "encode", encode)
    r = client.post("/api/v1/indexes/benchmark", json={"recipes": ["flat"], "k": 3, "persist": False})
    assert _wait_job(client, r.json()["job_id"])["status"] == "succeeded"


@pytest.mark.parametrize("path", ["absolute", "relative"])
def test_the_request_id_never_says_where_a_benchmark_works(client, tmp_path, monkeypatch, path):
    """Anyone who may ask for one sends that header, and the benchmark writes and removes folders."""
    root = tmp_path / "server"
    monkeypatch.setattr(get_settings().app, "project_root", root)
    theirs = tmp_path / "theirs"
    (theirs / "bench_flat").mkdir(parents=True)
    (theirs / "bench_flat" / "kept.txt").write_text("not the benchmark's")
    request_id = str(theirs) if path == "absolute" else "../../../theirs"

    r = client.post("/api/v1/indexes/benchmark", json={"recipes": ["flat"], "k": 3, "persist": False},
                    headers={"X-Request-ID": request_id})
    assert r.headers["X-Request-ID"] == request_id  # still what the answer and the log go by
    assert _wait_job(client, r.json()["job_id"])["status"] == "succeeded"
    assert [p.relative_to(theirs).as_posix() for p in sorted(theirs.rglob("*"))] == ["bench_flat", "bench_flat/kept.txt"]
    assert list(root.rglob("*.faiss")) == []  # and its own copies of the vectors went with it


def test_benchmark_unknown_recipe_400(client):
    r = client.post("/api/v1/indexes/benchmark", json={"recipes": ["flat", "bogus"]})
    assert r.status_code == 400
    assert "bogus" in r.json()["message"] and "{" not in r.json()["message"]


# --------------------------------------------------------------------------- #
# live switch into the retrieval path
# --------------------------------------------------------------------------- #


def test_switch_activates_index_in_live_pipeline(client, pipeline):
    client.post("/api/v1/indexes/activate-default")  # order-independent reset
    # Build a named index over the current corpus (carries chunk_ids + meta).
    jid = client.post("/api/v1/indexes",
                      json={"name": "live_flat", "index_type": "flat"}).json()["job_id"]
    job = _wait_job(client, jid)
    assert job["status"] == "succeeded"

    # Baseline search on the default index.
    before = client.post("/api/v1/search", json={"query": "reciprocal rank fusion", "k": 3}).json()
    assert pipeline.active_index_name is None

    # Switch → now serving live retrieval.
    r = client.post("/api/v1/indexes/live_flat/switch")
    assert r.status_code == 200
    assert pipeline.active_index_name == "live_flat"

    # Status reflects the active index.
    assert client.get("/api/v1/status").json()["active_index_name"] == "live_flat"

    # Search still works, same chunk-id space, provenance preserved.
    after = client.post("/api/v1/search", json={"query": "reciprocal rank fusion", "k": 3}).json()
    assert after["results"][0]["chunk_id"] == before["results"][0]["chunk_id"]
    assert after["results"][0]["document_name"] is not None

    # Revert to default.
    rd = client.post("/api/v1/indexes/activate-default")
    assert rd.status_code == 200
    assert pipeline.active_index_name is None
    assert client.get("/api/v1/status").json()["active_index_name"] is None


def test_switch_incompatible_index_returns_409(client, pipeline):
    client.post("/api/v1/indexes/activate-default")  # order-independent reset
    # Build a valid index, then corrupt its profile to a different embedding
    # model so the switch-compatibility check blocks it.
    jid = client.post("/api/v1/indexes",
                      json={"name": "incompat", "index_type": "flat"}).json()["job_id"]
    _wait_job(client, jid)

    prof = client._manager.registry.get("incompat")  # type: ignore[attr-defined]
    prof.embedding_model = "some/other-model"

    r = client.post("/api/v1/indexes/incompat/switch")
    assert r.status_code == 409
    body = r.json()
    assert body["code"] == "index_incompatible"
    report = body["details"]["compatibility"]
    assert report["compatible"] is False
    assert report["action"] == "create_new"
    # Pipeline was NOT switched.
    assert pipeline.active_index_name is None


def test_activate_default_idempotent(client):
    r = client.post("/api/v1/indexes/activate-default")
    assert r.status_code == 200
    assert r.json()["action"] == "activated_default"


def test_index_routes_in_openapi(client):
    paths = client.get("/openapi.json").json()["paths"]
    assert "/api/v1/indexes" in paths
    assert "/api/v1/indexes/recipes" in paths
    assert "/api/v1/indexes/{name}/compatibility" in paths
    assert "/api/v1/jobs/{job_id}/stream" in paths
