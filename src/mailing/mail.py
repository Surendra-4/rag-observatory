"""What a mail is, before it is sent."""

from __future__ import annotations

from typing import NamedTuple


class Mail(NamedTuple):
    """One mail. ``preheader`` is what an inbox shows after the subject; it is the hidden first line of ``html`` too,
    so sending needs only the subject, ``text`` and ``html``."""

    subject: str
    preheader: str
    text: str
    html: str
