"""
Conversations kept with the account, so that they are there on every device.

Each browser works from a copy of its own (``frontend/src/lib/ask``). To bring
the two together it says which conversations it holds, at which version, and
hands in the answers the server does not have yet; :func:`sync` puts those in and
gives back what is new or changed since, and what is gone.

* Turns are only ever added, each under the id its browser gave it. One that is
  here already stays as it is, so sending it twice does no harm, and questions
  asked on two devices at the same time are both kept.
* A deleted conversation leaves its row behind, empty, so that a device which
  has not heard of it cannot bring it back.
* Only the most recent conversations are kept. Of a long one the passages of
  its first answers go first, and then its first turns. One that made room
  leaves nothing behind: a browser that goes on with it sends all of it again.
* One sealed with another key does not open. It is left as it is, because the
  right key may come back: it is not counted among the most recent and makes no
  room for them.

A passage is stored as its id and scores, never its text: that is read from the
library when a browser asks (``RAGPipeline.passages``), so a deleted file's words
are not kept here, and nobody is shown a passage they may not read.

A turn that was asked through a pipeline (:mod:`src.pipelines`) has a ``pipeline``: its id, and its name as it was
then. Any other has no such key, and is stored as it always was.

With ``RAG_SECRET_KEY`` set, what was asked and answered is sealed (see
:mod:`src.sealing`): a copy of the database cannot be read on its own.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Mapping, Optional, Sequence, Set, cast

from sqlalchemy import CursorResult, delete, false, func, insert, select, update
from sqlalchemy.orm import Session

from src.auth.service import hold_account
from src.db.models import SavedConversation
from src.logging_setup import get_logger
from src.sealing import HEADER_BYTES, Sealer, Unsealable, passage_sealer

logger = get_logger(__name__)

# How much one account keeps, as each browser does (KEEP in conversations.ts):
# whole conversations, characters of text in one, and marks of deleted ones.
KEEP = 30
KEEP_CHARS = 100_000
KEEP_DELETED = 100
# About how much goes into one answer, passages aside: a serverless host sends at
# most a few megabytes. The browser asks again for the rest.
ANSWER_BYTES = 1_000_000

_COLUMN = "conversation"

Turn = Dict[str, Any]


@dataclass(frozen=True)
class Kept:
    """One conversation as the server holds it."""

    id: str
    rev: int
    at: int
    look_in: Optional[Dict[str, Any]]
    turns: List[Turn]


@dataclass
class Synced:
    """What a browser is told; see ``ConversationSyncResponse``."""

    conversations: List[Kept] = field(default_factory=list)
    saved: Dict[str, int] = field(default_factory=dict)
    deleted: List[str] = field(default_factory=list)
    dropped: List[str] = field(default_factory=list)
    unreadable: bool = False
    more: bool = False


@dataclass
class _Row:
    rev: int
    at: int
    deleted: bool = False
    # False for one sealed with a key this server does not have.
    opens: bool = True


def _now() -> int:
    """Milliseconds, as in a browser. Tests replace it."""
    return int(time.time() * 1000)


def sync(db: Session, user_id: str, have: Mapping[str, int], changed: Sequence[Mapping[str, Any]]) -> Synced:
    """Take in ``changed`` and say what a browser holding ``have`` (versions by
    id) is missing. Each of ``changed`` has the turns that are new to the server;
    a turn's ``before`` names the turn it was asked before, if that is here."""
    answer = Synced()
    unreadable: Set[str] = set()
    if changed:
        _alone(db, user_id)
    rows = _rows(db, user_id)
    for sent in changed:
        id_, row = sent["id"], rows.get(sent["id"])
        if row is None:
            # One the browser had from here has made room since. These turns alone
            # would pass for all of it, so it is told, and sends the others too.
            if id_ not in have:
                rows[id_] = _start(db, user_id, sent)
                answer.saved[id_] = rows[id_].rev
        elif not row.deleted:
            has_the_rest = have.get(id_) == row.rev
            if not _add(db, user_id, sent, row):
                unreadable.add(id_)
            elif has_the_rest:
                answer.saved[id_] = row.rev
    if changed:
        _make_room(db, user_id, rows)
        answer.saved = {id_: rev for id_, rev in answer.saved.items() if id_ in rows}
    for id_ in dict.fromkeys([*have, *(sent["id"] for sent in changed)]):
        if id_ not in rows:
            answer.dropped.append(id_)
        elif rows[id_].deleted:
            answer.deleted.append(id_)

    size = 0
    for id_ in _newest_first(rows):
        if rows[id_].rev in (have.get(id_), answer.saved.get(id_)):
            continue  # the browser has all of it
        if not rows[id_].opens:
            unreadable.add(id_)  # known without reading it, every time a browser asks
            continue
        if size >= ANSWER_BYTES:
            answer.more = True
            break
        row_now = db.execute(
            select(SavedConversation.rev, SavedConversation.at, SavedConversation.body).where(_this(user_id, id_))
        ).one_or_none()
        if row_now is None or row_now.body is None:
            continue  # gone since we looked: the browser hears of it next time
        body = _opened(user_id, id_, row_now.body)
        if body is None:
            unreadable.add(id_)
            continue
        size += len(row_now.body)
        answer.conversations.append(
            Kept(id=id_, rev=row_now.rev, at=row_now.at, look_in=body["look_in"], turns=body["turns"])
        )
    if unreadable:
        answer.unreadable = True
        logger.error(
            "%d saved conversations of account %s do not open: they were saved with another RAG_SECRET_KEY, or "
            "changed in the database. They are left as they are.", len(unreadable), user_id,
        )
    return answer


