"""
Keeping what fails on the site, and telling whoever runs it.

One row for a kind of failure at a place in the code on a day (``site_errors``): how often it
happened, when first and last and, of the last time, the route as the code names it, the answer's
status, the request's id, which the log has too, and the version of the code. Three things are kept:

* an answer with a status of 500 or above, and an error that nobody caught, also one that breaks off an
  answer that has begun or ends a job (:func:`answered`, :func:`unforeseen`);
* a call that the provider of the chat model did not answer, for a reason that is not the question's
  (:func:`of_the_chat_model`): the person reads why, and the answer's status is mostly 200;
* a page that broke in somebody's browser, as the page tells it (:func:`of_a_page`).

What a caller got wrong, 4xx, is nobody's failure and is not here.

**No row can hold what a person typed, added or is.** An error's text can quote any of it, so it is never
read: a row says the class of the error and where it was raised, and :data:`SAID` what that means where it is
known. An address goes in as its template, a page as its pattern, and a request's id only if it has the form
of those this server makes: whoever sends a request can name it.

**It costs nothing while nothing fails, and makes no failure worse.** Nothing here raises. A failure is
written down before its answer goes, since a host may stop a server's work after that, and the answer waits
:data:`WAIT_S` at most. If the database is what failed, the log says so once, what failed waits in memory, and
for :data:`PAUSE_S` no other answer waits for a try. What waits is written with the next failure after that, or
when the server stops; one that its host drops loses it.

With ``alerts.to`` set, the first failure of a kind on a day is also mailed (:func:`_tell`).

What is stored here is what the Privacy page says is stored. Change both together; ``tests/test_failures.py``
holds the columns and the rules.
"""

from __future__ import annotations

import os
import re
import time
import traceback
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import date, datetime, timedelta, timezone
from threading import Event, Lock, Thread
from typing import Any, Dict, Iterator, List, Mapping, NamedTuple, Optional, Tuple

from sqlalchemy import case, delete, select
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session
from starlette.requests import ClientDisconnect, Request

from src.config import Limit, get_settings
from src.db.models import SiteError
from src.db.session import session_scope
from src.logging_setup import get_logger
from src.providers.base import NoAnswerError, ProviderAuthError, ProviderError, ProviderUnavailableError, UnknownProviderError

logger = get_logger(__name__)

#: How long a row is kept, and how far back the admin sees.
KEEP_DAYS = 30
#: How long an answer waits for its failure to be written down.
WAIT_S = 2.0
#: How long a mail about it may take. Where work ends with the answer, that waits for this too, a few times a day.
MAIL_S = 5.0
#: How long after a try that failed nothing is tried again.
PAUSE_S = 60.0
#: How many different failures wait in memory at most.
MOST_WAITING = 100
DAY_S = 24 * 60 * 60

# --------------------------------------------------------------------------- #
# The words for what can fail
# --------------------------------------------------------------------------- #

PAGE_FAILED = "page_failed"
#: What a kind means, for the admin and in the mail. Of any other the mail says :data:`NOT_KNOWN`.
SAID: Mapping[str, str] = {
    "chat_model_unreachable": "The provider of the chat model could not be reached, or broke off an answer.",
    "chat_model_slow": "The provider of the chat model took too long to answer.",
    "chat_model_down": "The provider of the chat model answered with an error of its own.",
    "chat_model_limit": "The provider of the chat model turned a call away: the account that this server uses is at its limit for now.",
    "chat_model_account": "The provider of the chat model refused the key that this server has, or the account behind it, as one without credit.",
    "chat_model_unknown": "The provider of the chat model does not have the model that is set.",
    "chat_model_unreadable": "What the provider of the chat model sent could not be read. The address that is set for it may be wrong.",
    "provider_error": "The provider of the chat model did not take a request as this server sent it.",
    PAGE_FAILED: "A page of the site stopped working in a browser.",
    "OperationalError": "The database could not be reached, or gave up on what it was asked.",
    "ProgrammingError": "The database was asked for something it does not have, such as a table or a column of another version.",
    "MemoryError": "The server ran out of memory.",
    "SecretsUnreadable": "The saved keys of chat providers cannot be opened.",
    "SecretKeyMissing": "Something is to be kept encrypted, and this server has nothing to encrypt it with.",
    "library_unavailable": "The stored files could not be opened. The Files page tells the admin why.",
    "service_unavailable": "The server turned a request away, because something it needs was missing or busy.",
}
NOT_KNOWN = "Below is where in the code it was raised. The log has more of it, under the reference."

