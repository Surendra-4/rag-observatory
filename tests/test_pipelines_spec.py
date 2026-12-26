"""What a pipeline is (src/pipelines/spec.py): its defaults are what the server does today, and it goes into the database,
into a file and into a link and comes back the same."""

from __future__ import annotations

import inspect
import json

import pytest
from pydantic import ValidationError

from src.api.schemas import AskRequest
from src.config import Settings
from src.pipelines.registry import calls_a_question
from src.pipelines.spec import (
    TYPED,
    Answer,
    Cleaning,
    Cutting,
    LargePieces,
    Only,
    Pipeline,
    Question,
    Searching,
    SecondReading,
    Sent,
    Steps,
    Vectors,
    of_the_server,
    upgrade,
)
from src.providers.base import ModelProvider
from src.rag_pipeline import HISTORY_TURNS

BUSY = Pipeline(
    cleaning=Cleaning(tidy=True, repeated_lines=60, hide=["phone", "email"]),
    cutting=Cutting(by="headings", size=1000, overlap=0, large=LargePieces()),
    vectors=Vectors(in_front=["name", "heading"]),
    question=Question(abbreviations={"HR": "human resources"}, wordings=3),
    searching=Searching(merge="score", meaning_weight=0.7, shortlist=30, only=Only(documents=["doc_1"], labels=["contract"], added_after=5)),
    second_reading=SecondReading(by="reader"),
    sent=Sent(count=5, variety=0.7),
    answer=Answer(add="Answer in one sentence."),
    steps=Steps(mode="files_first"),
)


@pytest.fixture
def server(monkeypatch, tmp_path) -> Settings:
    """The settings of a server that nobody has set up otherwise."""
    return Settings(_env_file=str(tmp_path / "none"))


def test_without_a_change_a_pipeline_is_what_the_server_does(server):
    as_the_site_does_it = of_the_server(server)
    assert as_the_site_does_it == Pipeline() and as_the_site_does_it.differences() == {}
    assert as_the_site_does_it.model_dump_json() == Pipeline().model_dump_json()  # byte for byte
    assert Pipeline().reads_the_library(as_the_site_does_it)


def test_what_no_setting_says_is_what_the_code_does():
    default, generate = Pipeline(), inspect.signature(ModelProvider.generate).parameters
    assert default.sent.count == AskRequest.model_fields["k_docs"].default
    assert default.question.follow_up_turns == HISTORY_TURNS
    assert (default.answer.max_tokens, default.answer.temperature) == (generate["max_tokens"].default, generate["temperature"].default)


def test_the_admins_settings_are_followed_also_beyond_what_a_person_can_choose(server):
    server.chunker.chunk_size, server.chunker.overlap = 100, 0
    server.retrieval.candidates_per_modality, server.retrieval.rrf_k = 60, 42
    server.query_expansion.enabled, server.query_expansion.strategies = True, ["multi_query", "hyde"]
    server.reranker.enabled = True
    theirs = of_the_server(server)
    assert (theirs.cutting.size, theirs.cutting.overlap, theirs.searching.shortlist, theirs.searching.constant) == (100, 0, 60, 42)
    assert (theirs.question.wordings, theirs.question.imagined, theirs.second_reading.by) == (3, 1, "reader")
    assert theirs.second_reading.reads == 60  # the site reads again whatever its searches give
    assert not Pipeline().reads_the_library(theirs)
    server.query_expansion.enabled = False
    assert (of_the_server(server).question.wordings, of_the_server(server).question.imagined) == (0, 0)


@pytest.mark.parametrize("pipeline", [Pipeline(), BUSY], ids=["default", "busy"])
def test_it_comes_back_from_json_the_same_whole_or_as_its_differences(pipeline):
    assert upgrade(json.loads(pipeline.model_dump_json())) == pipeline
    assert upgrade(json.loads(json.dumps(pipeline.differences()))) == pipeline


@pytest.mark.parametrize("body", [
    {"version": 2}, {"cutting": {"by": "magic"}}, {"cutting": {"size": 199}}, {"cutting": {"size": "large"}}, {"rubbish": 1},
    {"sent": {"count": 0}}, {"steps": {"good_enough": float("nan")}}, {"answer": {"add": "a" * 501}},
    {"searching": {"only": {"documents": ["d"] * 201}}}, {"question": {"abbreviations": {str(n): "x" for n in range(101)}}},
])
def test_nothing_else_is_taken(body):
    with pytest.raises(ValidationError):
        upgrade(body)


