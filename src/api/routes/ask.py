"""
POST /api/v1/ask — retrieval + LLM answer.

Two response modes:

1. ``stream=false`` (default): standard JSON :class:`AskResponse`.
2. ``stream=true``: ``text/event-stream`` SSE with event types:
   - ``sources`` — JSON-encoded retrieval results (sent once at start), with
     the ``search_query`` they were found with
   - ``waiting`` — only where the calls to the chat model are counted: it is not
     this question's turn yet, and will be in ``wait_s`` seconds
   - ``token``   — one event per LLM token
   - ``steps``   — only with ``return_steps``, and in parts, each step in one
     of them: the search after ``sources``, the prompt before the first
     ``token``, how the answer ended before ``done``
   - ``done``    — final event with answer + metrics; ``cut_short`` says the
     model ran out of room, so the answer stops early

The answer cites its sources by position: ``[1]`` is the first source. A
follow-up question sends the earlier turns as ``history``; it is restated on its
own before searching, and answered in the light of the conversation.

The streaming variant requires a chat model. When it fails, or the search
does, the stream still emits ``done``, after an ``error`` event.

Who may read what is decided by the search, when it runs: a question that takes
a while to restate must not be answered from a decision made before.

The times in ``metrics`` are exact for the admin and on a server without
sign-in. Members get them rounded up to the next 50 ms: a search takes longer
on a larger library, so exact times would help them work out how much other
people have stored.
"""

from __future__ import annotations

import contextvars
import json
import math
import threading
import time
import traceback
from functools import partial
from typing import Any, Collection, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse

from src import failures, usage
from src.api.dependencies import (
    can_administer,
    count_later,
    get_pipeline,
    get_request_id,
    require_user_if_enabled,
    viewer_id,
)
from src.api.errors import UNEXPECTED
from src.api.first_words import begin_inside_a_word, marked
from src.api.routes.search import library_for, refuse_long, shown_passages, spending_for, spent_on, to_results
from src.api.schemas import AskMetrics, AskRequest, AskResponse
from src.auth import service as auth_service
from src.logging_setup import get_logger
from src.pipelines.contracts import Refused, Spending
from src.providers import CutShort, ProviderError
from src.providers.base import ChatNote, NoAnswerError, noting

logger = get_logger(__name__)

router = APIRouter(tags=["retrieval"])

#: How finely a member is told how long their answer took.
MEMBER_TIMING_STEP_MS = 50
#: What a question adds to the counts a person sees of their own use, however it ended.
_OWN = {"asks": 1, "retrievals": 1}


class _NoChatModel(Exception):
    """There is no chat model to ask. Its text is what whoever asked is told."""


def _timings_for(metrics: Dict[str, Any], precise: bool) -> Dict[str, Any]:
    """``metrics`` with its times rounded up to the step unless ``precise``.

    Up, not to the nearest: a search that took 12 ms must not read as "<1 ms".
    """
    if precise:
        return metrics
    step = MEMBER_TIMING_STEP_MS
    coarse = {k: math.ceil(v / step) * step if k.endswith("_ms") else v for k, v in metrics.items()}
    # Each rounded on its own, the total could come out shorter than its parts.
    parts = [coarse[k] for k in ("retrieval_time_ms", "generation_time_ms") if k in coarse]
    if parts and "total_time_ms" in coarse:
        coarse["total_time_ms"] = max(coarse["total_time_ms"], sum(parts))
    return coarse


def counting(spending: Optional[Spending]) -> Dict[str, Any]:
    """``spending`` as an argument, and no argument without one: as with a note (``src.providers.base.noting``)."""
    return {} if spending is None else {"spending": spending}


