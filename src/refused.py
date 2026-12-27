"""
The one kind of error for something that is not done, for the person who asked.

It stands here by itself, importing nothing of the project, so that code at any depth can raise it: a chat provider as
well as a stage of a pipeline (``src/pipelines/contracts.py``, which gives it under its old name too).
"""

from __future__ import annotations

from typing import Any, Mapping, Optional


class Refused(Exception):
    """Why something is not done, for the person who asked: ``code`` is for a program to go by, the message is a
    sentence. Raised anywhere below a route, it is answered in the site's own form of error (``src/api/app.py``)."""

    def __init__(self, message: str, *, code: str, status: int = 422, details: Optional[Mapping[str, Any]] = None):
        super().__init__(message)
        self.message, self.code, self.status = message, code, status
        self.details = dict(details) if details else None
