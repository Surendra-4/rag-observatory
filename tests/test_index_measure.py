"""How a new index is measured: tie-proof scores, and no resurrection of an
index deleted while it was being measured. Synthetic vectors; no models."""

from __future__ import annotations

import json
import time

import faiss
import numpy as np
import pytest

from src.faiss_store import FAISSVectorStore
from src.indexing import IndexManager, IndexProfile, IndexRegistry, benchmark_recipes, exact_neighbors
from src.indexing.benchmark import evaluate_store
from src.jobs import index_jobs
from src.jobs.base import Job, JobContext

MEASURES = ("recall_at_k", "ndcg_at_k", "mrr")


def _corpus(n=200, dim=16, seed=0):
    rng = np.random.default_rng(seed)
    v = rng.standard_normal((n, dim)).astype(np.float32)
    v /= np.linalg.norm(v, axis=1, keepdims=True) + 1e-9
    return v


def _twice(v):
    """Every vector present twice, as when two accounts hold the same file."""
    return np.vstack([v, v])


def _ids(n):
    return [f"c{i}" for i in range(n)]


def _store(path, v, ids, **kwargs):
    store = FAISSVectorStore(persist_directory=str(path), collection_name="m", **kwargs)
    store.add_documents(texts=[f"d{i}" for i in range(len(v))], embeddings=v.tolist(), ids=ids)
    return store


def _ctx():
    return JobContext(Job("index_build"))


@pytest.fixture
def manager(temp_dir):
    return IndexManager(registry=IndexRegistry(path=temp_dir / "reg.json"), indices_root=temp_dir / "named")


def _profile(name, index_type="flat"):
    return IndexProfile(name=name, backend="faiss", index_type=index_type, embedding_model="synthetic")


def _build(manager, name, v, *, index_type="flat"):
    return index_jobs.build_index_job(
        _ctx(), manager=manager, profile=_profile(name, index_type), texts=[f"d{i}" for i in range(len(v))],
        embeddings=v, ids=_ids(len(v)),
    )


# --------------------------------------------------------------------------- #
# Duplicate vectors
# --------------------------------------------------------------------------- #


def test_flat_scores_perfect_with_duplicate_vectors(temp_dir):
    v = _twice(_corpus(60))
    metrics = index_jobs.measure_index(_store(temp_dir / "flat", v, _ids(120), index_type="flat"), v, _ids(120))
    assert {m: metrics[m] for m in MEASURES} == {m: 1.0 for m in MEASURES}


def test_build_job_scores_flat_perfect_with_duplicate_vectors(manager):
    result = _build(manager, "dup_flat", _twice(_corpus(60)))
    assert {m: result["metrics"][m] for m in MEASURES} == {m: 1.0 for m in MEASURES}
    assert manager.registry.get("dup_flat").metrics == result["metrics"]


def test_recipe_comparison_scores_flat_perfect_with_duplicate_vectors(temp_dir):
    v = _twice(_corpus(60))
    (flat,) = benchmark_recipes(v, ["flat"], workdir=temp_dir / "wd", ids=_ids(120), k=10)
    assert (flat.recall_at_k, flat.ndcg_at_k, flat.mrr) == (1.0, 1.0, 1.0)


def test_hnsw_with_duplicates_scores_no_worse_than_without(temp_dir):
    unique = _corpus(300, seed=3)
    doubled = _twice(unique)
    hnsw = dict(index_type="hnsw", hnsw_m=16, hnsw_ef_search=64)
    alone = index_jobs.measure_index(_store(temp_dir / "u", unique, _ids(300), **hnsw), unique, _ids(300))
    twice = index_jobs.measure_index(_store(temp_dir / "d", doubled, _ids(600), **hnsw), doubled, _ids(600))
    for m in MEASURES:
        assert twice[m] >= alone[m] - 0.02, (m, alone, twice)

    by = {}
    for name, v in (("alone", unique), ("twice", doubled)):
        (by[name],) = benchmark_recipes(v, ["hnsw"], workdir=temp_dir / name, ids=_ids(len(v)), k=10,
                                        params={"hnsw": {"M": 16, "efSearch": 64}})
    for m in MEASURES:
        assert getattr(by["twice"], m) >= getattr(by["alone"], m) - 0.02, m


