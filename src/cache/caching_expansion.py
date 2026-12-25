"""
Cache wrapper around a :class:`QueryExpansionPipeline`.

Cache key is keyed on:

* the account the search is for (see :func:`src.cache.keys.cache_partition`)
* the LLM model name used for expansion
* the *sorted* list of strategy names (order-invariant)
* a stable hash of the strategy params (n_variants, n_docs, etc.)
* the query as it came, before it is sanitized

A cache hit returns the :class:`ExpandedQuery` that was produced on the
first call, so repeat queries retrieve the same way between sessions. Its
latency is reported as zero: nothing was asked of the model this time.

A failed expansion is cached too, but only for ``FAILURE_TTL_S``: long
enough not to re-issue the same failing LLM call on every search, short
enough that rewording comes back soon after the chat model does.
"""

from __future__ import annotations

import dataclasses
from typing import Optional

from src.cache.keys import CacheKeys
from src.cache.safe import SafeCache
from src.logging_setup import get_logger
from src.query_expansion.base import ExpandedQuery
from src.query_expansion.pipeline import QueryExpansionPipeline

logger = get_logger(__name__)

FAILURE_TTL_S = 60


class CachingExpansionPipeline:
    """Drop-in replacement for ``QueryExpansionPipeline`` with caching."""

    def __init__(
        self,
        inner: QueryExpansionPipeline,
        cache: SafeCache,
        cache_key_model: str = "",
        cache_key_params: Optional[dict] = None,
        ttl_s: Optional[int] = None,
    ):
        self._inner = inner
        self._cache = cache
        self._cache_key_model = cache_key_model
        self._cache_key_params = dict(cache_key_params or {})
        self._ttl_s = ttl_s

        # Expose the same surface the pipeline uses upstream.
        self.strategies = inner.strategies

    def expand(self, query: str) -> ExpandedQuery:
        strategy_names = [getattr(s, "name", type(s).__name__) for s in self.strategies]
        key = CacheKeys.expansion(
            self._cache_key_model,
            strategy_names,
            self._cache_key_params,
            query,
        )

        cached = self._cache.get(key)
        if cached is not None:
            logger.debug("CachingExpansionPipeline: cache hit (chars=%d)", len(query))
            # The time is this search's own: nothing was asked of the model now.
            return dataclasses.replace(cached, expansion_latency_ms=0.0)

        result = self._inner.expand(query)
        # A failure is kept only briefly: long enough not to repeat a failing
        # call on every search, short enough that rewording comes back soon
        # after the chat model does.
        ttl = self._ttl_s
        if result.errors:
            ttl = FAILURE_TTL_S if ttl is None else min(ttl, FAILURE_TTL_S)
        self._cache.set(key, result, ttl=ttl)
        return result
