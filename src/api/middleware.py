"""HTTP middleware: correlation IDs, per-request timing, keeping what failed, how much is read of someone who is not signed
in, and where a request comes from."""

from __future__ import annotations

import asyncio
import re
import time
import uuid

from fastapi import HTTPException
from starlette.datastructures import Headers
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from src import failures, where_offered
from src.api.dependencies import bearer_token, unauthorized
from src.auth.security import read_token
from src.auth.service import asking_once
from src.config import get_settings
from src.logging_setup import get_logger
from src.observability import get_metrics

logger = get_logger(__name__)

REQUEST_ID_HEADER = "X-Request-ID"
#: An id that comes with a request goes into every log line of it, and back. So one that is longer than ids are, or has
#: more in it than letters, digits and signs, is not taken.
_AN_ID = re.compile(r"[!-~]{1,200}")

#: What someone who is not signed in may send in one request: many times an address, a password and a name.
STRANGER_BYTES = 64 * 1024
#: The routes that read their bodies by hand, and stop by themselves (see StrangersSendLittle).
_READ_BY_HAND = frozenset({"/api/v1/usage", "/api/v1/newsletter/events"})


def _route_template(request: Request) -> str:
    """The route template (``/api/v1/jobs/{job_id}``), or the raw path for 404s."""
    return getattr(request.scope.get("route"), "path", None) or request.url.path


#: What an answer says to every cache on its way: for this person alone, and not to be stored.
NOT_TO_BE_KEPT = "private, no-store"


class CorrelationIdMiddleware(BaseHTTPMiddleware):
    """
    Per-request correlation ID.

    * Echoes ``X-Request-ID`` from inbound if present and an id by its looks
      (downstream callers that already correlate requests can keep their IDs intact).
    * Otherwise generates a UUID4.
    * Stores on ``request.state.request_id`` for the entire request.
    * Also returned in the response's ``X-Request-ID`` header.
    """

    async def dispatch(self, request: Request, call_next):
        inbound = request.headers.get(REQUEST_ID_HEADER, "")
        request_id = inbound if _AN_ID.fullmatch(inbound) else str(uuid.uuid4())
        request.state.request_id = request_id

        response: Response = await call_next(request)
        response.headers[REQUEST_ID_HEADER] = request_id
        # An answer can hold a person's files or questions. One that names no rule of its own gets "public" from a
        # host, and a cache between the server and the person may then keep it. The few that stream say their own.
        response.headers.setdefault("Cache-Control", NOT_TO_BE_KEPT)
        return response


class StrangersSendLittle:
    """Where people sign in, a request is read only so far unless it carries a token that this server has signed.

    FastAPI reads the whole body of a request, into memory or, with files in it, onto the disk, before any guard is asked who
    sent it. A serverless host passes on a few megabytes at most. A server of one's own takes what comes, so anyone could
    fill it up without an account. Whoever sends more is told what they would have been told without it: to sign in or, where
    that is what they are doing, that it is too much. ``POST /usage`` reads its body by hand, stops far sooner, and
    never says anything but 204. The mail service's notices are read by hand too and stop as far as this does, answering
    413: the service signs them and has no token.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"] in _READ_BY_HAND or not get_settings().auth.required:
            await self.app(scope, receive, send)
            return
        read = 0

        async def as_far_as_it_goes() -> Message:
            nonlocal read
            message = await receive()
            before, read = read, read + len(message.get("body", b""))
            if before <= STRANGER_BYTES < read and self._is_strange(Request(scope)):
                if "/auth/" in scope["path"]:
                    raise HTTPException(status_code=413, detail="That is more than this can take.")
                raise unauthorized()
            return message

        await self.app(scope, as_far_as_it_goes, send)

    @staticmethod
    def _is_strange(request: Request) -> bool:
        token = bearer_token(request)
        return token is None or read_token(token) is None


class AsksOnce:
    """Whether an account is the admin is looked up once a request at most (``src.auth.service.asking_once``): everything
    that reads the library asks, whatever is stored."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        with asking_once():
            await self.app(scope, receive, send)


class WhereFrom:
    """Where whoever runs the server has it looked at, looks once at where each request comes from, and keeps the answer
    for as long as the request is answered (src/where_offered.py). Else it passes the request on and reads nothing."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not where_offered.in_use():
            await self.app(scope, receive, send)
            return
        decided = where_offered.decide_for(Headers(scope=scope))
        try:
            await self.app(scope, receive, send)
        finally:
            where_offered.forget(decided)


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
