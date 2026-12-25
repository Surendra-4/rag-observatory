"""
Structured logging for the RAG Observatory.

Implements two formatters using only the stdlib (no extra runtime deps):

- ``text``: human-readable, optionally ANSI-colored
- ``json``: line-delimited JSON suitable for log aggregation

Public API:

- :func:`get_logger` — return a module-scoped logger
- :func:`configure_logging` — initialize the root logger explicitly
- :func:`configure_from_settings` — initialize from a ``Settings`` instance
- :func:`where_it_failed` — an error for the log, without its text: its kind and place
- :func:`why_not` — the same in one line: its kind, and what it means where that is known

The text of an error can quote anything: a question, a passage, an address, a row of the
database with the hash of a password in it. So once logging is configured no record holds
one. It says what kind of error it was and where in the code it came from.
"""

from __future__ import annotations

import json
import logging
import logging.handlers
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, List, Optional

# Internal flag so configuration is idempotent unless explicitly forced.
_CONFIGURED: bool = False

# Attributes that ``LogRecord`` always carries — anything else is a custom
# ``extra=`` payload and should be surfaced in the JSON output.
_RESERVED_LOG_ATTRS = frozenset(
    {
        "name", "msg", "args", "levelname", "levelno", "pathname", "filename",
        "module", "exc_info", "exc_text", "stack_info", "lineno", "funcName",
        "created", "msecs", "relativeCreated", "thread", "threadName",
        "processName", "process", "message", "taskName",
    }
)


def where_it_failed(exc: BaseException) -> str:
    """The traceback of ``exc``, and of what led to it, with the kind of each error and not its text."""
    chain: List[BaseException] = []
    now: Optional[BaseException] = exc
    while now is not None and now not in chain:
        chain.append(now)
        now = now.__cause__ or (None if now.__suppress_context__ else now.__context__)
    return "\nwhich led to\n".join(
        f"{''.join(traceback.format_tb(error.__traceback__))}{type(error).__module__}.{type(error).__qualname__}"
        for error in reversed(chain)
    )


# What is said of a database, a disk or an address that cannot be used, and what that means.
_TROUBLE = {
    "password authentication failed": "it refuses the user or the password",
    "could not translate host name": "there is no server of that name",
    "connection refused": "nothing answers at its address",
    "timeout": "it did not answer in time",
    "timed out": "it did not answer in time",
    "ssl": "no encrypted connection to it could be made",
    "does not exist": "something it was asked for does not exist",
    "permission denied": "the user may not do that",
    "unable to open database file": "its file cannot be opened",
    "no space left": "its disk is full",
    "disk is full": "its disk is full",
    "disk i/o error": "its disk fails",
}


def why_not(exc: Exception) -> str:
    """What went wrong with a database, a file or a library, for the log: in our words, as theirs
    can hold an address, a user, the row a database would not take, or what is in a file."""
    # The second is what the system says of a file, without its path.
    said = str(getattr(exc, "orig", None) or getattr(exc, "strerror", None) or exc).lower()
    kind = type(exc).__name__
    return next((f"{meaning} ({kind})" for words, meaning in _TROUBLE.items() if words in said), kind)


def _record(*args: Any, **kwargs: Any) -> logging.LogRecord:
    """A log record whose error is written down already, without its text. Every formatter uses
    what it finds there: ours, the web server's and those of other libraries."""
    record = logging.LogRecord(*args, **kwargs)
    if record.exc_info and record.exc_info[1] is not None:
        record.exc_text = where_it_failed(record.exc_info[1])
    return record


class JsonFormatter(logging.Formatter):
    """Line-delimited JSON formatter."""

    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "ts": datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        if record.exc_info and record.exc_info[1] is not None:
            payload["exc_info"] = record.exc_text or where_it_failed(record.exc_info[1])

        for key, value in record.__dict__.items():
            if key in _RESERVED_LOG_ATTRS or key.startswith("_"):
                continue
            try:
                json.dumps(value)
                payload[key] = value
            except TypeError:
                payload[key] = repr(value)

        return json.dumps(payload, ensure_ascii=False)


