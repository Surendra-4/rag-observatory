"""What someone is told of a file that was not added, or not stored a second time: each on
its own, whatever came of the files sent with it, and in words for people."""

from __future__ import annotations

import logging
import zipfile
from pathlib import Path
from typing import Any, Dict, Iterator, Tuple

import pytest
from fastapi.testclient import TestClient

import src.config as config
from src.api.app import create_app
from src.api.dependencies import get_pipeline
from src.api.not_added import why_not_added
from src.config import Settings, reset_settings_cache
from src.db.session import reset_engine
from src.loaders import LoaderError, default_registry
from src.rag_pipeline import RAGPipeline

API = "/api/v1"
MINE = "-".join(["made", "up", "word"])  # what everyone here signs up with


@pytest.fixture
def rag(tmp_path) -> RAGPipeline:
    return RAGPipeline(index_dir=str(tmp_path / "library"), settings=Settings(), enable_cache=False)


@pytest.fixture
def server(rag, tmp_path, monkeypatch) -> Iterator[TestClient]:
    """A server with accounts, the first of which is the admin's."""
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/accounts.db")
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(tmp_path))
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    reset_settings_cache()
    reset_engine()
    rag.settings = config.get_settings()
    app = create_app(init_pipeline=False)
    app.dependency_overrides[get_pipeline] = lambda: rag
    try:
        with TestClient(app) as client:
            yield client
    finally:
        reset_engine()
        reset_settings_cache()


def _join(client: TestClient, name: str) -> Dict[str, str]:
    r = client.post(f"{API}/auth/signup", json={"email": f"{name}@example.com", "password": MINE})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture
def admin(server) -> Dict[str, str]:
    return _join(server, "admin")


@pytest.fixture
def member(server, admin) -> Dict[str, str]:
    return _join(server, "member")


def _add(client: TestClient, who: Dict[str, str], *files: Tuple[str, Any], **form: Any) -> Dict[str, Any]:
    sent = [("files", (name, text if isinstance(text, bytes) else text.encode())) for name, text in files]
    r = client.post(f"{API}/ingest/files", headers=who, files=sent, data=form)
    assert r.status_code == 200, r.text
    return r.json()


def _names(client: TestClient, who: Dict[str, str]) -> set:
    return {d["document_name"] for d in client.get(f"{API}/documents", headers=who).json()["documents"]}


BOOK = "\n\n".join(f"Chapter {n}. " + f"The ship passed island {n} and turned to the north again. " * 9 for n in range(30))


# --------------------------------------------------------------------------- #
# No room for one of them
# --------------------------------------------------------------------------- #


def test_a_file_without_room_keeps_no_other_out(server, rag, member):
    """Three files chosen at once: none was added, because one of them was a book."""
    rag.settings.ingestion.max_chunks_per_user = 4
    told = _add(server, member, ("Tides.txt", "The tide turns twice a day."), ("Book.txt", BOOK), ("Gulls.txt", "Gulls nest on cliffs."))
    assert (told["successes"], told["chunks"]) == (["Tides.txt", "Gulls.txt"], 2)
    [book] = told["failures"]
    assert book["path"] == "Book.txt" and book["reason"].startswith("There is not enough room for this file")
    assert (told["incomplete"], told["already_here"], told["technical"]) == ([], [], [])
    assert _names(server, member) == {"Tides.txt", "Gulls.txt"} and len(rag.chunk_records) == 2


def test_a_book_alone_is_refused_like_a_file_that_cannot_be_read(server, rag, member):
    """In the same answer, so that the files behind it in the line go on."""
    rag.settings.ingestion.max_chunks_per_user = 4
    told = _add(server, member, ("Book.txt", BOOK))
    assert (told["successes"], told["chunks"], [f["path"] for f in told["failures"]]) == ([], 0, ["Book.txt"])
    assert rag.chunk_records == []


def test_each_is_measured_beside_those_before_it(server, rag, member):
    rag.settings.ingestion.max_chunks_per_user = 2
    files = [(f"{n}.txt", f"Lighthouse {n} flashes {n} times.") for n in "1234"]
    told = _add(server, member, *files)
    assert (told["successes"], [f["path"] for f in told["failures"]]) == (["1.txt", "2.txt"], ["3.txt", "4.txt"])
    # What is stored already takes no more room, so it is not refused beside a full library.
    again = _add(server, member, files[0], files[3])
    assert ([h["path"] for h in again["already_here"]], [f["path"] for f in again["failures"]]) == (["1.txt"], ["4.txt"])


def test_a_library_is_replaced_by_what_fits_and_not_by_nothing(server, rag, admin):
    _add(server, admin, ("Old.txt", "An old map of the harbour."))
    rag.settings.ingestion.max_chunks = 2
    told = _add(server, admin, ("Book.txt", BOOK), reset="true")
    assert (told["successes"], told["chunks_replaced"], _names(server, admin)) == ([], 0, {"Old.txt"})
    told = _add(server, admin, ("Book.txt", BOOK), ("New.txt", "A new map of the harbour."), reset="true")
    assert (told["successes"], _names(server, admin)) == (["New.txt"], {"New.txt"})


