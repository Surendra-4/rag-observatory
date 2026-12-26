"""What a pipeline is: a choice at every stage, in one value that is stored, compared, exported and shared.

Every default is what the server does without a pipeline: :func:`of_the_server` of a server that nobody has
set up otherwise is ``Pipeline()``. A pipeline is written down whole, so a default that changes later changes
nobody's. ``VERSION`` goes up when a field changes its meaning, and :func:`upgrade` then turns an old body into
a new one; a field that is added with a default needs no new version.

The stages come in two sides. ``files_side`` is the part that decides which passages and vectors there are, and
a change to it makes them anew. Pipelines that agree in it share one *set of passages*, named by ``set_key``. A
change on the side of the question works at once.
"""

from __future__ import annotations

import hashlib
import json
from typing import Annotated, Any, Dict, List, Literal, Mapping, Optional

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

VERSION = 1

#: The settings that hold what a person typed, or that name a file or a date of theirs. Whoever makes a file or a link
#: of a pipeline lists them first and leaves them out unless told otherwise; a link never has files or dates.
TYPED = ("question.abbreviations", "searching.only.documents", "searching.only.labels", "searching.only.added_after", "answer.add")

_Word = Annotated[str, StringConstraints(min_length=1, max_length=100)]
_Id = Annotated[str, StringConstraints(min_length=1, max_length=200)]
ModelId = _Id  # of src/embedding_models.py


class _Stage(BaseModel):
    # A number that is none cannot be written as JSON.
    model_config = ConfigDict(extra="forbid", frozen=True, allow_inf_nan=False)


# ---- The side of the files: a change needs the passages made anew ------------------------------------------------- #


class Cleaning(_Stage):
    tidy: bool = False  # one form of each character, single spaces, words joined that a line end broke
    repeated_lines: Optional[int] = Field(default=None, ge=30, le=90)  # left out if on more than so many % of the pages
    column_names: bool = False  # before each value of a table
    hide: List[Literal["email", "phone", "card"]] = Field(default=[], max_length=3)


class LargePieces(_Stage):
    """Search small, send large: the pieces that the passages are cut from, and are swapped for."""

    size: int = Field(default=1500, ge=1000, le=3000)
    swap: Literal["always", "most"] = "most"  # when more than half of its passages were found


class Cutting(_Stage):
    by: Literal["length", "sentences", "breaks", "headings", "meaning"] = "sentences"
    size: int = Field(default=500, ge=200, le=2000)  # in characters, as the overlap
    overlap: int = Field(default=50, ge=0, le=500)
    deepest_heading: int = Field(default=3, ge=1, le=6)
    jump: int = Field(default=95, ge=80, le=99)  # percentile above which the subject has changed
    large: Optional[LargePieces] = None


class Vectors(_Stage):
    model: ModelId = "all-MiniLM-L6-v2"
    in_front: List[Literal["name", "heading"]] = Field(default=[], max_length=2)  # read by the model before the passage


# ---- The side of the question: a change works at once ------------------------------------------------------------- #


class Copies(_Stage):
    exact: bool = False
    near: Optional[int] = Field(default=None, ge=80, le=99)  # alike from so many %


class Only(_Stage):
    """Which passages are searched at all. Beside, never instead of, what the person may read."""

    documents: List[_Id] = Field(default=[], max_length=200)
    kinds: List[_Word] = Field(default=[], max_length=20)  # loaders: pdf, docx, ...
    labels: List[_Word] = Field(default=[], max_length=20)
    added_after: Optional[int] = Field(default=None, ge=0)  # Unix time
    names_year: Optional[int] = Field(default=None, ge=1, le=9999)  # a year that the passage names


class Searching(_Stage):
    by: Literal["both", "words", "meaning"] = "both"
    shortlist: int = Field(default=10, ge=5, le=50)
    merge: Literal["place", "score"] = "place"
    constant: int = Field(default=60, ge=1, le=1000)
    meaning_weight: float = Field(default=0.5, ge=0, le=1)
    scale: Literal["range", "spread"] = "range"
    k1: float = Field(default=1.5, ge=0.5, le=2.0)
    b: float = Field(default=0.75, ge=0.3, le=0.9)
    only: Only = Only()


class Question(_Stage):
    follow_up_turns: int = Field(default=4, ge=0, le=4)  # no more are read of a conversation (HISTORY_TURNS)
    clean_up: bool = False
    abbreviations: Dict[_Word, _Word] = Field(default={}, max_length=100)
    wordings: int = Field(default=0, ge=0, le=5)
    imagined: int = Field(default=0, ge=0, le=3)
    wider: bool = False
    parts: Annotated[int, AfterValidator(lambda n: 0 if n == 1 else n)] = Field(default=0, ge=0, le=4)  # one part is no part
    route: Literal["off", "rules", "model"] = "off"


class SecondReading(_Stage):
    by: Literal["off", "reader", "small_reader", "chat_model"] = "off"
    reads: int = Field(default=10, ge=5, le=50)


