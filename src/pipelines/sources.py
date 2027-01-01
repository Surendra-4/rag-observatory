"""
What was read out of each file is kept (table ``source_texts``), so that a pipeline can cut it another way than the library did.

* **Kept** when a file or a text is added, page by page, with its headings and what it says of itself: :func:`keep`. The file
  itself goes, as ever. A file that is there already and has no text yet gets it when it is added again.
* **Given back** by :func:`segments_of`, cleaned and in segments, to whoever may read the file and to nobody else. For a file
  from before there was this table the text is put together from its passages, and the answer says so.
* **Gone** with the file, the account or the whole library: :func:`forget`, also while pipelines are off, since they may have
  been on. The parts that pipelines made of the file
  (``passage_parts``) go in the same transaction. What a delete could not take away is found by :func:`sweep`, at a start.
* **Replaced** when a changed file takes the place of an earlier one: :func:`replace`. The test questions of whoever changed it
  and the pipelines that look in it go along: :func:`take_along`.

The text of a file is people's words. It is sealed where the server has a key, and stands under a keyed name, so that a copy of
the database says neither what is in a file nor whether a file that somebody has a copy of is here. No log and no error
quotes it.

The library is what counts: a file is there if its passages are. So nothing here fails because of the texts. Adding a file
goes well without its text, and a delete that leaves one says so (``not_cleaned``).

Only a server with ``pipelines.enabled`` keeps or gives back anything. On any other this module is loaded when a file is
deleted, and not before.
"""

from __future__ import annotations

import time
from typing import (
    TYPE_CHECKING,
    Any,
    Collection,
    Dict,
    FrozenSet,
    Iterable,
    List,
    Mapping,
    NamedTuple,
    Optional,
    Sequence,
    Set,
    Tuple,
)

from sqlalchemy import LargeBinary, delete, false, func, select, update
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session

from src.auth.service import AuthError, hold_account
from src.db.models import PassagePart, SourceText
from src.db.session import session_scope
from src.identity import compute_doc_id
from src.logging_setup import get_logger
from src.pipelines import facts, keeping, registry
from src.pipelines.contracts import SourceFile, ink
from src.pipelines.segments import Page, marks_in_markdown, put_together, segments
from src.pipelines.spec import Cleaning
from src.rag_pipeline import Viewer
from src.sealing import HEADER_BYTES, passage_sealer

if TYPE_CHECKING:
    from src.loaders.base import LoadedDocument
    from src.rag_pipeline import RAGPipeline

logger = get_logger(__name__)

#: A sweep leaves alone what is younger than this, in seconds: its passages may be on their way in on another server.
ON_ITS_WAY_S = 60 * 60
#: A passage of a part can begin before the part does, and end behind it, by as much as the large piece it was cut from,
#: which is the longest that a pipeline can ask for, and the overlap.
AROUND_A_PART = 4_000

_VERSION = 1
_COLUMN = "source_texts.body"
# How many names go into one statement: under the driver's limit.
_AT_ONCE = 500


class Read(NamedTuple):
    """What was read out of one file."""

    pages: Tuple[Page, ...]
    said: Mapping[str, str] = {}  # the title, the author and the date that it gives itself: ``facts.said_by``


def of_a_file(document: LoadedDocument) -> Read:
    pages = tuple(Page(page.page_number, page.text, page.headings) for page in document.pages)
    return Read(pages, facts.said_by(document.metadata))


def of_a_text(text: str, metadata: Mapping[str, Any]) -> Read:
    """Of a text that was sent as text. Its title and author, if they were sent along, are with its passages already."""
    number = metadata.get("page_number")
    return Read((Page(number if isinstance(number, int) and not isinstance(number, bool) else None, text),))


# --------------------------------------------------------------------------- #
# Given back
# --------------------------------------------------------------------------- #


def segments_of(library: RAGPipeline, doc_id: str, cleaning: Cleaning, *, viewer: Viewer) -> Optional[SourceFile]:
    """``contracts.SegmentsOf``: what there is to cut of a file, cleaned as the pipeline says, for ``viewer``.

    That is who asks, as in ``RAGPipeline.search``: the id of an account, or None for somebody who is not signed in. It has no default, so that nobody forgets it. For a file that they may not read the answer is
    None, exactly as for one that is not there, and nothing is looked up."""
    found = library.document_passages(viewer, doc_id)
    if found is None:
        return None
    document, passages = found
    metadata = passages[0]["metadata"]
    kind = facts.kind_of(metadata)
    read = _kept(doc_id)
    pages = read.pages if read else tuple(put_together(passages, library.chunker))
    if kind in ("markdown", ""):  # a pasted text is as often as not written in it
        pages = tuple(page._replace(marks=marks_in_markdown(page.text)) for page in pages)
    return SourceFile(
        doc_id=doc_id,
        name=document["document_name"],
        facts=facts.from_the_file(metadata, read.said if read else {}),
        text="read" if read else "put_together",
        segments=segments(doc_id, pages, kind, cleaning),
    )


