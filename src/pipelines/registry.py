"""
Every option a pipeline can choose, and the parts that the packages take from each other.

The list is whole from the first day: each option names the function that does it, the settings it reads, how
many calls to the chat model it takes for one question, and whether the hosted site has it. One whose file is not
there yet is not offered, and that is all there is to it: whoever writes the file changes nothing here. The words
for people are the site's (``frontend/src/lib/pipelines/words.ts``).

``scripts/write_pipeline_options.py`` writes the list down for the site. What is in it does not depend on which
files there are; that is told by :func:`offered`, which ``GET /pipelines`` answers with.
"""

from __future__ import annotations

import importlib
from typing import Any, Dict, Generic, List, Literal, Mapping, NamedTuple, Optional, Tuple, TypeVar, cast

from src.pipelines.contracts import (
    CutUp,
    Follow,
    ForAQuestion,
    ForMeasuring,
    InFront,
    MakeWordIndex,
    NotThereYet,
    OwnPassages,
    Search,
    SegmentsOf,
    Through,
    VectoriseWith,
)
from src.pipelines.spec import Answer, Pipeline

# --------------------------------------------------------------------------- #
# Finding a function by its path
# --------------------------------------------------------------------------- #


def load(path: str) -> Optional[Any]:
    """What ``"src.pipelines.cutting.headings:cut"`` names, or None while its file, or the function in it, is not
    there. A file that is there and does not load raises what is wrong with it."""
    module, _, name = path.partition(":")
    try:
        found = importlib.import_module(module)
    except ModuleNotFoundError as exc:
        if exc.name and f"{module}.".startswith(f"{exc.name}."):
            return None
        raise  # it is there, and needs something that is not
    return getattr(found, name, None)


T = TypeVar("T")


class Part(Generic[T]):
    """Something one package makes and others call. It is looked up as it is needed, so that nobody has to wait for the
    file; in a test ``standins.put_in_place`` puts something in its place."""

    def __init__(self, path: str, what: str):
        self.path, self.what = path, what

    def if_there(self) -> Optional[T]:
        return cast(Optional[T], load(self.path))

    def __call__(self) -> T:
        """It, or :class:`NotThereYet`."""
        part = self.if_there()
        if part is None:
            raise NotThereYet(self.what)
        return part


#: Made by ``texts``.
SEGMENTS_OF = Part[SegmentsOf]("src.pipelines.sources:segments_of", "Cutting a file another way")
#: Made by ``cuts``.
CUT_UP = Part[CutUp]("src.pipelines.cutting:cut_up", "Cutting a file another way")
IN_FRONT = Part[InFront]("src.pipelines.cutting.in_front:in_front", "Cutting a file another way")
#: Made by ``models``. (``src/pipelines/extra_models.py`` says whether those of a pipeline fit into memory together.)
VECTORISE = Part[VectoriseWith]("src.embedding_models:vectorise", "Choosing a model")
#: Made by ``search``.
WORD_INDEX = Part[MakeWordIndex]("src.pipelines.searching.look:Words", "Searching by words")
#: Made by ``run``.
SEARCH = Part[Search]("src.pipelines.run:search", "Searching through a pipeline")
THROUGH = Part[Through]("src.pipelines.run:through", "Asking through a pipeline")
PIPELINES_FOLLOW = Part[Follow]("src.pipelines.store:follow", "Keeping pipelines")
#: Made by ``measures``.
FOLLOW = Part[Follow]("src.evaluation.sets:follow", "Keeping test questions")
#: The words of passages that pipelines cut for themselves, for a saved conversation (routes/conversations.py).
OWN_PASSAGES = Part[OwnPassages]("src.pipelines.sets:own_passages", "Asking through a pipeline")
#: Made by ``desk``.
FOR_A_QUESTION = Part[ForAQuestion]("src.chat_desk:for_a_question", "Sharing out the chat model")
FOR_MEASURING = Part[ForMeasuring]("src.chat_desk:for_measuring", "Sharing out the chat model")


