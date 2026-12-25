"""Cache stats + clear endpoints.

Both are admin-only. One cache serves every account, each with entries of its
own: the counters add up what all of them do, and clearing it empties it for all.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from src.api.dependencies import get_pipeline, get_request_id, require_admin_if_enabled
from src.api.schemas import CacheClearResponse, CacheStatsResponse

router = APIRouter(
    tags=["observability"], prefix="/cache", dependencies=[Depends(require_admin_if_enabled)],
)


@router.get("/stats", response_model=CacheStatsResponse)
def cache_stats(
    pipeline=Depends(get_pipeline),
    request_id: str = Depends(get_request_id),
) -> CacheStatsResponse:
    snap = pipeline.cache.stats.snapshot()
    return CacheStatsResponse(
        backend=pipeline.cache.backend_name,
        hits=snap["hits"],
        misses=snap["misses"],
        sets=snap["sets"],
        deletes=snap["deletes"],
        errors=snap["errors"],
        hit_ratio=snap["hit_ratio"],
        request_id=request_id,
    )


@router.post("/clear", response_model=CacheClearResponse)
def cache_clear(
    pipeline=Depends(get_pipeline),
    request_id: str = Depends(get_request_id),
) -> CacheClearResponse:
    if not pipeline.cache.clear():
        raise HTTPException(
            status_code=503,
            detail="The cache could not be cleared, so searches may still be answered from it. Try again in a minute.",
        )
    return CacheClearResponse(
        backend=pipeline.cache.backend_name,
        message="Cache cleared",
        request_id=request_id,
    )
