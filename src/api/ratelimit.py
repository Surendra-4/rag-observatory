"""
Rate limits, counted in the accounts database.

The hosted site runs as several short-lived instances at once, so a count kept
in memory would be one instance's and useless. Each limit is a fixed window:
one row per (rule, subject, window), whose count goes up by one per request.

A hit cannot be raced past the limit, on SQLite or on Postgres (READ
COMMITTED). The UPDATE that adds one holds the row until the transaction ends,
so a parallel request for the same row waits and then adds to the committed
count, and the SELECT after it reads this request's own number. The first hit
of a window inserts the row instead; when two first hits race, the loser's
INSERT fails inside a savepoint and it adds one to the winner's row.

Who is counted, in stages, from what a caller can change least to what it can
change most:

0. the /48 an IPv6 caller is in (see :func:`caller_address`);
1. the caller's network address (an IPv4 address or IPv6 /64), or the account
   (its id) for questions, searches and adding files; the admin's requests are
   counted too but never refused;
2. the caller together with the address it typed: what one caller may try with
   one address (sign-in, sign-up codes). A caller refused here adds nothing to
   that address's own count, so it cannot alone keep the owner out;
3. the address typed in a sign-in or reset request, whether or not it has an
   account, so that a refusal says nothing about that, or the one a sign-up code
   would go to;
4. the server as a whole, for the sign-up codes it sends in a day: its mail
   account has a limit of its own, and reset links go through it too.

All the rules of one request are counted in one transaction, a stage at a time.
A stage that refuses ends the counting, so whatever a refused caller sends next,
however many new addresses it types or /64s it uses, adds no rows to the table.

A row's key holds a keyed digest of who, never an email or network address.

Off unless sign-in is required (``settings.limits.enabled``): an open local
server has one trusted user.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import math
import time
from typing import TYPE_CHECKING, Any, Dict, List, NamedTuple, Optional, Sequence, Tuple, cast

from fastapi import Depends, Request
from fastapi.responses import JSONResponse
from sqlalchemy import CursorResult, delete, insert, select, update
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
    "adding": _Action("Too many files added.", (("adding", ("account",)),)),
    "upload_parts": _Action("Too many uploads.", (("upload_parts", ("account",)),)),
    "conversations": _Action("Too many changes to your conversations.", (("conversations", ("account",)),)),
    "password_change": _Action("Too many password change attempts.", (("password_change", ("account",)),)),
    # The same count: both are guesses at the account's current password.
    "account_deletion": _Action("Too many attempts to delete this account.", (("password_change", ("account",)),)),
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


def _digest(*parts: str) -> str:
    """Who is counted, as a keyed digest: without the key, a copy of the table
    cannot be checked against a list of email or network addresses."""
    secret = get_settings().auth.jwt_secret.encode("utf-8")
    key = hmac.new(secret, b"vectorflow rate limits", hashlib.sha256).digest()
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


def enforce(
    request: Request, action: str, *, account: Optional[str] = None, address: Optional[str] = None
) -> List[_Window]:
    """Count one ``action``; raise :class:`TooManyRequests` if that is too many.

    ``account`` is the signed-in user's id and ``address`` the email address
    typed; the caller's network address is read from ``request``. A rule whose
    subject is not given is not counted, and nothing is when limits are off.
    Talks to the database: call it from a sync route or through a threadpool.
    Returns what was counted, for :func:`give_back`.
    """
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
    now = _now()
    windows: List[_Window] = []
    for name, who in spec.rules:
        rule: Limit = getattr(settings.limits, name)
        values = [subjects[kind] for kind in who]
        if rule.times == 0 or None in values:
            continue
        start = now - now % rule.seconds
        key = f"{name}:{rule.seconds}:{start}:{_digest(*cast(List[str], values))}"
        windows.append(_Window(_stage(who), key, start + rule.seconds, name, rule.times))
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
        raise TooManyRequests(f"{spec.refused} Try again in {_in_words(wait)}.", wait)
    return windows


def give_back(counted: Sequence[_Window]) -> None:
    """Take one off again in each window :func:`enforce` counted, for a request
    that then came to nothing through no doing of its caller: a code that could
    not be mailed uses up nobody's codes. Rows are taken in the order counting
    takes them. A window that has ended meanwhile has no row, or one nobody reads."""
    if not counted:
        return
    try:
        with session_scope() as db:
            for window in sorted(counted):
                less = update(RateLimit).where(RateLimit.key == window.key, RateLimit.count > 0)
                db.execute(less.values(count=RateLimit.count - 1), execution_options={"synchronize_session": False})
    except SQLAlchemyError as exc:
        logger.warning("A rate-limit count could not be given back (%s).", type(exc).__name__)


def _count(windows: Sequence[_Window]) -> List[_Window]:
    """Add one to each window, stage by stage in one transaction, and return
    the windows that refuse: none if the request may go ahead.

    Rows are taken in (stage, key) order. A key's stage follows from its rule,
    which is in the key, so this is one order over all keys for every request:
    no two requests can each hold a row the other is waiting for. A stage that
    refuses ends the writing. Later stages are only read, so that the wait
    given covers their rules that are already full.
    """
    ordered = sorted(windows)
    with session_scope() as db:
        for stage in sorted({window.stage for window in ordered}):
            here = [window for window in ordered if window.stage == stage]
            for window in here:
                _add_one(db, window.key, window.ends)
            counts = _counts(db, here)
            refusing = [window for window in here if counts.get(window.key, 0) > window.times]
            if refusing:
                later = [window for window in ordered if window.stage > stage]
                counts = _counts(db, later) if later else {}
                return refusing + [window for window in later if counts.get(window.key, 0) >= window.times]
    return []


def _counts(db: Session, windows: Sequence[_Window]) -> Dict[str, int]:
    rows = db.execute(select(RateLimit.key, RateLimit.count).where(RateLimit.key.in_([w.key for w in windows])))
    return {key: count for key, count in rows}


def _add_one(db: Session, key: str, ends: int) -> None:
    """One more in ``key``'s window; the first hit creates its row."""
    while not _increment(db, key):
        try:
            with db.begin_nested():  # a savepoint: on Postgres a failed INSERT would end the transaction
                db.execute(insert(RateLimit).values(key=key, count=1, expires_at=ends))
            return
        except IntegrityError:
            pass  # another request's first hit came in between: add to its row instead


