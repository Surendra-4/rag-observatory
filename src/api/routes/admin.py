"""DELETE /api/v1/index — wipe the entire retrieval index. Confirmation gated."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query

from src.api.dependencies import get_ingest_lock, get_pipeline, get_request_id
from src.api.schemas import IndexResetResponse

router = APIRouter(tags=["admin"])


@router.delete("/index", response_model=IndexResetResponse)
def reset_index(
    confirm: bool = Query(False, description="Must be true to actually wipe."),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    request_id: str = Depends(get_request_id),
) -> IndexResetResponse:
    if not confirm:
        raise HTTPException(
            status_code=400,
            detail="Pass ?confirm=true to actually reset the index.",
        )

    with lock:
        previous_chunks = pipeline.reset_index()

    return IndexResetResponse(
        cleared=True,
        previous_chunks=previous_chunks,
        not_cleaned=previous_chunks.not_cleaned,
        request_id=request_id,
    )
