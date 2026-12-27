"""
The runs of an account: a pipeline measured on a test set.

A run is made with the pipeline and the questions written into it, so a later change of either leaves it as it is.
:mod:`src.evaluation.going` goes on with it; here it is made, stored, read and deleted, and what it will take is worked out
before anything is done.

**A run belongs to one account.** Someone else's is answered as one that never was, and so is one whose test set is gone: it
goes with it. Of too many the oldest goes. All of it is sealed (:mod:`src.pipelines.keeping`): what a list shows by itself, in
``head``, so that a list opens no whole run.

It holds places and no words of a file. Those are looked up as somebody reads it (:func:`words_of`).
"""

from __future__ import annotations

import math
import time
import uuid
from dataclasses import replace
from typing import Any, Dict, Iterable, List, Mapping, NamedTuple, NoReturn, Optional, Sequence, Tuple, cast

from pydantic import ValidationError
from sqlalchemy import CursorResult, delete, exists, false, func, insert, select, update
from sqlalchemy.orm import Session

from src import where_offered
from src.auth.service import hold_account
from src.config import get_settings
from src.db.models import SavedTestRun, SavedTestSet
from src.db.session import session_scope
from src.evaluation import compare as comparing
from src.evaluation import judge, sets
from src.evaluation.contracts import METRICS, Case, MarkedQuestion, Metric, Result, Run, RunState, Stretch, _Kept
from src.evaluation.places import Words
from src.pipelines import registry, store
from src.pipelines.contracts import Refused
from src.pipelines.keeping import closed, opened
from src.pipelines.spec import Pipeline, of_the_server, upgrade

#: How much of a run goes out in one answer, in bytes: a serverless host sends 4.5 MB and no more.
ANSWER_BYTES = 4_000_000

#: About how long a search takes, plain and with a model that reads the best again, and a call to the chat model, in seconds.
SEARCH_S, READING_S, CALL_S = 0.05, 1.0, 8.0
#: About how many tokens a call takes: one that writes an answer, and one that judges it.
ANSWER_TOKENS, JUDGE_TOKENS = 1200, 3500

NOT_ASKED = "Nothing was sent to the chat model, so no judge was asked."
UNREADABLE = "This run cannot be read"

_HEAD, _BODY = "test_runs.head", "test_runs.body"
BY_ID: Dict[str, Metric] = {metric.id: metric for metric in METRICS}


# --------------------------------------------------------------------------- #
# What a run keeps
# --------------------------------------------------------------------------- #


class Measured(Result):
    """What a run keeps of one question, with what it takes to go on with it."""

    answered_as: Optional[str] = None  # the name of what was asked for the answer (``judge.hashed``),
    judged_as: Optional[str] = None  # and for the verdict (``judge.key``)
    found_read: int = 0  # the part of ``read`` and ``wrote`` that the search took
    found_wrote: int = 0


class Said(_Kept):
    """What the chat model said to a search."""

    text: str
    form: Optional[Dict[str, Any]] = None
    read: int = 0
    wrote: int = 0
    model: Optional[str] = None


class InWork(_Kept):
    """What is only needed until a question is done."""

    failed: int = 0  # how often the provider did, in the step that is next
    said: Dict[str, Said] = {}  # by the name of what was asked


class KeptRun(Run):
    """A run as it is stored."""

    results: List[Measured] = []  # type: ignore[assignment]
    in_work: Dict[str, InWork] = {}  # by the id of the question
    worked_ms: int = 0


class Entry(NamedTuple):
    """What a list shows of a run."""

    id: str
    made_at: int
    state: RunState
    done: int
    of: int
    test_set: str
    test_set_name: str
    pipeline_name: Optional[str]
    k: int
    averages: Dict[str, Optional[float]]
    metrics: List[str]
    judged: int
    goes_on_at: Optional[int]  # in Unix seconds, while it waits
    why: Optional[str]