def _kept(doc_id: str) -> Optional[Read]:
    with session_scope() as db:
        return _opened(db, doc_id)


def _opened(db: Session, doc_id: str) -> Optional[Read]:
    """The text that is kept of a file. None if there is none, or it does not open. Of two, which there are if the server was
    without its key for a time, the one under the name that it goes by now: the time that ``make.text_times`` gives is of that."""
    kept = select(SourceText.document, SourceText.body).where(SourceText.document.in_(_names([doc_id])))
    for row in db.execute(kept.order_by(SourceText.document != keeping.stand_in(doc_id))):
        body = keeping.opened(row.document, _COLUMN, row.body)
        if isinstance(body, dict) and body.get("v") == _VERSION:
            return Read(tuple(Page(*page) for page in body["pages"]), body["said"])
    return None


def _names(doc_ids: Iterable[str]) -> Set[str]:
    """What the rows of these documents can stand under: the keyed name of each (``keeping.stand_in``) and, from a time when
    the server had no key, its id."""
    sealer = passage_sealer()  # once: ``stand_in`` works the keys out anew each time
    return {name for doc_id in doc_ids for name in ((doc_id,) if sealer is None else (doc_id, sealer.row_id(doc_id)))}


# --------------------------------------------------------------------------- #
# Kept
# --------------------------------------------------------------------------- #


def keep_texts(
    library: RAGPipeline, texts: Sequence[str], metadatas: Optional[Sequence[Mapping[str, Any]]], owner: Optional[str], added: Any,
    instead_of: Optional[str] = None, *, ids: Optional[Sequence[str]] = None,
) -> None:
    """:func:`keep` for texts that were sent as texts, as ``RAGPipeline.ingest_documents`` got them. ``ids``: the documents
    they are, where that is not what their words and ``owner`` make (a file without an owner that the admin adds again)."""
    each = [compute_doc_id(text, owner=owner) for text in texts] if ids is None else ids
    read = {doc_id: of_a_text(text, metadatas[n] if metadatas else {}) for n, (doc_id, text) in enumerate(zip(each, texts))}
    keep(library, read, owner, added, instead_of)


def keep(
    library: RAGPipeline, read: Mapping[str, Read], owner: Optional[str], added: Any, instead_of: Optional[str] = None,
) -> None:
    """Called when files were added: ``read`` is what was read of each, by the id of its document. ``added`` is the
    :class:`src.rag_pipeline.Added` of storing them, which is told what could not be cleaned.

    A file whose passages were stored now gets its text anew, and one that was there already only if it has none. With
    ``instead_of`` what was kept of the file that this one replaces goes.
    """
    here = [doc_id for doc_id in read if library.document(doc_id) is not None]
    replaced = instead_of if instead_of is not None and library.document(instead_of) is None else None
    try:
        with session_scope() as db:
            _begin(db, owner)
            if replaced is not None and here:
                replace(db, replaced, "\n".join(page.text for page in read[here[0]].pages))
            there = _there(db, here)
            for doc_id in sorted(here):  # in one order everywhere, so that no two transactions wait for each other
                if doc_id in added.documents or not there & _names([doc_id]):
                    # Whose the stored file is, which is ``owner`` but for one without an owner that the admin added again.
                    _put(db, doc_id, read[doc_id], (library.document(doc_id) or {}).get("owner_id"))
    except Exception as exc:  # the files are stored all the same
        if isinstance(exc, AuthError):
            logger.info("The text of %d documents was not kept: their account is gone", len(here))
        else:
            logger.warning("The text of %d documents could not be kept (%s)", len(here), type(exc).__name__)
        if replaced is not None:  # what has to go goes all the same
            added.not_cleaned += forget(library, [replaced], [owner])
        return
    _look_again(library, here)


def _begin(db: Session, owner: Optional[str]) -> None:
    """Hold the account until this transaction ends. SQLite has no row locks but lets one transaction write at a time, so
    there a write comes first; this one touches nothing."""
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(SourceText).where(false()).values(at=0))
    if owner is not None:
        hold_account(db, owner)


def _there(db: Session, doc_ids: Iterable[str]) -> FrozenSet[str]:
    return frozenset(
        name for names in _in_turns(_names(doc_ids)) for name in db.scalars(select(SourceText.document).where(SourceText.document.in_(names)))
    )


