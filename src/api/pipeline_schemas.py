"""
Request and response models for pipelines of one's own and for measuring them.

Kept apart from schemas.py, like the ones for accounts: the server loads them only where ``pipelines.enabled`` is on.
What a pipeline is stands in :mod:`src.pipelines.spec`, and what a test question, a mark and a result are in
:mod:`src.evaluation.contracts`. ``frontend/src/lib/api/{pipelines,evaluate,budget}.ts`` say the same for the site.
"""

from __future__ import annotations

from typing import Annotated, Any, Dict, List, Literal, Optional, Tuple

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_serializer

from src.evaluation.contracts import DocumentId, MadeUpId, MarkedQuestion, Result, RunState
from src.pipelines.spec import Cleaning, Cutting, ModelId, Pipeline

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class _Sent(BaseModel):
    """What a client sends: a field there is none of is a mistake, and is said."""

    model_config = ConfigDict(extra="forbid")


class _Answer(BaseModel):
    request_id: str


class Deleted(_Answer):
    deleted: bool = True


# --------------------------------------------------------------------------- #
# Pipelines: routes/pipelines.py
# --------------------------------------------------------------------------- #


class SetOfPassages(BaseModel):
    """How it stands with the passages that a pipeline searches."""

    state: Literal["library", "ready", "making", "to_make"] = Field(
        description="library: it searches the passages that every question does, and needs none of its own.",
    )
    made: int = 0
    of: Optional[int] = Field(default=None, description="How many it will be, as far as that is known.")
    stale: int = Field(default=0, description="Files that were added or changed since: not made yet, so not searched.")


class SavedPipelineEntry(BaseModel):
    id: MadeUpId
    name: Name
    in_use: bool
    rev: int
    updated_at: int = Field(description="Unix time.")
    pipeline: Pipeline
    set: SetOfPassages


class PipelinesResponse(_Answer):
    pipelines: List[SavedPipelineEntry]
    most: Optional[int] = Field(description="How many an account may have. Null: no limit.")
    server: Dict[str, Any] = Field(
        description="As the site does it: a pipeline too, but its settings may lie outside what a person can choose here.",
    )
    offered: List[str] = Field(description=(
        "The options that this server has now, by their ids in options.json, and those settings marked `of_the_chat_model` there that its "
        "chat model takes."
    ))


class PipelineEntryResponse(_Answer):
    entry: SavedPipelineEntry


class SavePipelineRequest(_Sent):
    """Also an exported file, as it is."""

    format: Optional[Literal["rag-observatory/pipeline"]] = None
    version: Optional[Literal[1]] = None
    name: Name
    pipeline: Pipeline


class ChangePipelineRequest(_Sent):
    rev: int = Field(description="Of the copy that was changed. 409 changed_elsewhere if that is an old one.")
    name: Optional[Name] = None
    pipeline: Optional[Pipeline] = None
    in_use: Optional[bool] = None


class CheckPipelineRequest(_Sent):
    pipeline: Pipeline


class PipelineProblem(BaseModel):
    field: str = Field(description="The setting it is about, by its path: cutting.size.")
    message: str


class CheckPipelineResponse(_Answer):
    problems: List[PipelineProblem]
    notes: List[PipelineProblem] = Field(default=[], description="What is worth knowing of a setting. None keeps the pipeline from being used.")
    set: Literal["library", "ready", "to_make"]
    passages: int = Field(description="How many it cuts this account's files into, or about.")
    seconds: float = Field(description="About how long making them takes. 0 if there is nothing to make.")
    calls_a_question: Tuple[int, int] = Field(description="To the chat model, the answer included: at least, and at most.")


class MakeResponse(_Answer):
    """What one slice of work came to. While it is ``making``, ask again; with ``wait``, after ``wait_s``."""

    state: Literal["making", "ready", "wait", "no_room"]
    made: int
    of: int
    wait_s: int = 0
    why: Optional[str] = Field(default=None, description="Why it does not go on now, for a person.")


# --------------------------------------------------------------------------- #
# Trying a cut: routes/cut.py. The same twice: routes/copies.py. Taking it elsewhere: routes/export.py
# --------------------------------------------------------------------------- #


