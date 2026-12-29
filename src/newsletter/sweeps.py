"""
Deleting what is old: sign-ups that were never confirmed, and the records of stopped ones that are past their time.

A server does it as it starts, when one of the routes is asked and no sweep was done in the last hour, and every day
while it runs for long (``src/api/app.py``).
"""

from __future__ import annotations

import time
from datetime import timedelta

from sqlalchemy import delete
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from src import newsletter
from src.config import get_settings
from src.db.models import NewsletterProof, NewsletterSubscriber
from src.db.session import session_scope
from src.logging_setup import get_logger

logger = get_logger(__name__)

SWEEP_EVERY_S = 60 * 60
_next = 0.0  # by time.monotonic


def forget_old(db: Session) -> None:
    """Delete the sign-ups never confirmed in ``newsletter.unconfirmed_days``, and the records past their time."""
    now = newsletter.now()
    too_old = now - timedelta(days=get_settings().newsletter.unconfirmed_days)
    db.execute(
        delete(NewsletterSubscriber)
        .where(NewsletterSubscriber.state == newsletter.PENDING, NewsletterSubscriber.asked_at < too_old),
        execution_options={"synchronize_session": False},
    )
    past = delete(NewsletterProof).where(NewsletterProof.delete_after <= now)
    db.execute(past, execution_options={"synchronize_session": False})


def run_now() -> None:
    """Never raises: a sweep that fails is done again later."""
    try:
        with session_scope() as db:
            forget_old(db)
    except SQLAlchemyError as exc:
        logger.warning("Old sign-ups for new findings could not be deleted (%s).", type(exc).__name__)


def run_if_due() -> None:
    """At most once an hour in each running server."""
    global _next
    if time.monotonic() < _next:
        return
    _next = time.monotonic() + SWEEP_EVERY_S
    run_now()
