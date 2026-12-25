"""
Index benchmarking.

Measures and compares vector-index recipes on a corpus *without needing labeled
relevance judgments*: an exact **Flat** index over the same vectors provides the
ground truth, and each approximate recipe is scored by how well it reproduces
those exact results.

Metrics per index:

* **Recall@K** — fraction of the exact top-K neighbors the index returns.
* **NDCG@K** — rank quality vs. the exact ordering (graded; 1.0 = identical).
* **MRR** — mean reciprocal rank of the true nearest neighbor.

Passages with identical vectors (the same file held by two accounts) are
interchangeable to any index, so a returned passage is judged by its exact
similarity to the query, not by its id: an exact index scores 1.0 whatever the
ties.
* **search latency** — mean / p50 / p95 (ms) and queries/sec.
* **build time** — what FAISS takes to train the index and add the vectors.
* **index size** — bytes of the saved FAISS index (the passages' texts beside it
  are the same for every recipe) + estimated memory.

Results are JSON-serializable and persisted (schema-versioned) under
``experiments/artifacts/`` so runs are reproducible and comparable over time.
"""

from __future__ import annotations

import json
import shutil
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

import numpy as np

from src.indexing.recipes import estimate, get_recipe, store_arguments, validate_recipe
from src.logging_setup import get_logger

logger = get_logger(__name__)

# v2 adds ndcg_at_k per recipe. v3 asks for passages from all over the corpus, not
# its first 50, and gives the build time and size of the FAISS index alone.
BENCHMARK_SCHEMA_VERSION = 3

#: How long nothing may have changed in the folder of a run for it to pass for one that was killed.
LEFTOVER_AFTER_S = 3600.0


# --------------------------------------------------------------------------- #
# Queries + ground truth
# --------------------------------------------------------------------------- #


def sample_queries(corpus: np.ndarray, most: int = 50) -> np.ndarray:
    """Up to ``most`` of the corpus's own vectors, spread evenly: how much an
    index finds depends on the file, and the first ones come from one file."""
    rows = np.linspace(0, len(corpus) - 1, num=min(most, len(corpus)))
    return corpus[np.unique(rows.astype(int))]


def exact_neighbors(corpus: np.ndarray, queries: np.ndarray, k: int) -> np.ndarray:
    """Return the exact top-``k`` neighbor indices per query (inner product).

    Vectors are assumed L2-normalized upstream (the embedder normalizes), so
    inner product ranks identically to cosine similarity.
    """
    sims = queries @ corpus.T            # (q, n)
    k = min(k, corpus.shape[0])
    # argpartition for the top-k, then sort those k by score desc.
    part = np.argpartition(-sims, kth=k - 1, axis=1)[:, :k]
    rows = np.arange(queries.shape[0])[:, None]
    ordered = part[rows, np.argsort(-sims[rows, part], axis=1)]
    return ordered  # (q, k) indices into corpus


# --------------------------------------------------------------------------- #
# Result types
# --------------------------------------------------------------------------- #


@dataclass
class BenchmarkResult:
    index_name: str
    recipe: str
    factory_string: str
    k: int
    num_vectors: int
    dimension: int
    recall_at_k: float
    mrr: float
    ndcg_at_k: float
    latency_ms_mean: float
    latency_ms_p50: float
    latency_ms_p95: float
    queries_per_sec: float
    build_seconds: float
    ingest_vectors_per_sec: float
    index_size_bytes: int
    estimated_memory_bytes: int
    timestamp: float = field(default_factory=time.time)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


# --------------------------------------------------------------------------- #
# Evaluate a store
# --------------------------------------------------------------------------- #


def _percentile(values: List[float], pct: float) -> float:
    if not values:
        return 0.0
    return float(np.percentile(np.asarray(values), pct))


# Similarities closer than this (relative) count as a tie: float32 rounding
# differs between FAISS and numpy, and between two copies of one vector.
TIE_TOLERANCE = 1e-5


def _places_by_id(got: Sequence[str], truth: Sequence[str]) -> List[Optional[int]]:
    """The truth place (0 = nearest) each returned id fills, by id alone."""
    place = {tid: r for r, tid in enumerate(truth)}
    return [place.get(g) for g in got]


def _similarities(vectors: np.ndarray, rows: Sequence[int], query: np.ndarray) -> List[float]:
    """Exact similarities of the corpus ``rows`` to ``query``, computed in
    float64 so rounding stays far below the tie tolerance."""
    return [float(s) for s in vectors[list(rows)].astype(np.float64) @ np.asarray(query, dtype=np.float64)]


