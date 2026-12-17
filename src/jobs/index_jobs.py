"""Index build and benchmark jobs: cancellable, progress-reporting wrappers.

Embedding the corpus (the slow part) runs in cancellable batches; a job function
has the signature ``fn(ctx, **kwargs)`` and is invoked by ``JobRegistry``.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence

import numpy as np

from src.indexing.profile import IndexProfile
from src.jobs.base import JobContext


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
    """Build a named index from a corpus."""
    n = len(texts)
    emb = _corpus_embeddings(ctx, texts, embedder, embeddings, until_pct=60.0, batch_size=batch_size)

    ctx.check_cancel()
    ctx.set_progress(70.0, "Building vector index")  # IVF/PQ training happens here
    profile.vector_dimension = int(emb.shape[1])
    manager.create_index(
        profile, list(texts), emb, metadatas, ids, make_active=make_active, overwrite=overwrite,
    )
    ctx.set_progress(100.0, f"Index '{profile.name}' ready ({n} chunks)")

    return {
        "index_name": profile.name,
        "backend": profile.backend,
        "index_type": profile.index_type,
        "num_vectors": n,
        "vector_dimension": profile.vector_dimension,
        "made_active": make_active,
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
