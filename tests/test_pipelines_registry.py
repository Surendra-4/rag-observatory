"""The list of options and of parts (src/pipelines/registry.py). It is whole from the first day, and whatever is not there
yet is not offered. When a package adds its file, the tests here hold it to its contract: nothing has to be added to them."""

from __future__ import annotations

import importlib
import inspect
import pkgutil
from typing import Any, Dict, Iterator, Tuple, get_args

import pytest

import src.evaluation as evaluation_package
import src.pipelines as pipelines
from src.evaluation import contracts as evaluation
from src.pipelines import registry, spec
from src.pipelines.contracts import NotThereYet
from src.pipelines.registry import BY_ID, OPTIONS, STAGES, Option, When
from src.pipelines.spec import Cutting, LargePieces, Pipeline, Question, Searching, SecondReading, Sent, Steps, Vectors
from tests.pipelines.standins import put_in_place

THERE = [option for option in OPTIONS if option.functions and option.there()]

# How many arguments the function of an option takes, by its path without "src.pipelines.": see src/pipelines/contracts.py.
ARGUMENTS: Dict[str, int] = {
    **{f"cleaning.{name}:clean": 2 for name in ("tidy", "repeated_lines", "column_names", "hide")},
    **{f"cutting.{name}:cut": 3 for name in ("length", "sentences", "breaks", "headings", "meaning")},
    "cutting.large:cut_up": 3, "cutting.in_front:in_front": 3,
    "copies:exact": 3, "copies:near": 3,
    "question.rules:clean_up": 2, "question.rules:abbreviations": 2, "question.rules:route": 3, "question.rephrase:rephrase": 3,
    "searching.look:words": 5, "searching.look:meaning": 5, "searching.merge:by_place": 2, "searching.merge:by_score": 2,
    "rereading.models:reader": 5, "rereading.models:small_reader": 5, "rereading.chat:reread": 5,
    "choosing:choose": 6, "answering:instruct": 1, "answering:helpful": 1, "answering:say_where_from": 2,
    **{f"modes.{name}:find": 2 for name in ("files_first", "names", "look_again", "step_by_step", "model_decides")},
}


def test_each_option_has_a_name_of_its_own_and_a_stage():
    assert len(BY_ID) == len(OPTIONS)
    assert {option.stage for option in OPTIONS} == {stage.name for stage in STAGES}
    assert set(Pipeline.model_fields) - {"version"} == {stage.name for stage in STAGES} - {"facts", "changed_file"}


def test_the_two_sides_are_those_of_the_schema():
    files = {stage.name for stage in STAGES if stage.side == "files"}
    assert files - {"facts", "changed_file"} == set(Pipeline().files_side())


def test_every_setting_that_an_option_names_is_there():
    for option in OPTIONS:
        for path in [*option.reads, *(path for path, _ in option.most_hosted), *([option.when.setting] if option.when else [])]:
            at: Any = Pipeline(cutting=Cutting(large=LargePieces()))
            for name in path.split("."):
                assert name in type(at).model_fields, f"{option.id}: {path}"
                at = getattr(at, name)


def test_every_way_to_choose_has_an_option():
    """No choice in the schema leads nowhere: each has an option, but for those that mean "not at all"."""
    ways = {
        "cutting.by": Cutting, "searching.by": Searching, "searching.merge": Searching, "second_reading.by": SecondReading,
        "question.route": Question, "steps.mode": Steps,
    }
    for path, stage in ways.items():
        choices = set(get_args(spec.__dict__[stage.__name__].model_fields[path.rpartition(".")[2]].annotation)) - {"off"}
        assert {option.when.value for option in OPTIONS if option.when and option.when.setting == path} == choices, path


def test_an_option_is_chosen_by_its_setting():
    def ids(pipeline: Pipeline) -> set:
        return {option.id for option in registry.chosen(pipeline)}

    assert ids(Pipeline()) == {
        "cutting.sentences", "vectors.minilm", "question.follow_up", "searching.both", "searching.by_place", "sent.count", "sent.order",
        "steps.straight",
    }
    assert "vectors.bge_small" in ids(Pipeline(vectors=Vectors(model="bge-small-en-v1.5")))
    assert ids(Pipeline(vectors=Vectors(model="e5", in_front=["heading"]))) >= {"vectors.any_other", "vectors.heading_in_front"}
    assert not ids(Pipeline(vectors=Vectors(in_front=["heading"]))) & {"vectors.any_other", "vectors.name_in_front"}
    assert When("answer.strict", "equals", False).holds_for(Pipeline(answer=spec.Answer(strict=False)))


# ---- What is not there yet ---- #


def test_an_option_whose_file_is_not_there_is_not_offered_and_is_once_it_is(monkeypatch):
    path = "src.pipelines.not_written_yet.by_magic:cut"
    monkeypatch.setattr(registry, "OPTIONS", (Option("cutting.magic", None, (path,)),))
    [option] = registry.OPTIONS
    assert registry.load(path) is None and not option.there() and registry.offered(hosted=True) == [*registry.OF_THE_CHAT_MODEL]
    with pytest.raises(NotThereYet, match="is not there yet"):
        option.load()
    put_in_place(monkeypatch, path, len)
    assert option.load() is len and registry.offered(hosted=True) == ["cutting.magic", *registry.OF_THE_CHAT_MODEL]