def test_no_more_turns_can_be_asked_for_than_are_read():
    upgrade({"question": {"follow_up_turns": HISTORY_TURNS}})
    with pytest.raises(ValidationError):
        upgrade({"question": {"follow_up_turns": HISTORY_TURNS + 1}})


def test_one_part_of_a_question_is_no_part_and_costs_no_call():
    assert upgrade({"question": {"parts": 1}}) == Pipeline()
    assert calls_a_question(upgrade({"question": {"parts": 1}}), 6) == calls_a_question(Pipeline(), 6)


def test_it_does_not_change_under_anyones_hands():
    with pytest.raises(ValidationError):
        Pipeline().sent.count = 5  # type: ignore[misc]


# ---- Sets of passages ---- #


def test_a_change_on_the_side_of_the_question_needs_no_passages_made_anew():
    on_the_questions_side = {name: getattr(BUSY, name) for name in ("copies", "question", "searching", "second_reading", "sent", "answer", "steps")}
    assert Pipeline(**on_the_questions_side).set_key() == Pipeline().set_key()


@pytest.mark.parametrize("one, other, same", [
    (Cutting(jump=90), Cutting(), True),  # read only by a cut at a change of subject
    (Cutting(by="meaning", jump=90), Cutting(by="meaning"), False),
    (Cutting(deepest_heading=1), Cutting(), True),
    (Cutting(by="headings", deepest_heading=1), Cutting(by="headings"), False),
    (Cutting(by="meaning", overlap=0), Cutting(by="meaning"), True),  # a cut by meaning repeats nothing
    (Cutting(by="headings", overlap=0), Cutting(by="headings"), False),
    (Cutting(large=LargePieces(swap="always")), Cutting(large=LargePieces(swap="most")), True),  # settled when they are found
    (Cutting(large=LargePieces()), Cutting(), False),
    (Cutting(size=501), Cutting(), False),
], ids=str)
def test_pipelines_that_cut_the_same_share_a_set(one, other, same):
    assert (Pipeline(cutting=one).set_key() == Pipeline(cutting=other).set_key()) is same


def test_the_order_in_which_something_was_ticked_makes_no_other_set():
    one = Pipeline(cleaning=Cleaning(hide=["phone", "email"]), vectors=Vectors(in_front=["name", "heading"]))
    other = Pipeline(cleaning=Cleaning(hide=["email", "phone"]), vectors=Vectors(in_front=["heading", "name"]))
    assert one.set_key() == other.set_key() != Pipeline().set_key()


def test_the_name_of_a_set_never_changes():
    """Sets are stored under it: with another one everybody's would be made anew."""
    assert len(Pipeline().set_key()) == 16 and Pipeline().set_key().startswith("3cfe7f")


# ---- What a person typed ---- #


def test_what_a_person_typed_is_listed_and_can_be_left_out():
    assert BUSY.typed() == {
        "question.abbreviations": {"HR": "human resources"}, "searching.only.documents": ["doc_1"], "searching.only.labels": ["contract"],
        "searching.only.added_after": 5, "answer.add": "Answer in one sentence.",
    }
    without = BUSY.without(*TYPED)
    assert without.typed() == {} and without.cutting == BUSY.cutting and without.searching.shortlist == 30
    assert Pipeline().typed() == {} and Pipeline().without(*TYPED) == Pipeline()
    assert Pipeline().without("cutting.large.size") == Pipeline()  # below a part that is off


def test_every_free_text_of_the_schema_is_among_what_is_typed():
    """Else it would go along with a link without anyone being asked."""
    from scripts.write_pipeline_options import settings_of
    from src.pipelines.registry import STAGES

    free = {
        setting["id"] for stage in STAGES for setting in settings_of(stage.name)
        if setting["kind"] in ("text", "pairs") or (setting["kind"] == "list" and "choices" not in setting)
    }
    assert free - set(TYPED) == {"vectors.model", "searching.only.kinds"}  # the id of a model, and of a loader
