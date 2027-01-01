"""
The sets of passages that pipelines search: how they lie in the table ``passage_parts``, and as they are read from it.

A set is what one side of the files (``Pipeline.set_key``) makes of all files that an account may read. Its rows go by
whose file they are made from, so the passages of a file without an owner are there once for all who read it. ``n`` says
what a row is:

* :data:`WHOLE` with no ``document``: that this account has the set. It counts for the bound on sets, and everything that
  is written for the set is written only while it is there.
* :data:`WHOLE` with a ``document``: a file. ``made_from`` is empty until all of it is cut, and until then ``used_at`` says
  how long a server that is at it may take. ``passages`` is how many it was cut into, ``start`` when the text it was cut
  from was stored (0: that was never kept), and the body is a :class:`Head`.
* from 0: a part, up to :data:`PART` passages. It is written as soon as the file is cut, with ``passages`` 0 and no
  vectors in its body. Until they are there ``used_at`` says how long a server that makes them may take.

So a stop at any moment loses at most the part that was in work, and what a set still lacks is one question to the table.

A search never reads a file that the library does not have: a set is put together from the library's own list of files
each time, so that a deleted one is left out at once, wherever its rows are.
"""

from __future__ import annotations

import json
import struct
import threading
import time
import weakref
from collections import OrderedDict
from dataclasses import dataclass, field, replace
from typing import (
    Any,
    Callable,
    Collection,
    Dict,
    FrozenSet,
    Iterable,
    Iterator,
    List,
    Mapping,
    NamedTuple,
    Optional,
    Sequence,
    Set,
    Tuple,
)

import numpy as np
from sqlalchemy import and_, case, delete, func, or_, select, tuple_, update
from sqlalchemy.orm import Session

from src.db.models import PassagePart, SavedPipeline, User
from src.db.session import session_scope
from src.identity import compute_chunk_id, parts_of
from src.logging_setup import get_logger, why_not
from src.pipelines import registry
from src.pipelines.contracts import PassageSet, Piece, Refused, SourceFile, ink
from src.pipelines.keeping import closed, closed_bytes, opened, opened_bytes
from src.pipelines.spec import Cleaning, Pipeline
from src.rag_pipeline import VECTORS_UNREADABLE, Library
from src.sealing import passage_sealer

logger = get_logger(__name__)

#: In ``n``: a row for all of a file or, without a document, for all of a set.
WHOLE = -1
#: How many passages one part holds at most. As many as the model takes at once: what is done between two looks at the
#: clock, and what is lost by a stop in the middle.
PART = 8
#: In ``user_id``: a file without an owner. Everyone's where nobody signs in, the admin's where people have accounts.
SHARED = ""

DAY_S = 24 * 60 * 60
#: Rows are looked for by so many names in one statement.
_AT_ONCE = 500
_BODY = "passage_parts.body"


def now() -> int:
    """Tests replace it."""
    return int(time.time())


# --------------------------------------------------------------------------- #
# Files, and what stands in a row
# --------------------------------------------------------------------------- #


class File(NamedTuple):
    doc_id: str
    owner: str  # :data:`SHARED`, or the account
    document: str  # what stands in the table for ``doc_id``


def naming() -> Callable[[str], str]:
    """``keeping.stand_in``, with the key worked out once for all that are asked of it."""
    sealer = passage_sealer()
    return str if sealer is None else sealer.row_id


def stand_ins(names: Iterable[str]) -> Dict[str, str]:
    named = naming()
    return {name: named(name) for name in names}


def files_of(library: Library, user_id: str) -> List[File]:
    """The files that the account may read (``Library.readable``): its own and, for the admin or where nobody signs in,
    those without an owner, in the order in which they were added. No other is looked at."""
    mine = library.owned.get(user_id, frozenset())
    readable = library.readable(user_id)
    ids = sorted(library.documents if readable is None else readable, key=lambda doc_id: library._rows[doc_id][0])
    names = stand_ins(ids)
    return [File(doc_id, user_id if doc_id in mine else SHARED, names[doc_id]) for doc_id in ids]


