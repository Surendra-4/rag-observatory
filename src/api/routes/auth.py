"""
Authentication API: email/password accounts and Google/GitHub OAuth.

The client stores the access token and sends it as ``Authorization: Bearer
<token>``. Signing out, signing out everywhere, changing the password and
deleting the account live in :mod:`src.api.routes.account`. Password reset is opaque: the request
endpoint behaves identically whether or not the email exists, and takes as long
either way. The email is sent after the response; where the host would stop
that work (``reset_mail_before_response``) it is sent first, and every request
is answered after the same fixed time.

Where a mail server is set up, signing up takes two steps: ``POST /signup``
sends a code to the address and ``POST /signup/confirm`` makes the account
(see :mod:`src.auth.signups`).
"""

from __future__ import annotations

import asyncio
import json
import secrets
import time
from typing import Annotated, Optional, Union
from urllib.parse import urlencode

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse, RedirectResponse
from sqlalchemy.orm import Session

from src import newsletter, where_offered
from src.api import ratelimit
from src.api.auth_schemas import (
    CodeSent,
    LoginRequest,
    MeResponse,
    MessageResponse,
    ProvidersAvailable,
    ResetConfirm,
    ResetRequest,
    SignupConfirm,
    SignupRequest,
    TokenResponse,
    UserStatsResponse,
)
from src.api.dependencies import (
    count_later,
    get_current_user,
    get_db_session,
    get_request_id,
    public_account,
    unauthorized,
)
from src.auth import oauth, service, signups
from src.auth.emails import (
    reset_links_reach_people,
    send_account_exists,
    send_password_reset,
    send_signup_code,
    send_welcome,
)
from src.auth.security import generate_state
from src.config import get_settings
from src.db.models import User
from src.logging_setup import get_logger
from src.usage import Count, counting

logger = get_logger(__name__)

router = APIRouter(tags=["auth"], prefix="/auth")

_OAUTH_STATE_COOKIE = "rag_oauth_state"
# Its name in the version before. A sign-in that was under way while the server was updated comes back with
# it. Nobody has one ten minutes after the update: from then on this, and what is done with it, can go.
_STATE_COOKIE_BEFORE = "vfr_oauth_state"

# Reset work that is sent before the response (see :func:`reset_request`). The
# loop keeps only a weak reference to a task, so these are held until done.
_resets: set[asyncio.Task] = set()
# The mail has to be with the mail server this long before the response goes.
_MAIL_MARGIN_SECONDS = 0.2
# How long someone signing up waits for the mail server to take their code.
SIGN_UP_MAIL_SECONDS = 20
# And how long whoever just got an account waits for it to take the mail that welcomes them.
WELCOME_MAIL_SECONDS = 5


def _token_response(user, request_id: str, count: Count) -> TokenResponse:
    """Sign ``user``, whose account is committed, in."""
    cfg = get_settings().auth
    count(user.id, "signed_in", kind="password")
    return TokenResponse(
        access_token=service.issue_token(user),
        expires_in=cfg.jwt_expiry_minutes * 60,
        user=public_account(user),
        request_id=request_id,
    )


def _welcome(request: Request, email: str) -> None:
    """Mail a new account, whose address is confirmed, once: before the answer,
    because some hosts stop a server's work once its response has gone. Whatever
    fails is logged and changes nothing."""
    if not get_settings().auth.smtp_host:
        return
    counted: list = []
    sent = False
    try:
        counted = ratelimit.enforce(request, "welcome_mails_today")
        sent = send_welcome(email, deadline=time.monotonic() + WELCOME_MAIL_SECONDS)
    except ratelimit.TooManyRequests:
        logger.warning(
            "No welcome mail was sent: this site has sent all it may for today (RAG_LIMITS__WELCOME_MAILS_PER_DAY)"
        )
    except Exception as exc:
        logger.error("Welcome mail could not be sent (%s)", type(exc).__name__)
    if not sent:
        ratelimit.give_back(counted)  # no mail went out


@router.get("/providers", response_model=ProvidersAvailable)
def providers(request_id: str = Depends(get_request_id)) -> ProvidersAvailable:
    cfg = get_settings().auth
    return ProvidersAvailable(
        password=True,
        google=bool(cfg.google_client_id and cfg.google_client_secret),
        github=bool(cfg.github_client_id and cfg.github_client_secret),
        auth_required=cfg.required,
        password_reset=reset_links_reach_people(),
        confirm_email=signups.code_needed(),
        usage_counted=counting(),
        pipelines=get_settings().pipelines.enabled or None,
        newsletter=newsletter.is_on(),
        request_id=request_id,
    )


