"""Loader base class and data model.

A loader turns a file into a :class:`LoadedDocument`: text plus page-level
provenance. Loaders never import retrieval code.
"""

from __future__ import annotations

import mimetypes
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple


class LoaderError(IOError):
    """Raised when a loader fails to parse a file."""


@dataclass(frozen=True)
class LoadedPage:
    """One logical page: a PDF page, XLSX sheet or SQLite table (1-indexed
    ``page_number``), or the whole file for formats without paging (``None``)."""

    text: str
    page_number: Optional[int] = None
    metadata: Dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class LoadedDocument:
    """A loaded source document. Per-page extras (sheet name, …) live on each page."""

    source_path: str
    document_name: str
    mime_type: str
    pages: List[LoadedPage] = field(default_factory=list)
    metadata: Dict[str, Any] = field(default_factory=dict)

    @property
    def total_text(self) -> str:
        """Concatenated text of all pages — used to compute the doc_id."""
        return "\n\n".join(p.text for p in self.pages if p.text)


class BaseLoader:
    """Subclasses set ``name``, ``extensions``, ``mime_types`` and implement :meth:`load`."""

    name: str = "base"
    extensions: Tuple[str, ...] = ()
    mime_types: Tuple[str, ...] = ()

    def can_load(self, path: Path) -> bool:
        return path.suffix.lower() in self.extensions or mimetypes.guess_type(str(path))[0] in self.mime_types

    def load(self, path: Path) -> LoadedDocument:  # pragma: no cover - abstract
        raise NotImplementedError

    # -- helpers for subclasses ---------------------------------------------- #

    def _resolve(self, path: Path) -> Path:
        """Normalize to an absolute path; raises FileNotFoundError if missing."""
        return Path(path).expanduser().resolve(strict=True)

    def _read_text(self, path: Path) -> str:
        try:
            return path.read_text(encoding="utf-8", errors="replace")
        except OSError as exc:
            raise LoaderError(f"Could not read {path}: {exc}") from exc

    def _mime_for(self, path: Path) -> str:
        guessed, _ = mimetypes.guess_type(str(path))
        return guessed or (self.mime_types[0] if self.mime_types else "application/octet-stream")

    def _page(self, path: Path, text: str, page_number: Optional[int] = None, **extra: Any) -> LoadedPage:
        """Build a page carrying the canonical provenance metadata plus ``extra``."""
        return LoadedPage(text=text, page_number=page_number, metadata={
            "document_name": path.name,
            "source_path": str(path),
            "page_number": page_number,
            "mime_type": self._mime_for(path),
            "loader": type(self).__name__,
            **extra,
        })

    def _document(self, path: Path, pages: List[LoadedPage], **metadata: Any) -> LoadedDocument:
        return LoadedDocument(
            source_path=str(path),
            document_name=path.name,
            mime_type=self._mime_for(path),
            pages=pages,
            metadata=metadata,
        )


def format_row(values: Sequence[Any]) -> str:
    """Render one table row as a `` | ``-separated line."""
    return " | ".join("" if v is None else str(v).strip() for v in values)