def _put(db: Session, doc_id: str, read: Read, owner: Optional[str]) -> None:
    name = keeping.stand_in(doc_id)
    pages = [[page.number, page.text.replace("\x00", ""), [] if "\x00" in page.text else [list(mark) for mark in page.marks]]
             for page in read.pages]
    row = {
        "user_id": owner, "at": int(time.time()),
        "body": keeping.closed(name, _COLUMN, {"v": _VERSION, "pages": pages, "said": dict(read.said)}),
    }
    if name != doc_id:  # from before the server had a key
        db.execute(delete(SourceText).where(SourceText.document == doc_id))
    insert: Any = postgresql.insert if db.get_bind().dialect.name == "postgresql" else sqlite.insert
    # Two servers can be given the same file at once.
    db.execute(insert(SourceText).values(document=name, **row).on_conflict_do_update(index_elements=["document"], set_=row))


def _look_again(library: RAGPipeline, doc_ids: Collection[str]) -> None:
    """Another server may have deleted a file between the storing of its passages and that of its text. Whichever of the
    two comes last sees what the other did: a delete takes the text after the passages, and this looks for the passages
    once the text is there."""
    try:
        if not library._changed_elsewhere():
            return
        library.reload_corpus()
    except Exception as exc:
        logger.warning("Whether %d documents are still there could not be looked up (%s)", len(doc_ids), type(exc).__name__)
        return
    gone = [doc_id for doc_id in doc_ids if library.document(doc_id) is None]
    if gone and library.library_problem is None:
        forget(library, gone)


# --------------------------------------------------------------------------- #
# Replaced
# --------------------------------------------------------------------------- #


def replace(db: Session, was: str, text_now: str) -> None:
    """A changed file has taken the place of the document ``was``: what was kept of that goes, but for the parts of sets of
    passages that hold nothing the file does not say any more.

    Those stay for an hour, and whoever makes the set anew takes them over in place of making them again
    (``PassagePart.made_from``). A part counts as unchanged if the file still has the whole stretch it was made from, with
    :data:`AROUND_A_PART` on either side, and none if a heading is gone, since passages carry the headings they stand under.
    """
    before = _opened(db, was)
    names = _names([was])
    db.execute(delete(SourceText).where(SourceText.document.in_(names)))
    # What is no part with vectors (what is noted of the file as a whole, and what was still being made) serves nobody any more.
    db.execute(delete(PassagePart).where(PassagePart.document.in_(names), (PassagePart.n < 0) | (PassagePart.passages == 0)))
    parts = db.execute(
        select(PassagePart.user_id, PassagePart.set_key, PassagePart.document, PassagePart.n, PassagePart.start)
        .where(PassagePart.document.in_(names)).order_by(PassagePart.user_id, PassagePart.set_key, PassagePart.document, PassagePart.n)
    ).all()
    if not parts:
        return
    now, then = ink(text_now), "" if before is None else "".join(ink(page.text) for page in before.pages)
    headings_stay = before is not None and all(
        ink(page.text[start:end]) in now for page in before.pages for start, end, _ in (*page.marks, *marks_in_markdown(page.text))
    )
    for part, following in zip(parts, [*parts[1:], None]):
        ends = following.start if following is not None and following[:3] == part[:3] else len(then)
        stretch = then[max(part.start - AROUND_A_PART, 0):ends + AROUND_A_PART]
        this = (
            (PassagePart.user_id == part.user_id) & (PassagePart.set_key == part.set_key)
            & (PassagePart.document == part.document) & (PassagePart.n == part.n)
        )
        if headings_stay and stretch and stretch in now:
            db.execute(update(PassagePart).where(this).values(used_at=int(time.time())))
        else:
            db.execute(delete(PassagePart).where(this))


def take_along(library: RAGPipeline, user_id: Optional[str], was: str, now: str) -> None:
    """The account has put the document ``now``, whose text is kept already, in the place of ``was``: the marks in its test
    questions go along, and so do its pipelines that look in certain files alone. The file is replaced also where that fails."""
    for what, part in (("test questions", registry.FOLLOW), ("pipelines", registry.PIPELINES_FOLLOW)):
        try:
            follow = part.if_there()
            if follow is not None and user_id is not None:
                follow(library, user_id, was, now)
        except Exception as exc:
            logger.warning("The %s about a replaced document could not be moved to the new one (%s)", what, type(exc).__name__)


# --------------------------------------------------------------------------- #
# Gone
# --------------------------------------------------------------------------- #


def forget(library: RAGPipeline, doc_ids: Optional[Collection[str]], owners: Collection[Optional[str]] = ()) -> int:
    """Take away what is kept of these documents, which are deleted (None: of all there are). ``owners`` are the accounts they
    belonged to, None for a shared one: of these everything goes that belongs to no document any more, such as the parts that
    :func:`replace` left. Returns how many places may still hold some of it: 1 if this failed, which is logged, else 0."""
    try:
        with session_scope() as db:
            if doc_ids is None:
                _forget_everything(db)
                return 0
            for names in _in_turns(_names(doc_ids)):
                for table in (SourceText, PassagePart):
                    db.execute(delete(table).where(table.document.in_(names)))
            if owners and library.library_problem is None:
                _forget_what_belongs_to_nothing(db, library, owners=owners)
        return 0
    except Exception as exc:
        if _never_kept_any(exc):
            return 0
        logger.error(
            "The kept text of deleted documents could not be taken out of the database (%s). The next delete of a file of the same "
            "account tries again, and so does the next start with pipelines on", type(exc).__name__,
        )
        return 1


