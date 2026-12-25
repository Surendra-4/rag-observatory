"""
The rules for the metadata of a text.

Whoever adds a text may send metadata with it. It is stored with every passage of
the text and comes back with every list and search, so one value that cannot be
shown breaks all of them, for everyone who may read the text.
:func:`check_metadata` refuses such a value when it is sent.
:func:`readable_metadata` shows what is stored already as well as it can be:
earlier releases took any value.
"""

from __future__ import annotations

import json
import math
from typing import Any, Dict, Optional

from pydantic import TypeAdapter, ValidationError

from src.characters import proper_text

#: The most the metadata of one text may take as JSON. Without a limit, 1 MB of it on
#: a text of 100 passages took 100 MB to store and made a search answer with 42 MB.
METADATA_BYTES = 10_000
#: How much of a field's name an error quotes.
QUOTED_CHARS = 100
#: Which embedding model made the vector of a passage. The server notes it as it stores one, and shows it to nobody.
EMBEDDED_BY = "_embedded_by"
#: What it notes of a file from before there were notes, once it was found that the model of that time did not make it.
UNKNOWN_MODEL = "?"

# The fields that are read as text and as whole numbers. The rest is only shown.
# The owner is one so that an odd one never reads as null: that would share the file.
_TEXT = ("document_name", "source_path", "owner_id")
_WHOLE = ("page_number", "added_at")
_INTEGER = TypeAdapter(int)


class MetadataError(ValueError):
    """Metadata that cannot be taken. ``field`` says where it is, for the answer
    that ``src/api/errors.py`` makes of it."""

    def __init__(self, field: str, problem: str):
        super().__init__(f"{field} {problem}")
        self.field = field


def check_metadata(metadata: Dict[str, Any], where: str) -> None:
    """Raise :class:`MetadataError` for what could not be shown later, or not be
    stored. ``where`` is what the sender calls this metadata."""
    for key, value in metadata.items():
        problem = _problem(key, value)
        if problem:
            raise MetadataError(f"{where}.{proper_text(key)[:QUOTED_CHARS]}", problem)
    size = len(json.dumps(metadata, ensure_ascii=False).encode("utf-8"))
    if size > METADATA_BYTES:
        raise MetadataError(where, (
            f"takes {size:,} bytes as JSON. It is stored with every passage of the text, "
            f"so at most {METADATA_BYTES:,} are taken."
        ))


def _problem(key: str, value: Any) -> Optional[str]:
    if any(isinstance(text, str) and proper_text(text) != text for text in (key, value)):
        return "holds half of a character (a lone surrogate), which is not text."
    if value is None:
        return None
    if key in ("document_name", "source_path") and not isinstance(value, str):
        return "must be text or null."
    if key == "page_number" and _whole(value) is None:
        return "must be a whole number or null."
    if isinstance(value, (list, dict)):
        return "must be text, a number, true, false or null, not a list or an object."
    if isinstance(value, float) and not math.isfinite(value):
        return "must be a finite number."
    if isinstance(value, int) and not _fits(value):
        return "must be a number of at most 64 bits. Send a longer one as text."
    return None


def readable_metadata(metadata: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Stored metadata in the form its readers expect: text, a number, true, false
    or null in every field, and text or a whole number where one is shown. What is
    not shows as its JSON (a list, a number for a name) or, where only a number
    will do, as null."""
    read: Dict[str, Any] = {}
    for key, value in (metadata or {}).items():
        if key == EMBEDDED_BY:
            continue
        if key in _WHOLE:
            value = _whole(value)
        elif isinstance(value, (list, dict)) or (key in _TEXT and not isinstance(value, (str, type(None)))):
            value = json.dumps(value, ensure_ascii=False)
        if isinstance(value, str):
            value = proper_text(value)
        elif isinstance(value, float) and not math.isfinite(value):
            value = None
        read[proper_text(key)] = value
    return read


def _whole(value: Any) -> Optional[int]:
    """A whole number, also when it is written "12" or 12.0. ``None`` for anything else."""
    if value is None or isinstance(value, bool):
        return None
    try:
        number = _INTEGER.validate_python(value)
    except ValidationError:
        return None
    return number if _fits(number) else None


def _fits(number: int) -> bool:
    """Whether ``number`` has at most 64 bits. ChromaDB loses the passage a longer one comes with."""
    return -(2**63) <= number < 2**63
