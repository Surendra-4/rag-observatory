"""
The pipelines of an account: saved, changed, one of them in use, deleted.

A name and the settings are sealed together, because people type both. Whatever reads or writes one goes by the account
and the id together, so someone else's id is an id that is not there, and gets the same answer.

``rev`` goes up with every change. Whoever changes a pipeline says which one they had before them; if that is an old one,
nothing is written and they are told. What changes the pipelines of an account holds the account alone until it is done,
so that two servers never both find room for the last one.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, replace
from typing import Any, List, Optional
from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import delete, false, insert, select, update
from sqlalchemy.orm import Session

from src.auth.service import hold_account
from src.db.models import SavedPipeline
from src.db.session import session_scope
from src.logging_setup import get_logger
from src.pipelines import cutting, registry, sets
from src.pipelines.contracts import Refused
from src.pipelines.extra_models import room_for
from src.pipelines.keeping import closed, opened
from src.pipelines.registry import Problem
from src.pipelines.spec import Pipeline, of_the_server, upgrade

logger = get_logger(__name__)

_BODY = "pipelines.body"
_FILES_SIDE = tuple(stage.name for stage in registry.STAGES if stage.side == "files")


@dataclass(frozen=True)
class Saved:
    """One of an account, opened."""

    id: str
    name: str
    pipeline: Pipeline
    set_key: str
    in_use: bool
    rev: int
    at: int  # when it was last changed, in Unix seconds
    made_at: int  # for the order in the list


def none_such() -> Refused:
    """The one answer to an id that this account does not have, whoever else may have it."""
    return Refused("There is no such pipeline.", code="not_found", status=404)


def _now() -> int:
    """Tests replace it."""
    return int(time.time())


# --------------------------------------------------------------------------- #
# What a pipeline comes to on this server
# --------------------------------------------------------------------------- #


def is_hosted(library: Any) -> bool:
    return library.settings.storage == "database"


def reads_the_library(library: Any, pipeline: Pipeline) -> bool:
    return pipeline.reads_the_library(of_the_server(library.settings))


def problems(library: Any, pipeline: Pipeline, of_the_library: Optional[bool] = None) -> List[Problem]:
    """What ``pipeline`` chooses that this server does not have, what does not go together in it, and whether its models are more
    than the server keeps in memory: they would be loaded anew for every question. Of one that searches the library, its side
    of the files does not matter: that is the server's own, and done already. ``of_the_library``: whether it does, if that is
    known."""
    found = registry.problems(pipeline, is_hosted(library)) + cutting.problems(pipeline.cutting)
    too_many = room_for(library, pipeline).problem
    if too_many is not None:
        found.append(too_many)
    if not found or not (reads_the_library(library, pipeline) if of_the_library is None else of_the_library):
        return found
    return [problem for problem in found if problem.field.partition(".")[0] not in _FILES_SIDE]


ANY_IS_GOOD = "With 0 every search that finds something counts as good, so it looks again only where nothing was found."


def notes(library: Any, pipeline: Pipeline) -> List[Problem]:
    """What is worth knowing of ``pipeline``, and keeps it from nothing."""
    found, usual = [], Pipeline()
    for path in registry.not_taken(getattr(library, "llm", None)):  # made elsewhere, say, or before another chat model came
        if pipeline.setting(path) != usual.setting(path):
            found.append(Problem(path, registry.OF_THE_CHAT_MODEL[path]))
    if pipeline.steps.mode == "look_again" and not pipeline.steps.good_enough:
        found.append(Problem("steps.good_enough", ANY_IS_GOOD))
    return found


# --------------------------------------------------------------------------- #
# Reading
# --------------------------------------------------------------------------- #


def every(db: Session, user_id: str) -> List[Saved]:
    """Those of the account, the oldest first. One that does not open is left out, and left as it is: the right key may
    come back, or a later version of this code, which wrote it."""
    rows = db.execute(_select().where(SavedPipeline.user_id == user_id)).all()
    saved = [_opened(user_id, row) for row in rows]
    if None in saved:
        logger.error(
            "%d pipelines of account %s do not open: they were saved with another RAG_SECRET_KEY or by a later version, or "
            "changed in the database. They are left as they are.", saved.count(None), user_id,
        )
    return sorted((one for one in saved if one is not None), key=lambda one: (one.made_at, one.id))


def one(db: Session, user_id: Optional[str], id_: str) -> Saved:
    """The one with this id, or :class:`Refused`."""
    row = db.execute(_select().where(SavedPipeline.user_id == user_id, SavedPipeline.id == id_)).one_or_none()
    if user_id is None or row is None:
        raise none_such()
    saved = _opened(user_id, row)
    if saved is None:
        raise Refused(
            "This pipeline cannot be read. It was saved with another key than the server has now, or by a later version of it.",
            code="unreadable", status=409,
        )
    return saved


def _select() -> Any:
    columns = SavedPipeline
    return select(columns.id, columns.rev, columns.at, columns.in_use, columns.set_key, columns.body)


def _opened(user_id: str, row: Any) -> Optional[Saved]:
    body = opened(f"{user_id}:{row.id}", _BODY, row.body)
    try:
        return None if body is None else Saved(
            row.id, body["name"], upgrade(body["pipeline"]), row.set_key, row.in_use, row.rev, row.at, body["made_at"],
        )
    except (ValidationError, KeyError, TypeError):
        return None


# --------------------------------------------------------------------------- #
# Changing. Each of these is the whole of its transaction, which the caller opens and ends, but for ``follow``.
# --------------------------------------------------------------------------- #


def alone(db: Session, user_id: str) -> None:
    """Until this transaction ends no other changes the pipelines of the account, and the account is not deleted. Raises
    if it is gone. Comes first: whatever is read after it is read as the last change left it."""
    if db.get_bind().dialect.name == "sqlite":
        # No row locks there, but one writer at a time, and any write counts: this one touches nothing.
        db.execute(update(SavedPipeline).where(false()).values(rev=0))
    hold_account(db, user_id, alone=True)


def save(db: Session, user_id: str, name: str, pipeline: Pipeline, most: Optional[int]) -> Saved:
    alone(db, user_id)
    there = every(db, user_id)
    if most is not None and len(there) >= most:
        raise Refused(
            f"An account can have up to {most} pipeline{'' if most == 1 else 's'}. Delete one first, or change one that you have.",
            code="too_many_pipelines", status=409,
        )
    now = _now()
    # Each has a moment of its own, also of two within a second: the list goes by it.
    made_at = max([now, *(one.made_at + 1 for one in there)])
    saved = Saved(uuid4().hex, name, pipeline, pipeline.set_key(), in_use=False, rev=1, at=now, made_at=made_at)
    db.execute(insert(SavedPipeline).values(user_id=user_id, id=saved.id, **_columns(user_id, saved)))
    return saved


def change(
    db: Session, user_id: str, id_: str, rev: int, *,
    name: Optional[str] = None, pipeline: Optional[Pipeline] = None, in_use: Optional[bool] = None,
) -> Saved:
    """Put in what is given. A set of passages that no pipeline of the account searches any more goes in the same step."""
    alone(db, user_id)
    was = one(db, user_id, id_)
    if was.rev != rev:
        raise Refused(
            "This pipeline was changed in another tab or on another device. Load it again, then make your change.",
            code="changed_elsewhere", status=409, details={"rev": was.rev},
        )
    now = Saved(
        id_, was.name if name is None else name, pipeline or was.pipeline, (pipeline or was.pipeline).set_key(),
        was.in_use if in_use is None else in_use, was.rev + 1, _now(), was.made_at,
    )
    if now.in_use and not was.in_use:  # of the others only this changes, so a copy of one in another tab stays good
        db.execute(update(SavedPipeline).where(SavedPipeline.user_id == user_id).values(in_use=False))
    db.execute(update(SavedPipeline).where(SavedPipeline.user_id == user_id, SavedPipeline.id == id_).values(**_columns(user_id, now)))
    if now.set_key != was.set_key:
        sets.let_go(db, user_id, was.set_key)
    return now


def follow(library: Any, user_id: str, old: str, new: str) -> None:
    """``contracts.Follow``: those pipelines of the account that look in the file ``old`` alone, or in it among others, look in
    ``new``, which has its place. No passages are made anew for it: which files are searched is settled with each question."""
    with session_scope() as db:
        alone(db, user_id)
        for was in every(db, user_id):
            searching = was.pipeline.searching
            if old not in searching.only.documents:
                continue
            documents = list(dict.fromkeys(new if doc_id == old else doc_id for doc_id in searching.only.documents))
            only = searching.only.model_copy(update={"documents": documents})
            pipeline = was.pipeline.model_copy(update={"searching": searching.model_copy(update={"only": only})})
            now = replace(was, pipeline=pipeline, rev=was.rev + 1, at=_now())  # a copy in another tab names the old file still
            db.execute(update(SavedPipeline).where(SavedPipeline.user_id == user_id, SavedPipeline.id == was.id).values(**_columns(user_id, now)))


def remove(db: Session, user_id: str, id_: str) -> str:
    """Delete it, with its passages if nobody else searches them. Returns the name of their set."""
    alone(db, user_id)
    this = (SavedPipeline.user_id == user_id) & (SavedPipeline.id == id_)
    set_key = db.scalar(select(SavedPipeline.set_key).where(this))
    if set_key is None:
        raise none_such()
    db.execute(delete(SavedPipeline).where(this))
    sets.let_go(db, user_id, set_key)
    return set_key


def _columns(user_id: str, saved: Saved) -> Any:
    body = {"name": saved.name, "made_at": saved.made_at, "pipeline": saved.pipeline.model_dump(mode="json")}
    return {
        "rev": saved.rev, "at": saved.at, "in_use": saved.in_use, "set_key": saved.set_key,
        "body": closed(f"{user_id}:{saved.id}", _BODY, body),
    }
