"""
Making the passages of a pipeline that cuts files in its own way, a slice at a time.

One call works for ``pipelines.slice_seconds`` at most, on ``slice_passages`` passages at most, and says how far the set
is. The browser calls again until it is ready. Everything that is done is stored as it is done, so a call that breaks off
loses the part it was at, and any later one, on any server, goes on.

1. Every file is cut. That takes no model and little time, except where the subject changes: that way makes a vector of
   every sentence first. The parts of a file are stored with their words and without vectors.
2. The parts get their vectors, :data:`src.pipelines.sets.PART` passages at a time.

**Every part is made once.** Whoever works on a file or a part marks it first, for longer than a slice takes; another
server passes over it. A part whose words were read by the model before, in an earlier version of the file, is taken over
from there: ``made_from`` says so.

**What runs out is counted before the work**, for the account and for everyone together, and what was not used is given
back. A cut by meaning counts too, by how much text it reads.

**Nothing is written for what is gone.** Each transaction that writes words first holds what a deletion has to take: the
account, and the version of the stored files. Then it looks whether the account, its set and the file are still there. So
a file that is deleted meanwhile leaves nothing. That order, before any row of a set, also keeps two transactions from
waiting for each other.
"""

from __future__ import annotations

import hashlib
import json
import math
import time
from collections import OrderedDict
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Dict, Iterator, List, Literal, Mapping, NamedTuple, Optional, Sequence, Set, Tuple, cast

import numpy as np
from sqlalchemy import CursorResult, case, delete, false, select, update
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session

from src import spent
from src.api import ratelimit
from src.auth.service import hold_account
from src.config import Limit
from src.db.models import AppState, Chunk, PassagePart, SavedPipeline, SourceText
from src.db.session import session_scope
from src.pipelines import registry, sets, store
from src.pipelines.contracts import Cuts, Piece, Refused, Segment, SourceFile, Vectorise, in_place, ink
from src.pipelines.cutting.headings import any_in
from src.pipelines.cutting.meaning import as_passages
from src.pipelines.registry import Problem
from src.pipelines.sets import PART, SHARED, WHOLE, File, FileState, Part, SetState
from src.pipelines.spec import Pipeline
from src.rag_pipeline import LIBRARY_UNAVAILABLE
from src.state import CORPUS

#: What it is called where it is counted for one account (``ratelimit.take``).
PASSAGES_MADE = "passages_made"
#: For each model: seconds of one processor for 500 characters (measured on 25 December 2026, ARCH.md 1.3), and about how
#: many characters of a passage it reads. Only to tell a person beforehand how long it will take.
_PACE = {"all-MiniLM-L6-v2": (0.085, 1000), "bge-small-en-v1.5": (0.12, 2000)}
_PACE_OF_OTHERS = (0.12, 2000)
#: So many pieces of a file wait in memory before they are stored.
_WAIT_AT_MOST = 512
#: Sentences whose vectors are made between two looks at the clock.
_SENTENCES = 16
#: So many files stand in one statement that looks for parts. It names each of them three times, and some drivers take 999 names.
_FILES_AT_ONCE = 250
_FORMAT = 1  # goes into ``made_from``: with another way of putting parts together they are made anew


class Made(NamedTuple):
    """What one slice came to: see ``MakeResponse``."""

    state: Literal["making", "ready", "wait", "no_room"]
    made: int
    of: int
    wait_s: int = 0
    why: Optional[str] = None
    # When this slice finished the set: how many passages were made since it was last ready, and in how many milliseconds.
    finished: Optional[Tuple[int, int]] = None


def make(library: Any, user_id: str, pipeline_id: str) -> Made:
    """One slice. Someone else's id, or none, raises :class:`Refused` with status 404."""
    return _Slice(library, user_id, pipeline_id).work()


# --------------------------------------------------------------------------- #
# Before anything is made
# --------------------------------------------------------------------------- #

NO_SUCH_FILE = "This pipeline looks in a file that is not there. Take it out of the files to look in, or choose another."


def refuse_other_files(library: Any, user_id: Optional[str], pipeline: Pipeline) -> None:
    """Someone else's file in ``only`` is a file that is not there."""
    wanted = set(pipeline.searching.only.documents)
    if wanted and wanted - _readable(library, user_id):
        raise Refused(NO_SUCH_FILE, code="not_found", status=404, details={"field": "searching.only.documents"})


def _readable(library: Any, user_id: Optional[str]) -> Set[str]:
    live = library._library
    readable = live.readable(user_id)
    return set(live.documents if readable is None else readable)


class Counted(NamedTuple):
    passages: int
    seconds: float  # to make the vectors of all of them, about
    about: bool  # not all of it was cut: a cut by meaning, or very much text
    headings: bool  # whether any file has one


_counted: OrderedDict[Any, Counted] = OrderedDict()
_KEEP_COUNTS = 64


