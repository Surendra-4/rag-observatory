"""What the retrieval experiments share: the product's own search over a set of files, and ways to measure it.

A ``Library`` puts files through the parts that an added file goes through: ``TextChunker`` cuts them, ``Embedder``
turns the passages into vectors, ``BM25Retriever`` indexes their words, and ``HybridRetriever`` searches and merges.
They are set up as on the hosted site (models on ONNX Runtime, a question compared with every vector it may see) and
with the product's defaults, whatever this machine is set to.

What the two searches find for a question is asked for once (``Found``), and merged by the product's own
``rrf_with_ranks`` for each number of passages, number of candidates and merge constant. ``Library.find`` holds that
against the product's own search for some of the questions, and stops if they differ.
"""

from __future__ import annotations

import hashlib
import math
import os
import time
from bisect import bisect_left, bisect_right
from concurrent.futures import ProcessPoolExecutor
from decimal import ROUND_HALF_UP, Decimal
from functools import lru_cache, partial
from multiprocessing import get_context
from pathlib import Path
from typing import Any, Callable, Dict, FrozenSet, Iterator, List, Sequence, Tuple

# Before numpy is loaded: how many threads share a product decides its last digits, and those which of two equals is first.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

import numpy as np

from scripts.findings.data import KEPT, ROOT, DataSet, Mark, Question, ink
from src.api.schemas import AskRequest
from src.bm25_retriever import BM25Retriever
from src.chunker import TextChunker
from src.config import ENGLISH_EMBEDDER_MODEL, ENGLISH_RERANKER_MODEL, BM25Settings, ChunkerSettings, RetrievalSettings
from src.embedder import Embedder
from src.hybrid_retriever import HybridRetriever
from src.reranker import CrossEncoderReranker
from src.rrf import rrf_with_ranks

# The product's defaults.
CUT, SEARCH, WORDS = ChunkerSettings(), RetrievalSettings(), BM25Settings()
SENT: int = AskRequest.model_fields["k_docs"].default  # passages an answer is written from

AT = (1, 3, 5, 10)  # how many of the first passages are looked at for a right one
DEPTH = 150  # passages that meaning search is followed down to: more than any experiment looks at
SEED = 20261224
DRAWS = 10_000  # for an interval
PROCESSES = int(os.environ.get("FINDINGS_PROCESSES") or min(10, os.cpu_count() or 1))  # at a time
OTHERS = 0.1  # the part of the processors that may be busy with something else while a time is taken
PATIENCE = int(os.environ.get("FINDINGS_PATIENCE") or 600)  # seconds to wait for that

#: The searches that are compared, by the names the product gives them.
SEARCHES = {
    "merged": {"name": "Merged", "term": "RRF"},
    "meaning": {"name": "Meaning search", "term": "vector search"},
    "words": {"name": "Word search", "term": "BM25"},
}
#: What was searched, as charts and tables call it.
SETS = {"wikipedia": "Wikipedia articles", "papers": "Research papers", "claims": "Research abstracts"}

_started = time.perf_counter()
_kept_seconds = 0.0  # how long that took which was found ready on the disk


# ---------------------------------------------------------------------------------------------------------------- #
# The product's search
# ---------------------------------------------------------------------------------------------------------------- #


class Found:
    """What the two searches find for one question, best first: passages by their row in the library."""

    def __init__(self, library: Library, question: Question):
        self.library, self.question, self.files = library, question, library.searched(question)
        embedding = library.retriever.embedder.encode(question.text)[0]
        nearest, _ = library.retriever.nearest(embedding, DEPTH, self.files)
        self.meaning = [library.row[passage] for passage in nearest["ids"]]
        self._words: Dict[int, List[int]] = {}

    def words(self, depth: int) -> List[int]:
        """What the word search returns when it is asked for so many. It is asked anew for each number, because that
        decides which of two passages with the same score it puts first."""
        if depth not in self._words:
            hits = self.library.retriever.bm25.search(self.question.text, depth, self.files)
            self._words[depth] = [self.library.row[hit["chunk_id"]] for hit in hits]
        return self._words[depth]

    def first(
        self, k: int, search: str = "merged", candidates: int = SEARCH.candidates_per_modality, constant: int = SEARCH.rrf_k,
    ) -> List[int]:
        """The passages the product returns when it is asked for ``k``, or those of one search alone. Each search
        hands the merge as many as the setting says (``candidates``), or ``k`` if that is more."""
        pool = max(candidates, k)
        if search != "merged":
            return (self.meaning if search == "meaning" else self.words(pool))[:k]
        merged = rrf_with_ranks({"vector": self.meaning[:pool], "bm25": self.words(pool)}, k=constant)
        return [entry["item"] for entry in merged[:k]]


