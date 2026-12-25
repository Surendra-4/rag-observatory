"""
SafeCache — wraps any cache backend so transient errors degrade to misses.

This is the boundary at which the application meets the cache. The
contract:

* ``get`` returns ``None`` on any underlying error (treats it as a miss).
* ``set`` swallows any error after logging it.
* Both increment per-operation counters in :class:`CacheStats`.

The rest of the codebase relies on this — wrappers (CachingEmbedder,
CachingExpansionPipeline, retrieval cache) never have to defend against
backend failures themselves.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Optional

from src.logging_setup import get_logger

logger = get_logger(__name__)

#: How long after a cache could not be reached the next request looks for it again.
LOOK_AGAIN_S = 60.0


@dataclass
class CacheStats:
    """Per-process counters; reset by :meth:`reset`. Thread-safe."""

    hits: int = 0
    misses: int = 0
    sets: int = 0
    errors: int = 0
    deletes: int = 0

    @property
    def hit_ratio(self) -> float:
        lookups = self.hits + self.misses
        return self.hits / lookups if lookups else 0.0

    def snapshot(self) -> dict:
        """Lightweight dict view suitable for RetrievalTrace embedding."""
        return {
            "hits": self.hits,
            "misses": self.misses,
            "sets": self.sets,
            "deletes": self.deletes,
            "errors": self.errors,
            "hit_ratio": round(self.hit_ratio, 4),
        }


class SafeCache:
    """Wraps a backend, never lets cache failures escape.

    ``wanted`` makes the backend that was asked for and could not be reached, if
    ``backend`` only stands in for it: it is tried again now and then, and takes over
    once it can be. A Redis that starts after the server is then used all the same.
    """

    def __init__(self, backend, stats: Optional[CacheStats] = None, wanted: Optional[Callable[[], Any]] = None):
        self._wanted, self._next_look = wanted, time.monotonic() + LOOK_AGAIN_S
        self._backend = backend
        self.stats = stats or CacheStats()
        self._lock = threading.Lock()
        self.backend_name = getattr(backend, "backend_name", type(backend).__name__)

    def _look_again(self) -> None:
        with self._lock:
            wanted, now = self._wanted, time.monotonic()
            if wanted is None or now < self._next_look:
                return
            self._next_look = now + LOOK_AGAIN_S  # those that come while this one looks do not
        try:
            backend = wanted()
        except Exception:
            return
        self._backend, self._wanted = backend, None
        self.backend_name = getattr(backend, "backend_name", type(backend).__name__)
        logger.info("The %s cache can be reached now and is used from here on", self.backend_name)

    # ------------------------------------------------------------------ #
    # CacheProtocol API
    # ------------------------------------------------------------------ #

    def get(self, key: str) -> Optional[Any]:
        self._look_again()
        try:
            value = self._backend.get(key)
        except Exception as exc:
            with self._lock:
                self.stats.errors += 1
                self.stats.misses += 1
            logger.warning("SafeCache.get error key=%s: %s", key, type(exc).__name__)
            return None
        with self._lock:
            if value is None:
                self.stats.misses += 1
            else:
                self.stats.hits += 1
        return value

    def set(self, key: str, value: Any, ttl: Optional[int] = None) -> None:
        try:
            self._backend.set(key, value, ttl=ttl)
            with self._lock:
                self.stats.sets += 1
        except Exception as exc:
            with self._lock:
                self.stats.errors += 1
            logger.warning("SafeCache.set error key=%s: %s", key, type(exc).__name__)

    def delete(self, key: str) -> None:
        try:
            self._backend.delete(key)
            with self._lock:
                self.stats.deletes += 1
        except Exception as exc:
            with self._lock:
                self.stats.errors += 1
            logger.warning("SafeCache.delete error key=%s: %s", key, type(exc).__name__)

    def delete_prefix(self, prefix: str) -> bool:
        """Delete every entry whose key starts with ``prefix``. False if that failed:
        some of them may still be there."""
        self._look_again()
        try:
            self._backend.delete_prefix(prefix)
        except Exception as exc:
            with self._lock:
                self.stats.errors += 1
            logger.warning("SafeCache.delete_prefix error prefix=%s: %s", prefix, type(exc).__name__)
            return False
        return self._is_the_one_wanted()

    def clear(self) -> bool:
        """Empty the cache. False if that failed: what was in it may still be there."""
        self._look_again()
        try:
            self._backend.clear()
        except Exception as exc:
            with self._lock:
                self.stats.errors += 1
            logger.warning("SafeCache.clear error: %s", type(exc).__name__)
            return False
        return self._is_the_one_wanted()

    def _is_the_one_wanted(self) -> bool:
        """Whether what was just emptied is all there is. While memory stands in for a cache
        that cannot be reached, that one keeps what it has, and serves it when it is back."""
        if self._wanted is None:
            return True
        logger.warning("What was to be deleted from the cache may still be in the one that cannot be reached")
        return False

    # ------------------------------------------------------------------ #
    # Introspection
    # ------------------------------------------------------------------ #

    def __len__(self) -> int:
        try:
            return len(self._backend)
        except Exception as exc:
            with self._lock:
                self.stats.errors += 1
            logger.warning("SafeCache.len error, counted as empty: %s", type(exc).__name__)
            return 0
