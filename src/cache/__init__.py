"""Cache layer: null / in-memory / Redis backends behind :class:`SafeCache`,
so a cache failure degrades to a miss and never breaks a retrieval."""

from src.cache.factory import make_cache
from src.cache.keys import CacheKeys
from src.cache.memory import MemoryCache
from src.cache.null import NullCache
from src.cache.safe import CacheStats, SafeCache

__all__ = [
    "CacheKeys",
    "CacheStats",
    "MemoryCache",
    "NullCache",
    "SafeCache",
    "make_cache",
]