class Whole(NamedTuple):
    """One run, opened."""

    entry: Entry
    run: KeptRun
    rev: int
    held_until: int


class Takes(NamedTuple):
    """What a run will take, before anything is done."""

    searches: int
    answers: int  # how many are written
    judged: int  # how many of them are judged
    calls: int  # to the chat model, at most
    seconds: float  # of work, without waiting for another day
    calls_left: Optional[int]  # for this account now; None: no limit, or no call is needed
    calls_a_day: Optional[int]
    days: Optional[int]  # on how many days it works at least; None: that cannot be told
    why: Optional[str]  # what is measured now and what later, if there are fewer calls than it can take


class Changed(Exception):
    """Somebody else wrote this run, or deleted it."""


def now() -> int:
    """Tests replace it."""
    return int(time.time())


# --------------------------------------------------------------------------- #
# How much there is to do
# --------------------------------------------------------------------------- #


def amounts(metrics: Sequence[str], questions: int, judged: int) -> Tuple[int, int]:
    """How many questions get an answer, and how many of these are judged: in both cases the first ones of the set, so that two
    runs of one set have the same.

    A metric of the answer that needs no judge is measured on every question. What an answer takes is measured on those that
    are written anyway, and only if there are none, on every question too."""
    chosen = [BY_ID[id_] for id_ in metrics]
    judged = min(judged, questions) if any(metric.kind == "judged" for metric in chosen) else 0
    if any(metric.kind == "answer" for metric in chosen):
        return questions, judged
    takes_one = any(metric.kind == "cost" and "answer" in metric.needs for metric in chosen)
    return (judged or (questions if takes_one else 0)), judged


def _calls_to_search(pipeline: Pipeline) -> int:
    """The most calls to the chat model that the search for one test question takes."""
    # A test question is never a follow-up, so nothing is asked to restate it.
    alone = pipeline.model_copy(update={"question": pipeline.question.model_copy(update={"follow_up_turns": 0})})
    return registry.calls_a_question(alone, get_settings().pipelines.most_calls)[1] - 1


def takes(library: Any, user: Any, pipeline: Pipeline, metrics: Sequence[str], questions: int, judged: int) -> Takes:
    """What a run would take. Nothing is made, and nothing is asked. A run that would ask the chat model is refused where
    that is not offered (src/where_offered.py): so none is begun there, and one of searches alone is."""
    answers, judged = amounts(metrics, questions, judged)
    for_the_search = questions * _calls_to_search(pipeline)
    calls = for_the_search + answers + judged
    if calls:
        where_offered.check()
    settings = get_settings().chat_budget
    reads = pipeline.second_reading.by in ("reader", "small_reader")
    seconds = (
        questions * (READING_S if reads else SEARCH_S) + (for_the_search + answers) * _pace(ANSWER_TOKENS)
        + judged * _pace(JUDGE_TOKENS)
    )
    left = registry.FOR_MEASURING()(library, user).left("judging") if calls else None
    a_day = settings.measuring_per_account_per_day if left is not None else None
    short = calls - (calls if left is None else left)
    days = 1 if short <= 0 else None if a_day is None else math.ceil(short / a_day) + bool(left)
    why = None if short <= 0 else _falls_short(calls, left or 0, days, answers, judged, for_the_search)
    return Takes(questions, answers, judged, calls, round(seconds, 1), left, a_day, days, why)


def _pace(tokens: int) -> float:
    """How many seconds pass between two calls of so many tokens. A budget by the minute can make it longer than a call."""
    settings, pace = get_settings().chat_budget, CALL_S
    if settings.calls_per_day is not None:
        share = (100 - settings.share_for_questions) / 100
        for n, a_minute in ((1, settings.calls_per_minute), (tokens, settings.tokens_per_minute)):
            if a_minute is not None and share:
                pace = max(pace, 60 * min(1.0, n / (a_minute * share)))
    return pace


