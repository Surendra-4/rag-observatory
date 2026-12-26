"""
The words that stand at a place of a file, for one who may read it.

A run and a mark keep places and not words (:mod:`src.evaluation.contracts`), so the words are looked up as somebody reads them,
in the file as it was read, untouched by what a pipeline cleans. Once the file is gone they are gone too.
"""

from __future__ import annotations

import unicodedata
from bisect import bisect_left
from typing import Any, Dict, List, NamedTuple, Optional

from src.pipelines import registry
from src.pipelines.spec import Cleaning


class InkOf(NamedTuple):
    """A text with the place of each of its characters that is no white space: what ``contracts.ink`` counts."""

    text: str
    at: List[int]

    def words(self, start: int, end: int) -> str:
        """The text from the place ``start`` up to ``end``, with the white space that is in it."""
        inside = self.at[max(0, start):max(0, end)]
        return self.text[inside[0]:inside[-1] + 1] if inside else ""


def ink_of(text: str) -> InkOf:
    text = unicodedata.normalize("NFC", text.replace("\x00", ""))
    return InkOf(text, [n for n, sign in enumerate(text) if not sign.isspace()])


class _File(NamedTuple):
    name: Optional[str]
    starts: List[int]  # of each part, in the ink of the file
    parts: List[InkOf]


class Words:
    """The words of the files that one account may read. Each file is opened once."""

    def __init__(self, library: Any, viewer: str) -> None:
        self._library, self._viewer = library, viewer
        self._segments_of = registry.SEGMENTS_OF()
        self._files: Dict[str, Optional[_File]] = {}

    def _file(self, doc_id: str) -> Optional[_File]:
        """None: there is no such file, or it is somebody else's."""
        if doc_id not in self._files:
            source = self._segments_of(self._library, doc_id, Cleaning(), viewer=self._viewer)
            self._files[doc_id] = None if source is None else _File(
                source.name, [segment.start for segment in source.segments], [ink_of(segment.text) for segment in source.segments],
            )
        return self._files[doc_id]

    def name(self, doc_id: str) -> Optional[str]:
        file = self._file(doc_id)
        return file.name if file else None

    def at(self, doc_id: str, start: int, end: int) -> Optional[str]:
        """None where the file, or the place in it, is not there."""
        file = self._file(doc_id)
        if file is None or start < 0:
            return None
        found, n = [], max(0, bisect_left(file.starts, start + 1) - 1)
        while n < len(file.parts) and file.starts[n] < end:
            found.append(file.parts[n].words(start - file.starts[n], end - file.starts[n]))
            n += 1
        return "\n".join(filter(None, found)) or None