class TextFormatter(logging.Formatter):
    """Human-readable formatter with optional ANSI color."""

    DEFAULT_FMT = "%(asctime)s %(levelname)-7s %(name)s: %(message)s"
    DEFAULT_DATEFMT = "%Y-%m-%dT%H:%M:%S"

    LEVEL_COLORS = {
        "DEBUG": "\033[36m",
        "INFO": "\033[32m",
        "WARNING": "\033[33m",
        "ERROR": "\033[31m",
        "CRITICAL": "\033[35m",
    }
    RESET = "\033[0m"

    def __init__(self, use_color: bool = True):
        super().__init__(self.DEFAULT_FMT, self.DEFAULT_DATEFMT)
        # Only emit color if a TTY is attached, regardless of preference.
        self.use_color = bool(use_color) and sys.stderr.isatty()

    def format(self, record: logging.LogRecord) -> str:
        formatted = super().format(record)
        if not self.use_color:
            return formatted
        color = self.LEVEL_COLORS.get(record.levelname)
        return f"{color}{formatted}{self.RESET}" if color else formatted


def configure_logging(
    level: str = "INFO",
    fmt: str = "text",
    file: Optional[Path] = None,
    use_color: bool = True,
    force: bool = False,
) -> None:
    """
    Configure the root logger.

    Idempotent: subsequent calls are a no-op unless ``force=True``. We do
    NOT short-circuit on ``root.handlers`` alone because frameworks (pytest,
    uvicorn, jupyter) attach their own capture handlers — we still want our
    formatter active alongside them, since adding a handler is harmless and
    side-by-side capture is the conventional pattern.
    """
    global _CONFIGURED

    logging.setLogRecordFactory(_record)
    root = logging.getLogger()

    if force:
        for handler in list(root.handlers):
            root.removeHandler(handler)
    elif _CONFIGURED:
        return

    root.setLevel(level.upper())

    formatter: logging.Formatter = (
        JsonFormatter() if fmt == "json" else TextFormatter(use_color=use_color)
    )

    stream_handler = logging.StreamHandler(stream=sys.stderr)
    stream_handler.setFormatter(formatter)
    root.addHandler(stream_handler)

    if file is not None:
        file_path = Path(file)
        file_path.parent.mkdir(parents=True, exist_ok=True)
        file_handler = logging.handlers.RotatingFileHandler(
            file_path,
            maxBytes=10_000_000,
            backupCount=3,
            encoding="utf-8",
        )
        file_handler.setFormatter(formatter)
        root.addHandler(file_handler)

    quiet_noisy_loggers()
    _CONFIGURED = True


# Third-party loggers that emit high-volume INFO chatter unrelated to this
# application's behavior, or quote what people have sent. We raise their threshold
# so genuine problems still surface, but startup/operation stays readable.
_NOISY_LOGGERS = {
    "httpx": logging.WARNING,                 # one INFO line per HF Hub HEAD request
    "httpcore": logging.WARNING,
    "jax._src.xla_bridge": logging.ERROR,     # "Unable to initialize backend 'tpu'" probe
    "jax": logging.WARNING,
    "chromadb.telemetry": logging.CRITICAL,   # posthog version-mismatch ERROR spam
    "chromadb.telemetry.product.posthog": logging.CRITICAL,
    "sentence_transformers": logging.WARNING,
    "urllib3": logging.WARNING,
    # They quote what is in the file they read.
    "pypdf": logging.CRITICAL + 1,
    "PIL": logging.WARNING,
    "python_multipart": logging.WARNING,
    # One line per request with the caller's address and all of the URL, the code of a Google or GitHub
    # sign-in included. The server writes a line of its own, without either (src/api/middleware.py).
    "uvicorn.access": logging.WARNING,
}


def quiet_noisy_loggers() -> None:
    """Raise the level of known-chatty third-party loggers (idempotent)."""
    for name, lvl in _NOISY_LOGGERS.items():
        logging.getLogger(name).setLevel(lvl)


def configure_from_settings(settings) -> None:
    """Initialize the root logger from a ``Settings`` instance."""
    cfg = getattr(settings, "logging", None)
    if cfg is None:
        configure_logging()
        return
    configure_logging(
        level=cfg.level,
        fmt=cfg.format,
        file=cfg.file,
        use_color=cfg.use_color,
    )


def get_logger(name: str) -> logging.Logger:
    """Return a logger that respects the current root configuration."""
    return logging.getLogger(name)
