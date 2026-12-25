"""XLSX loader — one page per sheet."""

from __future__ import annotations

import warnings
from pathlib import Path
from typing import Any, Dict, Iterator, List

from src.loaders.base import TOO_MUCH_WORK, Allowance, BaseLoader, LoadedDocument, LoadedPage, LoaderError
from src.loaders.office import OfficeFile

#: The most columns a sheet can have, as Excel has it.
MOST_COLUMNS = 16_384
#: A sheet says how wide it is, and its rows are filled up to that with empty cells. One that says it is
#: wider than this only had whole rows coloured, so its rows end where they end. And of a row that is itself
#: wider only the cells that hold something are kept: one cell far to the right would make 50 KB of blanks.
WIDE = 1_000


class XLSXLoader(BaseLoader):
    name = "xlsx"
    extensions = (".xlsx", ".xlsm")
    mime_types = ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",)
    apart = True
    needs = ("openpyxl",)

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        from openpyxl import load_workbook

        # They quote what is in a cell, and a warning goes to the server's log.
        warnings.filterwarnings("ignore", module=r"openpyxl\.")
        pages: List[LoadedPage] = []
        total_rows = 0
        lines_of: Dict[str, List[str]] = {}  # by the part of the file: two sheets can name the same one
        try:
            with OfficeFile(path) as file:
                wb = load_workbook(filename=file, read_only=True, data_only=True, keep_links=False)
                for number, sheet in enumerate(wb.worksheets, start=1):
                    part = sheet._worksheet_path  # type: ignore[attr-defined]
                    if part not in lines_of:
                        lines_of[part] = [allowance.row(row) for row in _rows(sheet, allowance)]
                    else:
                        allowance.take(sum(map(len, lines_of[part])))
                    lines = lines_of[part]
                    total_rows += len(lines)
                    pages.append(self._page(path, "\n".join(lines), number, sheet_name=sheet.title, row_count=len(lines)))
                wb.close()
        except LoaderError:
            raise
        except Exception as exc:
            raise LoaderError(f"Could not read xlsx {path}: {exc}") from exc
        return self._document(path, pages, sheet_count=len(pages), total_rows=total_rows)


def _rows(sheet: Any, allowance: Allowance) -> Iterator[List[Any]]:
    """The rows of a sheet that have something in them, as ``iter_rows`` gives them.

    That one also makes every row that is missing: a sheet whose second row says it is
    number 1,000,000,000,000,000 kept it busy for good.
    """
    from openpyxl.worksheet._reader import CELL_TAG, ROW_TAG, WorkSheetParser
    from openpyxl.xml.functions import iterparse

    book, wide, last = sheet.parent, sheet.max_column, sheet.max_row
    if wide is not None and wide > WIDE:
        wide = None
    with sheet._get_source() as source:
        parser = WorkSheetParser(
            source, sheet._shared_strings, data_only=True, epoch=book.epoch,
            date_formats=book._date_formats, timedelta_formats=book._timedelta_formats,
        )
        cells, following = 0, 1
        for _, element in iterparse(source):
            if element.tag == CELL_TAG:
                cells += 1
                if cells > MOST_COLUMNS:
                    raise LoaderError(TOO_MUCH_WORK)
            elif element.tag == ROW_TAG:
                allowance.take()
                number, found = parser.parse_row(element)
                element.clear()
                parser.row_dimensions.clear()
                cells = 0
                if last is not None and number > last:
                    return
                if number < following:  # out of its place
                    continue
                following = number + 1
                width = wide or max((cell["column"] for cell in found), default=0)
                held = {cell["column"]: cell["value"] for cell in found if cell["column"] <= width}
                # Totally-empty rows bloat text without value.
                if any(value not in (None, "") for value in held.values()):
                    yield [held.get(column) for column in (range(1, width + 1) if width <= WIDE else sorted(held))]