def _places_by_similarity(got_sims: Sequence[float], truth_sims: Sequence[float]) -> List[Optional[int]]:
    """The truth place (0 = nearest) each returned passage fills, by similarity.

    In returned order, a passage takes the nearest place still free whose true
    neighbour it is as close to as (within ``TIE_TOLERANCE``). Each place is
    filled once, so ten copies of one passage cannot pass for the ten nearest.
    Without ties this is exactly the place of its id.
    """
    order = sorted(truth_sims, reverse=True)
    tol = TIE_TOLERANCE * max([1.0, *(abs(s) for s in order)])
    free = [True] * len(order)
    places: List[Optional[int]] = []
    for sim in got_sims:
        place = next((r for r, s in enumerate(order) if free[r] and sim >= s - tol), None)
        if place is not None:
            free[place] = False
        places.append(place)
    return places


def _ndcg(places: Sequence[Optional[int]], n_truth: int) -> float:
    """Graded NDCG@k using exact search as the ideal ranking.

    The nearest place is worth ``n_truth``, …, the k-th ``1``; a returned
    passage earns the worth of the place it fills. DCG over the returned order
    is normalized by the ideal DCG (the exact order), so an index that
    reproduces exact ranking scores 1.0 and one that mis-orders or misses the
    true neighbours scores lower. This rewards *rank quality*, not just recall.
    """
    if not n_truth:
        return 0.0
    dcg = sum((n_truth - p) / np.log2(j + 2) for j, p in enumerate(places) if p is not None)
    idcg = sum((n_truth - r) / np.log2(r + 2) for r in range(n_truth))
    return float(dcg / idcg) if idcg > 0 else 0.0


def evaluate_store(
    store,
    queries: np.ndarray,
    truth_ids: Sequence[Sequence[str]],
    k: int,
    *,
    corpus: Optional[np.ndarray] = None,
    ids: Optional[Sequence[str]] = None,
) -> Dict[str, float]:
    """Score a store's search results against per-query ground-truth ids.

    ``truth_ids[i]`` is the exact top-``k`` chunk-id list for query ``i``.
    Given the ``corpus`` vectors and their ``ids``, a returned passage is judged
    by its exact similarity to the query, so identical vectors are
    interchangeable; without them only the very ids in the truth count.
    """
    vectors = position = None
    if corpus is not None and ids is not None:
        vectors = np.asarray(corpus)
        position = {cid: i for i, cid in enumerate(ids)}

    recalls: List[float] = []
    rr: List[float] = []
    ndcgs: List[float] = []
    latencies: List[float] = []

    for i in range(queries.shape[0]):
        t0 = time.perf_counter()
        res = store.search(queries[i], n_results=k)
        latencies.append((time.perf_counter() - t0) * 1000)

        got = list(res.get("ids", []))
        truth = list(truth_ids[i])
        if not truth:
            continue
        if vectors is None or position is None:
            places = _places_by_id(got, truth)
        else:
            known = [g for g in got if g in position]
            sim = dict(zip(known, _similarities(vectors, [position[g] for g in known], queries[i])))
            truth_sims = _similarities(vectors, [position[t] for t in truth], queries[i])
            places = _places_by_similarity([sim.get(g, -np.inf) for g in got], truth_sims)
        recalls.append(sum(p is not None for p in places) / min(k, len(truth)))
        # Reciprocal rank of the first passage as close as the true nearest neighbour.
        rr.append(next((1.0 / (j + 1) for j, p in enumerate(places) if p == 0), 0.0))
        ndcgs.append(_ndcg(places, len(truth)))

    total_s = sum(latencies) / 1000.0
    qps = (queries.shape[0] / total_s) if total_s > 0 else 0.0
    return {
        "recall_at_k": float(np.mean(recalls)) if recalls else 0.0,
        "mrr": float(np.mean(rr)) if rr else 0.0,
        "ndcg_at_k": float(np.mean(ndcgs)) if ndcgs else 0.0,
        "latency_ms_mean": float(np.mean(latencies)) if latencies else 0.0,
        "latency_ms_p50": _percentile(latencies, 50),
        "latency_ms_p95": _percentile(latencies, 95),
        "queries_per_sec": qps,
    }


# --------------------------------------------------------------------------- #
# Recipe comparison (builds each recipe in a temp dir)
# --------------------------------------------------------------------------- #


