"""
What goes from one stage of a pipeline to the next, and what each stage has to do.

One option is one function in a file of its own (:mod:`src.pipelines.registry` names all of them). Its type is
here, so that any of them can be written, and tried, without the others: ``tests/pipelines/standins.py`` stands in
for what they need.

**Places are counted in ink.** The ink of a text is its characters without the white space, in Unicode's NFC form
and without NULs (:func:`ink`). A place in a file is a number of characters of the ink of all its pages, one after
the other. No way of cutting and no tidying of spaces moves it, so quoted words of a file are found in its passages
however it was cut. A stretch goes from ``start`` up to, and not including, ``end``.

**What a person may read comes first.** Every search gets a mask of rows. It holds what the asker may read, and
within that what the pipeline's ``only`` leaves. A stage may take rows out of it and never puts one in.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass, field
from typing import (
    Any,
    Callable,
    Collection,
    Dict,
    FrozenSet,
    Iterator,
    List,
    Literal,
    Mapping,
    NamedTuple,
    Optional,
    Protocol,
    Sequence,
    Tuple,
)

import numpy as np

from src.pipelines.spec import (
    Answer,
    Cleaning,
    Cutting,
    Only,
    Pipeline,
    Question,
    Searching,
    SecondReading,
    Sent,
    Vectors,
)
from src.providers.base import ProviderError

#: How much of a long page goes into one segment.
SEGMENT_CHARS = 20_000
#: What the two searches are called in ``Hit.ranks`` and in :data:`Merge`. The names are those of today's search, so
#: that a result says ``vector_rank`` and ``bm25_rank`` and the steps read the same.
MEANING, WORDS = "vector", "bm25"


# --------------------------------------------------------------------------- #
# Refusals
# --------------------------------------------------------------------------- #


class Refused(Exception):
    """Why something is not done, for the person who asked: ``code`` is for a program to go by, the message is a
    sentence. Raised anywhere below a route, it is answered in the site's own form of error (``src/api/app.py``)."""

    def __init__(self, message: str, *, code: str, status: int = 422, details: Optional[Mapping[str, Any]] = None):
        super().__init__(message)
        self.message, self.code, self.status = message, code, status
        self.details = dict(details) if details else None


class NotThereYet(Refused):
    """A part that this server does not have yet."""

    def __init__(self, what: str = "This part of the site"):
        super().__init__(f"{what} is not there yet.", code="not_there_yet", status=501)


class NotNow(Refused):
    """The chat model, or the day's passages, are used up for the moment. ``wait_s``: when to come back."""

    def __init__(self, wait_s: int, why: str):
        super().__init__(why, code="not_now", status=429, details={"retry_after_s": wait_s})
        self.wait_s = wait_s


class Enough(Exception):
    """A mode has used all the calls or all the time that one question may take. It writes its answer from what it
    has: this never reaches the person who asked."""


# --------------------------------------------------------------------------- #
# From a file to its passages
# --------------------------------------------------------------------------- #


def ink(text: str) -> str:
    """``text`` as places are counted in it."""
    return "".join(unicodedata.normalize("NFC", text.replace("\x00", "")).split())


class Heading(NamedTuple):
    """A heading inside a segment."""

    at: int  # where its line begins, in characters of ``Segment.text`` (the one place here that is not ink)
    level: int  # 1 is the highest
    title: str