@router.post("/ask", response_model=AskResponse)
def ask(
    req: AskRequest,
    pipeline=Depends(get_pipeline),
    user=Depends(require_user_if_enabled),
    count: usage.Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
):
    refuse_long(req.query)
    # Both leave everything as it is unless pipelines are on: the desk that counts what the question takes, and the
    # library through the pipeline that the request names.
    spending = spending_for(pipeline, user)
    pipeline = library_for(pipeline, req.pipeline, user, spending)
    k = req.k_docs if req.pipeline is None or "k_docs" in req.model_fields_set else None  # else the pipeline says how many
    viewer, document_ids = viewer_id(user), req.document_ids or None
    history = [(turn.question, turn.answer) for turn in (req.history or [])]

    precise = can_administer(user)
    if req.stream:
        return _stream_ask_response(req, pipeline, request_id, viewer, document_ids, history, precise, k, spending)

    # Saying there is nothing to read needs no chat model.
    missing = pipeline.chat_model_missing
    if missing and pipeline.can_read_anything(viewer, document_ids):
        auth_service.record_for_user_id(viewer, **_OWN)
        raise HTTPException(status_code=503, detail=missing[1])

    # With no passages the chat model is not asked: the answer says there is
    # nothing to read, and the sources are empty.
    steps = pipeline.new_steps(req.query, k) if req.return_steps else None
    t0 = time.perf_counter()
    try:
        response = pipeline.ask(
            question=req.query,
            k_docs=k,
            document_ids=document_ids,
            return_sources=req.return_sources,
            history=history,
            viewer=viewer,
            steps=steps,
            **counting(spending),
        )
    except Exception:
        # Here and not later: what waits for the answer is dropped when there is an error in its place.
        usage.record(viewer, "asked", kind="failed", n=0, ms=usage.ms_since(t0), own=_OWN)
        raise
    read, error = response["metrics"]["num_context_docs"], getattr(response["answer"], "error", None)
    if read:
        _count_answer(pipeline.llm, response["answer"], error)
    if isinstance(error, ProviderError):  # it was answered with a sentence and not with an error
        failures.of_the_chat_model(error)
    ended = _how_it_ended(response["answer"], error, response["cut_short"]) if read else "nothing_to_read"
    count(viewer, "asked", kind=ended, n=read, ms=usage.ms_since(t0), own=_OWN)
    found = response["sources"] if req.return_sources and "sources" in response else None
    shown = None if steps is None else steps.to_dict(timings=precise)
    cut = begin_inside_a_word(pipeline, viewer, shown_passages(found or [], shown))
    sources_payload = None if found is None else to_results(found, cut)
    return AskResponse(
        question=response["question"],
        search_query=response["search_query"],
        answer=response["answer"],
        cut_short=response["cut_short"],
        sources=sources_payload,
        metrics=AskMetrics(**_timings_for(response["metrics"], precise)),
        steps=None if steps is None or shown is None else {**marked(shown, cut), **steps.part("prompt", "answer")},
        spent=spent_on(
            spending, {"searching": response["metrics"]["retrieval_time_ms"], "writing": response["metrics"]["generation_time_ms"]},
            exact=precise,
        ),
        request_id=request_id,
    )


# --------------------------------------------------------------------------- #
# Streaming (SSE) implementation
# --------------------------------------------------------------------------- #


def _sse_event(event: str, data: Dict[str, Any]) -> str:
    """Format a Server-Sent Event chunk."""
    payload = json.dumps(data, ensure_ascii=False, default=str)
    return f"event: {event}\ndata: {payload}\n\n"


def _how_it_ended(answer: str, error: Optional[Exception], cut_short: bool) -> str:
    """The word for it in the count of how the site is used. A model that wrote nothing gave no answer."""
    if error is not None or not answer.strip():
        return "failed"
    return "cut_short" if cut_short else "answered"


def _count_answer(llm, answer: str, error: Optional[Exception] = None) -> None:
    """Count an answer by its provider and how it ended, and the kind of error
    if it failed. A model that wrote nothing gave no answer."""
    try:
        from src.observability import get_metrics

        metrics, provider = get_metrics(), getattr(llm, "name", "ollama")
        if error is None and not answer.strip():
            error = NoAnswerError("The model wrote nothing.")
        metrics.provider_chat_total.inc(provider, "success" if error is None else "failure")
        if error is not None:
            metrics.provider_errors_total.inc(provider, type(error).__name__)
    except Exception as exc:  # pragma: no cover - metrics must never break a response
        logger.warning("An answer could not be counted (%s)", type(exc).__name__)


