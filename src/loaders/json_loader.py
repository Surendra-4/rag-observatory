"""JSON loader — one page of canonical, pretty-printed JSON."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from src.loaders.base import Allowance, BaseLoader, LoadedDocument, LoaderError

#: How much longer than the file its indented text may be. Each line is indented by how
#: deep it lies, so 200 KB of zeros under 900 brackets came out as 180 MB of blanks.
LONGER_BY = 20


class JSONLoader(BaseLoader):
    name = "json"
    extensions = (".json",)
    mime_types = ("application/json",)
    apart = True

    def read(self, path: Path, allowance: Allowance) -> LoadedDocument:
        raw = self._read_text(path)
        try:
            parsed = json.loads(raw)
            text = _pretty(parsed, 1_000_000 + LONGER_BY * len(raw), allowance)
        except LoaderError:
            raise
        except json.JSONDecodeError as exc:
            raise LoaderError(f"Invalid JSON in {path}: {exc}") from exc
        except RecursionError:
            raise LoaderError(f"Could not read the JSON in {path}: it is nested too deeply.") from None
        except ValueError as exc:  # Python takes 4,300 digits: the time goes up with their square
            raise LoaderError(f"Could not read the JSON in {path}: it holds a number with too many digits.") from exc

        return self._document(path, [self._page(path, text, json_type=type(parsed).__name__)])


def _pretty(parsed: Any, longest: int, allowance: Allowance) -> str:
    """``parsed`` indented, or on one line if that would make it longer than ``longest``.
    Sorted keys: cosmetically different input hashes to the same doc_id."""
    pieces, length = [], 0
    for piece in json.JSONEncoder(ensure_ascii=False, indent=2, sort_keys=True).iterencode(parsed):
        pieces.append(piece)
        length += len(piece)
        if length > longest:
            text = json.dumps(parsed, ensure_ascii=False, sort_keys=True)
            break
    else:
        text = "".join(pieces)
    allowance.take(len(text))
    return text