# Neither step of signing up goes on where the chat model is not offered (src/where_offered.py): refused before anything
# is counted, written or mailed.
@router.post(
    "/signup", response_model=Union[TokenResponse, CodeSent], status_code=201,
    responses={202: {"model": CodeSent, "description": "A code was sent to the address: see /auth/signup/confirm"}},
    dependencies=[Depends(where_offered.accounts_here)],
)
def signup(
    req: SignupRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db_session),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> Union[TokenResponse, CodeSent]:
    """Make an account or, where addresses are confirmed, send the code that will."""
    ratelimit.enforce(request, "sign_up")
    if signups.code_needed():
        response.status_code = 202
        return _send_code(req, request, db, request_id)
    user = service.create_local_user(db, email=req.email, password=req.password, name=req.name)
    db.commit()
    db.refresh(user)
    return _token_response(user, request_id, count)


def _send_code(req: SignupRequest, request: Request, db: Session, request_id: str) -> CodeSent:
    """The answer, and the time it takes, are the same for an address that has an
    account: it gets a mail as well, which says so, and only its owner reads that."""
    email = service.check_new_account(email=req.email, password=req.password)
    # Only now, so that a sign-up refused for what was typed uses up no code.
    counted = ratelimit.enforce(request, "sign_up_code", address=email)
    try:
        counted += ratelimit.enforce(request, "sign_up_codes_today")
    except ratelimit.TooManyRequests:
        ratelimit.give_back(counted)  # no code goes out
        raise
    waiting = signups.begin(db, email=email, password=req.password, name=req.name)
    db.commit()
    # Before answering: some hosts stop a server's work once its response has gone,
    # and the person has to know if no code is coming.
    deadline = time.monotonic() + SIGN_UP_MAIL_SECONDS
    if service.get_user_by_email(db, email) is None:
        sent = send_signup_code(waiting.email, waiting.code, minutes=signups.CODE_MINUTES, deadline=deadline)
    else:
        sent = send_account_exists(waiting.email, deadline=deadline)
    if not sent:
        signups.drop(db, waiting.id)
        db.commit()
        ratelimit.give_back(counted)  # no code went out
        raise HTTPException(
            status_code=503,
            detail="The email with your code could not be sent. Check the address, or try again in a few minutes.",
        )
    return CodeSent(
        signup_id=waiting.id, email=waiting.email, expires_in=signups.CODE_MINUTES * 60, request_id=request_id,
    )


