"""DELETE /api/v1/index: the admin's wipe. Confirmation gated.

Where people have accounts it removes the caller's own files, which for an admin includes those without
an owner; other accounts' files stay. Where nobody signs in it empties the library.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query

from src import usage
from src.api.dependencies import (
    count_later,
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    require_user_if_enabled,
    viewer_id,
)
from src.api.schemas import IndexResetResponse

router = APIRouter(tags=["admin"])


@router.delete("/index", response_model=IndexResetResponse)
def reset_index(
    confirm: bool = Query(False, description="Must be true to actually wipe."),
    pipeline=Depends(get_pipeline),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),  # the router lets the admin alone through
    count: usage.Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> IndexResetResponse:
    """The admin's wipe. Removes your own files and, where people have accounts, those without an owner, with all
    that was made of them. Other accounts' files stay. Where nobody signs in, everything goes.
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
        kept_of_others=removed.kept_of_others,
        request_id=request_id,
    )
