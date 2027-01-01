"""
Counting how the site is used: which features and pages, how often, how long it took.

One row per thing done ("event"): whose account, the event's name, the day and the
hour, and at most three small facts: ``kind`` (a word), ``n`` (a count) and ``ms``
(how long it took). Every name and every word is in the lists below, and
:func:`_checked` lets nothing else into the table. So no row can hold what a person
typed or added, who they are beyond the account's id, or where they came from.

Reads of the public pages by someone who is not signed in are one number per page
and day: no row per visit, nothing that tells two visitors apart. A page they open
does not reach the database by itself: the numbers wait in this process until it
writes something down for an account, or for an hour (:class:`_Waiting`). A host that
drops the process drops them too, so these numbers are rough.

An account can turn this off. Its rows go at that moment, and from then on :func:`add`
writes none. Everything else goes when it is a year old (:func:`forget_old`), or with
the account.

The Dashboard reads :func:`totals` and nothing else: numbers over all accounts but the
admin's own, ``None`` in place of any that fewer than :data:`FEWEST` accounts are
behind, and only of days that are over. A day's numbers are worked out once and kept
(``usage_days``): were they worked out anew, they would fall by what somebody did when
that person turns counting off, and so tell it. The admin's page (:mod:`src.admin_view`)
reads the same rows and gives exact numbers, today's included, worked out each time.

What is stored here is what the Privacy page says is stored. Change both together;
``tests/test_usage.py`` holds the lists, the columns and the rules.
"""

from __future__ import annotations

import uuid
from collections import Counter
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from datetime import time as time_of_day
from threading import Lock
from time import perf_counter
from typing import (
    Any,
    Callable,
    Dict,
    FrozenSet,
    Iterable,
    Iterator,
    List,
    Literal,
    Mapping,
    NamedTuple,
    Optional,
    Sequence,
    Tuple,
    cast,
)

from sqlalchemy import CursorResult, Date, Integer, String, delete, exists, func, insert, literal, select, union_all
from sqlalchemy import cast as as_type
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from src.auth.service import admin_ids, hold_account, record_event, record_for_user_id
from src.config import get_settings
from src.db.models import AppState, UsageDay, UsageEvent, UsageOff, UsagePublicReads, User
from src.db.session import session_scope
from src.logging_setup import get_logger

logger = get_logger(__name__)

# --------------------------------------------------------------------------- #
# What can be counted: the whole list
# --------------------------------------------------------------------------- #

INDEX_KINDS = (
    "flat", "ivf", "trees", "imi", "ivfhnsw", "hnsw", "sq", "pq", "opq", "lsh", "ivfpq", "hnswpq", "opqivfpq", "custom",
)
#: Pages anyone can open. Of someone who is not signed in, only these are counted.
PUBLIC_PAGES = ("home", "learn", "findings", "post", "privacy")
PAGES = (*PUBLIC_PAGES, "ask", "files", "file", "indexes", "settings", "account", "dashboard")


class Event(NamedTuple):
    sent_by: Literal["server", "page"]
    kinds: Tuple[str, ...] = ()  # one of them goes with every such event
    numbers: FrozenSet[str] = frozenset()  # which of ``n`` and ``ms`` may go with it


EVENTS: Mapping[str, Event] = {
    "signed_in": Event("server", ("password", "google", "github")),
    "file_added": Event("server", ("pdf", "word", "text", "notes", "csv", "image", "other"), frozenset({"n", "ms"})),
    "file_deleted": Event("server"),
    "asked": Event(
        "server", ("answered", "passages_only", "nothing_to_read", "failed", "stopped", "cut_short"), frozenset({"n", "ms"}),
    ),
    "steps_opened": Event("page", ("answer", "file")),
    "cut_tried": Event("server"),
    "index_built": Event("page", INDEX_KINDS, frozenset({"n", "ms"})),
    "benchmark_run": Event("page", (), frozenset({"n"})),
    "stress_run": Event("page", (), frozenset({"n"})),
    "question_tried": Event("page", INDEX_KINDS),
    "page_read": Event("page", PAGES),
    "setting_changed": Event("server", ("search", "models")),
}

