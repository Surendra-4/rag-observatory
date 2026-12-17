"""Loader registry — maps file paths to loaders; the first match wins."""

from __future__ import annotations

from pathlib import Path
from typing import List

from src.loaders.base import BaseLoader, LoaderError
from src.loaders.csv_loader import CSVLoader
from src.loaders.docx_loader import DOCXLoader
from src.loaders.image_ocr_loader import ImageOCRLoader
from src.loaders.json_loader import JSONLoader
from src.loaders.pdf_loader import PDFLoader
from src.loaders.sqlite_loader import SQLiteLoader
from src.loaders.text import MarkdownLoader, TextLoader
from src.loaders.xlsx_loader import XLSXLoader


class LoaderRegistry:
    """Ordered collection of loaders with first-match dispatch."""

    def __init__(self) -> None:
        self._loaders: List[BaseLoader] = []

    def register(self, loader: BaseLoader) -> None:
        if not isinstance(loader, BaseLoader):
            raise TypeError(f"Registered objects must inherit BaseLoader; got {type(loader).__name__}")
        self._loaders.append(loader)

    def find(self, path: Path) -> BaseLoader:
        """Return the first loader claiming to handle ``path``."""
        for loader in self._loaders:
            if loader.can_load(path):
                return loader
        raise LoaderError(f"No loader registered for {path}")

    def __len__(self) -> int:
        return len(self._loaders)


def default_registry() -> LoaderRegistry:
    """Build the canonical registry with every shipped loader."""
    registry = LoaderRegistry()
    # Markdown precedes plain text so it claims .md first.
    for loader_cls in (
        MarkdownLoader, TextLoader, JSONLoader, CSVLoader, XLSXLoader,
        SQLiteLoader, PDFLoader, DOCXLoader, ImageOCRLoader,
    ):
        registry.register(loader_cls())
    return registry
