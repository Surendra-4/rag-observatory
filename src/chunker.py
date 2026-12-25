"""
Sentence-aware text chunker with overlap and provenance-aware output.

Whole sentences are packed into chunks of about ``chunk_size`` characters, and
each chunk begins with the end of the one before: its last ``overlap``
characters, from the first word that starts in them. Text without sentence ends
(a table, a list, a log) is one long sentence. One that is longer than a chunk
is taken line by line, and a line that is longer still is cut at whitespace or,
where it has none, at the limit. So no chunk is longer than ``chunk_size +
overlap + 1`` characters, whatever the text.

A change here reaches people's files: a chunk's ID derives from its text, and a
file added again is left alone only while its IDs are the stored ones. Cut
differently, all its chunks are replaced.

Each emitted chunk carries:

* ``text``         — raw chunk text (display fidelity preserved)
* ``chunk_id``     — stable hash; see :mod:`src.identity`
* ``chunk_index``  — integer position within its source document
* ``doc_id``       — stable document hash
* ``metadata``     — enriched with provenance fields:
                     ``document_id``, ``chunk_id``, ``chunk_index``,
                     ``document_name``, ``source_path``, ``page_number``,
                     plus any caller-supplied keys.
"""

from __future__ import annotations

import re
from typing import Any, Dict, Iterator, List, Optional, Tuple

from src.config import get_settings
from src.identity import compute_chunk_id, compute_doc_id

# A sentence ends after a Latin terminator followed by whitespace, or after a CJK
# fullwidth terminator (which usually has none). Splitting keeps that whitespace.
_SENTENCE_END = re.compile(r"((?<=[.!?])\s+|(?<=[。！？])\s*)")


class TextChunker:
    """Split text into overlapping sentence-aligned chunks with stable IDs."""

    def __init__(self, chunk_size: Optional[int] = None, overlap: Optional[int] = None):
        cfg = get_settings().chunker
        self.chunk_size = cfg.chunk_size if chunk_size is None else chunk_size
        self.overlap = cfg.overlap if overlap is None else overlap
        if self.chunk_size < 1:
            raise ValueError(f"chunk_size must be at least 1, got {self.chunk_size}")
        if self.overlap < 0:
            raise ValueError(f"overlap must be at least 0, got {self.overlap}")

    def chunk_text(
        self,
        text: str,
        metadata: Optional[Dict[str, Any]] = None,
        doc_id: Optional[str] = None,
        chunk_index_offset: int = 0,
    ) -> List[Dict[str, Any]]:
        """
        Split ``text`` into sentence-aware chunks.

        Args:
            text: source document text
            metadata: caller-supplied metadata; provenance keys
                (``document_name``, ``source_path``, ``page_number``) are
                lifted into the chunk's metadata if present, and any other
                keys are preserved.
            doc_id: explicit document ID. When ``None``, derived from
                ``text``. Passing it lets the caller pre-compute the doc_id
                once per source (useful when the same doc is chunked in
                multiple passes).
            chunk_index_offset: starting value for ``chunk_index`` on the
                first chunk this call emits. Used by callers that chunk a
                document page-by-page (PDF, multi-sheet XLSX) so the
                global ``chunk_index`` within a document stays unique
                across pages. Defaults to ``0`` — single-call usage is
                unaffected.

        Returns:
            A list of chunk dicts. Empty list when ``text`` has no
            non-whitespace content.
        """
        if not text or not text.strip():
            return []
        if chunk_index_offset < 0:
            raise ValueError(f"chunk_index_offset must be >= 0, got {chunk_index_offset}")

        resolved_doc_id = doc_id if doc_id is not None else compute_doc_id(text)
        base_meta = dict(metadata) if metadata else {}

        chunks: List[Dict[str, Any]] = []
        for local_idx, chunk_text in enumerate(self.cut(text)):
            global_idx = chunk_index_offset + local_idx
            cid = compute_chunk_id(resolved_doc_id, global_idx, chunk_text)

            # Build provenance: start with caller's metadata, then write
            # canonical provenance fields. Caller-supplied collisions are
            # overridden — these fields are authoritative.
            chunk_meta = dict(base_meta)
            chunk_meta["document_id"] = resolved_doc_id
            chunk_meta["chunk_id"] = cid
            chunk_meta["chunk_index"] = global_idx
            chunk_meta.setdefault("document_name", base_meta.get("document_name"))
            chunk_meta.setdefault("source_path", base_meta.get("source_path"))
            chunk_meta.setdefault("page_number", base_meta.get("page_number"))

            chunks.append(
                {
                    "text": chunk_text,
                    "chunk_id": cid,
                    "chunk_index": global_idx,
                    "doc_id": resolved_doc_id,
                    "metadata": chunk_meta,
                }
            )

        return chunks

    def cut(self, text: str) -> List[str]:
        """The texts of the chunks alone, for showing how ``text`` would be cut:
        no IDs, which nobody would keep."""
        # A PDF or a file of UTF-16 can be full of NULs, which nobody can see to take them out.
        # PostgreSQL stores no text that holds one, and the word search splits a word at one.
        text = text.replace("\x00", "")
        chunks: List[str] = []
        curr = ""
        for joint, piece in self._pieces(text):
            if len(curr) + len(piece) > self.chunk_size and curr:
                chunks.append(curr.strip())
                curr = self._carried_over(curr)
            curr += joint + piece
        if curr.strip():
            chunks.append(curr.strip())
        return chunks

    def _carried_over(self, chunk: str) -> str:
        """The end of ``chunk`` that the next one begins with: its last ``overlap``
        characters, less the word they start inside of. Where no word starts in them
        (Chinese, a long code) they are taken as they are."""
        end = chunk[-self.overlap :] if self.overlap else ""  # [-0:] is all of it
        words = end.split(None, 1)
        inside = len(end) < len(chunk) and not chunk[-len(end) - 1].isspace() and not end[:1].isspace()
        return words[1] if inside and len(words) == 2 else end

    def _pieces(self, text: str) -> Iterator[Tuple[str, str]]:
        """What chunks are packed from, each as ``(joint, piece)``: the joint goes
        between the piece and the text before it.

        A sentence that fits a chunk is one piece. A longer one gives a piece for
        each line, and several for a line that does not fit either. Those keep the
        whitespace after them, so inside such a sentence a chunk reads exactly as
        the text does: rows stay on lines of their own, and a word cut at the limit
        goes on behind the overlap without a space in it.
        """
        parts = _SENTENCE_END.split(text)  # a sentence, the whitespace after it, the next sentence, ...
        for gap, sentence in zip(["", *parts[1::2]], parts[::2]):
            if len(sentence.strip()) <= self.chunk_size:
                if sentence:
                    yield " ", sentence
                continue
            joint = "\n" if "\n" in gap else gap[:1]
            # As much of a line as fits, up to whitespace or its end; failing that, chunk_size characters.
            more = self.chunk_size - 1
            for match in re.finditer(r"\S(?:[^\r\n]{0,%d}(?!\S)|\S{%d})\s*" % (more, more), sentence):
                yield joint, match.group()
                joint = ""
