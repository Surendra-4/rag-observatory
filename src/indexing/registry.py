"""
IndexRegistry — the catalog of named :class:`IndexProfile` entities.

Persisted to ``<project_root>/var/index_registry.json``. Tracks:

* every registered index by name,
* which one is currently *active* (the index retrieval reads from).

Thread-safe (RLock). The registry stores only metadata — the actual vector
data lives under ``indices/<name>/`` and is owned by the IndexManager.

Index names are validated to a filesystem-safe charset so a name always maps
1:1 to a directory without escaping the indices root.
"""

from __future__ import annotations

import json
import os
import re
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, List, Optional

from src.indexing.profile import IndexProfile
from src.logging_setup import get_logger

logger = get_logger(__name__)

REGISTRY_VERSION = 1
_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


class IndexRegistryError(ValueError):
    """Raised for invalid names, duplicates, or missing indexes."""


class IndexBusyError(IndexRegistryError):
    """Raised when an index cannot be changed now because it is being built or
    imported: trying again once that has finished may work."""


def validate_index_name(name: str) -> str:
    """Return ``name`` if it's a safe index id, else raise.

    Allowed: starts alphanumeric; up to 64 chars of ``[A-Za-z0-9._-]``. This
    bans path separators and ``..`` so a name can never escape the indices
    root directory.
    """
    if not isinstance(name, str) or not _NAME_RE.match(name):
        raise IndexRegistryError(
            f"Invalid index name {name!r}: must match {_NAME_RE.pattern}"
        )
    if name in (".", ".."):  # defensive — already excluded by the regex
        raise IndexRegistryError(f"Invalid index name {name!r}")
    return name


class IndexRegistry:
    """Thread-safe catalog of named index profiles + active pointer."""

    def __init__(self, path: Optional[Path] = None):
        if path is None:
            from src.config import get_settings

            path = Path(get_settings().app.project_root) / "var" / "index_registry.json"
        self.path = Path(path)
        self._lock = threading.RLock()
        self._profiles: Dict[str, IndexProfile] = {}
        self._active: Optional[str] = None
        self._load()

    # ------------------------------------------------------------------ #
    # Queries
    # ------------------------------------------------------------------ #

    def list_profiles(self) -> List[IndexProfile]:
        with self._lock:
            return list(self._profiles.values())

    def names(self) -> List[str]:
        with self._lock:
            return list(self._profiles.keys())

    def exists(self, name: str) -> bool:
        with self._lock:
            return name in self._profiles

    def get(self, name: str) -> IndexProfile:
        with self._lock:
            if name not in self._profiles:
                raise IndexRegistryError(f"No such index: {name!r}")
            return self._profiles[name]

    @property
    def active_name(self) -> Optional[str]:
        with self._lock:
            return self._active

    # ------------------------------------------------------------------ #
    # Mutations
    # ------------------------------------------------------------------ #

    def register(self, profile: IndexProfile, *, make_active: bool = False,
                 overwrite: bool = False) -> IndexProfile:
        validate_index_name(profile.name)
        with self._lock:
            if profile.name in self._profiles and not overwrite:
                raise IndexRegistryError(f"Index {profile.name!r} already exists")
            with self._saved():
                self._profiles[profile.name] = profile
                if make_active or self._active is None:
                    self._active = profile.name
            return profile

    def set_active(self, name: str) -> IndexProfile:
        with self._lock:
            if name not in self._profiles:
                raise IndexRegistryError(f"No such index: {name!r}")
            profile = self._profiles[name]
            last_used = profile.last_used
            try:
                with self._saved():
                    self._active = name
                    profile.touch()
            except BaseException:
                profile.last_used = last_used
                raise
            return profile

    def remove(self, name: str) -> IndexProfile:
        with self._lock:
            if name not in self._profiles:
                raise IndexRegistryError(f"No such index: {name!r}")
            with self._saved():
                profile = self._profiles.pop(name)
                if self._active == name:
                    # Pick any remaining index as active, else None.
                    self._active = next(iter(self._profiles), None)
            return profile

    def remove_many(self, names: Iterable[str]) -> List[IndexProfile]:
        """Remove every listed index that exists, in one save.

        As in :meth:`remove`, a removed active index hands over to any
        remaining one, else None: never to a name that is gone.
        """
        with self._lock:
            wanted = [n for n in dict.fromkeys(names) if n in self._profiles]
            if not wanted:
                return []
            with self._saved():
                removed = [self._profiles.pop(n) for n in wanted]
                if self._active not in self._profiles:
                    self._active = next(iter(self._profiles), None)
            return removed

    def record_metrics(self, profile: IndexProfile, metrics: Dict[str, Any]) -> bool:
        """Store measured numbers on ``profile`` if it is still the registered one.

        Returns ``False``, changing nothing, when the index was deleted (or
        replaced by another of the same name) in the meantime: measuring must
        never bring an index back or make it active. If saving fails, memory
        is rolled back so it never disagrees with the file.
        """
        with self._lock:
            if self._profiles.get(profile.name) is not profile:
                return False
            previous = profile.metrics
            profile.metrics = metrics
            try:
                self._persist()
            except Exception:
                profile.metrics = previous
                raise
            return True

    # ------------------------------------------------------------------ #
    # Persistence
    # ------------------------------------------------------------------ #

    @contextmanager
    def _saved(self) -> Iterator[None]:
        """Save the change made in the block; if saving fails, put memory back
        as it was (entries, their order, and the active name), so memory never
        claims what the file does not hold. The caller holds ``self._lock``."""
        profiles, active = dict(self._profiles), self._active
        try:
            yield
            self._persist()
        except BaseException:
            self._profiles.clear()
            self._profiles.update(profiles)
            self._active = active
            raise

    def _persist(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": REGISTRY_VERSION,
            "active": self._active,
            "profiles": {n: p.to_dict() for n, p in self._profiles.items()},
        }
        tmp = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)

    def _load(self) -> None:
        if not self.path.exists():
            return
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except Exception as exc:
            logger.warning("Failed to read index registry (starting empty): %s", exc)
            return
        if data.get("version") != REGISTRY_VERSION:
            logger.warning("Index registry version mismatch; ignoring file.")
            return
        profiles = data.get("profiles", {})
        for name, pd in profiles.items():
            try:
                self._profiles[name] = IndexProfile.from_dict(pd)
            except Exception as exc:
                logger.warning("Skipping malformed index profile %r: %s", name, exc)
        active = data.get("active")
        if active in self._profiles:
            self._active = active
        elif self._profiles:
            self._active = next(iter(self._profiles))
