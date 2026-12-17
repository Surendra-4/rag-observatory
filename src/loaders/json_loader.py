"""JSON loader — one page of canonical, pretty-printed JSON."""

from __future__ import annotations

import json
from pathlib import Path

from src.loaders.base import BaseLoader, LoadedDocument, LoaderError


class JSONLoader(BaseLoader):
    name = "json"
    extensions = (".json",)
    mime_types = ("application/json",)

    def load(self, path: Path) -> LoadedDocument:
        path = self._resolve(path)
        try:
            parsed = json.loads(self._read_text(path))
        except json.JSONDecodeError as exc:
            raise LoaderError(f"Invalid JSON in {path}: {exc}") from exc

        # Sorted keys: cosmetically different input hashes to the same doc_id.
        pretty = json.dumps(parsed, ensure_ascii=False, indent=2, sort_keys=True)
        return self._document(path, [self._page(path, pretty, json_type=type(parsed).__name__)])
