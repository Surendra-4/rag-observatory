"""CSV loader — flattens rows into one text page."""

from __future__ import annotations

import csv
from io import StringIO
from pathlib import Path
from typing import Type, Union

from src.loaders.base import BaseLoader, LoadedDocument, LoaderError, format_row


class CSVLoader(BaseLoader):
    name = "csv"
    extensions = (".csv", ".tsv")
    mime_types = ("text/csv",)

    def load(self, path: Path) -> LoadedDocument:
        path = self._resolve(path)
        raw = self._read_text(path)

        dialect: Union[csv.Dialect, Type[csv.Dialect]]
        try:
            dialect = csv.Sniffer().sniff(raw[:4096])
        except csv.Error:
            dialect = csv.excel
        try:
            rows = list(csv.reader(StringIO(raw), dialect))
        except csv.Error as exc:
            raise LoaderError(f"Malformed CSV in {path}: {exc}") from exc

        lines = [format_row(row) for row in rows if row]
        counts = {"row_count": len(lines), "column_count": len(rows[0]) if rows else 0}
        return self._document(path, [self._page(path, "\n".join(lines), **counts)], **counts)
