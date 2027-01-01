"""
Rate limits, counted in the accounts database.

The hosted site runs as several short-lived instances at once, so a count kept
in memory would be one instance's and useless. Each limit is a fixed window:
one row per (rule, subject, window), whose count goes up by one per request, or
by more for a request that does the work of several.

A hit cannot be raced past the limit, on SQLite or on Postgres (READ
COMMITTED). The UPDATE that adds it holds the row until the transaction ends,
so a parallel request for the same row waits and then adds to the committed
count, and the SELECT after it reads this request's own number. The first hit
of a window inserts the row instead; when two first hits race, the loser's
INSERT fails inside a savepoint and it adds itself to the winner's row.

Who is counted, in stages, from what a caller can change least to what it can
change most:

0. the /48 an IPv6 caller is in (see :func:`caller_address`);
1. the caller's network address (an IPv4 address or IPv6 /64) or, for what people
   do once they are signed in (asking, searching, reading passages, adding files
   and so on), the account (its id). The admin's requests are counted there too,
   up to the limit, but never refused, except for tries at the account's password;
2. the caller together with the address it typed: what one caller may try with
   one address (sign-in, sign-up codes). A caller refused here adds nothing to
   that address's own count, so it cannot alone keep the owner out;
3. the address typed in a sign-in or reset request, whether or not it has an
   account, so that a refusal says nothing about that, or the one a sign-up code
   would go to;
4. the server as a whole, for the sign-up codes it sends in a day, for the
   reset mails, and for the mails that confirm a sign-up for new findings: its
   mail account has a limit of its own. Also for the admin's tests of a
   finding's mail to another address: a session of the admin's in other hands
   must not write to whom it likes.

All the rules of one request are counted in one transaction, a stage at a time.
A stage that refuses ends the counting, so whatever a refused caller sends next,
however many new addresses it types or /64s it uses, adds no rows to the table.
In that stage the request is taken off again, under each of its rules, so one
refused for the minute uses up nothing of the day. The stages before it keep
their count, except where the server has sent all its sign-up codes: that is
counted by itself, and the route gives back what the others counted.

The reset mails of the day are counted by themselves too, and only for an address
that has an account, since no other gets one. A refusal would tell that it has, so
whoever asks is never told: the route answers as ever, and the log says it.

What pages tell of how they are used is dropped without a word when it is too
much, so nothing is given back there, and nothing written for what is refused
(:func:`fits`). Of someone who is not signed in it is counted in the memory of
this process alone (:func:`fits_here`): a page they open is not to wake the
database, and nothing about them is to be written down. Each instance then
allows as much, and forgets it when it stops.

A row's key holds a keyed digest of who, never an email or network address. The
digest is another one for each rule and window, so that rows cannot be joined to
follow someone from one to the next.

Off unless sign-in is required (``settings.limits.enabled``): an open local
server has one trusted user.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import math
import threading
import time
from typing import TYPE_CHECKING, Any, Dict, List, NamedTuple, Optional, Sequence, Tuple, cast

from fastapi import Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import CursorResult, delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from src.api.dependencies import can_administer, get_request_id, require_user_if_enabled
from src.api.schemas import ErrorResponse
from src.auth.service import normalize_email
from src.config import Limit, Settings, get_settings
from src.db.models import RateLimit
from src.db.session import session_scope
from src.logging_setup import get_logger

if TYPE_CHECKING:
    from src.db.models import User

logger = get_logger(__name__)


class _Action(NamedTuple):
    refused: str  # what a refused person reads, before "Try again in ..."
    # Each rule (a field of LimitsSettings) and who it is counted per.
    rules: Tuple[Tuple[str, Tuple[str, ...]], ...]


_ACTIONS: Dict[str, _Action] = {
    "sign_in": _Action("Too many sign-in attempts.", (
        ("sign_in_per_block", ("block",)),
        ("sign_in_per_caller", ("caller",)),
        ("sign_in_per_address_and_caller", ("address", "caller")),
        ("sign_in_per_address", ("address",)),
    )),
    "sign_up": _Action("Too many sign-ups from this network.", (
        ("sign_up_per_block", ("block",)),
        ("sign_up_per_caller", ("caller",)),
    )),
    "sign_up_code": _Action("Too many sign-up codes were asked for.", (
        ("sign_up_codes_per_block_per_day", ("block",)),
        ("sign_up_codes_per_caller_per_day", ("caller",)),
        ("sign_up_code_per_address_and_caller", ("address", "caller")),
        ("sign_up_code_per_address", ("address",)),
    )),
    "sign_up_codes_today": _Action("This site has sent all the sign-up codes it can for today.", (
        ("sign_up_codes_per_day", ("server",)),
    )),
    "sign_up_confirm": _Action("Too many tries at a sign-up code.", (
        ("sign_up_confirm_per_block", ("block",)),
        ("sign_up_confirm_per_caller", ("caller",)),
    )),
    "reset_request": _Action("Too many password reset requests.", (
        ("reset_request_per_block", ("block",)),
        ("reset_request_per_caller", ("caller",)),
        ("reset_request_per_address", ("address",)),
    )),
    # Nobody is told: see ``_start_reset`` in src.api.routes.auth.
    "reset_mails_today": _Action("This site has sent all the reset mails it can for today.", (
        ("reset_mails_per_day", ("server",)),
    )),
    # Nobody is told: see ``_welcome`` in src.api.routes.auth.
    "welcome_mails_today": _Action("This site has sent all the welcome mails it can for today.", (
        ("welcome_mails_per_day", ("server",)),
    )),
    "reset_confirm": _Action("Too many password reset attempts.", (
        ("reset_confirm_per_block", ("block",)),
        ("reset_confirm_per_caller", ("caller",)),
    )),
    "oauth_start": _Action("Too many sign-in attempts.", (
        ("oauth_start_per_block", ("block",)),
        ("oauth_start_per_caller", ("caller",)),
    )),
    "oauth_callback": _Action("Too many sign-in attempts.", (
        ("oauth_callback_per_block", ("block",)),
        ("oauth_callback_per_caller", ("caller",)),
    )),
    "questions": _Action("Too many questions.", (("questions", ("account",)), ("questions_per_day", ("account",)))),
    "searches": _Action("Too many searches.", (("searches", ("account",)), ("searches_per_day", ("account",)))),
    "readings": _Action("Too many passages were asked for.", (
        ("readings", ("account",)),
        ("readings_per_day", ("account",)),
    )),
    "adding": _Action("Too many files added.", (("adding", ("account",)),)),
    "upload_parts": _Action("Too many uploads.", (("upload_parts", ("account",)),)),
    # Deleting all of one's files. The same count as adding: each changes the library of every server and takes its turn
    # with the files being added, and one that finds nothing to delete still looks through all that is stored.
    "wiping": _Action("Too many changes to your files.", (("adding", ("account",)),)),
    # Deleting them is not for the day: someone who has used that up can still be rid of them.
    "conversations_deleted": _Action("Too many changes to your conversations.", (("conversations", ("account",)),)),
    "conversations": _Action("Too many changes to your conversations.", (
        ("conversations", ("account",)),
        ("conversations_per_day", ("account",)),
    )),
    "previews": _Action("Too many previews.", (("previews", ("account",)), ("previews_per_day", ("account",)))),
    # What pages tell of how they are used. Nobody is told that it was too much: see src.api.routes.usage.
    "usage": _Action("Too much to count.", (("usage", ("account",)), ("usage_per_day", ("account",)))),
    # In memory only: see :func:`fits_here`.
    "usage_by_visitors": _Action("Too much to count.", (
        ("usage_by_visitors_per_block", ("block",)),
        ("usage_by_visitors_per_caller", ("caller",)),
        ("usage_by_visitors", ("server",)),
    )),
    # In memory only as well: a page that broke in somebody's browser (src/failures.py).
    "page_errors": _Action("Too many errors to count.", (
        ("page_errors_per_block", ("block",)),
        ("page_errors_per_caller", ("caller",)),
        ("page_errors", ("server",)),
    )),
    # Pipelines of one's own and test sets, and the slices of work behind them.
    "saving": _Action("Too many changes at once.", (("saving", ("account",)),)),
    "making": _Action("Too many passages were asked for.", (("making", ("account",)),)),
    "measuring": _Action("Too much was measured.", (("measuring", ("account",)),)),
    "password_change": _Action("Too many password change attempts.", (("password_change", ("account",)),)),
    # The same count: both are guesses at the account's current password.
    "account_deletion": _Action("Too many attempts to delete this account.", (("password_change", ("account",)),)),
    # New findings by mail: asking for them, and pressing the links in those mails.
    "newsletter_ask": _Action("Too many sign-ups for new findings.", (
        ("newsletter_ask_per_block", ("block",)),
        ("newsletter_ask_per_caller", ("caller",)),
        ("newsletter_ask_per_address", ("address",)),
    )),
    # The route answers this one with a code and words of its own: see src.api.routes.newsletter.
    "newsletter_ask_today": _Action("Too many sign-ups today.", (
        ("newsletter_confirm_mails_per_day", ("server",)),
    )),
    # A test of a finding's mail to another address than the admin's. Also answered in words of the route's own.
    "newsletter_test_elsewhere": _Action("Too many tests to other addresses today.", (
        ("newsletter_test_elsewhere_per_day", ("server",)),
    )),
    "newsletter_act": _Action("Too many presses on the links in these mails.", (
        ("newsletter_act_per_block", ("block",)),
        ("newsletter_act_per_caller", ("caller",)),
    )),
    # The mail service's notices (src/newsletter/events.py), counted before any of one is read.
    "newsletter_events": _Action("Too many notices.", (
        ("newsletter_events_per_block", ("block",)),
        ("newsletter_events_per_caller", ("caller",)),
    )),
}

# The stage each subject is counted in (see the module's docstring). A rule's
# stage is that of the subject in it a caller can change most freely; a rule for
# two together (an address and its caller) comes one stage before that.
_STAGE = {"block": 0, "caller": 1, "account": 1, "address": 3, "server": 4}


def _stage(who: Tuple[str, ...]) -> int:
    return max(_STAGE[kind] for kind in who) - (len(who) > 1)

# Windows that have ended are deleted this often, by whichever request comes
# along in each process: never on every request, and the table stays small.
SWEEP_EVERY_S = 10 * 60
_next_sweep = 0

# What :func:`fits_here` has counted: windows by key, with their count and end.
_here: Dict[str, Tuple[int, int]] = {}
_here_lock = threading.Lock()

_source_logged = False


class TooManyRequests(Exception):
    """Refused for coming too often; answered by :func:`refusal`."""

    def __init__(self, message: str, retry_after_s: int):
        super().__init__(message)
        self.message = message
        self.retry_after_s = retry_after_s


async def refusal(request: Request, exc: Exception) -> JSONResponse:
    """429 in the app's usual error shape, with the wait in Retry-After too."""
    assert isinstance(exc, TooManyRequests)
    body = ErrorResponse(
        code="too_many_requests",
        message=exc.message,
        details={"retry_after_s": exc.retry_after_s},
        request_id=get_request_id(request),
    )
    return JSONResponse(
        status_code=429, content=body.model_dump(mode="json"), headers={"Retry-After": str(exc.retry_after_s)},
    )


