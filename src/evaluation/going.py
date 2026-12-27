"""
Going on with a run, some seconds at a time.

First every search, which is free, then the answers that are asked for, one by one, each judged before the next is written. It
can be stopped after any of these steps. **What the chat model has said is stored before it is asked the next thing**, so
nothing is asked twice, and a run that finds the day's calls used up keeps its place and says when it goes on.

* **One goes on at a time.** Whoever goes on with a run holds it first, for :data:`HELD_S` at most. A second tab finds it held
  and comes back later. Every write also names the state it goes on from (``test_runs.rev``), so none can undo another's.
* **Nothing is asked twice across runs either.** An answer is kept under a hash of all that was sent for it, and a verdict under
  one of the judge's model, its instructions, the question, the passages, the answer and the right answer. Both are looked for
  in the other runs of the same account, never in another account's.

A run holds places and no words of a file. So an answer that was written in one slice and is judged in the next needs its
passages again: the search is made once more, with what the chat model said to it before, if it was asked. If other passages
come of it, the files have changed in between, and the answer is not judged.
"""

from __future__ import annotations

import math
import time
from contextlib import contextmanager
from typing import Any, Callable, Dict, Iterable, Iterator, List, Mapping, NamedTuple, Optional, Sequence, Tuple

from sqlalchemy.exc import SQLAlchemyError

from src.api.routes.ask import MEMBER_TIMING_STEP_MS
from src.config import get_settings
from src.evaluation import judge, runs, written
from src.evaluation.answers import WRITING
from src.evaluation.contracts import MarkedQuestion, RunState
from src.evaluation.marks import case_of
from src.evaluation.runs import NOT_ASKED, Changed, InWork, KeptRun, Measured, Said, Whole
from src.logging_setup import get_logger
from src.pipelines import registry
from src.pipelines.contracts import Desk, Enough, NotNow, Outcome, Purpose, Refused, Reply
from src.providers import ProviderError

logger = get_logger(__name__)

#: How long whoever goes on with a run holds it at most, from their last write. As long as the host lets one request run.
HELD_S = 300
#: When the other of two tabs looks again.
LOOK_AGAIN_S = 5
#: A provider that fails is asked again this much later, and so many times for one step of one question.
FAILED_S, TRIES = 30, 3
#: One that is away for everyone, and not for this question alone, is asked again this much later after those: for about an hour.
#: If it is its key or its model that is wrong, the run keeps its place for as long as that takes.
AWAY_S, TRIES_AWAY = 300, 15
#: How often what was only searched is written down in the middle of a slice.
WRITE_EVERY_S = 5.0

ELSEWHERE = "A step of this run is still going on, perhaps in another tab or on another device."
CHANGED = "The files changed between the writing of this answer and its judging, so it was not judged."
UNFIT = "The judge’s reply did not fit its form, so there is no verdict."
WROTE_NOTHING = "The chat model wrote nothing."


def _clock() -> float:
    """For how long a slice has been at work. Tests replace it."""
    return time.monotonic()


class Went(NamedTuple):
    """What a slice came to."""

    entry: runs.Entry
    added: List[Measured]
    reasons: Dict[str, Dict[str, str]]  # by the id of the question
    wait_s: int
    why: Optional[str]
    finished: Optional[Tuple[str, int, int]]  # what the use of the site is counted with: what was measured, on how many, ms


def go(library: Any, user: Any, run_id: str, *, exact: bool) -> Went:
    """One slice. Not ``exact``: times are rounded up, as all that members are told. Raises :class:`Refused` for a run that is
    not this account's, and for a pipeline that cannot be searched; what was done until then is kept."""
    whole = runs.read(user.id, run_id)
    if whole.entry.state == "done":
        return Went(whole.entry, [], {}, 0, None, None)
    still_held = whole.held_until - runs.now()
    if still_held > 0:
        return Went(whole.entry, [], {}, min(still_held, LOOK_AGAIN_S), ELSEWHERE, None)
    try:
        piece = _Slice(library, user, whole, exact)
        try:
            piece.work()
        except BaseException as exc:
            if not isinstance(exc, Changed):
                piece.let_go()
            raise
        return piece.end()
    except Changed:
        return Went(runs.read(user.id, run_id).entry, [], {}, LOOK_AGAIN_S, ELSEWHERE, None)