class _KeptVectors:
    """Stands where the retriever has its embedder and its store: hands out vectors that were worked out before."""

    def __init__(self, questions: Dict[str, np.ndarray], passages: np.ndarray, rows: Dict[str, int]):
        self.questions, self.passages, self.rows = questions, passages, rows

    def encode(self, text: str, **_: Any) -> List[np.ndarray]:
        return [self.questions[text]]

    def get_embeddings(self, ids: Sequence[str]) -> np.ndarray:
        return self.passages[[self.rows[i] for i in ids]]


class Library:
    """The files of a data set, cut, embedded and indexed by the product's own parts."""

    def __init__(self, data: DataSet, chunk_size: int = CUT.chunk_size, overlap: int = CUT.overlap):
        self.data = data
        chunker = TextChunker(chunk_size, overlap)
        self.passages: List[Dict[str, Any]] = []
        self.starts: List[int] = []  # where each passage begins and ends in its file, in characters of ink
        self.ends: List[int] = []
        self.rows_of: List[range] = []  # the passages of each file
        self.ids: List[str] = []  # the id of each file
        for document in data.documents:
            cut = chunker.chunk_text(document.text, metadata={"document_name": document.name})
            for start, end in places(document.text, [passage["text"] for passage in cut], overlap):
                self.starts.append(start)
                self.ends.append(end)
            self.rows_of.append(range(len(self.passages), len(self.passages) + len(cut)))
            self.ids.append(cut[0]["doc_id"])
            self.passages += cut
        self.texts = [passage["text"] for passage in self.passages]
        self.lengths = np.array([len(text) for text in self.texts])
        self.row = {passage["chunk_id"]: row for row, passage in enumerate(self.passages)}
        assert len(self.row) == len(self.passages), "two files are the same"

        asked = list(dict.fromkeys(question.text for question in data.questions))
        vectors = _KeptVectors(dict(zip(asked, embed(asked, "query"))), embed(self.texts, "passage"), self.row)
        words = BM25Retriever(self.passages, language=WORDS.language, use_stemmer=WORDS.use_stemmer)
        self.retriever = HybridRetriever(vectors, vectors, words, SEARCH.candidates_per_modality, SEARCH.rrf_k)

    def searched(self, question: Question) -> List[str]:
        """The files that a question is asked of. Named one by one, as on the hosted site, where a search never
        leaves the files a person may read."""
        return [self.ids[question.group]] if self.data.one_file else self.ids

    def find(self, check_every: int = 97) -> List[Found]:
        """What both searches find for every question of the data set."""
        found = [Found(self, question) for question in self.data.questions]
        for lists in found[::check_every]:
            self._hold_against_the_product(lists)
        return found

    def _hold_against_the_product(self, found: Found) -> None:
        own, question = self.retriever, found.question.text
        for k, candidates, constant in ((5, 10, 60), (20, 10, 60), (5, 50, 5)):
            product = HybridRetriever(own.embedder, own.vector_store, own.bm25, candidates, constant)
            returned = [self.row[result["chunk_id"]] for result in product.search_in_full(question, k, found.files).results]
            if returned != found.first(k, "merged", candidates, constant):
                raise SystemExit(f"The product's own search returns something else for {question!r}: nothing was written.")

    # What was marked, and where it went

    def right(self, question: Question) -> FrozenSet[int]:
        """The passages that hold an answer: all of its words, at the place where they were marked."""
        rows: set = set()
        for marked in question.marks:
            own = self.rows_of[marked.document]
            first = bisect_left(self.ends, marked.end, own.start, own.stop)
            rows.update(range(first, bisect_right(self.starts, marked.start, own.start, own.stop)))
        return frozenset(rows)

    def to_fill(self, budget: int, found: Found, search: str = "merged") -> List[int]:
        """The passages it takes to fill a prompt with ``budget`` characters of them: the product is asked for one
        more until they do, or until there are no more."""
        for k in range(min(DEPTH, max(1, budget // int(self.lengths.max()))), DEPTH + 1):
            rows = found.first(k, search)
            if len(rows) < k or self.lengths[rows].sum() >= budget:
                return rows
        raise AssertionError(f"DEPTH is too small to fill {budget} characters")

    def answered_within(
        self, budget: int, rows: Sequence[int], right: FrozenSet[int], marks: Sequence[Mark],
    ) -> Tuple[bool, bool]:
        """Whether an answer is in the first ``budget`` characters of these passages, the last one cut off there.
        And whether it is without that last one, for a prompt that takes whole passages only."""
        left = budget
        for row in rows:
            if self.lengths[row] > left:  # only its beginning fits
                end = self.starts[row] + len(ink(self.texts[row][:left]))
                return row in right and any(
                    self.starts[row] <= marked.start and marked.end <= end
                    for marked in marks if row in self.rows_of[marked.document]
                ), False
            if row in right:
                return True, True
            left -= int(self.lengths[row])
        return False, False

    def quote(self, row: int, question: Question, around: int = 110) -> str:
        """The part of a right passage around the words that were marked in it."""
        text, start, end = self.texts[row], self.starts[row], self.ends[row]
        marked = next(m for m in question.marks if row in self.rows_of[m.document] and start <= m.start and m.end <= end)
        inked = [n for n, character in enumerate(text) if not character.isspace()]
        first, last = inked[marked.start - start], inked[marked.end - 1 - start] + 1
        begin = text.rfind(" ", 0, max(0, first - around)) + 1
        stop = text.find(" ", last + around)
        shown = text[begin:] if stop < 0 else f"{text[begin:stop]} …"
        return " ".join(f"{'… ' if begin else ''}{shown}".split())


def places(document: str, passages: Sequence[str], overlap: int) -> Iterator[Tuple[int, int]]:
    """From where to where each passage goes in its document, counted in characters that are not whitespace.

    A passage begins at most ``overlap`` characters before the end of the one before it, so words that stand in a
    file twice are not taken for each other. How many it is exactly depends on where a word begins, so where a file
    repeats itself close by, every place is followed until one way through covers the file."""
    whole = ink(document)
    ways: List[Dict[int, Tuple[int, int]]] = [{0: (0, 0)}]  # by where a passage can end: its start, and the end before it
    for passage in passages:
        text, ends = ink(passage), {}
        for before in ways[-1]:
            start = whole.find(text, max(0, before - overlap), before + len(text))
            while start >= 0:
                if start + len(text) > before:
                    ends.setdefault(start + len(text), (start, before))
                start = whole.find(text, start + 1, before + len(text))
        if not ends:
            raise AssertionError(f"a passage is not where it should be: {passage[:80]!r}")
        ways.append(ends)
    end = len(whole)
    if end not in ways[-1]:
        raise AssertionError("the passages do not cover the document")
    found = []
    for ends in reversed(ways[1:]):
        start, before = ends[end]
        found.append((start, end))
        end = before
    yield from reversed(found)


# ---------------------------------------------------------------------------------------------------------------- #
# The models
# ---------------------------------------------------------------------------------------------------------------- #


@lru_cache(maxsize=None)
def embedder() -> Embedder:
    return Embedder(ENGLISH_EMBEDDER_MODEL, normalize=True, query_prefix="", passage_prefix="", engine="onnx")


@lru_cache(maxsize=None)
def reranker() -> CrossEncoderReranker:
    return CrossEncoderReranker(ENGLISH_RERANKER_MODEL, engine="onnx")


def embed(texts: Sequence[str], kind: str) -> np.ndarray:
    """The vectors of passages, all together as when a file is added, or of questions, one by one as they are asked."""
    def make() -> np.ndarray:
        if kind == "passage":
            return embedder().encode(texts, show_progress=False, input_type=kind)
        return np.stack([embedder().encode(text, show_progress=False, input_type=kind)[0] for text in texts])

    return kept([kind, *texts], ("src/embedder.py", "src/onnx_models.py", "models/embedder/model.onnx"), make)


def read_again(library: Library, rankings: Sequence[Sequence[int]]) -> List[List[int]]:
    """The passages found for each question, in the order in which the product's second reading puts them. What it
    makes of a passage depends a little on the others it reads with it, because of its 8-bit weights: so every
    question is read just as the product would, and no score is used twice."""
    questions = library.data.questions

    def make() -> np.ndarray:
        orders = np.full((len(questions), max(map(len, rankings))), -1)
        for order, question, rows in zip(orders, questions, rankings):
            candidates = [{"text": library.texts[row], "place": n} for n, row in enumerate(rows)]
            order[:len(rows)] = [one["place"] for one in reranker().rerank(question.text, candidates, top_n=len(rows))]
        return orders

    asked = [text for asks, rows in zip(questions, rankings) for text in (asks.text, *(library.texts[row] for row in rows))]
    orders = kept(["second reading", *asked], ("src/reranker.py", "src/onnx_models.py", "models/reranker/model.onnx"), make)
    return [[rows[n] for n in order[:len(rows)]] for rows, order in zip(rankings, orders)]


def kept(asked: Sequence[str], made_by: Sequence[str], make: Callable[[], np.ndarray]) -> np.ndarray:
    """What ``make`` gives for the texts ``asked`` about, from the disk if the code and the model in ``made_by`` gave it
    before: the models take hours in all, and the four scripts ask them much the same."""
    global _kept_seconds
    name = hashlib.sha256("\x00".join([_checksum(*made_by), *asked]).encode()).hexdigest()[:32]
    path = KEPT / "made" / f"{name}.npz"
    if path.exists():
        with np.load(path) as found:
            _kept_seconds += float(found["seconds"])
            return found["value"]
    before = time.perf_counter()
    value = make()
    path.parent.mkdir(parents=True, exist_ok=True)
    unfinished = path.with_suffix(f".{os.getpid()}.npz")
    np.savez(unfinished, value=value, seconds=time.perf_counter() - before)
    unfinished.replace(path)
    return value


class NotQuiet(Exception):
    """Other work kept this machine too busy to measure a time."""


def fastest(measure: Callable[[], Any], rounds: int, asked: Sequence[str], made_by: Sequence[str]) -> np.ndarray:
    """The least that each of the seconds in ``measure()`` came to in so many rounds on a quiet machine. It is kept
    like the vectors, so that a second run gives the same."""
    return kept(["fastest", str(rounds), *asked], made_by, lambda: np.min(in_quiet(measure, rounds), axis=0))


def in_quiet(measure: Callable[[], Any], rounds: int) -> List[Any]:
    """What ``measure`` gives in so many rounds. A round counts only if everything else on this machine kept no more
    than ``others_at_most()`` processors busy meanwhile. One that does not is thrown away and tried again."""
    counted: List[Any] = []
    until = time.monotonic() + PATIENCE
    while len(counted) < rounds:
        if time.monotonic() > until:
            raise NotQuiet
        _, quiet = _watched(lambda: time.sleep(1))  # first a look, so that a busy machine is given no more to do
        if quiet:
            value, quiet = _watched(measure)
            if quiet:
                counted.append(value)
    return counted


def _watched(measure: Callable[[], Any]) -> Tuple[Any, bool]:
    """What ``measure`` gives, and whether this machine was quiet meanwhile."""
    busy, own, started = _busy_seconds(), time.process_time(), time.perf_counter()
    value = measure()
    seconds = time.perf_counter() - started
    others = _busy_seconds() - busy - (time.process_time() - own)
    return value, others <= others_at_most() * seconds


def others_at_most() -> float:
    """How many processors may be busy with something else while a time is taken."""
    return OTHERS * (os.cpu_count() or 1)


def _busy_seconds() -> float:
    """How long the processors of this machine have worked in all, for this process or any other."""
    stat = Path("/proc/stat")
    if not stat.exists():
        return time.process_time()  # nothing to tell the others by
    user, nice, system, _idle, _waiting, *rest = map(int, stat.read_text().split("\n", 1)[0].split()[1:9])
    return (user + nice + system + sum(rest)) / os.sysconf("SC_CLK_TCK")


@lru_cache(maxsize=None)
def _checksum(*files: str) -> str:
    return hashlib.sha256(b"".join((ROOT / file).read_bytes() for file in files)).hexdigest()


def side_by_side(work: Callable[..., Any], jobs: Sequence[Tuple[Any, ...]]) -> List[Any]:
    """What ``work`` gives for each of these jobs, several at a time, each in a process of its own."""
    global _kept_seconds
    with ProcessPoolExecutor(PROCESSES, mp_context=get_context("fork")) as pool:
        done = list(pool.map(partial(_with_seconds_kept, work), jobs))
    _kept_seconds += sum(seconds for _, seconds in done)
    return [value for value, _ in done]


def _with_seconds_kept(work: Callable[..., Any], job: Tuple[Any, ...]) -> Tuple[Any, float]:
    before = _kept_seconds
    value = work(*job)
    return value, _kept_seconds - before


def seconds_of_work() -> float:
    """How long this run would have taken had nothing been ready on the disk."""
    return time.perf_counter() - _started + _kept_seconds


def clock() -> str:
    """How long this has been running, for someone who waits for it."""
    return f"{time.perf_counter() - _started:.0f} s, {time.process_time():.0f} s of processor time"


# ---------------------------------------------------------------------------------------------------------------- #
# Measures
# ---------------------------------------------------------------------------------------------------------------- #


def place(ranking: Sequence[int], right: FrozenSet[int]) -> float:
    """The place of the first right passage in a ranking, from 1; infinity when there is none."""
    return next((n for n, row in enumerate(ranking, 1) if row in right), math.inf)


def place_in_words(place_: float, among: int) -> str:
    """A place for a table, where it was looked for among the first so many."""
    return f"{place_:.0f}" if place_ <= among else f"not in the first {among}"


def judged(rankings: Sequence[Sequence[int]], rights: Sequence[FrozenSet[int]]) -> Dict[str, np.ndarray]:
    """Each measure of these rankings, question by question. ``recall_at_5`` is 1 if a right passage is among the first
    five, or 0. ``mrr`` is 1 divided by the place of the first right passage, or 0 if it is not among the first ten;
    its average is the mean reciprocal rank."""
    first = np.array([place(ranking, right) for ranking, right in zip(rankings, rights)])
    recalls = {f"recall_at_{k}": (first <= k).astype(float) for k in AT}
    return {**recalls, "mrr": np.where(first <= max(AT), 1 / first, 0.0)}


@lru_cache(maxsize=8)
def _draws(files: int) -> np.ndarray:
    """How often each file comes up in each of ``DRAWS`` draws of as many files, with replacement."""
    return np.random.default_rng(SEED).multinomial(files, np.full(files, 1 / files), size=DRAWS).astype(np.float32)


def interval(values: Sequence[float], groups: Sequence[int]) -> Tuple[float, float]:
    """Between what the average of ``values`` stays in 95 of 100 draws of the files they are about. Questions about
    one file are drawn together: they are more alike than questions about two."""
    _, group = np.unique(np.asarray(groups), return_inverse=True)
    sums, counts = np.bincount(group, np.asarray(values, dtype=float)), np.bincount(group)
    drawn = _draws(len(counts))
    low, high = np.percentile((drawn @ sums) / (drawn @ counts), [2.5, 97.5])
    return float(low), float(high)


def points(share_: float) -> float:
    """A difference between two shares, in percentage points."""
    return round(100 * float(share_), 1) + 0.0  # -0.0 becomes 0.0


def in_points(share_: float, decimals: int) -> Decimal:
    """A share in points, from its digits as they are written, to so many decimals of the share. A half goes up."""
    return 100 * Decimal(str(float(share_))).quantize(Decimal(1).scaleb(-decimals), ROUND_HALF_UP)


def as_printed(share_: float) -> Decimal:
    """A share as the pages print it, in points: 50.9 for 0.5085. They round the four decimals a results file holds, by
    their written digits (``rounded`` in frontend/src/lib/findings/units.ts): in floats, 1000 times 0.5085 is under 508.5."""
    return in_points(round(float(share_), 4), 3)


def points_between(one: float, other: float) -> float:
    """How far the share ``one`` is above ``other``, in points. 5.25 points can be written as 5.2 or as 5.3, and then it
    is the one that a reader gets who subtracts the shares as the pages print them: 71.3% and 66.0% lie 5.3 apart."""
    printed = as_printed(one) - as_printed(other)
    # An average of floats can be off in its last digits, which would put a half on either side: twelve decimals are without them.
    exact = in_points(one, 12) - in_points(other, 12)
    return float(printed) if abs(printed - exact) <= Decimal("0.05") else points(one - other)


def gap(name: str, one: np.ndarray, other: np.ndarray, groups: Sequence[int]) -> Dict[str, float]:
    """The facts that say how far ``one`` is above ``other`` on the same questions, in points, with their interval."""
    one, other = np.asarray(one, dtype=float), np.asarray(other, dtype=float)
    low, high = interval(one - other, groups)
    return {f"{name}_points": points_between(float(one.mean()), float(other.mean())), f"{name}_low": points(low), f"{name}_high": points(high)}


def share(values: Sequence[float]) -> float:
    return round(float(np.mean(values)), 4)


def counted(data: DataSet) -> Dict[str, int]:
    """The facts that say how much of a data set was used."""
    return {
        f"{data.name}_files": len(data.documents), f"{data.name}_questions": len(data.questions),
        f"{data.name}_characters": sum(len(document.text) for document in data.documents),
    }
