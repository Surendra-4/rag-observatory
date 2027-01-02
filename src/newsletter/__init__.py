"""
New findings by mail.

Whoever wants them **asks** with an email address and **confirms** by the button in a mail; nobody is ever signed up by
the site. A **subscriber** can **stop** with a link in every mail, with one press in a mail program, with the switch on
the Account page or by deleting the account. A sign-up is also stopped when the mail service says that its address does
not take mail or that a mail was marked as spam. A mail about one finding is an **issue**; it has one **delivery** for each
subscriber, sent in batches that the admin asks for.

* ``subscribers``  asking, confirming, the Account page's switch (``stopping`` takes off the list)
* ``events``       the mail service's notices: who sent one, and what it makes the site do
* ``issues``       what the admin sends, and how it goes out
* ``findings``     the findings, from a file that the site's own code writes (``findings.json``)
* ``sweeps``       deletes what is old
* ``links``        the addresses that stand in the mails

The routes are in ``src/api/routes/newsletter.py`` and ``admin_newsletter.py``. They are there only where :func:`is_on`
(``src/api/app.py``), but for two: the one that stops the mails (a mail that was sent has to be able to stop them,
whatever the server's settings are by then), and the one for the mail service's notices, which is there wherever the
signing secret for them is set.

An account whose address was never confirmed has not shown that the address is its own. It sees and stops only a
sign-up that its own switch made.

What is kept here is what the Privacy page says is kept. Change both together.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from src.config import Settings, get_settings

#: Which wording of the sign-up (the form, the switch) somebody saw: kept with the sign-up and its record. Change it
#: with those words.
WORDING = "2027-01-02"
PENDING, CONFIRMED = "pending", "confirmed"
#: Which way a sign-up was asked for: the site's form, or the switch on the Account page.
FORM, ACCOUNT = "form", "account"


def is_on(settings: Optional[Settings] = None) -> bool:
    """Whether this server offers new findings by mail: asked for, and there is a mail server to send them."""
    settings = settings or get_settings()
    return settings.newsletter.enabled and bool(settings.auth.smtp_host)


def now() -> datetime:
    """The moment it is, in UTC. Tests set another."""
    return datetime.now(timezone.utc)


def as_utc(moment: datetime) -> datetime:
    """A moment as a database gives it back: SQLite gives it without its zone, which is UTC."""
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)