class _NoneToBeHad(Exception):
    """This step cannot be done for this question, now or later. Its text says why, for a person."""


class _WithMemory:
    """A desk for one search. What the chat model said to the same search before is not asked again.

    A search that gets no reply goes on without it, as it should for a question in Ask. What it finds then is not what the
    pipeline finds, so the desk notes that a reply was missing, and gives none after that."""

    def __init__(self, desk: Callable[[], Desk], said: Mapping[str, Said]) -> None:
        self._desk, self.said, self.asked = desk, dict(said), 0
        self.missing: Optional[Exception] = None  # why there was no reply

    def ask(
        self, purpose: Purpose, system: str, user: str, *, form: Optional[Mapping[str, Any]] = None,
        max_tokens: int = 512, temperature: float = 0.2,
    ) -> Reply:
        name = judge.hashed(purpose, system, user, form, max_tokens, temperature)
        if self.missing is not None:
            raise self.missing
        if name not in self.said:
            try:
                reply = self._desk().ask(purpose, system, user, form=form, max_tokens=max_tokens, temperature=temperature)
            except (Refused, ProviderError) as exc:  # NotNow is a Refused. Enough is not here: that is a bound of the pipeline's own
                self.missing = exc
                raise
            self.asked += 1
            self.said[name] = Said(**reply._asdict())
        return Reply(**dict(self.said[name]))

    def left(self, purpose: Purpose) -> Optional[int]:
        return self._desk().left(purpose)

    def counted(self, purpose: Purpose) -> int:
        return self._desk().counted(purpose)


