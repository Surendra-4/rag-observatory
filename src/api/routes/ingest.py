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
from typing import Any, Collection, Dict, Iterator, List, Optional, Union

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse

from src import failures, usage
from src.api.dependencies import (
    can_administer,
    count_later,
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    require_admin_if_enabled,
    require_user_if_enabled,
    unauthorized,
    viewer_id,
)
from src.api.errors import UNEXPECTED, plain_reason
from src.api.ingest_schemas import IngestionResponse, IngestJobListResponse, IngestJobResponse, IngestJobState
from src.api.not_added import why_not_added
from src.api.schemas import (
    AlreadyHere,
    IngestionFailure,
    IngestPathsRequest,
    IngestTextRequest,
)
from src.api.upload_names import safe_filename
from src.auth import service as auth_service
from src.config import Settings, get_settings
from src.jobs import Job, JobContext, JobFailed, JobRegistry
from src.loaders.base import LoaderError
from src.logging_setup import get_logger
from src.metadata import check_metadata, proper_text
from src.observability import get_metrics

logger = get_logger(__name__)

router = APIRouter(tags=["ingestion"], prefix="/ingest")

# The type of a job adding someone's files, and the queue all of them share:
# they run one at a time on a thread of their own, so one waiting for the
# ingest lock never holds up an index build.
INGEST_JOB = "ingest_files"
# How long a finished job is still listed: long enough to see how it ended after a reload.
LIST_SECONDS = 60 * 60
STARTED: Dict[Union[int, str], Dict[str, Any]] = {
    202: {"model": IngestJobResponse, "description": "Saved; the job in the answer adds them."},
}


def _called(path: str, uploaded: bool) -> str:
    """What whoever sent a file knows it by. An uploaded one was saved in a temporary folder,
    made up for this request, so only its name means anything to them."""
    return proper_text(Path(path).name if uploaded else path)


def _to_failures(raw, uploaded: bool = False) -> List[IngestionFailure]:
    return [
        IngestionFailure(
            path=_called(f["path"], uploaded),
            reason=proper_text(plain_reason(f["reason"], f["path"] if uploaded else None)),
        )
        for f in (raw or [])
    ]


def _outcome(result: Dict[str, Any], user, *, uploaded: bool = False) -> Dict[str, Any]:
    """What came of each file, as the answer has it. The files are still there."""
    failures, technical = [], []
    for f in result["failures"]:
        name = _called(f["path"], uploaded)
        why = why_not_added(f["path"], f["reason"], called=name if uploaded else None)
        failures.append(IngestionFailure(path=name, reason=proper_text(why.reason)))
        if why.technical and can_administer(user):
            technical.append(IngestionFailure(path=name, reason=proper_text(why.technical)))
    return {
        "successes": [_called(path, uploaded) for path in result["successes"]],
        "failures": failures,
        "technical": technical,
        "incomplete": _to_failures(result.get("incomplete"), uploaded),
        "already_here": [
            AlreadyHere(**{**here, "path": _called(here["path"], uploaded)}) for here in result.get("already_here", [])
        ],
    }


def _record_ingest_metrics(mode: str, elapsed_ms: float, chunks: int, failure_count: int) -> None:
    """Push ingestion metrics into the registry. Never raises."""
    try:
        m = get_metrics()
        m.ingestions_total.inc(mode)
        m.ingest_latency_ms.observe(elapsed_ms)
        m.chunks_ingested_total.inc(n=chunks)
        if failure_count:
            m.ingest_failures_total.inc(n=failure_count)
    except Exception as exc:  # pragma: no cover
        logger.warning("Added files could not be counted (%s)", type(exc).__name__)


def _when_stored(pipeline, owner: Optional[str]) -> Dict[str, Any]:
    """When each document in front of ``owner`` was stored: compared with the same from
    before, this tells which ones a request stored. Used under the ingest lock."""
    return {doc["doc_id"]: doc["added_at"] for doc in pipeline.documents(owner)}


def _files_stored(pipeline, owner: Optional[str], before: Dict[str, Any], paths: List[str]) -> List[str]:
    """Those of the files at ``paths`` that something is stored of now and was not
    before. One that was there already is left alone, and of two that say the same one is kept."""
    new = {
        doc["source_path"] for doc in pipeline.documents(owner)
        if doc["doc_id"] not in before or doc["added_at"] != before[doc["doc_id"]]
    }
    return [path for path in paths if proper_text(path) in new]


