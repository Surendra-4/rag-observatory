"""
What the admin's page ``/admin`` shows: the accounts, and how the site is used (the routes are in
``src/api/routes/admin_view.py``, and who may ask them in ``require_site_admin``).

**Of one account** the admin sees its name and address, when it was made, how it signs in, whether the address is
confirmed, whether it is the admin, when it was last active, and how many questions, searches and added files its own
Dashboard counts (``user_stats``). Never a question, a search, an answer, a conversation, a file, a page it read, a
network address, a password hash, a token or a picture. **An account with counting off** (``usage_off``) has no activity
here: those fields are null, and it is in no number of what was done. **The admin's own** account is in the list and in
the numbers of accounts, and in no number of what was done.

Numbers are exact and worked out each time they are asked for: the rule of "fewer than 3" belongs to the Dashboard's
totals (:func:`src.usage.totals`) and is not applied here. Every day is a day in UTC.

Nothing is stored and nothing is logged. The database does the counting, in the same few queries however many accounts
there are: the page asks again every 30 seconds.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from datetime import time as time_of_day
from typing import TYPE_CHECKING, Any, Collection, Dict, List, Literal, Mapping, NamedTuple, Optional, Sequence, Tuple

from sqlalchemy import String, case, exists, func, literal_column, null, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from src import failures, usage
from src.auth.service import admin_ids
from src.config import get_settings
from src.db.models import (
    SavedConversation,
    SavedPipeline,
    SavedTestRun,
    SavedTestSet,
    SiteError,
    Spent,
    UsageEvent,
    UsageOff,
    UsagePublicReads,
    User,
    UserStats,
)

if TYPE_CHECKING:
    from src.rag_pipeline import Holdings

#: An account is "active now" if it did something within this long.
NOW_MEANS = timedelta(minutes=15)
#: How many days "week" and "month" are, today included.
WEEK, MONTH = 7, 30

Sort = Literal["joined", "last_active", "name", "email", "questions", "files"]
Order = Literal["asc", "desc"]


def _now() -> datetime:
    """Tests replace it."""
    return datetime.now(timezone.utc)


def _from(day: date) -> datetime:
    """The first moment of ``day``."""
    return datetime.combine(day, time_of_day(), timezone.utc)


def iso(moment: Optional[datetime]) -> Optional[str]:
    """``2026-12-29T03:40:12Z``. SQLite gives a moment back without its zone, which is UTC."""
    if moment is None:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _tally(holds: ColumnElement[bool]) -> ColumnElement[int]:
    """How many rows ``holds`` is true of: 0 and not null where there are none."""
    return func.coalesce(func.sum(case((holds, 1), else_=0)), 0)


def _is_off(column: Any) -> ColumnElement[bool]:
    """Whether the account of ``column`` has counting off."""
    return exists().where(UsageOff.user_id == column)


def _day_of(db: Session, moment: Any) -> ColumnElement[Any]:
    """The day in UTC of a stored moment. Postgres would give the day of the connection's zone without being told;
    SQLite holds what was written, which is UTC."""
    if db.get_bind().dialect.name == "postgresql":
        return func.date(func.timezone(literal_column("'UTC'"), moment))
    return func.date(moment)


# --------------------------------------------------------------------------- #
# The overview
# --------------------------------------------------------------------------- #


def overview(db: Session, days: int, holdings: Optional[Holdings]) -> Dict[str, Any]:
    """All of ``GET /admin/overview`` but the request's id, for the last ``days`` days, today included. ``holdings``:
    what the library holds, or None where it is not being served."""
    now = _now()
    today = now.date()
    period = [today - timedelta(days=ago) for ago in range(days - 1, -1, -1)]
    admins = admin_ids(db)
    events = _events(db, period, admins)
    reads = _visitor_reads(db, period)
    chat, calls, tokens = _chat(db, period)
    errors, failed = _errors(db, now)
    made = _new_accounts(db, period[0])
    kept_from = today - timedelta(days=failures.KEEP_DAYS - 1)
    by_day = [
        {
            "day": day.isoformat(),
            "new_accounts": made.get(day.isoformat(), 0),
            "active_accounts": events.active.get(day, 0),
            "questions": events.questions.get(day, 0),
            "searches": events.searches.get(day, 0),
            "files_added": events.files.get(day, 0),
            "page_opens": events.opens.get(day, 0),
            "visitor_reads": reads.by_day.get(day, 0),
            "chat_calls": None if calls is None else calls.get(day, 0),
            "chat_tokens": None if tokens is None else tokens.get(day, 0),
            # Failures older than that have been deleted: not known, and not none.
            "errors": failed.get(day, 0) if day >= kept_from else None,
        }
        for day in period
    ]
    library = _library(db, holdings)
    return {
        "as_of": iso(now),
        "days": days,
        "accounts": _accounts(db, now, admins, holdings),
        "by_day": by_day,
        "by_hour": [events.hours.get(hour, 0) for hour in range(24)],
        "pages": events.pages,
        "visitor_pages": reads.pages,
        "features": events.features,
        "library": library,
        "chat": chat,
        "errors": errors,
        "database": {"bytes": _database_bytes(db)},  # last: a refusal would end the transaction on Postgres
    }


def _accounts(db: Session, now: datetime, admins: Sequence[str], holdings: Optional[Holdings]) -> Dict[str, Any]:
    today = now.date()
    since = [_from(today - timedelta(days=length - 1)) for length in (1, WEEK, MONTH)]
    by_provider = db.execute(
        select(
            User.provider,
            func.count(),
            _tally(User.email_verified.is_(True)),
            _tally(User.created_at >= since[0]),
            _tally(User.created_at >= since[1]),
            _tally(User.created_at >= since[2]),
            _tally(_is_off(User.id)),
        ).group_by(User.provider)
    ).all()
    total = sum(row[1] for row in by_provider)
    off = sum(int(row[6]) for row in by_provider)
    sign_ins = {"password": 0, "google": 0, "github": 0}
    for row in by_provider:
        sign_ins[_sign_in(row[0])] += row[1]
    # Who did something, over the counted accounts but the admin's.
    active = db.execute(
        select(
            _tally(UserStats.last_active_at >= now - NOW_MEANS),
            _tally(UserStats.last_active_at >= since[0]),
            _tally(UserStats.last_active_at >= since[1]),
            _tally(UserStats.last_active_at >= since[2]),
            _tally(UserStats.asks > 0),
        )
        .select_from(UserStats)
        .join(User, User.id == UserStats.user_id)
        .where(User.id.not_in(admins), ~_is_off(User.id))
    ).one()
    return {
        "total": total,
        "new": {name: sum(int(row[at]) for row in by_provider) for at, name in enumerate(("today", "week", "month"), start=3)},
        "active": {name: int(active[at]) for at, name in enumerate(("now", "today", "week", "month"))},
        "counted": total - off,
        "not_counted": off,
        "confirmed": sum(int(row[2]) for row in by_provider),
        "by_sign_in": sign_ins,
        # Files without an owner are the admin's own.
        "with_files": None if holdings is None else _how_many_of(db, holdings.owners | set(admins if holdings.unowned else ())),
        "who_asked": int(active[4]),
    }


def _sign_in(provider: str) -> str:
    """How an account signs in, in the page's words. "local" is a password."""
    return provider if provider in ("google", "github") else "password"


