"""
Passages that begin inside a word.

A passage begins with the last characters of the one before it. Earlier versions of
the chunker counted those off wherever they fell, so "sleep helps" could be stored as
"eep helps", and it stays so until the file is added again. Today's begins at a word
(``TextChunker._carried_over``). Nothing stored says which version cut a file, but the
passage before it does: it holds the whole word.
"""

from __future__ import annotations

from typing import Any, Collection, Dict, Iterable, List, Optional, Set

#: Two neighbours share at least this many characters before that is taken for the overlap, and not for chance.
_LEAST = 20
#: How far back from its end the overlap is looked for. It is 50 characters unless the operator chose another.
_MOST = 2_000


def cut_inside_a_word(before: str, text: str) -> bool:
    """Whether ``text`` begins with what is left of a word that ``before``, the passage
    in front of it, holds whole. Only where today's chunker would have left that rest
    out: text without spaces (Chinese, a long code) has no other place to begin."""
    start = before.find(text[:_LEAST], max(0, len(before) - _MOST)) if len(text) >= _LEAST else -1
    while start > 0:
        shared = before[start:]
        if text.startswith(shared):
            return not before[start - 1].isspace() and len(shared.split(None, 1)) == 2
        start = before.find(text[:_LEAST], start + 1)
    return False


def begin_inside_a_word(pipeline: Any, viewer: Optional[str], passages: Iterable[Dict[str, Any]]) -> Set[str]:
    """The ids of those of ``passages`` that do. Each has ``chunk_id``, ``doc_id`` and
    ``chunk_index``. Only documents that ``viewer`` may read are looked at."""
    wanted: Dict[str, Set[str]] = {}
    for passage in passages:
        if passage.get("chunk_index") and passage.get("doc_id") and passage.get("chunk_id"):
            wanted.setdefault(passage["doc_id"], set()).add(passage["chunk_id"])
    found: Set[str] = set()
    for doc_id, chunk_ids in wanted.items():
        opened = pipeline.document_passages(viewer, doc_id)
        if opened is not None:
            found |= _in_document(opened[1], chunk_ids)
    return found


def _in_document(records: List[Dict[str, Any]], chunk_ids: Collection[str]) -> Set[str]:
    # An earlier version could store a file in two cuts, so a place can be taken twice.
    at: Dict[int, List[str]] = {}
    for record in records:
        at.setdefault(record["metadata"]["chunk_index"], []).append(record["text"])
    return {
        record["chunk_id"] for record in records
        if record["chunk_id"] in chunk_ids
        and any(cut_inside_a_word(before, record["text"]) for before in at.get(record["metadata"]["chunk_index"] - 1, ()))
    }


def marked(steps: Dict[str, Any], cut: Collection[str]) -> Dict[str, Any]:
    """The steps of a search (``Steps.to_dict``) with ``begins_mid_word`` on those of their passages."""
    passages = {
        chunk_id: {**passage, "begins_mid_word": True} if chunk_id in cut else passage
        for chunk_id, passage in steps["passages"].items()
    }
    return {**steps, "passages": passages}
