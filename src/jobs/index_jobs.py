"""Index build and benchmark jobs: cancellable, progress-reporting wrappers.

Embedding the corpus (the slow part) runs in cancellable batches; a job function
has the signature ``fn(ctx, **kwargs)`` and is invoked by ``JobRegistry``.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence

import numpy as np

from src.indexing.profile import IndexProfile
from src.indexing.registry import IndexBusyError, IndexRegistryError
from src.jobs.base import JobContext, JobFailed
from src.logging_setup import get_logger

logger = get_logger(__name__)


def _corpus_embeddings(
    ctx: JobContext, texts: Sequence[str], embedder, embeddings, *, until_pct: float, batch_size: int,
) -> np.ndarray:
    """Use precomputed ``embeddings`` or compute them, filling 0..``until_pct`` progress."""
    ctx.check_cancel()
    n = len(texts)
    if n == 0:
        raise ValueError("Cannot run an index job on an empty corpus")
    if embeddings is not None:
        emb = np.asarray(embeddings, dtype=np.float32)
        ctx.set_progress(until_pct, f"Using {len(emb)} precomputed embeddings")
        return emb
    if embedder is None:
        raise ValueError("Index jobs require either `embeddings` or `embedder`")

    vectors: List[np.ndarray] = []
    for start in range(0, n, batch_size):
        ctx.check_cancel()
        batch = list(texts[start:start + batch_size])
        vecs = embedder.encode(batch, show_progress=False, input_type="passage")
        vectors.append(np.asarray(vecs, dtype=np.float32))
        done = start + len(batch)
        ctx.set_progress(until_pct * done / n, f"Embedded {done}/{n} chunks")
    return np.vstack(vectors)


def build_index_job(
    ctx: JobContext,
    *,
    manager,
    profile: IndexProfile,
    texts: Sequence[str],
    embedder=None,
    embeddings: Optional[Sequence[Sequence[float]]] = None,
    metadatas: Optional[Sequence[Dict[str, Any]]] = None,
    ids: Optional[Sequence[str]] = None,
    make_active: bool = False,
    overwrite: bool = False,
    batch_size: int = 256,
) -> Dict[str, Any]:
    """Build a named index from a corpus.

    Fails, leaving nothing behind, if its documents are deleted while it builds
    (see ``IndexManager.forget_documents``) or the index is deleted while it is
    being measured.
    """
    n = len(texts)
    emb = _corpus_embeddings(ctx, texts, embedder, embeddings, until_pct=60.0, batch_size=batch_size)

    ctx.check_cancel()
    ctx.set_progress(70.0, "Building vector index")  # IVF/PQ training happens here
    profile.vector_dimension = int(emb.shape[1])
    ids = list(ids) if ids is not None else [f"id_{i}" for i in range(n)]
    try:
        manager.create_index(
            profile, list(texts), emb, metadatas, ids, make_active=make_active, overwrite=overwrite,
        )
    except IndexBusyError as exc:  # already said in plain words: no class name in front
        raise JobFailed(str(exc)) from None

    ctx.set_progress(90.0, "Measuring it against an exact search")
    try:
        metrics = measure_index(manager.load_index(profile.name), emb, ids)
    except Exception as exc:  # the index is built and usable; only its score is missing
        logger.warning("Could not measure index %r: %s", profile.name, exc)
        metrics = {}
    try:
        recorded = manager.registry.record_metrics(profile, metrics)
    except Exception as exc:  # the index is saved; only its score could not be
        logger.warning("Could not save the measurements of index %r: %s", profile.name, exc)
        recorded = True
    if not recorded:
        # Someone deleted it (or its documents) meanwhile; that stands.
        raise IndexRegistryError(f"Index {profile.name!r} was deleted while it was being measured")
    ctx.set_progress(100.0, f"Index '{profile.name}' ready ({n} chunks)")

    return {
        "index_name": profile.name,
        "backend": profile.backend,
        "index_type": profile.index_type,
        "num_vectors": n,
        "vector_dimension": profile.vector_dimension,
        "made_active": make_active,
        "metrics": profile.metrics,
    }


def measure_index(store, embeddings: np.ndarray, ids: Sequence[str], *, k: int = 10, sample: int = 50) -> Dict[str, Any]:
    """How faithfully ``store`` reproduces an exact search over the same vectors.

    Up to ``sample`` of the corpus's own vectors, spread evenly, are used as
    queries, so no labelled questions are needed: the exact top ``k`` is the
    truth and the index is scored on finding it.
    """
    from src.indexing.benchmark import evaluate_store, exact_neighbors

    n = len(ids)
    k = min(k, n)
    queries = embeddings[np.unique(np.linspace(0, n - 1, num=min(sample, n)).astype(int))]
    truth = [[ids[j] for j in row] for row in exact_neighbors(embeddings, queries, k)]
    # Judged by similarity, not id: copies of one passage are interchangeable.
    scores = evaluate_store(store, queries, truth, k, corpus=embeddings, ids=ids)
    return {
        "k": k,
        "queries": int(queries.shape[0]),
        **{name: round(float(scores[name]), 4) for name in ("recall_at_k", "ndcg_at_k", "mrr", "latency_ms_p50", "latency_ms_p95")},
    }


def benchmark_recipes_job(
    ctx: JobContext,
    *,
    texts: Sequence[str],
    recipe_ids: Sequence[str],
    workdir,
    embedder=None,
    embeddings: Optional[Sequence[Sequence[float]]] = None,
    ids: Optional[Sequence[str]] = None,
    k: int = 10,
    params: Optional[Dict[str, Any]] = None,
    persist_path=None,
    batch_size: int = 256,
) -> Dict[str, Any]:
    """Benchmark several recipes against an exact Flat reference."""
    from src.indexing.benchmark import benchmark_recipes

    emb = _corpus_embeddings(ctx, texts, embedder, embeddings, until_pct=30.0, batch_size=batch_size)

    def progress(pct: float, message: str) -> None:
        ctx.check_cancel()
        ctx.set_progress(30.0 + 0.7 * pct, message)

    skipped: List[Dict[str, str]] = []
    results = benchmark_recipes(
        emb, recipe_ids, workdir=workdir, ids=ids, k=k, params=params,
        persist_path=persist_path, skipped=skipped, progress=progress,
    )
    if not results:
        # Fail with an actionable reason rather than "succeeding" with an empty table.
        reasons = "; ".join(f"{s['recipe']}: {s['reason']}" for s in skipped) or "unknown error"
        raise ValueError(f"No recipe could be benchmarked on this corpus — {reasons}")
    return {
        "k": k,
        "num_vectors": len(texts),
        "dimension": int(emb.shape[1]),
        "results": [r.to_dict() for r in results],
        "skipped": skipped,
        "artifact": str(persist_path) if persist_path else None,
    }