@dataclass(frozen=True)
class Part:
    """What the body of a part holds. Its places count from where the part begins (``PassagePart.start``), so that it
    can be taken over by a file in which it begins somewhere else."""

    page: Optional[int]
    pieces: Tuple[Piece, ...]  # ``large`` counts in ``larges``
    larges: Tuple[Piece, ...] = ()
    vectors: Optional[np.ndarray] = None

    def with_vectors(self, vectors: Optional[np.ndarray]) -> Part:
        return self if vectors is None else replace(self, vectors=vectors)

    def packed(self) -> bytes:
        said = json.dumps({
            "page": self.page, "pieces": self.pieces, "larges": [large[:3] for large in self.larges],
        }, ensure_ascii=False, separators=(",", ":")).encode("utf-8", "surrogatepass")
        # Half as many bits change how alike two are by 0.00003 at most.
        return struct.pack("<I", len(said)) + said + (b"" if self.vectors is None else self.vectors.astype("<f2").tobytes())

    @classmethod
    def unpacked(cls, data: bytes) -> Part:
        size = struct.unpack_from("<I", data)[0] + 4
        said = json.loads(data[4:size].decode("utf-8", "surrogatepass"))
        pieces = tuple(Piece(text, start, end, tuple(under), large) for text, start, end, under, large in said["pieces"])
        vectors = np.frombuffer(data, dtype="<f2", offset=size).reshape(len(pieces), -1) if len(data) > size else None
        return cls(said["page"], pieces, tuple(Piece(*large) for large in said["larges"]), vectors)


def _row(user_id: str, set_key: str, document: str, n: int) -> str:
    return f"{user_id}:{set_key}:{document}:{n}"


def close_part(user_id: str, set_key: str, document: str, n: int, part: Part) -> bytes:
    return closed_bytes(_row(user_id, set_key, document, n), _BODY, part.packed())


def open_part(user_id: str, set_key: str, document: str, n: int, body: bytes) -> Optional[Part]:
    """None if it does not open: it was sealed with another key."""
    data = opened_bytes(_row(user_id, set_key, document, n), _BODY, body)
    return None if data is None else Part.unpacked(data)


class Head(NamedTuple):
    """What the row for all of a file holds beside its columns."""

    facts: Mapping[str, Any] = {}  # as in ``PassageSet.facts``, once all of the file is cut
    cut: Tuple[Tuple[str, int], ...] = ()  # the segments that are cut, by their words, and how many parts came of each


def close_head(user_id: str, set_key: str, document: str, head: Head) -> bytes:
    return closed(_row(user_id, set_key, document, WHOLE), _BODY, head)


def open_head(user_id: str, set_key: str, document: str, body: Optional[bytes]) -> Head:
    said = opened(_row(user_id, set_key, document, WHOLE), _BODY, body) if body else None
    return Head() if said is None else Head(said[0], tuple((text, parts) for text, parts in said[1]))


def close_tally(user_id: str, set_key: str, n: int, ms: int) -> bytes:
    """What the row of a set holds: how many passages were made since it was last ready, and how long that took."""
    return closed(_row(user_id, set_key, "", WHOLE), _BODY, [n, ms])


def open_tally(user_id: str, set_key: str, body: Optional[bytes]) -> Tuple[int, int]:
    n, ms = (opened(_row(user_id, set_key, "", WHOLE), _BODY, body) if body else None) or (0, 0)
    return n, ms


def of_a_set(user_id: str, set_key: str) -> Any:
    """The row that says that the account has the set."""
    return and_(
        PassagePart.user_id == user_id, PassagePart.set_key == set_key, PassagePart.document == "", PassagePart.n == WHOLE,
    )


