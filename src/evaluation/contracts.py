"""
A test set, a run, and what a metric is.

**The right place is quoted words, never a passage.** A test question names a file and the words in it that
answer the question (:class:`Mark`). A passage number would be worth nothing after another cut, and then two
pipelines that cut differently could not be compared, which is what this is for. Where the words stand is counted
in ink (:mod:`src.pipelines.contracts`), and a passage is right if it holds a whole mark at its place.

**A run holds places and no words of a file.** What a passage said is looked up when somebody reads the run, so
nothing of a file stays in it when the file is deleted. The questions, the answers and the quotes do stay: they are
the person's own, until the run or the test set goes.

:data:`METRICS` lists every metric from the first day, with the function that works it out. One whose file is not
there yet is not offered, as with the options of a pipeline.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Annotated, Callable, Dict, List, Literal, Mapping, NamedTuple, Optional, Tuple

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from src.pipelines.registry import load
from src.pipelines.spec import Pipeline

VERSION = 1

#: Made up by the browser or the server, like the ids of conversations.
MadeUpId = Annotated[str, StringConstraints(pattern=r"^[0-9A-Za-z_-]{1,64}$")]
DocumentId = Annotated[str, StringConstraints(min_length=1, max_length=200)]

#: One sentence at most: a longer quote is cut apart by nearly every way of cutting.
QUOTE_CHARS = 1000
QUESTION_CHARS = 2000
ANSWER_CHARS = 5000
MARKS = 10


class _Kept(BaseModel):
    """Stored whole, and sent as it is stored."""

    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False)


# --------------------------------------------------------------------------- #
# A test set
# --------------------------------------------------------------------------- #


class Mark(_Kept):
    """Words of a file that answer a question."""

    doc_id: DocumentId
    quote: Annotated[str, StringConstraints(min_length=1, max_length=QUOTE_CHARS)]
    degree: int = Field(default=3, ge=1, le=3, description="3 answers it, 2 helps, 1 touches it.")
    # Where it stands in the file, in ink. Both are filled in by the server, which looks the words up; None: they are
    # not in the file (any more), so the mark is left out of every average, and named.
    start: Optional[int] = Field(default=None, ge=0)
    end: Optional[int] = Field(default=None, ge=0)


class MarkedQuestion(_Kept):
    """A test question. With ``not_in_files`` the right thing is to say that the files do not answer it."""

    id: MadeUpId
    question: Annotated[str, StringConstraints(min_length=1, max_length=QUESTION_CHARS)]
    answer: Optional[Annotated[str, StringConstraints(max_length=ANSWER_CHARS)]] = Field(default=None, description="The right answer.")
    not_in_files: bool = False
    marks: List[Mark] = Field(default=[], max_length=MARKS)


class SetOfQuestions(_Kept):
    """A test set, as it is stored."""

    version: Literal[1] = 1
    name: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    questions: List[MarkedQuestion] = []


# --------------------------------------------------------------------------- #
# What a pipeline made of one question
# --------------------------------------------------------------------------- #


class Stretch(_Kept):
    """A passage, or what was sent in its place, as a place in a file: what a mark is held against."""

    doc_id: DocumentId
    start: int = Field(description="In ink. -1: where it stands is not known, so it can hold no mark.")
    end: int
    chars: int = Field(description="How long it is as it was sent, white space included.")
    page: Optional[int] = None

    def holds(self, mark: Mark) -> bool:
        """Whether all of ``mark`` is in it, at its place."""
        return (
            mark.start is not None and mark.end is not None and self.start >= 0
            and self.doc_id == mark.doc_id and self.start <= mark.start and mark.end <= self.end
        )


class Claim(_Kept):
    """One statement of an answer, as a judge split it up."""

    text: str
    passages: List[int] = Field(default=[], description="The passages that support it, by their number in the prompt, from 1.")
    in_both: bool = Field(default=False, description="It is in the other answer too: in the right one, or in the one that was given.")
    together: bool = Field(default=False, description="No passage supports it alone: those in `passages` do so together.")
    cites: List[int] = Field(
        default=[], description="Of the answer that was given: the passages it cites for this statement, by their number in the prompt.",
    )


class Verdict(_Kept):
    """What a judge said of one answer, from one call in a fixed form. The scores are worked out from it, so they can be
    checked, and a new formula needs no new call."""

    claims: List[Claim] = Field(default=[], description="Of the answer that was given.")
    right_claims: List[Claim] = Field(default=[], description="Of the right answer.")
    useful: List[bool] = Field(default=[], description="For each passage that was sent, whether it helps to answer.")
    fits: List[str] = Field(default=[], description="Questions that the answer would fit.")
    fit: Optional[float] = Field(default=None, description="How alike those are to the question: the mean cosine of their vectors.")
    evasive: bool = False
    declines: Optional[bool] = Field(default=None, description="Whether the answer says that the passages do not have it.")
    names: List[str] = Field(default=[], description="Names, places, dates and numbers of the right answer.")
    names_found: List[str] = Field(default=[], description="Those of them that stand in the passages.")
    model: str
    prompt: str = Field(description="The version of the judge's prompt. Another one is another scale.")
    day: str = Field(description="2026-12-25, in UTC.")


@dataclass(frozen=True)
class Case:
    """One test question that went through a pipeline: all that a metric may look at."""

    question: MarkedQuestion
    found: Tuple[Stretch, ...]  # everything the search ranked, best first
    sent: Tuple[Stretch, ...] = ()  # in the order of the prompt
    cut_apart: Tuple[int, ...] = ()  # marks, by their number from 0, that no passage of the whole set holds
    answer: Optional[str] = None  # None: none was asked for
    declined: Optional[bool] = None  # whether the answer says that the files do not have it
    cited: Tuple[int, ...] = ()  # numbers of passages, from 1, as often as they are cited
    alike: Optional[float] = None  # the cosine of the vectors of the answer and the right one
    verdict: Optional[Verdict] = None
    ms: Mapping[str, float] = field(default_factory=dict)  # by the name of the stage
    read: int = 0  # tokens
    wrote: int = 0
    usd: Optional[float] = None  # None: the price of the model is not known


# --------------------------------------------------------------------------- #
# A metric
# --------------------------------------------------------------------------- #


class Score(NamedTuple):
    """What a metric says of one question. ``value`` None: it says nothing about this one ("no marks", "no claims in
    the answer"), so the question is left out of the average, and is shown as "none" and not as 0."""

    value: Optional[float]
    why_none: Optional[str] = None  # a few words for a person


#: The score of one question. ``k``: how many passages from the top count, for a metric that has it so.
Measure = Callable[[Case, int], Score]

Needs = Literal["marks", "right_answer", "answer", "alike", "judge", "price"]


class Metric(NamedTuple):
    id: str
    number: str  # its number in the field map (SCOPE.md, part 5), "M2"
    kind: Literal["search", "answer", "judged", "cost"]
    needs: Tuple[Needs, ...]
    function: str
    at_k: bool = False  # its value depends on ``k``
    more_is_better: Optional[bool] = True  # None: neither, as with the length of a prompt
    # From 0 to 1; otherwise a time, a count or a price. The two cosines, `similarity` and `answer_relevancy`, can fall slightly below 0.
    share: bool = True
    characters: Optional[int] = None  # how long the prompt is that it fills, for the one that does

    def load(self) -> Optional[Measure]:
        """None while its file is not there yet: then it is not offered."""
        return load(self.function)


#: The length of the prompt that ``within_a_prompt`` fills, in characters: what the site sends by default, three passages of
#: 500. The same for every pipeline, or it would compare nothing.
PROMPT_CHARS = 1500

_SEARCH, _ANSWERS, _JUDGE = "src.evaluation.measures", "src.evaluation.answers", "src.evaluation.judge"

METRICS: Tuple[Metric, ...] = (
    # The search, against the marks: no model
    Metric("hit", "M1", "search", ("marks",), f"{_SEARCH}:hit", at_k=True),
    Metric("recall", "M2", "search", ("marks",), f"{_SEARCH}:recall", at_k=True),
    Metric("precision", "M3", "search", ("marks",), f"{_SEARCH}:precision", at_k=True),
    Metric("f1", "M4", "search", ("marks",), f"{_SEARCH}:f1", at_k=True),
    Metric("within_a_prompt", "M5", "search", ("marks",), f"{_SEARCH}:within_a_prompt", characters=PROMPT_CHARS),
    Metric("prompt_precision", "M6", "search", ("marks",), f"{_SEARCH}:prompt_precision"),
    Metric("prompt_iou", "M6", "search", ("marks",), f"{_SEARCH}:prompt_iou"),
    Metric("mrr", "M7", "search", ("marks",), f"{_SEARCH}:mrr", at_k=True),
    Metric("map", "M8", "search", ("marks",), f"{_SEARCH}:average_precision", at_k=True),
    Metric("ndcg", "M9", "search", ("marks",), f"{_SEARCH}:ndcg", at_k=True),
    # The answer, without a judge
    Metric("similarity", "M18", "answer", ("answer", "right_answer", "alike"), f"{_ANSWERS}:similarity"),
    Metric("exact_match", "M18", "answer", ("answer", "right_answer"), f"{_ANSWERS}:exact_match"),
    Metric("word_f1", "M18", "answer", ("answer", "right_answer"), f"{_ANSWERS}:word_f1"),
    Metric("citations_present", "M19", "answer", ("answer",), f"{_ANSWERS}:citations_present"),
    Metric("declined_rightly", "M20", "answer", ("answer",), f"{_ANSWERS}:declined_rightly"),
    Metric("declined_wrongly", "M20", "answer", ("answer",), f"{_ANSWERS}:declined_wrongly", more_is_better=False),
    # The answer and its passages, judged in one call
    Metric("context_precision", "M10", "judged", ("answer", "judge"), f"{_JUDGE}:context_precision"),
    Metric("context_recall", "M11", "judged", ("answer", "right_answer", "judge"), f"{_JUDGE}:context_recall"),
    Metric("names_covered", "M12", "judged", ("answer", "right_answer", "judge"), f"{_JUDGE}:names_covered"),
    Metric("faithfulness", "M14", "judged", ("answer", "judge"), f"{_JUDGE}:faithfulness"),
    Metric("answer_relevancy", "M15", "judged", ("answer", "judge"), f"{_JUDGE}:answer_relevancy"),
    Metric("noise", "M16", "judged", ("answer", "right_answer", "judge"), f"{_JUDGE}:noise", more_is_better=False),
    Metric("answer_correctness", "M17", "judged", ("answer", "right_answer", "judge"), f"{_JUDGE}:answer_correctness"),
    Metric("citation_recall", "M19", "judged", ("answer", "judge"), f"{_JUDGE}:citation_recall"),
    Metric("citation_precision", "M19", "judged", ("answer", "judge"), f"{_JUDGE}:citation_precision"),
    # What it takes
    Metric("time_to_find", "M22", "cost", (), f"{_ANSWERS}:time_to_find", more_is_better=False, share=False),
    Metric("time_to_answer", "M22", "cost", ("answer",), f"{_ANSWERS}:time_to_answer", more_is_better=False, share=False),
    Metric("tokens", "M23", "cost", ("answer",), f"{_ANSWERS}:tokens", more_is_better=False, share=False),
    Metric("cost", "M23", "cost", ("answer", "price"), f"{_ANSWERS}:cost", more_is_better=False, share=False),
)

METRIC_IDS: Tuple[str, ...] = tuple(metric.id for metric in METRICS)


# --------------------------------------------------------------------------- #
# A run
# --------------------------------------------------------------------------- #


class Result(_Kept):
    """What a run keeps of one question."""

    question_id: MadeUpId
    found: List[Stretch]
    sent: List[Stretch] = []
    cut_apart: List[int] = []
    answer: Optional[str] = None
    declined: Optional[bool] = None
    cited: List[int] = []
    alike: Optional[float] = None
    verdict: Optional[Verdict] = None
    ms: Dict[str, float] = {}
    read: int = 0
    wrote: int = 0
    usd: Optional[float] = None
    scores: Dict[str, Optional[float]] = Field(default={}, description="By the id of the metric. Null: none, for this question.")
    problem: Optional[str] = Field(default=None, description="Why it could not be done, for a person. It is in no average then.")
    no_answer: Optional[str] = Field(default=None, description="Why none was written though one was asked for, for a person.")
    no_verdict: Optional[str] = Field(default=None, description="Why the answer was not judged though it should be, for a person.")


class Run(_Kept):
    """A run as it is stored: whole, with the pipeline and the questions as they were, so that a later change of either
    leaves it as it is."""

    version: Literal[1] = 1
    pipeline: Pipeline
    pipeline_name: Optional[str] = None  # None: as the site does it
    test_set: SetOfQuestions
    metrics: List[str]
    k: int = Field(default=5, ge=1, le=20)
    judged: int = Field(default=0, ge=0, le=10, description="How many of the questions get an answer that is judged.")
    results: List[Result] = []


RunState = Literal["waiting", "going", "done"]