def _failed(exc: Exception, request_id: str) -> str:
    """Log what broke off a streamed answer, and return what to tell whoever
    asked: a stream has begun, so :mod:`src.api.errors` can no longer answer.

    The log gets the kind of error and, for one nobody planned for, where it came
    from. Never its text, which can quote the question or a passage.
    """
    # The model answered, with nothing, or there is no call to it left: no failure of the server's.
    if isinstance(exc, (NoAnswerError, Refused)):
        return str(exc)
    if isinstance(exc, ProviderError):
        logger.error(
            "%s failed while answering (%s, HTTP %s) request_id=%s",
            exc.provider, type(exc).__name__, exc.status_code, request_id,
        )
        return str(exc)
    logger.error(
        "a streamed answer failed (%s) request_id=%s\n%s",
        type(exc).__name__, request_id, "".join(traceback.format_tb(exc.__traceback__)),
    )
    return UNEXPECTED


def _keep(exc: Exception) -> None:
    """Have what broke off a streamed answer kept for the admin, unless it is no failure: see :func:`_failed`."""
    if isinstance(exc, ProviderError):
        failures.of_the_chat_model(exc)
    elif not isinstance(exc, Refused):
        failures.unforeseen(exc)
    elif exc.status >= 500:  # as if it had been answered with that
        failures.unforeseen(exc, kind=exc.code)