# --------------------------------------------------------------------------- #
# How far a set is
# --------------------------------------------------------------------------- #


class FileState(NamedTuple):
    """How far one file of a set is, from its rows."""

    made_from: str = ""  # empty: not all of it is cut
    text_at: int = 0
    of: int = 0  # passages, once all of it is cut
    made: int = 0  # those with a vector
    left: int = 0  # parts without
    used_at: int = 0

    @property
    def done(self) -> bool:
        return bool(self.made_from) and not self.left


NOT_BEGUN = FileState()


class SetState(NamedTuple):
    used_at: int  # when it was last searched
    files: Dict[Tuple[str, str], FileState]  # by whose the file is, and its document

    def of(self, file: File) -> FileState:
        return self.files.get((file.owner, file.document), NOT_BEGUN)


def states(db: Session, user_id: str, set_keys: Collection[str]) -> Dict[str, SetState]:
    """Those of the sets that the account has. That the shared files of another set are made already, for somebody else, is
    not said."""
    if not set_keys:
        return {}
    whole = PassagePart.n == WHOLE

    def of_the_file(column: Any, otherwise: Any) -> Any:
        return func.max(case((whole, column), else_=otherwise))

    rows = db.execute(
        select(
            PassagePart.set_key, PassagePart.user_id, PassagePart.document,
            of_the_file(PassagePart.made_from, ""), of_the_file(PassagePart.start, 0), of_the_file(PassagePart.passages, 0),
            func.sum(case((whole, 0), else_=PassagePart.passages)),
            func.sum(case((and_(~whole, PassagePart.passages == 0), 1), else_=0)),
            func.max(PassagePart.used_at),
        )
        .where(PassagePart.set_key.in_(set_keys), PassagePart.user_id.in_((user_id, SHARED)))
        .group_by(PassagePart.set_key, PassagePart.user_id, PassagePart.document)
    ).all()
    found = {row[0]: SetState(row[8], {}) for row in rows if row[1] == user_id and row[2] == ""}
    for set_key, owner, document, *state in rows:
        if set_key in found and document:
            found[set_key].files[owner, document] = FileState._make(state)
    return found


# --------------------------------------------------------------------------- #
# What goes
# --------------------------------------------------------------------------- #


def _free(rows: Any) -> Any:
    """Those of ``rows`` that no other transaction has in hand (Postgres). A statement over many rows then waits for nobody,
    so it cannot be one of two that wait for each other. For what can as well be done the next time."""
    key = (PassagePart.user_id, PassagePart.set_key, PassagePart.document, PassagePart.n)
    return tuple_(*key).in_(select(*key).where(rows).correlate(None).with_for_update(skip_locked=True))


def remove_free(db: Session, rows: Any) -> int:
    done = db.execute(delete(PassagePart).where(_free(rows)), execution_options={"synchronize_session": False})
    return done.rowcount  # type: ignore[attr-defined]


def let_go(db: Session, user_id: str, set_key: str) -> None:
    """Remove a set that the account has no pipeline for any more, and what was made of shared files if nobody else has
    one either. In the transaction that changed the pipelines."""
    anyones = select(SavedPipeline.id).where(SavedPipeline.set_key == set_key)
    db.execute(delete(PassagePart).where(
        PassagePart.user_id == user_id, PassagePart.set_key == set_key, ~anyones.where(SavedPipeline.user_id == user_id).exists(),
    ))
    db.execute(delete(PassagePart).where(PassagePart.user_id == SHARED, PassagePart.set_key == set_key, ~anyones.exists()))


def forget_files(db: Session, doc_ids: Collection[str]) -> None:
    """Remove all that was made of these files, for whatever set: one statement (for each 500 of them)."""
    documents = list(stand_ins(doc_ids).values())
    for start in range(0, len(documents), _AT_ONCE):
        db.execute(delete(PassagePart).where(PassagePart.document.in_(documents[start:start + _AT_ONCE])))


