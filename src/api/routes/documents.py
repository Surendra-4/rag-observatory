"""The caller's library: the documents they may see, and removing one."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from src.api.dependencies import (
    can_administer,
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    require_user_if_enabled,
    viewer_id,
)
from src.api.schemas import DocumentDeleteResponse, DocumentListResponse, DocumentSummary

router = APIRouter(tags=["documents"])


@router.get("/documents", response_model=DocumentListResponse)
def list_documents(
    pipeline=Depends(get_pipeline),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> DocumentListResponse:
    """The caller's own documents and the ones shared with everyone, newest first.

    Other people's private documents are left out, of the list and of the
    totals. An empty library is an empty list, not a 404.
    """
    admin = can_administer(user)
    docs = [
        DocumentSummary(
            doc_id=d["doc_id"],
            document_name=d["document_name"],
            source_path=d["source_path"],
            chunk_count=d["chunk_count"],
            shared=d["owner_id"] is None,
            can_delete=admin or d["owner_id"] is not None,
            added_at=d["added_at"],
        )
        for d in pipeline.documents(viewer_id(user))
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
    request_id: str = Depends(get_request_id),
) -> DocumentDeleteResponse:
    """Remove one document and its passages.

    People delete their own; a shared one needs the admin. Someone else's
    private document answers 404, like an id that never existed.
    """
    doc = pipeline.document(doc_id)
    if doc is None or doc["owner_id"] not in (None, viewer_id(user)):
        raise HTTPException(status_code=404, detail="No such document.")
    if doc["owner_id"] is None and not can_administer(user):
        raise HTTPException(
            status_code=403, detail="Only the admin account can delete a document that is shared with everyone.",
        )
    with lock:
        removed = pipeline.delete_documents([doc_id])
    return DocumentDeleteResponse(deleted=True, doc_id=doc_id, chunks_removed=removed, request_id=request_id)
