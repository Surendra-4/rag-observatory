"""
The chat desk: the only way new code reaches the chat model.

The provider of the hosted site's model answers so many calls a day and a minute, for everyone together. The desk keeps to
that, shares it out so that questions come first, and says of every answer what it took.

**A call is taken before it is made**, in the database, where every server sees it: a day's in ``spent``
(:mod:`src.spent`), an account's and a minute's as rate limits (``ratelimit.take``). It goes back if the provider never
took it. So are tokens: a guess is set aside before the call and put right by what the provider counted.

**Two shares, and one lends.** Of a hundred calls a day ``share_for_questions`` are kept for questions: the answer,
restating a follow-up, rewording a question. All else, measuring and the extra steps of a mode, may have the others, by the
day and by the minute, and is told at once when they are gone. What it leaves of them questions may use too: they may have
the whole day. A question waits for its turn within a minute, up to ``wait_seconds`` in all; if that would not be enough it
is told at once too, since waiting would be for nothing.

**The provider knows better.** What it says beside a reply of how much it allows (``online_base.Allowed``) counts in place
of the settings, and is kept in ``app_state`` for the other servers: numbers alone, under a hash of which model they are of.
If it has fewer calls left than were counted here, because something else asked it too, that is the measurers' loss first.

A minute is one of the clock's. So around its end the calls of two can come close together, and the provider may refuse
one: it goes back like any other it did not take.

A server without ``chat_budget.calls_per_day``, as a copy on one's own machine, has no budget: nothing is counted or kept
there, and the desk only asks and tells.
"""

from __future__ import annotations

import hashlib
import math
import threading
import time
from typing import Any, Counter, Dict, Generator, Iterator, List, Mapping, NamedTuple, Optional, Tuple, TypeVar

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from src import failures, spent, where_offered
from src.api import ratelimit
from src.api.routes.ask import MEMBER_TIMING_STEP_MS
from src.config import Limit, get_settings
from src.db.models import AppState
from src.db.session import session_scope
from src.forms import in_a_form, read_as
from src.logging_setup import get_logger
from src.pipelines.contracts import FOR_A_QUESTION, Enough, NotNow, Purpose, Refused, Reply
from src.providers import prices
from src.providers.base import ChatNote, NoAnswerError, ProviderError, UsedUpError
from src.providers.online_base import Allowed
from src.state import bump_version

logger = get_logger(__name__)

MINUTE, DAY = 60, 24 * 60 * 60
#: Where what a provider said of its limits is kept, and how often it is written down or looked up at most.
LEARNED, LEARN_EVERY_S = "chat_limits", 60.0
#: Tokens set aside for a call whose text the desk does not see, until the provider has counted. A guess, on the large
#: side: three passages of 500 characters with the rules around them, and an answer.
SET_ASIDE = {"answer": 1200, "follow_up": 500}
#: What of that is not the text it is sent: the rules and the answer. For a longer text, more than that is set aside.
BESIDE = {"answer": 800, "follow_up": 120}
#: About how many characters make a token, for a text the desk does see.
CHARS_A_TOKEN = 4
#: For counting without a limit in a window that has one.
_NO_LIMIT = 10**9
#: What Groq answers, with a 400, when the model wrote something that does not fit the form
#: (https://console.groq.com/docs/structured-outputs).
_UNFIT = "does not match the expected schema"


def _now() -> float:
    """Tests replace it."""
    return time.time()


def _passed() -> float:
    """The same, for how long something takes."""
    return time.monotonic()


def _sleep(seconds: float) -> None:
    """And this."""
    time.sleep(seconds)


def _until_midnight() -> int:
    return DAY - int(_now()) % DAY


def _looks_again_in(used_up: UsedUpError) -> int:
    """Seconds until the provider is asked again whose account may spend no more: when it says it answers, but a day at most,
    since the limit can be raised before that. Where it does not say, an hour."""
    if used_up.until is None:
        return 60 * MINUTE
    return min(DAY, max(MINUTE, math.ceil(used_up.until - _now())))


