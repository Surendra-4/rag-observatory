"""Plain-text loaders: ``.txt`` and Markdown (loaded as text)."""

from __future__ import annotations

from pathlib import Path

from src.loaders.base import Allowance, BaseLoader, LoadedDocument


class TextLoader(BaseLoader):
    name = "text"
    extensions = (".txt", ".log", ".text")
    mime_types = ("text/plain",)

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        text = self._read_text(path)
        allowance.take(len(text))
        return self._document(path, [self._page(path, text)])


class MarkdownLoader(TextLoader):
    name = "markdown"
    extensions = (".md", ".markdown", ".mdown")
    mime_types = ("text/markdown",)