# What is counted beside that where the server has pipelines (``pipelines.enabled``), and nowhere else. The Privacy page says
# these there too, in the words of ``COUNTED_WITH_PIPELINES`` in the site's lib/usageWords.ts. Never a name, a question or a
# setting.
WITH_PIPELINES: Mapping[str, Event] = dict(
    pipeline_saved=Event("server"),
    set_made=Event("server", (), frozenset({"n", "ms"})),
    pipeline_exported=Event("page", ("file", "link", "langchain", "llamaindex")),
    measured=Event("server", ("searches", "answers"), frozenset({"n", "ms"})),
    test_set_made=Event("page", ("by_hand", "asked_before", "imported", "suggested")),
)
#: The page that opens the link to a pipeline is there for everyone.
PUBLIC_PAGES_WITH_PIPELINES = ("shared",)
PAGES_WITH_PIPELINES = (*PUBLIC_PAGES_WITH_PIPELINES, "build", "evaluate")


def what_is_counted() -> Mapping[str, Event]:
    """Everything this server counts."""
    if not get_settings().pipelines.enabled:
        return EVENTS
    read = EVENTS["page_read"]
    return {**EVENTS, **WITH_PIPELINES, "page_read": read._replace(kinds=(*read.kinds, *PAGES_WITH_PIPELINES))}


def public_pages() -> Tuple[str, ...]:
    """The pages it counts of someone who is not signed in."""
    return (*PUBLIC_PAGES, *PUBLIC_PAGES_WITH_PIPELINES) if get_settings().pipelines.enabled else PUBLIC_PAGES


#: What follows signing up on the way to building an index, as the dashboard names its steps.
_PATH = {"added_a_file": "file_added", "asked": "asked", "built_an_index": "index_built"}
#: The numbers of a day that are not of one event: the accounts that did anything, and those that have counting off.
_ACTIVE, _NOT_COUNTED = "active", "not_counted"

#: What a page may send at once.
EVENTS_PER_CALL = 20
#: More than anything counted here comes to, and room for it in every database.
MOST = 1_000_000_000
#: A total that fewer accounts than this are behind is not shown.
FEWEST = 3
#: The periods the dashboard offers, in days.
PERIODS = (7, 30, 90)
#: How often a running server looks for rows that are a year old.
SWEEP_EVERY_S = 24 * 60 * 60
#: Where all servers on one database find on which day one of them last did (``app_state``).
_SWEPT = "usage_swept"
#: How long the pages that visitors opened wait in memory, if nothing else is written meanwhile.
WAIT_AT_MOST = timedelta(hours=1)
#: Rows in one INSERT. SQLite takes 500 at most, written like this.
ROWS_AT_ONCE = 100

_FILE_KINDS = {
    "pdf": "pdf", "docx": "word", "txt": "text", "text": "text", "log": "text",
    "md": "notes", "markdown": "notes", "mdown": "notes", "csv": "csv", "tsv": "csv",
    **dict.fromkeys(("png", "jpg", "jpeg", "tiff", "tif", "bmp", "webp"), "image"),
}


def kind_of_file(name: str) -> str:
    """The word for a file of this name. All that is taken from the name."""
    return _FILE_KINDS.get(name.rpartition(".")[2].lower(), "other")


class Happened(NamedTuple):
    """An event that has been through :func:`_checked`."""

    name: str
    kind: Optional[str] = None
    n: Optional[int] = None
    ms: Optional[int] = None


def _checked(name: Any, facts: Mapping[str, Any]) -> Happened:
    """The one door into the table: raise unless ``name``, and each fact that goes
    with it, is in the lists above. The errors do not repeat what was sent."""
    event = what_is_counted().get(name) if isinstance(name, str) else None
    if event is None:
        raise ValueError("No such event.")
    if not facts.keys() <= {"kind", *event.numbers}:
        raise ValueError(f"{name} takes no such fact.")
    if facts.get("kind") not in (event.kinds or (None,)):
        raise ValueError(f"{name} has no such kind.")
    for number in event.numbers & facts.keys():
        value = facts[number]
        if type(value) is not int or not 0 <= value <= MOST:  # True is an int too
            raise ValueError(f"The {number} of {name} is not a whole number in its range.")
    return Happened(name, **facts)


def from_page(sent: Any) -> List[Happened]:
    """The events in what a page sent, ``{"events": [{"name": …}, …]}``. One that is
    not exactly as it should be is left out whole; so is all of a call that is not."""
    if not isinstance(sent, dict) or sent.keys() != {"events"}:
        return []
    events = sent["events"]
    if not isinstance(events, list) or len(events) > EVENTS_PER_CALL:
        return []
    taken = []
    for one in events:
        try:
            happened = _checked(one["name"], {key: value for key, value in one.items() if key != "name"})
        except (ValueError, TypeError, KeyError, AttributeError):
            continue
        if what_is_counted()[happened.name].sent_by == "page":
            taken.append(happened)
    return taken


