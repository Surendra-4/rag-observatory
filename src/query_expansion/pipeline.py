"""Compose expansion strategies into a single :class:`ExpandedQuery`.

Strategies run serially and failures are non-fatal: the sanitized original is
always the first query, so retrieval works even if every strategy errors.
"""

from __future__ import annotations

import time
from typing import List, Sequence

from src.logging_setup import get_logger
from src.query_expansion.base import (
    ExpandedQuery,
    ExpansionStrategy,
    dedupe_preserve_order,
    sanitize_query,
)

logger = get_logger(__name__)


class QueryExpansionPipeline:
    """Run an ordered list of :class:`ExpansionStrategy` instances."""

    def __init__(self, strategies: Sequence[ExpansionStrategy], max_query_length: int = 500):
        self.strategies = list(strategies)
        self.max_query_length = max_query_length

    def expand(self, query: str) -> ExpandedQuery:
        sanitized = sanitize_query(query, max_length=self.max_query_length)
        queries: List[str] = [sanitized]
        hyde_docs: List[str] = []
        strategies_used: List[str] = []
        errors: List[str] = []

        start = time.perf_counter()
        for strategy in self.strategies:
            try:
                result = strategy.expand(sanitized)
            except Exception as exc:
                # No traceback: its last line is the error's text, which can quote the question.
                logger.error("Expansion strategy %s raised %s", strategy.name, type(exc).__name__)
                errors.append(f"{strategy.name}: {type(exc).__name__}")
                continue
            if result.error:
                errors.append(f"{result.strategy}: {result.error}")
                continue
            strategies_used.append(result.strategy)
            queries.extend(result.queries)
            hyde_docs.extend(result.hyde_documents)

        return ExpandedQuery(
            original=sanitized,
            queries=tuple(dedupe_preserve_order(queries)),
            hyde_documents=tuple(dedupe_preserve_order(hyde_docs)),
            strategies_used=tuple(strategies_used),
            errors=tuple(errors),
            expansion_latency_ms=(time.perf_counter() - start) * 1000,
        )
