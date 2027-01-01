"""What the tests of ``src/pipelines/{store,sets,make,run}.py`` stand on: a server with a real library and no model, and
simple stand-ins for every part that other packages write.

The library is the product's own (``RAGPipeline``, files in the database), with vectors made from words
(``standins.WordVectors``) in place of those of a model. A process of its own can start the same (:func:`library_alone`),
which is how two servers on one database are tried.
"""

from __future__ import annotations

import json
import re
import sys
import time
from typing import Any, Dict, List, Optional, Sequence, Union

import numpy as np
import pytest

from src.config import get_settings
from src.pipelines import make, registry
from src.pipelines.contracts import MEANING, WORDS, Cuts, Hit, PassageSet, Piece, Segment, Sending, SourceFile, ink
from src.pipelines.spec import Cleaning, Cutting, Searching, Sent
from src.rrf import rrf_with_ranks
from tests.pipelines.standins import CountedWords, WordVectors, by_meaning, by_words, put_in_place, sending

SHORT = {"cutting": {"by": "length", "size": 200, "overlap": 0}}  # needs a set of its own
LONGER = {"cutting": {"by": "length", "size": 300, "overlap": 0}}
LONGEST = {"cutting": {"by": "length", "size": 400, "overlap": 0}}


class WordEmbedder:
    """Stands in for ``src.embedder.Embedder``."""

    device, dimension, query_prefix, passage_prefix = "cpu", WordVectors.numbers, "", ""

    def __init__(self, model_name: Optional[str] = None, **_: Any) -> None:
        self.model_name, self.normalize = model_name or "all-MiniLM-L6-v2", True

    def encode(self, texts: Union[str, Sequence[str]], **_: Any) -> np.ndarray:
        return WordVectors()([texts] if isinstance(texts, str) else list(texts))


# ---- What `texts` and `cuts` give ---- #

#: The pages of a file by the id of its document, where a test says them. Any other file is its passages, a page each.
PAGES: Dict[str, List[str]] = {}


def segments_of(library: Any, doc_id: str, cleaning: Cleaning, *, viewer: Any) -> Optional[SourceFile]:
    found = library.document_passages(viewer, doc_id)
    if found is None:
        return None
    document, records = found
    pages = PAGES.get(doc_id) or [record["text"] for record in records]
    segments, start = [], 0
    for number, text in enumerate(pages, 1):
        segments.append(Segment(doc_id, number, text, start, (), "text"))
        start += len(ink(text))
    facts = {"name": document["document_name"], "kind": "text", "added_at": document["added_at"], "labels": ()}
    return SourceFile(doc_id, document["document_name"], facts, "read", tuple(segments))


def cut_up(segment: Segment, cutting: Cutting, vectorise: Any) -> Cuts:
    """Whole words up to ``cutting.size`` characters, without an overlap. By meaning: the same, after a vector of each sentence."""
    if cutting.by == "meaning":
        vectorise(re.split(r"(?<=\.)\s+", segment.text))
    pieces: List[Piece] = []
    words: List[str] = []
    at = 0
    for word in [*segment.text.split(), None]:
        if words and (word is None or len(" ".join([*words, word])) > cutting.size):
            text = " ".join(words)
            pieces.append(Piece(text, at, at + len(ink(text)), segment.headings))
            at, words = at + len(ink(text)), []
        if word is not None:
            words.append(word)
    return Cuts(pieces)


def _pieces(segment: Segment, cutting: Cutting, vectorise: Any) -> List[Piece]:
    """What one way of cutting gives, which is the pieces alone: ``src.pipelines.cutting:cut_up`` puts them into ``Cuts``."""
    return cut_up(segment, cutting, vectorise).pieces


def in_the_text(text: str) -> Dict[str, Any]:
    years = tuple(int(year) for year in re.findall(r"\b(?:19|20)\d\d\b", text))
    return {"years": years} if years else {}


# ---- What `search` gives ---- #


def look_by_words(passages: PassageSet, question: str, vector: np.ndarray, rows: np.ndarray, searching: Searching) -> List[Hit]:
    return by_words(passages, question, rows, searching.k1, searching.b)[:searching.shortlist]


def look_by_meaning(passages: PassageSet, question: str, vector: np.ndarray, rows: np.ndarray, searching: Searching) -> List[Hit]:
    return by_meaning(passages, question, rows)[:searching.shortlist]