def _now() -> int:
    """Unix seconds. Tests replace it."""
    return int(time.time())


def _enabled(settings: Settings) -> bool:
    on = settings.limits.enabled
    return settings.auth.required if on is None else on


def caller_address(request: Request) -> str:
    """The caller's network address, as far as this server can trust it.

    Each of ``trusted_proxies`` proxies appends the address it saw to
    X-Forwarded-For, so the Nth from the right is the one the outermost trusted
    proxy saw; anything further left the caller could have written. With 0, or
    a header too short to hold that many, it is the connection's own address.
    """
    hops = get_settings().api.trusted_proxies
    address = request.client.host if request.client else ""
    source = "the connection (trusted_proxies=0)"
    if hops:
        forwarded = [part.strip() for line in request.headers.getlist("x-forwarded-for") for part in line.split(",")]
        if len(forwarded) >= hops:
            address, source = forwarded[-hops], f"X-Forwarded-For, {hops} from the right"
        else:
            source = f"the connection, as X-Forwarded-For was missing or short (trusted_proxies={hops})"
    _log_source_once(source, address)
    return _network(address)


def _network(address: str) -> str:
    """What a caller is counted as. IPv6 by /64, the block one subscriber is
    usually given: counting single addresses there would let one caller make
    up a new one for every request."""
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return address  # not an address (a test client, a proxy's placeholder): counted as written
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            return str(ip.ipv4_mapped)
        return str(ipaddress.IPv6Network((ip, 64), strict=False))
    return str(ip)


