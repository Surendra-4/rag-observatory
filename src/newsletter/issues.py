"""
The issues: a mail about one finding, kept as it was first sent, and one delivery of it for each subscriber.

Sending goes in batches, which the admin's page asks for one after another. A batch takes its mails from the day's
(``newsletter.mails_a_day``), claims its deliveries and **commits before it sends**, so that no two requests send one
twice. A server that stops in between leaves them "claimed": nobody knows whether they went, and they are sent again
only on the admin's word.

Nothing here logs an address or a link: the mail code logs that a mail of a kind was sent or failed.
"""

from __future__ import annotations

import time
import uuid
from datetime import timedelta
from typing import Any, Dict, List, Optional, Tuple, cast

from sqlalchemy import CursorResult, delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from src import newsletter
from src.api import ratelimit
from src.auth import emails
from src.config import Limit, get_settings
from src.db.models import NewsletterDelivery, NewsletterIssue, NewsletterSubscriber
from src.db.session import session_scope
from src.logging_setup import get_logger
from src.mailing import Mail, mails
from src.newsletter import findings, links, subscribers
from src.refused import Refused

logger = get_logger(__name__)

WAITING, CLAIMED, SENT, FAILED = "waiting", "claimed", "sent", "failed"
#: The name under which the day's issue mails are counted (src/api/ratelimit.py).
DAY_COUNT = "newsletter_mails"
#: How long the mail server has for a batch, and the shortest rest of it in which another mail is begun: one cut off in
#: the middle would read as a failure of that mail, which the mail server may have taken.
BATCH_SECONDS, SPARE_SECONDS = 20.0, 3.0
#: After so many mails in a row that were not taken, a batch stops: the mail server takes nothing just now. One alone
#: may be an address that it refuses, and the others go on.
FAILURES_IN_A_ROW = 2
#: After this a delivery that is still "claimed" is taken to be lost, and may be put back.
CLAIM_AGE = timedelta(minutes=15)
NOT_STARTED = "This finding has not been sent yet. Press Send first."
NOBODY = "Nobody has confirmed yet, so there is nobody to send it to."
DAY_USED_UP = "The issue mails of today are used up. Try again tomorrow."
NOT_TAKEN = "The mail server did not take the mail. Try again in a few minutes."
NO_FINDING = "There is no such finding."


def _day() -> Limit:
    return Limit(get_settings().newsletter.mails_a_day, 24 * 60 * 60)


def sent_today() -> int:
    """How many of the day's issue mails are used up, the ones to try an issue included."""
    return ratelimit.taken(DAY_COUNT, _day())


# --------------------------------------------------------------------------- #
# What the admin sees
# --------------------------------------------------------------------------- #


def overview() -> Dict[str, Any]:
    """Numbers, and a line for each finding, the newest first. No address is in it."""
    with session_scope() as db:
        people = subscribers.numbers(db)
        stored = {issue.slug: issue for issue in db.scalars(select(NewsletterIssue))}
        counts = _counts(db)
        lines = [_line(finding.slug, finding, stored.get(finding.slug), counts) for finding in findings.load()]
    return {
        "as_of": newsletter.now().isoformat(),
        "people": people,
        "today": {"sent": sent_today(), "allowed": _day().times},
        "issues": lines,
    }


def line(slug: str) -> Dict[str, Any]:
    """The line of one finding, as :func:`overview` gives it."""
    with session_scope() as db:
        return _line(slug, findings.get(slug), db.get(NewsletterIssue, slug), _counts(db, slug))


def _counts(db: Session, slug: Optional[str] = None) -> Dict[Tuple[str, str], int]:
    """Deliveries by issue and state."""
    delivery = NewsletterDelivery
    query = select(delivery.slug, delivery.state, func.count()).group_by(delivery.slug, delivery.state)
    if slug is not None:
        query = query.where(delivery.slug == slug)
    return {(one, state): count for one, state, count in db.execute(query)}