def _falls_short(calls: int, left: int, days: Optional[int], answers: int, judged: int, for_the_search: int) -> str:
    said = f"This run can take {_many(calls, 'call')} to the chat model, and you have {left} left for measuring today."
    if for_the_search:
        said += " Its pipeline asks the chat model for each search too, so a question that finds no call waits."
    else:
        said += f" Every search is measured now. The {_missing(answers, judged)} {'follows' if answers == 1 else 'follow'} as there are calls."
    return said + (f" That is spread over {_many(days, 'day')} at least." if days and days > 1 else "")


def _missing(answers: int, judged: int) -> str:
    return f"{_many(answers, 'answer')} with {'its verdict' if judged == 1 == answers else _many(judged, 'verdict')}" if judged else _many(answers, "answer")


def _many(n: int, what: str) -> str:
    return f"{n:,} {what}{'' if n == 1 else 's'}"


# --------------------------------------------------------------------------- #
# Making one, reading, deleting
# --------------------------------------------------------------------------- #


def offered() -> List[str]:
    """The metrics that this server has."""
    return [metric.id for metric in METRICS if metric.load() is not None]


def plan(library: Any, user: Any, set_id: str, pipeline_id: Optional[str], metrics: Sequence[str], judged: int) -> Takes:
    """What :func:`start` would answer, without making anything."""
    entry = next((one for one in sets.listed(user.id) if one.id == set_id), None)
    if entry is None:
        raise Refused("There is no such test set.", code="not_found", status=404)  # as src.evaluation.sets says it
    pipeline, _ = _pipeline(library, user.id, pipeline_id)
    return takes(library, user, pipeline, _known(metrics, entry.questions), entry.questions, judged)


def start(
    library: Any, user: Any, set_id: str, pipeline_id: Optional[str], metrics: Sequence[str], k: int, judged: int,
) -> Tuple[Entry, Takes]:
    """Keep a new run, with the pipeline and the questions as they are now. Of too many the oldest goes."""
    entry, test_set = sets.read(library, user.id, set_id)
    pipeline, name = _pipeline(library, user.id, pipeline_id)
    metrics = _known(metrics, len(test_set.questions))
    needs = takes(library, user, pipeline, metrics, len(test_set.questions), judged)
    run = KeptRun(pipeline=pipeline, pipeline_name=name, test_set=test_set, metrics=metrics, k=k, judged=judged)
    run_id = uuid.uuid4().hex
    values = _sealed(user.id, run_id, run, 0, None)
    mine = SavedTestRun.user_id == user.id
    with session_scope() as db:
        _alone(db, user.id)
        db.execute(delete(SavedTestRun).where(mine, ~_with_its_set()))
        if db.scalar(select(SavedTestSet.id).where(SavedTestSet.user_id == user.id, SavedTestSet.id == set_id)) is None:
            raise Refused("There is no such test set.", code="not_found", status=404)
        there = db.scalars(select(SavedTestRun.id).where(mine).order_by(SavedTestRun.at.desc(), SavedTestRun.id)).all()
        # Each has a moment of its own, also of two within a second: the list goes by it, and which one is the oldest.
        at = max(now(), (db.scalar(select(func.max(SavedTestRun.at)).where(mine)) or 0) + 1)
        too_many = there[get_settings().pipelines.runs_per_account - 1:]
        if too_many:
            db.execute(delete(SavedTestRun).where(mine, SavedTestRun.id.in_(too_many)))
        db.execute(insert(SavedTestRun).values(user_id=user.id, id=run_id, test_set=entry.id, rev=1, at=at, state="going", **values))
    return read(user.id, run_id).entry, needs


def _known(metrics: Sequence[str], questions: int) -> List[str]:
    if not questions:
        raise Refused("This test set has no questions yet.", code="no_questions", status=409)
    here = offered()
    for id_ in metrics:
        if id_ not in here:
            raise Refused(f"This server has no metric called “{id_[:100]}”.", code="unknown_metric")
    return list(dict.fromkeys(metrics))