def _block(caller: str) -> Optional[str]:
    """The /48 an IPv6 caller is in, or None. Someone with a /48 has 65,536
    /64s, each counted as a caller of its own. An IPv4 caller is one address,
    and a block rule would only repeat its caller rule."""
    try:
        network = ipaddress.ip_network(caller)
    except ValueError:
        return None
    return str(network.supernet(new_prefix=48)) if network.version == 6 else None


def _log_source_once(source: str, address: str) -> None:
    """Say once per process where caller addresses come from and whether the
    first looked public: behind a proxy, a private one means the proxy setting
    is wrong. The address itself stays out of the log."""
    global _source_logged
    if _source_logged:
        return
    _source_logged = True
    try:
        kind = "public" if ipaddress.ip_address(address).is_global else "private"
    except ValueError:
        kind = "not like an IP address"
    logger.info("Rate limits take the caller's address from %s; the first one seen looked %s.", source, kind)


# What the key of the digests is made from. The release before this one had the other, and
# its windows, of a day at most, may still run when this one takes over: see _add.
_LABEL, _EARLIER_LABEL = b"rate limits", b"vectorflow rate limits"


def _digest(*parts: str, label: bytes = _LABEL) -> str:
    """Who is counted, as a keyed digest: without the key, a copy of the table
    cannot be checked against a list of email or network addresses."""
    secret = get_settings().auth.jwt_secret.encode("utf-8")
    key = hmac.new(secret, label, hashlib.sha256).digest()
    return hmac.new(key, "\n".join(parts).encode("utf-8"), hashlib.sha256).hexdigest()[:32]