def forget_all_but(library: RAGPipeline, doc_ids: Collection[str], until: int) -> int:
    """Take away what is kept of every file but these, of texts those stored by ``until`` (Unix seconds). For a wipe in
    which rows that did not open went and nothing says of which file they were: what was kept of such a file has to go with
    them, and only what is kept of the files that stay can be told. That also takes what another key sealed under another
    name, which :func:`sweep` leaves. Returns what :func:`forget` does."""
    try:
        with session_scope() as db:
            stay = _names(doc_ids)
            for table in (SourceText, PassagePart):
                named = set(db.scalars(select(table.document).distinct())) - stay - {""}  # "": a row about a whole set
                for names in _in_turns(named):
                    gone = delete(table).where(table.document.in_(names))
                    db.execute(gone.where(SourceText.at <= until) if table is SourceText else gone)
        return 0
    except Exception as exc:
        if _never_kept_any(exc):
            return 0
        logger.error(
            "What was kept of files that are gone could not be taken out of the database (%s). The next start with "
            "pipelines on takes what this server's key can read", type(exc).__name__,
        )
        return 1


def _never_kept_any(exc: Exception) -> bool:
    """Whether the database has no table for texts, which every server makes as it starts: then nothing was ever kept in it."""
    said = getattr(exc, "orig", None)
    missing = getattr(said, "pgcode", None) == "42P01" or str(said).startswith("no such table")
    return missing and SourceText.__tablename__ in str(said)


def _forget_everything(db: Session) -> None:
    for table in (SourceText, PassagePart):
        db.execute(delete(table))


def sweep(library: RAGPipeline) -> None:
    """At a start: take away the texts and parts that belong to no document, where a delete was cut short.

    Not while the stored library cannot be read, which would make every text one of these; nor on a disk that holds no file at
    all, which may be the wrong one. What was stored in the last hour stays, and what another key has sealed: that key may
    come back."""
    if library.library_problem is not None or (library.settings.storage != "database" and not library.document_count):
        return
    try:
        with session_scope() as db:
            gone = _forget_what_belongs_to_nothing(db, library)
        if gone:
            logger.info("Took away what was kept of %d documents that are not there any more", gone)
    except Exception as exc:  # the server must still start
        logger.warning("Texts that belong to no document could not be looked for (%s). The next start does", type(exc).__name__)


def _forget_what_belongs_to_nothing(
    db: Session, library: RAGPipeline, owners: Optional[Collection[Optional[str]]] = None,
) -> int:
    """Of all accounts, or of the ``owners``. Returns of how many documents something went."""
    until = int(time.time()) - ON_ITS_WAY_S
    sealer = passage_sealer()
    found: Dict[Any, Set[str]] = {}
    for table, when in ((SourceText, SourceText.at), (PassagePart, PassagePart.used_at)):
        rows = select(table.document, func.substr(table.body, 1, HEADER_BYTES, type_=LargeBinary))
        if owners is None or table is SourceText:
            rows = rows.where(when < until)
        if owners is not None:
            rows = rows.where(_of(table, owners))
        if table is PassagePart:
            rows = rows.where(PassagePart.document != "")  # a row without one is about a whole set, and belongs to that
        found[table] = {
            document for document, start in db.execute(rows)
            if bytes(start).startswith(keeping._PLAIN) or (sealer is not None and sealer.sealed_here(bytes(start)))
        }
    if not any(found.values()):
        return 0
    known = _names(library._library.documents)
    for table, when in ((SourceText, SourceText.at), (PassagePart, PassagePart.used_at)):
        for names in _in_turns(found[table] - known):
            gone = delete(table).where(table.document.in_(names))
            db.execute(gone if owners is not None and table is PassagePart else gone.where(when < until))
    return len(set().union(*found.values()) - known)


def _of(table: Any, owners: Collection[Optional[str]]) -> Any:
    """The rows of these accounts. That of a file without an owner is null in the one table and empty in the other."""
    accounts = [owner or "" for owner in owners]
    return func.coalesce(table.user_id, "").in_(accounts)


def _in_turns(names: Collection[str]) -> List[List[str]]:
    each = sorted(names)
    return [each[start:start + _AT_ONCE] for start in range(0, len(each), _AT_ONCE)]