class Sent(_Stage):
    count: int = Field(default=3, ge=1, le=20)
    characters: Optional[int] = Field(default=None, ge=1000, le=12000)  # in place of ``count``
    nothing_below: Optional[float] = Field(default=None, ge=0, le=1)
    variety: Optional[float] = Field(default=None, ge=0.3, le=1)  # MMR's lambda; 1 is no variety
    variety_among: int = Field(default=20, ge=10, le=50)
    neighbours: int = Field(default=0, ge=0, le=2)
    order: Literal["best_first", "both_ends", "as_in_the_file"] = "best_first"


class Answer(_Stage):
    strict: bool = True
    say_where_from: bool = False
    add: str = Field(default="", max_length=500)
    temperature: float = Field(default=0.7, ge=0, le=1)
    max_tokens: int = Field(default=512, ge=128, le=2048)


class Steps(_Stage):
    mode: Literal["straight", "files_first", "names", "look_again", "step_by_step", "model_decides"] = "straight"
    files: int = Field(default=3, ge=1, le=10)
    hops: int = Field(default=1, ge=1, le=2)
    good_enough: float = Field(default=0.0, ge=0, le=1)  # how near the nearest passage has to be: a cosine
    rounds: int = Field(default=2, ge=1, le=5)


class Pipeline(_Stage):
    version: Literal[1] = 1
    cleaning: Cleaning = Cleaning()
    cutting: Cutting = Cutting()
    vectors: Vectors = Vectors()
    copies: Copies = Copies()
    question: Question = Question()
    searching: Searching = Searching()
    second_reading: SecondReading = SecondReading()
    sent: Sent = Sent()
    answer: Answer = Answer()
    steps: Steps = Steps()

    def files_side(self) -> Dict[str, Any]:
        """What the passages depend on, without the settings that this way of cutting does not read."""
        cut = self.cutting.model_dump()
        with_overlap = ("length", "sentences", "breaks", "headings")
        for name, used_by in (("overlap", with_overlap), ("deepest_heading", ("headings",)), ("jump", ("meaning",))):
            if self.cutting.by not in used_by:
                del cut[name]
        if cut["large"]:
            del cut["large"]["swap"]  # settled when they are found
        cleaning = {**self.cleaning.model_dump(), "hide": sorted(set(self.cleaning.hide))}
        vectors = {**self.vectors.model_dump(), "in_front": sorted(set(self.vectors.in_front))}
        return {"cleaning": cleaning, "cutting": cut, "vectors": vectors}

    def set_key(self) -> str:
        """The name of the set of passages this pipeline searches. The same choices give the same one."""
        written = json.dumps({"v": self.version, **self.files_side()}, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(written.encode("utf-8")).hexdigest()[:16]

    def reads_the_library(self, server: Pipeline) -> bool:
        """Whether it needs no set of its own, because its side of the files is that of ``server``
        (:func:`of_the_server`): it then searches the passages that everybody's questions do."""
        return self.set_key() == server.set_key()

    def setting(self, path: str) -> Any:
        """The value of ``"cutting.size"``, or of any other setting by its path. None below a part that is not there."""
        value: Any = self
        for name in path.split("."):
            value = getattr(value, name) if value is not None else None
        return value

    def differences(self) -> Dict[str, Any]:
        """Only what is not a default: what a link holds, and what a page says of a pipeline in a line."""
        return self.model_dump(exclude_defaults=True)

    def typed(self) -> Dict[str, Any]:
        """What of :data:`TYPED` is filled in, by its path."""
        return {path: self.setting(path) for path in TYPED if self.setting(path)}

    def without(self, *paths: str) -> Pipeline:
        """The same with these settings as they are by default."""
        body = self.model_dump()
        for path in paths:
            *parts, name = path.split(".")
            holds = body
            for part in parts:
                holds = holds.get(part) or {}
            holds.pop(name, None)
        return Pipeline.model_validate(body)


def upgrade(body: Mapping[str, Any]) -> Pipeline:
    """A pipeline from what was stored or exported, by this version or an earlier one. Raises pydantic's
    ``ValidationError`` for anything else: a later version, a setting there is none of, a number out of its range."""
    return Pipeline.model_validate(dict(body))


def of_the_server(settings: Any) -> Pipeline:
    """What the admin's settings come to: the pipeline "As the site does it". Not stored: it follows them.

    Built without checking, since they may lie outside what a person can choose here (passages of 100 characters)."""
    expansion, reading = settings.query_expansion, settings.reranker
    ways = expansion.strategies if expansion.enabled else []

    def with_these(stage: Any, **values: Any) -> Any:
        return type(stage).model_construct(**{**dict(stage), **values})

    default = Pipeline()
    return with_these(
        default,
        cutting=with_these(default.cutting, size=settings.chunker.chunk_size, overlap=settings.chunker.overlap),
        vectors=with_these(default.vectors, model=settings.embedder.model_name),
        question=with_these(
            default.question,
            wordings=expansion.multi_query_count if "multi_query" in ways else 0,
            imagined=expansion.hyde_count if "hyde" in ways else 0,
        ),
        searching=with_these(
            default.searching, shortlist=settings.retrieval.candidates_per_modality, constant=settings.retrieval.rrf_k,
        ),
        # The site reads as many again as each search gives.
        second_reading=with_these(default.second_reading, by="reader", reads=settings.retrieval.candidates_per_modality)
        if reading.enabled else default.second_reading,
    )
