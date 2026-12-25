"""DOCX loader via ``python-docx``."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Iterator, List, Tuple

from src.loaders.base import Allowance, BaseLoader, LoadedDocument, LoaderError
from src.loaders.office import OfficeFile
from src.logging_setup import get_logger

logger = get_logger(__name__)

#: The most columns a table can have, as Word has it. A cell can say that it spans a million.
MOST_COLUMNS = 63


class DOCXLoader(BaseLoader):
    """One page: all paragraphs, then all tables (.docx has no page boundaries)."""

    name = "docx"
    extensions = (".docx",)
    mime_types = ("application/vnd.openxmlformats-officedocument.wordprocessingml.document",)
    apart = True
    needs = ("docx",)

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        import docx

        parts: List[str] = []
        try:
            with OfficeFile(path) as file:
                doc = docx.Document(file)
            body = doc.element.body
            for paragraph in body.p_lst:
                text = _text_of(paragraph)
                allowance.take(len(text))
                if text.strip():
                    parts.append(text)
            for table in body.tbl_lst:
                parts.extend(allowance.row(cells) for cells in _rows(table, allowance) if any(cells))
        except LoaderError:
            raise
        except Exception as exc:
            raise LoaderError(f"Could not read docx {path}: {exc}") from exc

        metadata = {}
        try:
            for attr in ("author", "title", "subject", "created", "modified"):
                if getattr(doc.core_properties, attr, None):
                    metadata[attr] = str(getattr(doc.core_properties, attr))
        except Exception as exc:  # pragma: no cover - malformed properties must not sink the text
            # Never the path: an uploaded file keeps its owner's name for it.
            logger.debug("Could not read the properties of a docx (%s)", type(exc).__name__)
        return self._document(path, [self._page(path, "\n".join(parts))], **metadata)


def _text_of(paragraph: Any) -> str:
    """``Paragraph.text``, in a tenth of the time: that one searches the paragraph with
    XPath, four times over, which took half a minute for 60 KB of short paragraphs."""
    from docx.oxml.ns import qn

    run, link = qn("w:r"), qn("w:hyperlink")
    shown = {qn(f"w:{name}") for name in ("br", "cr", "noBreakHyphen", "ptab", "t", "tab")}
    pieces: List[str] = []
    for child in paragraph:
        for part in (child,) if child.tag == run else child.iterchildren(run) if child.tag == link else ():
            pieces.extend(str(element) for element in part if element.tag in shown)
    return "".join(pieces)


def _rows(table: Any, allowance: Allowance) -> Iterator[List[str]]:
    """What each row of a table holds, column by column: a cell that spans columns or rows is in each of them.

    As ``row.cells`` gives it, but that one makes as many cells as a cell says it
    spans, and looks through all the rows above for one that is merged downwards.
    """
    above: Dict[int, Tuple[str, int]] = {}
    for row in table.tr_lst:
        cells: List[str] = []
        here: Dict[int, Tuple[str, int]] = {}
        column = row.grid_before
        for cell in row.tc_lst:
            span = min(max(cell.grid_span, 0), MOST_COLUMNS)
            if cell.vMerge == "continue":
                text, wide = above.get(column, ("", span))
            else:
                text, wide = "\n".join(map(_text_of, cell.p_lst)).strip(), span
            allowance.take()
            here[column] = (text, wide)
            cells.extend([text] * wide)
            column += span
        above = here
        yield cells