class Segment(NamedTuple):
    """A page of a file, or ``SEGMENT_CHARS`` of a long one: what is cut at once. Its text is cleaned already."""

    doc_id: str
    page: Optional[int]
    text: str
    start: int  # where it begins in the file, in ink
    headings: Tuple[str, ...]  # those it stands under where it begins, the highest first
    kind: str  # the loader that read the file, "" for text that was sent as text
    inside: Tuple[Heading, ...] = ()  # those that begin in it
    # Where cleaning moved the ink: pairs of a place in the ink of ``text`` and the same place in the file, in order.
    # From each on the two go in step. Empty: nothing was moved.
    moved: Tuple[Tuple[int, int], ...] = ()

    def in_the_file(self, place: int, *, end: bool = False) -> int:
        """Where ``place`` in the ink of this segment's text is in the file. ``end``: it is where a stretch ends, so
        what cleaning took out right behind it does not belong to it."""
        here, there = 0, self.start
        for at, file_at in self.moved:
            if at > place or (end and at == place):
                return min(there + place - here, file_at)  # ink that cleaning put in is nowhere in the file
            here, there = at, file_at
        return there + place - here


class Piece(NamedTuple):
    """A passage as it is cut. A :data:`Cut` gives its places in the ink of the segment's text, from 0;
    :func:`in_place` then leads them back to the file."""

    text: str
    start: int
    end: int
    headings: Tuple[str, ...] = ()  # those it stands under, the highest first
    large: Optional[int] = None  # which of ``Cuts.larges`` it was cut from


class Cuts(NamedTuple):
    """What became of one segment. ``larges`` are the larger pieces, if the pipeline sends those."""

    pieces: List[Piece]
    larges: List[Piece] = []


def in_place(segment: Segment, piece: Piece) -> Piece:
    """``piece``, which a :data:`Cut` made of ``segment``, with its places in the file."""
    return piece._replace(start=segment.in_the_file(piece.start), end=segment.in_the_file(piece.end, end=True))


class Edit(NamedTuple):
    """What cleaning does to a page: the characters from ``start`` up to ``end`` become ``instead``. An edit and not
    a new text, so that a place in the cleaned text can be led back to the file."""

    start: int
    end: int
    instead: str


class Vectorise(Protocol):
    """Makes vectors with one model."""

    model: str  # an id of ``src/embedding_models.py``, as in ``Vectors.model``
    numbers: int  # how many each vector has

    def __call__(self, texts: Sequence[str], *, of: Literal["passage", "question"] = "passage") -> np.ndarray:
        """A row of float32 for each text, each of length 1. What the model wants in front of a text goes there here."""
        ...


#: All pages of a file at once, since a line can stand on every one of them. The edits of each page, in order and
#: without overlap. (``src/pipelines/cleaning/*.py``)
Clean = Callable[[Sequence[str], Cleaning], List[List[Edit]]]
#: Passages of one segment, in the order of the text. No text is lost, and the places are right.
#: (``src/pipelines/cutting/{length,sentences,breaks,headings,meaning}.py``)
Cut = Callable[[Segment, Cutting, Vectorise], List[Piece]]
#: The whole of cutting: the way that ``Cutting.by`` names and, where it is asked for, the large pieces around it.
#: This is what ``make.py`` calls. (``src/pipelines/cutting/__init__.py``)
CutUp = Callable[[Segment, Cutting, Vectorise], Cuts]
#: What the model reads for a passage: its text, with the name of the file or its headings in front.
#: (``src/pipelines/cutting/in_front.py``)
InFront = Callable[[Piece, Optional[str], Vectors], str]


class SourceFile(NamedTuple):
    """What there is to cut of a file."""

    doc_id: str
    name: Optional[str]
    facts: Mapping[str, Any]  # as in ``PassageSet.facts``
    #: "read": the text as it was read from the file. "put_together": from its passages, since the file was added
    #: before the site kept its text, so that headings may be missed.
    text: Literal["read", "put_together"]
    segments: Tuple[Segment, ...]


class SegmentsOf(Protocol):
    """The segments of a file, for one who asks (``src/pipelines/sources.py:segments_of``)."""

    def __call__(self, library: Any, doc_id: str, cleaning: Cleaning, *, viewer: Any) -> Optional[SourceFile]:
        """Cleaned as the pipeline says. ``viewer`` is whoever asks, as in ``RAGPipeline.search``, and has no default: a file
        that they may not read is None, exactly as one that never was. The library is for a file whose text was not kept."""
        ...


