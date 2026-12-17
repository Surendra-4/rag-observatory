"""Build the configured cache backend, always wrapped in :class:`SafeCache`."""

from __future__ import annotations

from typing import Optional

from src.cache.memory import MemoryCache
from src.cache.null import NullCache
from src.cache.safe import CacheStats, SafeCache
from src.config import CacheSettings, get_settings
from src.logging_setup import get_logger

logger = get_logger(__name__)


def make_cache(
    settings: Optional[CacheSettings] = None,
    stats: Optional[CacheStats] = None,
) -> SafeCache:
    """Never fails on a bad connection: an unreachable Redis falls back to memory."""
    cfg = settings if settings is not None else get_settings().cache
    if cfg.backend == "none":
        return SafeCache(NullCache(), stats=stats)
    if cfg.backend == "redis":
        from src.cache.redis_cache import RedisCache

        try:
            return SafeCache(RedisCache(url=cfg.redis_url, default_ttl_s=cfg.ttl_seconds), stats=stats)
        except Exception as exc:
            logger.warning(
                "Redis cache unavailable at %s (%s); falling back to in-memory cache", cfg.redis_url, exc,
            )
    return SafeCache(MemoryCache(default_ttl_s=cfg.ttl_seconds, max_entries=10_000), stats=stats)
