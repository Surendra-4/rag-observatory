"""Comprehensive pipeline state — UI status-panel data source."""

from __future__ import annotations

import time

from fastapi import APIRouter, Depends, Request

from src.api.dependencies import (
    can_administer,
    get_pipeline,
    get_request_id,
    get_started_at,
    require_user_if_enabled,
    viewer_id,
)
from src.api.routes import uploads
from src.api.schemas import StatusResponse
from src.loaders.apart import how_files_are_read

router = APIRouter(tags=["meta"])


@router.get("/status", response_model=StatusResponse)
def status(
    request: Request,
    pipeline=Depends(get_pipeline),
    request_id: str = Depends(get_request_id),
    started_at: float = Depends(get_started_at),
    user=Depends(require_user_if_enabled),
) -> StatusResponse:
    """Server-wide totals for the admin pages. Anyone else gets totals of only
    what they can read: the server's would show what other accounts are doing."""
    settings = pipeline.settings
    admin = can_administer(user)
    hosted = settings.storage == "database"
    reads_twice = pipeline.enable_reranker and not pipeline.reranker_missing
    if admin:
        documents, chunks = pipeline.document_count, len(pipeline.corpus)
    else:
        visible = pipeline.documents(viewer_id(user))
        documents, chunks = len(visible), sum(d["chunk_count"] for d in visible)
    return StatusResponse(
        app_name=settings.app.name,
        app_version=settings.app.version,
        vector_store_backend=settings.vector_store.backend,
        embedder_model=pipeline.embedder.model_name,
        embedder_dimension=pipeline.embedder.dimension,
        embedder_device=getattr(pipeline.embedder, "device", None),
        reranker_enabled=reads_twice,
        reranker_model=settings.reranker_model if reads_twice else None,
        expansion_enabled=pipeline.enable_expansion,
        expansion_strategies=list(settings.query_expansion.strategies) if pipeline.enable_expansion else [],
        cache_backend=pipeline.cache.backend_name,
        documents_ingested=documents,
        chunks_indexed=chunks,
        corpus_fingerprint=pipeline.corpus_fingerprint if admin else None,
        rrf_k=settings.retrieval.rrf_k,
        candidates_per_modality=settings.retrieval.candidates_per_modality,
        active_index_name=getattr(pipeline, "active_index_name", None),
        hosted=hosted,
        max_upload_bytes=uploads.upload_limit(settings),
        upload_part_bytes=uploads.PART_BYTES,
        # The reason goes to the admin; anyone else is only told that it is so.
        library_problem=pipeline.library_problem if admin else pipeline.library_notice,
        # Whether a copy of the database could be read on its own: the admin's concern.
        passages_encrypted=pipeline.vector_store.encrypted if admin and hosted else None,
        files_read=how_files_are_read() if admin else None,
        uptime_s=time.monotonic() - started_at if started_at else 0.0,
        request_id=request_id,
    )