# --------------------------------------------------------------------------- #
# Writing down
# --------------------------------------------------------------------------- #

#: :func:`record`, or something that calls it later with the same arguments.
Count = Callable[..., None]


def _now() -> datetime:
    """Tests replace it."""
    return datetime.now(timezone.utc)


def ms_since(started: float) -> int:
    """Whole milliseconds since ``started``, a reading of ``time.perf_counter()``."""
    return round((perf_counter() - started) * 1000)


def counting() -> bool:
    """Whether this server counts at all (``RAG_USAGE__COUNTED``)."""
    return get_settings().usage.counted


def record(
    user_id: Optional[str], name: str, *, kinds: Optional[Sequence[str]] = None, own: Optional[Mapping[str, int]] = None,
    times: int = 1, **facts: Any,
) -> None:
    """Write down that an account did something, after it was done: once, ``times``
    over or, with ``kinds``, once for each of them. Without an account nothing is written.

    ``own`` is added to the counts this person sees of their own use (``user_stats``),
    in the same transaction. Those are kept for every account and on every server,
    whatever becomes of the rest. Never raises: counting must not break what is counted.
    """
    if user_id is None:
        return

    def work() -> None:
        each = [facts] * times if kinds is None else [{**facts, "kind": kind} for kind in kinds]
        happened = [_checked(name, one) for one in each] if counting() else []
        if happened or own is not None:
            with writing() as db:
                if own is not None:
                    record_event(db, user_id, **own)
                add(db, user_id, happened)

    if not quietly(work) and own is not None:
        record_for_user_id(user_id, **own)


def quietly(work: Callable[[], None]) -> bool:
    """Do ``work``, and log it if that fails. Whether it did not."""
    try:
        work()
        return True
    except Exception as exc:
        # The kind of error alone: its text can quote the row, and with it whose it was.
        logger.warning("How the site is used could not be counted (%s)", type(exc).__name__)
        return False


@contextmanager
def writing() -> Iterator[Session]:
    """A transaction to write something down in. The pages that visitors opened
    meanwhile go along with it."""
    reads = _waiting.taken()
    try:
        with session_scope() as db:
            yield db
            _add_reads(db, reads)
    except BaseException:
        _waiting.add(reads)
        raise


def add(db: Session, user_id: str, events: Sequence[Happened]) -> None:
    """Add the rows, or none if the account is gone or has counting off.

    Either may happen at this very moment, and no row may be left behind then. On
    Postgres the lock makes both wait until these rows are there for them to delete,
    or makes this wait until they are done, and the next statement sees it. SQLite
    ignores the lock; there the INSERT looks and writes in one go.
    """
    if not events or db.scalar(select(User.id).where(User.id == user_id).with_for_update(read=True)) is None:
        return
    counted = exists().where(User.id == user_id) & ~exists().where(UsageOff.user_id == user_id)
    now = _now()
    columns = ["id", "user_id", "day", "hour", "name", "kind", "n", "ms"]
    rows = [
        select(
            # Made here: a default would be made once for all rows of a statement.
            literal(uuid.uuid4().hex, String), literal(user_id, String), literal(now.date(), Date), literal(now.hour, Integer),
            literal(event.name, String), literal(event.kind, String),
            # Said outright: Postgres takes a column of nothing but nulls for text.
            as_type(literal(event.n, Integer), Integer), as_type(literal(event.ms, Integer), Integer),
        ).where(counted)
        for event in events
    ]
    for start in range(0, len(rows), ROWS_AT_ONCE):
        db.execute(insert(UsageEvent).from_select(columns, union_all(*rows[start:start + ROWS_AT_ONCE])))


# --------------------------------------------------------------------------- #
# Someone who is not signed in
# --------------------------------------------------------------------------- #

#: How often each public page was opened on a day.
Reads = Dict[Tuple[date, str], int]