# --------------------------------------------------------------------------- #
# The options
# --------------------------------------------------------------------------- #

Hosted = Literal["yes", "small", "no"]


class When(NamedTuple):
    """Which setting chooses an option, and how: it ``equals`` the value, is a list that ``has`` it, is ``set`` at all
    (not off, not 0, not empty), or is some ``other`` value than those that choose an option of their own."""

    setting: str
    how: Literal["equals", "has", "set", "other"] = "set"
    value: Any = None

    def holds_for(self, pipeline: Pipeline) -> bool:
        now = pipeline.setting(self.setting)
        if self.how == "equals":
            return now == self.value
        if self.how == "has":
            return self.value in now
        if self.how == "other":
            return now not in [o.when.value for o in OPTIONS if o.when and o.when.setting == self.setting and o.when.how == "equals"]
        return bool(now)


class Option(NamedTuple):
    id: str  # "cutting.headings": the stage, and a name within it
    when: Optional[When]  # None: nothing chooses it, it is always so once it is there
    functions: Tuple[str, ...]  # all of them are needed; none: today's code does it
    reads: Tuple[str, ...] = ()  # the settings that change what it does
    # To the chat model for one question, beside the one for the answer: fewest and most, whatever the settings say.
    # ``calls_a_question`` goes by them.
    calls: Tuple[int, int] = (0, 0)
    hosted: Hosted = "yes"  # "small": within narrower bounds; "no": only a copy on one's own machine
    most_hosted: Tuple[Tuple[str, int], ...] = ()  # those bounds, by setting
    ready: Optional[str] = None  # a function that says, given the option's id, whether what it needs is on this server

    @property
    def stage(self) -> str:
        return self.id.partition(".")[0]

    def there(self) -> bool:
        if any(load(path) is None for path in self.functions):
            return False
        ready = load(self.ready) if self.ready else None
        return ready is None or bool(ready(self.id))

    def load(self) -> Any:
        """Its function, or :class:`NotThereYet`. For an option that has exactly one."""
        [path] = self.functions
        function = load(path)
        if function is None:
            raise NotThereYet("This choice")
        return function


class Stage(NamedTuple):
    name: str  # that of its settings in ``Pipeline``; ``facts`` and ``changed_file`` have none
    side: Literal["files", "question"]  # "files": a change makes the passages anew


STAGES: Tuple[Stage, ...] = (
    Stage("cleaning", "files"),
    Stage("facts", "files"),
    Stage("changed_file", "files"),
    Stage("cutting", "files"),
    Stage("vectors", "files"),
    Stage("copies", "question"),
    Stage("question", "question"),
    Stage("searching", "question"),
    Stage("second_reading", "question"),
    Stage("sent", "question"),
    Stage("answer", "question"),
    Stage("steps", "question"),
)

_IN = "src.pipelines"
_REPHRASE = (f"{_IN}.question.rephrase:rephrase",)  # one call for all that is asked of it together
_CHOOSE = (f"{_IN}.choosing:choose",)
_SIZES = ("cutting.size", "cutting.overlap")
_MODELS_READY = "src.embedding_models:ready"
_READERS_READY = f"{_IN}.rereading.models:ready"

