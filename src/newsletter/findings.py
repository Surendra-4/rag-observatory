"""
The findings, as the server knows them: ``findings.json`` beside this module.

The site's own code writes that file from its posts (``frontend/tests/unit/findings/mailData.test.ts``), so that a new
post makes a test red until the file is renewed. The server reads it once; it holds nothing that changes while it runs.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Mapping, NamedTuple, Optional, Tuple

from src.logging_setup import get_logger

logger = get_logger(__name__)

FILE = Path(__file__).with_name("findings.json")


class Finding(NamedTuple):
    slug: str
    title: str
    date: str
    #: The object as it stands in the file (the answer as ``verdict`` and ``rest``, and ``figure``), for the mail.
    as_written: Mapping[str, Any]


def load(path: Optional[Path] = None) -> Tuple[Finding, ...]:
    """The findings, the newest first. From ``path``, or the file beside this module."""
    return _read(path or FILE)


def get(slug: str) -> Optional[Finding]:
    return next((finding for finding in load() if finding.slug == slug), None)


@lru_cache(maxsize=None)
def _read(path: Path) -> Tuple[Finding, ...]:
    try:
        written = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        logger.warning("There is no list of findings (%s): none can be sent by mail.", path.name)
        return ()
    return tuple(Finding(one["slug"], one["title"], one["date"], one) for one in written)
