"""
The test sets of an account: test questions, each with its right answer and the words of a file that hold it.

A test set belongs to one account. Someone else's is answered as one that never was, and so is a mark in a file
that the account may not read. All of it is people's words, so it is sealed (:mod:`src.pipelines.keeping`), its name
too, and none of it stands in a log or in the text of an error.

**Where a mark stands is looked up each time a test set is read**, in the files as they are then. What is stored is the last
place that was known: it tells which of several places was meant. A mark whose file is gone, or whose words are no
longer in it, is given without a place, and is in no average then. So whoever measures takes the questions from
:func:`read`, and not from the table.
"""

from __future__ import annotations

import time
import unicodedata
import uuid
from typing import Any, Dict, List, Mapping, NamedTuple, NoReturn, Optional, Sequence, Tuple, cast

from sqlalchemy import CursorResult, delete, false, func, insert, select, update
from sqlalchemy.orm import Session

from src.auth.service import hold_account
from src.config import get_settings
from src.db.models import SavedTestRun, SavedTestSet
from src.db.session import session_scope
from src.evaluation.contracts import Mark, MarkedQuestion, SetOfQuestions
from src.evaluation.marks import FileText
from src.pipelines import registry
from src.pipelines.contracts import Refused, ink
from src.pipelines.keeping import closed, opened
from src.pipelines.spec import Cleaning

#: How long a test set may be, as JSON: a serverless host sends 4.5 MB in one answer and no more.
SET_BYTES = 3_000_000
#: What a list shows in place of the name of one that does not open.
UNREADABLE = "This test set cannot be read"

_HEAD, _BODY = "test_sets.head", "test_sets.body"


class Entry(NamedTuple):
    """What a list shows of a test set."""

    id: str
    name: str
    questions: int
    rev: int
    updated_at: int


class _Stored(NamedTuple):
    entry: Entry
    test_set: SetOfQuestions


def no_such_file() -> Refused:
    """For a file of somebody else's and for one that never was: the same."""
    return Refused("No such document.", code="not_found", status=404)


class Files:
    """The files that one account may read, to look for quoted words in. Each is opened once."""

    def __init__(self, library: Any, viewer: str) -> None:
        self._library, self._viewer = library, viewer
        self._segments_of = registry.SEGMENTS_OF()
        self._texts: Dict[str, Optional[FileText]] = {}
        self._names: Optional[Dict[str, List[str]]] = None

    def text(self, doc_id: str) -> Optional[FileText]:
        """None: there is no such file, or it is somebody else's."""
        if doc_id not in self._texts:
            source = self._segments_of(self._library, doc_id, Cleaning(), viewer=self._viewer)
            self._texts[doc_id] = None if source is None else FileText(source.segments)
        return self._texts[doc_id]

    def named(self, name: str) -> List[str]:
        """The ids of the files with this name, the newest first. Capitals do not count, nor how accents are written. The id
        of a file is a name of it too."""
        if self._names is None:
            self._names = {}
            for document in self._library.documents(self._viewer):
                for known in (document["doc_id"], document["document_name"]):
                    if known:
                        self._names.setdefault(_plain(known), []).append(document["doc_id"])
        return self._names.get(_plain(name), [])

    def placed(self, mark: Mark) -> Mark:
        """``mark`` with the place its words have now, or without one."""
        text = self.text(mark.doc_id)
        start, end = (text.place(mark.quote, mark.start) if text else None) or (None, None)
        return mark.model_copy(update={"start": start, "end": end})


