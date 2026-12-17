"""
Can a named index serve live retrieval?

Hybrid retrieval joins vector + BM25 hits on ``chunk_id``, so an index is only
usable when it lives in the same vector space as the running embedder *and* was
built over the current corpus. The check never mutates anything: it returns a
structured report that drives the "create a new index?" prompt.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from enum import Enum
from typing import Any, Dict, List, Optional

from src.indexing.profile import IndexProfile


class Severity(str, Enum):
    BLOCKING = "blocking"  # different vector space: the index can't be reused
    REBUILD = "rebuild"    # same vectors, stale content


class Action(str, Enum):
    REUSE = "reuse"
    REBUILD = "rebuild"
    CREATE_NEW = "create_new"


@dataclass(frozen=True)
class CompatibilityIssue:
    field: str
    severity: Severity
    message: str
    index_value: Any = None
    target_value: Any = None


@dataclass
class CompatibilityReport:
    """Structured verdict. ``compatible`` means the index is usable as-is."""

    index_name: str
    compatible: bool
    action: Action
    message: str
    issues: List[CompatibilityIssue] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        d["action"] = self.action.value
        for issue in d["issues"]:
            issue["severity"] = issue["severity"].value
        return d


def check_compatibility(
    profile: IndexProfile,
    *,
    embedding_model: str,
    vector_dimension: int = 0,
    corpus_fingerprint: Optional[str] = None,
) -> CompatibilityReport:
    """Compare ``profile`` with the live embedder and corpus.

    An unknown (falsy) dimension or fingerprint on either side skips that check.
    """
    issues: List[CompatibilityIssue] = []

    if profile.embedding_model != embedding_model:
        issues.append(CompatibilityIssue(
            "embedding_model", Severity.BLOCKING,
            f"Index was built with embedding model '{profile.embedding_model}', "
            f"but the selected configuration uses '{embedding_model}'. "
            "Different models produce incompatible vector spaces.",
            profile.embedding_model, embedding_model,
        ))
    if vector_dimension and profile.vector_dimension and profile.vector_dimension != vector_dimension:
        issues.append(CompatibilityIssue(
            "vector_dimension", Severity.BLOCKING,
            f"Index dimension is {profile.vector_dimension}; the selected "
            f"embedding produces {vector_dimension}-d vectors. These "
            "cannot be searched together.",
            profile.vector_dimension, vector_dimension,
        ))
    if corpus_fingerprint and profile.corpus_fingerprint and profile.corpus_fingerprint != corpus_fingerprint:
        issues.append(CompatibilityIssue(
            "corpus_fingerprint", Severity.REBUILD,
            "The corpus has changed since this index was built. Rebuild to "
            "include the current documents.",
            profile.corpus_fingerprint, corpus_fingerprint,
        ))

    if any(i.severity is Severity.BLOCKING for i in issues):
        action = Action.CREATE_NEW
        message = (
            f"Index '{profile.name}' is incompatible with the selected configuration. "
            "Create a new index?"
        )
    elif issues:
        action = Action.REBUILD
        message = (
            f"Index '{profile.name}' needs to be rebuilt to match the selected "
            "configuration. Rebuild now?"
        )
    else:
        action = Action.REUSE
        message = f"Index '{profile.name}' is compatible with the selected configuration."

    return CompatibilityReport(profile.name, not issues, action, message, issues)
