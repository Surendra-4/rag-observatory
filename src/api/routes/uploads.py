"""Uploading one large file in parts.

A serverless host refuses a request body over a few megabytes, and its
instances share no disk. So a big file is sent a few megabytes at a time, the
parts wait in the database, and when the last one is in the file is put
together and ingested like any other upload.

* ``POST   /ingest/uploads``                     — say what is coming
* ``PUT    /ingest/uploads/{id}/parts/{n}``      — send part ``n`` (raw bytes)
* ``POST   /ingest/uploads/{id}/finish``         — put it together and ingest it
* ``DELETE /ingest/uploads/{id}``                — give up

Finishing with ``"background": true`` on a server that runs jobs puts the file
together and takes the upload as usual, then answers 202 with a job that adds
it (see :mod:`src.api.routes.ingest`).

An upload belongs to whoever started it. To anyone else it does not exist.

What one person may have waiting is held to the sizes they declare: every part
must be exactly as long as the file's size implies. The server as a whole takes a
few times that, and there only what has arrived counts, or a few accounts that
announce files and send nothing would keep everyone else out. An upload that has
gone silent makes room as soon as somebody needs it.

A part is written once. Sent again, after a dropped connection, it is compared with
the one that is here and not written anew: what a database replaces it keeps for a
while, so one part sent over and over would fill it.

A file is finished once. After it has been put together, the upload and its
parts are deleted in one transaction, and only the request whose delete removed
the row goes on to ingest; any other answers 404. Two such deletes cannot both
remove the row: SQLite lets one writer at a time, and under Postgres's READ
COMMITTED the second DELETE waits for the first transaction to end, then
re-checks the row, finds it gone, and removes nothing.

Rows are always locked upload first, then its parts, so no two of these
requests wait on each other.
"""

from __future__ import annotations

import math
import tempfile
import time
from contextlib import nullcontext
from pathlib import Path
from typing import Any, Optional, Tuple, cast

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from sqlalchemy import ColumnElement, CursorResult, delete, false, func, select, text, update
from sqlalchemy.orm import Session

from src.api.dependencies import (
    count_later,
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    require_user_if_enabled,
    viewer_id,
)
from src.api.ingest_schemas import IngestionResponse
from src.api.routes.ingest import (
    STARTED,
    background_jobs,
    check_may_replace,
    check_may_take_the_place,
    ingest_saved_files,
    owner_for,
    remove_uploaded,
    replacing,
    start_ingest_job,
)
from src.api.schemas import (
    UploadCancelledResponse,
    UploadCreatedResponse,
    UploadCreateRequest,
    UploadFinishRequest,
    UploadPartResponse,
)
from src.api.upload_names import safe_filename
from src.auth import service as auth_service
from src.config import Settings, get_settings
from src.db.models import Upload, UploadPart
from src.db.session import qualified_name, session_scope
from src.logging_setup import get_logger
from src.usage import Count

logger = get_logger(__name__)

router = APIRouter(tags=["ingestion"], prefix="/ingest/uploads")

# Small enough to pass a 4.5 MB request limit with room for the headers.
PART_BYTES = 3 * 1024 * 1024
# An upload of which no new part has come for this long is swept away by the next one.
KEEP_SECONDS = 60 * 60
# And after this long already where there is no room for somebody's next file or part. A
# part takes less on any line of 200 kilobits a second.
SILENT_SECONDS = 2 * 60
# What one person may have waiting at once, so parts cannot fill the database:
# this many bytes, or one file as large as the server takes if that is more
# (see :func:`waiting_allowance`), in at most this many uploads.
WAITING_BYTES = 64 * 1024 * 1024
WAITING_UPLOADS = 20
# What the whole server may hold of parts that have arrived: this many times one
# person's bytes, however many accounts there are. So one account has a third at most.
SERVER_TIMES = 3
# How long finishing waits for another file being added before it says the
# server is busy. Nothing has been touched by then, so it can be tried again.
BUSY_WAIT_SECONDS = 30.0