def _plain(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


# --------------------------------------------------------------------------- #
# Reading
# --------------------------------------------------------------------------- #


def listed(user_id: str) -> List[Entry]:
    """The test sets of an account, the one changed last first."""
    with session_scope() as db:
        rows = db.execute(
            select(SavedTestSet.id, SavedTestSet.rev, SavedTestSet.at, SavedTestSet.head).where(SavedTestSet.user_id == user_id)
        ).all()
    entries = []
    for row in rows:
        head = opened(f"{user_id}:{row.id}", _HEAD, row.head) or {"name": UNREADABLE, "questions": 0}
        entries.append(Entry(row.id, head["name"], head["questions"], row.rev, row.at))
    return sorted(entries, key=lambda entry: (-entry.updated_at, entry.id))


def read(library: Any, user_id: str, set_id: str) -> Tuple[Entry, SetOfQuestions]:
    """A test set with its marks where they stand now. Raises :class:`Refused`: 404 for one that is not this account's."""
    stored = _stored(user_id, set_id)
    return stored.entry, _now(Files(library, user_id), stored.test_set)


def _now(files: Files, test_set: SetOfQuestions) -> SetOfQuestions:
    return _with(test_set, [
        question.model_copy(update={"marks": [files.placed(mark) for mark in question.marks]}) for question in test_set.questions
    ])


def _with(test_set: SetOfQuestions, questions: Sequence[MarkedQuestion]) -> SetOfQuestions:
    return test_set.model_copy(update={"questions": list(questions)})


def _stored(user_id: str, set_id: str) -> _Stored:
    with session_scope() as db:
        row = db.execute(
            select(SavedTestSet.rev, SavedTestSet.at, SavedTestSet.body).where(_this(user_id, set_id))
        ).one_or_none()
    if row is None:
        _no_such_set()
    body = opened(f"{user_id}:{set_id}", _BODY, row.body)
    if body is None:
        raise Refused(
            "This test set was saved with another key than the server has now, so it cannot be read.", code="unreadable", status=409,
        )
    test_set = SetOfQuestions.model_validate(body)
    return _Stored(Entry(set_id, test_set.name, len(test_set.questions), row.rev, row.at), test_set)


def _this(user_id: str, set_id: str) -> Any:
    return (SavedTestSet.user_id == user_id) & (SavedTestSet.id == set_id)


def _no_such_set() -> NoReturn:
    raise Refused("There is no such test set.", code="not_found", status=404)


# --------------------------------------------------------------------------- #
# Writing
# --------------------------------------------------------------------------- #


def make(library: Any, user_id: str, test_set: SetOfQuestions) -> Tuple[Entry, SetOfQuestions]:
    """Keep a new test set. A mark in a file that this account may not read raises :class:`Refused` with 404."""
    files, most = Files(library, user_id), get_settings().pipelines.test_sets_per_account
    test_set = _with(test_set, _to_keep(files, test_set.questions, {}))
    set_id = uuid.uuid4().hex
    values = _sealed(user_id, set_id, test_set)
    with session_scope() as db:
        _alone(db, user_id)
        if (db.scalar(select(func.count()).select_from(SavedTestSet).where(SavedTestSet.user_id == user_id)) or 0) >= most:
            raise Refused(f"You can have up to {most} test sets. Delete one first.", code="too_many_test_sets", status=409)
        at = _a_moment_of_its_own(db, user_id)
        db.execute(insert(SavedTestSet).values(user_id=user_id, id=set_id, rev=1, at=at, **values))
    return Entry(set_id, test_set.name, len(test_set.questions), 1, at), _now(files, test_set)


def change(
    library: Any, user_id: str, set_id: str, rev: int, name: str, questions: Optional[Sequence[MarkedQuestion]],
) -> Tuple[Entry, SetOfQuestions]:
    """Put a changed test set in the place of the one with ``rev``; ``questions`` None: only its name is new. A mark that
    stood in it before may stay although its file is gone."""
    stored = _stored(user_id, set_id)
    if stored.entry.rev != rev:
        _changed_elsewhere()
    files, test_set = Files(library, user_id), stored.test_set.model_copy(update={"name": name})
    if questions is not None:
        known = {(mark.doc_id, mark.quote): mark for question in stored.test_set.questions for mark in question.marks}
        test_set = _with(test_set, _to_keep(files, questions, known))
    return _put(user_id, set_id, rev, test_set), _now(files, test_set)


def delete_one(user_id: str, set_id: str) -> None:
    """What was measured with it goes in the same step: a run holds its questions."""
    with session_scope() as db:
        gone = db.execute(delete(SavedTestSet).where(_this(user_id, set_id)))
        if not cast(CursorResult[Any], gone).rowcount:
            _no_such_set()
        db.execute(delete(SavedTestRun).where(SavedTestRun.user_id == user_id, SavedTestRun.test_set == set_id))


def follow(library: Any, user_id: str, old: str, new: str) -> None:
    """The account has put the file ``new`` in the place of ``old``: its marks go with it, each to the place closest to
    where it stood. Call it once the text of ``new`` is there. A test set that does not open, or that is changed in the same
    moment, is left as it is: these marks are then shown without a place."""
    files = Files(library, user_id)

    def moved(mark: Mark) -> Mark:
        return files.placed(mark.model_copy(update={"doc_id": new})) if mark.doc_id == old else mark

    for entry in reversed(listed(user_id)):  # the one changed last is changed last again, so the list keeps its order
        try:
            stored = _stored(user_id, entry.id)
            questions = stored.test_set.questions
            if any(mark.doc_id == old for question in questions for mark in question.marks):
                _put(user_id, entry.id, stored.entry.rev, _with(stored.test_set, [
                    question.model_copy(update={"marks": [moved(mark) for mark in question.marks]}) for question in questions
                ]))
        except Refused:
            continue


def _put(user_id: str, set_id: str, rev: int, test_set: SetOfQuestions) -> Entry:
    values = _sealed(user_id, set_id, test_set)
    with session_scope() as db:
        _alone(db, user_id)
        at = _a_moment_of_its_own(db, user_id)
        changed = db.execute(
            update(SavedTestSet).where(_this(user_id, set_id), SavedTestSet.rev == rev).values(rev=rev + 1, at=at, **values)
        )
        if not cast(CursorResult[Any], changed).rowcount:
            _changed_elsewhere()
    return Entry(set_id, test_set.name, len(test_set.questions), rev + 1, at)


def _changed_elsewhere() -> NoReturn:
    raise Refused(
        "This test set was changed somewhere else in the meantime. Load it again, and make your change to that copy.",
        code="changed_elsewhere", status=409,
    )


def _alone(db: Session, user_id: str) -> None:
    """Until this transaction ends nobody else writes for the account, and it is not deleted. Raises if it is gone. Comes
    first, as in src/conversations.py: what is read after it is read as the last change left it."""
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(SavedTestSet).where(false()).values(rev=0))  # any write makes the others wait: this one changes nothing
    hold_account(db, user_id, alone=True)


