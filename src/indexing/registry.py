"""
IndexRegistry — the catalog of named :class:`IndexProfile` entities.

Persisted to ``<project_root>/var/index_registry.json``. Which index answers
searches is not kept here: that is the pipeline's ``active_index_name``, which is
the default index again after a restart and after any change to the library.

Thread-safe (RLock). The registry stores only metadata — the actual vector
data lives under ``indices/named/<name>/`` and is owned by the IndexManager.

Index names are validated to a filesystem-safe charset so a name always maps
1:1 to a directory without escaping the indices root.
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Dict, Iterable, Iterator, List, Optional

from src.indexing.profile import IndexProfile
from src.logging_setup import get_logger, why_not

logger = get_logger(__name__)

REGISTRY_VERSION = 1
_NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")


class IndexRegistryError(ValueError):
    """Raised for invalid names, duplicates, or missing indexes."""


class IndexBusyError(IndexRegistryError):
    """Raised when an index cannot be used or changed now because it is being
    built: trying again once that has finished may work."""


def validate_index_name(name: str) -> str:
    """Return ``name`` if it's a safe index id, else raise.

    Allowed: starts alphanumeric; up to 64 chars of ``[A-Za-z0-9._-]``. This
    bans path separators and ``..`` so a name can never escape the indices
    root directory.
    """
    if not isinstance(name, str) or not _NAME_RE.fullmatch(name):
        raise IndexRegistryError(
            f"An index cannot be called {name!r}. Use letters (a to z), digits, dots, dashes and "
            f"underscores, starting with a letter or a digit, at most 64 in all."
        )
    return name


_LIST_UNREADABLE = "The list of the indexes built earlier could not be read, so they are missing here. Build them again."


class IndexRegistry:
    """Thread-safe catalog of named index profiles."""

    def __init__(self, path: Optional[Path] = None):
        if path is None:
            from src.config import get_settings

            path = Path(get_settings().app.project_root) / "var" / "index_registry.json"
        self.path = Path(path)
        self._lock = threading.RLock()
        self._profiles: Dict[str, IndexProfile] = {}
        # Why indexes built earlier are missing here, in words for the admin, or None.
        self.problem: Optional[str] = None
        self._unread = False  # the file holds what could not be read: see ``_set_aside``
        self._load()
        self._unread = self.problem is not None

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

    # ------------------------------------------------------------------ #
    # Mutations
    # ------------------------------------------------------------------ #

    def register(self, profile: IndexProfile, *, overwrite: bool = False) -> IndexProfile:
        validate_index_name(profile.name)
        with self._lock:
            if profile.name in self._profiles and not overwrite:
                raise IndexRegistryError(f"Index {profile.name!r} already exists")
            with self._saved():
                self._profiles[profile.name] = profile
            return profile

    def remove(self, name: str) -> IndexProfile:
        with self._lock:
            if name not in self._profiles:
                raise IndexRegistryError(f"No such index: {name!r}")
            with self._saved():
                return self._profiles.pop(name)

    def remove_many(self, names: Iterable[str]) -> List[IndexProfile]:
        """Remove every listed index that exists, in one save."""
        with self._lock:
            wanted = [n for n in dict.fromkeys(names) if n in self._profiles]
            if not wanted:
                return []
            with self._saved():
                return [self._profiles.pop(n) for n in wanted]

    def record_metrics(self, profile: IndexProfile, metrics: Dict[str, Any]) -> bool:
        """Store measured numbers on ``profile`` if it is still the registered one.

        Returns ``False``, changing nothing, when the index was deleted (or
        replaced by another of the same name) in the meantime: measuring must
        never bring an index back. If saving fails, memory is rolled back so it
        never disagrees with the file.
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
        as it was (entries and their order), so memory never claims what the
        file does not hold. The caller holds ``self._lock``."""
        profiles = dict(self._profiles)
        try:
            yield
            self._persist()
        except BaseException:
            self._profiles.clear()
            self._profiles.update(profiles)
            raise

    def _persist(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "version": REGISTRY_VERSION,
            "profiles": {n: p.to_dict() for n, p in self._profiles.items()},
        }
        tmp = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        aside = self._set_aside() if self._unread else None
        try:
            os.replace(tmp, self.path)
        except BaseException:
            if aside is not None:
                os.replace(aside, self.path)  # still what the next start has to find, and to say so
            raise
        if aside is not None:
            logger.error("The index registry that could not be read was moved to %s", aside)
            self.problem = f"{self.problem} The list that could not be read is kept on the server as {aside.name}."
        self._unread = False

    def _set_aside(self) -> Optional[Path]:
        """Move the file that could not be read out of the way of a new one, under
        a name with the time in it, and return where it is. It is never deleted:
        someone may still be able to put it right. None if it has gone meanwhile."""
        if not self.path.exists():
            return None
        name = f"{self.path.stem}.unreadable-{time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())}"
        aside, copies = self.path.with_name(f"{name}{self.path.suffix}"), 1
        while aside.exists():
            copies += 1
            aside = self.path.with_name(f"{name}-{copies}{self.path.suffix}")
        os.replace(self.path, aside)
        return aside

    def _load(self) -> None:
        if not self.path.exists():
            return
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except Exception as exc:
            logger.error("Failed to read index registry %s (starting empty): %s", self.path, why_not(exc))
            self.problem = _LIST_UNREADABLE
            return
        if data.get("version") != REGISTRY_VERSION:
            logger.error("Index registry %s is of another version; ignoring file.", self.path)
            self.problem = _LIST_UNREADABLE
            return
        profiles = data.get("profiles", {})
        skipped = []
        for name, pd in profiles.items():
            try:
                self._profiles[name] = IndexProfile.from_dict(pd)
            except Exception as exc:
                logger.error("Skipping malformed index profile %r: %s", name, why_not(exc))
                skipped.append(name)
        if skipped:
            self.problem = f"What was saved about these indexes could not be read, so they are missing here: {', '.join(skipped)}. Build them again."
