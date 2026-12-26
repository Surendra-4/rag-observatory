"""POST /api/v1/search — RRF/expansion/rerank retrieval."""

from __future__ import annotations

import time
from typing import Any, Collection, Dict, List, Optional, Sequence

from fastapi import APIRouter, Depends, HTTPException

from src import usage
from src.api.dependencies import (
    can_administer,
    count_later,
    get_pipeline,
    get_request_id,
    require_user_if_enabled,
    viewer_id,
)
from src.api.first_words import begin_inside_a_word, marked
from src.api.routes.conversations import PASSAGE_CHARS
from src.api.schemas import QUESTION_CHARS, RetrievalResult, SearchRequest, SearchResponse, Spent
from src.api.upload_names import NAME_BYTES
from src.config import get_settings
from src.pipelines.contracts import Spending
from src.pipelines.registry import FOR_A_QUESTION, THROUGH
from src.retrieval_trace import short_name, size_of, start_of

router = APIRouter(tags=["retrieval"])

#: The most that the passages of one answer take as JSON. With the most that the steps and
#: the prompt take (src/retrieval_trace.py), an answer stays under the 4.5 MB a serverless host sends.
RESULTS_BYTES = 1_000_000


def refuse_long(question: str) -> None:
    """Refuse a question that is too long, in words for whoever typed it."""
    if len(question) > QUESTION_CHARS:
        raise HTTPException(status_code=422, detail=(
            f"A question can have at most {QUESTION_CHARS:,} characters, and this one has {len(question):,}. Shorten it, then ask again."
        ))


def spending_for(library: Any, user: Any) -> Optional[Spending]:
    """The desk for one question, which counts what it takes and says so in the answer (``src/chat_desk.py``). None where
    pipelines are off: then nothing about a question is any different."""
    if not get_settings().pipelines.enabled:
        return None
    opens = FOR_A_QUESTION.if_there()
    return opens(library, user) if opens else None


def library_for(library: Any, chosen: Any, user: Any, spending: Optional[Spending]) -> Any:
    """What answers a request: ``library``, which searches as the site does it, or the same through the pipeline that the
    request names (``src/pipelines/run.py``). Where pipelines are off none is ever named: see ``AskRequest``."""
    return library if chosen is None else THROUGH()(library, chosen, user, spending)


def spent_on(spending: Optional[Spending], stages: Dict[str, float], *, exact: bool) -> Optional[Spent]:
    """What goes with an answer: what it took, where that is counted."""
    return None if spending is None else Spent.model_validate(spending.told(stages, exact=exact))


def to_results(found: Sequence[Dict[str, Any]], cut: Collection[str] = ()) -> List[RetrievalResult]:
    """What a search found, as the API returns it: within RESULTS_BYTES, whatever is stored.

    Earlier versions kept text without sentence ends as one passage, however long, and
    took any metadata. So each passage has an equal share of the room: 9,900 bytes if a
    hundred are found, several times what one usually takes. Of one that needs more, the
    text is cut to what fits, and ``chars`` says how long all of it is. If what comes
    beside the text takes more than half of the share, the metadata is left out and a
    long name is cut. ``cut``: the ids of those that begin inside a word.
    """
    share = RESULTS_BYTES // (len(found) + 1)  # one share more, for what comes between them
    return [RetrievalResult(**_within(share, passage), begins_mid_word=passage.get("chunk_id") in cut) for passage in found]


def _within(room: int, passage: Dict[str, Any]) -> Dict[str, Any]:
    text = passage["text"]
    result = {**passage, "text": text[:PASSAGE_CHARS], "chars": len(text)}
    if size_of(result) <= room:
        return result
    beside = {**result, "text": ""}
    if size_of(beside) > room // 2:
        beside["metadata"] = None
        for name in ("document_name", "source_path"):
            beside[name] = short_name(passage[name] or "", NAME_BYTES) or None
    return {**beside, "text": start_of(result["text"], room - size_of(beside))}


def shown_passages(found: Sequence[Dict[str, Any]], steps: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """What was found and, where they were asked for, every passage that the steps show."""
    seen = {} if steps is None else steps["passages"]
    return [*found, *({**passage, "chunk_id": chunk_id} for chunk_id, passage in seen.items())]


@router.post("/search", response_model=SearchResponse)
def search(
    req: SearchRequest,
    pipeline=Depends(get_pipeline),
    user=Depends(require_user_if_enabled),
    count: usage.Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> SearchResponse:
    """The passages for a question, and no answer. In the count of how the site is used
    (:mod:`src.usage`) that is a question asked too."""
    refuse_long(req.query)
    chosen = req.draft or req.pipeline
    spending = None if chosen is None else spending_for(pipeline, user)
    pipeline = library_for(pipeline, chosen, user, spending)
    # A pipeline says itself how many passages it sends, unless the request does.
    k = req.k if chosen is None or "k" in req.model_fields_set else None
    # What the caller may read is decided by the search itself, when it runs;
    # with nothing to read (or nothing ingested yet) it finds nothing.
    within = {"document_ids": req.document_ids or None, "viewer": viewer_id(user)}
    if req.return_steps:
        steps = within["steps"] = pipeline.new_steps(req.query, k)
        steps.did_not_run("first_question", "restated")  # a search is not part of a conversation
    t0 = time.perf_counter()
    try:
        found = pipeline.search(req.query, k=k, return_trace=req.return_trace, **within)
    except Exception:
        # Here and not later: what waits for the answer is dropped when there is an error in its place.
        usage.record(viewer_id(user), "asked", kind="failed", n=0, ms=usage.ms_since(t0))
        raise
    found_at = time.perf_counter()
    results, trace = found if req.return_trace else (found, None)
    count(
        viewer_id(user), "asked", kind="passages_only" if results else "nothing_to_read", n=len(results), ms=usage.ms_since(t0),
        own={"searches": 1, "retrievals": 1},
    )
    # The stage timings are for the admin: a member's would help them work
    # out how much other people have stored.
    trace_dict = trace.to_dict(timings=can_administer(user)) if trace is not None else None

    shown = steps.to_dict(timings=can_administer(user)) if req.return_steps else None
    cut = begin_inside_a_word(pipeline, viewer_id(user), shown_passages(results, shown))
    return SearchResponse(
        query=req.query,
        results=to_results(results, cut),
        trace=trace_dict,
        steps=None if shown is None else marked(shown, cut),
        # Who administers the server can be a question to the database: not asked where nothing is counted.
        spent=None if spending is None else spent_on(spending, {"searching": (found_at - t0) * 1000}, exact=can_administer(user)),
        request_id=request_id,
    )