OPTIONS: Tuple[Option, ...] = (
    # Cleaning: ``contracts.Clean``
    Option("cleaning.tidy", When("cleaning.tidy"), (f"{_IN}.cleaning.tidy:clean",)),
    Option("cleaning.repeated_lines", When("cleaning.repeated_lines"), (f"{_IN}.cleaning.repeated_lines:clean",),
           ("cleaning.repeated_lines",)),
    Option("cleaning.column_names", When("cleaning.column_names"), (f"{_IN}.cleaning.column_names:clean",)),
    Option("cleaning.hide", When("cleaning.hide"), (f"{_IN}.cleaning.hide:clean",), ("cleaning.hide",)),
    # What is known of a file and of a passage: the ``facts`` of a set
    Option("facts.from_the_file", None, (f"{_IN}.facts:from_the_file",)),
    Option("facts.in_the_text", When("searching.only.names_year"), (f"{_IN}.facts:in_the_text",)),
    # A file that is added again and has changed
    Option("changed_file.replace", None, (f"{_IN}.sources:replace",)),
    Option("changed_file.keep_both", None, ()),
    # Cutting: ``contracts.Cut``
    Option("cutting.length", When("cutting.by", "equals", "length"), (f"{_IN}.cutting.length:cut",), _SIZES),
    Option("cutting.sentences", When("cutting.by", "equals", "sentences"), (f"{_IN}.cutting.sentences:cut",), _SIZES),
    Option("cutting.breaks", When("cutting.by", "equals", "breaks"), (f"{_IN}.cutting.breaks:cut",), _SIZES),
    Option("cutting.headings", When("cutting.by", "equals", "headings"), (f"{_IN}.cutting.headings:cut",),
           (*_SIZES, "cutting.deepest_heading")),
    Option("cutting.meaning", When("cutting.by", "equals", "meaning"), (f"{_IN}.cutting.meaning:cut",), ("cutting.size", "cutting.jump")),
    Option("cutting.large", When("cutting.large"), (f"{_IN}.cutting.large:cut_up",), ("cutting.large.size", "cutting.large.swap")),
    # Vectors
    Option("vectors.minilm", When("vectors.model", "equals", "all-MiniLM-L6-v2"), ("src.embedding_models:vectorise",), ready=_MODELS_READY),
    Option("vectors.bge_small", When("vectors.model", "equals", "bge-small-en-v1.5"), ("src.embedding_models:vectorise",), ready=_MODELS_READY),
    Option("vectors.any_other", When("vectors.model", "other"), ("src.embedding_models:vectorise",), ("vectors.model",), hosted="no",
           ready=_MODELS_READY),
    Option("vectors.name_in_front", When("vectors.in_front", "has", "name"), (f"{_IN}.cutting.in_front:in_front",)),
    Option("vectors.heading_in_front", When("vectors.in_front", "has", "heading"), (f"{_IN}.cutting.in_front:in_front",)),
    # Passages that say the same: ``contracts.WithoutCopies``
    Option("copies.exact", When("copies.exact"), (f"{_IN}.copies:exact",)),
    Option("copies.near", When("copies.near"), (f"{_IN}.copies:near",), ("copies.near",)),
    # The question: ``contracts.Tidy``, ``ChooseRoute`` and ``Rephrase``
    Option("question.follow_up", When("question.follow_up_turns"), (), ("question.follow_up_turns",), calls=(0, 1)),
    Option("question.clean_up", When("question.clean_up"), (f"{_IN}.question.rules:clean_up",)),
    Option("question.abbreviations", When("question.abbreviations"), (f"{_IN}.question.rules:abbreviations",), ("question.abbreviations",)),
    Option("question.route_by_rules", When("question.route", "equals", "rules"), (f"{_IN}.question.rules:route",)),
    Option("question.route_by_model", When("question.route", "equals", "model"), _REPHRASE, calls=(1, 1), hosted="small"),
    Option("question.wordings", When("question.wordings"), _REPHRASE, ("question.wordings",), calls=(1, 1), hosted="small"),
    Option("question.imagined", When("question.imagined"), _REPHRASE, ("question.imagined",), calls=(1, 1), hosted="small"),
    Option("question.wider", When("question.wider"), _REPHRASE, calls=(1, 1), hosted="small"),
    Option("question.parts", When("question.parts"), _REPHRASE, ("question.parts",), calls=(1, 1), hosted="small"),
    # Searching: ``contracts.Look`` and ``Merge``
    Option("searching.words", When("searching.by", "equals", "words"), (f"{_IN}.searching.look:words",),
           ("searching.shortlist", "searching.k1", "searching.b")),
    Option("searching.meaning", When("searching.by", "equals", "meaning"), (f"{_IN}.searching.look:meaning",), ("searching.shortlist",)),
    Option("searching.both", When("searching.by", "equals", "both"), (f"{_IN}.searching.look:words", f"{_IN}.searching.look:meaning"),
           ("searching.shortlist", "searching.k1", "searching.b")),
    Option("searching.by_place", When("searching.merge", "equals", "place"), (f"{_IN}.searching.merge:by_place",),
           ("searching.constant", "searching.meaning_weight")),
    Option("searching.by_score", When("searching.merge", "equals", "score"), (f"{_IN}.searching.merge:by_score",),
           ("searching.meaning_weight", "searching.scale")),
    # Reading the best again: ``contracts.Reread``
    Option("second_reading.reader", When("second_reading.by", "equals", "reader"), (f"{_IN}.rereading.models:reader",),
           ("second_reading.reads",), most_hosted=(("second_reading.reads", 20),), ready=_READERS_READY),
    Option("second_reading.small_reader", When("second_reading.by", "equals", "small_reader"), (f"{_IN}.rereading.models:small_reader",),
           ("second_reading.reads",), most_hosted=(("second_reading.reads", 20),), ready=_READERS_READY),
    Option("second_reading.chat_model", When("second_reading.by", "equals", "chat_model"), (f"{_IN}.rereading.chat:reread",),
           ("second_reading.reads",), calls=(1, 1), hosted="small", most_hosted=(("second_reading.reads", 20),)),
    # What is sent: ``contracts.Choose`` does all of it
    Option("sent.count", When("sent.count"), _CHOOSE, ("sent.count",)),
    Option("sent.characters", When("sent.characters"), _CHOOSE, ("sent.characters",)),
    Option("sent.nothing_below", When("sent.nothing_below"), _CHOOSE, ("sent.nothing_below",)),
    Option("sent.variety", When("sent.variety"), _CHOOSE, ("sent.variety", "sent.variety_among")),
    Option("sent.neighbours", When("sent.neighbours"), _CHOOSE, ("sent.neighbours",)),
    Option("sent.order", When("sent.order"), _CHOOSE, ("sent.order",)),
    # What the chat model is told: ``contracts.Instruct`` and ``SayWhereFrom``
    Option("answer.instructions", When("answer.add"), (f"{_IN}.answering:instruct",), ("answer.add",)),
    # On its own: the rules in the system part (src/prompting.py) ask for the passages alone, so this one has to change them.
    Option("answer.helpful", When("answer.strict", "equals", False), (f"{_IN}.answering:helpful",)),
    Option("answer.say_where_from", When("answer.say_where_from"), (f"{_IN}.answering:say_where_from",)),
    # Modes: ``contracts.Mode``
    Option("steps.straight", When("steps.mode", "equals", "straight"), (f"{_IN}.run:search",)),
    Option("steps.files_first", When("steps.mode", "equals", "files_first"), (f"{_IN}.modes.files_first:find",), ("steps.files",)),
    Option("steps.names", When("steps.mode", "equals", "names"), (f"{_IN}.modes.names:find",), ("steps.hops",)),
    Option("steps.look_again", When("steps.mode", "equals", "look_again"), (f"{_IN}.modes.look_again:find",),
           ("steps.good_enough",), calls=(0, 1)),
    Option("steps.step_by_step", When("steps.mode", "equals", "step_by_step"), (f"{_IN}.modes.step_by_step:find",),
           ("steps.rounds",), calls=(0, 5), hosted="small", most_hosted=(("steps.rounds", 2),)),
    Option("steps.model_decides", When("steps.mode", "equals", "model_decides"), (f"{_IN}.modes.model_decides:find",),
           ("steps.rounds",), calls=(1, 5), hosted="small", most_hosted=(("steps.rounds", 2),)),
)

