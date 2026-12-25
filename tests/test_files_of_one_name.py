"""Files that have the same name, sent together: each is added, and the answer names each.

It happens with files from different folders, because a browser sends their names alone.
"""

from __future__ import annotations

import os
import tempfile

import pytest

import tests.test_add_again as add_again
from tests.test_add_again import API, CAMELS, OTTERS, _answer, _finished, _library, _signup

serve = add_again.serve  # its fixture

PENGUINS = "Penguins live in Antarctica and eat fish."
each_way = pytest.mark.parametrize("storage, background", [
    ("database", False), ("local", False), ("local", True),  # the hosted site has no background
], ids=["hosted", "local", "local-in-the-background"])


@pytest.fixture(autouse=True)
def waiting_room(tmp_path, monkeypatch):
    """Where uploads are kept until they are read."""
    folder = tmp_path / "waiting"
    folder.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(folder))
    return folder


def _send(client, who, background, *files):
    answer = _answer(client.post(
        f"{API}/ingest/files", headers=who, data={"reset": "false", "background": str(background).lower()},
        files=[("files", file) for file in files],
    ))
    if not background:
        return answer
    job = _finished(client, who, f"{API}/ingest/jobs/{answer['job']['job_id']}")
    assert job["files"] == [name for name, _ in files]
    return job["result"]


@each_way
def test_files_of_one_name_sent_together_are_all_added(serve, storage, background, waiting_room):
    client = serve(storage)
    _, ann = _signup(client, "admin"), _signup(client, "ann")
    texts = [CAMELS, OTTERS, PENGUINS]

    result = _send(client, ann, background, *(("Notes.txt", text.encode()) for text in texts))

    assert (result["successes"], result["failures"], result["chunks"]) == (["Notes.txt"] * 3, [], 3)
    assert [(r["text"], r["metadata"]["document_name"]) for r in _library(client).chunk_records] == [
        (text, "Notes.txt") for text in texts] or storage == "local"  # ChromaDB gives them back in another order
    assert sorted(r["text"] for r in _library(client).chunk_records) == sorted(texts)
    assert _answer(client.get(f"{API}/documents", headers=ann))["total_documents"] == 3
    assert os.listdir(waiting_room) == []


@each_way
def test_of_two_files_of_one_name_the_one_that_cannot_be_read_does_not_take_the_other_along(serve, storage, background):
    client = serve(storage)
    _, ann = _signup(client, "admin"), _signup(client, "ann")
    unreadable = b"%PDF-1.7 and then nothing a reader could use"
    for files in ([("Notes.txt", CAMELS.encode()), ("Notes.pdf", unreadable), ("Notes.pdf", unreadable)],
                  [("Notes.pdf", unreadable), ("Notes.txt", OTTERS.encode()), ("Notes.txt", b"")]):
        result = _send(client, ann, background, *files)
        assert result["successes"][0] == "Notes.txt" and result["chunks"] == 1
        failed = [failure["path"] for failure in result["failures"]]
        assert sorted(result["successes"] + failed) == sorted(name for name, _ in files)
        assert not any("/" in failure["reason"] for failure in result["failures"])
    assert sorted(r["text"] for r in _library(client).chunk_records) == sorted([CAMELS, OTTERS])
