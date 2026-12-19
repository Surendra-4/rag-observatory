"""Structured record of one retrieval: queries, candidates, stages and timings."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

# What someone else's search shows: how it ran, never what it was about. A
# list of what to keep rather than of what to take out, so a field added to
# ``to_dict`` later stays hidden until someone decides it says nothing about
# the question or the passages.
_HOW_IT_RAN = (
    "expanded_queries_count", "hyde_documents_count", "strategies_used", "expansion_errors_count",
    "expansion_latency_ms", "fused_pool_size", "fusion_latency_ms", "reranker_used",
    "rerank_input_size", "rerank_output_size", "rerank_latency_ms", "final_result_count",
    "total_latency_ms", "from_cache",
)
# Of each strategy: its label ("bm25:variant_2") is made from a number, not from the wording.
_STRATEGY_HOW_IT_RAN = ("label", "modality", "candidate_count", "latency_ms")


@dataclass
class StrategyCandidates:
    """Raw retrieval output from one strategy (e.g. one query variant on one modality)."""

    label: str                                 # e.g. "vector:original", "bm25:variant_2", "vector:hyde_0"
    modality: str                              # "vector" | "bm25"
    source_query: str                          # the query or HyDE doc used
    candidates: List[Dict[str, Any]] = field(default_factory=list)
    latency_ms: float = 0.0


@dataclass
class RetrievalTrace:
    """All structured signals from a single retrieval call."""

    original_query: str = ""
    sanitized_query: str = ""

    # Expansion stage
    expanded_queries: List[str] = field(default_factory=list)
    hyde_documents: List[str] = field(default_factory=list)
    strategies_used: List[str] = field(default_factory=list)
    expansion_errors: List[str] = field(default_factory=list)
    expansion_latency_ms: float = 0.0

    # Retrieval stage
    per_strategy: List[StrategyCandidates] = field(default_factory=list)
    fused_pool: List[Dict[str, Any]] = field(default_factory=list)
    fusion_latency_ms: float = 0.0

    # Rerank stage (only populated if reranker active)
    reranker_used: bool = False
    rerank_input_size: int = 0
    rerank_output_size: int = 0
    rerank_latency_ms: float = 0.0

    # Final
    final_results: List[Dict[str, Any]] = field(default_factory=list)
    total_latency_ms: float = 0.0

    from_cache: bool = False
    # Counters of the whole server's cache, not of this search. Kept for code
    # in this process; never sent out, because a member who reads the hits
    # learns whether someone else has a passage.
    cache_stats: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self, *, timings: bool = True) -> Dict[str, Any]:
        """JSON-friendly summary for the traces endpoint and dashboard.

        A member gets it back with their own search, so it says nothing about
        the rest of the server. ``timings=False`` leaves out every ``*_ms``
        field: what the server's clock says is for the admin.
        """
        summary = {
            "original_query": self.original_query,
            "sanitized_query": self.sanitized_query,
            "expanded_queries": list(self.expanded_queries),
            "expanded_queries_count": len(self.expanded_queries),
            "hyde_documents_count": len(self.hyde_documents),
            "strategies_used": list(self.strategies_used),
            "expansion_errors": list(self.expansion_errors),
            "expansion_errors_count": len(self.expansion_errors),
            "expansion_latency_ms": self.expansion_latency_ms,
            "per_strategy": [
                {
                    "label": s.label,
                    "modality": s.modality,
                    "source_query": s.source_query,
                    "candidate_count": len(s.candidates),
                    "latency_ms": s.latency_ms,
                }
                for s in self.per_strategy
            ],
            "fused_pool_size": len(self.fused_pool),
            "fusion_latency_ms": self.fusion_latency_ms,
            "reranker_used": self.reranker_used,
            "rerank_input_size": self.rerank_input_size,
            "rerank_output_size": self.rerank_output_size,
            "rerank_latency_ms": self.rerank_latency_ms,
            "final_result_count": len(self.final_results),
            "total_latency_ms": self.total_latency_ms,
            "from_cache": self.from_cache,
        }
        return summary if timings else _without_timings(summary)


@dataclass(frozen=True)
class RecordedTrace:
    """A finished search as the list of recent ones keeps it.

    ``owner`` is the account that searched, ``None`` for a search made without
    one. It decides who may read the text, and is never sent anywhere.
    """

    owner: Optional[str]
    trace: Dict[str, Any]  # ``RetrievalTrace.to_dict()``

    def seen_by(self, reader: Optional[str], *, open_server: bool) -> Dict[str, Any]:
        """This search as ``reader`` may see it.

        In full when it was their own, or on a server without sign-in, whose one
        user is trusted with everything. Otherwise only how it ran, marked
        ``someone_else``. A search made without an account is nobody's own, so
        with sign-in required nobody reads its text.
        """
        if open_server or (self.owner is not None and self.owner == reader):
            return {**self.trace, "someone_else": False}
        return {
            **{key: self.trace[key] for key in _HOW_IT_RAN if key in self.trace},
            "per_strategy": [
                {key: s[key] for key in _STRATEGY_HOW_IT_RAN if key in s} for s in self.trace.get("per_strategy", [])
            ],
            "someone_else": True,
        }


def _without_timings(value: Any) -> Any:
    """``value`` with every ``*_ms`` key taken out, at any depth."""
    if isinstance(value, dict):
        return {k: _without_timings(v) for k, v in value.items() if not k.endswith("_ms")}
    if isinstance(value, list):
        return [_without_timings(v) for v in value]
    return value