def _how_many_of(db: Session, ids: Collection[str]) -> int:
    """How many of ``ids`` are accounts that there are."""
    if not ids:
        return 0
    return db.scalar(select(func.count()).select_from(User).where(User.id.in_(sorted(ids)))) or 0


def _new_accounts(db: Session, first: date) -> Dict[str, int]:
    """How many accounts were made on each day from ``first``, by the day's ISO date."""
    day = _day_of(db, User.created_at)
    rows = db.execute(select(day, func.count()).where(User.created_at >= _from(first)).group_by(day))
    return {str(made_on)[:10]: number for made_on, number in rows}


class _Events(NamedTuple):
    active: Mapping[date, int]
    questions: Mapping[date, int]
    searches: Mapping[date, int]
    files: Mapping[date, int]
    opens: Mapping[date, int]
    hours: Mapping[int, int]
    pages: List[Dict[str, Any]]
    features: List[Dict[str, Any]]


def _events(db: Session, period: Sequence[date], admins: Sequence[str]) -> _Events:
    """What ``usage_events`` says of the period: counted accounts, the admin left out."""
    mine = (
        UsageEvent.day >= period[0], UsageEvent.day <= period[-1],
        UsageEvent.user_id.not_in(admins), ~_is_off(UsageEvent.user_id),
    )
    accounts = func.count(UsageEvent.user_id.distinct())
    questions: Dict[date, int] = {}
    searches: Dict[date, int] = {}
    files: Dict[date, int] = {}
    opens: Dict[date, int] = {}
    times: Dict[Tuple[str, Optional[str]], int] = {}  # by the name, and of a page read by the page too
    for day, name, kind, number in db.execute(
        select(UsageEvent.day, UsageEvent.name, UsageEvent.kind, func.count()).where(*mine)
        .group_by(UsageEvent.day, UsageEvent.name, UsageEvent.kind)
    ):
        series = {"file_added": files, "page_read": opens, "asked": searches if kind == "passages_only" else questions}.get(name)
        if series is not None:
            series[day] = series.get(day, 0) + number
        key = (name, kind if name == "page_read" else None)
        times[key] = times.get(key, 0) + number

    # A literal and not a parameter, so that Postgres sees the same expression in the list and in GROUP BY.
    page = case((UsageEvent.name == literal_column("'page_read'"), UsageEvent.kind), else_=null()).label("page")
    people: Dict[Tuple[str, Optional[str]], int] = {
        (name, of_page): number
        for name, of_page, number in db.execute(select(UsageEvent.name, page, accounts).where(*mine).group_by(UsageEvent.name, page))
    }
    active = {day: number for day, number in db.execute(select(UsageEvent.day, accounts).where(*mine).group_by(UsageEvent.day))}
    hours = {hour: number for hour, number in db.execute(select(UsageEvent.hour, func.count()).where(*mine).group_by(UsageEvent.hour))}

    pages = [
        {"page": of_page, "opens": number, "accounts": people.get(("page_read", of_page), 0)}
        for (name, of_page), number in times.items() if name == "page_read" and of_page
    ]
    features = [
        {"name": name, "times": times.get((name, None), 0), "accounts": people.get((name, None), 0)}
        for name in usage.what_is_counted() if name != "page_read"
    ]
    return _Events(
        active, questions, searches, files, opens, hours,
        sorted(pages, key=lambda row: (-row["opens"], row["page"])),
        sorted(features, key=lambda row: -row["times"]),  # the rest in the order of the list
    )