def delete_one(db: Session, user_id: str, conversation_id: str) -> None:
    """Delete a conversation for good, on every device. One that never got here is
    marked too: it may be on its way from another tab."""
    _alone(db, user_id)
    now = _now()
    gone = {"body": None, "at": now, "rev": now}
    marked = db.execute(update(SavedConversation).where(_this(user_id, conversation_id)).values(**gone))
    if not cast(CursorResult[Any], marked).rowcount:
        db.execute(insert(SavedConversation).values(user_id=user_id, id=conversation_id, **gone))
    _forget_old_marks(db, user_id)


def delete_all(db: Session, user_id: str) -> None:
    _alone(db, user_id)
    now = _now()
    db.execute(
        update(SavedConversation)
        .where(SavedConversation.user_id == user_id, SavedConversation.body.is_not(None))
        .values(body=None, at=now, rev=now)
    )
    _forget_old_marks(db, user_id)


# --------------------------------------------------------------------------- #
# Putting in and making room
# --------------------------------------------------------------------------- #


def _alone(db: Session, user_id: str) -> None:
    """Until this transaction ends, no other changes this account's
    conversations, and the account is not deleted. Raises if it is gone.

    Comes first: whatever is read after it is read as the last change left it.
    """
    if db.get_bind().dialect.name == "sqlite":
        # No row locks there, but one writer at a time, and any write counts:
        # this one touches nothing.
        db.execute(update(SavedConversation).where(false()).values(rev=0))
    hold_account(db, user_id, alone=True)


def _this(user_id: str, conversation_id: str):
    return (SavedConversation.user_id == user_id) & (SavedConversation.id == conversation_id)


def _rows(db: Session, user_id: str) -> Dict[str, _Row]:
    """Every conversation of the account, deleted ones included, without what was said in it."""
    sealer = passage_sealer()
    found = db.execute(
        select(
            SavedConversation.id, SavedConversation.rev, SavedConversation.at,
            func.substr(SavedConversation.body, 1, HEADER_BYTES),
        ).where(SavedConversation.user_id == user_id)
    )
    return {
        id_: _Row(rev=rev, at=at, deleted=start is None, opens=start is None or _ours(sealer, bytes(start)))
        for id_, rev, at, start in found
    }


def _ours(sealer: Optional[Sealer], start: bytes) -> bool:
    """Whether a body that begins with ``start`` is one this server can open:
    kept as it is, or sealed with its key."""
    return start.startswith(b"{") or (sealer is not None and sealer.sealed_here(start))


def _newest_first(rows: Mapping[str, _Row]) -> List[str]:
    return sorted((id_ for id_, row in rows.items() if not row.deleted), key=lambda id_: (-rows[id_].at, id_))


def _start(db: Session, user_id: str, sent: Mapping[str, Any]) -> _Row:
    """Keep a conversation that was not here before."""
    now = _now()
    row = _Row(rev=now, at=min(sent["at"], now))  # a clock that is ahead must not keep it on top for good
    body = _closed(user_id, sent["id"], sent["look_in"], _fit(_merged([], sent["turns"])))
    db.execute(insert(SavedConversation).values(user_id=user_id, id=sent["id"], rev=row.rev, at=row.at, body=body))
    return row