def _in_words(seconds: int) -> str:
    """How long to wait, rounded up: "40 seconds", "12 minutes", "3 hours"."""
    if seconds < 60:
        n, unit = seconds, "second"
    elif seconds < 60 * 60:
        n, unit = math.ceil(seconds / 60), "minute"
    else:
        n, unit = math.ceil(seconds / (60 * 60)), "hour"
    return f"{n} {unit}" if n == 1 else f"{n} {unit}s"


class _Window(NamedTuple):
    """One rule's current window for one subject. Sorted by stage, then key."""

    stage: int
    key: str
    ends: int  # Unix seconds
    rule: str
    times: int
    counts_as: int
    earlier: str  # the key of the same window in the release before this one


def enforce(
    request: Request, action: str, *, account: Optional[str] = None, address: Optional[str] = None, counts_as: int = 1,
) -> List[_Window]:
    """Count one ``action``; raise :class:`TooManyRequests` if that is too many.

    ``account`` is the signed-in user's id and ``address`` the email address
    typed; the caller's network address is read from ``request``. A rule whose
    subject is not given is not counted, and nothing is when limits are off.
    A request that does the work of several ``counts_as`` that many.
    Talks to the database: call it from a sync route or through a threadpool.
    Returns what was counted, for :func:`give_back`.
    """
    now = _now()
    windows = _windows(request, action, now, account, address, counts_as)
    if not windows:
        return []
    try:
        refusing = _count(windows)
    except SQLAlchemyError as exc:
        # Let the request through. Without the database it will usually fail on
        # its own anyway, and refusing everything would add nothing.
        logger.error("Rate limits could not be counted (%s); the request was let through.", type(exc).__name__)
        return []
    _sweep_if_due(now)
    if refusing:
        wait = max(window.ends for window in refusing) - now  # until every rule that refuses allows it again
        logger.info("Refused %s: %s", action, ", ".join(window.rule for window in refusing))
        raise TooManyRequests(f"{_ACTIONS[action].refused} Try again in {_in_words(wait)}.", wait)
    return windows


