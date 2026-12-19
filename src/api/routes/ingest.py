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
from src.api.errors import plain_reason
from src.api.schemas import (
    IngestionFailure,
    IngestionResponse,
    IngestPathsRequest,
    IngestTextRequest,
)
from src.api.upload_names import safe_filename
from src.auth import service as auth_service
from src.observability import get_metrics

router = APIRouter(tags=["ingestion"], prefix="/ingest")


def _to_failures(raw) -> List[IngestionFailure]:
    return [IngestionFailure(path=f["path"], reason=plain_reason(f["reason"])) for f in (raw or [])]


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


def check_may_replace(reset: bool, user) -> None:
    """Replacing wipes everyone's documents, so only the admin may do it."""
    if reset and not can_administer(user):
        raise HTTPException(
            status_code=403,
            detail="Only the admin account can replace the index. Send reset=false to add documents.",
        )


def owner_for(user, share: bool) -> Optional[str]:
    """Who the new documents belong to: the caller, or no one when shared.

    Sharing puts text in front of every account, so only the admin may. Without
    a login (an open local instance) there is no one to own them.
    """
    if share and not can_administer(user):
        raise HTTPException(status_code=403, detail="Only the admin account can share documents with everyone.")
    return None if share else viewer_id(user)


def allowance_for(pipeline, user) -> Optional[int]:
    return None if can_administer(user) else pipeline.settings.ingestion.max_chunks_per_user


def fingerprint_for(pipeline, user) -> Optional[str]:
    """The server's corpus fingerprint, for the admin only: it changes whenever
    anyone adds or removes a file."""
    return pipeline.corpus_fingerprint if can_administer(user) else None


@router.post("/text", response_model=IngestionResponse)
def ingest_text(
    body: IngestTextRequest,
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> IngestionResponse:
    check_may_replace(body.reset, user)
    owner = owner_for(user, body.share)
    if body.metadatas is not None and len(body.metadatas) != len(body.documents):
        raise HTTPException(
            status_code=400,
            detail=f"metadatas length ({len(body.metadatas)}) must equal documents length ({len(body.documents)})",
        )
    t0 = time.perf_counter()
    with lock:
        chunks = pipeline.ingest_documents(
            body.documents, metadatas=body.metadatas, reset=body.reset,
            owner_id=owner, owner_cap=allowance_for(pipeline, user),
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
        corpus_fingerprint=fingerprint_for(pipeline, user),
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
    kwargs = {"reset": body.reset, "owner_id": owner_for(user, body.share)}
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
        corpus_fingerprint=fingerprint_for(pipeline, user),
        request_id=request_id,
    )


def ingest_saved_files(
    paths: List[Path], *, reset: bool, owner: Optional[str], pipeline, lock, user, request_id: str,
) -> IngestionResponse:
    """Ingest uploaded files that have been written to disk, for ``owner``.

    Shared by the one-request upload below and by the upload in parts
    (:mod:`src.api.routes.uploads`), so both count and answer the same way.
    """
    t0 = time.perf_counter()
    with lock:
        result = pipeline.ingest_files(
            paths, reset=reset, owner_id=owner, owner_cap=allowance_for(pipeline, user),
        )
    elapsed_ms = (time.perf_counter() - t0) * 1000
    _record_ingest_metrics("files", elapsed_ms, result["chunks"], len(result["failures"]))
    if user is not None:
        auth_service.record_for_user_id(
            user.id, documents_ingested=len(result["successes"]), chunks_ingested=result["chunks"]
        )
    return IngestionResponse(
        successes=[Path(p).name for p in result["successes"]],
        # The folder was made up for this request; only the name means anything to the sender.
        # Saved under a temporary folder: neither it nor the exception's class is the sender's business.
        failures=[
            IngestionFailure(path=Path(f["path"]).name, reason=plain_reason(f["reason"], f["path"]))
            for f in result["failures"]
        ],
        chunks=result["chunks"],
        documents_ingested=len(pipeline.documents(viewer_id(user))),
        corpus_fingerprint=fingerprint_for(pipeline, user),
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
    check_may_replace(reset, user)
    owner = owner_for(user, share)
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded")

    # Persist uploads to a request-scoped temp dir; the dir is cleaned up
    # after ingestion. The loader registry expects on-disk files so it
    # can MIME-sniff and stat them.
    tmp_dir = Path(tempfile.mkdtemp(prefix="vfr_upload_"))
    paths: List[Path] = []
    try:
        for f in files:
            target = tmp_dir / safe_filename(f.filename)
            with open(target, "wb") as out:
                shutil.copyfileobj(f.file, out)
            paths.append(target)
        return ingest_saved_files(
            paths, reset=reset, owner=owner, pipeline=pipeline, lock=lock, user=user, request_id=request_id,
        )
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
