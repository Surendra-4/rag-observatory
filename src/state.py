"""
Small pieces of persistent state (runtime settings, encrypted API keys).

Kept in JSON files on a normal machine, or in the accounts database when
``settings.storage`` is ``"database"`` — for hosts without a lasting disk, where
several instances may run at once. Every database write bumps a version, so
other instances can notice a change with one cheap query.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, Optional, Protocol

from sqlalchemy import select

from src.db.models import AppState
from src.db.session import session_scope

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

CORPUS = "corpus"
RUNTIME_CONFIG = "runtime_config"
SECRETS = "secrets"
VECTORS = "vectors"  # see DatabaseVectorStore.note_model


class State(Protocol):
    shared: bool  # True when another process may change it behind our back

    def read(self) -> Optional[Dict[str, Any]]: ...

    def write(self, data: Dict[str, Any]) -> None: ...


class FileState:
    """A JSON file, replaced atomically. ``private`` makes it owner-only (0600)."""

    shared = False

    def __init__(self, path: Path, private: bool = False):
        self.path = Path(path)
        self.private = private

    def read(self) -> Optional[Dict[str, Any]]:
        return json.loads(self.path.read_text(encoding="utf-8")) if self.path.exists() else None

    def write(self, data: Dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
        if self.private:
            os.chmod(tmp, 0o600)
        os.replace(tmp, self.path)


class DatabaseState:
    """One row of the ``app_state`` table."""

    shared = True

    def __init__(self, key: str):
        self.key = key

    def read(self) -> Optional[Dict[str, Any]]:
        with session_scope() as db:
            row = db.get(AppState, self.key)
            return dict(row.value) if row else None

    def write(self, data: Dict[str, Any]) -> None:
        with session_scope() as db:
            bump_version(db, self.key, data)


def bump_version(db: "Session", key: str, value: Optional[Dict[str, Any]] = None) -> int:
    """Record a change to ``key`` inside the caller's transaction."""
    row = db.get(AppState, key, with_for_update=True)
    if row is None:
        row = AppState(key=key, version=0, value={})
        db.add(row)
    row.version += 1
    if value is not None:
        row.value = value
    db.flush()
    return row.version


def versions() -> Dict[str, int]:
    """Current version of every piece of shared state."""
    with session_scope() as db:
        return {key: version for key, version in db.execute(select(AppState.key, AppState.version))}