class _Waiting:
    """Pages that visitors opened, added up in memory until something is written."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._reads: Counter[Tuple[date, str]] = Counter()
        self._since: Optional[datetime] = None

    def add(self, reads: Mapping[Tuple[date, str], int]) -> None:
        with self._lock:
            self._reads.update(reads)
            if self._reads and self._since is None:
                self._since = _now()

    def taken(self) -> Reads:
        """What waits, and nothing waits any more."""
        with self._lock:
            reads, self._reads, self._since = self._reads, Counter(), None
        return dict(reads)

    def is_due(self) -> bool:
        with self._lock:
            return self._since is not None and _now() - self._since >= WAIT_AT_MOST


_waiting = _Waiting()


def take_from_a_visitor(events: Iterable[Happened]) -> None:
    """Add the public pages that someone who is not signed in read to the day's
    numbers, in memory. Every hour at most, that writes down what waits."""
    if not counting():
        return
    today = _now().date()
    _waiting.add(Counter(
        (today, event.kind) for event in events if event.name == "page_read" and event.kind in public_pages()
    ))
    if _waiting.is_due():
        write_out()


def write_out() -> None:
    """Write down the pages that wait. Never raises."""

    def work() -> None:
        with writing():
            pass

    quietly(work)


def _add_reads(db: Session, reads: Reads) -> None:
    if not reads:
        return
    # In one order, so that no two that write at once wait for each other.
    rows = [{"day": day, "page": page, "reads": times} for (day, page), times in sorted(reads.items())]
    new = _insert(db, UsagePublicReads, rows)
    more = {"reads": UsagePublicReads.reads + new.excluded.reads}
    db.execute(new.on_conflict_do_update(index_elements=["day", "page"], set_=more))


def _insert(db: Session, table: Any, rows: Sequence[Dict[str, Any]]) -> Any:
    """An INSERT that can say what to do with rows that are there already: both
    databases can, and each has a statement of its own for it."""
    dialect: Any = postgresql if db.get_bind().dialect.name == "postgresql" else sqlite
    return dialect.insert(table).values(list(rows))


# --------------------------------------------------------------------------- #
# Turning it off, and what goes
# --------------------------------------------------------------------------- #


def is_counted(db: Session, user_id: str) -> bool:
    """The account's own choice, whatever the server does. On unless it was turned off."""
    return db.scalar(select(UsageOff.user_id).where(UsageOff.user_id == user_id)) is None


def set_counted(db: Session, user_id: str, counted: bool) -> None:
    """Keep the account's choice. Turning counting off deletes what was counted for it."""
    if counted:
        db.execute(delete(UsageOff).where(UsageOff.user_id == user_id))
        return
    try:
        with db.begin_nested():  # a savepoint: the caller's transaction survives a second press
            db.add(UsageOff(user_id=user_id))
            db.flush()
            _forget(db, user_id)
    except IntegrityError:  # off already, or the account is gone
        _forget(db, user_id)


def _forget(db: Session, user_id: str) -> None:
    hold_account(db, user_id, alone=True)  # after whoever is writing a row for it now: see add
    db.execute(delete(UsageEvent).where(UsageEvent.user_id == user_id))


def forget_old() -> None:
    """Delete what is 12 months old: everything from today's date a year ago, and before.
    Also where counting is off, for what was counted before that. Once a day, however many
    servers start on the database meanwhile. Never raises."""

    def work() -> None:
        today = _now().date()
        # The 29th of February goes with the 28th.
        year_ago = today.replace(year=today.year - 1, day=min(today.day, 28) if today.month == 2 else today.day)
        with session_scope() as db:
            if _is_first(db, today):
                for table in (UsageEvent, UsageDay, UsagePublicReads):
                    db.execute(delete(table).where(table.day <= year_ago))

    quietly(work)


def _is_first(db: Session, today: date) -> bool:
    """Whether nobody has looked for old rows today yet. If so, whoever asks has now:
    the day is written down in their transaction, as the row's version."""
    day = today.toordinal()
    if (db.scalar(select(AppState.version).where(AppState.key == _SWEPT)) or 0) >= day:
        return False
    new = _insert(db, AppState, [{"key": _SWEPT, "version": day, "value": {}}])
    mine = new.on_conflict_do_update(index_elements=["key"], set_={"version": day}, where=AppState.version < day)
    return cast(CursorResult[Any], db.execute(mine)).rowcount == 1


# --------------------------------------------------------------------------- #
# What the admin reads
# --------------------------------------------------------------------------- #


def _unless_few(number: int, accounts: int) -> Optional[int]:
    """``number``, or ``None`` if fewer than FEWEST accounts are behind it. None at
    all is fewer too: a 0 beside it would say of the others that somebody was there."""
    return number if accounts >= FEWEST else None