def sweep(db: Session, unused_days: Optional[int]) -> int:
    """Remove what nobody will miss: sets that were not searched for so many days, those of accounts that are gone (a
    version from before there were sets deletes an account without them) and those without a pipeline."""
    theirs = and_(SavedPipeline.set_key == PassagePart.set_key, SavedPipeline.user_id == PassagePart.user_id)
    gone = [
        and_(PassagePart.user_id != SHARED, PassagePart.user_id.not_in(select(User.id))),
        and_(PassagePart.user_id != SHARED, ~select(SavedPipeline.id).where(theirs).exists()),
        and_(PassagePart.user_id == SHARED, ~select(SavedPipeline.id).where(SavedPipeline.set_key == PassagePart.set_key).exists()),
    ]
    if unused_days is not None:
        gone.append(PassagePart.used_at < now() - unused_days * DAY_S)
    return remove_free(db, or_(*gone))


#: How often each process looks for what can go.
SWEEP_EVERY_S = 60 * 60
_next_sweep = 0.0


def sweep_if_due(unused_days: Optional[int]) -> None:
    """In a transaction of its own, and never the reason that something else fails."""
    global _next_sweep
    if time.monotonic() < _next_sweep:
        return
    _next_sweep = time.monotonic() + SWEEP_EVERY_S
    try:
        with session_scope() as db:
            gone = sweep(db, unused_days)
        if gone:
            logger.info("Removed %d rows of sets of passages that nobody uses", gone)
    except Exception as exc:
        logger.warning("Sets of passages that nobody uses could not be removed: %s", why_not(exc))


# --------------------------------------------------------------------------- #
# In memory
# --------------------------------------------------------------------------- #


@dataclass
class _Block:
    """The passages of one file, as a set is put together from them."""

    texts: List[str] = field(default_factory=list)
    vectors: List[np.ndarray] = field(default_factory=list)
    places: List[Tuple[int, int]] = field(default_factory=list)
    pages: List[Optional[int]] = field(default_factory=list)
    headings: List[Tuple[str, ...]] = field(default_factory=list)
    facts: List[Dict[str, Any]] = field(default_factory=list)
    larges: List[str] = field(default_factory=list)
    large_places: List[Tuple[int, int]] = field(default_factory=list)
    large_of: List[int] = field(default_factory=list)


class _Held(NamedTuple):
    signature: Any  # what it was put together from: another one, and it is done again
    passages: PassageSet
    blocks: Dict[Any, _Block]  # of the files, so that only new ones are read
    documents: FrozenSet[str]
    takes: int  # bytes, about