BY_ID: Dict[str, Option] = {option.id: option for option in OPTIONS}

#: The settings that belong to no option and are handed to the chat model with each answer. Not every one takes them. Each
#: with what is said of a pipeline that has one of its own where it does nothing.
OF_THE_CHAT_MODEL: Mapping[str, str] = {
    "answer.temperature": "The chat model of this server takes no such setting, so this one is passed over.",
    "answer.max_tokens": (
        "The chat model of this server always gets more room than can be chosen here, since it may think before it writes. So this "
        "setting is passed over."
    ),
}


def not_taken(llm: Any) -> Tuple[str, ...]:
    """Those of :data:`OF_THE_CHAT_MODEL` that change nothing with ``llm``, a provider of ``src/providers`` or the class of one.
    What it sends says so itself: no temperature, or more room for a reply than a pipeline can ask for."""
    most_room = next(bound.le for bound in Answer.model_fields["max_tokens"].metadata if hasattr(bound, "le"))
    takes = {
        "answer.temperature": getattr(llm, "SENDS_TEMPERATURE", True),
        "answer.max_tokens": getattr(llm, "MIN_OUTPUT_TOKENS", 0) < most_room,
    }
    return tuple(path for path in OF_THE_CHAT_MODEL if not takes[path])


# --------------------------------------------------------------------------- #
# Asked of the whole list
# --------------------------------------------------------------------------- #