def by_place(lists: Dict[str, List[Hit]], searching: Searching) -> List[Hit]:
    fused = rrf_with_ranks({name: [hit.row for hit in lists[name]] for name in (MEANING, WORDS) if name in lists}, k=searching.constant)
    return [Hit(entry["item"], entry["score"], entry["ranks"]) for entry in fused]


def choose(
    hits: List[Hit], passages: PassageSet, rows: np.ndarray, sent: Sent, cutting: Cutting, vector: Optional[np.ndarray],
) -> List[Sending]:
    return [sending(passages, hit.row) for hit in hits if rows[hit.row]][:sent.count]


class Parts:
    """The stand-ins that are in place, for a test to look at: which texts got a vector."""

    def __init__(self) -> None:
        self.vectors = WordVectors()

    @property
    def made(self) -> List[str]:
        return self.vectors.made

    def paths(self) -> Dict[str, Any]:
        return {
            registry.SEGMENTS_OF.path: segments_of,
            registry.CUT_UP.path: cut_up,
            registry.IN_FRONT.path: lambda piece, name, vectors: f"{name}\n{piece.text}",
            registry.VECTORISE.path: lambda model: self.vectors,
            "src.embedding_models:ready": lambda option: True,
            registry.WORD_INDEX.path: CountedWords,
            "src.pipelines.searching.look:words": look_by_words,
            "src.pipelines.searching.look:meaning": look_by_meaning,
            "src.pipelines.searching.merge:by_place": by_place,
            "src.pipelines.searching.merge:by_score": by_place,
            "src.pipelines.choosing:choose": choose,
            "src.pipelines.facts:in_the_text": in_the_text,
            **{f"src.pipelines.cutting.{way}:cut": _pieces for way in ("length", "sentences", "breaks", "headings", "meaning")},
        }


def put_all_in_place(monkeypatch: pytest.MonkeyPatch) -> Parts:
    parts = Parts()
    monkeypatch.setattr(make, "_ends_a_part", lambda piece: False)  # so that a part is always eight passages, or the rest
    for path, part in parts.paths().items():
        put_in_place(monkeypatch, path, part)
    return parts


def library_alone(monkeypatch: pytest.MonkeyPatch) -> Any:
    """A ``RAGPipeline`` over the files that are in the database, as another server has it."""
    import src.rag_pipeline as rag_pipeline

    monkeypatch.setattr(rag_pipeline, "Embedder", WordEmbedder)
    return rag_pipeline.RAGPipeline(settings=get_settings())


def words(count: int, first: int = 0) -> str:
    """A text of so many different words of eight characters: 25 of them, with the spaces, are a piece of ``SHORT``... or a
    little less, since a piece takes whole words up to 200 characters."""
    return " ".join(f"w{number:07d}" for number in range(first, first + count))


# ---- Another server: a process of its own on the same database ---- #


def _serve() -> None:
    """Do what each line of the input says, and answer with a line. Settings come with the environment."""
    from src.db.session import session_scope
    from src.pipelines import store
    from src.pipelines.contracts import Refused
    from src.pipelines.spec import upgrade

    monkeypatch = pytest.MonkeyPatch()
    parts = put_all_in_place(monkeypatch)
    library = library_alone(monkeypatch)
    limits = library.settings.pipelines

    def until_it_ends(user: str, id_: str) -> str:
        for _ in range(10_000):
            slice_ = make.make(library, user, id_)
            if slice_.state in ("ready", "no_room") or slice_.wait_s > 60:  # until tomorrow
                return slice_.state
            if slice_.state == "wait":  # for the other server
                time.sleep(0.05)
        return "it never ends"

    def save(user: str, name: str) -> Any:
        try:
            with session_scope() as db:
                return store.save(db, user, name, upgrade({}), limits.per_account).id
        except Refused as exc:
            return exc.code

    def change(user: str, id_: str, rev: int, name: str) -> Any:
        try:
            with session_scope() as db:
                return store.change(db, user, id_, rev, name=name).rev
        except Refused as exc:
            return exc.code

    print("here", flush=True)
    for line in sys.stdin:
        ask = json.loads(line)
        PAGES.update(ask.pop("pages"))  # what the test says of its files
        did: Any = {"make": until_it_ends, "save": save, "change": change}[ask.pop("do")]
        answers = [did(**one) for one in ask["each"]]
        print(json.dumps({"answers": answers, "made": parts.made}), flush=True)


if __name__ == "__main__":
    _serve()