class PassageSets:
    """The sets that a running server has at hand, up to ``pipelines.memory_mb``, the least used out first."""

    def __init__(self) -> None:
        self._held: OrderedDict[Tuple[Any, ...], _Held] = OrderedDict()
        self._lock = threading.Lock()  # guards the dictionary, for moments
        self._building = threading.Lock()  # one at a time: it is all processor time, and two would do the same twice

    def of_the_library(self, library: Any, live: Library, viewer: Any, may_read: Optional[FrozenSet[str]]) -> PassageSet:
        """The library's own passages, of the files ``may_read`` alone (None: of all): neither what is read for it nor how
        long that takes hangs on what other people have stored. ``viewer`` is who may read them: each has one of these."""
        documents = live.documents.keys() if may_read is None else may_read & live.documents.keys()
        rows = sorted(row for doc_id in documents for row in live._rows[doc_id])
        records = [live.records[row] for row in rows]
        others = live.words_only & documents
        signature = (tuple(record["chunk_id"] for record in records), others, library.embedder.model_name)
        return self._get(
            library, live, ("library", viewer), signature, lambda _: (_from_the_library(library, live, viewer, records, others), {}),
        )

    def made(self, library: Any, live: Library, user_id: str, pipeline: Pipeline) -> Optional[PassageSet]:
        """The set that ``pipeline`` searches, as far as it is made, in the order of the library's files. None if the account
        does not have it."""
        set_key = pipeline.set_key()
        with session_scope() as db:
            state = states(db, user_id, [set_key]).get(set_key)
            if state is None:
                return None
            if now() - state.used_at > DAY_S:
                touch(db, user_id, set_key)
        files = files_of(live, user_id)
        done = {file: state.of(file) for file in files if state.of(file).done}
        missing = frozenset(file.doc_id for file in files if file not in done)
        signature = (tuple((file, state.made_from) for file, state in done.items()), missing)

        def build(blocks: Dict[Any, _Block]) -> Tuple[PassageSet, Dict[Any, _Block]]:
            here = {(file, state.made_from): blocks.get((file, state.made_from)) for file, state in done.items()}
            here.update(_read(user_id, set_key, [of for of, block in here.items() if block is None]))
            read = {of: block for of, block in here.items() if block is not None}  # one that does not open is not there
            unread = {file.doc_id for (file, _), block in here.items() if block is None}
            return _put_together(read, missing | unread, pipeline.vectors.model), read

        return self._get(library, live, (user_id, set_key), signature, build)

    def drop(self, user_id: str, set_key: str) -> None:
        with self._lock:
            self._held.pop((user_id, set_key), None)

    def _get(self, library: Any, live: Library, key: Tuple[Any, ...], signature: Any, build: Any) -> PassageSet:
        def held() -> Optional[PassageSet]:
            with self._lock:
                self._forget_what_is_gone(live)
                has = self._held.get(key)
                if has is None or has.signature != signature:
                    return None
                self._held.move_to_end(key)
                return has.passages

        found = held()
        if found is not None:
            return found
        with self._building:
            found = held()
            if found is not None:
                return found
            with self._lock:
                before = self._held.get(key)
            passages, blocks = build(before.blocks if before else {})
            with self._lock:
                self._held[key] = _Held(signature, passages, blocks, frozenset(passages.documents.tolist()), _size_of(passages))
                self._held.move_to_end(key)
                room = library.settings.pipelines.memory_mb * 2**20
                while len(self._held) > 1 and sum(one.takes for one in self._held.values()) > room:
                    self._held.popitem(last=False)
        return passages

    def _forget_what_is_gone(self, live: Library) -> None:
        """The words of a deleted file go out of memory too, with whichever sets hold them, whoever searches next."""
        for key in [key for key, held in self._held.items() if not held.documents <= live.documents.keys()]:
            del self._held[key]


_of_a_library: weakref.WeakKeyDictionary[Any, PassageSets] = weakref.WeakKeyDictionary()
_first = threading.Lock()


def sets_of(library: Any) -> PassageSets:
    """Those that this server keeps for ``library``, a :class:`src.rag_pipeline.RAGPipeline`."""
    with _first:
        return _of_a_library.setdefault(library, PassageSets())


def touch(db: Session, user_id: str, set_key: str) -> None:
    """Note that the set is in use, the shared files' part of it too. Not of what is being made: there it means something else."""
    made = or_(PassagePart.document == "", and_(PassagePart.n == WHOLE, PassagePart.made_from != ""),
               and_(PassagePart.n >= 0, PassagePart.passages > 0))
    rows = and_(PassagePart.set_key == set_key, PassagePart.user_id.in_((user_id, SHARED)), made)
    db.execute(update(PassagePart).where(_free(rows)).values(used_at=now()), execution_options={"synchronize_session": False})


def _size_of(passages: PassageSet) -> int:
    words = sum(map(len, passages.texts)) + sum(map(len, passages.larges))
    return passages.vectors.nbytes + 4 * words + 1000 * len(passages)  # its words are indexed too, and each has its facts