def test_boundary_ties_are_not_counted_twice(temp_dir):
    # Three passages equally close at the last place of the top 3: returning
    # all three fills only that one place, so recall is 2/3, not 1.
    q = np.array([[1.0, 0.0, 0.0]], dtype=np.float32)
    corpus = np.array([[1.0, 0.0, 0.0], [0.8, 0.6, 0.0], [0.5, 0.0, 0.866], [0.5, 0.866, 0.0],
                       [0.5, -0.866, 0.0]], dtype=np.float32)
    ids = _ids(5)

    class Fixed:
        def search(self, query, n_results):
            return {"ids": ["c2", "c3", "c4"][:n_results]}

    truth = [[ids[j] for j in row] for row in exact_neighbors(corpus, q, 3)]
    scores = evaluate_store(Fixed(), q, truth, 3, corpus=corpus, ids=ids)
    assert scores["recall_at_k"] == pytest.approx(1 / 3)
    assert scores["mrr"] == 0.0
    assert 0.0 < scores["ndcg_at_k"] < 1.0


# --------------------------------------------------------------------------- #
# Corpora without ties: the numbers mean what they meant
# --------------------------------------------------------------------------- #


def _scores_by_id(store, queries, truth, k):
    """The scoring as it was before ties were handled: a passage counts only
    if it is the very id in the exact top k."""
    recalls, rr, ndcgs = [], [], []
    for i in range(queries.shape[0]):
        got = list(store.search(queries[i], n_results=k)["ids"])
        t = list(truth[i])
        recalls.append(sum(1 for g in got if g in set(t)) / min(k, len(t)))
        rank = next((j + 1 for j, g in enumerate(got) if g == t[0]), None)
        rr.append(1.0 / rank if rank else 0.0)
        rel = {tid: len(t) - r for r, tid in enumerate(t)}
        dcg = sum(rel.get(g, 0) / np.log2(j + 2) for j, g in enumerate(got))
        idcg = sum((len(t) - r) / np.log2(r + 2) for r in range(len(t)))
        ndcgs.append(dcg / idcg)
    return {"recall_at_k": np.mean(recalls), "mrr": np.mean(rr), "ndcg_at_k": np.mean(ndcgs)}


@pytest.mark.parametrize("kwargs", [
    dict(index_type="ivf"),                                    # IVF16, nprobe 1: misses neighbours
    dict(index_type="hnsw", hnsw_m=4, hnsw_ef_search=4),       # a deliberately weak graph
    dict(index_type="flat"),
])
def test_scores_unchanged_on_a_corpus_without_ties(temp_dir, kwargs):
    # An IVF store holds its vectors in an exact index until it has enough to
    # train on, so that case needs a corpus past that point to be approximate.
    n = 800 if kwargs["index_type"] == "ivf" else 400
    v, ids, k = _corpus(n, seed=11), _ids(n), 10
    store = _store(temp_dir / "s", v, ids, **kwargs)
    queries = v[np.unique(np.linspace(0, n - 1, num=50).astype(int))]
    truth = [[ids[j] for j in row] for row in exact_neighbors(v, queries, k)]

    before = _scores_by_id(store, queries, truth, k)
    now = evaluate_store(store, queries, truth, k, corpus=v, ids=ids)
    for m in MEASURES:
        assert now[m] == pytest.approx(before[m], abs=1e-12), m
    if kwargs["index_type"] != "flat":
        assert before["recall_at_k"] < 1.0  # the case is not trivially perfect

    measured = index_jobs.measure_index(store, v, ids, k=k)
    for m in MEASURES:
        assert measured[m] == round(float(before[m]), 4), m


