"""Passages that begin inside a word: how the server tells them, and that every answer with passages says so.

The texts are cut by the chunker of the version before, copied here as it was, and by today's.
"""

from __future__ import annotations

import json
import re
from types import SimpleNamespace
from typing import Any, Dict, List

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.api.first_words import begin_inside_a_word, cut_inside_a_word
from src.chunker import TextChunker
from src.config import reset_settings_cache
from src.db.session import reset_engine
from src.rag_pipeline import RAGPipeline

API = "/api/v1"
MINE = "-".join(["made", "up", "word"])

SLEEP = (
    "Rereading a chapter makes it feel familiar, and it is easy to take that for knowing it. "
    "A test shows what is missing while there is still time to learn it. "
    "Sleep helps the brain keep what was learnt during the day, and a short night undoes some of that. "
    "The best gap between two sessions grows with the time until the exam. "
    "In 1885 Hermann Ebbinghaus measured how fast he forgot 2,300 made-up syllables. "
    "Most of the loss came within the first hour, and little of it after the second day. "
) * 3
TABLE = "\n".join(f"Orbiter {n} | launched {1960 + n} | 4,{300 + n} photographs | returned to Earth" for n in range(40)) + "."


def _cut_before(text: str, size: int = 300, overlap: int = 50) -> List[str]:
    """``TextChunker.chunk_text`` as it was until December 2026."""
    chunks, curr = [], ""
    for sentence in filter(None, re.split(r"(?<=[.!?])\s+|(?<=[。！？])\s*", text)):
        if len(curr) + len(sentence) > size and curr:
            chunks.append(curr.strip())
            curr = curr[-overlap:] + " " + sentence
        else:
            curr += " " + sentence
    return [*chunks, curr.strip()]


def _begins_in_a_word(text: str, passage: str) -> bool:
    """By the text itself: the place where the passage begins in it has a letter in front."""
    at = " ".join(text.split()).find(" ".join(passage.split())[:45])
    assert at >= 0
    return at > 0 and not " ".join(text.split())[at - 1].isspace()


def test_it_finds_those_of_the_version_before_and_no_other():
    chunks = _cut_before(SLEEP)
    found = [cut_inside_a_word(before, text) for before, text in zip(chunks, chunks[1:])]
    assert found == [_begins_in_a_word(SLEEP, text) for text in chunks[1:]]
    assert any(found) and not all(found)  # some of them happen to begin at a word


@pytest.mark.parametrize("text", [SLEEP, TABLE, "记忆需要睡眠，考试可以帮助学习。" * 60, "0123456789abcdef" * 90, "word " * 400])
def test_none_that_todays_version_cut_is_taken_for_one(text):
    chunks = TextChunker(chunk_size=300, overlap=50).cut(text)
    assert len(chunks) > 3
    assert [text for before, text in zip(chunks, chunks[1:]) if cut_inside_a_word(before, text)] == []


@pytest.mark.parametrize("before, text", [
    ("The list ends with a banana", "a new page begins here, with other words."),  # one letter in common is chance
    ("", "sleep helps memory, and a test does too."),
    ("Something else altogether, on another page.", "sleep helps memory, and a test does too."),
    ("it was all of this and no more than this", "it was all of this and no more than this, and then some."),  # nothing stands before it
])
def test_neighbours_that_share_no_overlap_say_nothing(before, text):
    assert cut_inside_a_word(before, text) is False


def _library(**documents: List[str]) -> SimpleNamespace:
    """A pipeline that has these documents, "secret" for nobody."""
    stored: Dict[str, List[Dict[str, Any]]] = {
        doc_id: [{"chunk_id": f"{doc_id}-{n}", "text": text, "metadata": {"document_id": doc_id, "chunk_index": n}} for n, text in enumerate(texts)]
        for doc_id, texts in documents.items()
    }
    return SimpleNamespace(document_passages=lambda viewer, doc_id: ({}, stored[doc_id]) if doc_id in stored and doc_id != "secret" else None)


def _of(doc_id: str, n: Any) -> Dict[str, Any]:
    return {"chunk_id": f"{doc_id}-{n}", "doc_id": doc_id, "chunk_index": n}


def test_only_what_was_asked_about_and_may_be_read_is_looked_at():
    old = _cut_before(SLEEP)
    cut = [n for n in range(1, len(old)) if cut_inside_a_word(old[n - 1], old[n])]
    library = _library(old=old, new=TextChunker(chunk_size=300, overlap=50).cut(SLEEP), secret=old)
    every = [_of(doc_id, n) for doc_id in ("old", "new", "secret", "gone") for n in range(len(old))]
    assert begin_inside_a_word(library, "ann", every) == {f"old-{n}" for n in cut}
    assert begin_inside_a_word(library, "ann", [_of("old", cut[0])]) == {f"old-{cut[0]}"}
    odd = [{"chunk_id": None, "doc_id": None, "chunk_index": None}, {"text": "?"}, _of("old", None), _of("old", 0)]
    assert begin_inside_a_word(library, "ann", odd) == set()


