"""PDF loader — one page per PDF page, via ``pypdf``."""

from __future__ import annotations

from pathlib import Path
from typing import Any, List

from src.loaders.base import BaseLoader, LoadedDocument, LoadedPage, LoaderError
from src.logging_setup import get_logger

logger = get_logger(__name__)


class PDFLoader(BaseLoader):
    """Extracts embedded text only; scanned (image-only) pages come out empty."""

    name = "pdf"
    extensions = (".pdf",)
    mime_types = ("application/pdf",)

    def load(self, path: Path) -> LoadedDocument:
        from pypdf import PdfReader

        path = self._resolve(path)
        try:
            reader = PdfReader(str(path))
        except Exception as exc:
            raise LoaderError(f"Could not open PDF {path}: {exc}") from exc

        metadata = {}
        try:
            info: Any = reader.metadata or {}
            for key in ("/Title", "/Author", "/Subject", "/Creator", "/Producer"):
                if info.get(key):
                    metadata[key.lstrip("/").lower()] = str(info[key])
        except Exception as exc:  # pragma: no cover - some PDFs trip metadata
            # Never the path: an uploaded file keeps its owner's name for it.
            logger.debug("Could not read PDF metadata (%s)", type(exc).__name__)

        pages: List[LoadedPage] = []
        for number, page in enumerate(reader.pages, start=1):
            try:
                text = page.extract_text() or ""
            except Exception as exc:
                logger.warning("Failed to extract page %d of a PDF (%s)", number, type(exc).__name__)
                text = ""
            pages.append(self._page(path, text, number))
        return self._document(path, pages, page_count=len(pages), **metadata)
