"""
POST /api/v1/ask — retrieval + LLM answer.

Two response modes:

1. ``stream=false`` (default): standard JSON :class:`AskResponse`.
2. ``stream=true``: ``text/event-stream`` SSE with event types:
   - ``sources`` — JSON-encoded retrieval results (sent once at start), with
     the ``search_query`` they were found with
   - ``token``   — one event per LLM token
   - ``done``    — final event with answer + metrics; ``cut_short`` says the
     model ran out of room, so the answer stops early

The answer cites its sources by position: ``[1]`` is the first source. A
follow-up question sends the earlier turns as ``history``; it is restated on its
own before searching, and answered in the light of the conversation.

The streaming variant requires a chat model. When it fails the stream still
emits ``done``, after an ``error`` event.

Who may read what is decided by the search, when it runs: a question that takes
a while to restate must not be answered from a decision made before.

The times in ``metrics`` are exact for the admin and on a server without
sign-in. Members get them rounded up to the next 50 ms: a search takes longer
on a larger library, so exact times would help them work out how much other
people have stored.
"""

from __future__ import annotations

import json
import math
import time
from typing import Any, Collection, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse

from src.api.dependencies import can_administer, get_pipeline, get_request_id, require_user_if_enabled, viewer_id
from src.api.routes.search import _to_result
from src.api.schemas import AskMetrics, AskRequest, AskResponse
from src.auth import service as auth_service
from src.providers import CutShort

router = APIRouter(tags=["retrieval"])

#: How finely a member is told how long their answer took.
MEMBER_TIMING_STEP_MS = 50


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


@router.post("/ask", response_model=AskResponse)
def ask(
    req: AskRequest,
    pipeline=Depends(get_pipeline),
    user=Depends(require_user_if_enabled),
    request_id: str = Depends(get_request_id),
):
    if user is not None:
        # Attribute the question now; retrieval/generation happen below (or in
        # the SSE generator) but the question is the user-facing unit.
        auth_service.record_for_user_id(user.id, asks=1, retrievals=1)

    viewer, document_ids = viewer_id(user), req.document_ids or None
    history = [(turn.question, turn.answer) for turn in (req.history or [])]

    precise = can_administer(user)
    if req.stream:
        return _stream_ask_response(req, pipeline, request_id, viewer, document_ids, history, precise)

    # Saying there is nothing to read needs no chat model.
    missing = _missing_chat_model(pipeline)
    if missing and pipeline.can_read_anything(viewer, document_ids):
        raise HTTPException(status_code=503, detail=missing)

    # With no passages the chat model is not asked: the answer says there is
    # nothing to read, and the sources are empty.
    response = pipeline.ask(
        question=req.query,
        k_docs=req.k_docs,
        document_ids=document_ids,
        return_sources=req.return_sources,
        history=history,
        viewer=viewer,
    )
    if response["metrics"]["num_context_docs"]:
        _record_provider_chat(pipeline, "success")
    sources_payload = None
    if req.return_sources and "sources" in response:
        sources_payload = [_to_result(s) for s in response["sources"]]
    return AskResponse(
        question=response["question"],
        search_query=response["search_query"],
        answer=response["answer"],
        cut_short=response["cut_short"],
        sources=sources_payload,
        metrics=AskMetrics(**_timings_for(response["metrics"], precise)),
        request_id=request_id,
    )


# --------------------------------------------------------------------------- #
# Streaming (SSE) implementation
# --------------------------------------------------------------------------- #


def _sse_event(event: str, data: Dict[str, Any]) -> str:
    """Format a Server-Sent Event chunk."""
    payload = json.dumps(data, ensure_ascii=False, default=str)
    return f"event: {event}\ndata: {payload}\n\n"


def _missing_chat_model(pipeline) -> Optional[str]:
    """A hosted instance has no local Ollama, so someone must pick a provider first."""
    if pipeline.settings.storage == "database" and pipeline.llm.name == "ollama":
        return "No chat model is set up yet. The admin can choose a provider and add its API key in Settings."
    return None


def _record_provider_chat(pipeline, status: str) -> None:
    """Count a chat generation by the active provider + outcome (bounded)."""
    try:
        from src.observability import get_metrics

        provider = getattr(pipeline.llm, "name", "ollama")
        get_metrics().provider_chat_total.inc(provider, status)
    except Exception:  # pragma: no cover - metrics must never break a response
        pass


def _stream_ask_response(
    req: AskRequest, pipeline, request_id: str,
    viewer: Optional[str], document_ids: Optional[Collection[str]], history: List[Tuple[str, str]],
    precise: bool,
) -> StreamingResponse:
    # Lazy import to keep observability optional at the route level —
    # this whole route still works if the registry isn't initialized.
    from src.observability import get_metrics

    def generate():
        t_total = time.perf_counter()
        # Mark this session as open in the gauge so concurrent SSE
        # connections are visible to the dashboard. We always decrement
        # in the `finally` below — even if the client disconnects.
        try:
            m = get_metrics()
            m.active_streams.inc()
            m.stream_sessions_total.inc()
        except Exception:  # pragma: no cover
            m = None

        try:
            # Retrieval phase. A follow-up is first restated on its own, which
            # needs the chat model; without one it is searched for as it stands.
            # Restating is skipped when there is plainly nothing to read; what
            # may be read is decided by the search itself.
            t_ret = time.perf_counter()
            missing = _missing_chat_model(pipeline)
            search_query, retrieval_results = req.query, []
            if pipeline.can_read_anything(viewer, document_ids):
                if not missing:
                    search_query = pipeline.standalone_question(req.query, history)
                retrieval_results = pipeline.search(
                    search_query, k=req.k_docs, return_trace=False, document_ids=document_ids, viewer=viewer,
                )
            retrieval_ms = (time.perf_counter() - t_ret) * 1000

            if not retrieval_results:
                # Nothing ingested, or nothing this caller may read: no chat model call.
                message = pipeline.library_notice or "No documents ingested"
                yield _sse_event("error", {"message": message, "request_id": request_id})
                yield _sse_event("done", {"request_id": request_id})
                return

            if req.return_sources:
                yield _sse_event(
                    "sources",
                    {
                        "request_id": request_id,
                        "search_query": search_query,
                        "sources": [_to_result(r).model_dump(mode="json") for r in retrieval_results],
                    },
                )

            # Generation phase — stream tokens via the LLM client.
            context_texts = [r["text"] for r in retrieval_results]
            full_text, cut_short = "", False
            t_gen = time.perf_counter()
            try:
                if missing:
                    raise RuntimeError(missing)
                for token in pipeline.llm.stream_generate(
                    prompt=pipeline.with_history(req.query, history),
                    context=context_texts,
                ):
                    cut_short = cut_short or isinstance(token, CutShort)
                    if token:
                        full_text += token
                        yield _sse_event("token", {"token": token})
            except Exception as exc:
                yield _sse_event("error", {"message": str(exc), "request_id": request_id})
            gen_ms = (time.perf_counter() - t_gen) * 1000

            total_ms = (time.perf_counter() - t_total) * 1000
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
                },
            )
        finally:
            if m is not None:
                try:
                    m.active_streams.dec()
                    m.stream_duration_ms.observe((time.perf_counter() - t_total) * 1000)
                except Exception:  # pragma: no cover
                    pass

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Request-ID": request_id,
        },
    )