def _line(
    slug: str, finding: Optional[findings.Finding], issue: Optional[NewsletterIssue], counts: Dict[Tuple[str, str], int],
) -> Dict[str, Any]:
    waiting = counts.get((slug, WAITING), 0)
    return {
        "slug": slug,
        "title": finding.title if finding else issue.title if issue else "",
        "date": finding.date if finding else "",
        "state": "not_sent" if issue is None else "sending" if waiting else "sent",
        "total": issue.total if issue else 0,
        "waiting": waiting,
        "sent": issue.sent if issue else 0,
        "failed": issue.failed if issue else 0,
        "not_known": counts.get((slug, CLAIMED), 0),
        "started_at": newsletter.as_utc(issue.started_at).isoformat() if issue else None,
    }


def is_known(slug: str) -> bool:
    """Whether there is such a finding, or an issue of one that was there."""
    if findings.get(slug) is not None:
        return True
    with session_scope() as db:
        return db.scalar(select(NewsletterIssue.slug).where(NewsletterIssue.slug == slug)) is not None


# --------------------------------------------------------------------------- #
# The mail
# --------------------------------------------------------------------------- #


def _composed(finding: findings.Finding) -> Mail:
    return mails.newsletter_issue(finding.as_written, links.finding_page(finding.slug))


def _stored(issue: NewsletterIssue) -> Mail:
    return Mail(subject=issue.subject, preheader="", text=issue.text, html=issue.html)  # what shows first is in the HTML


def _filled(mail: Mail, token: str) -> Mail:
    """With the links of one subscriber."""
    page, post = links.stop_page(token), links.stop_post(token)

    def filled(text: str) -> str:
        return text.replace("%%STOP_PAGE%%", page).replace("%%STOP_POST%%", post)

    return mail._replace(text=filled(mail.text), html=filled(mail.html))


def _headers(slug: str, token: str, delivery: str) -> Dict[str, str]:
    """What lets a mail program offer to unsubscribe with one press (RFC 2369 and 8058), and, where the mail service
    takes one, a name under which it refuses a second copy."""
    headers = {"List-Unsubscribe": f"<{links.stop_post(token)}>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"}
    name = get_settings().newsletter.idempotency_header
    if name:
        headers[name] = f"newsletter/{slug}/{delivery}"
    return headers


def try_out(slug: str, to: str) -> None:
    """Send the issue to ``to`` as a subscriber would get it, counted against the day. Its links to stop belong to
    nobody, so pressing them changes nothing."""
    with session_scope() as db:
        issue = db.get(NewsletterIssue, slug)
    finding = findings.get(slug)
    mail = _stored(issue) if issue is not None else _composed(finding) if finding is not None else None
    if mail is None:
        raise Refused(NO_FINDING, code="not_found", status=404)
    taken = ratelimit.take(DAY_COUNT, _day())
    if taken.wait_s:
        raise Refused(DAY_USED_UP, code="day_used_up", status=429, details={"retry_after_s": taken.wait_s})
    sent = False
    try:
        token = subscribers.new_token()
        with emails.many(deadline_seconds=BATCH_SECONDS, sender=emails.findings_sender()) as post:
            headers = _headers(slug, token, f"test-{uuid.uuid4()}")
            sent = post(to, _filled(mail, token), headers=headers, what="A test of an issue")
    except emails.NoMailServer:
        pass
    finally:
        if not sent:
            ratelimit.give_back(taken.counted)  # no mail went, whatever stood in its way
    if not sent:
        raise Refused(NOT_TAKEN, code="mail_server", status=503)


# --------------------------------------------------------------------------- #
# Sending
# --------------------------------------------------------------------------- #


