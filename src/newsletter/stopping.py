"""
Taking a sign-up off the list.

One that had been confirmed leaves a record that it was asked for and when it stopped, with the address only as a keyed
hash; one that never was is just deleted. Either way what was still to be sent to it goes too, in the same transaction.

Apart from ``subscribers``, which uses :mod:`src.auth.service`: that one deletes an account's sign-up with the account.
"""

from __future__ import annotations

import hashlib
import hmac
from datetime import timedelta
from typing import Any

from sqlalchemy import delete
from sqlalchemy.orm import Session

from src import newsletter
from src.config import get_settings
from src.db.models import NewsletterDelivery, NewsletterProof, NewsletterSubscriber

#: How a sign-up was stopped, as its record says. The last three are for a notice from the mail service (``events``).
LINK, ONE_CLICK, ACCOUNT, DELETED = "link", "one-click", "account", "deleted"
BOUNCED, COMPLAINT, SUPPRESSED = "bounced", "complaint", "suppressed"


def address_hash(address: str) -> str:
    """What a record holds instead of the address. Keyed, so that a copy of the table cannot be held against a list of
    addresses without the server's signing key."""
    key = get_settings().auth.jwt_secret.encode("utf-8")
    return hmac.new(key, b"newsletter proof\n" + address.encode("utf-8"), hashlib.sha256).hexdigest()


def stop_address(db: Session, address: str, by: str, *, own_only: bool = False) -> None:
    """Stop the sign-up of ``address`` (in its stored form). None there is no matter.

    ``own_only``: only one that an account's switch made, for an account whose address was never confirmed.
    """
    own = (NewsletterSubscriber.source == newsletter.ACCOUNT,) if own_only else ()
    stop(db, by, NewsletterSubscriber.email == address, *own)


def stop(db: Session, by: str, *which: Any) -> None:
    """Stop the sign-ups that ``which`` picks out. The delete says what it took, so two requests at once leave one record."""
    subscriber = NewsletterSubscriber
    taken = db.execute(
        delete(subscriber).where(*which).returning(
            subscriber.id, subscriber.email, subscriber.state, subscriber.source, subscriber.wording,
            subscriber.asked_at, subscriber.confirmed_at,
        ),
        execution_options={"synchronize_session": False},
    ).all()
    for row in taken:
        db.execute(
            delete(NewsletterDelivery).where(NewsletterDelivery.subscriber_id == row.id),
            execution_options={"synchronize_session": False},
        )
        if row.state != newsletter.CONFIRMED:
            continue
        stopped = newsletter.now()
        db.add(NewsletterProof(
            address_hash=address_hash(row.email), source=row.source, wording=row.wording, asked_at=row.asked_at,
            confirmed_at=row.confirmed_at, stopped_at=stopped, stopped_by=by,
            delete_after=stopped + timedelta(days=get_settings().newsletter.proof_days),
        ))