def count(library: Any, user_id: str, files: Sequence[File], pipeline: Pipeline, text_at: Mapping[str, int]) -> Counted:
    """What ``pipeline`` makes of ``files``, which are those of this account, without storing anything. Kept for the next one
    who asks the same: the id of a file is made from its text. Takes a third of a slice at most, and works out the rest from
    that."""
    key = (tuple((file.doc_id, text_at.get(file.document, 0)) for file in files), json.dumps(pipeline.files_side(), sort_keys=True))
    known = _counted.get(key)
    if known is not None:
        return known
    until = time.monotonic() + library.settings.pipelines.slice_seconds / 3
    per_500, reads = _PACE.get(pipeline.vectors.model, _PACE_OF_OTHERS)
    by_meaning = pipeline.cutting.by == "meaning"
    passages = read = 0
    seen, headings, about = 0.0, False, by_meaning
    for segment, share in _segments(library, user_id, files, pipeline):
        if seen and time.monotonic() > until:
            about = True
            break
        seen += share
        headings = headings or any_in([segment])
        if by_meaning:  # only the cut itself would tell; a passage comes out a little over half as long as it may be
            passages += math.ceil(len(segment.text) / (0.6 * pipeline.cutting.size))
            read += 2 * len(segment.text)  # once by the sentence, and once by the passage
        else:
            pieces = _cut(segment, pipeline, None).pieces
            passages += len(pieces)
            read += sum(min(len(piece.text), reads) for piece in pieces)
    all_of_it = 1 / seen if about and seen else 1.0
    counted = Counted(math.ceil(passages * all_of_it), per_500 * read * all_of_it / 500, about, headings)
    _counted[key] = counted
    while len(_counted) > _KEEP_COUNTS:
        _counted.popitem(last=False)
    return counted


def _segments(library: Any, user_id: str, files: Sequence[File], pipeline: Pipeline) -> Iterator[Tuple[Segment, float]]:
    """All there is to cut, each with its share of the whole, about: how long a file is goes by its passages in the library."""
    long = [library._library.documents[file.doc_id]["chunk_count"] for file in files]
    whole = sum(long)
    for file, passages in zip(files, long):
        segments = _with_words(registry.SEGMENTS_OF()(library, file.doc_id, pipeline.cleaning, viewer=user_id))
        chars = sum(len(segment.text) for segment in segments)
        for segment in segments:
            yield segment, passages / whole * len(segment.text) / chars


def _with_words(source: Optional[SourceFile]) -> List[Segment]:
    return [] if source is None else [segment for segment in source.segments if ink(segment.text)]


def _cut(segment: Segment, pipeline: Pipeline, vectorise: Optional[Vectorise]) -> Cuts:
    # Only a cut by meaning asks a model. Every other way does without one being there.
    return registry.CUT_UP()(segment, pipeline.cutting, cast(Vectorise, vectorise))


def text_times(db: Session, files: Sequence[File]) -> Dict[str, int]:
    """When the text of each of these files was stored, by its document, for those of which it was kept."""
    found: Dict[str, int] = {}
    for start in range(0, len(files), 500):
        documents = [file.document for file in files[start:start + 500]]
        rows = db.execute(select(SourceText.document, SourceText.at).where(SourceText.document.in_(documents)))
        found.update({document: at for document, at in rows})
    return found


def _too_many(counted: int, most: int, how: str = "") -> str:
    return (
        f"This way of cutting makes {how}{counted:,} passages of your files, and a trial can hold {most:,}. "
        "Choose larger passages, or fewer files."
    )


def _no_headings(files: int) -> str:
    whose = "your file has none" if files == 1 else f"none of your {files:,} files has any"
    return f"This pipeline cuts by headings, and {whose}. Choose another way of cutting."


class Checked(NamedTuple):
    problems: List[Problem]
    set: Literal["library", "ready", "to_make"]
    passages: int
    seconds: float
    notes: List[Problem] = []


def check(library: Any, user_id: str, pipeline: Pipeline) -> Checked:
    """What is wrong with ``pipeline`` for this account, what is worth knowing, and what its passages would cost. Nothing is
    made or stored."""
    return _checked(library, user_id, pipeline)._replace(notes=store.notes(library, pipeline))


def _checked(library: Any, user_id: str, pipeline: Pipeline) -> Checked:
    problems = store.problems(library, pipeline)
    live: Any = getattr(library, "_library", None)  # a server that is starting may have none
    files = [] if live is None else sets.files_of(live, user_id)
    if set(pipeline.searching.only.documents) - {file.doc_id for file in files}:
        problems.append(Problem("searching.only.documents", NO_SUCH_FILE))
    if store.reads_the_library(library, pipeline):
        return Checked(problems, "library", sum(live.documents[file.doc_id]["chunk_count"] for file in files), 0.0)
    if any(problem.field.startswith(("cleaning", "cutting")) for problem in problems):
        return Checked(problems, "to_make", 0, 0.0)  # there is nothing to cut them with
    key = pipeline.set_key()
    with session_scope() as db:
        state = sets.states(db, user_id, [key]).get(key)
        text_at = text_times(db, files)
    try:
        counted = count(library, user_id, files, pipeline, text_at)
    except Refused as exc:  # there is nothing here to cut a file with
        return Checked([*problems, Problem("cutting", exc.message)], "to_make", 0, 0.0)
    if pipeline.cutting.by == "headings" and files and not counted.headings and not counted.about:
        problems.append(Problem("cutting.by", _no_headings(len(files))))
    most = library.settings.pipelines.passages_per_set
    if most is not None and counted.passages > most:
        problems.append(Problem("cutting.size", _too_many(counted.passages, most, "about " if counted.about else "")))
    made = sum(state.of(file).made for file in files) if state else 0
    if state and all(state.of(file).done for file in files):
        return Checked(problems, "ready", made, 0.0)
    left = max(0.0, 1 - made / counted.passages) if counted.passages else 0.0
    return Checked(problems, "to_make", counted.passages, round(counted.seconds * left, 1))


