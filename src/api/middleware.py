"""HTTP middleware: correlation IDs, per-request timing, and keeping what failed."""

from __future__ import annotations

import asyncio
import time
import uuid

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from src import failures
from src.logging_setup import get_logger
from src.observability import get_metrics

logger = get_logger(__name__)

REQUEST_ID_HEADER = "X-Request-ID"


def _route_template(request: Request) -> str:
    """The route template (``/api/v1/jobs/{job_id}``), or the raw path for 404s."""
    return getattr(request.scope.get("route"), "path", None) or request.url.path


#: What an answer says to every cache on its way: for this person alone, and not to be stored.
NOT_TO_BE_KEPT = "private, no-store"


class CorrelationIdMiddleware(BaseHTTPMiddleware):
    """
    Per-request correlation ID.

    * Echoes ``X-Request-ID`` from inbound if present (downstream callers
      that already correlate requests can keep their IDs intact).
    * Otherwise generates a UUID4.
    * Stores on ``request.state.request_id`` for the entire request.
    * Also returned in the response's ``X-Request-ID`` header.
    """

    async def dispatch(self, request: Request, call_next):
        inbound = request.headers.get(REQUEST_ID_HEADER)
        request_id = inbound if inbound else str(uuid.uuid4())
        request.state.request_id = request_id

        response: Response = await call_next(request)
        response.headers[REQUEST_ID_HEADER] = request_id
        # An answer can hold a person's files or questions. One that names no rule of its own gets "public" from a
        # host, and a cache between the server and the person may then keep it. The few that stream say their own.
        response.headers.setdefault("Cache-Control", NOT_TO_BE_KEPT)
        return response


class TimingMiddleware(BaseHTTPMiddleware):
    """
    Records per-request wall-clock, emits structured logs, and feeds the
    observability registry (request counter + per-endpoint latency).

    The time is not sent back: how long the server took is for the admin, as
    a search takes longer on a larger library.
    """

    async def dispatch(self, request: Request, call_next):
        t0 = time.perf_counter()
        request_id = getattr(request.state, "request_id", "unknown")
        metrics = get_metrics()
        try:
            response: Response = await call_next(request)
        except Exception as failure:
            elapsed_ms = (time.perf_counter() - t0) * 1000
            # Record a 500 in metrics so unhandled exceptions still show up
            # in the dashboard — without this, a crashing endpoint would
            # be invisible to the operator.
            template = _route_template(request)
            try:
                metrics.requests_total.inc(template, "500")
                metrics.request_latency_ms.observe(template, value=elapsed_ms)
                metrics.recent_errors.append(
                    {
                        "request_id": request_id,
                        "method": request.method,
                        "path": request.url.path,
                        "status": 500,
                        "elapsed_ms": elapsed_ms,
                    }
                )
            except Exception as exc:  # pragma: no cover — metric path must never break the response
                logger.warning("A failed request could not be counted (%s)", type(exc).__name__)
            logger.error(
                "request failed method=%s path=%s elapsed_ms=%.2f request_id=%s",
                request.method, request.url.path, elapsed_ms, request_id,
            )
            answer = request.app.exception_handlers.get(Exception)
            if answer is None:
                raise
            # Answered here (see src/api/errors.py) and not passed on: whatever runs the app would write the
            # error to its own log, with its text, which can quote what this person or another one has written.
            return await answer(request, failure)

        elapsed_ms = (time.perf_counter() - t0) * 1000

        template = _route_template(request)
        try:
            metrics.requests_total.inc(template, str(response.status_code))
            metrics.request_latency_ms.observe(template, value=elapsed_ms)
        except Exception as exc:  # pragma: no cover — as above
            logger.warning("A request could not be counted (%s)", type(exc).__name__)

        logger.info(
            "request method=%s path=%s status=%d elapsed_ms=%.2f request_id=%s",
            request.method, request.url.path, response.status_code, elapsed_ms, request_id,
        )
        return response


class FailuresMiddleware:
    """
    Has what fails kept for the admin (:mod:`src.failures`): an answer with a
    status of 500 or above, and an error that breaks one off which has begun.

    It has to be the outermost, so that it sees what the others make of an error.
    Of every other answer it looks at the status, and that is all: no task, no
    thread, no write. What failed is written down before its answer goes, because
    a host may stop a server's work once that has gone.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def answer(message: Message) -> None:
            if message["type"] == "http.response.start" and message["status"] >= 500:
                await asyncio.to_thread(failures.answered, scope, message["status"])
            await send(message)

        with failures.serving(scope):
            try:
                await self.app(scope, receive, answer)
            except Exception as exc:
                await asyncio.to_thread(failures.unforeseen, exc)
                raise
