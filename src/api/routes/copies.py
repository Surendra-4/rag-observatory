"""``GET /documents/copies``: passages of one's own files that are the same, or nearly.

Mounted only where ``pipelines.enabled`` is on, and before ``GET /documents/{doc_id}``, which would take this path for the
id of a document.
"""

from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter, Depends, Query

from src.api import ratelimit
from src.api.dependencies import get_current_user, get_pipeline, get_request_id, viewer_id
from src.api.pipeline_schemas import CopiesResponse, Copy
from src.pipelines import copies
from src.pipelines.contracts import NotThereYet

router = APIRouter(tags=["pipelines"])

#: The most pairs that go into one answer, and of each passage the most characters: a serverless host sends 4.5 MB and no more.
PAIRS, TEXT_CHARS = 200, 2000


@router.get("/documents/copies", response_model=CopiesResponse, dependencies=[Depends(ratelimit.readings)])
def read_copies(
    alike: int = Query(default=90, ge=80, le=100, description="From so many per cent on. 100: only the very same."),
    user=Depends(get_current_user),
    pipeline=Depends(get_pipeline),
    request_id: str = Depends(get_request_id),
) -> CopiesResponse:
    """Each passage that says the same as an earlier one, with that one. Looked for in the files this account may read:
    its own, and for the admin, or where nobody signs in, those without an owner. ``left_out`` says how many pairs did not fit in the answer."""
    if getattr(pipeline, "_library", None) is None:
        raise NotThereYet("Looking for copies")
    found = copies.in_the_files(pipeline, viewer_id(user), alike)
    return CopiesResponse(
        pairs=[(_shown(first), _shown(other)) for first, other, _ in found[:PAIRS]],
        alike=[round(share, 3) for *_, share in found[:PAIRS]],
        left_out=max(len(found) - PAIRS, 0),
        request_id=request_id,
    )


def _shown(passage: Dict[str, Any]) -> Copy:
    metadata = passage["metadata"]
    return Copy(
        chunk_id=passage["chunk_id"], doc_id=metadata["document_id"], document_name=metadata.get("document_name"),
        text=passage["text"][:TEXT_CHARS],
    )