def fits(db: Session, request: Request, action: str, *, account: str, counts_as: int) -> bool:
    """Count one ``action`` of an account in the transaction of ``db``, in which nothing
    has been written yet, or say that it is too much and leave nothing written."""
    windows = sorted(_windows(request, action, _now(), account, None, counts_as))
    if not windows:
        return True
    counts = _counts(db, windows)
    if any(counts.get(window.key, 0) + counts_as > window.times for window in windows):
        return False
    for window in windows:
        _add(db, window)
    counts = _counts(db, windows)  # with what others added in between
    if any(counts.get(window.key, 0) > window.times for window in windows):
        db.rollback()
        return False
    return True


def fits_here(request: Request, action: str, counts_as: int) -> bool:
    """Count one ``action`` in the memory of this process, or say that it is too much
    and keep nothing. The database is not asked, and never hears of it. What is kept
    cannot grow without end: only what fits is, and one of the rules is for everyone."""
    now = _now()
    windows = _windows(request, action, now, None, None, counts_as)
    with _here_lock:
        if any(window.key not in _here for window in windows):  # one begins, so others may have ended
            for key in [key for key, (_, ends) in _here.items() if ends <= now]:
                del _here[key]
        counts = {window: _here.get(window.key, (0, 0))[0] + counts_as for window in windows}
        if any(count > window.times for window, count in counts.items()):
            return False
        for window, count in counts.items():
            _here[window.key] = count, window.ends
    return True


def _windows(
    request: Request, action: str, now: int, account: Optional[str], address: Optional[str], counts_as: int,
) -> List[_Window]:
    """The windows ``action`` counts in now: none when limits are off."""
    settings = get_settings()
    if not _enabled(settings):
        return []
    spec = _ACTIONS[action]
    caller = caller_address(request) if any({"caller", "block"} & set(who) for _, who in spec.rules) else None
    subjects: Dict[str, Optional[str]] = {
        "account": account,
        "address": normalize_email(address) if address is not None else None,
        "caller": caller,
        "block": _block(caller) if caller is not None else None,
        "server": "server",
    }
    windows: List[_Window] = []
    for name, who in spec.rules:
        rule: Limit = getattr(settings.limits, name)
        values = [subjects[kind] for kind in who]
        if rule.times == 0 or None in values:
            continue
        start = now - now % rule.seconds
        key = f"{name}:{rule.seconds}:{start}"
        earlier = f"{key}:{_digest(*cast(List[str], values), label=_EARLIER_LABEL)}"
        key = f"{key}:{_digest(key, *cast(List[str], values))}"
        windows.append(_Window(_stage(who), key, start + rule.seconds, name, rule.times, counts_as, earlier))
    return windows