def test_a_file_stored_in_two_cuts_is_judged_by_either():
    old = _cut_before(SLEEP)
    n = next(n for n in range(1, len(old)) if cut_inside_a_word(old[n - 1], old[n]))
    library = _library(old=old)
    _, records = library.document_passages("ann", "old")
    records.insert(0, {"chunk_id": "x", "text": "Of another cut.", "metadata": {"document_id": "old", "chunk_index": n - 1}})
    assert begin_inside_a_word(library, "ann", [_of("old", n)]) == {f"old-{n}"}


# --------------------------------------------------------------------------- #
# Every answer that passages come with
# --------------------------------------------------------------------------- #


class _Model:
    name, model, config, capabilities = "scripted", "scripted", None, SimpleNamespace(label="Scripted")

    def stream_generate(self, prompt, context=None, max_tokens=512, temperature=0.7, note=None):
        yield "It helps [1]."

    def generate(self, prompt, context=None, max_tokens=512, temperature=0.7, note=None):
        return "It helps [1]."


@pytest.fixture(scope="module")
def library(tmp_path_factory):
    """A server with a file from before, cut as it was then, and one that was added today."""
    root = tmp_path_factory.mktemp("first_words")
    with pytest.MonkeyPatch.context() as env:
        for name, value in {
            "DATABASE_URL": f"sqlite:///{root}/accounts.db", "RAG_AUTH__REQUIRED": "true", "RAG_AUTH__JWT_SECRET": "t" * 48,
            "RAG_LIMITS__ENABLED": "false", "RAG_APP__PROJECT_ROOT": str(root),
            "RAG_CHUNKER__CHUNK_SIZE": "300", "RAG_CHUNKER__OVERLAP": "50",
        }.items():
            env.setenv(name, value)
        reset_settings_cache()
        reset_engine()
        app = create_app(init_pipeline=False)
        try:
            with TestClient(app) as client:
                pipeline = app.state.pipeline = RAGPipeline(index_dir=str(root / "idx"))
                pipeline.llm = _Model()
                account = client.post(f"{API}/auth/signup", json={"email": "ann@example.com", "password": MINE}).json()
                client.headers["Authorization"] = f"Bearer {account['access_token']}"

                def add(name: str, text: str) -> None:
                    r = client.post(f"{API}/ingest/text", json={"documents": [text], "metadatas": [{"document_name": name}], "reset": False})
                    assert r.status_code == 200, r.text

                with pytest.MonkeyPatch.context() as before:
                    before.setattr(TextChunker, "cut", lambda self, text: _cut_before(text, self.chunk_size, self.overlap))
                    add("Before", SLEEP)
                add("Today", SLEEP.replace("Sleep helps", "A good night helps"))
                yield client
        finally:
            reset_engine()
            reset_settings_cache()


def _right(passages: List[Dict[str, Any]]) -> None:
    """Each says so if it begins inside a word of its file, and they are of both files."""
    texts = {"Before": SLEEP, "Today": SLEEP.replace("Sleep helps", "A good night helps")}
    said = {name: [] for name in texts}
    for passage in passages:
        name, flag = passage["document_name"], passage.get("begins_mid_word", False)
        assert flag is _begins_in_a_word(texts[name], passage["text"]), passage["text"][:60]
        said[name].append(flag)
    assert any(said["Before"]) and said["Today"] and not any(said["Today"])


ASKED = {"query": "How does sleep help the brain keep what was learnt?", "return_steps": True}


def test_a_search_says_so_in_its_results_and_its_steps(library):
    found = library.post(f"{API}/search", json={**ASKED, "k": 20}).json()
    _right(found["results"])
    _right(list(found["steps"]["passages"].values()))
    assert "begins_mid_word" not in json.dumps([p for p in found["steps"]["passages"].values() if p["document_name"] == "Today"])


@pytest.mark.parametrize("stream", [False, True])
def test_an_answer_says_so(library, stream):
    sent = library.post(f"{API}/ask", json={**ASKED, "k_docs": 20, "stream": stream})
    if stream:
        events = [block.split("\n") for block in sent.text.strip().split("\n\n")]
        data = [(name.removeprefix("event: "), json.loads(line.removeprefix("data: "))) for name, line in events]
        sources = next(d["sources"] for name, d in data if name == "sources")
        steps = next(d["steps"] for name, d in data if name == "steps" and "passages" in d["steps"])
    else:
        sources, steps = sent.json()["sources"], sent.json()["steps"]
    _right(sources)
    _right(list(steps["passages"].values()))


def test_a_saved_conversation_says_so_on_every_device(library):
    found = library.post(f"{API}/search", json={"query": ASKED["query"], "k": 20}).json()["results"]
    sources = [{key: p[key] for key in ("chunk_id", "doc_id", "hybrid_score")} for p in found]
    turn = {"id": "turn-1", "question": "Why sleep?", "mode": "answer", "answer": "It helps [1].", "state": "done", "sources": sources}
    talk = {"id": "talk-1", "at": 1_000, "look_in": None, "turns": [turn]}
    assert library.post(f"{API}/conversations/sync", json={"have": {}, "changed": [talk]}).status_code == 200
    kept = library.post(f"{API}/conversations/sync", json={"have": {}, "changed": []}).json()["conversations"]
    _right(kept[0]["turns"][0]["sources"])
