"""The caller's library: the documents they may see, and removing one or all of them."""

from __future__ import annotations

from typing import Any, Dict, Optional, Sequence

from fastapi import APIRouter, Depends, HTTPException, Query

from src.api import ratelimit
from src.api.dependencies import (
    can_administer,
    count_later,
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    require_user_if_enabled,
    viewer_id,
)
from src.api.schemas import DocumentDeleteResponse, DocumentListResponse, DocumentSummary, IndexResetResponse
from src.api.upload_names import NAME_BYTES
from src.config import get_settings
from src.retrieval_trace import short_name, size_of
from src.usage import Count

router = APIRouter(tags=["documents"])

# The most that the list takes as JSON: a serverless host sends 4.5 MB and no more.
LIST_BYTES = 3_000_000
# What an entry takes beside its name and its path.
ENTRY_BYTES = 230


def _room_for_a_name(docs: Sequence[Dict[str, Any]]) -> Optional[int]:
    """How many bytes a name, and a path, may take in the list of ``docs``, or None if all
    of them fit. Names of any length were stored by earlier versions, and up to 10,000
    bytes of metadata are taken today: 1,000 such files made a list of 10 MB. Never less
    than a file system gives a name, for which 4,000 files leave room."""
    texts = [doc[key] for doc in docs for key in ("document_name", "source_path") if doc[key]]
    room = LIST_BYTES - ENTRY_BYTES * len(docs)
    if 6 * sum(map(len, texts)) <= room or sum(map(size_of, texts)) <= room:  # no character takes more than 6
        return None
    return max(room // len(texts), NAME_BYTES)


@router.get("/documents", response_model=DocumentListResponse)
def list_documents(
    pipeline=Depends(get_pipeline),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> DocumentListResponse:
    """The caller's own documents and, for the admin, those without an owner,
    newest first. Where nobody signs in those without an owner are everyone's.

    Other people's documents are left out, of the list and of the
    totals. An empty library is an empty list, not a 404. Where the names are so long
    that the list would not fit in an answer, each is cut, and ends in "…".
    """
    admin = can_administer(user)
    accounts = get_settings().auth.required  # then no file is everyone's, whatever is stored without an owner
    found = pipeline.documents(viewer_id(user))
    room = _room_for_a_name(found)

    def shown(name: Optional[str]) -> Optional[str]:
        return name if room is None or name is None else short_name(name, room)

    docs = [
        DocumentSummary(
            doc_id=d["doc_id"],
            document_name=shown(d["document_name"]),
            source_path=shown(d["source_path"]),
            chunk_count=d["chunk_count"],
            shared=d["owner_id"] is None and not accounts,
            can_delete=admin or d["owner_id"] is not None,
            added_at=d["added_at"],
            words_only=d["words_only"],
        )
        for d in found
    ]
    return DocumentListResponse(
        documents=docs,
        total_documents=len(docs),
        total_chunks=sum(d.chunk_count for d in docs),
        corpus_fingerprint=pipeline.corpus_fingerprint if admin else None,  # it changes with everyone's files
        request_id=request_id,
    )


@router.delete("/documents/{doc_id}", response_model=DocumentDeleteResponse)
def delete_document(
    doc_id: str,
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> DocumentDeleteResponse:
    """Remove one document and its passages.

    People delete their own, and the admin also those without an owner. Any other
    answers 404, like an id that never existed.
    """
    if pipeline.readable_document(viewer_id(user), doc_id) is None:
        raise HTTPException(status_code=404, detail="No such document.")
    with lock:
        removed = pipeline.delete_documents([doc_id])
    count(viewer_id(user), "file_deleted")
    return DocumentDeleteResponse(
        deleted=True, doc_id=doc_id, chunks_removed=removed, not_cleaned=removed.not_cleaned, request_id=request_id,
    )


@router.delete("/index", response_model=IndexResetResponse, dependencies=[Depends(ratelimit.wiping)])
def reset_index(
    confirm: bool = Query(False, description="Must be true to actually wipe."),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> IndexResetResponse:
    """Remove all of your documents, with all that was made of them.

    Everyone removes their own, and the admin also those without an owner. Other
    accounts' stay. A stored file that can no longer be read goes only with the admin's:
    a member's takes of it what can still be told to be theirs. Where nobody signs in,
    everything goes.
    """
    if not confirm:
        raise HTTPException(
            status_code=400,
            detail="Pass ?confirm=true to actually reset the index.",
        )

    with lock:
        removed = pipeline.reset_index(viewer_id(user))
    # Each file that went counts as one that the caller deleted, as with DELETE /documents/{doc_id}.
    count(viewer_id(user), "file_deleted", times=removed.files)

    return IndexResetResponse(
        cleared=True,
        previous_chunks=removed,
        not_cleaned=removed.not_cleaned,
        # A member is told nothing of other accounts: not even whether there are any.
        kept_of_others=removed.kept_of_others if can_administer(user) else 0,
        request_id=request_id,
    )
