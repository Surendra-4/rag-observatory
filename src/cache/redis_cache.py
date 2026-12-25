"""
Redis-backed cache. Values are pickled, so the Redis instance must be trusted.

Construction pings the server and raises ``ConnectionError`` when unreachable;
the factory catches that and falls back to an in-memory cache.
"""

from __future__ import annotations

import pickle
from typing import Any, Optional

from src.cache.keys import PREFIXES
from src.logging_setup import get_logger

logger = get_logger(__name__)


def _host(url: str) -> str:
    """A Redis address without the user name and password it may carry."""
    return url.split("@")[-1]


class RedisCache:
    """Cache shared across processes, scoped to the key prefixes of ``CacheKeys``."""

    backend_name = "redis"

    def __init__(
        self,
        url: str = "redis://localhost:6379/0",
        default_ttl_s: Optional[int] = None,
        socket_timeout_s: float = 2.0,
    ):
        import redis  # only needed when this backend is chosen

        self.url = url
        self.default_ttl_s = default_ttl_s
        self.client = redis.from_url(
            url, socket_timeout=socket_timeout_s, socket_connect_timeout=socket_timeout_s,
        )
        try:
            self.client.ping()
        except Exception as exc:
            # A Redis address can hold a password, and the error can quote the address.
            raise ConnectionError(f"Could not reach Redis at {_host(url)} ({type(exc).__name__})") from exc
        logger.info("RedisCache connected url=%s default_ttl=%s", _host(url), default_ttl_s)

    def get(self, key: str) -> Optional[Any]:
        raw: Any = self.client.get(key)
        return None if raw is None else pickle.loads(raw)

    def set(self, key: str, value: Any, ttl: Optional[int] = None) -> None:
        ttl_resolved = ttl if ttl is not None else self.default_ttl_s
        self.client.set(
            key, pickle.dumps(value, protocol=pickle.HIGHEST_PROTOCOL), ex=int(ttl_resolved) if ttl_resolved else None,
        )

    def delete(self, key: str) -> None:
        self.client.delete(key)

    def delete_prefix(self, prefix: str) -> None:
        # Prefixes come from ``CacheKeys``: no character of theirs is a wildcard.
        for key in self.client.scan_iter(match=f"{prefix}*"):
            self.client.delete(key)

    def clear(self) -> None:
        # Only our keys, never the whole database.
        for prefix in PREFIXES:
            self.delete_prefix(prefix)

    def __len__(self) -> int:
        return sum(1 for prefix in PREFIXES for _ in self.client.scan_iter(match=f"{prefix}*"))
