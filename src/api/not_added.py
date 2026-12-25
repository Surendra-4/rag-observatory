"""Why a file was not added, in words for whoever sent it.

What reads a file says why it could not in the words of its library: "File is not a
zip file", of a Word file that is none. Here, and nowhere else, that becomes a sentence:
what the file seems to be, and what to do. What the library said goes with it for the
admin, and never into the log: it can quote what is in the file.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Dict, NamedTuple, Optional, Tuple, Union

from src.api.errors import plain_reason
from src.loaders.base import TOO_MUCH_MEMORY


class NotAdded(NamedTuple):
    reason: str
    #: What the program that read it said, where ``reason`` says it in other words.
    technical: Optional[str] = None


@dataclass(frozen=True)
class _Kind:
    """A kind of file, by what is in it."""

    name: str
    #: What the names of those that are read here end in, the usual one first.
    endings: Tuple[str, ...] = ()
    #: What to do with one that is not, or that is called something else.
    do: str = ""


_WORD = _Kind("a Word file", (".docx",))
_EXCEL = _Kind("an Excel file", (".xlsx", ".xlsm"))
_PDF = _Kind("a PDF", (".pdf",))
_SQLITE = _Kind("a SQLite database", (".db", ".sqlite", ".sqlite3"))
_TEXT = _Kind("plain text", (".txt", ".text", ".log", ".md", ".markdown", ".mdown", ".csv", ".tsv", ".json"))
_PICTURE = _Kind(
    "a picture", (".png", ".jpg", ".jpeg", ".tiff", ".tif", ".bmp", ".webp"),
    "Paste the text that is in it, or add the document it was made from.",
)
_POWERPOINT = _Kind("a PowerPoint file", do="Save it as a PDF, and add that.")
_OPEN_DOCUMENT = _Kind("a LibreOffice file", do="Save it as .docx, .xlsx or PDF, and add that.")
_OLD_WORD = _Kind("an older kind of Word file (.doc)", do="Open it in Word, save it as .docx, and add that.")
_OLD_EXCEL = _Kind("an older kind of Excel file (.xls)", do="Open it in Excel, save it as .xlsx, and add that.")
_OLD_POWERPOINT = _Kind("an older kind of PowerPoint file (.ppt)", do="Save it as a PDF, and add that.")
_RICH_TEXT = _Kind("rich text (.rtf)", do="Save it as .docx, and add that.")
_ARCHIVE = _Kind("an archive with files packed into it", do="Unpack it, and add the files that are in it.")
_WEB_PAGE = _Kind(
    "a web page", do="If you downloaded it, the site may have wanted you to sign in first: try again there. Or paste the text.",
)
_LOCKED = _Kind("locked")

_KNOWN = (_WORD, _EXCEL, _PDF, _SQLITE, _PICTURE)

#: How much is looked at of the beginning of a file, and of its end, where a zip lists what is in it.
_LOOK = 65_536
#: What files begin with.
_BEGINS: Tuple[Tuple[bytes, _Kind], ...] = (
    (b"SQLite format 3\0", _SQLITE), (b"\x89PNG", _PICTURE), (b"\xff\xd8\xff", _PICTURE), (b"GIF8", _PICTURE),
    (b"II*\0", _PICTURE), (b"MM\0*", _PICTURE), (b"{\\rtf", _RICH_TEXT),
    (b"\x1f\x8b", _ARCHIVE), (b"7z\xbc\xaf\x27\x1c", _ARCHIVE), (b"Rar!", _ARCHIVE),
)
#: What is in a zip that is more than an archive. The last is in all of Microsoft's.
_IN_A_ZIP: Tuple[Tuple[bytes, Optional[_Kind]], ...] = (
    (b"word/document", _WORD), (b"xl/workbook", _EXCEL), (b"ppt/presentation", _POWERPOINT),
    (b"application/vnd.oasis.opendocument", _OPEN_DOCUMENT), (b"[Content_Types].xml", None),
)
#: What Office's older files hold, by the names of their parts. The first is a newer one, encrypted.
_IN_AN_OLD_ONE = (
    ("EncryptedPackage", _LOCKED), ("WordDocument", _OLD_WORD), ("Workbook", _OLD_EXCEL), ("PowerPoint Document", _OLD_POWERPOINT),
)
_CONTROLS = re.compile(rb"[\x00-\x08\x0e-\x1a\x1c-\x1f]")

# "KeyError: " in front of what the pipeline passes on. Under these two a message is written for people.
_CLASS = re.compile(r"^([A-Za-z_]\w*): ")
_FOR_PEOPLE = ("LoaderError", "ValueError")
# What the loaders put in front of what their library said.
_A_LIBRARY_SAID = re.compile(
    r"Could not read (?:docx|xlsx|it:) |Could not open (?:PDF|sqlite|image) |Invalid JSON in |Malformed CSV in |Error reading sqlite "
)
_FROM_THE_SYSTEM = re.compile(r"\[(Errno|WinError) (\d+)\] ([^:]*)")
_TOO_LARGE = re.compile(r"(.*) is (\d+) bytes; exceeds max_file_size_bytes=(\d+)$", re.DOTALL)
_JSON_MISTAKE = re.compile(r": line (\d+) column (\d+) \(char \d+\)$")
_ABOUT_A_PASSWORD = re.compile(r"decrypt|encrypt|password", re.IGNORECASE)

#: What the system says of a file that it cannot open, by its number. Only the admin can name such a file.
_REFUSED: Dict[int, Callable[[str], str]] = {
    1: lambda file: f"The server is not allowed to read {file}.",
    2: lambda file: f"There is no file at {file} on the server. Check the path for a typing mistake.",
    13: lambda file: f"The server is not allowed to read {file}.",
    20: lambda file: f"There is no file at {file} on the server: a part of the path is a file and not a folder.",
    21: lambda file: f"{file} is a folder. Give the path of each file in it.",
}


def why_not_added(path: Union[str, Path], reason: str, *, called: Optional[str] = None) -> NotAdded:
    """``reason`` is what ``RAGPipeline.ingest_files`` says of the file at ``path``, which is still there.
    ``called`` is what the person knows it by, if that is not the path: an uploaded file has a name only."""
    kind = _CLASS.match(reason)
    said = plain_reason(reason, path if called is not None else None)
    if _A_LIBRARY_SAID.match(said):
        return NotAdded(_in_words(Path(path), said), said)
    refused = _FROM_THE_SYSTEM.search(said)
    if refused:
        system, number, words = refused.groups()
        file = called or str(path)
        in_words = _REFUSED.get(int(number)) if system == "Errno" or number == "2" else None
        return NotAdded(in_words(file) if in_words else f"The server could not open {file} ({words.strip().lower()}).", said)
    large = _TOO_LARGE.match(said)
    if large:
        name, size, most = large.groups()
        return NotAdded(f"{name} is {_size(int(size))}. This server takes files up to {_size(int(most))}.", said)
    if kind and kind[1] == "MemoryError":
        return NotAdded(TOO_MUCH_MEMORY, said)
    if kind is None or kind[1] in _FOR_PEOPLE:
        return NotAdded(said)
    return NotAdded(_in_words(Path(path), said), said)


def _in_words(path: Path, said: str) -> str:
    """Why the file could not be read, by what it is called and what is in it."""
    ending = path.suffix.lower()
    try:
        empty = path.stat().st_size == 0
    except OSError:
        empty = False
    if empty:
        return "It is empty: there is nothing in it. If there should be, copy or download it again."
    seems = _what_is_in(path)
    if seems is _LOCKED or (ending == ".pdf" and _ABOUT_A_PASSWORD.search(said.rpartition(": ")[2])):  # not in the file's name
        return "It is protected with a password, so it could not be read. Save a copy without the password, and add that."
    if seems is not None and ending not in seems.endings:
        do = seems.do or f"Change the ending to {seems.endings[0]}, and add it again."
        return f"Its name ends in {ending}, but it seems to be {seems.name}. {do}"
    if ending == ".json":
        mistake = _JSON_MISTAKE.search(said)
        where = f": there is a mistake on line {int(mistake[1]):,}, at character {int(mistake[2]):,}" if mistake else ""
        return f"It is not valid JSON{where}. Correct it and add it again, or change the ending to .txt to add it as plain text."
    if ending in (".csv", ".tsv"):
        return (
            "It could not be read as a table. Often a quotation mark is opened in it and never closed. "
            "Correct it and add it again, or change the ending to .txt to add it as plain text."
        )
    known = next((f" as {kind.name}" for kind in _KNOWN if ending in kind.endings), "")
    return (
        f"It could not be read{known}. It may be damaged, or only a part of it may have arrived. "
        "Open it in the program it was made with, save it again, and add that."
    )


def _what_is_in(path: Path) -> Optional[_Kind]:
    """What a file is by what is in it, or None if that cannot be told. Reads little of it, and unpacks nothing."""
    try:
        with open(path, "rb") as file:
            start = file.read(_LOOK)
            file.seek(max(0, path.stat().st_size - _LOOK))
            both = start + file.read(_LOOK)
            if start.startswith((b"PK\x03\x04", b"PK\x05\x06")):
                return next((kind for mark, kind in _IN_A_ZIP if mark in both), _ARCHIVE)
            if start.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"):  # a file system in one file
                file.seek((int.from_bytes(start[48:52], "little") + 1) << (int.from_bytes(start[30:32], "little") & 15))
                parts = file.read(4096)
                return next((kind for name, kind in _IN_AN_OLD_ONE if name.encode("utf-16-le") in parts), None)
    except OSError:
        return None
    if b"%PDF-" in start[:1024]:
        return _PDF
    if start.startswith(b"RIFF") and start[8:12] == b"WEBP":
        return _PICTURE
    for beginning, kind in _BEGINS:
        if start.startswith(beginning):
            return kind
    if start.lstrip()[:14].lower().startswith((b"<!doctype html", b"<html")):
        return _WEB_PAGE
    if not _CONTROLS.search(start):
        return _TEXT
    return _PICTURE if start.startswith(b"BM") else None


def _size(size: int) -> str:
    for unit, name in ((1024 * 1024, "MB"), (1024, "KB")):
        if size >= unit:
            return f"{size / unit:.1f}".removesuffix(".0") + f" {name}"
    return f"{size} bytes"
