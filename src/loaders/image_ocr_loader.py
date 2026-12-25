"""Image OCR loader using the ``tesseract`` binary via ``pytesseract``.

Multi-page TIFFs produce one page per frame. Language packs (tessdata) are
operator-installed and never downloaded: a missing pack surfaces as a per-page
warning, empty text, and the document's ``problem``.
"""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional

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

#: What a picture may be inside, whatever its name says. Pillow knows many more kinds, and hands one of them
#: (EPS, which is a program) to Ghostscript to run.
KINDS = ("PNG", "JPEG", "TIFF", "BMP", "WEBP", "GIF")
#: How large all the pages may be together: so many pixels, and so many more for each byte of the file. A
#: scanned page has nine million, and Tesseract takes a second for them. An empty one packs into 100 bytes.
PIXELS, PIXELS_PER_BYTE = 100_000_000, 2_000


class ImageOCRLoader(BaseLoader):
    name = "image_ocr"
    extensions = (".png", ".jpg", ".jpeg", ".tiff", ".tif", ".bmp", ".webp")
    mime_types = ("image/png", "image/jpeg", "image/tiff", "image/bmp", "image/webp")
    apart = True
    needs = ("PIL.Image", "pytesseract")

    def __init__(self, lang: Optional[str] = None):
        """``lang`` is a Tesseract spec such as "eng" or "eng+fra"; defaults to settings."""
        if lang is None:
            from src.config import get_settings  # not in a process of its own, which is told the language

            lang = get_settings().ingestion.ocr_lang
        self.lang = lang

    def options(self) -> Dict[str, Any]:
        return {"lang": self.lang}

    def not_installed(self) -> Optional[str]:
        if shutil.which("tesseract") is None:
            return "This server cannot read text in pictures: Tesseract, the program for it, is not installed here."
        library = self._lacking()
        return library and f"This server cannot read text in pictures: {library}, a library for it, is not installed here."

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        import pytesseract
        from PIL import Image, ImageSequence

        try:
            img = Image.open(str(path), formats=KINDS)
        except Exception as exc:
            raise LoaderError(f"Could not open image {path}: {exc}") from exc

        texts: List[str] = []
        unread: List[int] = []
        pixels = PIXELS + PIXELS_PER_BYTE * path.stat().st_size
        with img:
            for number, frame in enumerate(ImageSequence.Iterator(img), start=1):
                pixels -= frame.width * frame.height
                if pixels < 0:
                    raise LoaderError(TOO_MUCH_WORK)
                allowance.take()
                try:
                    texts.append(pytesseract.image_to_string(frame, lang=self.lang) or "")
                except MemoryError:
                    raise
                except Exception as exc:
                    # Never the path: an uploaded file keeps its owner's name for it.
                    logger.warning(
                        "OCR failed on page %d of an image (lang=%s, %s). Is the tessdata language pack installed?",
                        number, self.lang, type(exc).__name__,
                    )
                    texts.append("")
                    unread.append(number)

        problem = unread_pages(unread, len(texts))
        if problem:
            problem += (
                f" The server's text recognition (Tesseract) failed with the language setting {self.lang!r}: "
                "whoever runs the server can check that this language is installed for it."
            )
        ocr = {"ocr_engine": "tesseract", "ocr_lang": self.lang}
        # Single images carry no page number, like other single-page formats.
        pages: List[LoadedPage] = [
            self._page(path, text, number if len(texts) > 1 else None, **ocr)
            for number, text in enumerate(texts, start=1)
        ]
        return self._document(path, pages, problem, page_count=len(pages), **ocr)
