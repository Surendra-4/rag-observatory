"""POST /api/v1/search — RRF/expansion/rerank retrieval."""

from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter, Depends

from src.api.dependencies import can_administer, get_pipeline, get_request_id, require_user_if_enabled, viewer_id
from src.api.schemas import RetrievalResult, SearchRequest, SearchResponse
from src.auth import service as auth_service

router = APIRouter(tags=["retrieval"])


def _to_result(d: Dict[str, Any]) -> RetrievalResult:
    """Coerce a pipeline result dict into the validated response model.

    Pipeline results carry top-level provenance fields plus a nested
    ``metadata`` dict; the response model preserves both. Unknown
    pipeline fields are kept under ``extra='allow'`` semantics.
    """
    return RetrievalResult(**d)


@router.post("/search", response_model=SearchResponse)
def search(
    req: SearchRequest,
    pipeline=Depends(get_pipeline),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
) -> SearchResponse:
    # What the caller may read is decided by the search itself, when it runs;
    # with nothing to read (or nothing ingested yet) it finds nothing.
    within = {"document_ids": req.document_ids or None, "viewer": viewer_id(user)}
    if req.return_trace:
        results, trace = pipeline.search(req.query, k=req.k, return_trace=True, **within)
        # The stage timings are for the admin: a member's would help them work
        # out how much other people have stored.
        trace_dict = trace.to_dict(timings=can_administer(user))
    else:
        results = pipeline.search(req.query, k=req.k, return_trace=False, **within)
        trace_dict = None

    if user is not None:
        auth_service.record_for_user_id(user.id, searches=1, retrievals=1)

    return SearchResponse(
        query=req.query,
        results=[_to_result(r) for r in results],
        trace=trace_dict,
        request_id=request_id,
    )
