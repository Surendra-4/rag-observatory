"""XLSX loader — one page per sheet."""

from __future__ import annotations

from pathlib import Path
from typing import List

from src.loaders.base import BaseLoader, LoadedDocument, LoadedPage, LoaderError, format_row


class XLSXLoader(BaseLoader):
    name = "xlsx"
    extensions = (".xlsx", ".xlsm")
    mime_types = ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",)

    def load(self, path: Path) -> LoadedDocument:
        from openpyxl import load_workbook

        path = self._resolve(path)
        try:
            wb = load_workbook(filename=str(path), read_only=True, data_only=True)
        except Exception as exc:
            raise LoaderError(f"Could not open xlsx {path}: {exc}") from exc

        pages: List[LoadedPage] = []
        total_rows = 0
        for number, sheet in enumerate(wb.sheetnames, start=1):
            # Totally-empty rows bloat text without value.
            lines = [
                format_row(row) for row in wb[sheet].iter_rows(values_only=True)
                if any(v not in (None, "") for v in row)
            ]
            total_rows += len(lines)
            pages.append(self._page(path, "\n".join(lines), number, sheet_name=sheet, row_count=len(lines)))
        wb.close()
        return self._document(path, pages, sheet_count=len(pages), total_rows=total_rows)
