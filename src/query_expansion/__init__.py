"""LLM query expansion: multi-query rewriting and HyDE, composed into one pipeline."""

from src.query_expansion.base import (
    ExpandedQuery,
    ExpansionResult,
    ExpansionStrategy,
    dedupe_preserve_order,
    sanitize_query,
)
from src.query_expansion.hyde import HyDEExpander
from src.query_expansion.multi_query import MultiQueryExpander
from src.query_expansion.pipeline import QueryExpansionPipeline

__all__ = [
    "ExpandedQuery",
    "ExpansionResult",
    "ExpansionStrategy",
    "HyDEExpander",
    "MultiQueryExpander",
    "QueryExpansionPipeline",
    "dedupe_preserve_order",
    "sanitize_query",
]
