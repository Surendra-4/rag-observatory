"""What failed on the site; the rules are in :mod:`src.failures`.

* ``POST /page-errors``       a page that broke in somebody's browser says so
* ``GET  /dashboard/errors``  what failed in the last 30 days, for the admin

What fails on the server is kept by :class:`src.api.middleware.FailuresMiddleware` and by the
few places that answer a failure with a sentence.
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from src import failures
from src.api import ratelimit
from src.api.dependencies import get_db_session, require_admin_if_enabled

router = APIRouter(tags=["errors"])


class PageError(BaseModel):
    """Words from fixed lists and a commit. Whatever else a page sends is refused, and there is no field for a message."""

    model_config = ConfigDict(extra="forbid")

    page: Literal[failures.SITE_PAGES] = Field(description="Its pattern: /files/[id], never which file.")  # type: ignore[valid-type]
    kind: Literal[failures.PAGE_ERRORS] = Field(description="The kind of error, without its text.")  # type: ignore[valid-type]
    version: Optional[str] = Field(default=None, pattern="^[0-9a-f]{7,40}$", description="The commit the page was built from.")


class SiteErrorLine(BaseModel):
    """One kind of failure at one place in the code. From ``route`` to ``version`` it is as it was the last time."""

    kind: str = Field(description="The error's class, or the site's own word for it.")
    said: Optional[str] = Field(description="What that means, where it is known.")
    place: str = Field(description="The module and the line. Of a page: which one, and its kind of error.")
    times: int
    days: int = Field(description="On how many of the days.")
    first_at: int = Field(description="Unix seconds.")
    last_at: int = Field(description="Unix seconds.")
    route: str = Field(description="As the code names it, never the address that was asked for.")
    method: Optional[str]
    status: Optional[int] = Field(description="None where an answer had begun, a job ended, or a page broke.")
    request_id: Optional[str] = Field(description="The log has it too.")
    version: Optional[str] = Field(description="The commit that ran, or the app's version where the host names none.")


class SiteErrors(BaseModel):
    days: int = Field(description="How far back this goes, today included.")
    mails: bool = Field(description="Whether the first of a kind on a day is mailed to whoever runs the site.")
    errors: List[SiteErrorLine] = Field(description="The latest first.")


@router.post("/page-errors", status_code=204, response_class=Response)
def tell_page_error(error: PageError, request: Request) -> Response:
    """Take what a page says of the error that broke it. For everyone, and it does not look at who sends it. Answers 204
    also when it was too much and nothing was kept."""
    if ratelimit.fits_here(request, "page_errors", 1):
        failures.of_a_page(error.page, error.kind, error.version)
    return Response(status_code=204)


@router.get("/dashboard/errors", response_model=SiteErrors, dependencies=[Depends(require_admin_if_enabled)])
def read_errors(db: Session = Depends(get_db_session)) -> Dict[str, Any]:
    """What failed: how often, where and when last. Never what anybody typed, added or is."""
    return {"days": failures.KEEP_DAYS, "mails": failures.mails(), "errors": failures.kept(db)}
