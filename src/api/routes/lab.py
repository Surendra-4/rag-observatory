"""What the index lab needs from the server; the indexes themselves are built and
compared in the browser (``frontend/src/lib/lab``).

* ``GET  /lab/vectors``: the passages the caller may read, with their vectors
* ``POST /lab/embed``: up to 16 texts, each as the vector a search for it uses

Neither is a search: they count towards nobody's usage and are not among the
recent searches. Nothing is stored for them, unless the server has a cache: that
keeps the vectors of texts for a while, for their caller alone, as for a search.
"""

from __future__ import annotations

import math
import re
from typing import Annotated, Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, StringConstraints

from src.api import ratelimit
from src.api.dependencies import get_pipeline, require_user_if_enabled, viewer_id
from src.api.routes.search import refuse_long
from src.api.schemas import QUESTION_CHARS
from src.api.upload_names import NAME_BYTES

router = APIRouter(tags=["lab"], prefix="/lab")

# A serverless host sends 4.5 MB and no more. The vectors of a page take at most
# 2.05 MB as base64: those of 1,000 passages at 384 numbers each, or of fewer with
# a model that gives them more. What comes with them is bounded in bytes as well as
# in characters, which keeps the whole under 3 MB in any script. Only a file name
# full of quotation marks, two bytes each as JSON, can make it 3.2 MB.
MOST_PASSAGES = 1000
MOST_NUMBERS = 384_000
PREVIEW_CHARS = 160
PREVIEW_BYTES = 3 * PREVIEW_CHARS  # emoji and a few rare scripts take four bytes a character
# All but tabs and line ends: nobody can read them, and each takes six bytes as JSON.
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")

MOST_TEXTS = 16


class LabPassage(BaseModel):
    """Which passage a vector stands for: enough to name it, not its whole text."""

    chunk_id: str
    doc_id: str
    document_name: Optional[str]
    chunk_index: int = Field(description="Its place in the document, from 0.")
    page_number: Optional[int]
    chars: int = Field(description="How long the whole passage is.")
    preview: str = Field(description="Its first 160 characters.")


class LabVectorsResponse(BaseModel):
    model: str = Field(description="The embedding model the vectors were made with.")
    dimension: int
    normalized: bool = Field(description="Whether every vector has length 1.")
    total: int = Field(description="Passages in all. If it changes from one page to the next, start again.")
    left_out: int = Field(
        description="Passages that are on no page, because another embedding model made their vectors, which cannot be "
                    "compared with these: those of the files that GET /documents says words_only of."
    )
    offset: int
    count: int = Field(description="Passages in this answer.")
    passages: List[LabPassage]
    vectors_b64: str = Field(
        description="Base64 of count * dimension little-endian float32 values, row by row, in the order of passages."
    )


class LabEmbedRequest(BaseModel):
    texts: List[Annotated[str, StringConstraints(min_length=1), Field(json_schema_extra={"maxLength": QUESTION_CHARS})]] = Field(
        min_length=1, max_length=MOST_TEXTS
    )


class LabEmbedResponse(BaseModel):
    model: str
    dimension: int
    normalized: bool
    vectors_b64: str = Field(description="As in LabVectorsResponse: one row for each text, in their order.")


@router.get("/vectors", response_model=LabVectorsResponse, dependencies=[Depends(ratelimit.readings)])
def read_vectors(
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=MOST_PASSAGES, ge=1, le=MOST_PASSAGES),
    document_ids: str = Query(
        default="", description="Only these documents: ids from GET /documents, separated by commas. Empty means all."
    ),
    pipeline=Depends(get_pipeline),
    user=Depends(require_user_if_enabled),
) -> LabVectorsResponse:
    """The passages a search would look through for the caller, with the vectors
    it compares a question to: those of the files they may read, oldest document
    first, each in the order of its text."""
    wanted = [doc_id.strip() for doc_id in document_ids.split(",") if doc_id.strip()]
    most = max(MOST_NUMBERS // pipeline.embedder.dimension, 1)
    page = pipeline.vector_page(viewer_id(user), wanted or None, offset, min(limit, most))
    if page.notice:
        raise HTTPException(status_code=503, detail=page.notice)
    return LabVectorsResponse(
        **pipeline.packed(page.vectors), total=page.total, left_out=page.left_out, offset=offset, count=len(page.passages),
        passages=[_described(record) for record in page.passages],
    )


async def _counted(req: LabEmbedRequest, request: Request, user=Depends(require_user_if_enabled)) -> None:
    """As many searches as it would take to search for the texts, joined end to end. None for one that is refused."""
    for text in req.texts:
        refuse_long(text)
    await ratelimit.count_searches(request, user, math.ceil(sum(map(len, req.texts)) / QUESTION_CHARS))


@router.post("/embed", response_model=LabEmbedResponse, dependencies=[Depends(_counted)])
def embed(
    req: LabEmbedRequest,
    pipeline=Depends(get_pipeline),
    user=Depends(require_user_if_enabled),
) -> LabEmbedResponse:
    """Each text as the vector a search for it would use."""
    return LabEmbedResponse(**pipeline.packed(pipeline.embed_queries(viewer_id(user), req.texts)))


def _described(record: Dict[str, Any]) -> LabPassage:
    meta, text = record["metadata"], record["text"]
    name = meta.get("document_name")
    return LabPassage(
        chunk_id=record["chunk_id"],
        doc_id=meta["document_id"],
        document_name=None if name is None else _start_of(name, NAME_BYTES, NAME_BYTES),
        chunk_index=meta["chunk_index"],
        page_number=meta.get("page_number"),
        chars=len(text),
        preview=_start_of(text, PREVIEW_CHARS, PREVIEW_BYTES),
    )


def _start_of(text: str, chars: int, size: int) -> str:
    """The first ``chars`` characters of ``text``, or as many of them as fit in ``size`` bytes."""
    return _CONTROL.sub("", text[:chars]).encode("utf-8", "ignore")[:size].decode("utf-8", "ignore")