class _NoWords:
    """The word index of a set without passages."""

    def scores(self, question: str, rows: np.ndarray, k1: float, b: float) -> np.ndarray:
        return np.zeros(0)


def _set_of(
    texts: List[str], vectors: np.ndarray, places: List[Tuple[int, int]], documents: List[str], **others: Any,
) -> PassageSet:
    return PassageSet(
        texts=texts, vectors=vectors, places=np.array(places, dtype=np.int64).reshape(-1, 2),
        documents=np.array(documents, dtype=object), words=registry.WORD_INDEX()(texts) if texts else _NoWords(), **others,
    )


def _read(user_id: str, set_key: str, wanted: Sequence[Tuple[File, str]]) -> Dict[Tuple[File, str], Optional[_Block]]:
    """The passages of these files, from the table. None for a file whose rows do not open."""
    by_document = {(of[0].owner, of[0].document): of for of in wanted}
    documents = [file.document for file, _ in wanted]
    blocks: Dict[Tuple[File, str], Optional[_Block]] = {of: _Block() for of in wanted}
    known: Dict[Tuple[File, str], Mapping[str, Any]] = {}
    in_the_text = _facts_in_the_text()
    for first in range(0, len(documents), _AT_ONCE):
        with session_scope() as db:
            rows = db.execute(
                select(PassagePart.user_id, PassagePart.document, PassagePart.n, PassagePart.start, PassagePart.body)
                .where(PassagePart.set_key == set_key, PassagePart.user_id.in_((user_id, SHARED)))
                .where(PassagePart.document.in_(documents[first:first + _AT_ONCE]))
                .order_by(PassagePart.document, PassagePart.n)  # so the facts of a file come before its parts
            ).all()
        for owner, document, n, start, body in rows:
            of = by_document.get((owner, document))
            block = blocks.get(of) if of else None
            if of is None or block is None:
                continue
            if n == WHOLE:
                known[of] = open_head(owner, set_key, document, body).facts
                continue
            part = open_part(owner, set_key, document, n, body)
            if part is None or part.vectors is None:
                logger.error("Passages of a set do not open: they were made with another RAG_SECRET_KEY, or changed in the database")
                blocks[of] = None
                continue
            _add(block, part, start, known.get(of, {}), in_the_text)
    return blocks


#: How much of a set's key stands in the ids of its passages.
_OF_THE_KEY = 8


def own_id(set_key: str, doc_id: str, index: int, text: str) -> str:
    """The id of a passage in a set of its own: one that no passage of the library has, not even one of the same words. A saved
    conversation that looks it up there finds nothing, and not another passage."""
    return f"{compute_chunk_id(doc_id, index, text)}:{set_key[:_OF_THE_KEY]}"


def own_passages(library: Any, user_id: str, ids: Collection[str]) -> Dict[str, Dict[str, Any]]:
    """Those of the passages ``ids`` that pipelines of this account cut for themselves (:func:`own_id`), as
    ``RAGPipeline.passages`` gives the library's: the words for a saved conversation, on another device. They are read where
    they are anyway. One is not there if the account may not read its file now, or if its set is gone or has other words by now."""
    # By the beginning of the key, the file, and the place in it. Two can have one place: a file that was cut anew, from another
    # reading of it, has other words there than it had, and a conversation can name both.
    asked: Dict[str, Dict[str, Dict[int, Set[str]]]] = {}
    for id_ in ids:
        made, _, key = id_.rpartition(":")
        parts = parts_of(made)
        if parts is not None and len(key) == _OF_THE_KEY:
            asked.setdefault(key, {}).setdefault(parts[0], {}).setdefault(parts[1], set()).add(id_)
    if not asked:
        return {}
    live = library._library
    files = {file.doc_id: file for file in files_of(live, user_id)}
    found: Dict[str, Dict[str, Any]] = {}
    with session_scope() as db:
        has = select(PassagePart.set_key).where(PassagePart.user_id == user_id, PassagePart.document == "", PassagePart.n == WHOLE)
        for set_key in db.scalars(has).all():
            wanted = {files[doc_id]: at for doc_id, at in asked.get(set_key[:_OF_THE_KEY], {}).items() if doc_id in files}
            for file, index, page, text in _some_of(db, set_key, wanted):
                id_ = own_id(set_key, file.doc_id, index, text)
                if id_ in wanted[file].get(index, ()):
                    found[id_] = {"chunk_id": id_, "text": text, "metadata": {
                        "document_id": file.doc_id, "document_name": live.documents[file.doc_id]["document_name"],
                        "page_number": page, "chunk_index": index,
                    }}
    return found