class CutRequest(_Sent):
    """A text, or a file of one's own: one of the two."""

    text: Optional[str] = Field(default=None, description="At most 200,000 characters, and 20,000 to cut it by meaning.")
    doc_id: Optional[DocumentId] = None
    cleaning: Cleaning = Cleaning()
    cutting: Cutting = Cutting()
    model: Optional[ModelId] = Field(
        default=None, description="Of the pipeline (vectors.model): a cut by meaning goes by its vectors. Null: the server's own.",
    )


class CutPassage(BaseModel):
    index: int
    text: str
    chars: int
    start: int = Field(description="Where it stands in the file, in characters without white space.")
    end: int
    page: Optional[int] = None
    headings: List[str] = []
    large: Optional[int] = Field(default=None, description="Which of the large pieces it was cut from.")


class CutResponse(_Answer):
    count: int = Field(description="In all. The list may stop earlier.")
    passages: List[CutPassage]
    larges: List[CutPassage] = []
    text: Optional[Literal["read", "put_together"]] = Field(
        default=None, description="Of a file. put_together: from its passages, since it was added before its text was kept.",
    )
    beginning: Optional[int] = Field(
        default=None, description="Of a file that is too long to be cut by meaning in one try: how many characters of its "
                                  "beginning were cut. count is then the passages in these.",
    )


class Copy(BaseModel):
    chunk_id: str
    doc_id: str
    document_name: Optional[str] = None
    text: str


class CopiesResponse(_Answer):
    pairs: List[Tuple[Copy, Copy]]
    alike: List[float] = Field(description="How alike the two of each pair are, from 0 to 1. In the same order, the most alike first.")
    left_out: int = 0


class TypedSetting(BaseModel):
    setting: str
    value: Any


class ExportResponse(_Answer):
    """``typed`` alone when something in it was typed by a person and the request does not say what to do with it."""

    file_name: Optional[str] = None
    text: Optional[str] = None
    typed: List[TypedSetting] = []


# --------------------------------------------------------------------------- #
# What is left: routes/budget.py
# --------------------------------------------------------------------------- #


class Left(BaseModel):
    left: int
    of: int
    resets_at: Optional[int] = Field(default=None, description="Unix time.")


class YourShare(BaseModel):
    questions: Optional[Left] = None
    measuring: Optional[Left] = None


class BudgetResponse(_Answer):
    """Null everywhere on a server without limits."""

    calls: Optional[Left] = Field(default=None, description="To the chat model today, for everyone together.")
    yours: Optional[YourShare] = None
    passages: Optional[Left] = Field(default=None, description="That can be made today, for everyone together.")
    why: Optional[str] = Field(
        default=None, description="Why there is no call to the chat model to be had from where the request comes. Left out otherwise.",
    )

    # No return type: see ``_WithSteps`` in src/api/schemas.py.
    @model_serializer(mode="wrap")
    def _leave_out_what_is_not_there(self, handler):
        response = handler(self)
        if self.why is None:
            response.pop("why", None)
        return response


# --------------------------------------------------------------------------- #
# Test sets: routes/test_sets.py
# --------------------------------------------------------------------------- #


class QuestionSetEntry(BaseModel):
    id: MadeUpId
    name: str
    questions: int
    rev: int
    updated_at: int


class QuestionSetsResponse(_Answer):
    test_sets: List[QuestionSetEntry]
    most: int
    most_questions: int


class QuestionSetRequest(_Sent):
    name: Name
    questions: List[MarkedQuestion] = Field(
        default=[], max_length=1000, description="With PUT: all of them. Without this field only the name is changed.",
    )
    rev: Optional[int] = Field(default=None, description="With PUT: of the copy that was changed. 409 changed_elsewhere if it is old.")


class QuestionSetResponse(_Answer):
    entry: QuestionSetEntry
    questions: List[MarkedQuestion] = Field(description="A mark without a place is no longer in its file.")


class FindRequest(_Sent):
    doc_id: DocumentId
    quote: Annotated[str, StringConstraints(min_length=1, max_length=1000)]


class QuotePlace(BaseModel):
    start: int
    end: int
    page: Optional[int] = None


class FindResponse(_Answer):
    places: List[QuotePlace]


class ImportRequest(_Sent):
    form: Literal["csv", "jsonl"]
    text: Annotated[str, StringConstraints(max_length=2_000_000)]