def _sealed(user_id: str, set_id: str, test_set: SetOfQuestions) -> Dict[str, bytes]:
    row, body = f"{user_id}:{set_id}", test_set.model_dump(mode="json")
    if len(test_set.model_dump_json().encode("utf-8")) > SET_BYTES:
        raise Refused("This test set is too long to be kept in one piece. Make two of it.", code="too_large", status=413)
    return {
        "head": closed(row, _HEAD, {"name": test_set.name, "questions": len(test_set.questions)}), "body": closed(row, _BODY, body),
    }


def _to_keep(
    files: Files, questions: Sequence[MarkedQuestion], known: Mapping[Tuple[str, str], Mark],
) -> List[MarkedQuestion]:
    """``questions`` as they are stored, or the reason why not. ``known``: the marks that are kept already."""
    most = get_settings().pipelines.questions_per_test_set
    if len(questions) > most:
        raise Refused(f"A test set holds up to {most} questions, and this one has {len(questions):,}.", code="too_many_questions")
    if len({question.id for question in questions}) < len(questions):
        raise Refused("Two of these questions have the same id.", code="same_id")

    def keep(mark: Mark) -> Mark:
        if files.text(mark.doc_id) is not None:
            return files.placed(mark)
        before = known.get((mark.doc_id, mark.quote))
        if before is None:
            raise no_such_file()
        return before.model_copy(update={"degree": mark.degree})

    return [question.model_copy(update={"marks": each_once([keep(mark) for mark in question.marks])}) for question in questions]


def each_once(marks: Sequence[Mark]) -> List[Mark]:
    """``marks`` without those that are there already. The same words at the same place are one mark, or they would
    count twice."""
    kept: Dict[Tuple[str, str, Optional[int]], Mark] = {}
    for mark in marks:
        kept.setdefault((mark.doc_id, ink(mark.quote), mark.start), mark)
    return list(kept.values())


def _seconds() -> int:
    """Tests replace it."""
    return int(time.time())


def _a_moment_of_its_own(db: Session, user_id: str) -> int:
    """For a test set that is written now: later than that of any other of the account, also of two within a second, since the
    list goes by it."""
    return max(_seconds(), (db.scalar(select(func.max(SavedTestSet.at)).where(SavedTestSet.user_id == user_id)) or 0) + 1)
