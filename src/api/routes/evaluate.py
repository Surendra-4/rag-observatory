"""Measuring a pipeline on a test set.

* ``POST /evaluate/runs/check``                what a run would take: nothing is made
* ``POST /evaluate/runs``                      begin one, which writes the pipeline and the questions into it
* ``POST /evaluate/runs/{id}/go``              go on with it, for some seconds at a time
* ``GET, DELETE /evaluate/runs``, ``…/{id}``   what came of it
* ``GET  /evaluate/compare?a=&b=``             two runs on the same questions
* ``POST /evaluate/test-sets/{id}/suggest``    questions written by the chat model, to look through

The work is done in :mod:`src.evaluation`. Someone else's run, test set, pipeline or file answers exactly as one that is not
there. Mounted only where ``pipelines.enabled`` is on.
"""

from __future__ import annotations

from typing import Any, Dict, List

from fastapi import APIRouter, Depends, HTTPException

from src import usage, where_offered
from src.api import ratelimit
from src.api.dependencies import can_administer, count_later, get_current_user, get_pipeline, get_request_id
from src.api.pipeline_schemas import (
    Compared,
    CompareResponse,
    Deleted,
    FoundPassage,
    GoResponse,
    MeasuredQuestion,
    RunCostsResponse,
    RunEntry,
    RunResponse,
    RunsResponse,
    RunStartedResponse,
    StartRunRequest,
    SuggestRequest,
    SuggestResponse,
)
from src.evaluation import going, runs, suggest
from src.evaluation.contracts import MadeUpId
from src.evaluation.runs import Measured
from src.pipelines import registry

router = APIRouter(tags=["evaluate"], prefix="/evaluate")


def _library(pipeline: Any = Depends(get_pipeline)) -> Any:
    """The files, or 503 while they cannot be read: every question would look as if nothing had been found."""
    registry.SEGMENTS_OF()  # 501 while the part that gives the text of a file is not there
    if pipeline.library_notice:
        raise HTTPException(status_code=503, detail=pipeline.library_notice)
    return pipeline


def _entry(entry: runs.Entry) -> RunEntry:
    return RunEntry(**entry._asdict())


def _results(results: List[Measured], reasons: Dict[str, Dict[str, str]]) -> List[MeasuredQuestion]:
    return [
        MeasuredQuestion(
            **{name: value for name, value in result if name in MeasuredQuestion.model_fields}, why_none=reasons.get(result.question_id, {}),
        ) for result in results
    ]


@router.get("/runs", response_model=RunsResponse)
def read_runs(user=Depends(get_current_user), request_id: str = Depends(get_request_id)) -> RunsResponse:
    return RunsResponse(runs=[_entry(entry) for entry in runs.listed(user.id)], offered=runs.offered(), request_id=request_id)


# Moving a slider asks this again and again, as with a preview.
@router.post("/runs/check", response_model=RunCostsResponse, dependencies=[Depends(ratelimit.previews)])
def check_run(
    req: StartRunRequest, user=Depends(get_current_user), library=Depends(_library), request_id: str = Depends(get_request_id),
) -> RunCostsResponse:
    needs = runs.plan(library, user, req.test_set, req.pipeline, req.metrics, req.judged)
    return RunCostsResponse(**needs._asdict(), request_id=request_id)


@router.post("/runs", response_model=RunStartedResponse, status_code=201, dependencies=[Depends(ratelimit.saving)])
def start_run(
    req: StartRunRequest, user=Depends(get_current_user), library=Depends(_library), request_id: str = Depends(get_request_id),
) -> RunStartedResponse:
    entry, needs = runs.start(library, user, req.test_set, req.pipeline, req.metrics, req.k, req.judged)
    return RunStartedResponse(id=entry.id, **needs._asdict(), request_id=request_id)


# It holds the words of every passage that was found, looked up anew. With 200 questions that is half a second of work.
@router.get("/runs/{run_id}", response_model=RunResponse, dependencies=[Depends(ratelimit.readings)])
def read_run(
    run_id: MadeUpId, user=Depends(get_current_user), library=Depends(_library), request_id: str = Depends(get_request_id),
) -> RunResponse:
    entry, run, *_ = runs.read(user.id, run_id)
    texts, left_out = runs.words_of(library, user.id, run, runs.room_for_words(run))
    return RunResponse(
        entry=_entry(entry), pipeline=run.pipeline, questions=run.test_set.questions,
        results=_results(run.results, runs.reasons(run, run.results)),
        texts={name: FoundPassage(text=text, document_name=called) for name, (text, called) in texts.items()},
        texts_left_out=left_out, request_id=request_id,
    )


@router.delete("/runs/{run_id}", response_model=Deleted, dependencies=[Depends(ratelimit.saving)])
def delete_run(run_id: MadeUpId, user=Depends(get_current_user), request_id: str = Depends(get_request_id)) -> Deleted:
    runs.delete_one(user.id, run_id)
    return Deleted(request_id=request_id)


def _may_go_on(run_id: MadeUpId, user=Depends(get_current_user)) -> None:
    """Refused, before the request is counted and before the run is touched, where going on with it would ask the chat
    model and that is not offered from here (src/where_offered.py). A run of searches alone goes on anywhere."""
    if not where_offered.offered_here() and runs.would_ask_the_chat_model(runs.read(user.id, run_id).run):
        raise where_offered.NotOffered()


@router.post("/runs/{run_id}/go", response_model=GoResponse, dependencies=[Depends(_may_go_on), Depends(ratelimit.measuring)])
def go_on(
    run_id: MadeUpId, user=Depends(get_current_user), library=Depends(_library), counted: usage.Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> GoResponse:
    went = going.go(library, user, run_id, exact=can_administer(user))
    if went.finished is not None:
        kind, n, ms = went.finished
        counted(user.id, "measured", kind=kind, n=n, ms=min(ms, usage.MOST))
    return GoResponse(
        entry=_entry(went.entry), results=_results(went.added, went.reasons), wait_s=went.wait_s, why=went.why, request_id=request_id,
    )


# Ten thousand draws of the questions for each metric: half a second of work with 200 questions and all metrics.
@router.get("/compare", response_model=CompareResponse, dependencies=[Depends(ratelimit.measuring)])
def compare_runs(a: MadeUpId, b: MadeUpId, user=Depends(get_current_user), request_id: str = Depends(get_request_id)) -> CompareResponse:
    metrics, questions, warning = runs.compared(user.id, a, b)
    return CompareResponse(
        metrics=[Compared(**metric._asdict()) for metric in metrics], questions=questions, warning=warning, request_id=request_id,
    )


@router.post(
    "/test-sets/{test_set_id}/suggest", response_model=SuggestResponse,
    dependencies=[Depends(where_offered.answers_here), Depends(ratelimit.measuring)],
)
def suggest_questions(
    test_set_id: MadeUpId, req: SuggestRequest, user=Depends(get_current_user), library=Depends(_library),
    request_id: str = Depends(get_request_id),
) -> SuggestResponse:
    return SuggestResponse(questions=suggest.suggest(library, user, test_set_id, req.doc_ids), request_id=request_id)
