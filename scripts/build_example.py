"""
Build the worked example on the public home page with the real pipeline.

The four texts in ``frontend/src/content/example/sources`` go through the code
that every added file goes through, and five questions go through every step of
an answer, set up as on the hosted site but with the second reading switched
on. So the example shows only what the product does.

Written by hand are the table of space missions and, below, the sources of the
texts and the answers. No chat model is asked. Each sentence of an answer names
the words it rests on, and the build stops when no passage sent for that
question has them.

    python scripts/fetch_models.py
    python scripts/build_example.py

It writes ``library.json`` and ``questions.json`` beside the texts, and
``frontend/public/example/vectors.f32``; ``frontend/src/lib/example/types.ts``
says what is in them. ``tests/test_example_data.py`` fails when they are out of
date: after a change to the texts, the questions, the chunker, the models, the
prompt or a search setting.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, Iterator, List, NamedTuple, Sequence, Tuple
from unittest.mock import patch

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))  # a script finds only the modules beside it

from src.api.schemas import AskRequest
from src.config import OLD_PREFIX, PREFIX, Settings, reset_settings_cache
from src.db.session import init_db, reset_engine
from src.providers import ChatModelConfig
from src.providers.base import ChatNote
from src.providers.openai_compat import GroqProvider
from src.rag_pipeline import RAGPipeline

CONTENT = ROOT / "frontend" / "src" / "content" / "example"
PUBLIC = ROOT / "frontend" / "public"
SOURCES = CONTENT / "sources"
LIBRARY = CONTENT / "library.json"
QUESTIONS_WORKED = CONTENT / "questions.json"
VECTORS = PUBLIC / "example" / "vectors.f32"

# As on the hosted site: its store compares a question with every vector, and
# its models are the ones scripts/fetch_models.py downloads.
HOSTED = {"RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "false"}

#: Passages sent on for an answer: what the product sends unless told otherwise.
SENT_ON: int = AskRequest.model_fields["k_docs"].default

DOCUMENTS: List[Dict[str, Any]] = [
    {
        "document_name": "galileo-notes.md",
        "kind": "notes",
        "title": "The Sidereal Messenger",
        "author": "Galileo Galilei",
        "year": 1610,
        "edition": "Translated by Edward Stafford Carlos, London 1880. Project Gutenberg 46036.",
        "source": "https://www.gutenberg.org/cache/epub/46036/pg46036.txt",
        "extract": "The paragraphs on the telescope, the Moon, the Milky Way and the first nights at Jupiter. "
                   "Footnotes, side notes and drawings are left out.",
    },
    {
        "document_name": "verne-moon-novel.txt",
        "kind": "book",
        "title": "From the Earth to the Moon",
        "author": "Jules Verne",
        "year": 1865,
        "edition": "Translated by Lewis Mercier and Eleanor E. King, 1873. Project Gutenberg 83.",
        "source": "https://www.gutenberg.org/cache/epub/83/pg83.txt",
        "extract": "Chapters 4, 23 and 25. Three misprints are corrected.",
    },
    {
        "document_name": "apollo-11-report.txt",
        "kind": "report",
        "title": "Apollo 11 Mission Report",
        "author": "NASA, Manned Spacecraft Center",
        "year": 1971,
        "edition": "NASA SP-238",
        "source": "https://ntrs.nasa.gov/citations/19710015566",
        "extract": "Sections 1 to 3 and parts of section 4, the pilots' report, read from the scanned pages. "
                   "Tables, figures and footnotes are left out.",
    },
    {
        "document_name": "space-missions.csv",
        "kind": "table",
        "title": "Space missions, 1957 to 2026",
        "author": "The RAG Observatory",
        "year": 2026,
        "edition": "Written for this example from public facts.",
        "source": "https://nssdc.gsfc.nasa.gov/nmc/",
        "extract": "120 launches. Every fact was checked on NASA's own pages: its spacecraft catalog, its mission "
                   "pages and its news. Dates are in universal time, so a few are a day off the local date.",
    },
]


class Sentence(NamedTuple):
    """One sentence of an answer, without its full stop, and the words in the
    passages it rests on, word for word: each becomes a citation."""

    says: str
    rests_on: Tuple[str, ...]


class Question(NamedTuple):
    id: str
    text: str
    answer: Tuple[Sentence, ...]


# The first one opens the home page: the two searches have no passage in common.
QUESTIONS: List[Question] = [
    Question("food", "What food did they take to the Moon?", (
        Sentence(
            "Barbicane supplied them with rations for a year: preserved meats and vegetables, "
            "pressed to the smallest possible size",
            ("sufficient rations for a year. These consisted of preserved meats and vegetables, "
             "reduced by strong hydraulic pressure to the smallest possible dimensions",),
        ),
        Sentence(
            "They also had brandy, and water enough for two months",
            ("supplied with brandy, and took water enough for two months",),
        ),
        Sentence(
            "Another passage mentions a lunar module crew's first meal on the moon, but not what it was",
            ("they ate their first meal on the moon",),
        ),
    )),
    Question("sleep", "How did the astronauts sleep on the Moon?", (
        Sentence(
            "Mostly badly: the Lunar Module Pilot slept fitfully for perhaps 2 hours, and the Commander did not sleep at all",
            ("The Lunar Module Pilot estimated that he slept fitfully for perhaps 2 hours, "
             "and the Commander did not sleep at all",),
        ),
        Sentence(
            "Their positions were not the problem: in the reduced gravity, the floor and the engine cover were both quite comfortable",
            ("body positioning was not a problem. Because of the reduced gravity, the positions on the floor "
             "and on the engine cover were both quite comfortable",),
        ),
        Sentence(
            "The Command Module Pilot, whose sleep was timed to match the lunar module crew's, "
            "trusted the experts on duty in the Mission Control Center and slept soundly",
            ("The sleep period was timed to coincide with that of the lunar module crew so that radio silence "
             "could be observed. The Command Module Pilot had complete trust in the various systems experts "
             "on duty in the Mission Control Center and therefore was able to sleep soundly",),
        ),
    )),
    Question("voyager", "When was Voyager 1 launched, and on which rocket?", (
        Sentence(
            "Voyager 1 was launched on 5 September 1977, on a Titan IIIE-Centaur",
            ("Voyager 1 | 5 September 1977 | Titan IIIE-Centaur",),
        ),
        Sentence(
            "It passed Jupiter in March 1979 and Saturn in November 1980",
            ("Passed Jupiter in March 1979 and Saturn in November 1980",),
        ),
    )),
    Question("water", "Is there water on the Moon?", (
        Sentence(
            "Yes, in small amounts: India's Chandrayaan-1, launched on 22 October 2008, found water on the surface of the Moon",
            ("Chandrayaan-1 | 22 October 2008 | PSLV | India | Moon | Found small amounts of water on the surface of the Moon",),
        ),
        Sentence(
            "In another passage, travelers carry water for two months, confident from astronomical observations "
            "that the moon's surface has no lack of it",
            ("took water enough for two months, being confident, from astronomical observations, "
             "that there was no lack of water on the moon’s surface",),
        ),
    )),
    Question("milky-way", "What is the Milky Way made of?", (
        Sentence(
            "Stars: seen through a telescope, it is nothing else but a mass of innumerable stars planted together in clusters",
            ("the Galaxy is nothing else but a mass of innumerable stars planted together in clusters",),
        ),
        Sentence(
            "The writer says that this settles the old disputes about its nature",
            ("all the disputes which have tormented philosophers through so many ages are exploded at once",
             "to have got rid of disputes about the Galaxy or Milky Way"),
        ),
    )),
]


@contextmanager
def example_pipeline() -> Iterator[RAGPipeline]:
    """The product's own pipeline with the four texts added, on a database that
    is gone afterwards. It has the product's settings, whatever this machine is
    set to, and leaves those as they were."""
    others = {name: value for name, value in os.environ.items() if not name.upper().startswith((PREFIX, OLD_PREFIX))}
    with (
        tempfile.TemporaryDirectory() as folder,
        patch.dict(Settings.model_config, env_file=None),
        patch.dict(os.environ, {**others, **HOSTED, "DATABASE_URL": f"sqlite:///{folder}/example.db"}, clear=True),
    ):
        reset_settings_cache()
        reset_engine()
        try:
            init_db()
            # The product starts with the second reading switched off; the example shows it.
            pipeline = RAGPipeline(index_dir=folder, enable_reranker=True)
            pipeline.ingest_files([SOURCES / document["document_name"] for document in DOCUMENTS], fail_fast=True)
            yield pipeline
        finally:
            reset_engine()
            reset_settings_cache()


def describe_library(pipeline: RAGPipeline) -> Dict[str, Any]:
    """The files and their passages, in the order of the vectors."""
    passages = [
        {
            "chunk_id": record["chunk_id"],
            "doc_id": record["metadata"]["document_id"],
            **{key: record["metadata"].get(key) for key in ("document_name", "chunk_index", "page_number")},
            "chars": len(record["text"]),
            "text": record["text"],
        }
        for record in pipeline.chunk_records
    ]
    documents = []
    for document in DOCUMENTS:
        own = [passage for passage in passages if passage["document_name"] == document["document_name"]]
        documents.append({"doc_id": own[0]["doc_id"], **document, "chunk_count": len(own)})
    return {
        "model": pipeline.embedder.model_name,
        "dimension": pipeline.embedder.dimension,
        "count": len(passages),
        "normalized": pipeline.settings.embedder.normalize,
        "vectors": f"/{VECTORS.relative_to(PUBLIC).as_posix()}",
        "chunk_size": pipeline.chunker.chunk_size,
        "overlap": pipeline.chunker.overlap,
        "documents": documents,
        "passages": passages,
    }


def passage_vectors(pipeline: RAGPipeline) -> np.ndarray:
    vectors = pipeline.get_corpus_embeddings([record["chunk_id"] for record in pipeline.chunk_records])
    return np.asarray(vectors, dtype="<f4")


def work_through(pipeline: RAGPipeline, question: Question) -> Dict[str, Any]:
    """What the pipeline does for a question, as it records it for someone who
    asks to see the steps, and the answer written from what it finds."""
    text = question.text
    steps = pipeline.new_steps(text, SENT_ON)
    searched = pipeline.standalone_question(text, (), steps)
    # Named one by one, as on the hosted site, where a search never leaves the files a person may read.
    files = {record["metadata"]["document_id"] for record in pipeline.chunk_records}
    sent = pipeline.search(searched, k=SENT_ON, document_ids=files, steps=steps)
    steps.ran("prompt", messages=_messages(pipeline.with_history(text, ()), [result["text"] for result in sent]))
    steps.ran("answer", ended="complete")

    answer, citations = _cited(question, sent)
    recorded = {**steps.to_dict(timings=False), **steps.part("prompt", "answer")}
    vector = recorded["meaning_search"].pop("question_vector")  # the page has it beside the steps
    return {
        "id": question.id,
        "question": text,
        "answer": answer,
        "citations": citations,
        "vector_b64": vector["vectors_b64"],
        # Scores to six digits: the ones after that differ from machine to machine.
        "steps": json.loads(json.dumps(recorded), parse_float=lambda digits: round(float(digits), 6)),
    }


def _messages(question: str, passages: List[str]) -> List[Dict[str, str]]:
    """What the answer route has a chat model read, as the steps of an answer show
    it: by the note that a provider takes of its request, which goes nowhere here.
    The provider only decides where they go; Groq's takes them as they are."""
    provider, note = GroqProvider(ChatModelConfig(provider="groq"), api_key="none"), ChatNote()
    with patch("requests.request", return_value=SimpleNamespace(status_code=200)):
        next(provider.stream_generate(question, passages, note=note))
    return note.messages


