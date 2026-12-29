"""What the admin's page asks; what is shown of an account is in :mod:`src.admin_view`.

* ``GET /admin/overview``  numbers of accounts, and how the site is used, day by day
* ``GET /admin/accounts``  the accounts, one page of them at a time

Both are for the admin alone, signed in and with a confirmed address (``require_site_admin``, which ``src/api/app.py``
puts before them). Where nobody signs in they are not there.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Dict, List, Literal, Optional
from urllib.parse import unquote

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from src import admin_view, usage
from src.api.dependencies import get_db_session, get_pipeline, get_request_id

if TYPE_CHECKING:
    from src.rag_pipeline import Holdings

router = APIRouter(tags=["admin"])

#: The furthest a page of accounts can start: more than a database holds, and small enough for it.
MOST_SKIPPED = 1_000_000_000
#: The longest part of a name or an address that is looked for.
SEARCH_CHARS = 100
#: Where what is looked for travels, percent-encoded. Not in the address: a host notes the addresses that are asked in a log
#: of its own, and a part of somebody's name or address is not to be in it.
FIND_HEADER = "X-Find"
#: The longest that header can be: every character of the longest search as four bytes, each written as three signs.
FIND_HEADER_CHARS = SEARCH_CHARS * 12


class AdminNew(BaseModel):
    today: int
    week: int
    month: int


class AdminActive(BaseModel):
    now: int = Field(description="In the last 15 minutes.")
    today: int
    week: int
    month: int


class AdminSignIn(BaseModel):
    password: int
    google: int
    github: int


class AdminTotals(BaseModel):
    total: int
    new: AdminNew
    active: AdminActive = Field(description="Counted accounts but the admin's, by when each was last active.")
    counted: int
    not_counted: int
    confirmed: int
    by_sign_in: AdminSignIn
    with_files: Optional[int] = Field(description="Null where the stored library cannot be read.")
    who_asked: int


class AdminDay(BaseModel):
    day: str
    new_accounts: int
    active_accounts: int
    questions: int
    searches: int = Field(description="Those answered with passages alone.")
    files_added: int
    page_opens: int = Field(description="By accounts.")
    visitor_reads: int = Field(description="Public pages, by people who were not signed in.")
    chat_calls: Optional[int] = Field(description="Null where the server counts no calls.")
    chat_tokens: Optional[int]
    errors: Optional[int] = Field(description="Null for a day whose failures have been deleted.")


class AdminPage(BaseModel):
    page: str
    opens: int
    accounts: int


class AdminVisitorPage(BaseModel):
    page: str
    reads: int


class AdminFeature(BaseModel):
    name: str
    times: int
    accounts: int


class AdminLibrary(BaseModel):
    files: Optional[int]
    shared_files: Optional[int]
    passages: Optional[int]
    conversations: int
    pipelines: Optional[int] = Field(description="Null, as the two below, where the server has no pipelines.")
    test_sets: Optional[int]
    test_runs: Optional[int]


class AdminChatDay(BaseModel):
    calls: int
    tokens: int
    calls_allowed: Optional[int]
    tokens_allowed: Optional[int]


class AdminChatMonth(BaseModel):
    calls: int
    tokens: int


class AdminChat(BaseModel):
    today: AdminChatDay
    month: AdminChatMonth


class AdminErrors(BaseModel):
    day: int
    week: int


class AdminDatabase(BaseModel):
    bytes: Optional[int] = Field(description="Null where it is not Postgres.")


class AdminOverview(BaseModel):
    """Exact numbers. Days are in UTC."""

    request_id: str
    as_of: str
    days: int
    accounts: AdminTotals
    by_day: List[AdminDay] = Field(description="The oldest first, today last.")
    by_hour: List[int] = Field(description="Everything counted in the period, by the hour in UTC, 0 to 23.")
    pages: List[AdminPage]
    visitor_pages: List[AdminVisitorPage]
    features: List[AdminFeature]
    library: AdminLibrary
    chat: Optional[AdminChat] = Field(description="Null where the server counts no calls to the chat model.")
    errors: AdminErrors
    database: AdminDatabase


class AdminAccount(BaseModel):
    """The last four are null for an account that has counting off."""

    id: str
    name: str
    email: str
    joined: str
    sign_in: Literal["password", "google", "github"]
    confirmed: bool
    is_admin: bool
    counted: bool
    last_active: Optional[str]
    questions: Optional[int]
    searches: Optional[int]
    files: Optional[int]


class AdminAccountList(BaseModel):
    request_id: str
    as_of: str
    total: int
    matching: int
    offset: int
    limit: int
    accounts: List[AdminAccount]


def _holdings(request: Request) -> Optional["Holdings"]:
    """What the library holds, brought up to date as for any request, or None on a server that has none."""
    if getattr(request.app.state, "pipeline", None) is None:
        return None
    return get_pipeline(request).holdings()


@router.get("/admin/overview", response_model=AdminOverview)
def read_overview(
    request: Request,
    days: int = Query(default=30, description="The last 7, 30 or 90, today included."),
    db: Session = Depends(get_db_session),
    request_id: str = Depends(get_request_id),
) -> Dict[str, Any]:
    if days not in usage.PERIODS:
        raise HTTPException(status_code=422, detail="Choose 7, 30 or 90 days.")
    return {"request_id": request_id, **admin_view.overview(db, days, _holdings(request))}


@router.get("/admin/accounts", response_model=AdminAccountList)
def read_accounts(
    request: Request,
    offset: int = Query(default=0, ge=0, le=MOST_SKIPPED),
    limit: int = Query(default=50, ge=1, le=200),
    sort: admin_view.Sort = Query(default="last_active"),
    order: admin_view.Order = Query(default="desc"),
    find: str = Header(
        default="", alias=FIND_HEADER, max_length=FIND_HEADER_CHARS,
        description="A part of a name or an address, percent-encoded. No sign is a pattern.",
    ),
    db: Session = Depends(get_db_session),
    request_id: str = Depends(get_request_id),
) -> Dict[str, Any]:
    if "q" in request.query_params:  # so that no page is ever written that puts it there
        raise HTTPException(status_code=422, detail=f"Send what is looked for in the {FIND_HEADER} header, not in the address.")
    q = unquote(find)
    if len(q) > SEARCH_CHARS:
        raise HTTPException(status_code=422, detail=f"Look for {SEARCH_CHARS} characters at most.")
    if "\x00" in q:  # no name or address has it, and Postgres takes no text that does
        raise HTTPException(status_code=422, detail="That search has a character that no name or address has.")
    return {"request_id": request_id, **admin_view.accounts(db, offset=offset, limit=limit, sort=sort, order=order, q=q)}
