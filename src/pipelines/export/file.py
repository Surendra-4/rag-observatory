"""
A pipeline as a file, ``name.pipeline.json``: whole, so that it says the same when a default changes later.

:func:`read` takes back what :func:`written` wrote. A file can come from anybody, so it is read with the schema of a pipeline
(``src/pipelines/spec.py``) and refused, with a sentence for the person who opened it, for anything that does not fit.
"""

from __future__ import annotations

import json
import re
import unicodedata
from typing import Any, Literal, NoReturn, Tuple

from pydantic import ValidationError

from src.pipelines.contracts import Refused
from src.pipelines.spec import VERSION, Pipeline, upgrade

FORMAT: Literal["rag-observatory/pipeline"] = "rag-observatory/pipeline"
#: More characters than the longest pipeline there can be, with every letter in it written as an escape.
MOST = 1_000_000
NAME_CHARS = 100


def written(name: str, pipeline: Pipeline) -> str:
    body = {"format": FORMAT, "version": VERSION, "name": name, "pipeline": pipeline.model_dump(mode="json")}
    return json.dumps(body, ensure_ascii=False, indent=2) + "\n"


def read(text: str) -> Tuple[str, Pipeline]:
    """The name and the pipeline in a file, or :class:`Refused` with the reason."""
    if len(text) > MOST:
        _refuse("This file is too large to be a pipeline.", "too_large")
    try:
        body = json.loads(text.removeprefix("\ufeff"), parse_constant=_no_number)
    except (ValueError, RecursionError):
        _refuse("This file is not a pipeline: it cannot be read as JSON.", "not_json")
    if not isinstance(body, dict) or body.get("format") != FORMAT:
        _refuse("This file is not a pipeline of the RAG Observatory.", "not_a_pipeline")
    version, name = body.get("version"), body.get("name")
    if type(version) is not int or version < 1:
        _refuse("This file does not say which version of a pipeline it holds.", "no_version")
    if version > VERSION:
        _refuse("This file was made by a later version of the site, which this one cannot read.", "later_version")
    unknown = sorted(set(body) - {"format", "version", "name", "pipeline"})
    if unknown:
        _refuse(f"This file has something in it that no pipeline has: {_shown(unknown[0])}.", "unknown_field")
    if not isinstance(name, str) or not name.strip() or len(name) > NAME_CHARS:
        _refuse(f"The pipeline in this file has no name, or one of more than {NAME_CHARS} characters.", "no_name")
    if not isinstance(body.get("pipeline"), dict):
        _refuse("This file holds no pipeline.", "no_pipeline")
    try:
        return name.strip(), upgrade(body["pipeline"])
    except (ValidationError, RecursionError) as exc:
        _refuse(_what_is_wrong(exc), "does_not_fit")


def file_name(name: str, ending: str) -> str:
    """The name of a file for a pipeline: letters and digits of its own name, as every system takes them."""
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    short = re.sub(r"[^a-z0-9]+", "-", plain).strip("-")[:60].strip("-")
    return f"{short or 'pipeline'}{ending}"


def _no_number(name: str) -> NoReturn:
    raise ValueError(name)


def _refuse(message: str, code: str) -> NoReturn:
    raise Refused(message, code=code)


def _what_is_wrong(exc: Exception) -> str:
    """The first thing that does not fit, by the path of its setting. What the file has there is not repeated."""
    if not isinstance(exc, ValidationError):
        return "The pipeline in this file cannot be read."
    first = exc.errors(include_url=False, include_input=False, include_context=False)[0]
    path = _shown(".".join(str(part) for part in first["loc"]))
    if first["type"] == "extra_forbidden":
        return f"This file has a setting that no pipeline has: {path}."
    return f"This file has a value that cannot be chosen: {path}."


def _shown(name: Any) -> str:
    """Of a name that came with the file, as much as fits in a sentence."""
    return "".join(c if c.isprintable() else " " for c in str(name))[:80]