def test_with_fail_fast_nothing_is_stored(rag, tmp_path):
    rag.settings.ingestion.max_chunks = 3
    paths = [tmp_path / "a.txt", tmp_path / "b.txt"]
    paths[0].write_text("Terns fly far.")
    paths[1].write_text(BOOK)
    with pytest.raises(ValueError, match="not enough room"):
        rag.ingest_files(paths, fail_fast=True)
    assert rag.chunk_records == []


# --------------------------------------------------------------------------- #
# The same text again
# --------------------------------------------------------------------------- #


def test_a_copy_is_told_with_the_file_that_holds_its_text(server, member):
    _add(server, member, ("Tides.txt", "The tide turns twice a day."))
    told = _add(server, member, ("Copy of tides.txt", "The tide turns twice a day."), ("Gulls.txt", "Gulls nest on cliffs."))
    assert (told["chunks"], told["failures"]) == (1, [])
    [copy] = told["already_here"]
    assert (copy["path"], copy["document_name"]) == ("Copy of tides.txt", "Tides.txt")
    assert server.get(f"{API}/documents/{copy['doc_id']}/passages", headers=member).status_code == 200
    assert _names(server, member) == {"Tides.txt", "Gulls.txt"}


def test_of_two_copies_sent_together_one_is_added(server, member):
    told = _add(server, member, ("One.txt", "Seals bark."), ("Two.txt", "Seals bark."))
    assert (told["chunks"], [(h["path"], h["document_name"]) for h in told["already_here"]]) == (1, [("One.txt", "Two.txt")])
    assert _names(server, member) == {"Two.txt"}


def test_one_path_given_twice_is_one_file(rag, tmp_path):
    path = tmp_path / "Tides.txt"
    path.write_text("The tide turns twice a day.")
    told = rag.ingest_files([path, path])
    assert (len(told["successes"]), told["chunks"], [h["path"] for h in told["already_here"]]) == (2, 1, [str(path)])


def test_what_another_person_has_is_not_given_away(server, admin, member):
    _add(server, admin, ("Diary.txt", "I saw a whale today."))
    told = _add(server, member, ("Mine.txt", "I saw a whale today."))
    assert (told["chunks"], told["already_here"]) == (1, [])


def test_pasted_text_that_is_here_already_is_told_too(server, member):
    def paste(*texts):
        body = {"documents": list(texts), "metadatas": [{"document_name": f"Note {n}"} for n, _ in enumerate(texts)]}
        return server.post(f"{API}/ingest/text", headers=member, json=body).json()

    assert paste("Terns fly far.")["already_here"] == []
    told = paste("Auks dive deep.", " ", "Terns fly far.", "Auks dive deep.")
    assert [(h["path"], h["document_name"]) for h in told["already_here"]] == [("text:0", "Note 3"), ("text:2", "Note 0")]


# --------------------------------------------------------------------------- #
# Files that cannot be read
# --------------------------------------------------------------------------- #


def _old_office(part: str) -> bytes:
    """A file as Office made them before 2007, with one part of this name. Files with a password are such ones too."""
    start = bytearray(1536)
    start[:8] = bytes.fromhex("d0cf11e0a1b11ae1")
    start[30:32] = (9).to_bytes(2, "little")  # sectors of 512 bytes, and the list of parts is in the first
    name = part.encode("utf-16-le")
    start[512 + 128:512 + 128 + len(name)] = name
    return bytes(start)


def _zip(folder: Path, *names: str) -> bytes:
    path = folder / "made.zip"
    with zipfile.ZipFile(path, "w") as package:
        for name in names:
            package.writestr(name, "x")
    return path.read_bytes()


def _locked_pdf(folder: Path) -> bytes:
    from pypdf import PdfWriter

    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    writer.encrypt("open sesame", algorithm="RC4-128")
    path = folder / "made.pdf"
    with open(path, "wb") as out:
        writer.write(out)
    return path.read_bytes()


LOCKED = "It is protected with a password, so it could not be read. Save a copy without the password, and add that."
DAMAGED = (
    "It may be damaged, or only a part of it may have arrived. "
    "Open it in the program it was made with, save it again, and add that."
)