class _Slice:
    """One request's work on a run that it holds."""

    def __init__(self, library: Any, user: Any, whole: Whole, exact: bool) -> None:
        self.library, self.user, self.id, self.exact = library, user, whole.entry.id, exact
        self.run, self.rev = whole.run, whole.rev
        self.questions = self.run.test_set.questions
        self.places = {question.id: place for place, question in enumerate(self.questions)}
        self.results: Dict[str, Measured] = {result.question_id: result for result in self.run.results}
        self.in_work: Dict[str, InWork] = dict(self.run.in_work)
        self.touched: Dict[str, None] = {}  # the questions this slice did something for, in order
        self.at_hand: Dict[str, Outcome] = {}  # this slice's searches, for the questions that go on
        self.waits: Optional[Tuple[int, str]] = None  # until when, and why
        self.begun, self.anything_done = _clock(), False
        self.written_at = self.begun
        self.seconds = get_settings().pipelines.slice_seconds
        self._opened: Optional[Desk] = None
        self.earlier = _Earlier(user.id, self.id)
        self._write_down(held=True)

    def desk(self) -> Desk:
        """Opened when it is first needed: a run of searches alone needs none."""
        if self._opened is None:
            self._opened = registry.FOR_MEASURING()(self.library, self.user)
        return self._opened

    # ---- The order of the work ---- #

    def work(self) -> None:
        for question in self.questions:
            if question.id not in self.results and not self._do(self._find, question):
                return
        for place, question in enumerate(self.questions):
            if runs.lacks(self.run, place, self.results[question.id]) == "answer" and not self._do(self._write, question):
                return
            if runs.lacks(self.run, place, self.results[question.id]) == "verdict" and not self._do(self._judge, question):
                return

    def _do(self, step: Callable[[MarkedQuestion], bool], question: MarkedQuestion) -> bool:
        """One step for one question, unless the time is up. Whether to go on after it."""
        if self.anything_done and _clock() - self.begun >= self.seconds:
            return False
        self.anything_done, failed = True, self.in_work.get(question.id, InWork()).failed
        try:
            asked = step(question)
        except NotNow as exc:
            self.waits = runs.now() + exc.wait_s, exc.message
            return False
        except ProviderError as exc:
            if failed + 1 < self._tries():
                self._remember(question, failed=failed + 1)
                self.waits = runs.now() + (FAILED_S if failed + 1 < TRIES else AWAY_S), str(exc)
                return False
            asked = self._give_up(step, question, str(exc))
        except _NoneToBeHad as exc:
            asked = self._give_up(step, question, str(exc))
        if not runs.lacks(self.run, self.places[question.id], self.results[question.id]):
            self.in_work.pop(question.id, None)
            self.at_hand.pop(question.id, None)
        elif failed:
            self._remember(question, failed=0)
        if asked or _clock() - self.written_at >= WRITE_EVERY_S:
            self._write_down(held=True)
        return True

    def _tries(self) -> float:
        """How often a step is tried whose last try failed. What stands in the way of every question must not cost any of them
        its answer: going on without would end the run, with nothing in it (``ModelProvider.trouble``)."""
        trouble = getattr(self.library.llm, "trouble", None)
        if trouble is None:  # it is about this one question, as far as anybody knows
            return TRIES
        return math.inf if trouble.until is None else TRIES_AWAY

    def _give_up(self, step: Any, question: MarkedQuestion, why: str) -> bool:
        if step == self._find:
            self._keep(question, Measured(question_id=question.id, found=[], problem=why))
        else:
            self._keep(question, self.results[question.id].model_copy(update={"no_answer" if step == self._write else "no_verdict": why}))
        return True

    def _remember(self, question: MarkedQuestion, **what: Any) -> None:
        self.in_work[question.id] = self.in_work.get(question.id, InWork()).model_copy(update=what)

    def _keep(self, question: MarkedQuestion, result: Measured) -> None:
        self.results[question.id] = runs.scored(self.run, question, result)
        self.touched[question.id] = None

    # ---- The steps. Each says whether the chat model was asked. ---- #

    def _find(self, question: MarkedQuestion) -> bool:
        outcome, asked = self._search(question)
        case, said = case_of(question, outcome), self.in_work.get(question.id, InWork()).said.values()
        read, wrote = sum(one.read for one in said), sum(one.wrote for one in said)
        model = next((one.model for one in said if one.model), None)
        self._keep(question, Measured(
            question_id=question.id, found=list(case.found), sent=list(case.sent), cut_apart=list(case.cut_apart),
            ms=self._told(case.ms), read=read, wrote=wrote, found_read=read, found_wrote=wrote,
            usd=written.cost(self.library.llm, model, read, wrote) if said else None,
        ))
        return asked

    def _search(self, question: MarkedQuestion) -> Tuple[Outcome, bool]:
        desk = _WithMemory(self.desk, self.in_work.get(question.id, InWork()).said)
        try:
            outcome = registry.SEARCH()(self.library, self.run.pipeline, question.question, viewer=self.user.id, desk=desk)
        except (Refused, ProviderError):
            if desk.missing is None:
                raise  # the pipeline itself cannot be searched
        finally:  # also of one that broke off half way
            if desk.asked:
                self._remember(question, said=desk.said)
        if desk.missing is not None:
            with _for_good():
                raise desk.missing
        self.at_hand[question.id] = outcome
        return outcome, bool(desk.asked)

    def _outcome(self, question: MarkedQuestion) -> Outcome:
        """The search of this question with the words of its passages, which a run does not keep."""
        return self.at_hand.get(question.id) or self._search(question)[0]

    def _write(self, question: MarkedQuestion) -> bool:
        outcome, result = self._outcome(question), self.results[question.id]
        case = case_of(question, outcome)  # as the files are now: the answer is written from these passages
        result = result.model_copy(update={"found": list(case.found), "sent": list(case.sent), "cut_apart": list(case.cut_apart)})
        if not outcome.results:
            self._keep(question, result.model_copy(update={"answer": written.NOTHING_SENT, "declined": True, **self._alike(question, written.NOTHING_SENT)}))
            return False
        llm, how = self.library.llm, self.run.pipeline.answer
        system, user = written.prompt(self.run.pipeline, question.question, written.passages(self.run.pipeline, outcome))
        name = judge.hashed(llm.name, llm.model, how.temperature, how.max_tokens, system, user)
        same = self.earlier.find("answered_as", name, self.results.values())
        if same is not None and same.answer is not None:
            answer, read, wrote = same.answer, same.read - same.found_read, same.wrote - same.found_wrote
            ms, model = same.ms.get(WRITING, 0.0), None
        else:
            begun = time.perf_counter()
            reply = self._ask("answer", system, user, how.max_tokens, how.temperature)
            took = {WRITING: (time.perf_counter() - begun) * 1000}
            answer, read, wrote, ms, model = reply.text.strip(), reply.read, reply.wrote, self._told(took)[WRITING], reply.model
            if not answer:
                raise _NoneToBeHad(WROTE_NOTHING)
        read, wrote = result.found_read + read, result.found_wrote + wrote
        self._keep(question, result.model_copy(update={
            "answer": str(answer), "declined": written.declines(answer), "cited": judge.cited(answer), "answered_as": name,
            "ms": {**result.ms, WRITING: ms}, "read": read, "wrote": wrote, "usd": written.cost(llm, model or llm.model, read, wrote),
            **self._alike(question, answer),
        }))
        return same is None

    def _ask(self, purpose: Purpose, system: str, user: str, max_tokens: int, temperature: float) -> Reply:
        with _for_good():
            return self.desk().ask(purpose, system, user, max_tokens=max_tokens, temperature=temperature)

    def _alike(self, question: MarkedQuestion, answer: str) -> Dict[str, Any]:
        """``Result.alike``, where a metric goes by it."""
        wanted = any("alike" in runs.BY_ID[id_].needs for id_ in self.run.metrics)
        return {"alike": self._like(question.answer, [judge.without_citations(answer)])} if wanted and question.answer else {}

    def _like(self, text: str, others: Sequence[str]) -> Optional[float]:
        """By the model of the library whatever the pipeline has, so that two pipelines are measured on one scale. None if that fails:
        what the chat model has just said must not be lost for it."""
        try:
            return judge.fit_of(self.library.embed_queries(self.user.id, [text, *others]))
        except Exception as exc:
            logger.warning("Two texts could not be held against each other (%s)", type(exc).__name__)
            return None

    def _judge(self, question: MarkedQuestion) -> bool:
        outcome, result = self._outcome(question), self.results[question.id]
        if list(case_of(question, outcome).sent) != result.sent:
            raise _NoneToBeHad(CHANGED)
        if not result.sent:
            raise _NoneToBeHad(NOT_ASKED)
        asked = judge.ToJudge(
            question.question, written.passages(self.run.pipeline, outcome), result.answer or "", (question.answer or "").strip() or None,
        )
        name = judge.key(f"{self.library.llm.name}:{self.library.llm.model}", asked)
        same = self.earlier.find("judged_as", name, self.results.values())
        verdict = same.verdict if same is not None else None
        if verdict is None:
            with _for_good():
                verdict = judge.ask(self.desk(), asked)
            if verdict is None:
                raise _NoneToBeHad(UNFIT)
        fit = None if verdict.evasive else self._like(question.question, verdict.fits)  # its scale is that of today's vectors
        declined = verdict.declines if result.declined is None else result.declined
        self._keep(question, result.model_copy(update={
            "verdict": verdict.model_copy(update={"fit": fit}), "declined": declined, "judged_as": name,
        }))
        return same is None

    def _told(self, stages: Mapping[str, float]) -> Dict[str, float]:
        """Milliseconds as this person is told them. How long a search takes says how much others have stored, so members get
        it as one number, rounded up."""
        if self.exact:
            return {stage: round(ms, 2) for stage, ms in stages.items()}
        parts = {"searching": sum(ms for stage, ms in stages.items() if stage != WRITING), WRITING: stages.get(WRITING, 0.0)}
        return {stage: float(math.ceil(ms / MEMBER_TIMING_STEP_MS) * MEMBER_TIMING_STEP_MS) for stage, ms in parts.items() if ms}

    # ---- Writing it down ---- #

    @property
    def state(self) -> RunState:
        if len(self.results) == len(self.questions) and not runs.unfinished(self._as_it_is()):
            return "done"
        return "waiting" if self.waits else "going"

    def _as_it_is(self) -> KeptRun:
        results = [self.results[question.id] for question in self.questions if question.id in self.results]
        return self.run.model_copy(update={"results": results, "in_work": self.in_work})

    def _write_down(self, *, held: bool) -> None:
        """Store all of it, or raise :class:`Changed` if this is no longer the last state there is."""
        now = _clock()
        self.run = self._as_it_is()
        self.run = self.run.model_copy(update={"worked_ms": self.run.worked_ms + int((now - self.written_at) * 1000)})
        runs.put(self.user.id, self.id, self.rev, self.run, self.state, runs.now() + HELD_S if held else 0, self._why_it_waits())
        self.rev, self.written_at = self.rev + 1, now

    def _why_it_waits(self) -> Optional[Tuple[int, str]]:
        if self.waits is None:
            return None
        until, why = self.waits
        missing = runs.unfinished(self.run)
        if len(self.results) == len(self.questions) and missing:
            judged = runs.amounts(self.run.metrics, len(self.questions), self.run.judged)[1]
            what = f"judged answer{'' if len(missing) == 1 else 's'}" if judged else f"answer{'' if len(missing) == 1 else 's'}"
            follow = "that is missing follows" if len(missing) == 1 else "that are missing follow"
            why = f"{why} The search results are complete. The {_number(len(missing))}{what} {follow} then."
        return until, why

    def let_go(self) -> None:
        """Something went wrong: keep what there is, and do not make the next one wait."""
        try:
            self._write_down(held=False)
        except (Changed, SQLAlchemyError) as exc:
            logger.warning("A run could not be put down (%s)", type(exc).__name__)

    def end(self) -> Went:
        self._write_down(held=False)
        whole = runs.read(self.user.id, self.id)
        added = [self.results[question_id] for question_id in self.touched]
        waits = self._why_it_waits()
        finished = None
        if whole.entry.state == "done":
            kind = "answers" if any(result.answer is not None for result in self.results.values()) else "searches"
            finished = kind, len(self.questions), self.run.worked_ms
        return Went(
            whole.entry, added, runs.reasons(whole.run, added), max(1, waits[0] - runs.now()) if waits else 0, waits[1] if waits else None, finished,
        )