def _come_back(why: str, wait_s: float) -> NotNow:
    wait = max(1, math.ceil(wait_s))
    n, unit = (wait, "second") if wait < 60 else (math.ceil(wait / 60), "minute") if wait < 3600 else (math.ceil(wait / 3600), "hour")
    return NotNow(wait, f"{why} Try again in {n} {unit}{'' if n == 1 else 's'}.")


# --------------------------------------------------------------------------- #
# What the provider allows
# --------------------------------------------------------------------------- #

# What this process knows, by which model: what was said, if anything, and when it was last looked up or written down.
_known: Dict[str, Tuple[Optional[Allowed], float]] = {}


def forget() -> None:
    """Know nothing of what a provider allows, as a process that has just started (for tests)."""
    _known.clear()


def _which(llm: Any) -> str:
    """Which model limits are of. A hash: the address of a gateway can hold a key."""
    parts = [str(getattr(llm, name, None)) for name in ("name", "base_url", "model")]
    return hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()[:16]


def _allowed(llm: Any) -> Optional[Allowed]:
    """What its provider said last, to this server or another."""
    which = _which(llm)
    said, looked = _known.get(which, (None, -math.inf))
    if _now() - looked < LEARN_EVERY_S:
        return said
    with session_scope() as db:
        row = db.get(AppState, LEARNED)
        kept = dict(row.value) if row is not None else {}
    if kept.get("model") == which and (said is None or kept["at"] > said.at):
        said = Allowed(**{name: kept[name] for name in Allowed._fields if name in kept})
    _known[which] = said, _now()
    return said


def _learn(llm: Any) -> None:
    said: Optional[Allowed] = getattr(llm, "allowed", None)
    if said is None:
        return
    which = _which(llm)
    before, _ = _known.get(which, (None, 0.0))
    if before is not None and before.at >= said.at:
        return
    _known[which] = said, _now()
    kept = {name: number for name, number in said._asdict().items() if number is not None and name != "retry_after_s"}
    with session_scope() as db:
        row = db.get(AppState, LEARNED, with_for_update=True)
        if row is None or row.value.get("model") != which or said.at - row.value["at"] >= LEARN_EVERY_S:
            bump_version(db, LEARNED, {"model": which, **kept})


def _still_there(said: Optional[Allowed]) -> Optional[float]:
    """How many calls the provider has for us by its own count. Its allowance comes back bit by bit: in the example on
    Groq's page 30 calls of 14,400 a day are used, and all are there again in three minutes. None: it did not say."""
    if said is None or said.calls_left is None:
        return None
    if said.calls_per_day is None or not said.calls_full_in_s:
        return float(said.calls_left) if _now() - said.at < LEARN_EVERY_S else None
    back = min(1.0, (_now() - said.at) / said.calls_full_in_s)
    return said.calls_left + max(0, said.calls_per_day - said.calls_left) * back


def _comes_back_in(said: Allowed, calls: float) -> float:
    """How many seconds until there are ``calls`` again."""
    there, gone = _still_there(said) or 0.0, (said.calls_per_day or 0) - (said.calls_left or 0)
    if gone <= 0 or not said.calls_full_in_s:
        return LEARN_EVERY_S
    return max(0.0, calls - there) * said.calls_full_in_s / gone


# --------------------------------------------------------------------------- #
# Sharing it out
# --------------------------------------------------------------------------- #


class _Share(NamedTuple):
    calls: str  # its number in `spent`
    by_account: str  # its count for one account
    gone: str  # what is said when it is used up
    yours_gone: str


QUESTIONS = _Share(
    spent.CALLS_FOR_QUESTIONS, "chat_questions",
    "The chat model answers only so many questions a day for everyone together, and today’s are used up.",
    "One account can ask the chat model {n} times a day, and you have done so today.",
)
MEASURING = _Share(
    spent.CALLS_FOR_MEASURING, "chat_measuring",
    "Measuring and extra steps have used their share of the chat model for today. What is left is for questions.",
    "Measuring and extra steps can ask the chat model {n} times a day for one account, and yours have done so today.",
)