@pytest.mark.parametrize("name, make, told", [
    ("a.docx", b"Only words.", "Its name ends in .docx, but it seems to be plain text. Change the ending to .txt, and add it again."),
    ("a.docx", b"%PDF-1.7\n1 0 obj", "Its name ends in .docx, but it seems to be a PDF. Change the ending to .pdf, and add it again."),
    ("a.pdf", b"\x89PNG\r\n\x1a\n\0\0", "Its name ends in .pdf, but it seems to be a picture. Paste the text that is in it, or add the document it was made from."),
    ("a.xlsx", _old_office("Workbook"), "Its name ends in .xlsx, but it seems to be an older kind of Excel file (.xls). Open it in Excel, save it as .xlsx, and add that."),
    ("a.docx", _old_office("EncryptedPackage"), LOCKED),
    ("a.pdf", _locked_pdf, LOCKED),
    ("a.docx", lambda folder: _zip(folder, "[Content_Types].xml", "xl/workbook.xml"), "Its name ends in .docx, but it seems to be an Excel file. Change the ending to .xlsx, and add it again."),
    ("a.docx", lambda folder: _zip(folder, "holiday.jpg"), "Its name ends in .docx, but it seems to be an archive with files packed into it. Unpack it, and add the files that are in it."),
    ("a.docx", lambda folder: _zip(folder, "[Content_Types].xml", "word/document.xml"), f"It could not be read as a Word file. {DAMAGED}"),
    ("a.pdf", b"%PDF-1.7\n1 0 obj\n<< /Type /Cat", f"It could not be read as a PDF. {DAMAGED}"),
    ("password.pdf", b"%PDF-1.7\n1 0 obj", f"It could not be read as a PDF. {DAMAGED}"),
    ("a.docx", b"", "It is empty: there is nothing in it. If there should be, copy or download it again."),
    ("a.db", b"<!DOCTYPE html><html>Sign in", "Its name ends in .db, but it seems to be a web page. If you downloaded it, the site may have wanted you to sign in first: try again there. Or paste the text."),
    ("a.json", b'{"a": 1,\n "b": }', "It is not valid JSON: there is a mistake on line 2, at character 7. Correct it and add it again, or change the ending to .txt to add it as plain text."),
], ids=lambda value: value if isinstance(value, str) and len(value) < 9 else "")
def test_a_file_that_cannot_be_read_is_told_in_plain_words(rag, tmp_path, name, make, told):
    path = tmp_path / name
    path.write_bytes(make if isinstance(make, bytes) else make(tmp_path))
    [failure] = rag.ingest_files([path])["failures"]
    why = why_not_added(failure["path"], failure["reason"], called=name)
    assert why.reason == told
    assert why.technical and str(tmp_path) not in why.technical


@pytest.mark.parametrize("raw, told", [
    ("FileNotFoundError: [Errno 2] No such file or directory: '/data/Bill.pdf'", "There is no file at /data/Bill.pdf on the server. Check the path for a typing mistake."),
    ("PermissionError: [Errno 13] Permission denied: '/data/Bill.pdf'", "The server is not allowed to read /data/Bill.pdf."),
    ("IsADirectoryError: [Errno 21] Is a directory: '/data/Bill.pdf'", "/data/Bill.pdf is a folder. Give the path of each file in it."),
    ("OSError: [Errno 5] Input/output error", "The server could not open /data/Bill.pdf (input/output error)."),
    ("LoaderError: Bill.pdf is 125829120 bytes; exceeds max_file_size_bytes=33554432", "Bill.pdf is 120 MB. This server takes files up to 32 MB."),
    ("LoaderError: It took too long to read, so it was not added.", "It took too long to read, so it was not added."),
])
def test_what_the_system_says_is_told_with_the_path_as_it_was_typed(raw, told):
    assert why_not_added("/data/Bill.pdf", raw).reason == told


def test_every_kind_that_is_read_can_be_named(tmp_path):
    """No loader passes on what its library said in a way that is not known here."""
    for loader in default_registry("eng")._loaders:
        for ending in loader.extensions:
            path = tmp_path / f"file{ending}"
            path.write_bytes(bytes(range(256)))
            try:
                loader.read(path, _Everything())
            except LoaderError as exc:
                why = why_not_added(path, f"LoaderError: {exc}", called=path.name)
                assert "Error" not in why.reason and ": " not in why.reason.partition("JSON:")[0], (ending, why)


class _Everything:
    chars = 10**9

    def take(self, chars: int = 0) -> None:
        pass

    def row(self, values) -> str:
        return " | ".join(map(str, values))


def test_what_the_program_said_is_for_the_admin_and_not_for_the_log(server, admin, member, caplog):
    broken = ("Accounts.json", b'{"secret": hunter2}')
    with caplog.at_level(logging.DEBUG):
        theirs, own = _add(server, member, broken), _add(server, admin, broken)
    assert theirs["technical"] == [] and theirs["failures"] == own["failures"]
    assert own["technical"] == [{"path": "Accounts.json", "reason": "Invalid JSON in Accounts.json: Expecting value: line 1 column 12 (char 11)"}]
    assert "Accounts" not in caplog.text and "Expecting" not in caplog.text and "hunter2" not in caplog.text