@router.post(
    "/signup/confirm", response_model=TokenResponse, status_code=201, dependencies=[Depends(where_offered.accounts_here)],
)
def confirm_signup(
    req: SignupConfirm,
    request: Request,
    db: Session = Depends(get_db_session),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> TokenResponse:
    """Make the account of a sign-up, given the code sent to its address."""
    ratelimit.enforce(request, "sign_up_confirm")
    user = signups.confirm(db, signup_id=req.signup_id, code=req.code)
    db.commit()
    db.refresh(user)
    _welcome(request, user.email)
    return _token_response(user, request_id, count)


@router.post("/login", response_model=TokenResponse)
def login(
    req: LoginRequest,
    request: Request,
    db: Session = Depends(get_db_session),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> TokenResponse:
    ratelimit.enforce(request, "sign_in", address=req.email)  # before bcrypt: refusing must stay cheap
    user = service.authenticate(db, email=req.email, password=req.password)
    service.record_event(db, user.id)  # touch last_active
    db.commit()
    return _token_response(user, request_id, count)


@router.get("/me", response_model=MeResponse)
def me(
    user=Depends(get_current_user),
    request_id: str = Depends(get_request_id),
) -> MeResponse:
    return MeResponse(user=public_account(user), request_id=request_id)


def _start_reset(request: Request, email: str, deadline: Optional[float] = None) -> None:
    """Look the account up, set a token and mail it, unless the site has sent
    all the reset mails it may for today.

    Runs for every request. Neither the lookup and write nor the mail server
    shows in how long the request took: this is done after the response, or
    alongside a wait of fixed length that ``deadline`` ends before (see
    :func:`reset_request`). Failures are logged by type only (their text could
    quote the message), and that the day's mails are used up without whose
    request it was. None of it ever reaches the caller, whom it would tell that
    the address has an account.
    """
    from src.db.session import session_scope

    counted: list = []
    sent = False
    try:
        with session_scope() as db:
            known = service.get_user_by_email(db, email) is not None
        if known:
            # Only here, so that made-up addresses use up nothing. And before the new token, which ends the link sent before.
            counted = ratelimit.enforce(request, "reset_mails_today")
        with session_scope() as db:
            pending = service.begin_password_reset(db, email)
        if pending is not None:
            sent = _mail_reset(*pending, deadline)
    except ratelimit.TooManyRequests:
        logger.warning(
            "No password-reset email was sent: this site has sent all it may for today (RAG_LIMITS__RESET_MAILS_PER_DAY)"
        )
    except Exception as exc:
        logger.error("Password reset could not be started (%s)", type(exc).__name__)
    if not sent:
        ratelimit.give_back(counted)  # no mail went out


def _mail_reset(email: str, token: str, deadline: Optional[float]) -> bool:
    """Whether the mail server took the mail. ``email`` is the stored address, not the caller's spelling of it."""
    try:
        if deadline is None:
            return send_password_reset(email, token)
        return send_password_reset(email, token, deadline=deadline)
    except Exception as exc:
        logger.error("Password-reset email could not be sent (%s)", type(exc).__name__)
        return False


@router.post("/reset/request", response_model=MessageResponse)
async def reset_request(
    req: ResetRequest,
    request: Request,
    background: BackgroundTasks,
    request_id: str = Depends(get_request_id),
) -> MessageResponse:
    # Counted per address typed, account or not, so a refusal reveals nothing either.
    await run_in_threadpool(ratelimit.enforce, request, "reset_request", address=req.email)
    cfg = get_settings().auth
    if cfg.reset_mail_before_response:
        # A host that stops work once the response has gone would never send the
        # mail, so it is sent while the request waits. The wait is the same
        # length whatever happens: an unknown address, a quick mail server and
        # one that never answers all take the floor. The mail has until just
        # before then; a server slower than that is given up on, and logged.
        floor = cfg.reset_floor_seconds
        work = asyncio.create_task(
            run_in_threadpool(_start_reset, request, req.email, time.monotonic() + floor - _MAIL_MARGIN_SECONDS)
        )
        _resets.add(work)
        work.add_done_callback(_resets.discard)
        await asyncio.sleep(floor)
        if not work.done():
            logger.error("A password reset was still going when its request was answered")
    else:
        background.add_task(_start_reset, request, req.email)
    # Same response either way: never reveal the link or whether the account exists.
    return MessageResponse(
        message="If an account exists for that email, a reset link has been sent.",
        request_id=request_id,
    )


@router.post("/reset/confirm", response_model=TokenResponse)
def reset_confirm(
    req: ResetConfirm,
    request: Request,
    db: Session = Depends(get_db_session),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> TokenResponse:
    ratelimit.enforce(request, "reset_confirm")
    user = service.complete_password_reset(db, token=req.token, new_password=req.password)
    db.commit()
    db.refresh(user)
    return _token_response(user, request_id, count)


def _attached(db: Session, user: User) -> User:
    """Re-load the detached instance ``get_current_user`` returns into ``db``."""
    attached = service.get_user(db, user.id)
    if attached is None:
        raise unauthorized()
    return attached


@router.get("/me/stats", response_model=UserStatsResponse)
def my_stats(
    user=Depends(get_current_user),
    db: Session = Depends(get_db_session),
    request_id: str = Depends(get_request_id),
) -> UserStatsResponse:
    u = _attached(db, user)
    stats = service.ensure_stats(db, u)
    db.commit()
    return UserStatsResponse(stats=stats.to_dict(), request_id=request_id)


@router.post("/me/stats/reset", response_model=UserStatsResponse)
def reset_my_stats(
    user=Depends(get_current_user),
    db: Session = Depends(get_db_session),
    request_id: str = Depends(get_request_id),
) -> UserStatsResponse:
    u = _attached(db, user)
    stats = service.reset_user_stats(db, u)
    db.commit()
    logger.info("User %s reset their dashboard stats", u.id)
    return UserStatsResponse(stats=stats.to_dict(), request_id=request_id)


# --------------------------------------------------------------------------- #
# OAuth (Google / GitHub) — authorization-code flow
# --------------------------------------------------------------------------- #


@router.get("/{provider}")
def oauth_start(
    provider: str,
    request: Request,
    tab: Annotated[Optional[str], Query(pattern=r"^[A-Za-z0-9_-]{16,64}$")] = None,
):
    """Redirect the browser to the provider's consent screen.

    A random ``state`` is set as a SameSite=Lax, HttpOnly cookie and echoed in
    the authorize URL; the callback verifies they match (CSRF protection) and
    clears the cookie whatever the outcome, so each state is good for one try.

    ``tab`` is a value the browser tab made up and keeps to itself. It waits in
    that cookie, the provider never sees it, and it comes back beside the token.
    The site's page takes a token only with the value of its own tab, since
    anyone can write a link to that page with a token of their own in it.
    """
    if not oauth.supported(provider):
        raise HTTPException(status_code=404, detail=f"Unknown provider: {provider}")
    if not oauth.is_configured(provider):
        raise HTTPException(status_code=503, detail=f"{provider} sign-in is not configured.")
    try:
        ratelimit.enforce(request, "oauth_start")
    except ratelimit.TooManyRequests:
        # The browser came to be sent on to the provider: send it back to the sign-in page, which says why.
        front = get_settings().auth.frontend_url.rstrip("/")
        return RedirectResponse(f"{front}/login?error=too_many_attempts", status_code=307)

    state = generate_state()  # has no full stop in it
    url = oauth.authorize_url(provider, state)
    resp = RedirectResponse(url, status_code=307)
    secure = get_settings().auth.public_base_url.startswith("https")
    resp.set_cookie(
        _OAUTH_STATE_COOKIE, f"{state}.{tab}" if tab else state, max_age=600, httponly=True,
        secure=secure, samesite="lax", path=f"/api/v1/auth/{provider}/callback",
    )
    return resp


@router.get("/{provider}/callback")
def oauth_callback(
    provider: str,
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    db: Session = Depends(get_db_session),
    count: Count = Depends(count_later),
):
    """Handle the provider redirect: verify state, exchange code, upsert the
    user, then bounce back to the frontend with a JWT in the URL fragment
    (fragments never reach servers, so the token stays out of access logs)."""
    cfg = get_settings().auth
    front = cfg.frontend_url.rstrip("/")
    # The path segment is caller-controlled: only a known name goes in the log
    # or in a cookie path (the state cookie only ever exists under one).
    known = oauth.supported(provider)
    label = provider if known else "unknown"

    def _done(url: str) -> Response:
        resp = RedirectResponse(url, status_code=307)
        return _forget_state(resp)

    def _forget_state(resp: Response) -> Response:
        if known:
            for cookie in {_OAUTH_STATE_COOKIE, *({_STATE_COOKIE_BEFORE} & request.cookies.keys())}:
                resp.delete_cookie(cookie, path=f"/api/v1/auth/{provider}/callback")
        return resp

    def _fail(reason: str, detail: str = "") -> Response:
        logger.warning("OAuth %s failed: %s%s", label, reason, f" ({detail})" if detail else "")
        return _done(f"{front}/login?error={reason}")

    if error:
        return _fail("access_denied")
    if not oauth.supported(provider) or not oauth.is_configured(provider):
        return _fail("provider_unavailable")
    before = _OAUTH_STATE_COOKIE not in request.cookies
    cookie_state, _, tab = request.cookies.get(_STATE_COOKIE_BEFORE if before else _OAUTH_STATE_COOKIE, "").partition(".")
    if not state or not cookie_state or not secrets.compare_digest(state.encode(), cookie_state.encode()):
        return _fail("state_mismatch")
    if not code:
        return _fail("missing_code")
    try:
        ratelimit.enforce(request, "oauth_callback")  # each try past here asks the provider for a token
    except ratelimit.TooManyRequests:
        return _fail("too_many_attempts")

    try:
        token = oauth.exchange_code(provider, code)
        info = oauth.fetch_user(provider, token)
        user, made = service.upsert_oauth_account(
            db, email=info.email, provider=provider, name=info.name, avatar_url=info.avatar_url
        )
    except (oauth.OAuthError, service.AuthError) as exc:
        # Both messages are built without exception text, so they are safe to log.
        return _fail("oauth_error", exc.message)
    except where_offered.NotOffered as exc:  # nobody has this address yet: no failure, and nothing to log
        return _done(f"{front}/login?error={exc.code}")
    service.record_event(db, user.id)
    db.commit()
    db.refresh(user)
    count(user.id, "signed_in", kind=provider)
    if made:  # not at a later sign-in, and not where an account that was there is linked
        _welcome(request, user.email)

    # Fragment carries the token to the SPA without hitting the server/logs.
    answer = {"access_token": service.issue_token(user)}
    if before:
        # That page gave its tab no value to know the answer by. The cookie shows that this browser asked, so
        # the tab gets one now, under the name that frontend/src/lib/auth/oauthTab.ts reads. A page has to put
        # it there, and only one of the site's own address can: this server's, where the two are the same.
        answer["tab"] = generate_state()
        put = f'sessionStorage.setItem("rag_oauth_tab", {json.dumps(answer["tab"])})'
        go = f"location.replace({json.dumps(f'{front}/auth/callback#{urlencode(answer)}')})"
        page = f"<!doctype html><title>Signing you in</title><script>try {{ {put} }} catch {{}} {go}</script>"
        return _forget_state(HTMLResponse(page, headers={"Cache-Control": "no-store"}))
    if tab:
        answer["tab"] = tab
    return _done(f"{front}/auth/callback#{urlencode(answer)}")
