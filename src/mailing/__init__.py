"""The mails the site sends.

A frame (the letterhead, one sheet, a small footer) and six mails made in it, each a pure function of its arguments and
the settings: ``src.mailing.mails``. Their words are in ``words.py`` and their colours, type and spaces in ``style.py``,
so that a change is made in one place. Sending is ``src/auth/emails.py``.
"""

from __future__ import annotations

from src.mailing.mail import Mail

__all__ = ["Mail"]