def _pipeline(library: Any, user_id: str, pipeline_id: Optional[str]) -> Tuple[Pipeline, Optional[str]]:
    """The pipeline and its name. Raises :class:`Refused`: 404 for one that is not this account's."""
    if pipeline_id is None:
        return of_the_server(library.settings), None
    with session_scope() as db:
        saved = store.one(db, user_id, pipeline_id)
    return saved.pipeline, saved.name


def listed(user_id: str) -> List[Entry]:
    """The runs of an account, the newest first."""
    columns = SavedTestRun
    with session_scope() as db:
        rows = db.execute(
            select(columns.id, columns.test_set, columns.at, columns.state, columns.head, _with_its_set().label("has_its_set"))
            .where(columns.user_id == user_id)
        ).all()
        if not all(row.has_its_set for row in rows):
            db.execute(delete(columns).where(columns.user_id == user_id, ~_with_its_set()))
    entries = [_entry(row, opened(f"{user_id}:{row.id}", _HEAD, row.head)) for row in rows if row.has_its_set]
    return sorted(entries, key=lambda entry: (-entry.made_at, entry.id))


def read(user_id: str, run_id: str) -> Whole:
    """One run. Raises :class:`Refused`: 404 for one that is not this account's, or whose test set is gone."""
    columns = SavedTestRun
    with session_scope() as db:
        row = db.execute(
            select(columns.id, columns.test_set, columns.at, columns.state, columns.rev, columns.head, columns.body)
            .where(_this(user_id, run_id), _with_its_set())
        ).one_or_none()
    if row is None:
        _no_such_run()
    head, body = (opened(f"{user_id}:{run_id}", column, kept) for column, kept in ((_HEAD, row.head), (_BODY, row.body)))
    if head is None or body is None:
        raise Refused(f"{UNREADABLE}: it was saved with another key than the server has now.", code="unreadable", status=409)
    return Whole(_entry(row, head), _run_of(body), row.rev, head["held_until"])


def put(
    user_id: str, run_id: str, rev: int, run: KeptRun, state: RunState, held_until: int, waits: Optional[Tuple[int, str]],
) -> None:
    """Store a run in the place of the one with ``rev``, or raise :class:`Changed` if that is no longer there."""
    values = _sealed(user_id, run_id, run, held_until, waits)
    with session_scope() as db:
        stored = db.execute(
            update(SavedTestRun).where(_this(user_id, run_id), SavedTestRun.rev == rev, _with_its_set())
            .values(rev=rev + 1, state=state, **values)
        )
        if not cast(CursorResult[Any], stored).rowcount:
            raise Changed()


def held_by_others(user_id: str, run_id: str) -> Dict[str, str]:
    """What the chat model has said in the other runs of this account: which run holds it, by its name. Of several the newest:
    two that were measured at the same time can each have asked, and got other words."""
    with session_scope() as db:
        rows = db.execute(
            select(SavedTestRun.id, SavedTestRun.head)
            .where(SavedTestRun.user_id == user_id, SavedTestRun.id != run_id, _with_its_set())
            .order_by(SavedTestRun.at, SavedTestRun.id)
        ).all()
    heads = {row.id: opened(f"{user_id}:{row.id}", _HEAD, row.head) for row in rows}
    return {key: id_ for id_, head in heads.items() if head for key in head["keys"]}


def delete_one(user_id: str, run_id: str) -> None:
    with session_scope() as db:
        gone = db.execute(delete(SavedTestRun).where(_this(user_id, run_id), _with_its_set()))
        if not cast(CursorResult[Any], gone).rowcount:
            _no_such_run()


def compared(user_id: str, a: str, b: str) -> comparing.Comparison:
    """Run ``b`` against run ``a``, both of this account."""
    return comparing.compare(read(user_id, a).run, read(user_id, b).run)


def _no_such_run() -> NoReturn:
    raise Refused("There is no such run.", code="not_found", status=404)


