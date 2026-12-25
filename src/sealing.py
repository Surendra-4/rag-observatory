"""
Sealing stored passages and conversations, so that a copy of the database cannot
be read on its own.

AES-256-GCM, with a key derived (HKDF-SHA256) from ``RAG_SECRET_KEY`` under a
label of its own: the provider-key store uses that secret as well, and the two
must not share a key. A sealed value is::

    version (1 byte) | key id (4 bytes) | nonce (12 bytes) | ciphertext and tag

Each value gets a fresh random nonce. The header, the column and the row are
the associated data, so a value moved to another row or column does not open.
The key id, derived from the secret under yet another label, tells "sealed with
another key" apart from "changed in the database"; it says nothing about the key.

A passage's id is a hash of its text and its document, so its row is stored
under :meth:`Sealer.row_id` instead: an HMAC of the id under a key of its own.
It is the same for the same id, so the row can still be found and is still
unique, but without the key it cannot be worked out from a guess at the text.

This hides nothing from whoever runs the server: it holds the key.
"""

from __future__ import annotations

import hashlib
import hmac
import os
from typing import Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from src.config import secret_key

VERSION = 2  # 2: bound to the row id as stored, which is keyed
HEADER_BYTES = 5  # the version and the key id, in front of every sealed value
# These three texts must never change, whatever the product is called. The keys are
# derived from them, so everything a server has sealed so far would stop opening.
_KEY_LABEL = b"vectorflow-rag stored passages: key"
_KEY_ID_LABEL = b"vectorflow-rag stored passages: key id"
_ROW_ID_LABEL = b"vectorflow-rag stored passages: row id"
_NONCE_BYTES = 12
_TAG_BYTES = 16


class Unsealable(Exception):
    """A sealed value that does not open: changed, cut short, or of an unknown version."""


class OtherKey(Unsealable):
    """A value sealed with a key other than this server's."""


def _derive(secret: bytes, label: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=None, info=label).derive(secret)


class Sealer:
    """Seals and opens values with one secret."""

    def __init__(self, secret: str):
        raw = secret.encode("utf-8")
        self._aead = AESGCM(_derive(raw, _KEY_LABEL, 32))
        self._header = bytes([VERSION]) + _derive(raw, _KEY_ID_LABEL, 4)
        self._row_key = _derive(raw, _ROW_ID_LABEL, 32)

    def row_id(self, chunk_id: str) -> str:
        """What a sealed row stores in place of ``chunk_id``: 64 hex digits."""
        return hmac.new(self._row_key, chunk_id.encode("utf-8"), hashlib.sha256).hexdigest()

    def _context(self, row: str, column: str) -> bytes:
        # Column names are fixed and hold no NUL, so the row id cannot shift into them.
        return self._header + column.encode("ascii") + b"\x00" + row.encode("utf-8")

    def seal(self, data: bytes, row: str, column: str) -> bytes:
        nonce = os.urandom(_NONCE_BYTES)
        return self._header + nonce + self._aead.encrypt(nonce, data, self._context(row, column))

    def sealed_here(self, start: bytes) -> bool:
        """Whether the sealed value that begins with ``start``, its first
        HEADER_BYTES, was sealed with this key. Answered without the rest of it."""
        return start[:HEADER_BYTES] == self._header

    def open(self, sealed: bytes, row: str, column: str) -> bytes:
        """The value sealed for ``row`` and ``column``. Raises :class:`OtherKey`
        or :class:`Unsealable` instead of returning anything else."""
        size = len(self._header)
        if len(sealed) < size + _NONCE_BYTES + _TAG_BYTES or sealed[0] != VERSION:
            raise Unsealable("not a sealed value of a known version")
        if sealed[:size] != self._header:
            raise OtherKey("sealed with another key")
        nonce, body = sealed[size:size + _NONCE_BYTES], sealed[size + _NONCE_BYTES:]
        try:
            return self._aead.decrypt(nonce, body, self._context(row, column))
        except InvalidTag:
            raise Unsealable("changed since it was sealed") from None


def passage_sealer() -> Optional[Sealer]:
    """A sealer for this server's ``RAG_SECRET_KEY``, or ``None`` when it has none."""
    secret = secret_key()
    return Sealer(secret) if secret else None