def totals(db: Session, period: int) -> Dict[str, Any]:
    """How the site was used in the last ``period`` days that are over, over all accounts but the admin's."""
    today = _now().date()
    days = [today - timedelta(days=ago) for ago in range(period, 0, -1)]
    on = counting()
    told = _kept(db, days) if on else {}
    reads: Reads = {}
    if on:
        reads = {(day, page): times for day, page, times in db.execute(
            select(UsagePublicReads.day, UsagePublicReads.page, UsagePublicReads.reads).where(UsagePublicReads.day >= days[0])
        )}
    return {
        "on": on,
        "days": [day.isoformat() for day in days],
        "active": [told.get((day, _ACTIVE)) for day in days],
        "features": [{"name": name, "counts": [told.get((day, name)) for day in days]} for name in what_is_counted()],
        "path": {step: told.get((days[-1], f"{step}_{period}")) for step in ("signed_up", *_PATH)},
        "public": [{"page": page, "counts": [reads.get((day, page), 0) for day in days]} for page in public_pages()],
        "not_counted": told.get((days[-1], _NOT_COUNTED)),
    }


def _kept(db: Session, days: Sequence[date]) -> Dict[Tuple[date, str], Optional[int]]:
    """The numbers of ``days``. Those of a day nobody has asked about yet are worked out
    now, all of them at once, and from then on they are what they are."""
    kept = select(UsageDay.day, UsageDay.name, UsageDay.number).where(UsageDay.day >= days[0], UsageDay.day <= days[-1])
    known = {day for day, _, _ in db.execute(kept)}
    new = [day for day in days if day not in known]
    if new:
        numbers = _numbers(db, new, days[-1])
        # In one order: of two who ask at the same moment one waits here, finds the whole day done, and adds nothing.
        rows = [{"day": day, "name": name, "number": number} for (day, name), number in sorted(numbers.items(), key=lambda n: n[0])]
        db.execute(_insert(db, UsageDay, rows).on_conflict_do_nothing())
        db.commit()
    return {(day, name): number for day, name, number in db.execute(kept)}


def _numbers(db: Session, days: Sequence[date], yesterday: date) -> Dict[Tuple[date, str], Optional[int]]:
    """Every number of ``days``. Those that are not of one day are kept with ``yesterday``."""
    admins = admin_ids(db)
    numbers: Dict[Tuple[date, str], Optional[int]] = {(day, name): None for day in days for name in (_ACTIVE, *what_is_counted())}
    accounts = func.count(UsageEvent.user_id.distinct())
    these = UsageEvent.day.in_(days), UsageEvent.user_id.not_in(admins)
    for day, name, times, people in db.execute(
        select(UsageEvent.day, UsageEvent.name, func.count(), accounts).where(*these).group_by(UsageEvent.day, UsageEvent.name)
    ):
        numbers[day, name] = _unless_few(times, people)
    for day, people in db.execute(select(UsageEvent.day, accounts).where(*these).group_by(UsageEvent.day)):
        numbers[day, _ACTIVE] = _unless_few(people, people)
    if yesterday in days:
        off = db.scalar(select(func.count(UsageOff.user_id)).where(UsageOff.user_id.not_in(admins))) or 0
        numbers[yesterday, _NOT_COUNTED] = _unless_few(off, off)
        shorter: Dict[str, Optional[int]] = {}
        for period in sorted(PERIODS):
            for step, people in _path(db, yesterday - timedelta(days=period - 1), yesterday, admins).items():
                before = shorter.get(step)
                # What a longer period has more than a shorter one is a number too. If fewer
                # than three accounts are behind that, the longer one has the shorter one's.
                number = before if before is not None and people - before < FEWEST else _unless_few(people, people)
                if number is not None and step != "signed_up":
                    # Whoever did it is among those who signed up, and their number may just have been the lower one.
                    number = min(number, shorter["signed_up"] or number)
                shorter[step] = numbers[yesterday, f"{step}_{period}"] = number
    return numbers


def _path(db: Session, first: date, last: date, admins: Sequence[str]) -> Dict[str, int]:
    """How many accounts were made from ``first`` to ``last``, and how many of them did
    each step after that. The path is that of the same accounts at every step of it: were
    everybody's files counted beside new accounts, more could have added a file than signed up."""
    made = (
        User.created_at >= datetime.combine(first, time_of_day(), timezone.utc),
        User.created_at < datetime.combine(last + timedelta(days=1), time_of_day(), timezone.utc),
        ~exists().where(UsageOff.user_id == User.id),
        User.id.not_in(admins),
    )
    did = {name: people for name, people in db.execute(
        select(UsageEvent.name, func.count(UsageEvent.user_id.distinct())).join(User, User.id == UsageEvent.user_id)
        .where(*made, UsageEvent.day >= first, UsageEvent.day <= last, UsageEvent.name.in_(_PATH.values()))
        .group_by(UsageEvent.name)
    )}
    signed_up = db.scalar(select(func.count(User.id)).where(*made)) or 0
    return {"signed_up": signed_up, **{step: did.get(name, 0) for step, name in _PATH.items()}}
