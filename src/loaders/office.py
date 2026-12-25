"""Opening a Word or Excel file, which is a zip of XML, without unpacking more than its size allows for."""

from __future__ import annotations

import io
import zipfile
from pathlib import Path
from typing import Optional

from src.loaders.base import TOO_MUCH_WORK, LoaderError

#: How much a file may unpack into: this many bytes, and so many more for each byte of it. The
#: XML of a large sheet shrinks to a twentieth or so. 9 MB of one row over and over shrink to 23 KB.
UNPACKED_BYTES, UNPACKED_PER_BYTE = 10_000_000, 100
#: How much of the zip may be read in all once it has been looked over, as a multiple of its size: each
#: part is read once or twice. A workbook can name one part as the sheet of a thousand names.
READ_BYTES, READ_PER_BYTE = 16_000, 3
#: What Office packs with. The others that ``zipfile`` knows unpack a whole block at once, however large.
PACKED_WITH = (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
#: How far into a part its first element may begin.
PROLOG_BYTES = 4096


class OfficeFile(io.FileIO):
    """The file, opened for reading once it has been looked over. Counts what is read of it."""

    def __init__(self, path: Path):
        super().__init__(str(path), "rb")
        try:
            size = path.stat().st_size
            self._left: Optional[int] = None
            _look_over(self, UNPACKED_BYTES + UNPACKED_PER_BYTE * size)
            self._left = READ_BYTES + READ_PER_BYTE * size
        except BaseException:
            self.close()
            raise

    def read(self, size: int = -1, /) -> bytes:  # type: ignore[override]
        data = super().read(size) or b""
        if self._left is not None:
            self._left -= len(data)
            if self._left < 0:
                raise LoaderError(TOO_MUCH_WORK)
        return data


def _look_over(file: OfficeFile, most: int) -> None:
    """Raise :class:`LoaderError` for a zip that no program of Office has written, and that would be costly to read."""
    with zipfile.ZipFile(file) as package:
        parts = package.infolist()
        # No more of a part is ever unpacked than it says it has.
        if sum(part.file_size for part in parts) > most or any(part.compress_type not in PACKED_WITH for part in parts):
            raise LoaderError(TOO_MUCH_WORK)
        for part in parts:
            if part.filename.lower().endswith((".xml", ".rels")) and not part.flag_bits & 0x1:
                with package.open(part) as xml:
                    if _declares_a_document_type(xml.read(PROLOG_BYTES)):
                        raise LoaderError(TOO_MUCH_WORK)
    file.seek(0)


def _declares_a_document_type(start: bytes) -> bool:
    """Whether an XML part has a DOCTYPE, or may have one further on. Office never writes one, and the
    entities it can declare are how a few lines of XML become gigabytes."""
    if start.startswith((b"\xff\xfe", b"\xfe\xff")) or b"\x00" in start[:4]:
        text = start.decode("utf-16-be" if start[:1] in (b"\xfe", b"\x00") else "utf-16-le", "replace")
    else:
        text = start.decode("latin-1")
    at = text.find("<")
    while at >= 0:
        if text.startswith("<?", at):
            end = text.find("?>", at)
        elif text.startswith("<!--", at):
            end = text.find("-->", at + 4)
        else:
            return text.startswith("<!", at)
        at = text.find("<", end) if end >= 0 else -1
    return len(start) == PROLOG_BYTES  # nothing but remarks so far