class _Reads(NamedTuple):
    by_day: Mapping[date, int]
    pages: List[Dict[str, Any]]


def _visitor_reads(db: Session, period: Sequence[date]) -> _Reads:
    """Public pages read by people who were not signed in: a row for each page and day, so there are few."""
    by_day: Dict[date, int] = {}
    by_page: Dict[str, int] = {}
    for day, page, reads in db.execute(
        select(UsagePublicReads.day, UsagePublicReads.page, UsagePublicReads.reads)
        .where(UsagePublicReads.day >= period[0], UsagePublicReads.day <= period[-1])
    ):
        by_day[day] = by_day.get(day, 0) + reads
        by_page[page] = by_page.get(page, 0) + reads
    pages = [{"page": page, "reads": reads} for page, reads in sorted(by_page.items(), key=lambda one: (-one[1], one[0]))]
    return _Reads(by_day, pages)


def _chat(
    db: Session, period: Sequence[date],
) -> Tuple[Optional[Dict[str, Any]], Optional[Mapping[date, int]], Optional[Mapping[date, int]]]:
    """Calls to the chat model and their tokens (``spent``): the summary, and by day. All None where the server counts
    none: it has no budget for them, as without pipelines."""
    settings = get_settings()
    if not settings.pipelines.enabled or settings.chat_budget.calls_per_day is None:
        return None, None, None
    from src import spent  # as late as this: a server without pipelines does not load it

    today = period[-1]
    month = today - timedelta(days=MONTH - 1)
    calls: Dict[date, int] = {}
    tokens: Dict[date, int] = {}
    into = {spent.CALLS_FOR_QUESTIONS: calls, spent.CALLS_FOR_MEASURING: calls, spent.TOKENS_READ: tokens, spent.TOKENS_WRITTEN: tokens}
    for day, what, number in db.execute(
        select(Spent.day, Spent.what, Spent.n)
        .where(Spent.day >= min(period[0], month), Spent.day <= today, Spent.what.in_(list(into)))
    ):
        into[what][day] = into[what].get(day, 0) + number
    summary = {
        "today": {
            "calls": calls.get(today, 0), "tokens": tokens.get(today, 0),
            "calls_allowed": settings.chat_budget.calls_per_day, "tokens_allowed": settings.chat_budget.tokens_per_day,
        },
        "month": {
            "calls": sum(n for day, n in calls.items() if day >= month),
            "tokens": sum(n for day, n in tokens.items() if day >= month),
        },
    }
    return summary, calls, tokens


