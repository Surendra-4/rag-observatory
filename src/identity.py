"""
Canonical document and chunk identity for the RAG Observatory.

Provides deterministic, content-derived IDs so that:

* The same source document always yields the same ``doc_id``.
* The same chunk text (after normalization) at the same position in the
  same document always yields the same ``chunk_id``.
* Identical chunk text in *different* documents yields *different*
  ``chunk_id``s — source attribution is baked into the chunk identity.
* Re-ingestion is a no-op for unchanged content (foundation for dedup
  and incremental indexing, which land in a later phase).

The hashes are content-derived, not random. There is no central
allocator and no need for one — IDs can be computed anywhere given the
same inputs and normalization rules.

Normalization (applied before hashing, never to the stored text):

1. Unicode NFC normalize  — collapses equivalent encodings (e.g. ä).
2. Strip leading/trailing whitespace.
3. Collapse runs of whitespace to a single space.

Case is **preserved** — case can be semantically meaningful, and the
risk of false negatives from casing differences is far smaller than
the risk of false positives from casing collisions.

Hash sizes:

* ``doc_id``    = 16 hex chars = 64 bits.  P(collision) ≈ 1.8 × 10⁻¹⁹ at 1M docs.
* chunk text part = 8 hex chars = 32 bits, namespaced under doc_id.
"""

from __future__ import annotations

import hashlib
import re
import unicodedata
from typing import Optional

_WHITESPACE_RUN = re.compile(r"\s+")


def normalize_text(text: str) -> str:
    """
    Normalize ``text`` for hashing.

    The output is *only* used as hash input. The original text is
    preserved by callers for display.
    """
    if text is None:
        return ""
    normalized = unicodedata.normalize("NFC", text)
    normalized = _WHITESPACE_RUN.sub(" ", normalized).strip()
    return normalized


def _sha256_hex(s: str, *, length: int) -> str:
    digest = hashlib.sha256(s.encode("utf-8")).hexdigest()
    return digest[:length]


def compute_doc_id(content: str, *, prefix: str = "doc", owner: Optional[str] = None) -> str:
    """
    Stable, content-derived document identifier.

    Returns:
        ``"doc_<16 hex chars>"`` — e.g. ``"doc_3f1a0e9b6c2d4a8e"``.

    Idempotent: same normalized content → same ID, on any machine. A private
    document also hashes its ``owner``, so the same file added by two people is
    two documents and neither can see, replace or delete the other's.
    """
    normalized = normalize_text(content)
    if owner:
        normalized = f"{owner}\x00{normalized}"
    return f"{prefix}_{_sha256_hex(normalized, length=16)}"


def compute_chunk_id(doc_id: str, chunk_index: int, chunk_text: str) -> str:
    """
    Stable identifier for a chunk within a document.

    Format::

        <doc_id>:<chunk_index>:<8-hex-chunk-text-hash>

    Source attribution is baked in via ``doc_id``, so identical chunk
    text in two different documents produces two different ``chunk_id``s.

    The 8-hex chunk-text hash distinguishes chunks whose ``chunk_index``
    collides (e.g. after re-chunking with different parameters).
    """
    if chunk_index < 0:
        raise ValueError(f"chunk_index must be >= 0, got {chunk_index}")
    text_hash = _sha256_hex(normalize_text(chunk_text), length=8)
    return f"{doc_id}:{chunk_index}:{text_hash}"
