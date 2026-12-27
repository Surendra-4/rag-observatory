"""
Structured-error handlers wired into the FastAPI app.

Every error from anywhere in the stack ends up as an :class:`ErrorResponse`
JSON payload with a stable ``code``, ``message``, optional ``details``, and
the ``request_id``. Consumers can switch on ``code`` for branching logic.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Optional, Union

from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from src import failures
from src.api.schemas import ErrorResponse
from src.loaders.base import LoaderError
from src.logging_setup import get_logger, where_it_failed

logger = get_logger(__name__)


# What anyone is told of an error nobody planned for. The log says what it was.
UNEXPECTED = "Something went wrong on the server. If it keeps happening, tell the admin and quote the reference."
# How many mistakes in a request are listed. A list of a million numbers where texts belong
# is a million mistakes, and an answer of 100 MB.
MISTAKES = 50
# How much is quoted of the name of a field that a mistake is in.
FIELD_CHARS = 100

# "LoaderError: " in front of a message.
_CLASS_NAME = re.compile(r"^[A-Za-z_][\w.]*(?:Error|Exception|Warning): ")
# An absolute path up to its last separator, POSIX or Windows: what is left is the
# file's own name. Not the slashes of a web address.
_DIRECTORIES = re.compile(r"(?<![\w.:/])/(?:[^/\s:\"']+/)+|\b[A-Za-z]:\\(?:[^\\\s:\"']+\\)+")


def plain_reason(text: str, path: Union[str, Path, None] = None) -> str:
    """An error's text as someone outside the server may read it: without the
    exception's class name in front, and with a file's own name in place of
    the server's path to it. ``path`` is the file the error is about, when
    known: an uploaded file sits in a temporary folder that says nothing to
    the person who sent it, and tells them how the server is laid out.
    """
    text = _CLASS_NAME.sub("", text, count=1)
    if path is not None:
        given = Path(path)
        # Longest first: on macOS one is the other with "/private" in front.
        for directory in sorted({str(given.parent), str(given.resolve().parent)}, key=len, reverse=True):
            if len(directory) > 1:  # never "/" or "."
                text = text.replace(directory + "/", "").replace(directory + "\\", "").replace(directory, "")
    return _DIRECTORIES.sub("", text)


def _request_id(request: Request) -> str:
    return getattr(request.state, "request_id", "unknown")


def _error(
    request: Request,
    *,
    status_code: int,
    code: str,
    message: str,
    details=None,
    because: Optional[Exception] = None,
    kind: Optional[str] = None,
) -> JSONResponse:
    """``because`` is the error that is answered. Of one with a status of 500 or above its place in the code is kept for the
    admin (src/failures.py), under its class or, where it has a word of its own for what happened, that ``kind``."""
    if because is not None and status_code >= 500:
        failures.note(request, because, kind)
    payload = ErrorResponse(
        code=code,
        message=message,
        details=details,
        request_id=_request_id(request),
    )
    # by_alias=False / mode='json' so None fields render as null, not missing.
    return JSONResponse(status_code=status_code, content=payload.model_dump(mode="json"))


def register_error_handlers(app) -> None:
    """Attach the custom handlers to a FastAPI app."""

    from src.runtime_config import ChatModelFixed

    _STATUS_CODE_TO_ERROR = {
        400: "bad_request",
        401: "unauthorized",
        403: "forbidden",
        404: "not_found",
        405: "method_not_allowed",
        409: "conflict",
        413: "payload_too_large",
        422: "validation_error",
        429: "busy",
        500: "internal_error",
        503: "service_unavailable",
    }

    async def _http_exception_handler(request: Request, exc):
        # Handles both FastAPI HTTPException and Starlette HTTPException
        # (the latter is what's raised for unknown routes / 404s before
        # the FastAPI router gets to dispatch).
        code = _STATUS_CODE_TO_ERROR.get(exc.status_code, "http_error")
        return _error(
            request,
            status_code=exc.status_code,
            code=code,
            message=str(exc.detail),
            because=exc, kind=code,
        )

    # Register the same handler for both exception types so the structured
    # error contract is honored uniformly.
    app.add_exception_handler(HTTPException, _http_exception_handler)
    app.add_exception_handler(StarletteHTTPException, _http_exception_handler)

    @app.exception_handler(RequestValidationError)
    async def _validation_handler(request: Request, exc: RequestValidationError):
        # Where and what, not the rejected value itself: sending megabytes back
        # helps nobody, and a value that cannot be written as JSON (a lone
        # surrogate) would make this handler fail in turn.
        errors = [
            {"type": e.get("type"), "loc": [str(part)[:FIELD_CHARS] for part in e.get("loc", ())], "msg": str(e.get("msg", ""))}
            for e in exc.errors()[:MISTAKES]
        ]
        left_out = len(exc.errors()) - len(errors)
        return _error(
            request,
            status_code=422,
            code="validation_error",
            message="Request validation failed",
            details={"errors": errors, **({"left_out": left_out} if left_out else {})},
        )

    @app.exception_handler(LoaderError)
    async def _loader_handler(request: Request, exc: LoaderError):
        return _error(
            request,
            status_code=422,
            code="loader_error",
            message=plain_reason(str(exc)),
        )

    @app.exception_handler(FileNotFoundError)
    async def _missing_file_handler(request: Request, exc: FileNotFoundError):
        return _error(
            request,
            status_code=404,
            code="file_not_found",
            message=str(exc),
        )

    @app.exception_handler(UnicodeError)
    async def _unreadable_text_handler(request: Request, exc: UnicodeError):
        # A ValueError by birth, but its text is the codec's, not a message for people.
        return _error(
            request,
            status_code=400,
            code="bad_request",
            message="The request holds text that cannot be read. Check it for stray characters.",
        )

    @app.exception_handler(ChatModelFixed)
    async def _fixed_handler(request: Request, exc: ChatModelFixed):
        # Not 400, as nothing is wrong with the request, nor 403, as no other account could send it:
        # how this server is set up stands against it.
        return _error(
            request,
            status_code=409,
            code="chat_model_fixed",
            message=str(exc),
            details={"field": exc.field},
        )

    @app.exception_handler(ValueError)
    async def _value_handler(request: Request, exc: ValueError):
        # RuntimeConfigError subclasses ValueError and carries a `field`.
        details = None
        field = getattr(exc, "field", None)
        if field:
            details = {"field": field}
        return _error(
            request,
            status_code=400,
            code="bad_request",
            message=str(exc),
            details=details,
        )

    # Provider-layer failures → clean structured errors instead of
    # a generic 500. A refused key is the server's own, and never a 401: a
    # browser takes that for the end of its sign-in (502); unavailability is
    # transient (503); unknown model is 404; anything else is an upstream
    # gateway failure (502).
    from src.auth.service import AuthError
    from src.providers import SecretKeyMissing, SecretsUnreadable
    from src.providers.base import (
        ModelNotFoundError,
        ProviderAuthError,
        ProviderError,
        ProviderUnavailableError,
        UnknownProviderError,
    )

    @app.exception_handler(AuthError)
    async def _auth_handler(request: Request, exc: AuthError):
        return _error(
            request,
            status_code=exc.status,
            code=exc.code,
            message=exc.message,
            because=exc, kind=exc.code,
        )

    @app.exception_handler(ProviderError)
    async def _provider_handler(request: Request, exc: ProviderError):
        if isinstance(exc, ProviderAuthError):
            status_code, code = 502, "provider_auth_error"
        elif isinstance(exc, UnknownProviderError):
            status_code, code = 404, "provider_not_found"
        elif isinstance(exc, ModelNotFoundError):
            status_code, code = 404, "model_not_found"
        elif isinstance(exc, ProviderUnavailableError) or exc.retriable:
            # Retriable base errors (e.g. Ollama list failure) are transient.
            status_code, code = 503, "provider_unavailable"
        else:
            status_code, code = 502, "provider_error"
        # Count provider failures (bounded: provider enum + exception class).
        try:
            from src.observability import get_metrics

            get_metrics().provider_errors_total.inc(
                exc.provider or "unknown", type(exc).__name__
            )
        except Exception as uncounted:  # pragma: no cover - metrics must never break errors
            logger.warning("A provider's failure could not be counted (%s)", type(uncounted).__name__)
        return _error(
            request,
            status_code=status_code,
            code=code,
            message=exc.message,
            details={"provider": exc.provider, "retriable": exc.retriable},
            because=exc, kind=failures.kind_of_chat_failure(exc) or code,
        )

    @app.exception_handler(SecretsUnreadable)
    @app.exception_handler(SecretKeyMissing)
    async def _secret_key_handler(request: Request, exc: Exception):
        # Whoever runs the server has to set it right: the message says how.
        return _error(
            request,
            status_code=503,
            code="service_unavailable",
            message=str(exc),
            because=exc,
        )

    @app.exception_handler(Exception)
    async def _catch_all(request: Request, exc: Exception):
        # What it was and where it came from is in the log, under this request's id. Its text is
        # nowhere: it can quote paths, settings, and what this person or another one has written.
        logger.error(
            "unhandled exception path=%s request_id=%s\n%s",
            request.url.path, _request_id(request), where_it_failed(exc),
        )
        return _error(
            request,
            status_code=500,
            code="internal_error",
            message=UNEXPECTED,
            because=exc,
        )