class ImportProblem(BaseModel):
    line: int = Field(description="From 1.")
    message: str


class ImportResponse(_Answer):
    added: int
    problems: List[ImportProblem]


# --------------------------------------------------------------------------- #
# Runs: routes/evaluate.py
# --------------------------------------------------------------------------- #


class SuggestRequest(_Sent):
    doc_ids: Optional[List[DocumentId]] = Field(default=None, max_length=200)


class SuggestResponse(_Answer):
    questions: List[MarkedQuestion] = Field(description="Not saved: a person looks through them first.")


class StartRunRequest(_Sent):
    test_set: MadeUpId
    pipeline: Optional[MadeUpId] = Field(default=None, description="Null: as the site does it.")
    metrics: List[str] = Field(min_length=1, max_length=50)
    k: int = Field(default=5, ge=1, le=20)
    judged: int = Field(default=0, ge=0, le=10)


class RunCostsResponse(_Answer):
    """What a run will take, told before anything is done."""

    searches: int
    answers: int = Field(description="How many of the questions get an answer: the first ones.")
    judged: int = Field(description="How many of these answers are judged: the first ones.")
    calls: int = Field(description="How many calls to the chat model it takes at most.")
    seconds: float = Field(description="About how long it works. Waiting for the calls of another day comes on top.")
    calls_left: Optional[int] = Field(description="How many this account has left now for measuring. Null: no limit, or none is needed.")
    calls_a_day: Optional[int] = Field(description="How many it has in a day. Null: no limit of its own.")
    days: Optional[int] = Field(description="On how many days it has work to do at least. Null: that cannot be told.")
    why: Optional[str] = Field(description="Where there are fewer calls than it can take: what is measured now and what later.")


class RunStartedResponse(RunCostsResponse):
    id: MadeUpId


class RunEntry(BaseModel):
    id: MadeUpId
    made_at: int
    state: RunState
    done: int
    of: int
    test_set: MadeUpId
    test_set_name: str
    pipeline_name: Optional[str] = Field(default=None, description="Null: as the site does it.")
    k: int
    metrics: List[str] = Field(description="What was chosen, by the ids of the metrics.")
    judged: int = Field(description="How many of the questions, from the first on, were to get an answer that is judged.")
    averages: Dict[str, Optional[float]] = Field(default={}, description="By the id of the metric. Null: no question has it.")
    goes_on_at: Optional[int] = Field(default=None, description="Unix time. While it waits for the chat model: when it can go on.")
    why: Optional[str] = Field(default=None, description="And why it waits.")


class RunsResponse(_Answer):
    runs: List[RunEntry]
    offered: List[str] = Field(description="The metrics that this server has now, by their ids.")


class FoundPassage(BaseModel):
    """The words that stand at a place of a file now. Looked up as the run is read; null once the file is gone."""

    text: Optional[str] = None
    document_name: Optional[str] = None


class MeasuredQuestion(Result):
    why_none: Dict[str, str] = Field(default={}, description="Why a metric has no value here, in a few words, by its id.")


class RunResponse(_Answer):
    entry: RunEntry
    pipeline: Pipeline
    questions: List[MarkedQuestion]
    results: List[MeasuredQuestion] = Field(description="In the order of the questions, as far as it is.")
    texts: Dict[str, FoundPassage] = Field(default={}, description="By \"doc_id:start:end\", for the passages in the results.")
    texts_left_out: int = Field(default=0, description="Passages whose words are not in `texts`, because the answer would be too large.")


class GoResponse(_Answer):
    """What one slice of a run came to."""

    entry: RunEntry
    results: List[MeasuredQuestion] = Field(description="Those that this slice added or went on with, whole.")
    wait_s: int = 0
    why: Optional[str] = None


class Compared(BaseModel):
    id: str
    a: Optional[float]
    b: Optional[float]
    difference: Optional[float] = Field(description="b less a, over the questions that both have.")
    low: Optional[float] = Field(description="The middle 95% of 10,000 draws of the questions lie from here")
    high: Optional[float] = Field(description="to here. With 0 between the two there is no clear difference.")
    better: int = Field(description="How many questions b did better.")
    worse: int
    same: int


class CompareResponse(_Answer):
    metrics: List[Compared]
    questions: int
    warning: Optional[str] = None
