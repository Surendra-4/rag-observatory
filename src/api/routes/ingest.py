"""Ingestion endpoints: text bodies, server-side paths, and multipart file upload.

A server that runs background jobs (a full local one, not the hosted site) can
add uploaded files after it has answered: the request saves them and answers
202 with a job, which waits its turn, adds them, and keeps the outcome for the
person who sent them (``GET /ingest/jobs/{id}``).
"""

from __future__ import annotations

import math
import shutil
import tempfile
import time
from contextlib import contextmanager, nullcontext
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Union

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse

from src.api.dependencies import (
    can_administer,
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    require_admin_if_enabled,
    require_user_if_enabled,
    unauthorized,
    viewer_id,
)
from src.api.errors import plain_reason
from src.api.ingest_schemas import IngestJobListResponse, IngestJobResponse, IngestJobState
from src.api.schemas import (
    IngestionFailure,
    IngestionResponse,
    IngestPathsRequest,
    IngestTextRequest,
)
from src.api.upload_names import safe_filename
from src.auth import service as auth_service
from src.jobs import Job, JobContext, JobFailed, JobRegistry
from src.loaders.base import LoaderError
from src.logging_setup import get_logger
from src.observability import get_metrics

logger = get_logger(__name__)

router = APIRouter(tags=["ingestion"], prefix="/ingest")

# The type of a job adding someone's files, and the queue all of them share:
# they run one at a time on a thread of their own, so one waiting for the
# ingest lock never holds up an index build.
INGEST_JOB = "ingest_files"
# How long a finished job is still listed: long enough to see how it ended after a reload.
LIST_SECONDS = 60 * 60
# What src.api.errors answers for an error nobody planned for.
_UNEXPECTED = "Something went wrong on the server. If it keeps happening, tell the admin and quote the reference."
STARTED: Dict[Union[int, str], Dict[str, Any]] = {
    202: {"model": IngestJobResponse, "description": "Saved; the job in the answer adds them."},
}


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


@contextmanager
def adding_for(owner: Optional[str], pipeline) -> Iterator[None]:
    """Store files for ``owner`` only while their account exists. Used under the ingest lock.

    Someone may delete their account while a file of theirs waits its turn or is
    being read. Stored after that, it would belong to nobody: no one could see
    it, or delete it. So the account is looked up before, and again once the
    file is stored, or storing it failed: some of it may be there all the same.
    Deleting an account removes its files, then the account, then looks for
    files once more (:func:`src.api.routes.account.delete_account`). Whichever
    of the two comes last sees what the other did and removes the file, also
    when they run on different instances.
    """
    if owner is not None and not auth_service.account_exists(owner):
        raise unauthorized()
    try:
        yield
    finally:
        if owner is not None and not auth_service.account_exists(owner):
            pipeline.forget_account(owner)
            raise unauthorized()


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
    with lock, adding_for(owner, pipeline):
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
    owner = owner_for(user, body.share)
    kwargs = {"reset": body.reset, "owner_id": owner}
    if body.fail_fast is not None:
        kwargs["fail_fast"] = body.fail_fast
    t0 = time.perf_counter()
    with lock, adding_for(owner, pipeline):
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
    with lock, adding_for(owner, pipeline):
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


def background_jobs(request: Request) -> Optional[JobRegistry]:
    """The job registry, or None on the hosted site, which has none and so adds files in the request."""
    return getattr(request.app.state, "job_registry", None)


def _plain_error(exc: Exception) -> str:
    """What a request doing the same work would have answered (see :mod:`src.api.errors`)."""
    if isinstance(exc, (LoaderError, FileNotFoundError)) or (isinstance(exc, ValueError) and not isinstance(exc, UnicodeError)):
        return plain_reason(str(exc))
    return _UNEXPECTED


def _add_in_background(
    ctx: JobContext, *, paths: List[Path], folder: Path, reset: bool, owner_id: Optional[str],
    pipeline, lock, user, request_id: str,
) -> Dict[str, Any]:
    """Add files saved for a request that has been answered already, then remove their folder."""
    try:
        if not lock.acquire(blocking=False):
            ctx.set_progress(0, "Waiting to start")
            lock.acquire()
        try:
            ctx.set_progress(0, f"Reading {len(paths)} file{'' if len(paths) == 1 else 's'}")
            result = ingest_saved_files(
                paths, reset=reset, owner=owner_id, pipeline=pipeline, lock=nullcontext(), user=user,
                request_id=request_id,
            )
        finally:
            lock.release()
    except Exception as exc:
        # No traceback: it would quote the folder the files were saved in, and their names.
        logger.error("Adding files failed in job %s (%s)", ctx.job.id, type(exc).__name__)
        raise JobFailed(_plain_error(exc)) from None
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    ctx.set_progress(100, "Done")
    return result.model_dump()


