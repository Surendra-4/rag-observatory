"""The name an uploaded file is saved under, made from what the client sent.

A client may send any string as a file name: a whole path, ``..``, control
characters, or more bytes than a file system allows in one name. The result is
written under a temporary folder and is the name people see in their library,
so it keeps everything an ordinary name has (spaces, accents, other scripts,
several dots) and its suffix, which decides how the file is read.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Optional

# Most file systems allow 255 bytes in one name, however many characters that is.
NAME_BYTES = 255
# A suffix longer than this is not a file type: it is cut with the rest.
SUFFIX_BYTES = 16
FALLBACK = "upload.bin"

_TRAILING = re.compile(r"[\s.]+$")


def safe_filename(sent: Optional[str]) -> str:
    """A name that is safe to write in a folder: one component, never ``.``
    or ``..``, never empty, and at most :data:`NAME_BYTES` bytes in UTF-8."""
    name = (sent or "").replace("\\", "/").rsplit("/", 1)[-1]
    # Control characters (NUL among them) and lone surrogates, which no file system takes.
    name = "".join(ch for ch in name if unicodedata.category(ch) not in ("Cc", "Cs"))
    # Spaces at either end are slips; dots at the end are dropped by Windows, and
    # without them neither "." nor ".." can remain.
    name = _TRAILING.sub("", name.lstrip())
    if not name:
        return FALLBACK
    if len(name.encode("utf-8")) <= NAME_BYTES:
        return name
    stem, dot, suffix = name.rpartition(".")
    if not stem or len(suffix.encode("utf-8")) + 1 > SUFFIX_BYTES:
        stem, dot, suffix = name, "", ""
    room = NAME_BYTES - len((dot + suffix).encode("utf-8"))
    # Cut on a character boundary: "ignore" drops a character split in two.
    return stem.encode("utf-8")[:room].decode("utf-8", "ignore") + dot + suffix