# The body of a part is read by hand (see _part_body); this says what it is.
_RAW_PART = {
    "requestBody": {
        "required": True,
        "content": {
            "application/octet-stream": {
                "schema": {"type": "string", "contentMediaType": "application/octet-stream", "title": "Data"},
            },
        },
    },
}


def upload_limit(settings: Optional[Settings] = None) -> int:
    """The largest file the web form may send to this server."""
    cfg = (settings or get_settings()).ingestion
    return cfg.max_upload_bytes or cfg.max_file_size_bytes


def waiting_allowance(settings: Optional[Settings] = None) -> int:
    """Bytes one person may have waiting: always room for one file as large as
    the server takes."""
    return max(WAITING_BYTES, upload_limit(settings))


def _megabytes(size: int) -> str:
    return f"{size / (1024 * 1024):.0f} MB" if size >= 1024 * 1024 else f"{max(1, round(size / 1024))} KB"


def _bytes(size: int) -> str:
    return "1 byte" if size == 1 else f"{size} bytes"


def _part_count(size: int) -> int:
    return math.ceil(size / PART_BYTES)


def _part_size(size: int, n: int) -> Optional[int]:
    """How long part ``n`` of a ``size``-byte file is, or None if it has no such part."""
    if not 0 <= n < _part_count(size):
        return None
    return min(PART_BYTES, size - n * PART_BYTES)


def _theirs(user) -> ColumnElement[bool]:
    owner = viewer_id(user)
    return Upload.user_id == owner if owner is not None else Upload.user_id.is_(None)


def _no_such_upload() -> HTTPException:
    return HTTPException(status_code=404, detail="No such upload.")


def _mine(db: Session, upload_id: str, user, *, lock: bool = False) -> Upload:
    query = select(Upload).where(Upload.id == upload_id, _theirs(user))
    if lock:
        query = query.with_for_update()
        if db.get_bind().dialect.name == "sqlite":
            # No row locks there, but one writer at a time, and any write counts:
            # this one touches nothing.
            db.execute(update(Upload).where(false()).values(size=0))
    upload = db.execute(query).scalar_one_or_none()
    if upload is None:
        raise _no_such_upload()
    return upload


def _take(db: Session, upload_id: str, user) -> bool:
    """Delete the upload and its parts. True only for the one call that removed the row."""
    removed = cast(CursorResult[Any], db.execute(delete(Upload).where(Upload.id == upload_id, _theirs(user)))).rowcount
    if removed:
        db.execute(delete(UploadPart).where(UploadPart.upload_id == upload_id))
    return bool(removed)


def _sweep(db: Session, silent_for: int, but: str = "") -> None:
    """Forget uploads of which no new part has come for that long, except ``but``, and
    parts whose upload is gone.

    Postgres does not let a part outlive its upload (the foreign key). SQLite
    does not enforce one, so any such part is swept here.
    """
    db.execute(delete(Upload).where(Upload.heard_at < int(time.time()) - silent_for, Upload.id != but))
    db.execute(delete(UploadPart).where(UploadPart.upload_id.not_in(select(Upload.id))))


def _one_at_a_time(db: Session) -> None:
    """Make new uploads wait for each other until committed, so two at once
    cannot both fit under an allowance only one of them fits under.

    SQLite does so already: the sweep that follows is a write, and SQLite lets
    one writer at a time. This lock conflicts with itself, and with the row
    writes of a finish or cancel (which wait a few milliseconds), but not with
    reads or with storing a part.
    """
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text(f"LOCK TABLE {qualified_name(Upload)} IN SHARE ROW EXCLUSIVE MODE"))


def _waiting(db: Session, user) -> Tuple[int, int]:
    """How many uploads of theirs wait, and their declared bytes (which bound what is stored)."""
    count, size = db.execute(
        select(func.count(), func.coalesce(func.sum(Upload.size), 0)).select_from(Upload).where(_theirs(user))
    ).one()
    return int(count), int(size)


def _is_full(db: Session, size: int) -> bool:
    """Whether ``size`` more bytes are too much for the server beside the parts that are
    here. Parts that arrive in the same moment can go a little over it. (Neither database
    reads a part to say how long it is.)"""
    here = db.scalar(select(func.coalesce(func.sum(func.length(UploadPart.data)), 0))) or 0
    return int(here) + size > SERVER_TIMES * waiting_allowance()


