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
    """Never fails on a bad connection: memory takes the place of an unreachable Redis
    until that can be reached (see :class:`SafeCache`)."""
    cfg = settings if settings is not None else get_settings().cache
    if cfg.backend == "none":
        return SafeCache(NullCache(), stats=stats)
    if cfg.backend == "redis":
        from src.cache.redis_cache import RedisCache

        def connect() -> RedisCache:
            return RedisCache(url=cfg.redis_url, default_ttl_s=cfg.ttl_seconds)

        try:
            return SafeCache(connect(), stats=stats)
        except Exception as exc:
            # Neither the address nor the error text: both can hold the password.
            logger.warning(
                "Redis cache unavailable (%s); falling back to in-memory cache until it can be reached", type(exc).__name__,
            )
            return SafeCache(_memory(cfg), stats=stats, wanted=connect)
    return SafeCache(_memory(cfg), stats=stats)


def _memory(cfg: CacheSettings) -> MemoryCache:
    return MemoryCache(default_ttl_s=cfg.ttl_seconds, max_entries=10_000)