class Problem(NamedTuple):
    """Why a pipeline cannot be used as it is: the setting it is about, by its path, and a sentence for a person."""

    field: str
    message: str


def chosen(pipeline: Pipeline) -> List[Option]:
    """The options of ``pipeline``, in the order of the stages."""
    return [option for option in OPTIONS if option.when is not None and option.when.holds_for(pipeline)]


def offered(hosted: bool, llm: Any = None) -> List[str]:
    """The ids of the options that can be chosen on this server now, and those settings of the chat model that ``llm`` takes."""
    options = [option.id for option in OPTIONS if not (hosted and option.hosted == "no") and option.there()]
    left_out = not_taken(llm)
    return options + [path for path in OF_THE_CHAT_MODEL if path not in left_out]


def problems(pipeline: Pipeline, hosted: bool) -> List[Problem]:
    """What ``pipeline`` chooses that this server does not have, or not that much of. Whether its settings are in
    their range at all is for ``Pipeline`` itself to say."""
    found = []
    for option in chosen(pipeline):
        assert option.when is not None
        if hosted and option.hosted == "no":
            found.append(Problem(option.when.setting, "This site does not have it. A copy on your own computer does."))
        elif not option.there():
            found.append(Problem(option.when.setting, "This choice is not there yet."))
        elif hosted:
            found += [Problem(path, f"This site goes up to {most}. A copy on your own computer goes further.")
                      for path, most in option.most_hosted if pipeline.setting(path) > most]
    return found


def calls_a_question(pipeline: Pipeline, most_calls: int) -> Tuple[int, int]:
    """How often the chat model is asked for one question: at least, and at most. One call writes the answer, and options that
    share a function share its call. A mode asks as often as its ``rounds`` allow, and where the chat model sorts what a search
    found, it does so for each search of the mode anew. ``most_calls`` is what one question is held to (``pipelines.most_calls``)."""
    mode, rounds = pipeline.steps.mode, pipeline.steps.rounds
    places = pipeline.sent.count if pipeline.sent.characters is None else 2  # with one, there is no second search to ask for
    asks = {
        "look_again": (0, 1), "step_by_step": (int(places > 1), rounds), "model_decides": (1, rounds),
    }.get(mode, (0, 0))
    searches = {
        "names": 2, "look_again": 2, "step_by_step": 1 + rounds, "model_decides": 2 * rounds,  # two at once: ``AT_ONCE`` there
    }.get(mode, 1)
    by_function = {
        option.functions or (option.id,): (0 if mode == "model_decides" else option.calls[0], option.calls[1])  # it words them itself
        for option in chosen(pipeline) if option.calls[1] and option.stage == "question"
    }
    sorts = pipeline.second_reading.by == "chat_model"
    least = asks[0] + sum(fewest for fewest, _ in by_function.values()) + int(sorts)
    most = asks[1] + sum(most for _, most in by_function.values()) + searches * int(sorts)
    return min(most_calls, 1 + least), min(most_calls, 1 + most)