SERVER_IS_BUSY = "The server is busy with other uploads. Try again in a few minutes."


def _no_room(db: Session, user, size: int) -> Optional[str]:
    """Why a file of ``size`` bytes cannot be sent now, or None if it can."""
    count, waiting = _waiting(db, user)
    if count >= WAITING_UPLOADS or waiting + size > waiting_allowance():
        return "Earlier uploads are still waiting to finish. Try again in a few minutes."
    return SERVER_IS_BUSY if _is_full(db, size) else None


@router.post("", response_model=UploadCreatedResponse, status_code=201)
def create_upload(
    body: UploadCreateRequest,
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> UploadCreatedResponse:
    limit = upload_limit()
    name = safe_filename(body.filename)
    if body.size > limit:
        raise HTTPException(
            status_code=413,
            detail=f"{name} is {_megabytes(body.size)}. This server takes files up to {_megabytes(limit)}.",
        )
    with session_scope() as db:
        _one_at_a_time(db)
        _sweep(db, KEEP_SECONDS)
        if user is not None:
            auth_service.hold_account(db, user.id)
        full = _no_room(db, user, body.size)
        if full is not None:
            _sweep(db, SILENT_SECONDS)
            full = _no_room(db, user, body.size)
        if full is None:
            upload = Upload(user_id=viewer_id(user), filename=name, size=body.size, heard_at=int(time.time()))
            db.add(upload)
            db.flush()
            upload_id = upload.id
    if full is not None:  # refused only now, so that the sweep is kept
        raise HTTPException(status_code=429, detail=full)
    return UploadCreatedResponse(
        upload_id=upload_id, part_size=PART_BYTES, parts=_part_count(body.size), request_id=request_id,
    )


async def _part_body(request: Request) -> bytes:
    """The body of a part, read with a hard cap.

    Refused as soon as more than a part has arrived, or straight away when
    Content-Length says it will, so the rest is never read into memory.
    """
    too_big = HTTPException(status_code=413, detail=f"A part holds up to {_megabytes(PART_BYTES)}.")
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > PART_BYTES:
        raise too_big
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > PART_BYTES:
            raise too_big
    return bytes(data)


@router.put("/{upload_id}/parts/{n}", response_model=UploadPartResponse, openapi_extra=_RAW_PART)
def put_part(
    upload_id: str,
    n: int,
    user=Depends(require_user_if_enabled),  # before the body: no login, nothing is read
    data: bytes = Depends(_part_body),
    request_id: str = Depends(get_request_id),
) -> UploadPartResponse:
    with session_scope() as db:  # before this upload is locked, so that no two of these wait on each other
        here = select(UploadPart.n).join(Upload, Upload.id == UploadPart.upload_id).where(
            UploadPart.upload_id == upload_id, UploadPart.n == n, _theirs(user),
        )
        full = _is_full(db, len(data)) and db.scalar(here) is None
        if full:
            _sweep(db, SILENT_SECONDS, but=upload_id)
            full = _is_full(db, len(data))
    if full:
        raise HTTPException(status_code=429, detail=SERVER_IS_BUSY)
    with session_scope() as db:
        # Locked until the part is stored, so that a finish or cancel cannot
        # delete the upload in between and leave the part without it.
        upload = _mine(db, upload_id, user, lock=True)
        expected = _part_size(upload.size, n)
        if expected is None:
            raise HTTPException(status_code=400, detail="That part is not one this upload expects.")
        if len(data) != expected:
            raise HTTPException(
                status_code=400, detail=f"Part {n} of {upload.filename} should be {_bytes(expected)}, not {len(data)}.",
            )
        # Compared by the database. None: this part has not come yet.
        same = db.scalar(select(UploadPart.data == data).where(UploadPart.upload_id == upload_id, UploadPart.n == n))
        if same is None:
            db.add(UploadPart(upload_id=upload_id, n=n, data=data))
            upload.heard_at = int(time.time())
        elif not same:
            raise HTTPException(
                status_code=409,
                detail=f"Part {n} of {upload.filename} is here already and was not the same. Start the upload again.",
            )
    return UploadPartResponse(received=len(data), request_id=request_id)


def _put_together(upload_id: str, user, folder: Path) -> Path:
    """Write the parts, in order, to one file in ``folder``. The parts stay."""
    with session_scope() as db:
        upload = _mine(db, upload_id, user)
        expected = _part_count(upload.size)
        arrived = db.execute(
            select(func.count()).select_from(UploadPart).where(UploadPart.upload_id == upload_id)
        ).scalar_one()
        # Every part was checked for length as it arrived, so all of them make the whole file.
        if arrived < expected:
            raise HTTPException(
                status_code=400,
                detail=f"The upload is incomplete: {arrived} of {expected} parts arrived. Send the rest, then finish again.",
            )
        target = folder / safe_filename(upload.filename)
        try:
            # One part at a time, so a large file is never held in memory twice over.
            with open(target, "wb") as out:
                for n in range(expected):
                    part = db.execute(
                        select(UploadPart.data).where(UploadPart.upload_id == upload_id, UploadPart.n == n)
                    ).scalar_one_or_none()
                    if part is None:  # cancelled or finished meanwhile
                        raise _no_such_upload()
                    out.write(part)
        except OSError as exc:
            # The reason without the path, which holds the file's name.
            logger.error("Could not put upload %s together: %s", upload_id, exc.strerror or type(exc).__name__)
            raise HTTPException(
                status_code=500, detail="The file could not be put together. Try again in a few minutes.",
            ) from None
    return target


@router.post("/{upload_id}/finish", response_model=IngestionResponse, responses=STARTED)
def finish_upload(
    upload_id: str,
    body: UploadFinishRequest = Body(default_factory=UploadFinishRequest),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    registry=Depends(background_jobs),
    user=Depends(require_user_if_enabled),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
    replaces: Optional[str] = Depends(replacing),
):
    check_may_replace(body.reset, user)
    owner = owner_for(user, body.share)
    replaces = None if body.reset else replaces
    check_may_take_the_place(pipeline, user, owner, replaces, 1)
    tmp_dir = Path(tempfile.mkdtemp(prefix="rag_upload_"))
    handed_over = False
    try:
        target = _put_together(upload_id, user, tmp_dir)
        if body.background and registry is not None:
            # The job waits its turn however long that takes, so the upload is
            # taken now: a second finish finds nothing to finish.
            with session_scope() as db:
                if not _take(db, upload_id, user):
                    raise _no_such_upload()
            started = start_ingest_job(
                registry, [target], tmp_dir, reset=body.reset, owner=owner, pipeline=pipeline, lock=lock,
                user=user, request_id=request_id, replaces=replaces,
            )
            handed_over = True
            return started
        if not lock.acquire(timeout=BUSY_WAIT_SECONDS):
            with session_scope() as db:
                _mine(db, upload_id, user)  # a 404 if a request like this one finished it meanwhile
            raise HTTPException(
                status_code=503, detail="The server is busy adding other files. Try again in a few minutes.",
            )
        try:
            with session_scope() as db:
                if not _take(db, upload_id, user):
                    raise _no_such_upload()
            # From here the file exists only in tmp_dir: it is added now or not at all,
            # and nothing is left waiting if this instance stops halfway.
            return ingest_saved_files(
                [target], reset=body.reset, owner=owner, pipeline=pipeline, lock=nullcontext(), user=user,
                request_id=request_id, count=count, replaces=replaces,
            )
        finally:
            lock.release()
    finally:
        if not handed_over:
            remove_uploaded(tmp_dir)


@router.delete("/{upload_id}", response_model=UploadCancelledResponse)
def cancel_upload(
    upload_id: str,
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> UploadCancelledResponse:
    with session_scope() as db:
        if not _take(db, upload_id, user):
            raise _no_such_upload()
    return UploadCancelledResponse(cancelled=True, request_id=request_id)
