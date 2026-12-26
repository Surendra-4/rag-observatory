"""Loader base class and data model.

A loader turns a file into a :class:`LoadedDocument`: text plus page-level
provenance. Loaders never import retrieval code.

A file comes from whoever may add one, so what it says about itself is not to be
believed: a few hundred bytes can ask for hours of work or for all the memory there
is. Two things stand against that. Each loader asks its :class:`Allowance` before it
goes on, and gives up on a file that wants more than one of its size may. And
:meth:`BaseLoader.load` has the file read in a process of its own, which is stopped
when it takes too long or too much memory (see ``src/loaders/apart.py``).
"""

from __future__ import annotations

import importlib.util
import mimetypes
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from src.characters import proper_text, whole_characters

#: The name of a sheet or a table can have any length, and is stored with every passage of it.
NAME_CHARS = 255
#: The most text one file may give, in characters. A server that holds little takes less (see ``allowance``).
MOST_TEXT = 100_000_000

# What the person who sent a file reads when it is given up on.
TOOK_TOO_LONG = "It took too long to read, so it was not added."
TOO_MUCH_MEMORY = "It needed too much memory to read, so it was not added. Try a smaller file, or a part of this one."
TOO_MUCH_WORK = (
    "Reading it is far more work than a file of its size should be, so it was not added. "
    "Saving it again from the program it was made with may help."
)


#: What a library is called where one installs it, if that is not the name it is imported by.
_KNOWN_AS = {"PIL": "Pillow", "docx": "python-docx"}


class LoaderError(IOError):
    """Raised when a loader fails to parse a file."""


@dataclass(frozen=True)
class LoadedPage:
    """One logical page: a PDF page, XLSX sheet or SQLite table (1-indexed
    ``page_number``), or the whole file for formats without paging (``None``)."""

    text: str
    page_number: Optional[int] = None
    metadata: Dict[str, Any] = field(default_factory=dict)
    # Where headings stand in ``text``, if the file marks them in another way than in its text, as Word does:
    # [from, to, level] of the words of each, 1 the highest. For cutting by headings (src/pipelines); no passage has them.
    headings: List[List[int]] = field(default_factory=list)


@dataclass(frozen=True)
class LoadedDocument:
    """A loaded source document. Per-page extras (sheet name, …) live on each page."""

    source_path: str
    document_name: str
    mime_type: str
    pages: List[LoadedPage] = field(default_factory=list)
    metadata: Dict[str, Any] = field(default_factory=dict)
    # What of the file could not be read, in words for whoever added it. None when all of it was.
    problem: Optional[str] = None

    @property
    def total_text(self) -> str:
        """Concatenated text of all pages — used to compute the doc_id."""
        return "\n\n".join(p.text for p in self.pages if p.text)


class Allowance:
    """What one file may take: so much text, and so much time. A loader asks before
    each step, not after, so that what is refused is never made."""

    def __init__(self, chars: int = MOST_TEXT, seconds: Optional[float] = None):
        self.chars = chars
        self._left = chars
        self._deadline = None if seconds is None else time.monotonic() + seconds

    def take(self, chars: int = 0) -> None:
        """Take ``chars`` more characters. Raises where that is more text, or more time, than there is."""
        self._left -= chars
        if self._left < 0:
            raise LoaderError(
                f"It holds more text than this server reads from one file, which is {self.chars:,} characters. "
                "Split it, and add the parts you need."
            )
        if self._deadline is not None and time.monotonic() > self._deadline:
            raise LoaderError(TOOK_TOO_LONG)

    def row(self, values: Sequence[Any]) -> str:
        """One row of a table as a `` | ``-separated line."""
        self.take(3 * len(values))
        texts = []
        for value in values:  # one at a time: a sheet can show one long text in every cell
            texts.append("" if value is None else str(value).strip())
            self._left -= len(texts[-1])
            if self._left < 0:
                break
        self.take()
        return " | ".join(texts)


class BaseLoader:
    """Subclasses set ``name``, ``extensions``, ``mime_types`` and implement :meth:`read`."""

    name: str = "base"
    extensions: Tuple[str, ...] = ()
    mime_types: Tuple[str, ...] = ()
    #: Whether a file is read in a process of its own. Not worth it where reading is only decoding.
    apart: bool = False
    #: The libraries that :meth:`read` imports, so that a process of its own has them before it opens the file.
    needs: Tuple[str, ...] = ()

    def can_load(self, path: Path) -> bool:
        return path.suffix.lower() in self.extensions or mimetypes.guess_type(str(path))[0] in self.mime_types

    def load(self, path: Path) -> LoadedDocument:
        """Read the file, within the limits of the server's settings. Raises
        :class:`LoaderError`, whose text is for whoever sent the file."""
        from src.loaders import apart

        return apart.load(self, self._resolve(path))

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:  # pragma: no cover - abstract
        """Read the file here and now, and take no more than ``allowance`` has. ``path`` is absolute."""
        raise NotImplementedError

    def options(self) -> Dict[str, Any]:
        """What this loader was made with, for making the same one in another process."""
        return {}

    def not_installed(self) -> Optional[str]:
        """What this server lacks for reading this kind of file, in words for whoever sent one, or None."""
        library = self._lacking()
        return library and f"This server cannot read this kind of file: {library}, the library for it, is not installed here."

    def _lacking(self) -> Optional[str]:
        """The first of the libraries it needs that is not installed."""
        for library in self.needs:
            name = library.partition(".")[0]
            try:
                there = importlib.util.find_spec(name) is not None
            except (ImportError, ValueError):  # it does not say where it is from, or something else stands in its place
                there = sys.modules.get(name) is not None
            if not there:
                return _KNOWN_AS.get(name, name)
        return None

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
        """Build a page carrying the canonical provenance metadata plus ``extra``,
        in which a text is cut to :data:`NAME_CHARS`."""
        return LoadedPage(text=whole_characters(text), page_number=page_number, metadata={
            "document_name": proper_text(path.name),
            "source_path": proper_text(str(path)),
            "page_number": page_number,
            "mime_type": self._mime_for(path),
            "loader": type(self).__name__,
            **{key: whole_characters(value)[:NAME_CHARS] if isinstance(value, str) else value for key, value in extra.items()},
        })

    def _document(
        self, path: Path, pages: List[LoadedPage], problem: Optional[str] = None, **metadata: Any,
    ) -> LoadedDocument:
        return LoadedDocument(
            source_path=str(path),
            document_name=path.name,
            mime_type=self._mime_for(path),
            pages=pages,
            metadata=metadata,
            problem=problem,
        )


def unread_pages(numbers: Sequence[int], total: int) -> Optional[str]:
    """What to tell someone about the pages of their file that could not be read, or None if all could."""
    if not numbers:
        return None
    if len(numbers) == total:
        return "It could not be read." if total == 1 else f"None of its {total} pages could be read."
    shown = ", ".join(map(str, numbers[:10])) + (f" and {len(numbers) - 10} more" if len(numbers) > 10 else "")
    if len(numbers) == 1:
        return f"Page {shown} of {total} could not be read, so it is missing."
    return f"Pages {shown} of {total} could not be read, so they are missing."