def _errors(db: Session, now: datetime) -> Tuple[Dict[str, int], Mapping[date, int]]:
    """How often something failed (``site_errors``), by day and in the last 24 hours and 7 days.

    A row holds a day's failures of one kind at one place, and when the last of them was. So "24 hours" counts the whole
    of a row whose last one is that recent: of yesterday's rows that can be a few more than happened since this hour."""
    today = now.date()
    since = int((now - timedelta(days=1)).timestamp())
    recent = func.sum(case((SiteError.last_at >= since, SiteError.times), else_=0))
    by_day: Dict[date, int] = {}
    of_the_day = 0
    for day, times, lately in db.execute(
        select(SiteError.day, func.sum(SiteError.times), recent)
        .where(SiteError.day >= today - timedelta(days=failures.KEEP_DAYS - 1), SiteError.day <= today)
        .group_by(SiteError.day)
    ):
        by_day[day] = int(times)
        of_the_day += int(lately)
    week = sum(times for day, times in by_day.items() if day > today - timedelta(days=WEEK))
    return {"day": of_the_day, "week": week}, by_day


def _library(db: Session, holdings: Optional[Holdings]) -> Dict[str, Any]:
    """What the tables hold now. One query, whatever there is."""
    def count(model: Any, *where: Any) -> Any:
        return select(func.count()).select_from(model).where(*where).scalar_subquery()

    with_pipelines = get_settings().pipelines.enabled
    tables = [count(SavedConversation, SavedConversation.body.is_not(None))]  # a deleted one leaves a row without its words
    if with_pipelines:
        tables += [count(model) for model in (SavedPipeline, SavedTestSet, SavedTestRun)]
    numbers = db.execute(select(*tables)).one()
    return {
        "files": None if holdings is None else holdings.files,
        "passages": None if holdings is None else holdings.passages,
        "conversations": numbers[0],
        "pipelines": numbers[1] if with_pipelines else None,
        "test_sets": numbers[2] if with_pipelines else None,
        "test_runs": numbers[3] if with_pipelines else None,
    }


