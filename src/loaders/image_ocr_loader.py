"""Image OCR loader using the ``tesseract`` binary via ``pytesseract``.

Multi-page TIFFs produce one page per frame. Language packs (tessdata) are
operator-installed and never downloaded: a missing pack surfaces as a per-page
warning and empty text.
"""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import List, Optional

from src.config import get_settings
from src.loaders.base import BaseLoader, LoadedDocument, LoadedPage, LoaderError
from src.logging_setup import get_logger

logger = get_logger(__name__)

_TESSERACT_INSTALL_HINT = (
    "tesseract binary not found on PATH. Install it with:\n"
    "  macOS:  brew install tesseract\n"
    "  Ubuntu: sudo apt-get install tesseract-ocr\n"
    "  Windows: https://github.com/UB-Mannheim/tesseract/wiki"
)


class ImageOCRLoader(BaseLoader):
    name = "image_ocr"
    extensions = (".png", ".jpg", ".jpeg", ".tiff", ".tif", ".bmp", ".webp")
    mime_types = ("image/png", "image/jpeg", "image/tiff", "image/bmp", "image/webp")

    def __init__(self, lang: Optional[str] = None):
        """``lang`` is a Tesseract spec such as "eng" or "eng+fra"; defaults to settings."""
        self.lang = lang if lang is not None else get_settings().ingestion.ocr_lang

    def load(self, path: Path) -> LoadedDocument:
        path = self._resolve(path)
        if shutil.which("tesseract") is None:
            raise LoaderError(_TESSERACT_INSTALL_HINT)

        import pytesseract
        from PIL import Image, ImageSequence

        try:
            img = Image.open(str(path))
        except Exception as exc:
            raise LoaderError(f"Could not open image {path}: {exc}") from exc

        texts: List[str] = []
        with img:
            for number, frame in enumerate(ImageSequence.Iterator(img), start=1):
                try:
                    texts.append(pytesseract.image_to_string(frame, lang=self.lang) or "")
                except Exception as exc:
                    # Never the path: an uploaded file keeps its owner's name for it.
                    logger.warning(
                        "OCR failed on page %d of an image (lang=%s, %s). Is the tessdata language pack installed?",
                        number, self.lang, type(exc).__name__,
                    )
                    texts.append("")

        ocr = {"ocr_engine": "tesseract", "ocr_lang": self.lang}
        # Single images carry no page number, like other single-page formats.
        pages: List[LoadedPage] = [
            self._page(path, text, number if len(texts) > 1 else None, **ocr)
            for number, text in enumerate(texts, start=1)
        ]
        return self._document(path, pages, page_count=len(pages), **ocr)
