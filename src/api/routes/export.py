"""Taking a pipeline, or a measurement, out of the site.

* ``GET  /pipelines/{id}/export?as=``      a pipeline as a file, or as code for LangChain or LlamaIndex
* ``POST /pipelines/read``                 what a file holds that was exported; nothing is saved
* ``GET  /evaluate/runs/{id}/export?as=``  a measurement as RAGAS reads it, or as a table

A link to a pipeline is made and opened in the browser, and no route here knows of one. Someone else's id answers as one that
is not there. That something was taken along is counted by the page (``pipeline_exported``), and never what. Mounted only where ``pipelines.enabled`` is on.
"""

from __future__ import annotations

from typing import Annotated, Any, Dict, Literal, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import StringConstraints

from src.api import ratelimit
from src.api.dependencies import get_current_user, get_pipeline, get_request_id
from src.api.pipeline_schemas import ExportResponse, RunResponse, SavePipelineRequest, TypedSetting, _Answer, _Sent
from src.api.routes.evaluate import read_run
from src.auth.service import is_admin_account
from src.config import get_settings
from src.db.session import session_scope
from src.evaluation.contracts import MadeUpId
from src.pipelines import store
from src.pipelines.export import code, file, mapping, runs
from src.pipelines.spec import TYPED

router = APIRouter(tags=["pipelines"])


class ReadRequest(_Sent):
    text: Annotated[str, StringConstraints(max_length=file.MOST + 1)]  # one more, so that the refusal is a sentence


class ReadResponse(_Answer):
    """As ``POST /pipelines`` takes it."""

    pipeline: SavePipelineRequest


LIMITED = [Depends(ratelimit.previews)]  # each takes about the processor time of a preview


@router.get("/pipelines/{pipeline_id}/export", response_model=ExportResponse, dependencies=LIMITED)
def export_pipeline(
    pipeline_id: MadeUpId,
    form: Literal["file", "langchain", "llamaindex"] = Query(default="file", alias="as"),
    typed: Optional[Literal["with", "without"]] = Query(
        default=None, description="What to do with what a person typed into it. Not said, and there is some: it is listed, and nothing is made.",
    ),
    user=Depends(get_current_user), library=Depends(get_pipeline), request_id: str = Depends(get_request_id),
) -> ExportResponse:
    with session_scope() as db:
        saved = store.one(db, user.id, pipeline_id)
    pipeline, there = saved.pipeline, saved.pipeline.typed()
    if there and typed is None:
        return ExportResponse(typed=[TypedSetting(setting=path, value=value) for path, value in there.items()], request_id=request_id)
    if typed != "with":
        pipeline = pipeline.without(*TYPED)
    if form == "file":
        name, text = file.file_name(saved.name, ".pipeline.json"), file.written(saved.name, pipeline)
    else:
        target: mapping.Target = form
        name = file.file_name(saved.name, f"_{form}.py")
        text = code.written(saved.name, pipeline, target, code.site_of(library), _names(library, user.id, pipeline.searching.only.documents))
    return ExportResponse(file_name=name, text=text, request_id=request_id)


def _names(library: Any, user_id: str, doc_ids: Any) -> Dict[str, str]:
    """The names of those of the files that this account may read: its own and, for the admin or where nobody signs in,
    those without an owner (``Library.readable``). Any other is left out, as one that is gone."""
    # Asked before anything is looked up: see ``Library.may_read``.
    unowned = not get_settings().auth.required or is_admin_account(user_id)
    names = {}
    for doc_id in doc_ids:
        document = library.document(doc_id)
        if document is None or not document["document_name"]:
            continue
        if (unowned if document["owner_id"] is None else document["owner_id"] == user_id):
            names[doc_id] = document["document_name"]
    return names


@router.post("/pipelines/read", response_model=ReadResponse, dependencies=LIMITED)
def read_file(req: ReadRequest, user=Depends(get_current_user), request_id: str = Depends(get_request_id)) -> ReadResponse:
    name, pipeline = file.read(req.text)
    return ReadResponse(pipeline=SavePipelineRequest(format=file.FORMAT, version=1, name=name, pipeline=pipeline), request_id=request_id)


# The run is read by the route that shows it, with whatever that asks for: so whoever may not see it there gets the same answer here.
@router.get("/evaluate/runs/{run_id}/export", response_model=ExportResponse, dependencies=LIMITED)
def export_run(
    form: Literal["ragas", "csv"] = Query(default="ragas", alias="as"), run: RunResponse = Depends(read_run),
    request_id: str = Depends(get_request_id),
) -> ExportResponse:
    if form == "ragas":
        return ExportResponse(file_name=file.file_name(run.entry.test_set_name, ".ragas.jsonl"), text=runs.as_ragas(run), request_id=request_id)
    return ExportResponse(file_name=file.file_name(run.entry.test_set_name, ".csv"), text=runs.as_csv(run), request_id=request_id)
