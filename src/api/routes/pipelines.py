"""Pipelines of an account: saving them, and making the passages they search.

* ``GET    /pipelines``            the account's own, and what can be chosen here
* ``POST   /pipelines``            save one; also an exported file
* ``PUT    /pipelines/{id}``       change it, or use it in Ask
* ``DELETE /pipelines/{id}``       delete it, with a set of passages that nobody else uses
* ``POST   /pipelines/check``      what is wrong with one, and what it would cost
* ``POST   /pipelines/{id}/make``  make its passages, for some seconds at a time

Mounted only where ``pipelines.enabled`` is on. The work is done in :mod:`src.pipelines`. An id of someone else's, of a
pipeline or of a file inside one, answers exactly as one that is not there.
"""

from __future__ import annotations

from typing import Any, Dict, List, Sequence

from fastapi import APIRouter, Depends

from src import usage
from src.api import ratelimit
from src.api.dependencies import count_later, get_current_user, get_pipeline, get_request_id
from src.api.pipeline_schemas import (
    ChangePipelineRequest,
    CheckPipelineRequest,
    CheckPipelineResponse,
    Deleted,
    MakeResponse,
    PipelineEntryResponse,
    PipelineProblem,
    PipelinesResponse,
    SavedPipelineEntry,
    SavePipelineRequest,
    SetOfPassages,
)
from src.db.session import session_scope
from src.evaluation.contracts import MadeUpId
from src.pipelines import make, registry, sets, store
from src.pipelines.sets import SetState
from src.pipelines.spec import of_the_server

router = APIRouter(tags=["pipelines"], prefix="/pipelines")


def _entries(library: Any, user_id: str, saved: Sequence[store.Saved]) -> List[SavedPipelineEntry]:
    own_way = {one.set_key for one in saved if not store.reads_the_library(library, one.pipeline)}
    states: Dict[str, SetState] = {}
    if own_way:
        with session_scope() as db:
            states = sets.states(db, user_id, own_way)

    def of(one: store.Saved) -> SetOfPassages:
        if one.set_key not in own_way:
            return SetOfPassages(state="library")
        state = states.get(one.set_key)
        return SetOfPassages(state="to_make") if state is None else _how_far(library, user_id, state)

    return [
        SavedPipelineEntry(
            id=one.id, name=one.name, in_use=one.in_use, rev=one.rev, updated_at=one.at, pipeline=one.pipeline, set=of(one),
        )
        for one in saved
    ]


def _how_far(library: Any, user_id: str, state: SetState) -> SetOfPassages:
    each = [state.of(file) for file in sets.files_of(library._library, user_id)]
    begun = [one for one in each if one != sets.NOT_BEGUN]
    known = all(one.made_from for one in each)
    made = sum(one.made for one in each)
    if not all(one.done for one in begun):
        return SetOfPassages(state="making", made=made, of=sum(one.of for one in each) if known else None)
    # A file that was added since is missing in the set, but nothing of what is there.
    return SetOfPassages(state="ready" if begun or not each else "to_make", made=made, of=made if known else None, stale=len(each) - len(begun))


@router.get("", response_model=PipelinesResponse)
def read_pipelines(
    user=Depends(get_current_user), library=Depends(get_pipeline), request_id: str = Depends(get_request_id),
) -> PipelinesResponse:
    limits = library.settings.pipelines
    sets.sweep_if_due(limits.unused_days)
    with session_scope() as db:
        saved = store.every(db, user.id)
    return PipelinesResponse(
        pipelines=_entries(library, user.id, saved), most=limits.per_account,
        server=of_the_server(library.settings).model_dump(mode="json"), offered=registry.offered(store.is_hosted(library), library.llm),
        request_id=request_id,
    )


@router.post("", response_model=PipelineEntryResponse, status_code=201, dependencies=[Depends(ratelimit.saving)])
def save_pipeline(
    req: SavePipelineRequest, user=Depends(get_current_user), library=Depends(get_pipeline),
    counted: usage.Count = Depends(count_later), request_id: str = Depends(get_request_id),
) -> PipelineEntryResponse:
    make.refuse_other_files(library, user.id, req.pipeline)
    with session_scope() as db:
        saved = store.save(db, user.id, req.name, req.pipeline, library.settings.pipelines.per_account)
    counted(user.id, "pipeline_saved")
    return PipelineEntryResponse(entry=_entries(library, user.id, [saved])[0], request_id=request_id)


# Each check cuts all files of an account to see what comes out, which is what a preview does with one text.
@router.post("/check", response_model=CheckPipelineResponse, dependencies=[Depends(ratelimit.previews)])
def check_pipeline(
    req: CheckPipelineRequest, user=Depends(get_current_user), library=Depends(get_pipeline), request_id: str = Depends(get_request_id),
) -> CheckPipelineResponse:
    checked = make.check(library, user.id, req.pipeline)
    return CheckPipelineResponse(
        problems=[PipelineProblem(field=problem.field, message=problem.message) for problem in checked.problems],
        set=checked.set, passages=checked.passages, seconds=checked.seconds,
        notes=[PipelineProblem(field=note.field, message=note.message) for note in checked.notes],
        calls_a_question=registry.calls_a_question(req.pipeline, library.settings.pipelines.most_calls), request_id=request_id,
    )


@router.put("/{pipeline_id}", response_model=PipelineEntryResponse, dependencies=[Depends(ratelimit.saving)])
def change_pipeline(
    pipeline_id: MadeUpId, req: ChangePipelineRequest, user=Depends(get_current_user), library=Depends(get_pipeline),
    counted: usage.Count = Depends(count_later), request_id: str = Depends(get_request_id),
) -> PipelineEntryResponse:
    with session_scope() as db:
        store.one(db, user.id, pipeline_id)  # one that is not there is not there, whatever else is wrong
    if req.pipeline is not None:
        make.refuse_other_files(library, user.id, req.pipeline)
    with session_scope() as db:
        saved = store.change(db, user.id, pipeline_id, req.rev, name=req.name, pipeline=req.pipeline, in_use=req.in_use)
    if req.name is not None or req.pipeline is not None:
        counted(user.id, "pipeline_saved")
    return PipelineEntryResponse(entry=_entries(library, user.id, [saved])[0], request_id=request_id)


@router.delete("/{pipeline_id}", response_model=Deleted, dependencies=[Depends(ratelimit.saving)])
def delete_pipeline(
    pipeline_id: MadeUpId, user=Depends(get_current_user), library=Depends(get_pipeline), request_id: str = Depends(get_request_id),
) -> Deleted:
    with session_scope() as db:
        set_key = store.remove(db, user.id, pipeline_id)
    sets.sets_of(library).drop(user.id, set_key)
    return Deleted(request_id=request_id)


@router.post("/{pipeline_id}/make", response_model=MakeResponse, dependencies=[Depends(ratelimit.making)])
def make_passages(
    pipeline_id: MadeUpId, user=Depends(get_current_user), library=Depends(get_pipeline),
    counted: usage.Count = Depends(count_later), request_id: str = Depends(get_request_id),
) -> MakeResponse:
    sets.sweep_if_due(library.settings.pipelines.unused_days)
    made = make.make(library, user.id, pipeline_id)
    if made.finished is not None:
        n, ms = made.finished
        counted(user.id, "set_made", n=n, ms=min(ms, usage.MOST))
    return MakeResponse(
        state=made.state, made=made.made, of=made.of, wait_s=made.wait_s, why=made.why, request_id=request_id,
    )