def _some_of(
    db: Session, set_key: str, wanted: Mapping[File, Collection[int]],
) -> Iterator[Tuple[File, int, Optional[int], str]]:
    """The passages at these places in these files, each with its page. Only the parts that hold them are opened."""
    by_document = {(file.owner, file.document): file for file in wanted}
    key = (PassagePart.user_id, PassagePart.document, PassagePart.n)
    for one in _in_steps(list(by_document)):
        rows = db.execute(
            select(*key, PassagePart.passages)
            .where(PassagePart.set_key == set_key, PassagePart.n > WHOLE, tuple_(*key[:2]).in_(one)).order_by(*key)
        ).all()
        begins: Dict[Tuple[str, str], int] = {}
        holds: Dict[Tuple[str, str, int], int] = {}  # the parts with one of them, and how many passages come before
        for owner, document, n, passages in rows:
            at = begins.get((owner, document), 0)
            if passages and at >= 0:
                begins[owner, document] = at + passages
                if any(at <= index < at + passages for index in wanted[by_document[owner, document]]):
                    holds[owner, document, n] = at
            else:  # its vectors are being made anew: how many it holds is not in the table, so nothing after it has a place
                begins[owner, document] = -1
        for some in _in_steps(list(holds)):
            of_these = select(*key, PassagePart.body).where(PassagePart.set_key == set_key, tuple_(*key).in_(some))
            for owner, document, n, body in db.execute(of_these).all():
                part, file = open_part(owner, set_key, document, n, body), by_document[owner, document]
                for index, piece in enumerate(part.pieces if part else (), holds[owner, document, n]):
                    if index in wanted[file]:
                        yield file, index, part.page if part else None, piece.text


def _in_steps(names: List[Any]) -> Iterator[List[Any]]:
    return (names[start:start + _AT_ONCE] for start in range(0, len(names), _AT_ONCE))


def _facts_in_the_text() -> Callable[[str], Mapping[str, Any]]:
    """What finds the years that a passage names, where there is such a thing: a pipeline that asks for it is refused else."""
    return registry.load("src.pipelines.facts:in_the_text") or (lambda text: {})


def _add(block: _Block, part: Part, start: int, facts: Mapping[str, Any], in_the_text: Any) -> None:
    assert part.vectors is not None
    vectors = part.vectors.astype(np.float32)
    block.vectors.append(vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-12))
    here = []  # where each large piece of the part is in the block: one can go on from the part before
    for large in part.larges:
        place = (start + large.start, start + large.end)  # and not by its words: a file can repeat itself
        if place not in block.large_places[-1:]:
            block.larges.append(large.text)
            block.large_places.append(place)
        here.append(len(block.larges) - 1)
    for piece in part.pieces:
        block.facts.append({**facts, "index": len(block.texts), **in_the_text(piece.text)})
        block.texts.append(piece.text)
        block.places.append((start + piece.start, start + piece.end))
        block.pages.append(part.page)
        block.headings.append(piece.headings)
        block.large_of.append(-1 if piece.large is None else here[piece.large])


