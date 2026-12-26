"""What is known of a file and of a passage beside the words themselves (metadata): the ``facts`` of a set of passages.

:func:`from_the_file` gives what comes with a file. A title, an author and a date are what the file says of itself, right
or wrong: Word and PDF files carry them, and with a pasted text they can be sent along. :func:`in_the_text` gives what a
passage names, found by a pattern and without a model.

Neither is given what cannot be known: a key that is missing means "not known".
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Mapping, Tuple

from src.characters import proper_text
from src.loaders.base import NAME_CHARS
from src.loaders.registry import (
    CSVLoader,
    DOCXLoader,
    ImageOCRLoader,
    JSONLoader,
    MarkdownLoader,
    PDFLoader,
    SQLiteLoader,
    TextLoader,
    XLSXLoader,
)

#: What a file can say of itself. A file can hold any length of text there, so it is cut to ``NAME_CHARS``.
SAID = ("title", "author", "date")
#: The most labels one file has, and how long one is, as ``Only.labels`` takes them.
LABELS, LABEL_CHARS = 20, 100

# The library notes the class of the loader with each passage; a pipeline goes by its short name.
_KINDS = {loader.__name__: loader.name for loader in (
    CSVLoader, DOCXLoader, ImageOCRLoader, JSONLoader, MarkdownLoader, PDFLoader, SQLiteLoader, TextLoader, XLSXLoader,
)}


def kind_of(metadata: Mapping[str, Any]) -> str:
    """The loader that read the file ("pdf", "docx", ...), given what the library has with any of its passages; "" for
    a text that was sent as text."""
    loader = metadata.get("loader")
    return _KINDS.get(loader, loader) if isinstance(loader, str) else ""


def said_by(metadata: Mapping[str, Any]) -> Dict[str, str]:
    """The title, the author and the date in what a loader read of a file (``LoadedDocument.metadata``). The date is
    the day it was last changed or, where only that is known, made."""
    said = {
        "title": metadata.get("title"), "author": metadata.get("author"),
        "date": metadata.get("date") or metadata.get("modified") or metadata.get("created"),
    }
    texts = {key: " ".join(proper_text(str(value).replace("\x00", "")).split())[:NAME_CHARS] for key, value in said.items() if value}
    if re.match(r"\d{4}-\d\d-\d\d[ T]\d", texts.get("date", "")):
        texts["date"] = texts["date"][:10]  # the time of the day says nothing about a file
    return {key: text for key, text in texts.items() if text}


def from_the_file(metadata: Mapping[str, Any], said: Mapping[str, Any] = {}) -> Dict[str, Any]:
    """The facts of a file: ``name``, ``title``, ``author``, ``date``, ``kind``, ``added_at`` and ``labels``.

    ``metadata`` is what the library has with any passage of the file, and ``said`` what the file said of itself, as it
    was kept with its text (``sources.py``); without it a title is known only if it was sent along with a text."""
    facts: Dict[str, Any] = {**said_by(metadata), **{key: said[key] for key in SAID if said.get(key)}}
    if metadata.get("document_name"):
        facts["name"] = metadata["document_name"]
    if kind_of(metadata):
        facts["kind"] = kind_of(metadata)
    if metadata.get("added_at") is not None:
        facts["added_at"] = metadata["added_at"]
    labels = _labels(metadata.get("labels"))
    if labels:
        facts["labels"] = labels
    return facts


def _labels(sent: Any) -> Tuple[str, ...]:
    """The labels that were sent along with a text, with commas between them: no list can be sent there."""
    if not isinstance(sent, str):
        return ()
    each = dict.fromkeys(" ".join(label.split())[:LABEL_CHARS] for label in sent.split(","))
    return tuple(label for label in each if label)[:LABELS]


# --------------------------------------------------------------------------- #
# In the text
# --------------------------------------------------------------------------- #

_FOUR_DIGITS = re.compile(r"(?<!\d)\d{4}(?!\d)")
# "14.07.", "14/07/", "14-07-" or "07/" before it, and "-07-14" after it.
_DAY_BEFORE = re.compile(r"(?:(?<!\d)\d{1,2}([./-])\s?\d{1,2}\1\s?|(?<![\d.,])(?:0[1-9]|1[0-2])[./])$")
_DAY_AFTER = re.compile(r"([./-])\d{1,2}\1\d{1,2}(?!\d)")
# A number with a point or a comma in it, and an amount of something.
_IN_A_NUMBER_BEFORE, _IN_A_NUMBER_AFTER = re.compile(r"\d[.,]$"), re.compile(r"[.,]\d")
_AMOUNT_BEFORE = re.compile(r"[$€£¥]\s?$")
_AMOUNT_AFTER = re.compile(r"\s?(?:[$€£¥%°]|(?:euros?|eur|usd|gbp|dollars?|pounds?|km|kg|mm|cm|m|g|mb|gb|kb|ms|kwh?|people|times)\b)", re.IGNORECASE)
# What stands in front of a year of the time before 1900, which is otherwise more often a number of something.
_WHEN_BEFORE = re.compile(
    r"(?:\b(?:in|since|from|until|till|by|of|around|year|anno|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?"
    r"|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|jahre?|seit|um|bis|von|en|depuis|desde)[,.]?\s|[(–—-]\s?)$",
    re.IGNORECASE,
)


def in_the_text(text: str) -> Dict[str, Any]:
    """The facts of a passage: the ``years`` that it names, from 1000 to 2099, each once and in their order.

    A year is a number of four digits that is not an amount ("2000 euros") and not a part of a longer number. It misses
    a year of two digits and one in words, takes "ISO 2022" for one, and a year before 1900 counts only with something
    in front that says "when"."""
    years: List[int] = []
    for found in _FOUR_DIGITS.finditer(text):
        year, before, after = int(found[0]), text[max(found.start() - 12, 0):found.start()], text[found.end():found.end() + 12]
        dated = _DAY_BEFORE.search(before) or _DAY_AFTER.match(after)
        amount = (
            _IN_A_NUMBER_BEFORE.search(before) or _IN_A_NUMBER_AFTER.match(after)
            or _AMOUNT_BEFORE.search(before) or _AMOUNT_AFTER.match(after)
        )
        if 1000 <= year < 2100 and (dated or not amount) and (year >= 1900 or dated or _WHEN_BEFORE.search(before)):
            years.append(year)
    return {"years": tuple(dict.fromkeys(years))} if years else {}
