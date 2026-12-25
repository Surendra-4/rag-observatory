"""PDF loader — one page per PDF page, via ``pypdf``."""

from __future__ import annotations

from contextlib import nullcontext
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from src.loaders.base import (
    TOO_MUCH_WORK,
    Allowance,
    BaseLoader,
    LoadedDocument,
    LoadedPage,
    LoaderError,
    unread_pages,
)
from src.logging_setup import get_logger

logger = get_logger(__name__)

#: How many drawing orders the pages may hold: so many, and so many more for each byte of the
#: file. A dense page has some thousands, and pypdf takes a second for twenty thousand. A
#: million of them pack into 20 KB.
ORDERS, ORDERS_PER_BYTE = 50_000, 2
#: How many things pypdf may find in one drawing: an order comes with what it is to draw.
THINGS_PER_ORDER = 4


class PDFLoader(BaseLoader):
    """Extracts embedded text only; scanned (image-only) pages come out empty."""

    name = "pdf"
    extensions = (".pdf",)
    mime_types = ("application/pdf",)
    apart = True
    needs = ("pypdf",)

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        import pypdf

        orders = ORDERS + ORDERS_PER_BYTE * path.stat().st_size
        limits: Any = nullcontext()
        if hasattr(pypdf, "apply_configuration"):  # from version 7 it counts too, and before it begins
            usual = pypdf.get_configuration().stream_parsing_work_maximum_count
            limits = pypdf.apply_configuration(stream_parsing_work_maximum_count=min(usual, THINGS_PER_ORDER * orders))
        with limits:
            try:
                reader = pypdf.PdfReader(str(path))
            except Exception as exc:
                raise LoaderError(f"Could not open PDF {path}: {exc}") from exc
            return self._pages_of(reader, path, allowance, orders)

    def _pages_of(self, reader: Any, path: Path, allowance: Allowance, orders: int) -> LoadedDocument:
        metadata = {}
        try:
            info: Any = reader.metadata or {}
            for key in ("/Title", "/Author", "/Subject", "/Creator", "/Producer"):
                if info.get(key):
                    metadata[key.lstrip("/").lower()] = str(info[key])
        except Exception as exc:  # pragma: no cover - some PDFs trip metadata
            # Never the path: an uploaded file keeps its owner's name for it.
            logger.debug("Could not read PDF metadata (%s)", type(exc).__name__)

        def count(*_: Any) -> None:
            nonlocal orders
            orders -= 1
            if orders < 0:
                raise LoaderError(TOO_MUCH_WORK)
            if orders % 1000 == 0:
                allowance.take()

        # The list of pages can name one page any number of times: 10,000 of them fit into 1 KB.
        texts: Dict[Tuple[int, int], Optional[str]] = {}
        pages: List[LoadedPage] = []
        unread: List[int] = []
        for number, page in enumerate(reader.pages, start=1):
            place = page.indirect_reference
            known = (place.idnum, place.generation) if place is not None else (0, -number)
            if known not in texts:
                try:
                    texts[known] = page.extract_text(visitor_operand_before=count) or ""
                except (LoaderError, MemoryError):
                    raise
                except Exception as exc:
                    logger.warning("Failed to extract page %d of a PDF (%s)", number, type(exc).__name__)
                    texts[known] = None
            text = texts[known]
            if text is None:
                unread.append(number)
            allowance.take(len(text or ""))
            pages.append(self._page(path, text or "", number))
        return self._document(path, pages, unread_pages(unread, len(pages)), page_count=len(pages), **metadata)