# --------------------------------------------------------------------------- #
# What one account, and everyone, may have made in a day
# --------------------------------------------------------------------------- #


class _Wait(NamedTuple):
    seconds: int
    why: str


class _Allowance:
    """Takes passages from what there is for today, before they are made, and gives back what was not."""

    def __init__(self, user_id: str, for_the_account: Optional[int], for_everyone: Optional[int]) -> None:
        self._user_id, self._everyone = user_id, for_everyone
        self._account = None if for_the_account is None else Limit(for_the_account, sets.DAY_S)
        self._day: Any = None
        self._windows: List[Any] = []

    def take(self, n: int) -> Optional[_Wait]:
        """None: they are taken. Otherwise nothing is."""
        windows: List[Any] = []
        if self._account is not None:
            taken = ratelimit.take(PASSAGES_MADE, self._account, account=self._user_id, counts_as=n)
            if taken.wait_s:
                return _Wait(taken.wait_s, f"You can have up to {self._account.times:,} trial passages made a day, and today's are used up.")
            windows = taken.counted
        if self._everyone is not None:
            with session_scope() as db:
                fits = spent.take(db, spent.PASSAGES_MADE, n, self._everyone)
            if not fits:
                ratelimit.give_back(windows)
                return _Wait(_until_tomorrow(), (
                    f"The site makes up to {self._everyone:,} trial passages a day for everyone together, and today's are used up."
                ))
        self._windows, self._day = windows, spent._today()
        return None

    def give_back(self, n: int) -> None:
        if n <= 0 or self._day != spent._today():  # what is left of yesterday's is worth nothing today
            return
        ratelimit.give_back([window._replace(counts_as=n) for window in self._windows])
        if self._everyone is not None:
            with session_scope() as db:
                spent.take(db, spent.PASSAGES_MADE, -n)

    def left(self) -> int:
        """How many there are, as things stand. Another server may take them the next moment."""
        left = []
        if self._account is not None:
            left.append(self._account.times - ratelimit.taken(PASSAGES_MADE, self._account, account=self._user_id))
        if self._everyone is not None:
            with session_scope() as db:
                left.append(self._everyone - spent.of_today(db, spent.PASSAGES_MADE))
        return max(0, min(left)) if left else 0


def _until_tomorrow() -> int:
    """Seconds until the next day in UTC, by which it is counted."""
    at = datetime.now(timezone.utc)
    return sets.DAY_S - (at.hour * 3600 + at.minute * 60 + at.second)


# --------------------------------------------------------------------------- #
# One slice
# --------------------------------------------------------------------------- #


class _Stop(Exception):
    """The slice ends here. Why, if a person is to know, is in ``_Slice.wait``."""


class _OutOfTime(_Stop):
    pass


#: How many seconds a piece of work took of late on this server, by what it is.
_took: Dict[str, float] = {}


class _Clock:
    """The time of one slice. A piece of work is begun only if it fits, going by how long the same took of late. The first one
    of a slice is begun in any case, or nothing would ever be done on a slow server."""

    def __init__(self, seconds: float) -> None:
        self.seconds, self.until = seconds, time.monotonic() + seconds
        self._begun = False

    def fits(self, *work: str) -> bool:
        now = time.monotonic()
        if not self._begun and now <= self.until - 2 / 3 * self.seconds:
            return True
        return now + 1.25 * sum(_took.get(one, self.seconds / 3) for one in work) <= self.until

    @contextmanager
    def taking(self, work: str) -> Iterator[None]:
        self._begun = True
        begun = time.monotonic()
        try:
            yield
        finally:
            _took[work] = max(time.monotonic() - begun, 0.8 * _took.get(work, 0.0))


class _InTime:
    """A model that looks at the clock between two handfuls of sentences."""

    def __init__(self, vectorise: Vectorise, until: float) -> None:
        self._vectorise, self._until = vectorise, until
        self.model, self.numbers = vectorise.model, vectorise.numbers

    def __call__(self, texts: Sequence[str], *, of: Literal["passage", "question"] = "passage") -> np.ndarray:
        rows = []
        for start in range(0, len(texts), _SENTENCES):
            if start and time.monotonic() > self._until:
                raise _OutOfTime()
            rows.append(self._vectorise(texts[start:start + _SENTENCES], of=of))
        return np.concatenate(rows) if rows else np.zeros((0, self.numbers), dtype=np.float32)