class OwnPassages(Protocol):
    """``src/pipelines/sets.py:own_passages``."""

    def __call__(self, library: Any, user_id: str, ids: Collection[str]) -> Dict[str, Dict[str, Any]]:
        """Of the passages ``ids`` those that this account's pipelines cut for themselves, as ``RAGPipeline.passages`` gives the
        library's: only of files that it may read now, and only while its set of them is there with the same words."""
        ...


class Follow(Protocol):
    """What an account keeps that names a file goes with the one that replaces it: the marks in its test questions
    (``src/evaluation/sets.py:follow``), and the files that its pipelines look in (``src/pipelines/store.py:follow``)."""

    def __call__(self, library: Any, user_id: str, old: str, new: str) -> None:
        """The account has put the document ``new`` in the place of ``old``, whose id was another since its words were. Called
        once the text of ``new`` is stored. What other accounts keep about a shared file goes on naming the old one."""
        ...


# --------------------------------------------------------------------------- #
# A set of passages
# --------------------------------------------------------------------------- #


class WordIndex(Protocol):
    """The word search over a set (BM25)."""

    def scores(self, question: str, rows: np.ndarray, k1: float, b: float) -> np.ndarray:
        """The score of every passage that ``rows`` (a mask) leaves, 0 for one without a word in common and for all
        others. Exactly as an index of only these passages scores them: were the words of the others counted too, a
        person could tell from the ranking of their own passages which words stand in files they may not read."""
        ...


#: Makes one from the texts of a set, in the order of its rows. (``src/pipelines/searching/look.py``)
MakeWordIndex = Callable[[Sequence[str]], WordIndex]


@dataclass(frozen=True)
class PassageSet:
    """What a search reads: a stored set, or the library in the same form. A row is a passage, and row ``i`` of every
    field is the same one. Never changed in place."""

    texts: Sequence[str]
    vectors: np.ndarray  # float32, one row each, of length 1
    places: np.ndarray  # whole numbers, (n, 2): where it starts and ends in its file, in ink; -1 where that is not known
    documents: np.ndarray  # the id of its document, as text
    pages: Sequence[Optional[int]]
    headings: Sequence[Tuple[str, ...]]
    #: Of its file: ``name``, ``title``, ``author``, ``date``, ``kind`` (the loader), ``added_at`` (Unix time) and
    #: ``labels``. Of the passage: ``index`` (its place among those of the file, from 0), ``years`` (that it names),
    #: ``chunk_id`` in the library. A key that is not known is left out.
    facts: Sequence[Mapping[str, Any]]
    larges: Sequence[str]
    large_of: np.ndarray  # which of ``larges`` it was cut from; -1: none
    words: WordIndex
    model: str = "all-MiniLM-L6-v2"  # what made the vectors
    #: Documents it holds no vectors for yet, or that were changed since: "not made yet".
    missing: FrozenSet[str] = frozenset()

    def __len__(self) -> int:
        return len(self.texts)

    def rows(self, may_read: Optional[FrozenSet[str]], only: Only = Only()) -> np.ndarray:
        """Which passages may be searched, as a mask: those of the documents ``may_read`` and, of these alone, the
        ones ``only`` leaves. ``may_read`` None: every document, for a server without sign-in, whose one user may."""
        if may_read is None:
            mask = np.ones(len(self), dtype=bool)
        else:
            mask = np.fromiter((doc in may_read for doc in self.documents), dtype=bool, count=len(self))
        if only == Only():
            return mask
        documents, kinds, labels = set(only.documents), set(only.kinds), set(only.labels)
        for row in np.flatnonzero(mask):
            facts = self.facts[row]
            mask[row] = (
                (not documents or self.documents[row] in documents)
                and (not kinds or facts.get("kind") in kinds)
                and (not labels or not labels.isdisjoint(facts.get("labels") or ()))
                and (only.added_after is None or (facts.get("added_at") or 0) > only.added_after)
                and (only.names_year is None or only.names_year in (facts.get("years") or ()))
            )
        return mask