#: The pages of the site, as the site names them: what stands in brackets is not told. The last is for any that is not listed.
SITE_PAGES = (
    "/", "/about", "/account", "/admin", "/ask", "/auth/callback", "/build", "/dashboard", "/evaluate", "/files", "/files/[id]",
    "/findings", "/findings/[slug]", "/indexes", "/learn", "/learn/[slug]", "/learn/glossary", "/login", "/newsletter/confirm",
    "/newsletter/stop", "/p", "/privacy", "/reset", "/settings", "/signup", "/support", "/terms", "elsewhere",
)
#: What a page may say of its error. Any other is an "Error". The last is one that was made on the site's own server, which sends
#: a browser nothing of it.
PAGE_ERRORS = (
    "Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError", "ChunkLoadError", "NotFoundError", "InvalidStateError",
    "QuotaExceededError", "SecurityError", "OnTheServer",
)


def kind_of_chat_failure(exc: ProviderError) -> Optional[str]:
    """The word for it, or None if it is the question's: too long, declined, or refused as it stands."""
    if isinstance(exc, (NoAnswerError, UnknownProviderError)):
        return None
    status = exc.status_code
    if isinstance(exc, ProviderAuthError) or status == 402:
        return "chat_model_account"
    if status is not None:
        words = {404: "chat_model_unknown", 429: "chat_model_limit"}
        if status in words or status >= 500:
            return words.get(status, "chat_model_down")
        # Any other is about the question, unless its class says that the provider does not answer at all: at some an account
        # that may spend no more is a 400.
        return "chat_model_account" if isinstance(exc, ProviderUnavailableError) else None
    if isinstance(exc, ProviderUnavailableError):
        # Raised in place of what the library said, whose text names addresses. It is still there, by its class.
        return "chat_model_slow" if "Timeout" in type(exc.__context__).__name__ else "chat_model_unreachable"
    return "chat_model_unreadable"


# --------------------------------------------------------------------------- #
# What is kept of one
# --------------------------------------------------------------------------- #


class Failure(NamedTuple):
    day: date
    kind: str
    place: str
    route: str
    method: Optional[str]
    status: Optional[int]
    request_id: Optional[str]
    version: Optional[str]
    first_at: int
    last_at: int
    times: int = 1

    def and_then(self, later: "Failure") -> "Failure":
        """The two as one: how often is added up, and the rest is as it was the last time."""
        return later._replace(first_at=min(self.first_at, later.first_at), times=self.times + later.times)


def _now() -> datetime:
    """Tests replace it."""
    return datetime.now(timezone.utc)


# The request that is served, for what fails deep below its route.
_request: ContextVar[Optional[Mapping[str, Any]]] = ContextVar("the request that is served", default=None)

_A_NAME = re.compile(r"[A-Za-z_]\w{0,59}", re.ASCII)
_AN_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
_A_COMMIT = re.compile(r"[0-9a-f]{7,40}")
# A caller can send any other word in the place of these.
_METHODS = ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS")
# These stand between a route and the server, and pass on what comes through them.
_PASSING_ON = ("src.api.middleware",)


@contextmanager
def serving(scope: Mapping[str, Any]) -> Iterator[None]:
    """What fails in here fails for this request."""
    before = _request.set(scope)
    try:
        yield
    finally:
        _request.reset(before)


def note(request: Request, exc: Exception, kind: Optional[str] = None) -> None:
    """Remember which error a request is about to be answered for, with a status of 500 or above: :func:`answered` keeps it."""
    request.state.failure = exc, kind