def start(finding: findings.Finding) -> None:
    """Keep the issue as it will be sent and make one waiting delivery for each subscriber. A second time changes nothing.
    With no subscriber nothing is kept: an issue that is kept is never made anew, so it could be sent to nobody later."""
    mail = _composed(finding)
    try:
        with session_scope() as db:
            if db.get(NewsletterIssue, finding.slug) is not None:
                return
            issue = NewsletterIssue(
                slug=finding.slug, title=finding.title[:300], subject=mail.subject[:300], text=mail.text, html=mail.html,
                started_at=newsletter.now(), total=0, sent=0, failed=0,
            )
            db.add(issue)
            db.flush()  # a second request at the same moment fails here, on the key
            confirmed = db.scalars(
                select(NewsletterSubscriber.id).where(NewsletterSubscriber.state == newsletter.CONFIRMED)
            ).all()
            if not confirmed:
                raise Refused(NOBODY, code="nobody", status=409)  # taken back with the transaction
            at = newsletter.now()
            db.execute(insert(NewsletterDelivery), [
                {"slug": finding.slug, "subscriber_id": one, "state": WAITING, "at": at} for one in confirmed
            ])
            issue.total = len(confirmed)
    except IntegrityError:
        pass  # that request made it


def send_batch(slug: str) -> Tuple[bool, bool]:
    """Send one batch of what is waiting. Returns whether nothing waits any more, and whether the day's mails are used up."""
    with session_scope() as db:
        issue = db.get(NewsletterIssue, slug)
        if issue is None:
            raise Refused(NOT_STARTED, code="not_started", status=409)
        waiting = db.scalar(_how_many_wait(slug)) or 0
    wanted = min(get_settings().newsletter.batch, waiting)
    if wanted:
        n, counted = _take(wanted)
        if n:
            claimed = _claim(slug, n)
            _give_back(counted, n - len(claimed))
            if claimed:  # another request may have taken them all
                _send(issue, claimed, counted)
    with session_scope() as db:
        left = db.scalar(_how_many_wait(slug)) or 0
    return not left, sent_today() >= _day().times


def _how_many_wait(slug: str) -> Any:
    delivery = NewsletterDelivery
    return select(func.count()).select_from(delivery).where(delivery.slug == slug, delivery.state == WAITING)


def _take(n: int) -> Tuple[int, List[Any]]:
    """Up to ``n`` of the day's issue mails, and what counted them, to give back those that are not used."""
    day = _day()
    while n > 0:
        taken = ratelimit.take(DAY_COUNT, day, counts_as=n)
        if not taken.wait_s:
            return n, taken.counted
        n = min(n - 1, day.times - sent_today())
    return 0, []


def _give_back(counted: List[Any], n: int) -> None:
    if n:
        ratelimit.give_back([window._replace(counts_as=n) for window in counted])


def _waiting(db: Session, slug: str, n: int) -> List[str]:
    delivery = NewsletterDelivery
    query = select(delivery.subscriber_id).where(delivery.slug == slug, delivery.state == WAITING)
    return list(db.scalars(query.order_by(delivery.subscriber_id).limit(n)))


def _claim(slug: str, n: int) -> List[str]:
    """Up to ``n`` waiting deliveries, now this request's to send. Committed when this returns."""
    delivery, claimed = NewsletterDelivery, []
    with session_scope() as db:
        at = newsletter.now()
        for one in _waiting(db, slug, n):
            # Of two requests that picked the same, the one that waits for the other's row finds it taken.
            taken = db.execute(
                update(delivery).where(delivery.slug == slug, delivery.subscriber_id == one, delivery.state == WAITING)
                .values(state=CLAIMED, at=at),
                execution_options={"synchronize_session": False},
            )
            if cast(CursorResult[Any], taken).rowcount == 1:
                claimed.append(one)
    return claimed