def _stream_ask_response(
    req: AskRequest, pipeline, request_id: str,
    viewer: Optional[str], document_ids: Optional[Collection[str]], history: List[Tuple[str, str]],
    precise: bool, k: Optional[int], spending: Optional[Spending],
) -> StreamingResponse:
    # Lazy import to keep observability optional at the route level —
    # this whole route still works if the registry isn't initialized.
    from src.observability import get_metrics
    from src.rag_pipeline import NOTHING_TO_READ  # as late as the app itself, which starts without a pipeline in tests

    def generate():
        t_total = time.perf_counter()
        # How it ended, for the count of how the site is used: stopped, unless it gets to an end.
        ended, read, stopped = "stopped", 0, False
        failure: Optional[Exception] = None
        # Mark this session as open in the gauge so concurrent SSE
        # connections are visible to the dashboard. We always decrement
        # in the `finally` below — even if the client disconnects.
        try:
            m = get_metrics()
            m.active_streams.inc()
            m.stream_sessions_total.inc()
        except Exception as exc:  # pragma: no cover
            logger.warning("A streamed answer could not be counted (%s)", type(exc).__name__)
            m = None

        try:
            # Retrieval phase. A follow-up is first restated on its own, which
            # needs the chat model; without one it is searched for as it stands.
            # Restating is skipped when there is plainly nothing to read; what
            # may be read is decided by the search itself.
            t_ret = time.perf_counter()
            missing = pipeline.chat_model_missing
            steps = pipeline.new_steps(req.query, k) if req.return_steps else None
            search_query, retrieval_results = req.query, []
            if pipeline.can_read_anything(viewer, document_ids):
                if not missing:
                    search_query = pipeline.standalone_question(req.query, history, steps, **counting(spending))
                elif steps is not None:
                    steps.did_not_run(missing[0] if history else "first_question", "restated")
                retrieval_results = pipeline.search(
                    search_query, k=k, return_trace=False, document_ids=document_ids, viewer=viewer, steps=steps,
                )
            retrieval_ms = (time.perf_counter() - t_ret) * 1000
            read = len(retrieval_results)

            def steps_event(parts: Dict[str, Any]) -> str:
                return _sse_event("steps", {"request_id": request_id, "steps": parts})

            if not retrieval_results:
                if steps is not None:
                    yield steps_event({**steps.to_dict(timings=precise), **steps.part("prompt", "answer")})
                # Nothing ingested, or nothing this caller may read: no chat model call.
                message = pipeline.library_notice or NOTHING_TO_READ
                ended = "nothing_to_read"
                yield _sse_event("error", {"message": message, "request_id": request_id})
                yield _sse_event("done", {"request_id": request_id})
                return

            shown = None if steps is None else steps.to_dict(timings=precise)
            cut = begin_inside_a_word(pipeline, viewer, shown_passages(retrieval_results, shown))
            if req.return_sources:
                yield _sse_event(
                    "sources",
                    {
                        "request_id": request_id,
                        "search_query": search_query,
                        "sources": [source.model_dump(mode="json") for source in to_results(retrieval_results, cut)],
                    },
                )

            if shown is not None:
                yield steps_event(marked(shown, cut))

            # Generation phase — stream tokens via the LLM client.
            context_texts = [r["text"] for r in retrieval_results]
            full_text, cut_short, went_wrong = "", False, None
            llm, note = pipeline.llm, None if steps is None and spending is None else ChatNote()
            prompt_shown = False
            t_gen = time.perf_counter()
            try:
                if missing:
                    raise _NoChatModel(missing[1])
                if spending is not None:
                    for wait_s in spending.waits("answer", pipeline.length_of(req.query, context_texts, history)):
                        yield _sse_event("waiting", {"for": "answer", "wait_s": wait_s, "request_id": request_id})
                for token in llm.stream_generate(
                    prompt=req.query,
                    context=context_texts,
                    **pipeline.after(history),
                    **noting(note),
                ):
                    if steps is not None and not prompt_shown:
                        prompt_shown = True
                        steps.prompted(llm, note)
                        yield steps_event(steps.part("prompt"))
                    cut_short = cut_short or isinstance(token, CutShort)
                    if token:
                        full_text += token
                        yield _sse_event("token", {"token": token})
                _count_answer(llm, full_text)
            except _NoChatModel as exc:  # no model was asked
                yield _sse_event("error", {"message": str(exc), "request_id": request_id})
            except Refused as exc:  # there is a model, and no call to it left for now
                if note is not None:
                    note.error = exc
                yield _sse_event("error", {"message": str(exc), "code": exc.code, "details": exc.details, "request_id": request_id})
            except Exception as exc:
                went_wrong = failure = exc
                _count_answer(llm, full_text, exc)
                message = _failed(exc, request_id)
                if steps is not None:
                    note.error = exc if isinstance(exc, ProviderError) else RuntimeError(message)
                    if not prompt_shown:
                        steps.prompted(llm, note)
                        yield steps_event(steps.part("prompt"))
                yield _sse_event("error", {"message": message, "request_id": request_id})
            gen_ms = (time.perf_counter() - t_gen) * 1000
            if spending is not None and not missing:
                spending.noted("answer", llm, note)
            if steps is not None:
                if missing:
                    steps.did_not_run(missing[0], "prompt", "answer")
                    yield steps_event(steps.part("prompt", "answer"))
                else:
                    steps.answered(llm, note, full_text, cut_short)
                    yield steps_event(steps.part("answer"))

            total_ms = (time.perf_counter() - t_total) * 1000
            ended = "passages_only" if missing else _how_it_ended(full_text, went_wrong, cut_short)
            spent = spent_on(spending, {"searching": retrieval_ms, "writing": gen_ms}, exact=precise)
            yield _sse_event(
                "done",
                {
                    "request_id": request_id,
                    "answer": full_text,
                    "cut_short": cut_short,
                    "metrics": _timings_for({
                        "retrieval_time_ms": round(retrieval_ms, 2),
                        "generation_time_ms": round(gen_ms, 2),
                        "total_time_ms": round(total_ms, 2),
                        "num_context_docs": len(retrieval_results),
                    }, precise),
                    **({} if spent is None else {"spent": spent.model_dump(mode="json", by_alias=True)}),
                },
            )
        except GeneratorExit:  # whoever asked has gone, or stopped it
            stopped = True
            raise
        except Exception as exc:  # the search failed: without this the stream would just stop, and say nothing
            ended, failure = "failed", exc
            refused = {"code": exc.code, "details": exc.details} if isinstance(exc, Refused) else {}  # only through a pipeline
            yield _sse_event("error", {"message": _failed(exc, request_id), **refused, "request_id": request_id})
            yield _sse_event("done", {"request_id": request_id})
        finally:
            if m is not None:
                try:
                    m.active_streams.dec()
                    m.stream_duration_ms.observe((time.perf_counter() - t_total) * 1000)
                except Exception as exc:  # pragma: no cover
                    logger.warning("The end of a streamed answer could not be counted (%s)", type(exc).__name__)
            # The whole answer is with whoever asked. One that was stopped is closed on the thread that serves
            # every request, which must not wait for the database.
            asked = partial(usage.record, viewer, "asked", kind=ended, n=read, ms=usage.ms_since(t_total), own=_OWN)

            def write_down() -> None:
                if failure is not None:
                    _keep(failure)
                asked()

            if stopped:
                threading.Thread(target=contextvars.copy_context().run, args=(write_down,), daemon=True).start()
            else:
                write_down()

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Request-ID": request_id,
        },
    )
