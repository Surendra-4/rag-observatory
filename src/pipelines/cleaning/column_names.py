"""
The name of its column goes before each value of a table: "ann | 34" under "name | age" becomes "name: ann | age: 34". A
row can then be understood without the first line of the table, which is mostly in another passage.

A table is found in the text, where the loaders put a bar between two values (CSV, Excel, Word, SQLite) and Markdown puts
one around each. Its first row has to look like names: each a text of its own, none of them a number. A table without such a
row stays as it is, and so does a row with another number of values, as one has that holds a line break or a bar.

What it cannot see: two tables in a Word file that follow each other with nothing in between and have as many columns are
taken for one.
"""

from __future__ import annotations

import re
from typing import List, NamedTuple, Optional, Sequence, Tuple

from src.pipelines.contracts import Edit
from src.pipelines.spec import Cleaning

_LINE = re.compile(r"[^\n]+")
_BAR = re.compile(r"(?<!\\)\|")
_RULE = re.compile(r"\s*:?-+:?\s*")  # what Markdown has between the names and the rows
_NUMBERS_ALONE = re.compile(r"[\W\d_]+")
# How SQLite's loader writes the columns of a table, each with its type, which can take several words.
_COLUMNS = "COLUMNS: "
_TYPE_GOES_ON = frozenset({"UNSIGNED", "BIG", "LONG", "DOUBLE", "NATIVE", "VARYING", "CHARACTER"})
#: A name longer than this is a sentence and no name.
NAME_CHARS = 60
#: In so many lines behind the names there has to be a row with as many values.
LOOKED_AT = 5


class _Value(NamedTuple):
    start: int
    text: str


class _Table(NamedTuple):
    names: Tuple[str, ...]
    fills_the_page: bool  # then no empty line ends it


def clean(pages: Sequence[str], cleaning: Cleaning) -> List[List[Edit]]:
    return [_of_a_page(page) for page in pages]


def _of_a_page(text: str) -> List[Edit]:
    edits: List[Edit] = []
    table: Optional[_Table] = None
    lines = [line for line in _LINE.finditer(text) if line[0].strip()]
    for n, line in enumerate(lines):
        before = lines[n - 1] if n else None
        blank_before = before is not None and text.count("\n", before.end(), line.start()) > 1
        if table is not None and blank_before and not table.fills_the_page:
            table = None
        if before is not None and before[0].startswith("TABLE ") and line[0].startswith(_COLUMNS):
            table = _Table(_named_by_sqlite(line[0]), True)
            continue
        values = _values_of(line[0], line.start())
        if len(values) < 2 or all(_RULE.fullmatch(value.text) for value in values):
            continue
        if table is not None and len(values) == len(table.names):
            if tuple(value.text for value in values) == table.names:
                continue  # the first row once more
            edits += [
                Edit(value.start, value.start, f"{name}: ") for name, value in zip(table.names, values) if name and value.text
            ]
        elif _look_like_names(values) and any(len(_values_of(row[0], 0)) == len(values) for row in lines[n + 1:n + 1 + LOOKED_AT]):
            table = _Table(tuple(value.text for value in values), before is None)
    return edits


def _values_of(line: str, start: int) -> List[_Value]:
    """The values of a row and where each begins. One for a line that is none."""
    # A table of the loaders whose first value is empty begins with the bar too, and with a space before it.
    if line.lstrip().startswith("|") and not (line.startswith(" | ") and not line.rstrip().endswith("|")):
        bars = [found.start() for found in _BAR.finditer(line)]
        if line[bars[-1] + 1:].strip():  # the last bar can be left out
            bars.append(len(line))
        pieces = [(before + 1, line[before + 1:after]) for before, after in zip(bars, bars[1:])]
    else:
        pieces, at = [], 0
        for piece in line.split(" | "):
            pieces.append((at, piece))
            at += len(piece) + 3
    return [_Value(start + at + len(piece) - len(piece.lstrip()), piece.strip()) for at, piece in pieces]


def _look_like_names(values: Sequence[_Value]) -> bool:
    names = [value.text for value in values if value.text]
    return (
        2 * len(names) > len(values) and len(set(names)) == len(names)
        and all(len(name) <= NAME_CHARS and not _NUMBERS_ALONE.fullmatch(name) for name in names)
    )


def _named_by_sqlite(line: str) -> Tuple[str, ...]:
    names = []
    for column in line[len(_COLUMNS):].split(", "):
        words = column.split(" ")
        del words[-1]
        while len(words) > 1 and words[-1].upper() in _TYPE_GOES_ON:
            del words[-1]
        names.append(" ".join(words))
    return tuple(names)