def _number(n: int) -> str:
    return "" if n == 1 else f"{n:,} "


@contextmanager
def _for_good() -> Iterator[None]:
    """Around a call to the chat model: what no waiting will change becomes :class:`_NoneToBeHad`."""
    try:
        yield
    except NotNow:
        raise
    except Enough:
        raise _NoneToBeHad("This question had used all the calls to the chat model that one may take.") from None
    except Refused as exc:
        raise _NoneToBeHad(exc.message) from None


class _Earlier:
    """What the chat model has said for this account before: in the run at hand, and in its other runs."""

    def __init__(self, user_id: str, run_id: str) -> None:
        self._user_id, self._run_id = user_id, run_id
        self._by_key: Optional[Dict[str, str]] = None  # the run that has it
        self._runs: Dict[str, List[Measured]] = {}

    def find(self, name: str, key: str, here: Iterable[Measured]) -> Optional[Measured]:
        """The result whose ``name`` ("answered_as", "judged_as") is ``key``."""
        for result in here:
            if getattr(result, name) == key:
                return result
        run_id = self._which().get(key)
        if run_id is None:
            return None
        if run_id not in self._runs:
            try:
                self._runs[run_id] = runs.read(self._user_id, run_id).run.results
            except Refused:  # it was deleted in this moment
                self._runs[run_id] = []
        return next((result for result in self._runs[run_id] if getattr(result, name) == key), None)

    def _which(self) -> Dict[str, str]:
        if self._by_key is None:
            self._by_key = runs.held_by_others(self._user_id, self._run_id)
        return self._by_key
