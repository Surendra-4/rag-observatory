"""DOCX loader via ``python-docx``."""

from __future__ import annotations

import re
from dataclasses import replace
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Sequence, Tuple

from src.loaders.base import Allowance, BaseLoader, LoadedDocument, LoaderError
from src.loaders.office import OfficeFile
from src.logging_setup import get_logger

logger = get_logger(__name__)

#: The most columns a table can have, as Word has it. A cell can say that it spans a million.
MOST_COLUMNS = 63
#: How many headings are noted, and how many styles are gone through that are each based on the next. A file can hold
#: any number of the first, and have the second go round in a circle.
MOST_HEADINGS, MOST_BASED_ON = 20_000, 20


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
        shown: List[Any] = []  # the paragraphs with text in them, which are the first of the parts
        try:
            with OfficeFile(path) as file:
                doc = docx.Document(file)
            body = doc.element.body
            for paragraph in body.p_lst:
                text = _text_of(paragraph)
                allowance.take(len(text))
                if text.strip():
                    parts.append(text)
                    shown.append(paragraph)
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
        page = self._page(path, "\n".join(parts))
        return self._document(path, [replace(page, headings=_headings(doc, shown, parts))], **metadata)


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


def _headings(doc: Any, shown: Sequence[Any], texts: Sequence[str]) -> List[List[int]]:
    """Which of the paragraphs are headings, as :class:`LoadedPage` has them. Their texts are the first of ``texts``. None
    where the file cannot be made out: its text is read all the same."""
    try:
        from docx.oxml.ns import qn

        # One search for all: looking into each of a quarter of a million paragraphs takes seconds.
        styled = {id(paragraph): paragraph for paragraph in doc.element.body.xpath("./w:p[w:pPr[w:pStyle or w:outlineLvl]]")}
        levels = _levels(doc.styles.element) if styled else {}
        found: List[List[int]] = []
        at = 0
        for paragraph, text in zip(shown if styled else (), texts):
            if id(paragraph) in styled:
                how = paragraph.find(qn("w:pPr"))
                style = how.find(qn("w:pStyle"))
                level = _outline(how) or (0 if style is None else levels.get(style.get(qn("w:val")), 0))
                if 1 <= level <= 9 and len(found) < MOST_HEADINGS:
                    found.append([at, at + len(text), level])
            at += len(text) + 1  # and the line break behind it
        return found
    except Exception as exc:
        logger.debug("Could not read the headings of a docx (%s)", type(exc).__name__)
        return []


def _outline(how: Any) -> Optional[int]:
    """The level that a paragraph, or a style, gives itself: 1 to 9, or 10 for "this is no heading"."""
    from docx.oxml.ns import qn

    said = how.find(qn("w:outlineLvl"))
    return None if said is None else int(said.get(qn("w:val"))) + 1


def _levels(styles: Any) -> Dict[str, int]:
    """The level of the headings in each style that is one, by the id of the style. Its id is in the language of
    whoever wrote the file; its name, for those that Word brings along, is always the English one."""
    from docx.oxml.ns import qn

    own: Dict[str, Optional[int]] = {}
    based_on: Dict[str, str] = {}
    for style in styles.iterchildren(qn("w:style")):
        name, how, base = (style.find(qn(f"w:{part}")) for part in ("name", "pPr", "basedOn"))
        called = "" if name is None else str(name.get(qn("w:val"))).lower()
        numbered = re.fullmatch(r"heading ([1-9])", called)
        level = None if how is None else _outline(how)
        style_id = style.get(qn("w:styleId"))
        own[style_id] = level or (int(numbered[1]) if numbered else 1 if called == "title" else None)
        if base is not None:
            based_on[style_id] = base.get(qn("w:val"))
    levels: Dict[str, int] = {}
    for style_id in own:
        at = style_id
        for _ in range(MOST_BASED_ON):
            if own.get(at) is not None:
                break
            at = based_on.get(at, "")
        levels[style_id] = own.get(at) or 0
    return levels