# --------------------------------------------------------------------------- #
# From the question to what is sent
# --------------------------------------------------------------------------- #


class Hit(NamedTuple):
    """A passage in a ranking, best first."""

    row: int
    score: float
    ranks: Mapping[str, int]  # its place, from 1, in each list it was in: by :data:`MEANING` and :data:`WORDS`


class Rephrased(NamedTuple):
    """What one call to the chat model made of a question. All of it empty where the reply did not fit: the question is
    then searched for as it was, and ``problem`` says why."""

    wordings: Tuple[str, ...] = ()
    imagined: Tuple[str, ...] = ()
    parts: Tuple[str, ...] = ()
    wider: Optional[str] = None
    search: bool = True  # False: the question needs no search (a greeting)
    problem: Optional[str] = None


class NotRead(List[Hit]):
    """What a :data:`Reread` gives if no passage was read again: none. The ranking goes on in the order it had, and
    ``problem`` says why, in a sentence for the person who asked."""

    def __init__(self, problem: str) -> None:
        super().__init__()
        self.problem = problem


class Route(NamedTuple):
    """Whether a question needs a search, and in which documents alone (None: all of them)."""

    search: bool = True
    documents: Optional[FrozenSet[str]] = None


class Sending(NamedTuple):
    """One numbered passage of the prompt. ``[1]`` in an answer is the first."""

    row: int  # the hit it stands for
    text: str  # what is sent: the passage, with its neighbours, or the large piece in its place
    rows: Tuple[int, ...]  # every passage that is whole in ``text``
    start: int  # where ``text`` stands in the file, in ink
    end: int


#: One search. The question's words, its vector, the mask, and as many as ``Searching.shortlist``.
#: (``src/pipelines/searching/look.py``)
Look = Callable[[PassageSet, str, np.ndarray, np.ndarray, Searching], List[Hit]]
#: One ranking out of several, given by :data:`MEANING` and :data:`WORDS`, in that order. Of equals the one that came
#: first stays first, as in ``src/rrf.py``. (``src/pipelines/searching/merge.py``)
Merge = Callable[[Mapping[str, List[Hit]], Searching], List[Hit]]
#: The mask without all but one of the passages that say the same. (``src/pipelines/copies.py``)
WithoutCopies = Callable[[PassageSet, np.ndarray, int], np.ndarray]
#: The question by rules, without a model. (``src/pipelines/question/rules.py``)
Tidy = Callable[[str, Question], str]
ChooseRoute = Callable[[str, PassageSet, np.ndarray], Route]
#: Other words for the question, from one call for all that the settings ask. Without a reply (:data:`NO_REPLY`), or with one
#: that does not fit, it says why in ``Rephrased.problem``, and raises nothing. (``src/pipelines/question/rephrase.py``)
Rephrase = Callable[[str, Question, "Desk"], Rephrased]
#: The hits that were read again, best first, and only those: at most ``SecondReading.reads``. One that asks the chat model
#: and gets no reply, or no order, gives :class:`NotRead` and raises nothing. (``src/pipelines/rereading/*.py``)
Reread = Callable[[str, List[Hit], PassageSet, SecondReading, "Desk"], List[Hit]]
#: What goes to the chat model, in the order it is numbered. The mask is for the neighbours: they too have to be
#: passages the asker may read. The last is the vector of the question, which ``Sent.nothing_below`` goes by and nothing
#: else: None where that is off. (``src/pipelines/choosing.py``)
Choose = Callable[[List[Hit], PassageSet, np.ndarray, Sent, Cutting, Optional[np.ndarray]], List[Sending]]
#: What the pipeline adds to the question for the chat model, "" for nothing, and what it puts before a passage.
#: (``src/pipelines/answering.py``)
Instruct = Callable[[Answer], str]
SayWhereFrom = Callable[[PassageSet, Sending], str]


