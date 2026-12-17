"""Plain-text loaders: ``.txt`` and Markdown (loaded as text)."""

from __future__ import annotations

from pathlib import Path

from src.loaders.base import BaseLoader, LoadedDocument


class TextLoader(BaseLoader):
    name = "text"
    extensions = (".txt", ".log", ".text")
    mime_types = ("text/plain",)

    def load(self, path: Path) -> LoadedDocument:
        path = self._resolve(path)
        return self._document(path, [self._page(path, self._read_text(path))])


class MarkdownLoader(TextLoader):
    name = "markdown"
    extensions = (".md", ".markdown", ".mdown")
    mime_types = ("text/markdown",)