def test_recipe_comparison_unchanged_on_a_corpus_without_ties(temp_dir, monkeypatch):
    from src.indexing import benchmark

    # The old scoring is run on the very index the comparison builds, while it
    # still exists: training is random, and the scratch index is removed after.
    seen = {}
    scored = benchmark.evaluate_store

    def spy(store, queries, truth, k, **more):
        seen["before"] = _scores_by_id(store, queries, truth, k)
        return scored(store, queries, truth, k, **more)

    monkeypatch.setattr(benchmark, "evaluate_store", spy)
    v, ids, k = _corpus(400, seed=12), _ids(400), 10
    params = {"ivf": {"nlist": 16, "nprobe": 1}}
    (result,) = benchmark_recipes(v, ["ivf"], workdir=temp_dir / "wd", ids=ids, k=k, params=params)
    before = seen["before"]
    assert result.recall_at_k < 1.0
    for m in MEASURES:
        assert getattr(result, m) == pytest.approx(before[m], abs=1e-12), m


# --------------------------------------------------------------------------- #
# What a comparison measures is the index
# --------------------------------------------------------------------------- #


def test_the_build_time_is_what_faiss_took(temp_dir, monkeypatch):
    """Making lists of the vectors and writing files take longer than a small index does."""
    now = [100.0]
    monkeypatch.setattr(time, "perf_counter", lambda: now[0])

    def taking(seconds, function):
        def slow(*args, **kwargs):
            now[0] += seconds
            return function(*args, **kwargs)
        return slow

    monkeypatch.setattr(faiss.IndexIVFFlat, "train", taking(2.0, faiss.IndexIVFFlat.train))
    monkeypatch.setattr(faiss.IndexIVFFlat, "add", taking(3.0, faiss.IndexIVFFlat.add))
    monkeypatch.setattr(FAISSVectorStore, "_to_float32", taking(50.0, FAISSVectorStore._to_float32))
    monkeypatch.setattr(FAISSVectorStore, "_persist", taking(70.0, FAISSVectorStore._persist))
    (ivf,) = benchmark_recipes(_corpus(400), ["ivf"], workdir=temp_dir / "wd", params={"ivf": {"nlist": 8, "nprobe": 4}})
    assert ivf.build_seconds == pytest.approx(5.0)
    assert ivf.ingest_vectors_per_sec == pytest.approx(400 / 5.0)


def test_the_size_is_that_of_the_index_alone(temp_dir):
    """Not of the placeholder texts a comparison stores beside it."""
    n, dim = 500, 16
    (flat,) = benchmark_recipes(_corpus(n, dim), ["flat"], workdir=temp_dir / "wd")
    assert n * dim * 4 <= flat.index_size_bytes < n * dim * 4 + 200  # the vectors and FAISS's own header


def test_a_comparison_asks_what_the_check_after_a_build_asks(temp_dir, monkeypatch):
    """The first passages all come from one file, and how much an index finds depends on the file."""
    from src.indexing import benchmark

    asked = []
    evaluate = benchmark.evaluate_store

    def spy(store, queries, *args, **kwargs):
        asked.append(queries)
        return evaluate(store, queries, *args, **kwargs)

    monkeypatch.setattr(benchmark, "evaluate_store", spy)
    v = _corpus(400)
    benchmark_recipes(v, ["flat"], workdir=temp_dir / "wd", ids=_ids(400))
    index_jobs.measure_index(_store(temp_dir / "s", v, _ids(400), index_type="flat"), v, _ids(400))
    assert len(asked[0]) == 50 and np.array_equal(asked[0], asked[1])
    assert np.array_equal(asked[0][-1], v[-1])


# --------------------------------------------------------------------------- #
# Tiny corpora, k larger than the corpus
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("index_type", ["flat", "hnsw"])
@pytest.mark.parametrize("v", [
    _corpus(1, 8),
    _corpus(2, 8, seed=1),
    _twice(_corpus(1, 8, seed=2)),       # two passages with the same vector
], ids=["one", "two", "two_identical"])
def test_tiny_corpora_are_measured(manager, index_type, v):
    result = _build(manager, f"tiny_{index_type}", v, index_type=index_type)
    metrics = result["metrics"]
    assert (metrics["k"], metrics["queries"]) == (len(v), len(v))
    assert {m: metrics[m] for m in MEASURES} == {m: 1.0 for m in MEASURES}

    results = benchmark_recipes(v, [index_type], workdir=manager.indices_root.parent / "wd", k=10)
    assert [(r.recall_at_k, r.ndcg_at_k, r.mrr) for r in results] == [(1.0, 1.0, 1.0)]