def _put_together(blocks: Mapping[Tuple[File, str], _Block], missing: FrozenSet[str], model: str) -> PassageSet:
    texts: List[str] = []
    documents: List[str] = []
    larges: List[str] = []
    large_of: List[int] = []
    for (file, _), block in blocks.items():
        large_of += [-1 if large < 0 else large + len(larges) for large in block.large_of]
        larges += block.larges
        texts += block.texts
        documents += [file.doc_id] * len(block.texts)
    each = list(blocks.values())
    vectors = [part for block in each for part in block.vectors]
    return _set_of(
        texts, np.concatenate(vectors) if vectors else np.zeros((0, 0), dtype=np.float32),
        [place for block in each for place in block.places], documents,
        pages=[page for block in each for page in block.pages], headings=[under for block in each for under in block.headings],
        facts=[facts for block in each for facts in block.facts], larges=larges, large_of=np.array(large_of, dtype=np.int64),
        missing=missing, model=model,
    )


# --------------------------------------------------------------------------- #
# The library in the form of a set
# --------------------------------------------------------------------------- #


def _from_the_library(
    library: Any, live: Library, viewer: Any, records: List[Dict[str, Any]], others: FrozenSet[str],
) -> PassageSet:
    """``others``: files that another model made the vectors of. They get none here, and are found by their words alone."""
    documents = [record["metadata"]["document_id"] for record in records]
    has = np.array([doc_id not in others for doc_id in documents], dtype=bool)
    vectors = np.zeros((len(records), int(library.embedder.dimension)), dtype=np.float32)
    if has.any():
        assert live.default_store is not None
        found = live.default_store.get_embeddings([record["chunk_id"] for record, one in zip(records, has) if one])
        if found is None:
            raise Refused(VECTORS_UNREADABLE, code="vectors_unreadable", status=503)
        vectors[has] = found
    places, facts = _in_their_files(library, live, viewer, dict.fromkeys(documents))
    return _set_of(
        [record["text"] for record in records], vectors, [places.get(record["chunk_id"], (-1, -1)) for record in records], documents,
        pages=[record["metadata"].get("page_number") for record in records], headings=[()] * len(records),
        facts=[_facts_of(record, facts.get(doc_id, {})) for record, doc_id in zip(records, documents)],
        larges=[], large_of=np.full(len(records), -1, dtype=np.int64), model=library.embedder.model_name, missing=others,
    )


def _facts_of(record: Mapping[str, Any], of_the_file: Mapping[str, Any]) -> Dict[str, Any]:
    meta = record["metadata"]
    known = {"name": meta.get("document_name"), "added_at": meta.get("added_at"), "index": meta.get("chunk_index")}
    in_the_text = _facts_in_the_text()
    return {**of_the_file, **{key: value for key, value in known.items() if value is not None}, "chunk_id": record["chunk_id"],
            **in_the_text(record["text"])}


def _in_their_files(
    library: Any, live: Library, viewer: Any, doc_ids: Iterable[str],
) -> Tuple[Dict[str, Tuple[int, int]], Dict[str, Mapping[str, Any]]]:
    """Where each passage of these files stands in its file, in ink, by its id, and what is known of each file. A passage
    is looked for after the one before it. One that is not found has no place, and nothing for a file whose text is not
    to be had."""
    places: Dict[str, Tuple[int, int]] = {}
    facts: Dict[str, Mapping[str, Any]] = {}
    segments_of = registry.SEGMENTS_OF.if_there()
    for doc_id in doc_ids if segments_of else ():
        assert segments_of is not None
        source: Optional[SourceFile] = segments_of(library, doc_id, Cleaning(), viewer=viewer)
        if source is None:
            continue
        facts[doc_id] = source.facts
        text = "".join(ink(segment.text) for segment in source.segments)
        at = -1
        for record in live.passages_of(doc_id):
            looked_for = ink(record["text"])
            found = text.find(looked_for, at + 1) if looked_for else -1
            if found >= 0:
                places[record["chunk_id"]], at = (found, found + len(looked_for)), found
    return places, facts