# --------------------------------------------------------------------------- #
# The chat model
# --------------------------------------------------------------------------- #

#: What a call is for. The first three are a question's own, and come first when calls are few.
Purpose = Literal["answer", "follow_up", "question", "rereading", "steps", "judging", "suggesting"]
FOR_A_QUESTION: Tuple[Purpose, ...] = ("answer", "follow_up", "question")


class Reply(NamedTuple):
    text: str
    form: Optional[Dict[str, Any]]  # the reply read as the form that was asked for; None if it does not fit
    read: int  # tokens, as the provider counted them; 0 where it does not say
    wrote: int
    model: Optional[str] = None


class Desk(Protocol):
    """The only way new code reaches the chat model. It keeps to what the provider allows, shares that out, and counts
    what was spent."""

    def ask(
        self, purpose: Purpose, system: str, user: str, *, form: Optional[Mapping[str, Any]] = None,
        max_tokens: int = 512, temperature: float = 0.2,
    ) -> Reply:
        """One call. ``form`` is a JSON schema that the reply has to fit. What was read out of a file goes into
        ``user`` and never into ``system``.

        Raises :class:`NotNow` when there is no call to be had now, :class:`Enough` when this question has had all of its
        calls or its time, ``ProviderError`` (``src/providers``) when the provider fails, and :class:`Refused` where there is
        no chat model. A stage of a question catches all of them (:data:`NO_REPLY`) and goes on with what it has."""
        ...

    def left(self, purpose: Purpose) -> Optional[int]:
        """How many calls there are today for this, for whoever asks. None: no limit."""
        ...

    def counted(self, purpose: Purpose) -> int:
        """How many calls for this were counted since this desk was opened: those that were made, and those that are under way,
        whether or not anybody still waits for them. Not one that the provider never took."""
        ...


#: What :meth:`Desk.ask` raises where there is no reply. Not one of them is a reason to leave the question unanswered.
NO_REPLY = (Enough, Refused, ProviderError)  # NotNow is a Refused


class Spending(Desk, Protocol):
    """The desk for one question: from when it was asked until its answer is there. The routes tell it of the calls that
    do not go through :meth:`Desk.ask`: restating a follow-up, and the answer itself, which is streamed."""

    def turn(self, purpose: Purpose, reads: int = 0) -> None:
        """Before such a call: wait for its turn, for some seconds at most, or raise :class:`NotNow`. ``reads``: about how
        many characters the model is sent, so that a long text waits for the room it needs."""
        ...

    def waits(self, purpose: Purpose, reads: int = 0) -> Iterator[int]:
        """The same, for a route that can say so meanwhile: before each wait it gives how many seconds that will be. It is
        its turn when nothing more comes."""
        ...

    def noted(self, purpose: Purpose, llm: Any, note: Any) -> None:
        """After it, also when it failed: what the provider said of it (:class:`src.providers.base.ChatNote`). Not after an
        answer that was stopped: the provider counts at the end, and the turn has counted the call."""
        ...

    def told(self, stages: Mapping[str, float], *, exact: bool) -> Dict[str, Any]:
        """What goes with the answer as ``spent`` (``Spent`` in ``src/api/schemas.py``). ``stages``: milliseconds by the
        name of the stage. Not ``exact``: rounded up, as all times that members are told."""
        ...


# --------------------------------------------------------------------------- #
# Modes
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Asked:
    """One question on its way through a pipeline: what a mode gets."""

    question: str  # as it is searched for: a follow-up is restated already
    pipeline: Pipeline
    passages: PassageSet
    rows: np.ndarray  # the mask: what may be searched for this person with this pipeline, copies left out
    vectorise: Vectorise
    desk: Desk
    hosted: bool = False


