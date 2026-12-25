"""
Index management API.

* ``GET  /indexes/recipes``                 — FAISS recipe catalog (+?mode=)
* ``POST /indexes/recipes/validate``        — validate recipe+params for a dim
* ``POST /indexes/benchmark``               — compare recipes (background job)
* ``GET  /indexes``                         — list named indexes (+active)
* ``GET  /indexes/{name}``                  — one index profile
* ``POST /indexes``                         — build a new index (background job)
* ``POST /indexes/{name}/switch``           — set the active index
* ``POST /indexes/activate-default``        — go back to the default index
* ``DELETE /indexes/{name}``                — delete an index
* ``GET  /indexes/{name}/compatibility``    — check vs the live model and library
* ``POST /indexes/{name}/export``           — archive to a server path

*Building* and *comparing* are background jobs (see /jobs), so a large FAISS
build never blocks the HTTP worker. The compatibility endpoint says whether an
index still fits and, if not, whether to rebuild it or to create a new one.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, Dict, Sequence
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse

from src.api.dependencies import (
    get_index_manager,
    get_ingest_lock,
    get_job_registry,
    get_pipeline,
    get_request_id,
)
from src.api.schemas import (
    BenchmarkRequest,
    CompatibilityResponse,
    CreateIndexRequest,
    IndexActionResponse,
    IndexDeletedResponse,
    IndexDetailResponse,
    IndexListResponse,
    JobAcceptedResponse,
    RecipeListResponse,
    RecipeValidateRequest,
    RecipeValidateResponse,
)
from src.cache.keys import CacheKeys
from src.indexing import (
    RECIPES,
    SEARCH_SETTINGS,
    IndexBusyError,
    IndexProfile,
    IndexRegistryError,
    RecipeError,
    check_compatibility,
    list_recipes,
    validate_index_name,
    validate_recipe,
)
from src.indexing.benchmark import remove_leftovers
from src.jobs import benchmark_recipes_job, build_index_job
from src.logging_setup import get_logger
from src.observability import get_metrics

logger = get_logger(__name__)

router = APIRouter(tags=["indexes"], prefix="/indexes")


def _get_profile(manager, name: str) -> IndexProfile:
    try:
        return manager.registry.get(name)
    except IndexRegistryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


def _check_live_compatibility(profile: IndexProfile, pipeline):
    """Same embedder + same corpus as the running pipeline ⇔ safe to switch."""
    return check_compatibility(
        profile,
        embedding_model=pipeline.embedder.model_name,
        vector_dimension=pipeline.embedder.dimension,
        corpus_fingerprint=pipeline.corpus_fingerprint,
    )


class _LibraryChanged(ValueError):
    """An index no longer holds the passages of the library it would serve."""


def _put_live(name: str, *, manager, pipeline, lock) -> None:
    """Load a named index and answer every search from it.

    Raises :class:`IndexRegistryError` if it is gone or cannot be loaded
    (:class:`IndexBusyError` while it is being built again), and
    :class:`_LibraryChanged` if the library is no longer the one it was built from.
    """
    store = manager.load_index(name)
    with lock:
        # Loading took a while and ran outside the lock. A file deleted
        # meanwhile took this index with it, and any other change to the
        # library made it stale: check again before it goes live.
        if not _check_live_compatibility(manager.registry.get(name), pipeline).compatible:
            raise _LibraryChanged(
                "The library changed after this index was built. Build the index again, then switch to it."
            )
        pipeline.activate_named_index(name, store)
    get_metrics().index_switch_total.inc()


def _vectors(pipeline, ids: Sequence[str]) -> Dict[str, Any]:
    """Where an index job gets the vectors of the passages ``ids`` from: those
    worked out when the files were added, which saves most of its time.

    Where the library cannot give them back they are worked out again, without
    the cache: a job works for no account, so what it cached would outlive the
    accounts whose passages it was made from.
    """
    stored = pipeline.get_corpus_embeddings(ids)
    if stored is not None and stored.shape == (len(ids), pipeline.embedder.dimension):
        return {"embeddings": stored}
    return {"embedder": pipeline.uncached_embedder}


def _build_index_job(ctx, *, make_active: bool, manager, pipeline, lock, **build) -> dict:
    """Build an index and, if asked to, put it live. If that cannot be done
    (the library changed meanwhile, or the index is being built again) it stays
    built, and the result says why it is not in use."""
    result = build_index_job(ctx, manager=manager, **build)
    if not make_active:
        return result
    ctx.check_cancel()
    name = result["index_name"]
    try:
        _put_live(name, manager=manager, pipeline=pipeline, lock=lock)
    except (_LibraryChanged, IndexBusyError) as exc:
        ctx.set_progress(100.0, f"Index '{name}' is built but not in use. {exc}")
        return {**result, "not_active_because": str(exc)}
    ctx.set_progress(100.0, f"Index '{name}' is built and in use")
    return {**result, "made_active": True}


# --------------------------------------------------------------------------- #
# Recipes
# --------------------------------------------------------------------------- #


@router.get("/recipes", response_model=RecipeListResponse)
def get_recipes(
    mode: str | None = None,
    request_id: str = Depends(get_request_id),
) -> RecipeListResponse:
    try:
        specs = list_recipes(mode)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return RecipeListResponse(recipes=[s.to_dict() for s in specs], request_id=request_id)


@router.post("/recipes/validate", response_model=RecipeValidateResponse)
def post_validate_recipe(
    req: RecipeValidateRequest,
    request_id: str = Depends(get_request_id),
) -> RecipeValidateResponse:
    try:
        result = validate_recipe(req.recipe, req.params, dim=req.dim, n_vectors=req.n_vectors)
    except RecipeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return RecipeValidateResponse(validation=result.to_dict(), request_id=request_id)


# --------------------------------------------------------------------------- #
# Listing
# --------------------------------------------------------------------------- #


@router.get("", response_model=IndexListResponse)
def list_indexes(
    manager=Depends(get_index_manager),
    pipeline=Depends(get_pipeline),
    request_id: str = Depends(get_request_id),
) -> IndexListResponse:
    """Every named index, and the one searches are answered from (``active``;
    ``None`` for the default index, which is not listed)."""
    profiles = manager.registry.list_profiles()
    return IndexListResponse(
        indexes=[p.to_dict() for p in profiles],
        active=pipeline.active_index_name,
        problem=manager.registry.problem,
        request_id=request_id,
    )


@router.get("/{name}", response_model=IndexDetailResponse)
def get_index(
    name: str,
    manager=Depends(get_index_manager),
    request_id: str = Depends(get_request_id),
) -> IndexDetailResponse:
    profile = _get_profile(manager, name)
    return IndexDetailResponse(index=profile.to_dict(), request_id=request_id)


# --------------------------------------------------------------------------- #
# Build (background job)
# --------------------------------------------------------------------------- #


@router.post("", response_model=JobAcceptedResponse, status_code=202)
def create_index(
    req: CreateIndexRequest,
    manager=Depends(get_index_manager),
    registry=Depends(get_job_registry),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    request_id: str = Depends(get_request_id),
) -> JobAcceptedResponse | JSONResponse:
    """Build a new named index from the currently-ingested corpus.

    Returns 202 with a job id immediately; poll /jobs/{id} or stream
    /jobs/{id}/stream for progress. With ``make_active`` the job then switches
    to the index, as ``POST /{name}/switch`` does; its result says in
    ``made_active`` whether that happened, and if not, why.

    With ``overwrite`` the index of that name stays in place, and can be used
    again, if the build fails or is cancelled.
    """
    try:
        validate_index_name(req.name)
    except IndexRegistryError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # Build from the pipeline's actual chunk records so the named index carries
    # identical chunk_ids + provenance — required for a correct live switch
    # (RRF joins on chunk_id; citations read metadata).
    # Taken before the passages are read: a file deleted from here on must not
    # end up in the index, and the manager checks that against this moment.
    read_at = time.time()
    texts, ids, metas = pipeline.iter_chunk_records()
    if not texts:
        raise HTTPException(status_code=400, detail="There are no passages to build an index from. Add a file first.")
    if manager.registry.exists(req.name) and not req.overwrite:
        raise HTTPException(status_code=409, detail=f"Index {req.name!r} already exists.")
    try:
        manager.check_case(req.name)
    except IndexRegistryError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if pipeline.active_index_name == req.name:
        raise HTTPException(
            status_code=409,
            detail=f"Index {req.name!r} is in use. Switch to the default index before you build it again.",
        )

    # Validate a recipe choice up front (fast fail before a long job).
    settings: Dict[str, int] = {}  # the ones it is built with; ChromaDB takes none
    if req.backend == "faiss":
        try:
            checked = validate_recipe(req.index_type, {**(req.build_params or {}), **(req.search_params or {})},
                                      dim=pipeline.embedder.dimension, n_vectors=len(texts))
            errors, settings = checked.errors, checked.resolved_params
        except RecipeError as exc:  # no such recipe, or a setting that is not a number
            errors = [{"field": exc.field or "recipe", "message": str(exc)}]
        if errors:
            return JSONResponse(
                status_code=400,
                content={
                    "code": "recipe_invalid",
                    "message": " ".join(error["message"] for error in errors),
                    "details": {"recipe_errors": errors},
                    "request_id": request_id,
                },
            )

    profile = IndexProfile(
        name=req.name,
        backend=req.backend,
        index_type=req.index_type,
        embedding_model=pipeline.embedder.model_name,
        embedding_provider="sentence_transformers",
        vector_dimension=pipeline.embedder.dimension,
        build_params={name: value for name, value in settings.items() if name not in SEARCH_SETTINGS},
        search_params={name: value for name, value in settings.items() if name in SEARCH_SETTINGS},
        chunk_size=pipeline.settings.chunker.chunk_size,
        chunk_overlap=pipeline.settings.chunker.overlap,
        # Of the passages just read: a file added since then is not in the index.
        corpus_fingerprint=CacheKeys.corpus_fingerprint(ids),
        description=req.description,
        created_at=read_at,
    )
    job = registry.submit(
        "index_build", _build_index_job, label=f"Build index {req.name}",
        manager=manager, pipeline=pipeline, lock=lock, profile=profile, texts=texts, ids=ids, metadatas=metas,
        make_active=req.make_active, overwrite=req.overwrite, **_vectors(pipeline, ids),
    )
    logger.info("Enqueued index build job %s for index %r", job.id, req.name)
    return JobAcceptedResponse(
        job_id=job.id, type=job.type, status=job.status.value, request_id=request_id
    )


# --------------------------------------------------------------------------- #
# Switch / delete / export
# --------------------------------------------------------------------------- #


@router.post("/benchmark", response_model=JobAcceptedResponse, status_code=202)
def benchmark_indexes(
    req: BenchmarkRequest,
    registry=Depends(get_job_registry),
    pipeline=Depends(get_pipeline),
    request_id: str = Depends(get_request_id),
) -> JobAcceptedResponse:
    """Benchmark a set of FAISS recipes over the current corpus as a background
    job. Each recipe is scored (Recall@K / MRR / latency / size) against an
    exact Flat reference. Poll /jobs/{id} for results."""
    from src.config import get_settings

    texts, ids, _ = pipeline.iter_chunk_records()
    if not texts:
        raise HTTPException(status_code=400, detail="There are no passages to measure with. Add a file first.")

    unknown = [r for r in req.recipes if r not in RECIPES]
    if unknown:
        raise HTTPException(status_code=400, detail=f"There is no recipe called {', '.join(map(repr, unknown))}.")

    root = Path(get_settings().app.project_root)
    scratch = root / "var" / "benchmarks"
    remove_leftovers(scratch)  # a start soon after a run was killed may have found its folder too new
    workdir = scratch / uuid4().hex  # not the request id: the caller chooses that one
    persist_path = None
    if req.persist:
        persist_path = root / "experiments" / "artifacts" / f"index_benchmark_{int(time.time())}.json"

    job = registry.submit(
        "index_benchmark", benchmark_recipes_job, label="Benchmark recipes",
        texts=texts, recipe_ids=req.recipes, workdir=workdir,
        k=req.k, params=req.params, persist_path=persist_path, **_vectors(pipeline, ids),
    )
    get_metrics().benchmark_runs_total.inc()
    return JobAcceptedResponse(
        job_id=job.id, type=job.type, status=job.status.value, request_id=request_id
    )


@router.post("/{name}/switch", response_model=IndexActionResponse)
def switch_index(
    name: str,
    manager=Depends(get_index_manager),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    request_id: str = Depends(get_request_id),
) -> IndexActionResponse | JSONResponse:
    """Make a named index serve live retrieval — compatibility-gated.

    The index must be queryable by the *current* embedder (same model +
    dimension) and built over the *current* corpus (same fingerprint), else the
    vector/BM25 join breaks and provenance is wrong. On a mismatch we return 409
    with the compatibility report instead of switching — the "create a new
    index?" safety contract. Only the vector half of hybrid retrieval changes.
    """
    profile = _get_profile(manager, name)

    report = _check_live_compatibility(profile, pipeline)
    if not report.compatible:
        # Return a structured ErrorResponse-shaped 409 so the frontend gets the
        # full report in `details` (an HTTPException would stringify it).
        return JSONResponse(
            status_code=409,
            content={
                "code": "index_incompatible",
                "message": report.message,
                "details": {"compatibility": report.to_dict()},
                "request_id": request_id,
            },
        )

    try:
        _put_live(name, manager=manager, pipeline=pipeline, lock=lock)
    except (_LibraryChanged, IndexBusyError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except IndexRegistryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return IndexActionResponse(
        index_name=name, action="switched",
        active=pipeline.active_index_name, request_id=request_id,
    )


@router.post("/activate-default", response_model=IndexActionResponse)
def activate_default(
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    request_id: str = Depends(get_request_id),
) -> IndexActionResponse:
    """Revert live retrieval to the default store built at ingestion time."""
    try:
        with lock:
            pipeline.activate_default_index()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    get_metrics().index_switch_total.inc()
    return IndexActionResponse(
        index_name="(default)", action="activated_default",
        active=None, request_id=request_id,
    )


@router.delete("/{name}", response_model=IndexDeletedResponse)
def delete_index(
    name: str,
    manager=Depends(get_index_manager),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    request_id: str = Depends(get_request_id),
) -> IndexDeletedResponse:
    def stop_serving_it() -> None:
        # Only once the delete is sure to go ahead: a refused one leaves it live.
        if pipeline.active_index_name == name:
            pipeline.activate_default_index()  # don't delete what's being served

    try:
        with lock:
            deleted = manager.delete_index(name, before_removing=stop_serving_it)
    except IndexBusyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except IndexRegistryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return IndexDeletedResponse(
        index_name=name, action="deleted",
        active=pipeline.active_index_name, not_cleaned=deleted.not_cleaned, request_id=request_id,
    )


@router.get("/{name}/compatibility", response_model=CompatibilityResponse)
def index_compatibility(
    name: str,
    manager=Depends(get_index_manager),
    pipeline=Depends(get_pipeline),
    request_id: str = Depends(get_request_id),
) -> CompatibilityResponse:
    """Can this index serve live retrieval *right now*?

    Checks against the LIVE embedder identity + corpus fingerprint — the exact
    same gate `POST /{name}/switch` enforces — so the two never contradict each
    other. A switch can still be refused while the index is being built again,
    or because its files are gone.
    """
    profile = _get_profile(manager, name)

    report = _check_live_compatibility(profile, pipeline)
    return CompatibilityResponse(report=report.to_dict(), request_id=request_id)


@router.post("/{name}/export", response_model=IndexActionResponse)
def export_index(
    name: str,
    manager=Depends(get_index_manager),
    pipeline=Depends(get_pipeline),
    request_id: str = Depends(get_request_id),
) -> IndexActionResponse:
    """Archive an index under ``<project_root>/var/exports/<name>.zip``."""
    from src.config import get_settings

    dest_dir = Path(get_settings().app.project_root) / "var" / "exports"
    try:
        archive = manager.export_index(name, dest_dir)
    except IndexBusyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except IndexRegistryError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return IndexActionResponse(
        index_name=name, action=f"exported:{archive}",
        active=pipeline.active_index_name, request_id=request_id,
    )