@pytest.mark.parametrize("provider, takes", [
    ("ollama", ["answer.temperature", "answer.max_tokens"]), ("groq", ["answer.temperature"]), ("openrouter", ["answer.temperature"]),
    ("openai", []), ("anthropic", []), ("gemini", []),
])
def test_a_setting_is_offered_only_where_the_chat_model_takes_it(provider, takes):
    from src.providers import list_provider_capabilities
    from src.providers.registry import get_provider_class

    llm = get_provider_class(provider)
    assert [path for path in registry.offered(True, llm) if path in registry.OF_THE_CHAT_MODEL] == takes
    assert sorted([*takes, *registry.not_taken(llm)]) == sorted(registry.OF_THE_CHAT_MODEL)
    # It goes by what the class of the provider says, and none is left out here.
    assert {one.name for one in list_provider_capabilities()} == {"ollama", "groq", "openrouter", "openai", "anthropic", "gemini"}


def test_the_settings_of_the_chat_model_are_settings_and_no_options():
    for path in registry.OF_THE_CHAT_MODEL:
        assert path not in BY_ID and Pipeline().setting(path) is not None
    assert not [path for option in OPTIONS for path in option.reads if path in registry.OF_THE_CHAT_MODEL]


def test_a_function_that_is_missing_in_its_file_is_not_there_and_a_file_that_does_not_load_says_so(monkeypatch, tmp_path):
    assert registry.load("src.pipelines.spec:no_such_function") is None
    monkeypatch.syspath_prepend(tmp_path)
    (tmp_path / "half_done.py").write_text("import a_library_nobody_has\n")
    with pytest.raises(ModuleNotFoundError, match="a_library_nobody_has"):
        registry.load("half_done:cut")


def test_what_an_option_needs_has_to_be_on_the_server_too(monkeypatch):
    put_in_place(monkeypatch, "src.embedding_models:vectorise", len)
    put_in_place(monkeypatch, "src.embedding_models:ready", lambda option: option == "vectors.minilm")
    assert BY_ID["vectors.minilm"].there() and not BY_ID["vectors.bge_small"].there()


def test_a_part_is_found_when_it_is_needed_and_says_what_is_missing(monkeypatch):
    part = registry.Part[Any]("src.pipelines.not_written_yet:make", "Making it")
    assert part.if_there() is None
    with pytest.raises(NotThereYet) as refused:
        part()
    assert (refused.value.code, refused.value.status, refused.value.message) == ("not_there_yet", 501, "Making it is not there yet.")
    put_in_place(monkeypatch, part.path, "made")
    assert part() == part.if_there() == "made"


def test_problems_name_the_setting_and_say_why(monkeypatch):
    monkeypatch.setattr(Option, "there", lambda option: option.id != "cutting.meaning")
    told = Pipeline(
        cutting=Cutting(by="meaning"), vectors=Vectors(model="e5"), second_reading=SecondReading(by="reader", reads=30),
    )
    assert [problem.field for problem in registry.problems(told, hosted=True)] == ["cutting.by", "vectors.model", "second_reading.reads"]
    assert [problem.field for problem in registry.problems(told, hosted=False)] == ["cutting.by"]
    assert registry.problems(Pipeline(), hosted=True) == []


def test_calls_that_one_question_costs():
    def count(pipeline: Pipeline, most_calls: int = 50) -> Any:
        return registry.calls_a_question(pipeline, most_calls)

    assert count(Pipeline(question=Question(follow_up_turns=0))) == (1, 1)
    assert count(Pipeline()) == (1, 2)  # a follow-up is restated
    together = Question(follow_up_turns=0, wordings=3, imagined=1, wider=True, parts=2, route="model")
    assert count(Pipeline(question=together)) == (2, 2)  # one call for all of them
    alone = Question(follow_up_turns=0)
    sorted_by_it = Pipeline(question=alone, second_reading=SecondReading(by="chat_model"))
    assert count(sorted_by_it) == (2, 2)
    # A mode that searches more than once sorts each time. Besides the answer: what it asks for, and one sorting for each search.
    for mode, rounds, calls, sorting in (
        ("files_first", 2, (1, 1), (2, 2)), ("names", 2, (1, 1), (2, 3)), ("look_again", 2, (1, 2), (2, 4)),
        ("step_by_step", 1, (2, 2), (3, 4)), ("step_by_step", 2, (2, 3), (3, 6)), ("step_by_step", 5, (2, 6), (3, 12)),
        ("model_decides", 1, (2, 2), (3, 4)), ("model_decides", 5, (2, 6), (3, 16)),
    ):
        steps = Steps(mode=mode, rounds=rounds)
        assert count(Pipeline(question=alone, steps=steps)) == calls, (mode, rounds)
        with_sorting = sorted_by_it.model_copy(update={"steps": steps})
        assert count(with_sorting) == sorting, (mode, rounds)
        assert count(with_sorting, 3) == tuple(min(3, n) for n in sorting)  # and never more than one question may take
    assert count(Pipeline(question=together, steps=Steps(mode="step_by_step"))) == (3, 4)
    assert count(Pipeline(question=together, steps=Steps(mode="model_decides"))) == (2, 4)  # which words its searches itself
    assert count(Pipeline(question=alone, steps=Steps(mode="step_by_step"), sent=Sent(count=1))) == (1, 3)  # a request can ask for more


