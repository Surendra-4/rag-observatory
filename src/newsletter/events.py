"""
Notices from the mail service: a mail bounced, was marked as spam, or was held back by the service.

The mail service tells of these with a signed request to ``POST /newsletter/events``, and its rules want such addresses
taken off a list. What proves who sent a notice, and what it makes the site do, is here, with no web framework in it. The
route is in ``src/api/routes/newsletter.py``.

The signature is the symmetric kind of the scheme published as "Standard Webhooks" (standardwebhooks.com). Signed are
the notice's id, a full stop, its time in seconds since 1970, a full stop and the bytes of the body as they came: HMAC
with SHA-256 under the key of the signing secret, written in base64. The signature's header holds entries of
``version,signature``, separated by a space.

Nothing of a notice is kept but what stopping keeps (:mod:`src.newsletter.stopping`). Of it the log has its type, where it
is one of the three, and how many addresses it named.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
from datetime import datetime
from email.utils import parseaddr
from typing import Any, List, NamedTuple, Optional, Tuple

from src.auth.service import normalize_email
from src.config import signing_key
from src.logging_setup import get_logger
from src.newsletter import stopping, subscribers

logger = get_logger(__name__)

#: The mail service's words for what happened to a mail.
BOUNCED = "email.bounced"  # the other side refused it
COMPLAINED = "email.complained"  # delivered, and marked as spam
SUPPRESSED = "email.suppressed"  # not sent: the address is on the service's own list of such addresses
#: How each of them stops a sign-up, as its record says. Any other type does nothing.
_STOPS = {BOUNCED: stopping.BOUNCED, COMPLAINED: stopping.COMPLAINT, SUPPRESSED: stopping.SUPPRESSED}
#: The mail service's word for a bounce that will not pass. A bounce of another kind (a full mailbox, say) costs nobody
#: their sign-up.
_FOR_GOOD = "permanent"

#: The most of a notice that is read.
BODY_BYTES = 64 * 1024
#: The most that one header of the signature may hold, and how many of the signature's entries are looked at.
HEADER_CHARS = 1024
ENTRIES = 10
#: A notice whose time is further than this from the server's clock, either way, is refused: one that somebody saw cannot
#: be sent again later.
SKEW_SECONDS = 300
#: How many of the addresses that a notice names are read.
ADDRESSES = 50

_PRINTABLE = re.compile(r"[ -~]+")
_SECONDS = re.compile(r"[0-9]{1,12}")


def proven(
    secret: str, message_id: Optional[str], sent_at: Optional[str], signatures: Optional[str], body: bytes, now: datetime,
) -> bool:
    """Whether this body with this id was signed with ``secret`` at about this time. The three are the request's headers."""
    if message_id is None or sent_at is None or signatures is None:
        return False
    if any(not one.strip() or len(one) > HEADER_CHARS for one in (message_id, sent_at, signatures)):
        return False
    if not _PRINTABLE.fullmatch(message_id) or not _SECONDS.fullmatch(sent_at):
        return False
    if abs(int(now.timestamp()) - int(sent_at)) > SKEW_SECONDS:
        return False
    signed = b".".join((message_id.encode("ascii"), sent_at.encode("ascii"), body))
    right = base64.b64encode(hmac.new(signing_key(secret), signed, hashlib.sha256).digest())
    return any(
        version == "v1" and hmac.compare_digest(signature.encode("utf-8", "replace"), right)
        for version, _, signature in (entry.partition(",") for entry in signatures.split()[:ENTRIES])
    )


class Notice(NamedTuple):
    """What a notice says."""

    kind: str  # its type where it is one of the three, else "another": it goes into the log
    by: Optional[str]  # how it stops a sign-up (src/newsletter/stopping.py); None: nothing is done
    to: Tuple[str, ...]  # the addresses it names, as it writes them


def read(body: bytes) -> Optional[Notice]:
    """The notice in ``body``, or None where it has not the shape of one."""
    try:
        sent: Any = json.loads(body)
    except (ValueError, RecursionError):
        return None
    if not isinstance(sent, dict):
        return None
    kind, data = sent.get("type"), sent.get("data")
    if not isinstance(kind, str) or not isinstance(data, dict):
        return None
    to = data.get("to")
    if not isinstance(to, list) or not all(isinstance(one, str) for one in to):
        return None
    by = _STOPS.get(kind)
    if kind == BOUNCED and _may_pass(data.get("bounce")):
        by = None
    return Notice(kind if kind in _STOPS else "another", by, tuple(to))


def _may_pass(bounce: Any) -> bool:
    """Whether the bounce says that it is of another kind than one that stays. One that says nothing of its kind stays."""
    if not isinstance(bounce, dict) or "type" not in bounce:
        return False
    said = bounce["type"]
    return not isinstance(said, str) or said.casefold() != _FOR_GOOD


def _addresses(to: Tuple[str, ...]) -> List[str]:
    """The first of them, in the form the tables hold them. What cannot be an address is left out."""
    found = []
    for entry in to[:ADDRESSES]:
        try:
            found.append(normalize_email(parseaddr(entry)[1]))
        except (ValueError, RecursionError):  # the second: parseaddr, given brackets within brackets
            continue
    return found


def act(body: bytes) -> None:
    """Do what a proven notice says: where its type calls for it, stop the sign-up of each address it names. An address
    that nobody signed up with is no matter, and a notice that comes again changes nothing more."""
    notice = read(body)
    if notice is None:
        logger.info("A notice from the mail service that has not the shape of one: nothing was done.")
        return
    logger.info("A notice from the mail service: %s, naming %d addresses.", notice.kind, len(notice.to))
    if notice.by is not None:
        for address in _addresses(notice.to):
            subscribers.stop_address(address, notice.by)
