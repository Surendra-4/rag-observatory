"""Test questions of an account: each with its right answer and the words of a file that hold it.

* ``GET, POST        /evaluate/test-sets``
* ``GET, PUT, DELETE /evaluate/test-sets/{id}``
* ``POST /evaluate/test-sets/{id}/import``  from CSV or JSON Lines
* ``POST /evaluate/find``                   where quoted words stand in a file

The rules are in :mod:`src.evaluation.sets`. Mounted only where ``pipelines.enabled`` is on.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError

from src.api import ratelimit
from src.api.dependencies import get_current_user, get_pipeline, get_request_id
from src.api.pipeline_schemas import (
    Deleted,
    FindRequest,
    FindResponse,
    ImportProblem,
    ImportRequest,
    ImportResponse,
    QuestionSetEntry,
    QuestionSetRequest,
    QuestionSetResponse,
    QuestionSetsResponse,
    QuotePlace,
)
from src.config import get_settings
from src.evaluation import imported, sets
from src.evaluation.contracts import MadeUpId, SetOfQuestions
from src.pipelines import registry
from src.pipelines.contracts import Refused

router = APIRouter(tags=["evaluate"], prefix="/evaluate")

#: The most that the text of an import can take (``ImportRequest``): a character has up to four bytes.
IMPORT_CHARS = 2_000_000
IMPORT_BYTES = 4 * IMPORT_CHARS
#: How many places of a quote are given: a single letter stands in a file thousands of times.
PLACES = 100


def _library(pipeline: Any = Depends(get_pipeline)) -> Any:
    """The files, or 503 while they cannot be read: every mark would look as if its file were gone."""
    registry.SEGMENTS_OF()  # 501 while the part that gives the text of a file is not there
    if pipeline.library_notice:
        raise HTTPException(status_code=503, detail=pipeline.library_notice)
    return pipeline


def _answer(kept: "tuple[sets.Entry, SetOfQuestions]", request_id: str) -> QuestionSetResponse:
    entry, test_set = kept
    return QuestionSetResponse(entry=QuestionSetEntry(**entry._asdict()), questions=test_set.questions, request_id=request_id)


@router.get("/test-sets", response_model=QuestionSetsResponse)
def read_test_sets(user=Depends(get_current_user), request_id: str = Depends(get_request_id)) -> QuestionSetsResponse:
    limits = get_settings().pipelines
    return QuestionSetsResponse(
        test_sets=[QuestionSetEntry(**entry._asdict()) for entry in sets.listed(user.id)],
        most=limits.test_sets_per_account, most_questions=limits.questions_per_test_set, request_id=request_id,
    )


@router.post("/test-sets", response_model=QuestionSetResponse, status_code=201, dependencies=[Depends(ratelimit.saving)])
def save_test_set(
    req: QuestionSetRequest, user=Depends(get_current_user), library=Depends(_library), request_id: str = Depends(get_request_id),
) -> QuestionSetResponse:
    return _answer(sets.make(library, user.id, SetOfQuestions(name=req.name, questions=req.questions)), request_id)


# Each quote is looked for in its file anew. With 200 questions that is several times the work of any answer without a limit.
@router.get("/test-sets/{test_set_id}", response_model=QuestionSetResponse, dependencies=[Depends(ratelimit.readings)])
def read_test_set(
    test_set_id: MadeUpId, user=Depends(get_current_user), library=Depends(_library), request_id: str = Depends(get_request_id),
) -> QuestionSetResponse:
    return _answer(sets.read(library, user.id, test_set_id), request_id)


@router.put("/test-sets/{test_set_id}", response_model=QuestionSetResponse, dependencies=[Depends(ratelimit.saving)])
def change_test_set(
    test_set_id: MadeUpId, req: QuestionSetRequest, user=Depends(get_current_user), library=Depends(_library),
    request_id: str = Depends(get_request_id),
) -> QuestionSetResponse:
    """All of it is replaced. A request without ``questions`` gives it another name and leaves them as they are."""
    if req.rev is None:
        raise Refused("Say which copy of the test set was changed (rev).", code="rev_is_missing")
    questions = req.questions if "questions" in req.model_fields_set else None
    return _answer(sets.change(library, user.id, test_set_id, req.rev, req.name, questions), request_id)


@router.delete("/test-sets/{test_set_id}", response_model=Deleted, dependencies=[Depends(ratelimit.saving)])
def delete_test_set(
    test_set_id: MadeUpId, user=Depends(get_current_user), request_id: str = Depends(get_request_id),
) -> Deleted:
    sets.delete_one(user.id, test_set_id)
    return Deleted(request_id=request_id)


async def _as_far_as_it_fits(request: Request) -> ImportRequest:
    """The body of an import. What is too long is refused by the length it announces, or as soon as too much has
    arrived: the rest is never read into memory."""
    too_much = Refused(
        f"This is too much for one import, which takes up to {IMPORT_CHARS:,} characters.", code="too_large", status=413,
    )
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > IMPORT_BYTES:
        raise too_much
    body = bytearray()
    async for part in request.stream():
        body += part
        if len(body) > IMPORT_BYTES:
            raise too_much
    try:
        return ImportRequest.model_validate_json(bytes(body))
    except ValidationError as exc:
        if any(error["type"] == "string_too_long" for error in exc.errors(include_input=False)):
            raise too_much from None
        raise RequestValidationError(exc.errors(include_input=False)) from None


@router.post(
    "/test-sets/{test_set_id}/import", response_model=ImportResponse, dependencies=[Depends(ratelimit.saving)],
    openapi_extra={"requestBody": {"required": True, "content": {"application/json": {"schema": ImportRequest.model_json_schema()}}}},
)
def import_questions(
    test_set_id: MadeUpId,
    user=Depends(get_current_user),  # before the body: no login, nothing is read
    library=Depends(_library),
    req: ImportRequest = Depends(_as_far_as_it_fits),
    request_id: str = Depends(get_request_id),
) -> ImportResponse:
    entry, test_set = sets.read(library, user.id, test_set_id)
    taken = imported.take(
        req.form, req.text, sets.Files(library, user.id), test_set.questions, get_settings().pipelines.questions_per_test_set,
    )
    if taken.questions != test_set.questions:
        sets.change(library, user.id, test_set_id, entry.rev, test_set.name, taken.questions)
    return ImportResponse(
        added=taken.added, problems=[ImportProblem(line=line, message=message) for line, message in taken.problems],
        request_id=request_id,
    )


@router.post("/find", response_model=FindResponse, dependencies=[Depends(ratelimit.previews)])
def find_quote(
    req: FindRequest, user=Depends(get_current_user), library=Depends(_library), request_id: str = Depends(get_request_id),
) -> FindResponse:
    """The first places of the quoted words in a file, in its order: at most a hundred."""
    text = sets.Files(library, user.id).text(req.doc_id)
    if text is None:
        raise sets.no_such_file()
    return FindResponse(
        places=[QuotePlace(start=start, end=end, page=text.page(start)) for start, end in text.places(req.quote, PLACES)],
        request_id=request_id,
    )