class Round(NamedTuple):
    """One search of a mode, for the steps: what was looked for, why, and how many new passages it brought."""

    question: str
    why: str
    new: int


class Found(NamedTuple):
    """What a search ended with."""

    hits: List[Hit]
    sending: List[Sending]
    rounds: Tuple[Round, ...] = ()  # of a mode; none for the straight way
    # Why a mode ended before it was done, where the desk cannot know: "calls", "seconds" or "no_fit", as in the step
    # "rounds" (src/retrieval_trace.py). A mode that no longer waits for a reply says "seconds".
    stopped: Optional[str] = None


class Straight(Protocol):
    """The straight search, as a mode gets it: every stage of the pipeline but the mode."""

    def __call__(self, question: str, rows: Optional[np.ndarray] = None) -> Found:
        """``rows`` narrows ``Asked.rows`` for this search: a row that is not in both is not searched."""
        ...


#: (``src/pipelines/modes/*.py``)
Mode = Callable[[Asked, Straight], Found]


# --------------------------------------------------------------------------- #
# What the routes and the other packages call
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Outcome:
    """A question that went through a pipeline, without the answer: what ``run.search`` gives.

    ``results`` are what was sent, in order, in the form ``RAGPipeline.search`` gives them, so that the routes send
    them as they send today's. ``text`` in them is what is sent. ``passages`` with ``found`` is what a mark is
    held against: everything the search ranked, best first.
    """

    question: str  # as it was searched for
    results: List[Dict[str, Any]]
    found: Found
    passages: PassageSet
    stages: Mapping[str, float] = field(default_factory=dict)  # milliseconds, by the name of the stage


class Search(Protocol):
    """One question through one pipeline (``src/pipelines/run.py:search``). For the routes, and for measuring."""

    def __call__(
        self, library: Any, pipeline: Pipeline, question: str, *, viewer: Any, desk: Desk,
        document_ids: Optional[Sequence[str]] = None, k: Optional[int] = None, steps: Optional[Any] = None,
    ) -> Outcome:
        """``library`` is the :class:`src.rag_pipeline.RAGPipeline` of this server, ``viewer`` as in its ``search``. ``k``
        in place of ``Sent.count``. ``steps`` (``retrieval_trace.Steps(…, through_a_pipeline=True)``) is filled in."""
        ...


class Through(Protocol):
    """The server's library as the ask and search routes use it, but through a pipeline
    (``src/pipelines/run.py:through``).

    What it gives stands in for :class:`src.rag_pipeline.RAGPipeline` in one request: ``new_steps``, ``search``, ``ask``,
    ``standalone_question`` and ``llm`` follow the pipeline, with the same arguments (``k`` None: as it says) and the
    same answers, and everything else is the library's own.
    """

    def __call__(self, library: Any, chosen: Any, user: Any, spending: Optional[Spending]) -> Any:
        """``chosen``: the id of a pipeline of this account, or a :class:`Pipeline` to try. Someone else's id, or
        none, raises :class:`Refused` with status 404. ``user`` None: nobody is signed in, on a server that asks nobody to.
        ``spending`` is the desk that the route opened for this question; None while there is none."""
        ...


class ForAQuestion(Protocol):
    """Opens the desk for one question (``src/chat_desk.py:for_a_question``)."""

    def __call__(self, library: Any, user: Any) -> Spending: ...


class ForMeasuring(Protocol):
    """Opens it for what is not a question: judging and suggesting (``src/chat_desk.py:for_measuring``). Its calls are
    the other share of the day's, and are refused at once with :class:`NotNow` instead of waited for."""

    def __call__(self, library: Any, user: Any) -> Desk: ...


class VectoriseWith(Protocol):
    """The model with this id, loaded once (``src/embedding_models.py:vectorise``). Raises :class:`Refused` for one that
    is not on this server."""

    def __call__(self, model: str) -> Vectorise: ...