def _count_added(
    count: usage.Count, user, stored: Collection[str], sent: int, passages: int, elapsed_ms: float, removed: int = 0,
) -> None:
    """Count what a request added: ``stored`` are the names of the files that something
    was stored of, out of ``sent``. Of a name nothing is taken but the type. ``removed``
    files went first (``reset``): each counts as one that was deleted."""
    if removed:
        count(viewer_id(user), "file_deleted", times=removed)
    # What several files took and gave together says nothing of any one of them.
    alone = {"n": passages, "ms": round(elapsed_ms)} if sent == 1 else {}
    count(
        viewer_id(user), "file_added", kinds=[usage.kind_of_file(name) for name in stored], **alone,
        own={"documents_ingested": len(stored), "chunks_ingested": passages},
    )


def remove_uploaded(folder: Path) -> None:
    """Remove the folder that files sent here were saved in. The answer does not
    depend on it, but whoever runs the server has to know of files left behind."""
    shutil.rmtree(folder, ignore_errors=True)
    if folder.exists():
        logger.error("Could not fully remove %s, which holds files that people sent", folder)


def check_may_replace(reset: bool, user) -> None:
    """Replacing wipes files first (the caller's own, and everything where nobody signs in), so only the admin may do it."""
    if reset and not can_administer(user):
        raise HTTPException(
            status_code=403,
            detail="Only the admin account can replace the index. Send reset=false to add documents.",
        )


def owner_for(user, share: bool) -> Optional[str]:
    """Who the new documents belong to: the caller.

    Where people have accounts every file belongs to the account that adds it, and none
    can be added for everyone, by the admin neither. Where nobody signs in there are no
    accounts to own them, and ``share`` says so also for someone who is signed in.
    """
    if share and get_settings().auth.required:
        raise HTTPException(status_code=403, detail="Files belong to the account that adds them.")
    return None if share else viewer_id(user)


async def replacing(request: Request) -> Optional[str]:
    """``?replaces=<doc_id>``: the one file or text of this request is a changed version of that document, and takes its
    place. Only on a server with pipelines (src/pipelines). Any other passes over it, as over every name it does not know;
    so it is read here and is not in ``/openapi.json``, which has to stay as it is there."""
    return (request.query_params.get("replaces") or None) if get_settings().pipelines.enabled else None


def check_may_take_the_place(pipeline, user, owner: Optional[str], doc_id: Optional[str], sent: int) -> None:
    """Whether what is added for ``owner`` may replace the document: whoever may delete it may do that. Any other
    answers 404, like an id that never existed."""
    if doc_id is None:
        return
    doc = pipeline.readable_document(viewer_id(user), doc_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="No such document.")
    # Where nobody signs in the two can still differ in whose they are. With accounts the new file is the caller's, who
    # may read the old one.
    if doc["owner_id"] != owner and not get_settings().auth.required:
        raise HTTPException(
            status_code=409,
            detail="One of the two would be shared with everyone and the other not. Add the new file for the same people "
                   "as the old one, or delete the old one yourself.",
        )
    if sent != 1:
        raise HTTPException(status_code=422, detail="Only one file can take the place of another. Send it by itself.")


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


def passages_per_account(settings: Settings) -> Optional[int]:
    """The most passages one account may hold, or None for no limit. On a server that
    holds only so many, no more than a third of them unless its settings say otherwise:
    one account is not to take all the room there is."""
    cfg = settings.ingestion
    if cfg.max_chunks_per_user is None and cfg.max_chunks is not None:
        return max(1, cfg.max_chunks // 3)
    return cfg.max_chunks_per_user


def allowance_for(pipeline, user) -> Optional[int]:
    return None if can_administer(user) else passages_per_account(pipeline.settings)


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
    count: usage.Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
    replaces: Optional[str] = Depends(replacing),
) -> IngestionResponse:
    check_may_replace(body.reset, user)
    owner = owner_for(user, body.share)
    replaces = None if body.reset else replaces
    check_may_take_the_place(pipeline, user, owner, replaces, len(body.documents))
    most = pipeline.settings.ingestion.max_documents_per_request
    if len(body.documents) > most:
        raise HTTPException(
            status_code=413,
            detail=f"One request takes up to {most:,} texts, and this one has {len(body.documents):,}. "
                   "Send them in several requests, or as one text.",
        )
    if body.metadatas is not None and len(body.metadatas) != len(body.documents):
        raise HTTPException(
            status_code=400,
            detail=f"metadatas length ({len(body.metadatas)}) must equal documents length ({len(body.documents)})",
        )
    for i, metadata in enumerate(body.metadatas or []):
        check_metadata(metadata, f"metadatas[{i}]")
    t0 = time.perf_counter()
    with lock, adding_for(owner, pipeline):
        before = {} if body.reset else _when_stored(pipeline, owner)
        added = pipeline.ingest_documents(
            body.documents, metadatas=body.metadatas, reset=body.reset,
            owner_id=owner, owner_cap=allowance_for(pipeline, user), **_instead_of(replaces),
        )
        now = _when_stored(pipeline, owner)
        blank = {i for i, text in enumerate(body.documents) if not text.strip()}  # nothing of these was stored
        ids = [pipeline.id_of(text, owner, reset=body.reset) for text in body.documents]
        last = {doc_id: i for i, doc_id in enumerate(ids) if doc_id in added.documents}  # of the same twice, it is stored
        already_here = [
            AlreadyHere(path=f"text:{i}", **pipeline.known_as(doc_id))
            for i, doc_id in enumerate(ids) if i not in blank and last.get(doc_id) != i
        ]
        replaced = _replaced(pipeline, user, replaces, ids[0], added.kept)
    elapsed_ms = (time.perf_counter() - t0) * 1000
    _record_ingest_metrics("text", elapsed_ms, added, 0)
    # The same text sent twice is one document.
    stored = [doc_id for doc_id in set(ids) if doc_id in now and (doc_id not in before or now[doc_id] != before[doc_id])]
    _count_added(
        count, user, ["pasted.txt"] * len(stored), len(body.documents), int(added), elapsed_ms, added.files_removed,
    )
    return IngestionResponse(
        successes=[f"text:{i}" for i in range(len(body.documents)) if i not in blank],
        failures=[IngestionFailure(path=f"text:{i}", reason="It holds no text.") for i in sorted(blank)],
        already_here=already_here,
        chunks=int(added),
        chunks_replaced=added.replaced,
        not_cleaned=added.not_cleaned,
        documents_ingested=len(pipeline.documents(viewer_id(user))),
        corpus_fingerprint=fingerprint_for(pipeline, user),
        request_id=request_id,
        **replaced,
    )