def give_back(counted: Sequence[_Window]) -> None:
    """Take a request off again in each window :func:`enforce` counted it in, when it
    then came to nothing through no doing of its caller: a code that could
    not be mailed uses up nobody's codes. Rows are taken in the order counting
    takes them. A window that has ended meanwhile has no row, or one nobody reads."""
    if not counted:
        return
    try:
        with session_scope() as db:
            _take_off(db, sorted(counted))
    except SQLAlchemyError as exc:
        logger.warning("A rate-limit count could not be given back (%s).", type(exc).__name__)


def _count(windows: Sequence[_Window]) -> List[_Window]:
    """Add the request to each window, stage by stage in one transaction, and return
    the windows that refuse: none if the request may go ahead.

    Rows are taken in (stage, key) order. A key's stage follows from its rule,
    which is in the key, so this is one order over all keys for every request:
    no two requests can each hold a row the other is waiting for. A stage that
    refuses is taken back and ends the writing. Later stages are only read, so
    that the wait given covers their rules that are already full.
    """
    ordered = sorted(windows)
    with session_scope() as db:
        for stage in sorted({window.stage for window in ordered}):
            here = [window for window in ordered if window.stage == stage]
            for window in here:
                _add(db, window)
            counts = _counts(db, here)
            refusing = [window for window in here if counts.get(window.key, 0) > window.times]
            if refusing:
                _take_off(db, here)
                later = [window for window in ordered if window.stage > stage]
                counts = _counts(db, later) if later else {}
                return refusing + [window for window in later if counts.get(window.key, 0) + window.counts_as > window.times]
    return []


def _counts(db: Session, windows: Sequence[_Window]) -> Dict[str, int]:
    rows = db.execute(select(RateLimit.key, RateLimit.count).where(RateLimit.key.in_([w.key for w in windows])))
    return {key: count for key, count in rows}


def _add(db: Session, window: _Window) -> None:
    """Add the request to ``window``; the first hit creates its row. That goes on from what the
    release before this one counted in the same window: else everyone who had used up their
    tries at a password, or their questions for the day, would have had them all again."""
    counted = func.coalesce(select(RateLimit.count).where(RateLimit.key == window.earlier).scalar_subquery(), 0)
    while not _increment(db, window):
        try:
            with db.begin_nested():  # a savepoint: on Postgres a failed INSERT would end the transaction
                db.execute(insert(RateLimit).values(key=window.key, count=counted + window.counts_as, expires_at=window.ends))
            return
        except IntegrityError:
            pass  # another request's first hit came in between: add to its row instead


def _increment(db: Session, window: _Window) -> bool:
    added = update(RateLimit).where(RateLimit.key == window.key).values(count=RateLimit.count + window.counts_as)
    result = db.execute(added, execution_options={"synchronize_session": False})
    return cast(CursorResult[Any], result).rowcount == 1


def _take_off(db: Session, windows: Sequence[_Window]) -> None:
    """Take the request off again in each of ``windows``."""
    for window in windows:
        less = update(RateLimit).where(RateLimit.key == window.key, RateLimit.count >= window.counts_as)
        db.execute(less.values(count=RateLimit.count - window.counts_as), execution_options={"synchronize_session": False})


def _sweep_if_due(now: int) -> None:
    """Delete the windows that have ended, at most every SWEEP_EVERY_S in each
    process. In a transaction of its own, after the counting has committed: it
    holds none of the counting's rows, and a failure here changes no answer."""
    global _next_sweep
    if now < _next_sweep:
        return
    _next_sweep = now + SWEEP_EVERY_S
    try:
        with session_scope() as db:
            db.execute(delete(RateLimit).where(RateLimit.expires_at <= now))
    except SQLAlchemyError as exc:
        logger.warning("Ended rate-limit windows could not be deleted (%s).", type(exc).__name__)


# --------------------------------------------------------------------------- #
# Router dependencies (see the router list in src.api.app)
# --------------------------------------------------------------------------- #