def version() -> str:
    """Which version of the code this is: the commit it was built from, where the host says so. Elsewhere the version that
    the app gives itself."""
    return short_commit(os.environ.get("VERCEL_GIT_COMMIT_SHA")) or get_settings().app.version[:40]


def short_commit(said: Optional[str]) -> Optional[str]:
    """The first twelve letters of a commit, and None of anything else."""
    return said[:12] if said and _A_COMMIT.fullmatch(said) else None


def _name(exc: BaseException) -> str:
    name = type(exc).__name__
    return name if _A_NAME.fullmatch(name) else "Exception"


def _where(exc: BaseException) -> Optional[str]:
    """The module and the line it was raised at: the last of them that is the site's own, since a line inside a library says
    little. The modules' names and not their files: those say how the server is laid out."""
    own = last = None
    for frame, line in traceback.walk_tb(exc.__traceback__):
        module = str(frame.f_globals.get("__name__", ""))
        last = f"{module}:{line}"
        if module.startswith("src.") and module not in _PASSING_ON:
            own = last
    return own or last


def _made(kind: str, place: Optional[str], *, status: Optional[int] = None, route: Optional[str] = None) -> Failure:
    """What is kept of a failure, with what is known of the request that is served, if one is."""
    scope = _request.get()
    now, method, request_id = _now(), None, None
    if route is None and scope is not None:
        # Never the address itself, which can hold the name of a file or what somebody typed.
        route, method = getattr(scope.get("route"), "path", None), scope.get("method")
        request_id = str((scope.get("state") or {}).get("request_id", ""))
    route = route or "no route"
    at = int(now.timestamp())
    return Failure(
        now.date(), kind[:60], (place or route)[:160], route[:160], method if method in _METHODS else None, status,
        request_id if request_id and _AN_ID.fullmatch(request_id) else None, version(), at, at,
    )


def _is_new(exc: BaseException) -> bool:
    """Whether this very error has not been kept yet: one can come by twice, where it is raised and where it is answered."""
    if getattr(exc, "kept_as_failure", False):
        return False
    try:
        exc.kept_as_failure = True  # type: ignore[attr-defined]
    except AttributeError:  # a class that takes no more of them: counted twice at worst
        pass
    return True


def answered(scope: Mapping[str, Any], status: int) -> None:
    """A request got an answer with this status, of 500 or above. Never raises."""

    def of_the_answer() -> Optional[Failure]:
        # Taken out, as an error leads back to the request it is of: neither would be let go of soon.
        exc, kind = (scope.get("state") or {}).pop("failure", (None, None))
        if exc is None:
            return _made(f"http_{status}", None, status=status)
        return _made(kind or _name(exc), _where(exc), status=status) if _is_new(exc) else None

    _keep(of_the_answer)


def unforeseen(exc: BaseException, *, kind: Optional[str] = None, job: Optional[str] = None) -> None:
    """An error where no answer can have its status any more: it broke one off that had begun, or a ``job``, named by the
    code's word for it. It is kept under its class, or the site's own word for its ``kind``. Never raises."""

    def of_the_error() -> Optional[Failure]:
        if isinstance(exc, ClientDisconnect) or not _is_new(exc):  # the first: whoever asked has gone
            return None
        return _made(kind or _name(exc), _where(exc), route=None if job is None else f"job {job}")

    _keep(of_the_error)


def of_the_chat_model(exc: ProviderError) -> None:
    """The provider did not answer a call. Kept unless that was the question's doing. Never raises."""

    def of_the_call() -> Optional[Failure]:
        kind = kind_of_chat_failure(exc)
        return _made(kind, _where(exc)) if kind and _is_new(exc) else None

    _keep(of_the_call)


def of_a_page(page: str, error: str, built_from: Optional[str]) -> None:
    """A page broke in somebody's browser: which one, of :data:`SITE_PAGES`, the kind of error, of :data:`PAGE_ERRORS`, and the
    commit the page was built from. Nothing else is taken from what it sent. Never raises."""

    def of_the_page() -> Optional[Failure]:
        where, what = page if page in SITE_PAGES else SITE_PAGES[-1], error if error in PAGE_ERRORS else PAGE_ERRORS[0]
        return _made(PAGE_FAILED, f"{where} {what}", route=where)._replace(version=short_commit(built_from))

    _keep(of_the_page)


