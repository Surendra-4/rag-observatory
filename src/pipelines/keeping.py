"""
How the tables of :mod:`src.pipelines` and :mod:`src.evaluation` hold what people typed and what their files say.

A body is packed and then sealed with the server's key (:mod:`src.sealing`), so that a copy of the database cannot be
read on its own. It is bound to its row and column, and does not open in another. Without ``RAG_SECRET_KEY``, as on
one's own computer, it is packed only. The hosted site always has a key.
"""

from __future__ import annotations

import json
import zlib
from typing import Any, Optional

from src.sealing import Unsealable, passage_sealer

#: In front of a body that is not sealed. A sealed one begins with its version, which is never 0.
_PLAIN = b"\x00"


def closed(row: str, column: str, value: Any) -> bytes:
    """``value``, which JSON can write, as it is stored in ``column`` ("test_sets.head") of the row with the key
    ``row``. Put every part of the key into that: ``f"{user_id}:{id}"``."""
    return closed_bytes(row, column, json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8", "surrogatepass"))


def opened(row: str, column: str, stored: bytes) -> Optional[Any]:
    """What :func:`closed` was given. None if it does not open: another key, or it was changed. Leave such a row
    alone, because the right key may come back, and say that it cannot be read."""
    data = opened_bytes(row, column, stored)
    try:
        return None if data is None else json.loads(data.decode("utf-8", "surrogatepass"))
    except ValueError:
        return None


def closed_bytes(row: str, column: str, data: bytes) -> bytes:
    packed, sealer = zlib.compress(data, 6), passage_sealer()
    return _PLAIN + packed if sealer is None else sealer.seal(packed, row, column)


def opened_bytes(row: str, column: str, stored: bytes) -> Optional[bytes]:
    body, sealer = bytes(stored), passage_sealer()
    try:
        if body.startswith(_PLAIN):
            return zlib.decompress(body[1:])
        return None if sealer is None else zlib.decompress(sealer.open(body, row, column))
    except (Unsealable, zlib.error):
        return None


def stand_in(name: str) -> str:
    """What stands in a column for the id of a document, or for the hash of a text. Both are worked out from the words
    of a file, so whoever has a copy of the database could try a guess at them. The same name has the same one."""
    sealer = passage_sealer()
    return name if sealer is None else sealer.row_id(name)