def _count_for(request: Request, action: str, user: "User", counts_as: int) -> None:
    try:
        enforce(request, action, account=user.id, counts_as=counts_as)
    except TooManyRequests:
        # Asked only now, so that a member's request costs one trip to the
        # database: the admin's requests are counted, but never refused.
        if not can_administer(user):
            raise


async def _for_account(request: Request, action: str, user: "Optional[User]", counts_as: int = 1) -> None:
    # Async, and off the threadpool, so that limits that are off cost nothing.
    if user is not None and _enabled(get_settings()):
        await run_in_threadpool(_count_for, request, action, user, counts_as)


async def questions(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    """Every question, streamed or not."""
    await _for_account(request, "questions", user)


async def searches(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    await _for_account(request, "searches", user)


async def readings(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    """The passages of a file, and the vectors of passages: up to 3 MB each time."""
    await _for_account(request, "readings", user)


async def previews(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    await _for_account(request, "previews", user)


async def count_searches(request: Request, user: "Optional[User]", counts_as: int) -> None:
    """For a request that does the work of several searches. Not a dependency
    itself: ``counts_as`` would be a parameter that its caller could set."""
    await _for_account(request, "searches", user, counts_as)


async def conversations(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    """Bringing them up to date (POST), or deleting them."""
    await _for_account(request, "conversations" if request.method == "POST" else "conversations_deleted", user)


async def adding(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    """Adding text or files, starting or finishing an upload (POST). The parts
    of an upload (PUT) have a limit of their own; cancelling is not limited."""
    action = {"POST": "adding", "PUT": "upload_parts"}.get(request.method)
    if action is not None:
        await _for_account(request, action, user)


async def wiping(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    """Deleting all of one's files. Deleting one is not limited: nobody can delete more than they have added."""
    await _for_account(request, "wiping", user)


async def saving(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    """Saving, changing or deleting a pipeline, a test set or a run. Reading them is not limited."""
    if request.method != "GET":
        await _for_account(request, "saving", user)


async def making(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    """One slice of making the passages of a set."""
    await _for_account(request, "making", user)


async def measuring(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    """One slice of a run, or suggesting test questions."""
    await _for_account(request, "measuring", user)


# --------------------------------------------------------------------------- #
# What one account, or everyone, may use up of something that runs out
# --------------------------------------------------------------------------- #


class Taken(NamedTuple):
    wait_s: int  # 0: it fits, and is counted. Else how many seconds until it does, and nothing is counted
    counted: List[_Window]  # for :func:`give_back`, when it was not used after all


def take(name: str, limit: Limit, *, account: Optional[str] = None, counts_as: int = 1) -> Taken:
    """Count something that is there only so often, such as passages made in a day or calls to the chat model in a
    minute: for one account or, without one, for everyone together. Take it before the work, not after.

    ``name`` is a word of the code, of at most 40 characters. Unlike the actions above this counts on every server, and
    of the admin too: whether there is such a limit, and whom it is for, is for the caller to know. Raises when the
    database is away.
    """
    now = _now()
    window = _window_of(name, limit, account, counts_as, now)
    if counts_as > limit.times or _count([window]):
        return Taken(window.ends - now, [])
    _sweep_if_due(now)
    return Taken(0, [window])


def taken(name: str, limit: Limit, *, account: Optional[str] = None) -> int:
    """How much of it is used up in the window that runs now."""
    window = _window_of(name, limit, account, 1, _now())
    with session_scope() as db:
        return _counts(db, [window]).get(window.key, 0)


def _window_of(name: str, limit: Limit, account: Optional[str], counts_as: int, now: int) -> _Window:
    start = now - now % limit.seconds
    who = ("account", account) if account is not None else ("server",)
    key = f"{name}:{limit.seconds}:{start}"
    return _Window(
        _STAGE[who[0]], f"{key}:{_digest(key, *who)}", start + limit.seconds, name, limit.times, counts_as, earlier="",
    )