def _this(user_id: str, run_id: str) -> Any:
    return (SavedTestRun.user_id == user_id) & (SavedTestRun.id == run_id)


def _with_its_set() -> Any:
    """Whether the test set of a run is still there. A run goes with it."""
    its_set = exists().where(SavedTestSet.user_id == SavedTestRun.user_id, SavedTestSet.id == SavedTestRun.test_set)
    return its_set.correlate(SavedTestRun)


def _alone(db: Session, user_id: str) -> None:
    """Until this transaction ends nobody else makes a run for the account, and it is not deleted. Raises if it is gone."""
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(SavedTestRun).where(false()).values(rev=0))  # any write makes the others wait: this one changes nothing
    hold_account(db, user_id, alone=True)


def _entry(row: Any, head: Optional[Mapping[str, Any]]) -> Entry:
    known = head or {
        "test_set_name": UNREADABLE, "pipeline_name": None, "k": 1, "done": 0, "of": 0, "averages": {}, "metrics": [], "judged": 0,
        "goes_on_at": None, "why": None,
    }
    return Entry(id=row.id, made_at=row.at, state=row.state, test_set=row.test_set, **{
        name: known[name] for name in Entry._fields if name in known
    })


def _run_of(body: Mapping[str, Any]) -> KeptRun:
    return KeptRun.model_validate({**body, "pipeline": _as_it_was(body["pipeline"])})


def _as_it_was(body: Mapping[str, Any]) -> Pipeline:
    """A pipeline as it was written down. "As the site does it" can lie outside what a person can choose (passages of 100
    characters), and is then put together without checking, as ``of_the_server`` does."""
    try:
        return upgrade(body)
    except ValidationError:
        default = Pipeline()
        return default.model_copy(update={
            stage: getattr(default, stage).model_copy(update={name: value for name, value in said.items() if not isinstance(value, dict)})
            for stage, said in body.items() if isinstance(said, dict)
        })


def _sealed(user_id: str, run_id: str, run: KeptRun, held_until: int, waits: Optional[Tuple[int, str]]) -> Dict[str, bytes]:
    row = f"{user_id}:{run_id}"
    head = {
        "test_set_name": run.test_set.name, "pipeline_name": run.pipeline_name, "k": run.k, "metrics": run.metrics, "judged": run.judged,
        "done": len(run.results) - len(unfinished(run)), "of": len(run.test_set.questions), "averages": comparing.averages(run),
        "goes_on_at": waits[0] if waits else None, "why": waits[1] if waits else None, "held_until": held_until,
        # What this run can answer for another one of the account.
        "keys": [key for result in run.results for key in (result.answered_as, result.judged_as) if key],
    }
    return {"head": closed(row, _HEAD, head), "body": closed(row, _BODY, run.model_dump(mode="json"))}


# --------------------------------------------------------------------------- #
# What a question still lacks
# --------------------------------------------------------------------------- #


def lacks(run: Run, place: int, result: Measured) -> Optional[str]:
    """What comes next for the question at ``place`` in the set, once it was searched for. None: it is done."""
    answers, judged = amounts(run.metrics, len(run.test_set.questions), run.judged)
    if result.problem is not None:
        return None
    if place < answers and result.answer is None and result.no_answer is None:
        return "answer"
    if place < judged and result.answer is not None and result.verdict is None and result.no_verdict is None:
        return "verdict"
    return None


def would_ask_the_chat_model(run: KeptRun) -> bool:
    """Whether going on with ``run`` would ask it: for an answer or a verdict that is still missing, or because its pipeline
    asks it while it searches, and a question is still to be searched for."""
    searched = {result.question_id: result for result in run.results}
    answers, _ = amounts(run.metrics, len(run.test_set.questions), run.judged)
    for place, question in enumerate(run.test_set.questions):
        result = searched.get(question.id)
        if result is None:
            if place < answers or _calls_to_search(run.pipeline):
                return True
        elif lacks(run, place, result):
            return True
    return False