def _increment(db: Session, key: str) -> bool:
    added = update(RateLimit).where(RateLimit.key == key).values(count=RateLimit.count + 1)
    result = db.execute(added, execution_options={"synchronize_session": False})
    return cast(CursorResult[Any], result).rowcount == 1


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


def _count_for(request: Request, action: str, user: "User") -> None:
    try:
        enforce(request, action, account=user.id)
    except TooManyRequests:
        # Asked only now, so that a member's request costs one trip to the
        # database: the admin's requests are counted, but never refused.
        if not can_administer(user):
            raise


async def _for_account(request: Request, action: str, user: "Optional[User]") -> None:
    # Async, and off the threadpool, so that limits that are off cost nothing.
    if user is not None and _enabled(get_settings()):
        await run_in_threadpool(_count_for, request, action, user)


async def questions(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    """Every question, streamed or not."""
    await _for_account(request, "questions", user)


async def searches(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    await _for_account(request, "searches", user)


async def conversations(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    await _for_account(request, "conversations", user)


async def adding(request: Request, user: "Optional[User]" = Depends(require_user_if_enabled)) -> None:
    """Adding text or files, starting or finishing an upload (POST). The parts
    of an upload (PUT) have a limit of their own; cancelling is not limited."""
    action = {"POST": "adding", "PUT": "upload_parts"}.get(request.method)
    if action is not None:
        await _for_account(request, action, user)
