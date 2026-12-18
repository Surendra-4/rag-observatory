"""Ingestion endpoints: text bodies, server-side paths, and multipart file upload."""

from __future__ import annotations

import shutil
import tempfile
import time
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from src.api.dependencies import (
    can_administer,
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    require_admin_if_enabled,
    require_user_if_enabled,
    viewer_id,
)
from src.api.schemas import (
    IngestionFailure,
    IngestionResponse,
    IngestPathsRequest,
    IngestTextRequest,
)
from src.auth import service as auth_service
from src.observability import get_metrics

router = APIRouter(tags=["ingestion"], prefix="/ingest")


def _to_failures(raw) -> List[IngestionFailure]:
    return [IngestionFailure(path=f["path"], reason=f["reason"]) for f in (raw or [])]


def _record_ingest_metrics(mode: str, elapsed_ms: float, chunks: int, failure_count: int) -> None:
    """Push ingestion metrics into the registry. Never raises."""
    try:
        m = get_metrics()
        m.ingestions_total.inc(mode)
        m.ingest_latency_ms.observe(elapsed_ms)
        m.chunks_ingested_total.inc(n=chunks)
        if failure_count:
            m.ingest_failures_total.inc(n=failure_count)
    except Exception:  # pragma: no cover
        pass


def _check_may_replace(reset: bool, user) -> None:
    """Replacing wipes everyone's documents, so only the admin may do it."""
    if reset and not can_administer(user):
        raise HTTPException(
            status_code=403,
            detail="Only the admin account can replace the index. Send reset=false to add documents.",
        )


def _owner(user, share: bool) -> Optional[str]:
    """Who the new documents belong to: the caller, or no one when shared.

    Sharing puts text in front of every account, so only the admin may. Without
    a login (an open local instance) there is no one to own them.
    """
    if share and not can_administer(user):
        raise HTTPException(status_code=403, detail="Only the admin account can share documents with everyone.")
    return None if share else viewer_id(user)


def _owner_cap(pipeline, user) -> Optional[int]:
    return None if can_administer(user) else pipeline.settings.ingestion.max_chunks_per_user


@router.post("/text", response_model=IngestionResponse)
def ingest_text(
    body: IngestTextRequest,
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> IngestionResponse:
    _check_may_replace(body.reset, user)
    owner = _owner(user, body.share)
    if body.metadatas is not None and len(body.metadatas) != len(body.documents):
        raise HTTPException(
            status_code=400,
            detail=f"metadatas length ({len(body.metadatas)}) must equal documents length ({len(body.documents)})",
        )
    t0 = time.perf_counter()
    with lock:
        chunks = pipeline.ingest_documents(
            body.documents, metadatas=body.metadatas, reset=body.reset,
            owner_id=owner, owner_cap=_owner_cap(pipeline, user),
        )
    elapsed_ms = (time.perf_counter() - t0) * 1000
    _record_ingest_metrics("text", elapsed_ms, chunks, 0)
    if user is not None:
        auth_service.record_for_user_id(
            user.id, documents_ingested=len(body.documents), chunks_ingested=chunks
        )
    return IngestionResponse(
        successes=[f"text:{i}" for i in range(len(body.documents))],
        failures=[],
        chunks=chunks,
        documents_ingested=len(pipeline.documents(viewer_id(user))),
        corpus_fingerprint=pipeline.corpus_fingerprint,
        request_id=request_id,
    )


@router.post("/paths", response_model=IngestionResponse, dependencies=[Depends(require_admin_if_enabled)])
def ingest_paths(
    body: IngestPathsRequest,
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> IngestionResponse:
    kwargs = {"reset": body.reset, "owner_id": _owner(user, body.share)}
    if body.fail_fast is not None:
        kwargs["fail_fast"] = body.fail_fast
    t0 = time.perf_counter()
    with lock:
        result = pipeline.ingest_files(body.paths, **kwargs)
    elapsed_ms = (time.perf_counter() - t0) * 1000
    _record_ingest_metrics("paths", elapsed_ms, result["chunks"], len(result["failures"]))
    if user is not None:
        auth_service.record_for_user_id(
            user.id, documents_ingested=len(result["successes"]), chunks_ingested=result["chunks"]
        )
    return IngestionResponse(
        successes=result["successes"],
        failures=_to_failures(result["failures"]),
        chunks=result["chunks"],
        documents_ingested=len(pipeline.documents(viewer_id(user))),
        corpus_fingerprint=pipeline.corpus_fingerprint,
        request_id=request_id,
    )


@router.post("/files", response_model=IngestionResponse)
def ingest_files(
    files: List[UploadFile] = File(..., description="Files to ingest."),
    reset: bool = Form(True),
    share: bool = Form(False),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> IngestionResponse:
    _check_may_replace(reset, user)
    owner = _owner(user, share)
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded")

    # Persist uploads to a request-scoped temp dir; the dir is cleaned up
    # after ingestion. The loader registry expects on-disk files so it
    # can MIME-sniff and stat them.
    tmp_dir = Path(tempfile.mkdtemp(prefix="vfr_upload_"))
    paths: List[Path] = []
    try:
        for f in files:
            target = tmp_dir / Path(f.filename or "upload.bin").name
            with open(target, "wb") as out:
                shutil.copyfileobj(f.file, out)
            paths.append(target)

        t0 = time.perf_counter()
        with lock:
            result = pipeline.ingest_files(
                paths, reset=reset, owner_id=owner, owner_cap=_owner_cap(pipeline, user),
            )
        elapsed_ms = (time.perf_counter() - t0) * 1000
        _record_ingest_metrics("files", elapsed_ms, result["chunks"], len(result["failures"]))
        if user is not None:
            auth_service.record_for_user_id(
                user.id, documents_ingested=len(result["successes"]), chunks_ingested=result["chunks"]
            )

        return IngestionResponse(
            successes=[Path(p).name for p in result["successes"]],
            failures=_to_failures(result["failures"]),
            chunks=result["chunks"],
            documents_ingested=len(pipeline.documents(viewer_id(user))),
            corpus_fingerprint=pipeline.corpus_fingerprint,
            request_id=request_id,
        )
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