# --------------------------------------------------------------------------- #
# Deleted while being measured
# --------------------------------------------------------------------------- #


def _delete_while_measuring(monkeypatch, manager, name):
    real = index_jobs.measure_index

    def measure(store, embeddings, ids, **kwargs):
        manager.delete_index(name)
        return real(store, embeddings, ids, **kwargs)

    monkeypatch.setattr(index_jobs, "measure_index", measure)


def test_index_deleted_while_measured_stays_deleted(monkeypatch, manager):
    _build(manager, "keeper", _corpus(20, seed=5))
    _delete_while_measuring(monkeypatch, manager, "doomed")
    with pytest.raises(Exception, match="deleted while it was being measured"):
        _build(manager, "doomed", _corpus(30))

    assert manager.registry.names() == ["keeper"]
    assert not manager.index_dir("doomed").exists()
    assert list(json.loads(manager.registry.path.read_text())["profiles"]) == ["keeper"]


def test_replaced_while_measured_keeps_the_new_index_untouched(monkeypatch, manager):
    real = index_jobs.measure_index

    def measure(store, embeddings, ids, **kwargs):
        # Someone deletes it and builds another index under the same name.
        manager.delete_index("twin")
        manager.create_index(_profile("twin"), ["x"], _corpus(1, 8, seed=9), None, ["x0"])
        return real(store, embeddings, ids, **kwargs)

    monkeypatch.setattr(index_jobs, "measure_index", measure)
    with pytest.raises(Exception, match="deleted while it was being measured"):
        _build(manager, "twin", _corpus(30))

    assert manager.registry.get("twin").num_vectors == 1
    assert manager.registry.get("twin").metrics == {}


def test_failed_measuring_leaves_the_index_and_registry_consistent(monkeypatch, manager):
    def measure(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(index_jobs, "measure_index", measure)
    result = _build(manager, "unmeasured", _corpus(30))
    assert result["metrics"] == {}
    assert manager.registry.get("unmeasured").metrics == {}
    assert IndexRegistry(path=manager.registry.path).get("unmeasured").metrics == {}


def test_failed_save_of_the_numbers_leaves_memory_and_disk_agreeing(monkeypatch, manager):
    registry = manager.registry
    real_persist = registry._persist
    calls = {"n": 0}

    def persist():
        calls["n"] += 1
        if calls["n"] == 2:  # the first saves the new index, the second its numbers
            raise OSError("disk full")
        real_persist()

    monkeypatch.setattr(registry, "_persist", persist)
    result = _build(manager, "halfway", _corpus(30))
    assert calls["n"] == 2
    assert result["metrics"] == {}
    assert registry.get("halfway").metrics == {}
    assert IndexRegistry(path=registry.path).get("halfway").metrics == {}


def test_a_recipe_comparison_leaves_no_copy_of_the_vectors_behind(tmp_path):
    """Its scratch indexes hold the library's vectors, and would outlive files deleted later."""
    from src.indexing.benchmark import benchmark_recipes

    rng = np.random.default_rng(3)
    corpus = rng.normal(size=(60, 16)).astype(np.float32)
    corpus /= np.linalg.norm(corpus, axis=1, keepdims=True)
    workdir = tmp_path / "bench"
    results = benchmark_recipes(corpus, ["flat", "hnsw"], workdir=workdir, k=5)
    assert [r.recipe for r in results] == ["flat", "hnsw"]
    assert all(r.index_size_bytes > 0 for r in results)  # measured before it was removed
    assert not workdir.exists() or not any(workdir.rglob("*"))