def start_ingest_job(
    registry: JobRegistry, paths: List[Path], folder: Path, *, reset: bool, owner: Optional[str],
    pipeline, lock, user, request_id: str,
) -> JSONResponse:
    """Hand files saved in ``folder`` to a job that adds them and then removes
    the folder, and answer 202 with it. Only the caller may see the job's
    files and outcome; the admin's job list shows neither."""
    account = viewer_id(user)
    job = registry.submit(
        INGEST_JOB, _add_in_background, label="Add files", owner=account,
        private={"files": [p.name for p in paths], "folder": folder}, queue=INGEST_JOB,
        paths=paths, folder=folder, reset=reset, owner_id=owner, pipeline=pipeline, lock=lock, user=user,
        request_id=request_id,
    )
    if account is not None and not auth_service.account_exists(account):
        forget_jobs(registry, account)  # deleted since this request began, so nobody else will
        raise unauthorized()
    started = IngestJobResponse(job=_state(job), request_id=request_id)
    return JSONResponse(status_code=202, content=started.model_dump(mode="json"))


def forget_jobs(registry: JobRegistry, account: str) -> None:
    """Forget the jobs a deleted account started, and remove the files still
    waiting in them. None is being read: that takes the account (``adding_for``)."""
    for job in registry.forget_account(account):
        folder = (job.private or {}).get("folder")
        if folder is not None:
            shutil.rmtree(folder, ignore_errors=True)


def _yours(job: Job, user) -> bool:
    return job.type == INGEST_JOB and job.is_personal and job.owner == viewer_id(user)


def _state(job: Job) -> IngestJobState:
    return IngestJobState(
        job_id=job.id, status=job.status.value, message=job.message, files=(job.private or {}).get("files", []),
        result=job.result, error=job.error,
        # Whole seconds: how long adding took depends on how much everyone has
        # stored, and a member is told nothing that exact about the server.
        created_at=math.floor(job.created_at),
        finished_at=None if job.finished_at is None else math.ceil(job.finished_at),
    )


@router.post("/files", response_model=IngestionResponse, responses=STARTED)
def ingest_files(
    files: List[UploadFile] = File(..., description="Files to ingest."),
    reset: bool = Form(True),
    share: bool = Form(False),
    background: bool = Form(False, description="Answer at once with a job that adds them, where the server runs jobs."),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    registry=Depends(background_jobs),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
):
    check_may_replace(reset, user)
    owner = owner_for(user, share)
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded")

    # Persist uploads to a request-scoped temp dir, removed after ingestion by
    # this request or by the job it starts. The loader registry expects
    # on-disk files so it can MIME-sniff and stat them.
    tmp_dir = Path(tempfile.mkdtemp(prefix="vfr_upload_"))
    paths: List[Path] = []
    handed_over = False
    try:
        for f in files:
            target = tmp_dir / safe_filename(f.filename)
            with open(target, "wb") as out:
                shutil.copyfileobj(f.file, out)
            paths.append(target)
        if background and registry is not None:
            started = start_ingest_job(
                registry, paths, tmp_dir, reset=reset, owner=owner, pipeline=pipeline, lock=lock, user=user,
                request_id=request_id,
            )
            handed_over = True
            return started
        return ingest_saved_files(
            paths, reset=reset, owner=owner, pipeline=pipeline, lock=lock, user=user, request_id=request_id,
        )
    finally:
        if not handed_over:
            shutil.rmtree(tmp_dir, ignore_errors=True)


@router.get("/jobs", response_model=IngestJobListResponse)
def list_ingest_jobs(
    registry=Depends(background_jobs),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> IngestJobListResponse:
    """Your jobs adding files: those still running, and those finished in the last hour."""
    since = time.time() - LIST_SECONDS
    jobs = [] if registry is None else [
        _state(job) for job in registry.list_jobs(job_type=INGEST_JOB)
        if _yours(job, user) and (job.finished_at is None or job.finished_at >= since)
    ]
    return IngestJobListResponse(jobs=jobs, request_id=request_id)


@router.get("/jobs/{job_id}", response_model=IngestJobResponse)
def get_ingest_job(
    job_id: str,
    registry=Depends(background_jobs),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> IngestJobResponse:
    """One of your jobs adding files. Anyone else's does not exist, to you."""
    job = registry.get(job_id) if registry is not None else None
    if job is None or not _yours(job, user):
        raise HTTPException(status_code=404, detail="No such job.")
    return IngestJobResponse(job=_state(job), request_id=request_id)
