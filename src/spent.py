"""
What the whole site has used up today: calls to the chat model, tokens, passages made.

One number for each day (UTC) and thing, over all accounts and all servers on one database, and nothing that says
whose it was. What one account may use of it in a day is counted like any other limit: ``ratelimit.take``.

Take before the work and not after it: two servers that both looked first would both go ahead. What was taken and
not used goes back with a negative number.
"""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any, Optional, cast

from sqlalchemy import CursorResult, select, update
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session

from src.db.models import Spent

#: What is counted. The first two share the calls of a day; the tokens are of all of them together.
CALLS_FOR_QUESTIONS, CALLS_FOR_MEASURING = "calls_for_questions", "calls_for_measuring"
TOKENS_READ, TOKENS_WRITTEN = "tokens_read", "tokens_written"
PASSAGES_MADE = "passages_made"


def _today() -> date:
    """Tests replace it."""
    return datetime.now(timezone.utc).date()


def take(db: Session, what: str, n: int, most: Optional[int] = None) -> bool:
    """Add ``n`` to today's number, unless that would make it more than ``most``: then nothing is added, and the answer is
    False. In the transaction of ``db``, which holds the number until it ends: keep it short, and do the work after it."""
    day = _today()
    if n > 0 and most is not None and n > most:
        return False
    insert: Any = postgresql.insert if db.get_bind().dialect.name == "postgresql" else sqlite.insert
    db.execute(insert(Spent).values(day=day, what=what, n=0).on_conflict_do_nothing())
    more = update(Spent).where(Spent.day == day, Spent.what == what)
    if n > 0 and most is not None:
        more = more.where(Spent.n + n <= most)
    added = db.execute(more.values(n=Spent.n + n), execution_options={"synchronize_session": False})
    return cast(CursorResult[Any], added).rowcount == 1


def of_today(db: Session, what: str) -> int:
    return db.scalar(select(Spent.n).where(Spent.day == _today(), Spent.what == what)) or 0