def _send(issue: NewsletterIssue, claimed: List[str], counted: List[Any]) -> None:
    """Send the claimed deliveries over one connection to the mail server, and write down each as it goes. What was not
    tried waits again, and the day gets it back."""
    untried, failed_in_a_row = list(claimed), 0
    started = time.monotonic()
    mail = _stored(issue)
    try:
        with emails.many(deadline_seconds=BATCH_SECONDS, sender=emails.findings_sender()) as post:
            for one in claimed:
                if time.monotonic() - started > BATCH_SECONDS - SPARE_SECONDS:
                    break
                subscriber = _still_wants(issue.slug, one)
                if subscriber is None:  # stopped since it was claimed: nothing to send
                    untried.remove(one)
                    _give_back(counted, 1)
                    continue
                to, token = subscriber
                filled, headers = _filled(mail, token), _headers(issue.slug, token, one)
                untried.remove(one)  # from here on it may go out
                sent = post(to, filled, headers=headers, what="An issue")
                _mark(issue.slug, one, sent)
                failed_in_a_row = 0 if sent else failed_in_a_row + 1
                if failed_in_a_row == FAILURES_IN_A_ROW:
                    break  # the rest waits
    except emails.NoMailServer:
        raise Refused(NOT_TAKEN, code="mail_server", status=503) from None
    finally:
        _release(issue.slug, untried, counted)


def _still_wants(slug: str, subscriber_id: str) -> Optional[Tuple[str, str]]:
    """The address and the stop token of a subscriber, as they are now. One who stopped loses the delivery."""
    subscriber, delivery = NewsletterSubscriber, NewsletterDelivery
    with session_scope() as db:
        row = db.execute(
            select(subscriber.email, subscriber.stop_token)
            .where(subscriber.id == subscriber_id, subscriber.state == newsletter.CONFIRMED)
        ).one_or_none()
        if row is None:
            db.execute(
                delete(delivery).where(delivery.slug == slug, delivery.subscriber_id == subscriber_id),
                execution_options={"synchronize_session": False},
            )
            return None
        return row.email, row.stop_token


def _mark(slug: str, subscriber_id: str, sent: bool) -> None:
    delivery = NewsletterDelivery
    counter = NewsletterIssue.sent if sent else NewsletterIssue.failed
    with session_scope() as db:
        db.execute(
            update(delivery)
            .where(delivery.slug == slug, delivery.subscriber_id == subscriber_id, delivery.state == CLAIMED)
            .values(state=SENT if sent else FAILED, at=newsletter.now()),
            execution_options={"synchronize_session": False},
        )
        db.execute(
            update(NewsletterIssue).where(NewsletterIssue.slug == slug).values({counter: counter + 1}),
            execution_options={"synchronize_session": False},
        )


def _release(slug: str, ids: List[str], counted: List[Any]) -> None:
    if not ids:
        return
    delivery = NewsletterDelivery
    with session_scope() as db:
        db.execute(
            update(delivery).where(delivery.slug == slug, delivery.subscriber_id.in_(ids), delivery.state == CLAIMED)
            .values(state=WAITING, at=newsletter.now()),
            execution_options={"synchronize_session": False},
        )
    _give_back(counted, len(ids))


def again(slug: str) -> None:
    """Put the failed deliveries back to waiting, and those claimed so long ago that the request is taken to be lost."""
    delivery, at = NewsletterDelivery, newsletter.now()
    with session_scope() as db:
        db.execute(
            update(delivery).where(delivery.slug == slug, delivery.state == FAILED).values(state=WAITING, at=at),
            execution_options={"synchronize_session": False},
        )
        still_failed = select(func.count()).where(delivery.slug == slug, delivery.state == FAILED).scalar_subquery()
        db.execute(
            update(NewsletterIssue).where(NewsletterIssue.slug == slug).values(failed=still_failed),
            execution_options={"synchronize_session": False},
        )
        lost = delivery.slug == slug, delivery.state == CLAIMED, delivery.at < at - CLAIM_AGE
        put_back = update(delivery).where(*lost).values(state=WAITING, at=at)
        db.execute(put_back, execution_options={"synchronize_session": False})