class _Taken(NamedTuple):
    """One call, as it was taken."""

    share: _Share
    day: int  # since 1970: what is given back on another day would be another day's
    tokens: int  # set aside
    calls: List[Any]  # the windows it was counted in,
    room: List[Any]  # and those of its tokens
    waited_s: float


T = TypeVar("T")


def _at_last(waiting: Generator[int, None, T]) -> T:
    """What ``waiting`` comes to, without telling anyone how long that takes."""
    while True:
        try:
            next(waiting)
        except StopIteration as done:
            return done.value


class _Budget:
    """What there is today, shared out, for one account."""

    def __init__(self, library: Any, user: Any) -> None:
        self._settings, self._library = get_settings().chat_budget, library
        self._account: Optional[str] = None if user is None else user.id

    # ---- How much there is ---- #

    def _said(self) -> Optional[Allowed]:
        return _allowed(self._library.llm)

    def calls_a_day(self) -> int:
        said = self._said()
        return (said.calls_per_day if said else None) or self._settings.calls_per_day or 0

    def _part_of(self, share: _Share, whole: int) -> int:
        """What does not divide is the questions'."""
        questions = math.ceil(whole * self._settings.share_for_questions / 100)
        return questions if share is QUESTIONS else whole - questions

    def one_account(self, share: _Share) -> Optional[int]:
        """What one account may take of it in a day. None: no limit, or nobody to count it for."""
        most = self._settings.questions_per_account_per_day if share is QUESTIONS else self._settings.measuring_per_account_per_day
        return None if self._account is None else most

    def _kept_for_questions(self, share: _Share, asked: int) -> int:
        """How many calls that are there are none of ``share``'s: those the questions have not used yet."""
        return 0 if share is QUESTIONS else max(0, self._part_of(QUESTIONS, self.calls_a_day()) - asked)

    def left(self, share: _Share) -> int:
        whole = self.calls_a_day()
        with session_scope() as db:
            asked, measured = (spent.of_today(db, one.calls) for one in (QUESTIONS, MEASURING))
        left = [whole - asked - measured]
        if share is MEASURING:
            left.append(self._part_of(share, whole) - measured)
        there, most = _still_there(self._said()), self.one_account(share)
        if there is not None:
            left.append(int(there) - self._kept_for_questions(share, asked))
        if most is not None:
            left.append(most - ratelimit.taken(share.by_account, Limit(most, DAY), account=self._account))
        return max(0, min(left))

    def for_everyone(self) -> int:
        with session_scope() as db:
            left = self.calls_a_day() - spent.of_today(db, QUESTIONS.calls) - spent.of_today(db, MEASURING.calls)
        there = _still_there(self._said())
        return max(0, left if there is None else min(left, int(there)))

    # ---- Taking a call ---- #

    def take(self, share: _Share, tokens: int, patience_s: float, spare: int = 0) -> _Taken:
        """One call with about so many tokens, or :class:`NotNow`, and then nothing is taken. ``spare``: how many the day
        must have left after it."""
        return _at_last(self.taking(share, tokens, patience_s, spare))

    def taking(self, share: _Share, tokens: int, patience_s: float, spare: int = 0) -> Generator[int, None, _Taken]:
        """The same, and before each wait how many seconds that will be."""
        try:
            taken = self._of_the_day(share, tokens, spare)
            try:
                return (yield from self._of_the_minute(taken, patience_s))
            except GeneratorExit:  # whoever asked has gone: that is told on the thread that serves every request, which must not wait
                threading.Thread(target=self.give_back, args=(taken,), daemon=True).start()
                raise
            except BaseException:
                self.give_back(taken)
                raise
        except SQLAlchemyError as exc:
            # What cannot be counted is not taken: another server may just have had the last one.
            logger.error("A call to the chat model could not be counted (%s)", type(exc).__name__)
            raise _come_back("The server could not look up what is left of the chat model just now.", 5) from None

    def _of_the_day(self, share: _Share, tokens: int, spare: int) -> _Taken:
        taken = _Taken(share, int(_now()) // DAY, tokens, [], [], 0.0)
        most = self.one_account(share)
        if most is not None:
            own = ratelimit.take(share.by_account, Limit(most, DAY), account=self._account)
            if own.wait_s:
                raise _come_back(share.yours_gone.format(n=most), own.wait_s)
            taken.calls.extend(own.counted)
        try:
            self._of_everyones_day(share, tokens, spare)
        except BaseException:
            ratelimit.give_back(taken.calls)
            raise
        return taken

    def _of_everyones_day(self, share: _Share, tokens: int, spare: int) -> None:
        said, whole = self._said(), self.calls_a_day()
        with session_scope() as db:
            # The rows are taken in this order everywhere, so that no two servers wait for each other. Both counts of calls
            # are held, also the one that stays as it is: what they come to together is then the same until this is done.
            for one in (QUESTIONS, MEASURING):
                spent.take(db, one.calls, int(one is share))
            asked, measured = (spent.of_today(db, one.calls) for one in (QUESTIONS, MEASURING))
            left = whole - asked - measured
            if left < 0:
                raise _come_back(QUESTIONS.gone, _until_midnight())
            if left < spare or (share is MEASURING and measured > self._part_of(share, whole)):
                raise _come_back(MEASURING.gone, _until_midnight())
            kept = max(spare, self._kept_for_questions(share, asked))
            there = _still_there(said)
            if said is not None and there is not None and there < kept + 1:
                raise _come_back(share.gone, _comes_back_in(said, kept + 1))
            # Every call that is left can be a question's, so measuring leaves the tokens for all of them.
            if not self._tokens_fit(db, tokens, 0 if share is QUESTIONS else left * SET_ASIDE["answer"]):
                raise _come_back(share.gone, _until_midnight())

    def _tokens_fit(self, db: Session, tokens: int, kept: int) -> bool:
        most = self._settings.tokens_per_day
        spent.take(db, spent.TOKENS_WRITTEN, 0)  # holds the row, so that what it says stays so until this is done
        left = None if most is None else most - kept - spent.of_today(db, spent.TOKENS_WRITTEN)
        return spent.take(db, spent.TOKENS_READ, tokens, left)

    def _of_the_minute(self, taken: _Taken, patience_s: float) -> Generator[int, None, _Taken]:
        waited = 0.0
        while True:
            wait, calls, room = self._in_this_minute(taken.share, taken.tokens)
            if not wait:
                return taken._replace(calls=taken.calls + calls, room=room, waited_s=waited)
            if waited + wait > patience_s:
                raise _come_back("The chat model answers only so many questions a minute, and this minute’s are used up.", wait)
            yield wait
            _sleep(wait)
            waited += wait

    def _in_this_minute(self, share: _Share, tokens: int) -> Tuple[int, List[Any], List[Any]]:
        """Count a call and its tokens in the minute that runs, those of a share that is not the questions' in its part
        of the minute too. The windows they are counted in, or how many seconds to wait: then nothing is counted."""
        said = self._said()
        a_minute = (said.tokens_per_minute if said else None) or self._settings.tokens_per_minute
        counted: Dict[str, List[Any]] = {"chat_calls": [], "chat_tokens": []}
        for name, most, n in (("chat_calls", self._settings.calls_per_minute, 1), ("chat_tokens", a_minute, tokens)):
            if most is None:
                continue
            for rule, limit in [(name, most)] if share is QUESTIONS else [(f"{name}_rest", self._part_of(share, most)), (name, most)]:
                # A text longer than a minute's tokens goes alone: the provider says whether it takes it.
                own = ratelimit.take(rule, Limit(limit, MINUTE), counts_as=max(1, min(n, limit)))
                if own.wait_s:
                    ratelimit.give_back(counted["chat_calls"] + counted["chat_tokens"])
                    return own.wait_s, [], []
                counted[name] += own.counted
        return 0, counted["chat_calls"], counted["chat_tokens"]

    # ---- After it ---- #

    def give_back(self, taken: _Taken) -> None:
        """The provider never took it."""
        ratelimit.give_back(taken.calls + taken.room)
        if int(_now()) // DAY == taken.day:
            self._book({taken.share.calls: -1, spent.TOKENS_READ: -taken.tokens})

    def settle(self, taken: _Taken, read: int, wrote: int) -> None:
        """Put what was set aside right."""
        set_aside = taken.tokens if int(_now()) // DAY == taken.day else 0
        self._book({spent.TOKENS_WRITTEN: wrote, spent.TOKENS_READ: read - set_aside})
        for window in taken.room:
            more = read + wrote - window.counts_as
            if more > 0:
                ratelimit.take(window.rule, Limit(_NO_LIMIT, MINUTE), counts_as=more)
            elif more < 0:
                ratelimit.give_back([window._replace(counts_as=-more)])

    def _book(self, numbers: Mapping[str, int]) -> None:
        with session_scope() as db:
            for what, n in numbers.items():
                spent.take(db, what, n)

    def learn(self, llm: Any) -> None:
        # A pipeline hands on a model of its own that asks the library's.
        _learn(llm if getattr(llm, "allowed", None) else self._library.llm)


# --------------------------------------------------------------------------- #
# The desks
# --------------------------------------------------------------------------- #


class _Made(NamedTuple):
    """One call that the provider took."""

    purpose: Purpose
    model: Optional[str]
    read: int
    wrote: int
    cost: Optional[Tuple[float, str]]


class _ForMeasuring:
    """A ``contracts.Desk``: every call is of the share that is not the questions', and none is waited for."""

    def __init__(self, library: Any, user: Any) -> None:
        self._library = library
        self._budget = None if get_settings().chat_budget.calls_per_day is None else _Budget(library, user)
        self._made: List[_Made] = []
        self._counted: Counter[str] = Counter()

    def _share(self, purpose: Purpose) -> _Share:
        return MEASURING

    def _take(self, purpose: Purpose, tokens: int) -> Optional[_Taken]:
        taken = None if self._budget is None else self._budget.take(self._share(purpose), tokens, 0.0)
        self._counted[purpose] += 1
        return taken

    def counted(self, purpose: Purpose) -> int:
        return self._counted[purpose]

    def ask(
        self, purpose: Purpose, system: str, user: str, *, form: Optional[Mapping[str, Any]] = None,
        max_tokens: int = 512, temperature: float = 0.2,
    ) -> Reply:
        """See ``contracts.Desk``. A provider that fails raises its ``ProviderError``, and one that has no call left
        :class:`NotNow`. A model that writes nothing gives an empty reply, which fits no form."""
        where_offered.check()  # before anything is taken
        missing = self._library.chat_model_missing
        if missing:
            raise Refused(missing[1], code=missing[0], status=503)
        if form is not None:
            system = in_a_form(system, form)
        llm, note = self._library.llm, ChatNote()
        taken = self._take(purpose, (len(system) + len(user)) // CHARS_A_TOKEN + max_tokens)
        text = ""
        try:
            text = llm.reply(system, user, form=form, max_tokens=max_tokens, temperature=temperature, note=note)
        except ProviderError as exc:
            note.error = exc
            unfit = form is not None and exc.status_code == 400 and _UNFIT in exc.body
            if unfit:  # the model wrote something, and its provider keeps it to itself
                note.error, note.model = None, llm.model
            made = self._after(purpose, llm, note, taken)
            failures.of_the_chat_model(exc)  # whoever asked goes on without the reply, or is told to come back
            if isinstance(exc, UsedUpError):
                raise NotNow(_looks_again_in(exc), str(exc)) from None
            if exc.status_code == 429:
                said: Optional[Allowed] = getattr(llm, "allowed", None)
                raise NotNow(max(1, math.ceil((said.retry_after_s if said else None) or MINUTE)), str(exc)) from None
            if not unfit and not isinstance(exc, NoAnswerError):
                raise
        else:
            made = self._after(purpose, llm, note, taken)
        read, wrote = (made.read, made.wrote) if made else (0, 0)
        return Reply(text, None if form is None else read_as(form, text), read, wrote, note.model or llm.model)

    def _after(self, purpose: Purpose, llm: Any, note: Optional[ChatNote], taken: Optional[_Taken]) -> Optional[_Made]:
        """Book what a call took, or give it back. The answer is there: nothing that goes wrong here may cost it."""
        made = None if note is not None and _came_to_nothing(note) else _what_it_took(purpose, llm, note)
        if made is not None:
            self._made.append(made)
        else:
            self._counted[purpose] -= 1
        if self._budget is not None and taken is not None:
            try:
                if made is None:
                    self._budget.give_back(taken)
                elif made.read or made.wrote:
                    self._budget.settle(taken, made.read, made.wrote)
                self._budget.learn(llm)
            except SQLAlchemyError as exc:
                logger.warning("What a call to the chat model took could not be written down (%s)", type(exc).__name__)
        return made

    def left(self, purpose: Purpose) -> Optional[int]:
        """See ``contracts.Desk``. 0 while the count cannot be read: no call could be taken either."""
        return self._left(self._share(purpose), 0)

    def _left(self, share: _Share, unknown: Optional[int]) -> Optional[int]:
        if not where_offered.offered_here():
            return 0  # none, whatever is left for others
        try:
            return None if self._budget is None else self._budget.left(share)
        except SQLAlchemyError as exc:
            logger.warning("What is left of the chat model could not be looked up (%s)", type(exc).__name__)
            return unknown


def _came_to_nothing(note: ChatNote) -> bool:
    """Whether the provider never took the call: nothing was sent, or it was refused or lost on the way."""
    return not note.messages or (note.error is not None and not (note.model or note.stop_reason or note.tokens))


def _what_it_took(purpose: Purpose, llm: Any, note: Optional[ChatNote]) -> _Made:
    model = (note.model if note else None) or llm.model
    tokens = note.tokens if note else {}
    read, wrote = tokens.get("prompt") or 0, tokens.get("answer") or 0
    # The list is of the provider's own address. What a gateway takes, nobody here knows.
    listed = "prompt" in tokens and "answer" in tokens and getattr(llm, "base_url", None) == getattr(llm, "DEFAULT_BASE_URL", "")
    return _Made(purpose, model, read, wrote, prices.cost(llm.name, model, read, wrote) if listed else None)


class _ForAQuestion(_ForMeasuring):
    """A ``contracts.Spending``."""

    def __init__(self, library: Any, user: Any) -> None:
        super().__init__(library, user)
        self._began, self._calls = _passed(), 0
        self._under_way: Dict[str, Optional[_Taken]] = {}
        self._waited_s = {"searching": 0.0, "writing": 0.0}  # by the stage it held up

    def _share(self, purpose: Purpose) -> _Share:
        return QUESTIONS if purpose in FOR_A_QUESTION else MEASURING

    def _take(self, purpose: Purpose, tokens: int) -> Optional[_Taken]:
        return _at_last(self._taking(purpose, tokens))

    def _taking(self, purpose: Purpose, tokens: int) -> Generator[int, None, Optional[_Taken]]:
        where_offered.check()  # before anything is taken: a turn does not go through ``ask``
        taken = None
        if self._budget is not None:
            share = self._share(purpose)
            patience = get_settings().chat_budget.wait_seconds - sum(self._waited_s.values()) if share is QUESTIONS else 0.0
            # What is not one of its turns goes without rather than take the day's last call from the answer.
            taken = yield from self._budget.taking(share, tokens, patience, spare=0 if purpose in SET_ASIDE else 1)
            self._waited_s["writing" if purpose == "answer" else "searching"] += taken.waited_s
        self._calls += 1
        self._counted[purpose] += 1
        return taken

    def ask(
        self, purpose: Purpose, system: str, user: str, *, form: Optional[Mapping[str, Any]] = None,
        max_tokens: int = 512, temperature: float = 0.2,
    ) -> Reply:
        bounds = get_settings().pipelines
        # One call is kept for the answer.
        if self._calls + 1 >= bounds.most_calls or _passed() - self._began >= bounds.most_seconds:
            raise Enough()
        return super().ask(purpose, system, user, form=form, max_tokens=max_tokens, temperature=temperature)

    def turn(self, purpose: Purpose, reads: int = 0) -> None:
        for _ in self.waits(purpose, reads):
            pass

    def waits(self, purpose: Purpose, reads: int = 0) -> Iterator[int]:
        kind = purpose if purpose in SET_ASIDE else "answer"
        self._under_way[purpose] = yield from self._taking(purpose, max(SET_ASIDE[kind], BESIDE[kind] + reads // CHARS_A_TOKEN))

    def noted(self, purpose: Purpose, llm: Any, note: Any) -> None:
        if purpose in self._under_way:  # else its turn was refused, and there was no call
            self._after(purpose, llm, note, self._under_way.pop(purpose))

    def told(self, stages: Mapping[str, float], *, exact: bool) -> Dict[str, Any]:
        def rounded(ms: float) -> float:
            return round(ms, 2) if exact else math.ceil(ms / MEMBER_TIMING_STEP_MS) * MEMBER_TIMING_STEP_MS

        times: List[Dict[str, Any]] = []
        for stage, ms in stages.items():
            waited = min(ms, self._waited_s.get(stage, 0.0) * 1000)  # the wait is no part of the work
            if waited:
                times.append({"stage": "waiting", "ms": rounded(waited)})
            times.append({"stage": stage, "ms": rounded(ms - waited)})
        under_way = sum(self._counted.values()) - len(self._made)  # what a mode did not wait for: nobody knows yet what it takes
        costs = [*(made.cost for made in self._made), *[None] * under_way]
        known = [cost for cost in costs if cost is not None]
        return {
            "calls": [{"for": made.purpose, "model": made.model, "read": made.read, "wrote": made.wrote} for made in self._made],
            "read": sum(made.read for made in self._made),
            "wrote": sum(made.wrote for made in self._made),
            "cost": None if not known or len(known) < len(costs) else {
                "usd": round(sum(usd for usd, _ in known), 8), "prices_of": min(day for _, day in known)},
            "stages": times,
            "left_today": self._left(QUESTIONS, None),
            "under_way": under_way,
        }


def for_a_question(library: Any, user: Any) -> _ForAQuestion:
    """The desk for one question, open from now until its answer is there."""
    return _ForAQuestion(library, user)


def for_measuring(library: Any, user: Any) -> _ForMeasuring:
    """The desk for judging answers and suggesting test questions."""
    return _ForMeasuring(library, user)


def left_today(library: Any, user: Any) -> Dict[str, Any]:
    """What ``GET /budget`` answers: for everyone together, and for whoever asks. Null where there is no limit.

    Where the chat model is not offered to whoever asks (src/where_offered.py), there is nothing to use: not none of so
    many, which would be there again tomorrow, and not no limit. Then ``why`` says so. The passages are not the model's."""
    settings, resets_at = get_settings(), int(_now()) + _until_midnight()

    def there_are(left: int, of: int) -> Dict[str, int]:
        return {"left": left, "of": of, "resets_at": resets_at}

    told: Dict[str, Any] = {"calls": None, "yours": None, "passages": None}
    if not where_offered.offered_here():
        nothing = {"left": 0, "of": 0, "resets_at": None}
        told.update(calls=nothing, yours={"questions": nothing, "measuring": nothing}, why=where_offered.ANSWERS)
    elif settings.chat_budget.calls_per_day is not None:
        budget = _Budget(library, user)
        told["calls"] = there_are(budget.for_everyone(), budget.calls_a_day())
        yours = {"questions": (QUESTIONS, budget.one_account(QUESTIONS)), "measuring": (MEASURING, budget.one_account(MEASURING))}
        told["yours"] = {name: None if most is None else there_are(budget.left(share), most) for name, (share, most) in yours.items()}
    if settings.pipelines.passages_per_day is not None:
        with session_scope() as db:
            made = spent.of_today(db, spent.PASSAGES_MADE)
        told["passages"] = there_are(max(0, settings.pipelines.passages_per_day - made), settings.pipelines.passages_per_day)
    return told