# --------------------------------------------------------------------------- #
# Writing it down
# --------------------------------------------------------------------------- #

_Key = Tuple[date, str, str]


class _Waiting:
    """What has failed and is not written down yet. Equal failures are one here as well."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._failures: Dict[_Key, Failure] = {}

    def add(self, *failures: Failure) -> None:
        with self._lock:
            for failure in failures:
                key = failure[:3]
                before = self._failures.get(key)
                if before is not None:
                    first, last = sorted((before, failure), key=lambda one: one.last_at)
                    self._failures[key] = first.and_then(last)
                elif len(self._failures) < MOST_WAITING:
                    self._failures[key] = failure

    def taken(self) -> List[Failure]:
        """What waits, and nothing waits any more. In one order, so that no two servers that write at once wait for each other."""
        with self._lock:
            failures, self._failures = self._failures, {}
        return [failures[key] for key in sorted(failures)]


_waiting = _Waiting()
_writing = Lock()
# After a try that failed: when the next may be (``time.monotonic``). None: the last one did not fail.
_not_before: Optional[float] = None


def _pausing() -> bool:
    return _not_before is not None and time.monotonic() < _not_before


def _keep(made: Any) -> None:
    """Write down what ``made`` gives, if it gives anything, and hold up whoever calls this for a moment at most."""
    try:
        failure = made()
        if failure is None:
            return
        _waiting.add(failure)
        if _pausing():
            return
        written = Event()
        # On a thread that ends with the process: it may go on after the answer has gone.
        work = Thread(target=_write_and_tell, args=(written,), daemon=True)
        work.start()
        if written.wait(WAIT_S) and get_settings().auth.reset_mail_before_response:
            work.join(MAIL_S + 1)  # over at once unless there is a mail to send, and that is given up on before this
    except Exception as exc:
        logger.warning("A failure could not be kept (%s)", type(exc).__name__)


def _write_and_tell(written: Event) -> None:
    try:
        new = write_out()
    finally:
        written.set()
    for failure in new:
        _tell(failure)


def write_out(stopping: bool = False) -> List[Failure]:
    """Write down what waits, and say what of it is the first of its kind at its place today. Whoever comes while another
    writes finds its own written with the next. A server that is ``stopping`` does not wait for the pause to end. Never raises."""
    global _not_before
    with _writing:
        if _pausing() and not stopping:
            return []
        failures = _waiting.taken()
        if not failures:
            return []
        try:
            with session_scope() as db:
                new = [failure for failure in failures if _add(db, failure)]
        except Exception as exc:
            _waiting.add(*failures)
            if _not_before is None:  # said once, and not again until one was written
                logger.error(
                    "What fails cannot be written down for the admin's Dashboard (%s). It waits in memory, and is tried again "
                    "with a later failure.", type(exc).__name__,
                )
            _not_before = time.monotonic() + PAUSE_S
            return []
        _not_before = None
        return new


def _add(db: Session, failure: Failure) -> bool:
    """Count it in its row, and say whether that is a new one."""
    insert: Any = postgresql.insert if db.get_bind().dialect.name == "postgresql" else sqlite.insert
    row = insert(SiteError).values(**failure._asdict())
    # One that waited for the database can come after a later one of another server.
    is_later = row.excluded.last_at >= SiteError.last_at
    latest = {
        name: case((is_later, getattr(row.excluded, name)), else_=getattr(SiteError, name))
        for name in ("last_at", "route", "method", "status", "request_id", "version")
    }
    first = case((row.excluded.first_at < SiteError.first_at, row.excluded.first_at), else_=SiteError.first_at)
    db.execute(row.on_conflict_do_update(
        index_elements=["day", "kind", "place"], set_={**latest, "first_at": first, "times": SiteError.times + row.excluded.times},
    ))
    # The row is held until this transaction ends, so this is what this server made of it.
    here = SiteError.day == failure.day, SiteError.kind == failure.kind, SiteError.place == failure.place
    return db.scalar(select(SiteError.times).where(*here)) == failure.times


def _first_kept() -> date:
    return _now().date() - timedelta(days=KEEP_DAYS - 1)


def forget_old(db: Session) -> None:
    """Delete what is older than :data:`KEEP_DAYS` days, today included."""
    db.execute(delete(SiteError).where(SiteError.day < _first_kept()))


def forget_old_now() -> None:
    """The same for a server that runs for long. Never raises."""
    try:
        with session_scope() as db:
            forget_old(db)
    except Exception as exc:
        logger.warning("Old failures could not be deleted (%s)", type(exc).__name__)


# --------------------------------------------------------------------------- #
# Telling whoever runs the site
# --------------------------------------------------------------------------- #


def mails() -> bool:
    """Whether a mail goes out about what fails."""
    settings = get_settings()
    return bool(settings.alerts.to and settings.alerts.mails_per_day and settings.auth.smtp_host)


def _tell(failure: Failure) -> None:
    """Mail the first failure of its kind today, unless the day's mails are used up. Both are counted in the database, so
    that one mail goes out however many servers see the same thing fail. While that is away none goes out. Never raises.

    By its kind and not by its place: a database that is away fails at every place that asks it something."""
    if not mails():
        return
    try:
        from src.api import ratelimit  # as late as this: what it imports imports this
        from src.auth import emails

        alerts = get_settings().alerts
        # Counted as if the kind were an account: its first is one of one.
        of_its_kind = ratelimit.take("failure_mail", Limit(1, DAY_S), account=failure.kind)
        if of_its_kind.wait_s or ratelimit.take("failure_mails", Limit(alerts.mails_per_day, DAY_S)).wait_s:
            return
        sent = emails.send_failure(
            alerts.to or "", said=SAID.get(failure.kind, NOT_KNOWN), facts=_facts(failure), mails_a_day=alerts.mails_per_day,
            deadline=time.monotonic() + MAIL_S,
        )
        if not sent:
            ratelimit.give_back(of_its_kind.counted)  # the day's count stays: a mail server that is away is not tried for ever
    except Exception as exc:
        logger.warning("Nobody could be told of a failure (%s)", type(exc).__name__)


def _facts(failure: Failure) -> Dict[str, str]:
    """What the Dashboard shows of it, in the words of the mail."""
    asked = f"{failure.method} {failure.route}" if failure.method else None
    facts = {
        "Kind": failure.kind,
        "Where": failure.place,
        "Asked for": f"{asked}, answered with {failure.status}" if asked and failure.status else asked,
        "In": None if asked or failure.kind == PAGE_FAILED else failure.route,  # a job; which page it was stands in its place
        "When": f"{datetime.fromtimestamp(failure.last_at, timezone.utc):%Y-%m-%d %H:%M} UTC",
        "Reference": failure.request_id,
        "Version": failure.version,
    }
    return {name: value for name, value in facts.items() if value}


# --------------------------------------------------------------------------- #
# What the admin reads
# --------------------------------------------------------------------------- #


def kept(db: Session) -> List[Dict[str, Any]]:
    """What failed in the last :data:`KEEP_DAYS` days, the latest first: a line for each kind at a place, with its days
    added up, and the rest as it was the last time."""
    lines: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for row in db.scalars(
        select(SiteError).where(SiteError.day >= _first_kept()).order_by(SiteError.last_at.desc(), SiteError.kind, SiteError.place)
    ):
        line = lines.setdefault((row.kind, row.place), {
            "kind": row.kind, "said": SAID.get(row.kind), "place": row.place, "route": row.route, "method": row.method,
            "status": row.status, "request_id": row.request_id, "version": row.version, "times": 0, "days": 0,
            "last_at": row.last_at,
        })
        line["times"] += row.times
        line["days"] += 1
        line["first_at"] = min(line.get("first_at", row.first_at), row.first_at)
    return list(lines.values())