def _database_bytes(db: Session) -> Optional[int]:
    """The size of the database on Postgres. None elsewhere, or where the database will not say."""
    if db.get_bind().dialect.name != "postgresql":
        return None
    try:
        return db.scalar(select(func.pg_database_size(func.current_database())))
    except SQLAlchemyError:
        db.rollback()
        return None


# --------------------------------------------------------------------------- #
# The accounts
# --------------------------------------------------------------------------- #


def _lowered_by_python(value: Any) -> Any:
    return value.lower() if isinstance(value, str) else value


def _lowered(db: Session, column: Any) -> ColumnElement[str]:
    """``column`` in small letters, of every language: SQLite's own ``lower`` knows only A to Z."""
    if db.get_bind().dialect.name == "sqlite":
        connection: Any = db.connection().connection.dbapi_connection
        connection.create_function("rag_lower", 1, _lowered_by_python, deterministic=True)
        return func.rag_lower(column, type_=String)
    return func.lower(column)


def accounts(db: Session, *, offset: int, limit: int, sort: Sort, order: Order, q: str) -> Dict[str, Any]:
    """All of ``GET /admin/accounts`` but the request's id. ``q``: a part of a name or an address, in which no sign is a
    pattern. ``sort`` and ``order`` are from fixed lists: only the columns below ever go into the statement."""
    admins = set(admin_ids(db))
    where: List[ColumnElement[bool]] = []
    if q:
        needle = q.lower()
        where.append(or_(
            _lowered(db, User.name).contains(needle, autoescape=True),
            _lowered(db, User.email).contains(needle, autoescape=True),
        ))
        total, matching = db.execute(select(func.count(), _tally(where[0])).select_from(User)).one()
    else:
        total = matching = db.scalar(select(func.count()).select_from(User)) or 0

    off = UsageOff.user_id.is_not(None)

    def activity(column: Any) -> ColumnElement[Any]:
        """What an account with counting off is not to be put in order by."""
        return case((off, null()), else_=column)

    keys: Mapping[str, Any] = {
        "joined": User.created_at,
        "last_active": activity(UserStats.last_active_at),
        "name": _lowered(db, func.nullif(User.name, "")),
        "email": _lowered(db, User.email),
        "questions": activity(func.coalesce(UserStats.asks, 0)),
        "files": activity(func.coalesce(UserStats.documents_ingested, 0)),
    }
    key = keys[sort]
    rows = db.execute(
        select(
            User.id, User.name, User.email, User.created_at, User.provider, User.email_verified, UsageOff.user_id.label("off"),
            UserStats.last_active_at, UserStats.asks, UserStats.retrievals, UserStats.documents_ingested,
        )
        .outerjoin(UserStats, UserStats.user_id == User.id)
        .outerjoin(UsageOff, UsageOff.user_id == User.id)
        .where(*where)
        # Without a value it comes last, either way. The rest of the order makes the pages hold still.
        .order_by(case((key.is_(None), 1), else_=0), key.desc() if order == "desc" else key.asc(), User.created_at.desc(), User.id)
        .offset(offset).limit(limit)
    ).all()
    return {
        "as_of": iso(_now()),
        "total": total,
        "matching": int(matching),
        "offset": offset,
        "limit": limit,
        "accounts": [_account(row, admins) for row in rows],
    }


def _account(row: Any, admins: Collection[str]) -> Dict[str, Any]:
    counted = row.off is None
    return {
        "id": row.id,
        "name": row.name or "",
        "email": row.email,
        "joined": iso(row.created_at),
        "sign_in": _sign_in(row.provider),
        "confirmed": bool(row.email_verified),
        "is_admin": row.id in admins,
        "counted": counted,
        "last_active": iso(row.last_active_at) if counted else None,
        "questions": row.asks or 0 if counted else None,
        "searches": row.retrievals or 0 if counted else None,  # what the account's own Dashboard calls "Searches"
        "files": row.documents_ingested or 0 if counted else None,
    }
