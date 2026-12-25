"""CSV loader — flattens rows into one text page."""

from __future__ import annotations

import csv
from collections import Counter
from io import StringIO
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from src.loaders.base import Allowance, BaseLoader, LoadedDocument, LoaderError

#: What can stand between two columns. Of two that fit as well, the first is taken.
SEPARATORS = (",", "\t", ";", "|")
#: How much of a file is looked at to find out which it is.
SAMPLE_CHARS, SAMPLE_ROWS = 65_536, 200


class CSVLoader(BaseLoader):
    name = "csv"
    extensions = (".csv", ".tsv")
    mime_types = ("text/csv",)
    apart = True

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        raw = self._read_text(path)
        first: Optional[int] = None
        lines = []
        try:
            for row in csv.reader(StringIO(raw), **how_it_is_written(raw)):
                first = len(row) if first is None else first
                if row:
                    lines.append(allowance.row(row))
        except csv.Error as exc:
            raise LoaderError(f"Malformed CSV in {path}: {exc}") from exc

        counts = {"row_count": len(lines), "column_count": first or 0}
        return self._document(path, [self._page(path, "\n".join(lines), **counts)], None, **counts)


def how_it_is_written(raw: str) -> Dict[str, Any]:
    """What separates the columns of ``raw`` and what its texts are quoted with, for ``csv.reader``.

    By reading its first rows with each separator in turn and seeing which gives rows
    of one length, so it takes as long as the sample is. ``csv.Sniffer``, which does this
    in the standard library, takes the fourth power of it: 241 bytes took 14 seconds.
    """
    sample = raw[:SAMPLE_CHARS]
    if len(raw) > SAMPLE_CHARS and "\n" in sample:
        sample = sample[:sample.rindex("\n")]  # not the row that was cut off
    best: Tuple[float, str] = (0.0, SEPARATORS[0])  # no telling: commas then, and no text is lost if it is not
    for separator in SEPARATORS:
        if separator in sample:
            share = _of_one_length(sample, separator)
            if share > best[0]:
                best = (share, separator)
    separator = best[1]
    # A blank after the separator is no part of a quoted text, and the ends of a value are stripped anyway.
    return {"delimiter": separator, "quotechar": _quote(sample, separator), "skipinitialspace": True}


def _of_one_length(sample: str, separator: str) -> float:
    """The share of rows that have as many columns as most do; 0 where that is one column."""
    columns: Counter = Counter()
    try:
        for row in csv.reader(StringIO(sample), delimiter=separator, skipinitialspace=True):
            if row:
                columns[len(row)] += 1
            if columns.total() >= SAMPLE_ROWS:
                break
    except csv.Error:
        return 0.0
    if not columns:
        return 0.0
    most, rows = columns.most_common(1)[0]
    return rows / columns.total() if most > 1 else 0.0


def _quote(sample: str, separator: str) -> str:
    """A single quote mark where values are written 'like this' and none "like this"."""
    if '"' in sample or "'" not in sample:
        return '"'
    values = [value.strip() for line in sample.splitlines() for value in line.split(separator)]
    opened = sum(value.startswith("'") for value in values)
    return "'" if opened and opened == sum(value.endswith("'") for value in values) else '"'