def _cited(question: Question, sent: Sequence[Dict[str, Any]]) -> Tuple[str, List[Dict[str, Any]]]:
    """The answer with the numbers of its passages, and the words each number stands for."""
    sentences: List[str] = []
    citations: List[Dict[str, Any]] = []
    for sentence in question.answer:
        numbers: List[str] = []
        for quote in sentence.rests_on:
            rank = next((rank for rank, result in enumerate(sent, 1) if quote in result["text"]), None)
            if rank is None:
                raise SystemExit(f"{question.text!r}: no passage sent on has the words {quote!r}. Write its answer again.")
            citations.append({"rank": rank, "chunk_id": sent[rank - 1]["chunk_id"], "quote": quote})
            if f"[{rank}]" not in numbers:
                numbers.append(f"[{rank}]")
        sentences.append(f"{sentence.says} {''.join(numbers)}.")
    return " ".join(sentences), citations


def build() -> Dict[Path, bytes]:
    """Every file of the example, by where it goes."""
    with example_pipeline() as pipeline:
        return {
            LIBRARY: _json(describe_library(pipeline)),
            QUESTIONS_WORKED: _json([work_through(pipeline, question) for question in QUESTIONS]),
            VECTORS: passage_vectors(pipeline).tobytes(),
        }


def _json(value: Any) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=1) + "\n").encode()


def main() -> None:
    for path, content in build().items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        print(f"{path.relative_to(ROOT)}: {len(content):,} bytes")


if __name__ == "__main__":
    main()
