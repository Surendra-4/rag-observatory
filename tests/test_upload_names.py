"""Any name a client sends becomes one that is safe to write in a folder."""

from __future__ import annotations

from pathlib import Path

import pytest

from src.api.upload_names import FALLBACK, NAME_BYTES, safe_filename


@pytest.mark.parametrize("sent", [
    "Report 2024.pdf", "café — notes.md", "日本語のファイル.txt", "Q3 report.v2.final.docx",
    "a.tar.gz", ".hidden.txt", "it's (1) [draft] #2.txt",
])
def test_ordinary_names_are_kept_as_they_are(sent):
    assert safe_filename(sent) == sent


@pytest.mark.parametrize("sent, kept", [
    ("../../etc/passwd", "passwd"),
    ("C:\\Users\\ann\\Q3 report.pdf", "Q3 report.pdf"),
    ("folder/sub\\notes.md", "notes.md"),
    ("a\x00b.txt", "ab.txt"),
    ("tab\there\n.txt", "tabhere.txt"),
    ("\ud800notes.txt", "notes.txt"),
    ("  padded.txt  ", "padded.txt"),
    ("ends in dots.txt...", "ends in dots.txt"),
])
def test_only_the_last_part_of_a_path_is_kept_without_control_characters(sent, kept):
    assert safe_filename(sent) == kept


@pytest.mark.parametrize("sent", [None, "", ".", "..", "a/..", "a\\..", "...", " . ", "\x00", "dir/", "/"])
def test_a_name_with_nothing_usable_in_it_becomes_the_fallback(sent):
    assert safe_filename(sent) == FALLBACK


@pytest.mark.parametrize("sent", [
    "ü" * 251 + ".txt",          # 255 characters, 506 bytes
    "x" * 200 + "é" * 55,        # no suffix at all
    "数" * 300 + ".pdf",
    "a" * 1000 + ".markdown",
])
def test_a_long_name_is_cut_to_what_a_file_system_allows_and_keeps_its_suffix(sent, tmp_path):
    name = safe_filename(sent)
    assert len(name.encode("utf-8")) <= NAME_BYTES
    assert Path(name).suffix == Path(sent).suffix
    assert sent.startswith(name[: -len(Path(sent).suffix) or None])
    (tmp_path / name).write_bytes(b"written")  # the file system takes it


def test_a_suffix_too_long_to_be_a_file_type_is_cut_with_the_rest():
    name = safe_filename("a." + "x" * 300)
    assert len(name.encode("utf-8")) <= NAME_BYTES and name.startswith("a.xxx")