# ---- What is there keeps to its contract ---- #


def test_the_list_of_arguments_is_whole():
    paths = {path.removeprefix("src.pipelines.") for option in OPTIONS for path in option.functions if path.startswith("src.pipelines.")}
    assert paths - set(ARGUMENTS) == {"facts:from_the_file", "facts:in_the_text", "sources:replace", "run:search"}


@pytest.mark.parametrize("option", THERE, ids=lambda option: option.id)
def test_a_function_that_is_there_can_be_called_as_its_contract_says(option):
    for path in option.functions:
        function, count = registry.load(path), ARGUMENTS.get(path.removeprefix("src.pipelines."))
        assert callable(function), path
        if count is not None:
            inspect.signature(function).bind(*range(count))


# How each part is called: as src/pipelines/contracts.py says.
CALLED: Dict[registry.Part, Any] = {
    registry.SEGMENTS_OF: ((1, 2, 3), {"viewer": None}),
    registry.CUT_UP: ((1, 2, 3), {}), registry.IN_FRONT: ((1, 2, 3), {}),
    registry.VECTORISE: ((1,), {}),
    registry.WORD_INDEX: ((1,), {}),
    registry.SEARCH: ((1, 2, 3), {"viewer": 4, "desk": 5, "document_ids": None, "k": None, "steps": None}),
    registry.THROUGH: ((1, 2, 3, 4), {}),
    registry.FOLLOW: ((1, 2, 3, 4), {}), registry.PIPELINES_FOLLOW: ((1, 2, 3, 4), {}), registry.OWN_PASSAGES: ((1, 2, 3), {}),
    registry.FOR_A_QUESTION: ((1, 2), {}), registry.FOR_MEASURING: ((1, 2), {}),
}


def test_the_list_of_parts_is_whole():
    assert set(CALLED) == {part for part in vars(registry).values() if isinstance(part, registry.Part)}


@pytest.mark.parametrize("part", CALLED, ids=lambda part: part.path)
def test_a_part_that_is_there_can_be_called_as_its_contract_says(part):
    there, (given, named) = part.if_there(), CALLED[part]
    if there is None:
        pytest.skip("it is not there yet")
    inspect.signature(there).bind(*given, **named)


def _functions() -> Iterator[Tuple[str, Any]]:
    """Every function and method of the new packages, by its name."""
    for package in (pipelines, evaluation_package):
        for found in pkgutil.walk_packages(package.__path__, f"{package.__name__}."):
            if found.name.startswith("src.pipelines.export.parts.with_"):
                continue  # text for whoever takes a pipeline elsewhere: the server has neither LangChain nor LlamaIndex
            module = importlib.import_module(found.name)
            for name, thing in vars(module).items():
                if getattr(thing, "__module__", None) != module.__name__:
                    continue
                if inspect.isfunction(thing):
                    yield f"{module.__name__}.{name}", thing
                elif inspect.isclass(thing):
                    yield from ((f"{module.__name__}.{name}.{of}", f) for of, f in vars(thing).items() if inspect.isfunction(f))


def test_nobody_gets_anything_of_a_file_without_saying_who_asks():
    """Whoever asks is an argument without a default, wherever there is one: a caller that forgets it fails."""
    asked = {name: inspect.signature(function).parameters for name, function in _functions()}
    says_who = {name: given for name, given in asked.items() if set(given) & {"viewer", "user_id", "may_read", "who"}}
    assert {"src.pipelines.sources.segments_of", "src.pipelines.run.search", "src.pipelines.run._Through.search",
            "src.pipelines.copies.in_the_files", "src.pipelines.make.make", "src.pipelines.contracts.PassageSet.rows"} <= set(says_who)
    for name, given in says_who.items():
        for one in set(given) & {"viewer", "user_id", "may_read", "who"}:
            assert given[one].default is inspect.Parameter.empty, f"{name}({one}=...)"


def test_a_set_is_named_by_the_settings_that_its_way_of_cutting_reads():
    """``Pipeline.files_side`` and the list of options say the same of each way."""
    for option in OPTIONS:
        if option.when and option.when.setting == "cutting.by":
            read = Pipeline(cutting=Cutting(by=option.when.value)).files_side()["cutting"]
            assert {f"cutting.{name}" for name in read} - {"cutting.by", "cutting.large"} == set(option.reads), option.id


def test_the_metrics_have_names_of_their_own_and_those_that_are_there_can_be_called():
    assert len(set(evaluation.METRIC_IDS)) == len(evaluation.METRICS)
    for metric in evaluation.METRICS:
        measure = metric.load()
        if measure is not None:
            inspect.signature(measure).bind(None, 5)