def benchmark_recipes(
    corpus: np.ndarray,
    recipe_ids: Sequence[str],
    *,
    workdir: Path,
    queries: Optional[np.ndarray] = None,
    ids: Optional[Sequence[str]] = None,
    k: int = 10,
    params: Optional[Dict[str, Dict[str, Any]]] = None,
    persist_path: Optional[Path] = None,
    skipped: Optional[List[Dict[str, str]]] = None,
    progress=None,
) -> List[BenchmarkResult]:
    """Build each recipe over ``corpus`` and benchmark it against exact search.

    ``progress(pct, msg)`` is an optional callback (e.g. a JobContext.set_progress)
    so this can run as a background job. Returns one BenchmarkResult per recipe
    that built successfully; optionally persists the full run to ``persist_path``.

    A recipe that can't be built on this corpus (e.g. an IVF/PQ recipe whose
    training needs more vectors than are ingested) is **skipped, not fatal** —
    the others still run. If ``skipped`` (a list) is passed, one
    ``{"recipe", "reason"}`` dict is appended to it per skipped recipe. What
    validation refuses is never tried: FAISS answers some of it by ending the
    process.
    """
    from src.faiss_store import FAISSVectorStore

    corpus = np.asarray(corpus, dtype=np.float32)
    n, dim = corpus.shape
    if queries is None:
        queries = sample_queries(corpus)
    if ids is None:
        ids = [f"v{i}" for i in range(n)]
    ids = list(ids)

    # Ground truth from exact search.
    gt_idx = exact_neighbors(corpus, queries, k)
    truth_ids = [[ids[j] for j in row] for row in gt_idx]

    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    texts = [f"doc {i}" for i in range(n)]

    def skip(recipe_id: str, reason: str) -> None:
        logger.warning("Skipping recipe %r in benchmark: %s", recipe_id, reason)
        if skipped is not None:
            skipped.append({"recipe": recipe_id, "reason": reason})

    results: List[BenchmarkResult] = []
    total = len(recipe_ids)
    for r_i, recipe_id in enumerate(recipe_ids):
        if progress:
            progress(100.0 * r_i / total, f"Measuring {get_recipe(recipe_id).label}")
        idx_dir = workdir / f"bench_{recipe_id}"

        try:
            checked = validate_recipe(recipe_id, (params or {}).get(recipe_id), dim=dim, n_vectors=n)
            if not checked.ok:
                skip(recipe_id, " ".join(error["message"] for error in checked.errors))
                continue
            store = FAISSVectorStore(
                persist_directory=str(idx_dir),
                collection_name="bench",
                **store_arguments(recipe_id, checked.resolved_params),
            )
            store.add_documents(texts=texts, embeddings=corpus, ids=ids)
            scores = evaluate_store(store, queries, truth_ids, k, corpus=corpus, ids=ids)
            size_bytes = (idx_dir / "bench.faiss").stat().st_size
        except Exception as exc:
            # A recipe that fails all the same shouldn't sink the whole sweep.
            # Record why and move on so the others still get scored.
            why = str(exc).strip().splitlines()[-1] if str(exc).strip() else type(exc).__name__
            skip(recipe_id, f"It could not be built and searched: {why}")
            continue
        finally:
            # A scratch copy of the library's vectors: measured, then gone. Left
            # behind, it would outlive the files those vectors were made from.
            shutil.rmtree(idx_dir, ignore_errors=True)
            if idx_dir.exists():
                logger.error("Could not fully remove %s, which holds the vectors of passages", idx_dir)
        results.append(BenchmarkResult(
            index_name=recipe_id,
            recipe=recipe_id,
            factory_string=checked.factory_string,
            k=k,
            num_vectors=n,
            dimension=dim,
            **scores,
            build_seconds=store.build_seconds,
            ingest_vectors_per_sec=(n / store.build_seconds) if store.build_seconds > 0 else 0.0,
            index_size_bytes=size_bytes,
            estimated_memory_bytes=estimate(recipe_id, checked.resolved_params, dim, n).memory_bytes,
        ))

    if progress:
        progress(100.0, "Benchmark complete")

    if persist_path is not None:
        persist_benchmark(results, persist_path, dim=dim, n_vectors=n, k=k)
    try:
        workdir.rmdir()
    except OSError:
        pass  # something else is in it, and stays: a scratch copy left there was logged above

    return results


def remove_leftovers(scratch: Path) -> int:
    """Remove from ``scratch``, where each run has a folder of its own, what a run that was
    killed left behind: vectors of the passages, and nothing else ever removes them. Call it
    when the server starts, and before a run. Returns how many folders went.

    One in which something changed in the last ``LEFTOVER_AFTER_S`` stays, since another server on
    the same folder may be measuring. Between two changes a run only builds one index or searches it.
    """
    removed = 0
    for folder in sorted(scratch.iterdir()) if scratch.is_dir() else ():
        try:
            changed = max(path.stat().st_mtime for path in (folder, *folder.rglob("*")))
        except FileNotFoundError:
            continue  # that run has just ended
        if not folder.is_dir() or time.time() - changed < LEFTOVER_AFTER_S:
            continue
        shutil.rmtree(folder, ignore_errors=True)
        if folder.exists():
            logger.error("Could not fully remove %s, which holds the vectors of passages", folder)
        else:
            removed += 1
    if removed:
        logger.info("Removed what %d benchmarks that were cut short had left in %s", removed, scratch)
    return removed


def persist_benchmark(
    results: List[BenchmarkResult],
    path: Path,
    *,
    dim: int,
    n_vectors: int,
    k: int,
) -> Path:
    """Write a schema-versioned benchmark artifact to ``path`` (JSON)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "schema_version": BENCHMARK_SCHEMA_VERSION,
        "created_at": time.time(),
        "dim": dim,
        "n_vectors": n_vectors,
        "k": k,
        "results": [r.to_dict() for r in results],
    }
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    logger.info("Persisted benchmark with %d recipes to %s", len(results), path)
    return path