class _Cut(NamedTuple):
    """A part that is cut and not stored yet."""

    name: str  # what it is made from; ``made_from`` is the stand-in for it
    start: int
    part: Part


@dataclass
class _Marked:
    """A file that this slice is cutting, and how far it is."""

    until: int  # what the mark says
    cut: List[Tuple[str, int]]  # each segment that is cut, by its fingerprint, and how many parts came of it
    parts: int  # how many parts are stored


class _Unmade(NamedTuple):
    """A part that is stored without vectors, marked as being made by this slice."""

    owner: str
    document: str
    n: int
    until: int  # what the mark says
    part: Part


class _Slice:
    def __init__(self, library: Any, user_id: str, pipeline_id: str) -> None:
        self.library, self.user_id, self.pipeline_id = library, user_id, pipeline_id
        self.limits = library.settings.pipelines
        self.clock = _Clock(self.limits.slice_seconds)
        with session_scope() as db:
            saved = store.one(db, user_id, pipeline_id)
        self.pipeline, self.key = saved.pipeline, saved.set_key
        # The version first: should a newer library be taken up between the two, what is written below is looked at twice.
        self.version: Optional[int] = getattr(library, "corpus_version", None)
        self.live: Any = getattr(library, "_library", None)
        self.allowance = _Allowance(user_id, self.limits.passages_per_account_per_day, self.limits.passages_per_day)
        self.vectorise: Optional[Vectorise] = None
        self.wait: Optional[_Wait] = None
        self.busy = False  # another server is at some of what is left
        self.made = 0

    def work(self) -> Made:
        if self.live is None or self.live.problem:
            raise Refused(LIBRARY_UNAVAILABLE, code="library_unavailable", status=503)
        self.files = sets.files_of(self.live, self.user_id)
        if store.reads_the_library(self.library, self.pipeline):
            there = sum(self._in_the_library(file) for file in self.files)
            return Made("ready", there, there)
        problems = store.problems(self.library, self.pipeline)
        if problems:
            raise _cannot(problems[0].message, problems[0].field)
        most = self.limits.sets_per_account
        if not self._begin(most):
            return Made("no_room", 0, 0, why=(
                f"An account can have passages made for {most} way{'' if most == 1 else 's'} of cutting, and you have {most}. "
                "Delete one of those pipelines first, or have it cut like another one."
            ))
        self._forget_files_that_are_gone(ready=False)
        started = time.perf_counter()
        with session_scope() as db:
            self.text_at = text_times(db, self.files)
        state = self._state()
        to_cut = [file for file in self.files if self._to_cut(file, state.of(file))]
        full = self._too_large(state, to_cut)
        if full is not None:
            return full
        try:
            for file in to_cut:
                self._cut_file(file)
            state = self._state() if to_cut else state
            if self._too_large(state, []) is None:
                self._make_vectors(state)
        except _Stop:
            pass
        return self._told(round((time.perf_counter() - started) * 1000))

    # ---- How far it is ---- #

    def _begin(self, most: Optional[int]) -> bool:
        """Note that the account has this set, if it may have one more."""
        with session_scope() as db:
            store.alone(db, self.user_id)
            this = (SavedPipeline.user_id == self.user_id) & (SavedPipeline.id == self.pipeline_id)
            if db.scalar(select(SavedPipeline.set_key).where(this)) != self.key:  # deleted or changed since this slice began
                raise store.none_such()
            has = set(db.scalars(select(PassagePart.set_key).where(
                PassagePart.user_id == self.user_id, PassagePart.document == "", PassagePart.n == WHOLE)))
            if self.key not in has:
                if most is not None and len(has) >= most:
                    return False
                db.add(PassagePart(
                    user_id=self.user_id, set_key=self.key, document="", n=WHOLE, made_from="", start=0, passages=0,
                    used_at=sets.now(), body=self._tally(0, 0),
                ))
        return True

    def _forget_files_that_are_gone(self, ready: bool) -> None:
        """A deleted file takes its rows along, but for unchanged parts of one that a newer version took the place of. Those
        are kept for an hour, to be taken over (``sources.replace``): once the set is ready nobody needs them any more. Not
        while another server knows of more files than this one, and may be at work on a new one."""
        # What is made of files without an owner is pruned by those alone who read them: to anyone else every one would
        # look gone, and the admin's passages would go with a member's slice.
        # Asked first, whether there is such a file or not: see ``Library.readable``. Without one, whoever looks prunes.
        all_theirs = self.live.reads_unowned(self.user_id) or not self.live.shared
        theirs = (self.user_id, SHARED) if all_theirs else (self.user_id,)
        with session_scope() as db:
            _begin_writing(db)
            for owner in theirs:
                known = {file.document for file in self.files if file.owner == owner}
                rows = (PassagePart.user_id == owner) & (PassagePart.set_key == self.key) & (PassagePart.document != "")
                if not ready:
                    rows &= PassagePart.used_at < sets.now() - 60 * 60
                gone = [document for document in db.scalars(select(PassagePart.document).where(rows).distinct()) if document not in known]
                if gone and self._version_now(db) == self.version:
                    sets.remove_free(db, rows & PassagePart.document.in_(gone[:500]))

    def _state(self) -> SetState:
        with session_scope() as db:
            state = sets.states(db, self.user_id, [self.key]).get(self.key)
        if state is None:  # the pipeline was deleted or changed meanwhile
            raise store.none_such()
        return state

    def _in_the_library(self, file: File) -> int:
        return self.live.documents[file.doc_id]["chunk_count"]

    def _too_large(self, state: SetState, to_cut: Sequence[File]) -> Optional[Made]:
        """Whether the set would hold more than one may, looked at before anything is stored or made."""
        most, made = self.limits.passages_per_set, sum(state.of(file).made for file in self.files)
        by_headings = self.pipeline.cutting.by == "headings"
        if to_cut and (most is not None or by_headings):
            counted = count(self.library, self.user_id, self.files, self.pipeline, self.text_at)
            if by_headings and not counted.headings and not counted.about:
                raise _cannot(_no_headings(len(self.files)), "cutting.by")
            if most is not None and counted.passages > most and not counted.about:
                return Made("no_room", made, counted.passages, why=_too_many(counted.passages, most))
        cut = [state.of(file) for file in self.files]
        so_far = sum(one.of for one in cut)
        if most is None or so_far <= most:
            return None
        return Made("no_room", made, so_far, why=_too_many(so_far, most, "" if all(one.made_from for one in cut) else "at least "))

    def _told(self, ms: int) -> Made:
        state = self._state()
        each = [state.of(file) for file in self.files]
        ready, made = all(one.done for one in each), sum(one.made for one in each)
        # Of a file that is not cut yet, as many as the library has of it.
        of = sum(one.of if one.made_from else max(one.of, self._in_the_library(file)) for one, file in zip(each, self.files))
        finished = self._add_to_the_tally(ms, ready)
        if ready:
            self._forget_files_that_are_gone(ready=True)
            return Made("ready", made, made, finished=finished)
        full = self._too_large(state, [])
        if full is not None:
            return full
        if self.wait is not None:
            return Made("wait", made, of, self.wait.seconds, f"{self.wait.why} Yours stay at {made:,} of {of:,} and go on tomorrow.")
        if self.busy and not self.made:
            return Made("wait", made, of, 3, "These passages are being made already, in another window or on another device.")
        return Made("making", made, of)

    def _add_to_the_tally(self, ms: int, ready: bool) -> Optional[Tuple[int, int]]:
        """Add this slice to what was made since the set was last ready. When it is ready that is told, for the count of
        how the site is used, and begins anew."""
        if not self.made and not ready:
            return None
        row = sets.of_a_set(self.user_id, self.key)
        with session_scope() as db:
            db.execute(update(PassagePart).where(row).values(used_at=sets.now()))  # a write, so nobody comes in between
            n, before = sets.open_tally(self.user_id, self.key, db.scalar(select(PassagePart.body).where(row)))
            n, ms = n + self.made, before + ms
            if n:
                db.execute(update(PassagePart).where(row).values(body=self._tally(0, 0) if ready else self._tally(n, ms)))
        return (n, ms) if ready and n else None

    def _tally(self, n: int, ms: int) -> bytes:
        return sets.close_tally(self.user_id, self.key, n, ms)

    # ---- What has to be true when words are written ---- #

    def _version_now(self, db: Session) -> Optional[int]:
        """That of the stored files. It stays so until this transaction ends: whoever adds or deletes one waits."""
        if self.version is None:
            return None
        return db.scalar(select(AppState.version).where(AppState.key == CORPUS).with_for_update(read=True)) or 0

    def _hold(self, db: Session, file: File) -> None:
        """Keep the account, its set and the file from going until this transaction ends, or stop if one is gone."""
        _begin_writing(db)
        hold_account(db, self.user_id)
        if db.scalar(select(PassagePart.used_at).where(sets.of_a_set(self.user_id, self.key))) is None:
            raise store.none_such()
        if self._version_now(db) != self.version:  # some file came or went: was it this one?
            first = self.live.passages_of(file.doc_id)[0]["chunk_id"]
            stored_as = [first, *sets.stand_ins([first]).values()]
            if db.scalar(select(Chunk.position).where(Chunk.chunk_id.in_(stored_as)).limit(1)) is None:
                raise _Stop()
        elif self.version is None and self.library.document(file.doc_id) is None:
            raise _Stop()

    @property
    def _lease_s(self) -> int:
        """How long what is marked stays with whoever marked it: longer than a slice, and not for good if that breaks off."""
        return int(2 * self.limits.slice_seconds) + 15

    # ---- 1. Cutting ---- #

    def _to_cut(self, file: File, state: FileState) -> bool:
        """Not cut yet, or from an older text than the one that is there now."""
        return not state.made_from or state.text_at != self.text_at.get(file.document, 0)

    def _rows_of(self, file: File) -> Any:
        return (PassagePart.user_id == file.owner) & (PassagePart.set_key == self.key) & (PassagePart.document == file.document)

    def _cut_file(self, file: File) -> None:
        """Cut what is not cut of ``file``, and store it. Raises :class:`_Stop` when the slice is over."""
        by = f"cutting by {self.pipeline.cutting.by}"
        if not self.clock.fits("reading", by):
            raise _OutOfTime()
        marked = self._mark(file)
        if marked is None:
            self.busy = True
            return
        waiting: List[_Cut] = []
        whole = False
        try:
            with self.clock.taking("reading"):
                source = registry.SEGMENTS_OF()(self.library, file.doc_id, self.pipeline.cleaning, viewer=self.user_id)
            segments = _with_words(source)
            texts = [_fingerprint(segment) for segment in segments]
            if [text for text, _ in marked.cut] != texts[:len(marked.cut)]:
                self._cut_anew(file, marked)
            for number, (segment, text) in enumerate(list(zip(segments, texts))[len(marked.cut):]):
                if number and not self.clock.fits(by):
                    raise _OutOfTime()
                with self.clock.taking(by):
                    cuts = self._cut_segment(segment)
                parts = self._parts_of(segment, cuts, self._name_of(file.doc_id))
                waiting += parts
                marked.cut.append((text, len(parts)))
                if self.pipeline.cutting.by == "meaning" or len(waiting) * PART >= _WAIT_AT_MOST:
                    self._store(file, marked, waiting)
                    waiting = []
            self._store(file, marked, waiting)
            waiting = []
            whole = self._store_whole(file, marked, source, segments)
        finally:
            if not whole:
                try:
                    self._store(file, marked, waiting)
                finally:
                    self._unmark([(file.owner, file.document, WHOLE, marked.until)])

    def _mark(self, file: File) -> Optional[_Marked]:
        """Mark the file as being cut by this server. None if another one is at it or has done it."""
        now, until = sets.now(), sets.now() + self._lease_s
        head = self._rows_of(file) & (PassagePart.n == WHOLE)
        with session_scope() as db:
            self._hold(db, file)
            begun = {
                "user_id": file.owner, "set_key": self.key, "document": file.document, "n": WHOLE, "made_from": "", "start": 0,
                "passages": 0, "used_at": until, "body": sets.close_head(file.owner, self.key, file.document, sets.Head()),
            }
            if _count(db.execute(_insert(db)(PassagePart).values(**begun).on_conflict_do_nothing())):
                return _Marked(until, [], 0)
            nobody_is_at_it = (PassagePart.made_from == "") & (PassagePart.used_at <= now)
            from_an_older_text = (PassagePart.made_from != "") & (PassagePart.start != self.text_at.get(file.document, 0))
            again = update(PassagePart).where(head, nobody_is_at_it | from_an_older_text)
            if not _count(db.execute(again.values(made_from="", used_at=until))):
                return None
            known = sets.open_head(file.owner, self.key, file.document, db.scalar(select(PassagePart.body).where(head)))
        return _Marked(until, list(known.cut), sum(parts for _, parts in known.cut))

    def _unmark(self, rows: Sequence[Tuple[str, str, int, int]]) -> None:
        """Let others go on with these, each in a transaction of its own, so that it waits for nobody with another in hand."""
        for owner, document, n, until in rows:
            with session_scope() as db:
                db.execute(update(PassagePart).where(
                    PassagePart.user_id == owner, PassagePart.set_key == self.key, PassagePart.document == document,
                    PassagePart.n == n, PassagePart.used_at == until,
                ).values(used_at=sets.now()))

    def _name_of(self, doc_id: str) -> Optional[str]:
        return self.live.documents[doc_id]["document_name"]

    def _cut_anew(self, file: File, marked: _Marked) -> None:
        """What is stored of the file is of another text than there is now, so none of it is kept."""
        with session_scope() as db:
            self._hold(db, file)
            db.execute(delete(PassagePart).where(self._rows_of(file), PassagePart.n >= 0))
            db.execute(update(PassagePart).where(self._rows_of(file), PassagePart.n == WHOLE).values(
                passages=0, body=sets.close_head(file.owner, self.key, file.document, sets.Head())))
        marked.cut.clear()
        marked.parts = 0

    def _cut_segment(self, segment: Segment) -> Cuts:
        if self.pipeline.cutting.by != "meaning":
            return _cut(segment, self.pipeline, None)
        model, worth = _InTime(self._model(), self.clock.until), as_passages(len(segment.text))
        self.wait = self.allowance.take(worth)
        if self.wait is not None:
            raise _Stop()
        begun_early = time.monotonic() < self.clock.until - 0.8 * self.clock.seconds
        try:
            return _cut(segment, self.pipeline, model)
        except _OutOfTime:  # what it read was read, and stays counted
            if not begun_early:
                raise  # the next slice has more time for it
            raise _cannot(
                "This server is too slow to cut your files where the subject changes. Choose another way of cutting.", "cutting.by",
            ) from None
        except Exception:
            self.allowance.give_back(worth)
            raise

    def _parts_of(self, segment: Segment, cuts: Cuts, file_name: Optional[str]) -> List[_Cut]:
        """The passages of one segment, some in each part, with places that count from where the part begins."""
        most = min(PART, self.limits.slice_passages)
        parts, here = [], []
        for number, piece in enumerate(cuts.pieces, 1):
            here.append(in_place(segment, piece))
            if len(here) < most and number < len(cuts.pieces) and not _ends_a_part(piece):
                continue
            start = here[0].start
            used = sorted({one.large for one in here if one.large is not None})
            parts.append(_Cut(_made_from(self._read_by_the_model(here, file_name)), start, Part(
                segment.page,
                tuple(_from(start, one)._replace(large=None if one.large is None else used.index(one.large)) for one in here),
                tuple(_from(start, in_place(segment, cuts.larges[large])) for large in used),
            )))
            here = []
        return parts

    def _read_by_the_model(self, pieces: Sequence[Piece], file_name: Optional[str]) -> List[str]:
        in_front = self.pipeline.vectors.in_front
        return [registry.IN_FRONT()(piece, file_name, self.pipeline.vectors) if in_front else piece.text for piece in pieces]

    def _store(self, file: File, marked: _Marked, cut: List[_Cut]) -> None:
        """Store these parts behind those that are there. One that says what another part of this set says, in an earlier
        version of the file for instance, is taken over with its vectors."""
        if not cut:
            return
        names, first = sets.stand_ins(one.name for one in cut), marked.parts
        with session_scope() as db:
            self._hold(db, file)
            head = update(PassagePart).where(self._rows_of(file), PassagePart.n == WHOLE, PassagePart.used_at == marked.until)
            if not _count(db.execute(head.values(
                passages=PassagePart.passages + sum(len(one.part.pieces) for one in cut),
                body=sets.close_head(file.owner, self.key, file.document, sets.Head(cut=tuple(marked.cut))),
            ))):
                raise _Stop()  # this slice took so long that another server has gone on with the file
            known = self._made_before(db, file.owner, list(names.values()))
            rows = []
            for n, one in enumerate(cut, first):
                vectors = known.get(names[one.name])
                part = one.part.with_vectors(vectors)
                rows.append({
                    "user_id": file.owner, "set_key": self.key, "document": file.document, "n": n, "made_from": names[one.name],
                    "start": one.start, "passages": 0 if vectors is None else len(part.pieces), "used_at": sets.now(),
                    "body": sets.close_part(file.owner, self.key, file.document, n, part),
                })
            db.execute(PassagePart.__table__.insert(), rows)  # type: ignore[attr-defined]
        marked.parts += len(cut)

    def _made_before(self, db: Session, owner: str, names: List[str]) -> Dict[str, np.ndarray]:
        """The vectors of those of these parts that the set has already, by what they were made from."""
        found: Dict[str, np.ndarray] = {}
        for start in range(0, len(names), 500):
            rows = db.execute(
                select(PassagePart.document, PassagePart.n, PassagePart.made_from, PassagePart.body)
                .where(PassagePart.user_id == owner, PassagePart.set_key == self.key, PassagePart.n >= 0, PassagePart.passages > 0)
                .where(PassagePart.made_from.in_(names[start:start + 500]))
            )
            for document, n, made_from, body in rows:
                part = None if made_from in found else sets.open_part(owner, self.key, document, n, body)
                if part is not None and part.vectors is not None:
                    found[made_from] = part.vectors
        return found

    def _store_whole(self, file: File, marked: _Marked, source: Optional[SourceFile], segments: Sequence[Segment]) -> bool:
        """Note that all of the file is cut, and what is known of it."""
        name = _made_from([str([segment.page for segment in segments]), *(text for text, _ in marked.cut)])
        facts = {**(source.facts if source else {}), "name": self._name_of(file.doc_id)}
        with session_scope() as db:
            self._hold(db, file)
            head = update(PassagePart).where(self._rows_of(file), PassagePart.n == WHOLE, PassagePart.used_at == marked.until)
            return bool(_count(db.execute(head.values(
                made_from=sets.stand_ins([name])[name], start=self.text_at.get(file.document, 0), used_at=sets.now(),
                body=sets.close_head(file.owner, self.key, file.document, sets.Head(facts, tuple(marked.cut))),
            ))))

    # ---- 2. Vectors ---- #

    def _model(self) -> Vectorise:
        if self.vectorise is None:
            self.vectorise = registry.VECTORISE()(self.pipeline.vectors.model)
        return self.vectorise

    def _make_vectors(self, state: SetState) -> None:
        """Make those of the next parts, as many as fit into the slice and into the day."""
        a_part = f"vectors by {self.pipeline.vectors.model}"
        if not self.clock.fits(a_part):
            return
        parts = self._mark_parts(state)
        self.busy = self.busy or not parts
        done = taken = 0
        try:
            sizes = [len(one.part.pieces) for one in parts]
            fit = self._take(sizes)
            taken = sum(sizes[:fit])
            for one in parts[:fit]:
                if done and not self.clock.fits(a_part):
                    break
                with self.clock.taking(a_part):
                    self._give_vectors(one)
                done += 1
        finally:
            self.allowance.give_back(taken - sum(len(one.part.pieces) for one in parts[:done]))
            self._unmark([(one.owner, one.document, one.n, one.until) for one in parts[done:]])

    def _mark_parts(self, state: SetState) -> List[_Unmade]:
        """The next parts without vectors that no other server is at, as many as a slice may make, marked as being made here. One
        file after the other, in the order of the library: so some are there to be searched, and which ones hangs on nothing else."""
        now, until, room = sets.now(), sets.now() + self._lease_s, self.limits.slice_passages
        waiting = [file for file in self.files if state.of(file).left]
        parts: List[_Unmade] = []
        with session_scope() as db:
            _begin_writing(db)
            for start in range(0, len(waiting), _FILES_AT_ONCE):
                here = {(file.owner, file.document): place for place, file in enumerate(waiting[start:start + _FILES_AT_ONCE])}
                free = (
                    select(PassagePart.user_id, PassagePart.document, PassagePart.n, PassagePart.body)
                    .where(PassagePart.set_key == self.key, PassagePart.user_id.in_((self.user_id, SHARED)))
                    .where(PassagePart.document.in_([document for _, document in here]))
                    .where(PassagePart.n >= 0, PassagePart.passages == 0, PassagePart.used_at <= now)
                    .order_by(case({document: place for (_, document), place in here.items()}, value=PassagePart.document), PassagePart.n)
                    .limit(max(1, self.limits.slice_passages // PART))
                    .with_for_update(skip_locked=True)
                )
                while room > 0:  # a page can be shorter than a part, so one look need not fill the slice
                    rows = db.execute(free).all()
                    for owner, document, n, body in rows:
                        part = sets.open_part(owner, self.key, document, n, body) if (owner, document) in here else None
                        room -= 0 if part is None else len(part.pieces)
                        if room < 0 and parts:
                            break
                        row = (PassagePart.user_id == owner) & (PassagePart.set_key == self.key) & (PassagePart.document == document)
                        db.execute(update(PassagePart).where(row, PassagePart.n == n).values(used_at=until))
                        if part is not None:  # else it was sealed with another key
                            parts.append(_Unmade(owner, document, n, until, part))
                    if not rows:
                        break
        return parts

    def _take(self, sizes: List[int]) -> int:
        """Count the passages of as many of the parts as there is room for today, from the first on, and say how many. If that
        is not all, ``wait`` says why."""
        while sizes:
            wait = self.allowance.take(sum(sizes))
            if wait is None:
                break
            self.wait = wait
            sizes = sizes[:-1]
            left = self.allowance.left()
            while sum(sizes) > left:
                sizes = sizes[:-1]
        return len(sizes)

    def _give_vectors(self, one: _Unmade) -> None:
        name = next(self._name_of(file.doc_id) for file in self.files if file.document == one.document)
        part = one.part.with_vectors(self._model()(self._read_by_the_model(one.part.pieces, name), of="passage"))
        with session_scope() as db:
            _begin_writing(db)
            hold_account(db, self.user_id)
            row = (PassagePart.user_id == one.owner) & (PassagePart.set_key == self.key) & (PassagePart.document == one.document)
            stored = db.execute(update(PassagePart).where(row, PassagePart.n == one.n, PassagePart.passages == 0).values(
                passages=len(part.pieces), used_at=sets.now(), body=sets.close_part(one.owner, self.key, one.document, one.n, part),
            ))
            if _count(stored):  # else the file or the pipeline was deleted meanwhile, and nothing of it is to come back
                self.made += len(part.pieces)


def _cannot(message: str, field: str) -> Refused:
    return Refused(message, code="cannot_be_made", details={"field": field})


def _fingerprint(segment: Segment) -> str:
    """Of all that the cut of a segment hangs on, but where in the file it stands: to see that it is cut already."""
    moved = [[at, there - segment.start] for at, there in segment.moved]
    said = json.dumps([segment.kind, segment.headings, segment.inside, moved, segment.text])
    return hashlib.sha256(said.encode("ascii")).hexdigest()[:16]


def _made_from(texts: Sequence[str]) -> str:
    """The name of what a model reads: with the same one, it gives the same vectors."""
    return hashlib.sha256(json.dumps([_FORMAT, *texts]).encode("ascii")).hexdigest()


def _ends_a_part(piece: Piece) -> bool:
    """Whether a part ends behind this passage, though there is room in it: one in eight does, by its words. After a change
    in the middle of a page the parts behind it then soon begin where they did before, and are taken over."""
    return hashlib.sha256(piece.text.encode("utf-8", "surrogatepass")).digest()[0] % 8 == 0


def _from(start: int, piece: Piece) -> Piece:
    return piece._replace(start=piece.start - start, end=piece.end - start)


# --------------------------------------------------------------------------- #
# The database
# --------------------------------------------------------------------------- #


def _begin_writing(db: Session) -> None:
    """SQLite has no row locks but lets one transaction write at a time, from its first write on. This one touches nothing."""
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(PassagePart).where(false()).values(passages=0))


def _insert(db: Session) -> Any:
    return postgresql.insert if db.get_bind().dialect.name == "postgresql" else sqlite.insert


def _count(result: Any) -> int:
    return cast(CursorResult[Any], result).rowcount