def unfinished(run: KeptRun) -> List[str]:
    """Those that were searched for and wait for the chat model."""
    places = {question.id: place for place, question in enumerate(run.test_set.questions)}
    return [result.question_id for result in run.results if lacks(run, places[result.question_id], result)]


def _case(question: MarkedQuestion, result: Measured) -> Case:
    return Case(
        question=question, found=tuple(result.found), sent=tuple(result.sent), cut_apart=tuple(result.cut_apart), answer=result.answer,
        declined=result.declined, cited=tuple(result.cited), alike=result.alike, verdict=result.verdict, ms=result.ms, read=result.read,
        wrote=result.wrote, usd=result.usd,
    )


def scored(run: Run, question: MarkedQuestion, result: Measured) -> Measured:
    case = _case(question, result)
    if result.no_verdict == NOT_ASKED:
        case = replace(case, verdict=judge.of_nothing(question))
    scores: Dict[str, Optional[float]] = {}
    for id_ in run.metrics:
        measure = BY_ID[id_].load()
        scores[id_] = None if measure is None or result.problem is not None else measure(case, run.k).value
    return result.model_copy(update={"scores": scores})


def reasons(run: KeptRun, results: Iterable[Measured]) -> Dict[str, Dict[str, str]]:
    """Why a metric has no value for a question, in a few words for a person: by the id of the question, then of the metric.
    Worked out as it is asked for, so nothing of it is kept."""
    places = {question.id: place for place, question in enumerate(run.test_set.questions)}
    said = {}
    for result in results:
        place = places[result.question_id]
        question = run.test_set.questions[place]
        said[result.question_id] = {
            id_: _why_none(run, BY_ID[id_], place, question, result) for id_ in run.metrics if result.scores.get(id_) is None
        }
    return {question_id: why for question_id, why in said.items() if why}


def _why_none(run: KeptRun, metric: Metric, place: int, question: MarkedQuestion, result: Measured) -> str:
    if result.problem is not None:
        return result.problem
    missing = lacks(run, place, result)
    if "answer" in metric.needs and result.answer is None:
        return result.no_answer or ("waits for the chat model" if missing else "no answer was asked for")
    if "judge" in metric.needs and result.verdict is None:
        return result.no_verdict or ("waits for the judge" if missing else "not one of the answers that are judged")
    if metric.id.startswith("declined") and result.declined is None:
        return "whether it declines cannot be told from its words"
    measure = metric.load()
    return (measure(_case(question, result), run.k).why_none if measure else None) or "no value"


# --------------------------------------------------------------------------- #
# The words at the places
# --------------------------------------------------------------------------- #


def key_of(passage: Stretch) -> str:
    return f"{passage.doc_id}:{passage.start}:{passage.end}"


def words_of(library: Any, user_id: str, run: KeptRun, most_bytes: int) -> Tuple[Dict[str, Tuple[Optional[str], Optional[str]]], int]:
    """What stands now at the places of a run, by :func:`key_of`, each with the name of its file, and how many places are left
    out because all of it would be more than ``most_bytes``. What was sent and what counts goes before what stands further
    down in a ranking."""
    words, found, room, left_out = Words(library, user_id), {}, most_bytes, 0
    first = (passage for result in run.results for passage in [*result.sent, *result.found[:run.k]])
    others = (passage for result in run.results for passage in result.found[run.k:])
    for name, passage in {key_of(passage): passage for passages in (first, others) for passage in passages}.items():
        text, called = words.at(passage.doc_id, passage.start, passage.end), words.name(passage.doc_id)
        room -= len((text or "").encode("utf-8")) + len(name) + 100
        if room < 0:
            left_out += 1
        else:
            found[name] = text, called
    return found, left_out


def room_for_words(run: KeptRun) -> int:
    return max(0, ANSWER_BYTES - len(run.model_dump_json(exclude={"in_work"}).encode("utf-8")))