@router.post("/paths", response_model=IngestionResponse, dependencies=[Depends(require_admin_if_enabled)])
def ingest_paths(
    body: IngestPathsRequest,
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    count: usage.Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> IngestionResponse:
    owner = owner_for(user, body.share)
    kwargs = {"reset": body.reset, "owner_id": owner}
    if body.fail_fast is not None:
        kwargs["fail_fast"] = body.fail_fast
    t0 = time.perf_counter()
    with lock, adding_for(owner, pipeline):
        before = {} if body.reset else _when_stored(pipeline, owner)
        result = pipeline.ingest_files(body.paths, **kwargs)
        stored = _files_stored(pipeline, owner, before, result["successes"])
    elapsed_ms = (time.perf_counter() - t0) * 1000
    _record_ingest_metrics("paths", elapsed_ms, result["chunks"], len(result["failures"]))
    _count_added(count, user, stored, len(body.paths), result["chunks"], elapsed_ms, result.get("files_removed", 0))
    return IngestionResponse(
        **_outcome(result, user),
        chunks=result["chunks"],
        chunks_replaced=result["replaced"],
        not_cleaned=result.get("not_cleaned", 0),
        documents_ingested=len(pipeline.documents(viewer_id(user))),
        corpus_fingerprint=fingerprint_for(pipeline, user),
        request_id=request_id,
    )


def _instead_of(replaces: Optional[str]) -> Dict[str, str]:
    return {} if replaces is None else {"instead_of": replaces}


def _replaced(pipeline, user, was: Optional[str], now: Optional[str], kept: int) -> Dict[str, Any]:
    """What the answer says of a document that gave its place to this file, after what whoever sent it keeps about it went along.
    Nothing if it kept its place. Used under the ingest lock, so that nobody replaces the new one before that is done."""
    if was is None or now is None or (now != was and pipeline.document(was) is not None):
        return {}
    if now == was:
        kept = pipeline.document(now)["chunk_count"]
    else:
        from src.pipelines.sources import take_along

        take_along(pipeline, viewer_id(user), was, now)
    return {"replaced": {"doc_id": was, "by": now, "kept": kept}}


def ingest_saved_files(
    paths: List[Path], *, reset: bool, owner: Optional[str], pipeline, lock, user, request_id: str,
    count: usage.Count = usage.record, replaces: Optional[str] = None,
) -> IngestionResponse:
    """Ingest uploaded files that have been written to disk, for ``owner``.

    Shared by the one-request upload below and by the upload in parts
    (:mod:`src.api.routes.uploads`), so both count and answer the same way. A
    request gives the ``count`` that waits for its answer; a job has answered.
    """
    t0 = time.perf_counter()
    with lock, adding_for(owner, pipeline):
        before = {} if reset else _when_stored(pipeline, owner)
        result = pipeline.ingest_files(
            paths, reset=reset, owner_id=owner, owner_cap=allowance_for(pipeline, user), **_instead_of(replaces),
        )
        stored = _files_stored(pipeline, owner, before, result["successes"])
        replaced = _replaced(pipeline, user, replaces, result.get("by"), result.get("kept", 0))
    elapsed_ms = (time.perf_counter() - t0) * 1000
    _record_ingest_metrics("files", elapsed_ms, result["chunks"], len(result["failures"]))
    _count_added(count, user, stored, len(paths), result["chunks"], elapsed_ms, result.get("files_removed", 0))
    return IngestionResponse(
        **_outcome(result, user, uploaded=True),
        chunks=result["chunks"],
        chunks_replaced=result["replaced"],
        not_cleaned=result.get("not_cleaned", 0),
        documents_ingested=len(pipeline.documents(viewer_id(user))),
        corpus_fingerprint=fingerprint_for(pipeline, user),
        request_id=request_id,
        **replaced,
    )


def background_jobs(request: Request) -> Optional[JobRegistry]:
    """The job registry, or None on the hosted site, which has none and so adds files in the request."""
    return getattr(request.app.state, "job_registry", None)


def _plain_error(exc: Exception) -> str:
    """What a request doing the same work would have answered (see :mod:`src.api.errors`)."""
    if isinstance(exc, (LoaderError, FileNotFoundError)) or (isinstance(exc, ValueError) and not isinstance(exc, UnicodeError)):
        return plain_reason(str(exc))
    return UNEXPECTED


def _add_in_background(
    ctx: JobContext, *, paths: List[Path], folder: Path, reset: bool, owner_id: Optional[str],
    pipeline, lock, user, request_id: str, replaces: Optional[str] = None,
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
                request_id=request_id, replaces=replaces,
            )
        finally:
            lock.release()
    except Exception as exc:
        # No traceback: it would quote the folder the files were saved in, and their names.
        logger.error("Adding files failed in job %s (%s)", ctx.job.id, type(exc).__name__)
        told = _plain_error(exc)
        if told == UNEXPECTED:
            failures.unforeseen(exc, job=ctx.job.type)
        raise JobFailed(told) from None
    finally:
        remove_uploaded(folder)
    ctx.set_progress(100, "Done")
    return result.model_dump()


def start_ingest_job(
    registry: JobRegistry, paths: List[Path], folder: Path, *, reset: bool, owner: Optional[str],
    pipeline, lock, user, request_id: str, replaces: Optional[str] = None,
) -> JSONResponse:
    """Hand files saved in ``folder`` to a job that adds them and then removes
    the folder, and answer 202 with it. Only the caller may see the job's
    files and outcome; the admin's job list shows neither."""
    account = viewer_id(user)
    job = registry.submit(
        INGEST_JOB, _add_in_background, label="Add files", owner=account,
        private={"files": [p.name for p in paths], "folder": folder}, queue=INGEST_JOB,
        paths=paths, folder=folder, reset=reset, owner_id=owner, pipeline=pipeline, lock=lock, user=user,
        request_id=request_id, replaces=replaces,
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
            remove_uploaded(folder)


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
    reset: bool = Form(
        False,
        description="Remove files first (admin only): your own and, where people have accounts, those without an owner. "
                    "Where nobody signs in, everything.",
    ),
    share: bool = Form(False),
    background: bool = Form(False, description="Answer at once with a job that adds them, where the server runs jobs."),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    registry=Depends(background_jobs),
    user=Depends(require_user_if_enabled),
    count: usage.Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
    replaces: Optional[str] = Depends(replacing),
):
    check_may_replace(reset, user)
    owner = owner_for(user, share)
    if not files:
        raise HTTPException(status_code=400, detail="No files uploaded")
    replaces = None if reset else replaces
    check_may_take_the_place(pipeline, user, owner, replaces, len(files))

    # Persist uploads to a request-scoped temp dir, removed after ingestion by
    # this request or by the job it starts. The loader registry expects
    # on-disk files so it can MIME-sniff and stat them.
    tmp_dir = Path(tempfile.mkdtemp(prefix="rag_upload_"))
    paths: List[Path] = []
    handed_over = False
    try:
        for number, f in enumerate(files):
            # Each in a folder of its own: files from different folders can have one name.
            target = tmp_dir / str(number) / safe_filename(f.filename)
            target.parent.mkdir()
            with open(target, "wb") as out:
                shutil.copyfileobj(f.file, out)
            paths.append(target)
        if background and registry is not None:
            started = start_ingest_job(
                registry, paths, tmp_dir, reset=reset, owner=owner, pipeline=pipeline, lock=lock, user=user,
                request_id=request_id, replaces=replaces,
            )
            handed_over = True
            return started
        return ingest_saved_files(
            paths, reset=reset, owner=owner, pipeline=pipeline, lock=lock, user=user, request_id=request_id,
            count=count, replaces=replaces,
        )
    finally:
        if not handed_over:
            remove_uploaded(tmp_dir)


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