def _add(db: Session, user_id: str, sent: Mapping[str, Any], row: _Row) -> bool:
    """Put the turns of ``sent`` that are new into the conversation ``row`` stands
    for. False when what is stored does not open: then it is left alone, because
    the right key may yet come back."""
    if not row.opens:
        return False
    this = _this(user_id, sent["id"])
    here = _opened(user_id, sent["id"], db.execute(select(SavedConversation.body).where(this)).scalar_one())
    if here is None:
        return False
    turns = _merged(here["turns"], sent["turns"])
    if len(turns) > len(here["turns"]):
        now = _now()
        row.rev, row.at = max(row.rev + 1, now), max(row.at, min(sent["at"], now))
        body = _closed(user_id, sent["id"], here["look_in"], _fit(turns))
        db.execute(update(SavedConversation).where(this).values(rev=row.rev, at=row.at, body=body))
    return True


def _merged(here: Sequence[Turn], sent: Sequence[Mapping[str, Any]]) -> List[Turn]:
    """``here`` and the turns of ``sent`` it lacks, each before the one it was asked before, or last."""
    turns = list(here)
    for one in sent:
        ids = [turn["id"] for turn in turns]
        if one["id"] in ids:
            continue
        place = ids.index(one["before"]) if one.get("before") in ids else len(turns)
        turns.insert(place, {key: value for key, value in one.items() if key != "before" and (key, value) != ("pipeline", None)})
    return turns


def _fit(turns: List[Turn]) -> List[Turn]:
    """``turns`` within KEEP_CHARS, as the browser does it (``fit`` in conversations.ts): the passages of the
    earliest answers go first, then the earliest turns. The last always stays as it is."""
    kept = list(turns)
    sizes = [len(_json(turn)) for turn in kept]
    first, total = 0, sum(sizes)
    for i, turn in enumerate(kept[:-1]):
        if total <= KEEP_CHARS:
            break
        kept[i] = {**turn, "sources": []}
        total -= sizes[i] - len(_json(kept[i]))
        sizes[i] = len(_json(kept[i]))
    while total > KEEP_CHARS and first < len(kept) - 1:
        total -= sizes[first]
        first += 1
    return kept[first:]


def _make_room(db: Session, user_id: str, rows: Dict[str, _Row]) -> None:
    """Drop all but the KEEP most recent of those that open here. One sealed with
    another key is not counted and makes no room: the right key may come back,
    and until then "Delete all" is how its owner is rid of it."""
    old = [id_ for id_ in _newest_first(rows) if rows[id_].opens][KEEP:]
    if old:
        db.execute(delete(SavedConversation).where(SavedConversation.user_id == user_id, SavedConversation.id.in_(old)))
        for id_ in old:
            del rows[id_]


def _forget_old_marks(db: Session, user_id: str) -> None:
    """Keep the marks of the KEEP_DELETED conversations deleted last."""
    marks = (
        select(SavedConversation.id)
        .where(SavedConversation.user_id == user_id, SavedConversation.body.is_(None))
        .order_by(SavedConversation.at.desc(), SavedConversation.id)
    )
    old = db.scalars(marks).all()[KEEP_DELETED:]
    if old:
        db.execute(delete(SavedConversation).where(SavedConversation.user_id == user_id, SavedConversation.id.in_(old)))


# --------------------------------------------------------------------------- #
# What a row holds
# --------------------------------------------------------------------------- #


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _closed(user_id: str, conversation_id: str, look_in: Optional[Dict[str, Any]], turns: Sequence[Turn]) -> bytes:
    body = _json({"look_in": look_in, "turns": turns}).encode("utf-8")
    sealer = passage_sealer()
    return sealer.seal(body, f"{user_id}:{conversation_id}", _COLUMN) if sealer is not None else body


def _opened(user_id: str, conversation_id: str, stored: Optional[bytes]) -> Optional[Dict[str, Any]]:
    """What :func:`_closed` was given, or None when it does not open."""
    body = bytes(stored or b"")
    try:
        if not body.startswith(b"{"):  # sealed: that begins with a version number
            sealer = passage_sealer()
            if sealer is None:
                return None
            body = sealer.open(body, f"{user_id}:{conversation_id}", _COLUMN)
        opened = json.loads(body)
        return opened if {"look_in", "turns"} <= opened.keys() else None
    except (Unsealable, ValueError, AttributeError):
        return None
