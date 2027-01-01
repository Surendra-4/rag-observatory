"""
RAG pipeline: chunk → embed → index → retrieve → fuse → rerank → generate.

One :class:`RAGPipeline` is shared by the whole API process. Searches are
read-only; ingestion and index switches replace the live :class:`Library` and
must be serialized by the caller (the API holds ``app.state.ingest_lock``).
"""

from __future__ import annotations

import base64
import enum
import re
import time
from collections import Counter
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import (
    TYPE_CHECKING,
    Any,
    Callable,
    Collection,
    Dict,
    FrozenSet,
    Iterator,
    List,
    Literal,
    NamedTuple,
    Optional,
    Sequence,
    Set,
    Tuple,
    Union,
)
from uuid import uuid4

import numpy as np

from src import where_offered
from src.bm25_retriever import BM25Retriever
from src.cache.caching_embedder import CachingEmbedder
from src.cache.caching_expansion import CachingExpansionPipeline
from src.cache.factory import make_cache
from src.cache.keys import CacheKeys, cache_partition
from src.cache.safe import SafeCache
from src.chunker import TextChunker
from src.config import DEFAULT_COLLECTION, EARLIER_COLLECTION, Settings, data_path, get_settings
from src.embedder import Embedder
from src.hybrid_retriever import HybridRetriever, build_result
from src.identity import compute_doc_id, parts_of
from src.interfaces import RerankerProtocol, StoreChanged, VectorStoreProtocol, another_model_made
from src.logging_setup import configure_from_settings, get_logger, why_not
from src.metadata import EMBEDDED_BY, UNKNOWN_MODEL, readable_metadata
from src.observability import get_metrics
from src.prompting import PASSAGE_CHARS, to_restate
from src.providers import ChatModelConfig, CutShort, make_chat_provider
from src.providers.base import ChatNote, noting
from src.providers.environment import fixed_chat_model
from src.reranker import CrossEncoderReranker, reranker_is_missing
from src.retrieval_trace import RecordedTrace, RetrievalTrace, Steps, StrategyCandidates
from src.rrf import rrf_with_ranks
from src.vector_store import make_vector_store

if TYPE_CHECKING:
    from src.pipelines.contracts import Spending

logger = get_logger(__name__)

# How much of a conversation a follow-up question carries along.
HISTORY_TURNS = 4
HISTORY_ANSWER_CHARS = 1500
# How long searches go without the second reading when its model could not be
# loaded. A download that was only cut off can work the next time.
RERANKER_RETRY_S = 300.0
# How alike (their cosine) two vectors of one text are at least when the same model
# made both. Another way of running it changes nothing, and other words put before the
# text left 0.977; the vectors of two models came to 0.11 at most.
SAME_MODEL = 0.95
# How many documents are tried where it is not certain which model made their vectors.
SPOT_CHECKS = 8
# "[1]" in an earlier answer pointed at that turn's passages, not at the new ones.
_CITATION = re.compile(r"\s*\[\d{1,3}(?:\s*,\s*\d{1,3})*\]")

#: What an answer says when there is nothing its asker may read.
NOTHING_TO_READ = "There is nothing to search. Add a file first."
# What anyone may be told while the stored library is not being served. The
# reason itself (``library_problem``) is for the admin alone: it can quote the
# store's error, server paths included.
LIBRARY_UNAVAILABLE = (
    "The files stored on this server could not be opened, so nothing can be searched or added "
    "until the admin fixes that."
)
#: What someone is told when the store does not give the vectors of their passages.
VECTORS_UNREADABLE = (
    "The vectors of your passages could not be read. If files are being added or deleted right now, try again in a moment."
)
#: Why a file was not added that was read without an error, and yet holds nothing to search.
NO_TEXT = "No text was found in it, so it was not added. A scanned PDF holds only pictures of its pages."
#: What is missing of a file that was added all the same. Loaders put U+FFFD where they could not read a character.
UNREAD_CHARACTERS = (
    "Some of its characters could not be read and show as \ufffd. "
    "If it is a text file, save it as UTF-8 and add it again."
)
#: What anyone is told while there is no chat model to write with.
NO_CHAT_MODEL = "No chat model is set up yet. The admin can choose a provider and add its API key in Settings."
CHAT_MODEL_NOT_IN_USE = "The chat model chosen for this server cannot be used right now. The admin can see why in Settings."
# None was chosen, or the chosen one cannot be used: the code that pages go by, and one of the two sentences above.
ChatModelMissing = Tuple[Literal["no_chat_model", "chat_model_not_in_use", "not_offered_here"], str]

# What a loader records about the file it read. A text that was sent as one has no file.
_FROM_THE_FILE = ("loader", "mime_type")


class _Unfiltered(enum.Enum):
    NO_FILTER = "no filter"


#: The default viewer of a search: everything may be read. For direct library
#: use, where there are no accounts.
NO_FILTER = _Unfiltered.NO_FILTER
#: Who is searching: an account id, ``None`` for someone not logged in, or :data:`NO_FILTER`.
#: Where people have accounts an account reads its own files, and an admin those without an
#: owner as well; ``None`` reads nothing. Where nobody signs in those without an owner are
#: everyone's. ``RAGPipeline._reads_unowned`` says which of the two it is.
Viewer = Union[str, None, _Unfiltered]


def _earlier_turns(history: Sequence[Tuple[str, str]], answer_chars: int) -> List[Tuple[str, str]]:
    """The last few turns, with the old citation marks taken out of the answers."""
    return [(q, _CITATION.sub("", a)[:answer_chars]) for q, a in list(history)[-HISTORY_TURNS:]]


_REWRITE_CHARS = 600
_QUESTION_MARK = re.compile(r"[?？؟]")
_DECORATION = " \t*_`~\"'“”‘’„«»「」『』"
_LIST_MARK = re.compile(r"^(?:[-+•>]|#{1,6}|\d{1,3}[.)])\s+")
# "Rewritten question:" or "Sure, here it is:", but not the colon in "10:30" or "https://".
_LABEL = re.compile(r"^[^?？؟]*?(?::(?![0-9A-Za-z/\\])|：)")
# "Sure, I can help with that.", "Okay," or "Great question!" in front of the question.
# The last branch takes any short exclamation in any language ("¡Claro!", "好的！"),
# but not the start of the question itself: "What does 'Access denied!' mean?" and
# "What does Yahoo! charge?" keep their first words, since a question word leads,
# or the text runs on in lower case or without a space.
_OPENER = re.compile(
    r"^(?:(?:sure|okay|ok|certainly|of course|absolutely|alright|here|let me|happy to|i'd be happy|i would be happy)\b"
    r"[^?？؟.!！。]*(?:[.!！。]|$)"
    r"|(?:sure|okay|ok|certainly|of course|absolutely|alright|great|yes)\s*[,.](?:\s*so\b)?"
    r"|(?!(?:what|why|how|who|whom|whose|when|where|which|is|are|was|were|do|does|did|can|could|should|would|will"
    r"|may|might|must|has|have|had)\b)"
    r"(?:[^\s?？؟!！]+[ \t]+){0,3}[^\s?？؟!！]+[!！](?:(?<=！)|(?=\s+(?-i:[^a-z\s]))))\s*",
    re.IGNORECASE,
)
# Only at the start of a line: "What if I can't pay?" is a fine question.
_REFUSAL = re.compile(
    r"^(?:sorry\b|i'?m sorry|i am sorry|i apologi[sz]e|unfortunately|as an ai\b|as a language model"
    r"|i (?:can ?not|can't|am unable|'m unable|am not able|'m not able)\b)",
    re.IGNORECASE,
)
# A question in quotes; a straight quote opens only at the start of a word.
_QUOTED = re.compile(r"(?:(?<![^\s:(])\"|[“„«「『])\s*([^\"“”„«»「」『』\n]+?[?？؟])")


def _plain(text: str) -> str:
    """For comparing: case and spacing ignored."""
    return " ".join(text.casefold().split())


def _pick_question(reply: str, question: str, prompt: str) -> Optional[str]:
    """The rewritten question in the chat model's reply, or None if it holds none.

    Small models dress it up, so the first line with words left in it is read
    once list marks, quotes, markdown, a label before a colon ("Rewritten
    question:") and an opener ("Sure!") are taken off. The question ends at its
    first question mark, and must have one if the follow-up does (some languages
    do without). An apology, an echo of the prompt, or text too short or too long
    is no rewrite.
    """
    if _plain(f"Last question: {question}") in _plain(reply):
        return None  # reciting the prompt
    for line in reply.splitlines():
        if line.lstrip().startswith("```"):
            continue  # a code fence, perhaps with a language name
        before = None
        while line != before:
            before = line
            line = _LIST_MARK.sub("", line.strip(_DECORATION))
            if _REFUSAL.match(line.replace("’", "'")):
                return None
            line = _OPENER.sub("", _LABEL.sub("", line))
        if line:
            break
    else:
        return None
    mark = _QUESTION_MARK.search(line)
    if mark:
        quoted = list(_QUOTED.finditer(line))
        if quoted and quoted[0].start() < mark.start():
            # 'The rewritten question is "...?"': the quote, passing over a quote of the follow-up.
            others = [m.group(1) for m in quoted if _plain(m.group(1)) != _plain(question)]
            line = (others or [quoted[0].group(1)])[0]
        else:
            line = line[: mark.end()]
    elif _QUESTION_MARK.search(question):
        return None  # an answer, or a question cut off
    picked = " ".join(line.strip(_DECORATION).split())
    if not 3 <= len(picked) <= _REWRITE_CHARS:
        return None
    if _plain(picked) != _plain(question) and _plain(picked) in _plain(prompt):
        return None  # an earlier turn or the instruction, read back
    return picked


def _stamped(meta: Optional[Dict[str, Any]], owner_id: Optional[str], added_at: Optional[int]) -> Dict[str, Any]:
    """Caller metadata, with the fields only the server may set.

    A client can send any metadata it likes, so whatever it says about the
    owner is dropped: a document is private to ``owner_id`` or, without one,
    has no owner (see ``RAGPipeline._reads_unowned``).
    """
    out = {k: v for k, v in (meta or {}).items() if k not in ("owner_id", "added_at")}
    if owner_id:
        out["owner_id"] = owner_id
    if added_at is not None:
        out["added_at"] = added_at
    return out


def _no_room(coming: List[Dict[str, Any]], where: str, whose: str, room: int, limit: str) -> str:
    """What someone is told whose files or texts are cut into more chunks than there is ``room`` for:
    how many they are, how many would fit, and what to do."""
    room, first, documents = max(0, room), coming[0]["metadata"], len(_documents_of(coming))
    alone = ""
    what = "table" if "row_count" in first else "file" if "loader" in first else "text"
    if documents > 1:
        what = "file" if "loader" in first else "text"
        these, they, less = f"these {documents:,} {what}s", "Together they", f"Add fewer {what}s, or smaller parts of them"
        if what == "file":  # which one to leave out
            [(largest, chunks)] = Counter(c["metadata"]["document_id"] for c in coming).most_common(1)
            name = next(c["metadata"]["document_name"] for c in coming if c["metadata"]["document_id"] == largest)
            alone = f", {chunks:,} of them from {name}"
    else:
        # A little less than the room: a part cut on its own can come out a passage or two longer than its share.
        share = 98 * room // len(coming)
        fits = f" (about {share}% of it fits)" if share and room < len(coming) else ""
        these, they, less = f"this {what}", "It", f"Add a smaller part of the {what}{fits}"
    count = f"{len(coming):,} passage{'' if len(coming) == 1 else 's'} (roughly 500 characters each)"
    left = f"has room for {room:,} more" if room else "has no room left"
    return (
        f"There is not enough room{where} for {these}. {they} would add {count}{alone}, and {whose} {left}: {limit}. "
        f"{'Nothing' if documents > 1 else 'None of it'} was added. {less}, or delete a file first."
    )


def _documents_of(passages: Sequence[Dict[str, Any]]) -> Set[str]:
    return {p["metadata"]["document_id"] for p in passages}


def _first_line(exc: BaseException, limit: int = 200) -> str:
    text = str(exc).strip().splitlines()
    return (text[0] if text else type(exc).__name__)[:limit]


def _summarize(records: Sequence[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """One entry per document, oldest first, from its chunks' shared metadata."""
    documents: Dict[str, Dict[str, Any]] = {}
    for record in records:
        meta = record.get("metadata") or {}
        doc_id = meta.get("document_id")
        if not doc_id:
            continue
        doc = documents.get(doc_id)
        if doc is None:
            doc = documents[doc_id] = {
                "doc_id": doc_id, "document_name": None, "source_path": None,
                "owner_id": meta.get("owner_id"), "added_at": meta.get("added_at"), "chunk_count": 0,
                "words_only": False,  # until ``RAGPipeline._library_of`` knows better
            }
        doc["chunk_count"] += 1
        for key in ("document_name", "source_path"):
            if doc[key] is None:
                doc[key] = meta.get(key)
    return documents


class Holdings(NamedTuple):
    """What the library holds in all (:meth:`RAGPipeline.holdings`)."""

    files: int
    passages: int
    #: The accounts that own at least one file.
    owners: FrozenSet[str]
    #: Files without an owner. Where people have accounts they are the admin's.
    unowned: int = 0


class Added(int):
    """How many chunks were stored, and in ``replaced`` how many stored ones went
    for them. So the library has grown by the one less the other. ``not_cleaned``
    is as in :class:`Removed`, for a library that was replaced. ``documents`` are the ids
    of the documents they belong to: any other that was to be added was there already."""

    replaced: int
    not_cleaned: int
    documents: FrozenSet[str]
    kept: int = 0  # of a file that took the place of another: how many passages are the same, so that no vector was made for them
    files_removed: int = 0  # with ``reset``: how many files went before these came

    def __new__(cls, stored: int, replaced: int = 0, not_cleaned: int = 0, documents: Collection[str] = ()) -> Added:
        added = super().__new__(cls, stored)
        added.replaced, added.not_cleaned, added.documents = replaced, not_cleaned, frozenset(documents)
        return added


class Removed(int):
    """How many chunks went, and in ``not_cleaned`` how many places may still hold
    their text, because it could not be cleared out of them: stored indexes and exports
    (see ``indexing.manager.Forgotten``), the files of the library itself, the cache.
    No search finds it there, and the log says which they are."""

    not_cleaned: int
    files: int = 0  # of a wipe: how many files went
    kept_of_others: int = 0  # of a wipe: how many files of other accounts stayed

    def __new__(cls, chunks: int, not_cleaned: int = 0) -> Removed:
        removed = super().__new__(cls, chunks)
        removed.not_cleaned = not_cleaned
        return removed


def _goes(owner: Any, by: Optional[str], unowned: bool) -> bool:
    """Whether what belongs to ``owner`` is ``by``'s to remove. ``unowned``: whether those without an owner are theirs."""
    return unowned if owner is None else owner == by


def _owner_of(record: Dict[str, Any]) -> Any:
    return (record.get("metadata") or {}).get("owner_id")


class _Share(NamedTuple):
    """The stored library as a wipe or a replacement by one account finds it (``RAGPipeline._split``)."""

    everything: bool  # all of it goes, also what nothing says the owner of
    records: List[Dict[str, Any]]  # the passages that can be read
    going: Set[str]  # the ids of those that go, and the keys of those that cannot be read
    files: Set[str]  # the files that go
    owners: Set[Any]  # whose they are: None for those without an owner
    others: Set[str]  # the files that stay
    width: Optional[int] = None  # the numbers in a vector of a passage that stays
    unplaced: int = 0  # rows that do not open and say of no file that they are of it
    mine: bool = False  # a member's: what goes is theirs alone, and so is the cache that is cleared


#: Rows that do not open (``DatabaseVectorStore.opened``): the key of each, and its metadata where that still opens.
Shut = Sequence[Tuple[str, Optional[Dict[str, Any]]]]


def _share_of(
    records: List[Dict[str, Any]], going: Set[str], *, everything: bool, width: Optional[int] = None, shut: Shut = (),
    mine: bool = False,
) -> _Share:
    gone = [r for r in records if r["chunk_id"] in going]
    said = [meta for _, meta in shut if meta and meta.get("document_id")]
    files = set(_summarize(gone)) | {meta["document_id"] for meta in said}
    return _Share(
        everything, records, going | {key for key, _ in shut}, files,
        {_owner_of(r) for r in gone} | {meta.get("owner_id") for meta in said},
        set() if everything else set(_summarize([r for r in records if r["chunk_id"] not in going])) - files, width,
        sum(1 for _, meta in shut if not (meta and meta.get("document_id"))), mine,
    )


def _all_of(records: List[Dict[str, Any]], shut: Shut = ()) -> _Share:
    return _share_of(records, {r["chunk_id"] for r in records}, everything=True, shut=shut)


def _with_a_passage_lost(records: List[Dict[str, Any]], shut: Shut) -> Set[str]:
    """The files that lose a passage to a row that does not open: those that such a row still says it is of, and those
    whose passages are not numbered from 0 on without a gap. Such a file goes whole: with a passage missing it would
    be searched and answered from as if it were all there, and nothing would show it. Not told: the loss of the last
    passages of a file, by rows that no longer say whose they are."""
    lost = {meta["document_id"] for _, meta in shut if meta and meta.get("document_id")}
    places: Dict[str, Set[int]] = {}
    for record in records:
        meta = record.get("metadata") or {}
        doc_id, place = meta.get("document_id"), meta.get("chunk_index")
        if doc_id and isinstance(place, int):
            places.setdefault(doc_id, set()).add(place)
    return lost | {doc_id for doc_id, found in places.items() if len(found) <= max(found)}


def _to_exchange(
    cuts: Dict[str, List[Dict[str, Any]]], records: Sequence[Dict[str, Any]], reset: bool, embed_again: Collection[str],
) -> Tuple[List[Dict[str, Any]], Set[str]]:
    """The chunks to store so that ``records`` holds each document as ``cuts`` has it
    (nothing else, with ``reset``), and the ids of the stored ones that go for them.
    The documents ``embed_again`` are stored anew even if they are cut the same."""
    if reset:
        return [c for chunks in cuts.values() for c in chunks], {r["chunk_id"] for r in records}
    stored: Dict[str, Set[str]] = {doc_id: set() for doc_id in cuts}
    for record in records:
        doc_id = (record["metadata"] or {}).get("document_id")
        if doc_id in stored:
            stored[doc_id].add(record["chunk_id"])
    changed = [
        doc_id for doc_id, chunks in cuts.items()
        if doc_id in embed_again or {c["chunk_id"] for c in chunks} != stored[doc_id]
    ]
    return (
        [c for doc_id in changed for c in cuts[doc_id]],
        {chunk_id for doc_id in changed for chunk_id in stored[doc_id]},
    )


@dataclass(frozen=True)
class Library:
    """Everything one search reads. Never changed in place: replaced as a whole
    whenever the library changes (ingest, delete, index switch, reload, wipe).

    A search takes it once and uses nothing else, so who may read what is
    judged from the very state that is searched: an old "who owns what" is
    never combined with a newer index, or the other way round.
    """

    store: VectorStoreProtocol  # the live vector store: the default one, or a named index
    default_store: Optional[VectorStoreProtocol] = None  # the one built at ingestion
    retriever: Optional[HybridRetriever] = None  # None: nothing to search
    records: List[Dict[str, Any]] = field(default_factory=list)
    corpus: List[str] = field(default_factory=list)
    documents: Dict[str, Dict[str, Any]] = field(default_factory=dict)  # see ``_summarize``
    fingerprint: Optional[str] = None  # of the chunk ids; keys the retrieval cache
    index_name: Optional[str] = None  # None: the default store is live
    index_use: Optional[str] = None  # new each time a named index goes live: another may have had its name
    problem: Optional[str] = None  # why the stored library is not being served
    # Whether the files without an owner are a viewer's to read (``RAGPipeline._reads_unowned``).
    # Where that is not said they are nobody's: a library made without it shows too little, not too much.
    reads_unowned: Callable[[Optional[str]], bool] = field(default=lambda viewer: False, repr=False, compare=False)
    # Who may read which documents, from ``documents``.
    shared: FrozenSet[str] = field(init=False)
    owned: Dict[str, FrozenSet[str]] = field(init=False)
    # Made with the library, not at first use: how long that takes would tell the
    # first person to look something up how much everyone has stored.
    by_chunk_id: Dict[str, Dict[str, Any]] = field(init=False)  # each passage by its id
    # The documents, likewise, that the default store has vectors of another model for.
    words_only: FrozenSet[str] = field(init=False)
    # Where in ``records`` the passages of each document are: see ``passages_of``.
    _rows: Dict[str, List[int]] = field(init=False)

    def __post_init__(self) -> None:
        shared: set = set()
        owned: Dict[str, set] = {}
        for doc_id, doc in self.documents.items():
            if doc["owner_id"] is None:
                shared.add(doc_id)
            else:
                owned.setdefault(doc["owner_id"], set()).add(doc_id)
        object.__setattr__(self, "shared", frozenset(shared))
        object.__setattr__(self, "owned", {owner: frozenset(ids) for owner, ids in owned.items()})
        words_only = frozenset(doc_id for doc_id, doc in self.documents.items() if doc.get("words_only"))
        object.__setattr__(self, "words_only", words_only)
        rows: Dict[str, List[int]] = {doc_id: [] for doc_id in self.documents}
        by_chunk_id: Dict[str, Dict[str, Any]] = {}
        for row, record in enumerate(self.records):
            belongs_to = (record.get("metadata") or {}).get("document_id")
            if belongs_to in rows:
                rows[belongs_to].append(row)
            if record.get("chunk_id"):
                by_chunk_id[record["chunk_id"]] = record
        object.__setattr__(self, "_rows", rows)
        object.__setattr__(self, "by_chunk_id", by_chunk_id)

    def readable(
        self, viewer: Viewer, document_ids: Optional[Collection[str]] = None, *, sign_in_required: bool = False,
    ) -> Optional[FrozenSet[str]]:
        """The documents a search for ``viewer`` may read, within ``document_ids``
        when given: those can narrow it, never widen it. ``None`` means every
        document, so the search needs no filter. Everything that shows a file, or
        says that it is there, asks here.

        With ``sign_in_required`` an account gets its documents even when they
        are every one: a search without a filter takes another path, and how
        long it took would tell a member whether anyone else has files. A server
        without sign-in has one trusted user, and keeps the unfiltered path.
        """
        visible: Optional[FrozenSet[str]] = None
        if viewer is not NO_FILTER:
            mine = frozenset() if viewer is None else self.owned.get(viewer, frozenset())
            # Asked whether there is a file without an owner or not: how long a read takes must not tell.
            if self.reads_unowned(viewer):
                mine |= self.shared
            if (sign_in_required and viewer is not None) or len(mine) < len(self.documents):
                visible = mine
        if document_ids is None:
            return visible
        wanted = frozenset(document_ids)
        return wanted if visible is None else wanted & visible

    def may_read(self, viewer: Viewer, doc_id: str) -> bool:
        """Whether ``doc_id`` is among the documents ``readable`` gives ``viewer``, looked up for that one alone."""
        doc = self.documents.get(doc_id)
        if viewer is NO_FILTER:
            return doc is not None
        # Asked first, whatever is there: a document without an owner must take no longer to refuse than one that never was.
        unowned = self.reads_unowned(viewer)
        return doc is not None and (unowned if doc["owner_id"] is None else doc["owner_id"] == viewer)

    def passages_of(self, doc_id: str) -> List[Dict[str, Any]]:
        """The passages of a document, in the order of its text. One that an earlier
        version stored in two cuts has some numbers twice, until it is added again.

        No other passage is looked at: how long this takes says nothing about how
        much other people have stored. Who may read the document is for the caller
        to ask first (see ``readable``).
        """
        passages = [self.records[row] for row in self._rows[doc_id]]
        return sorted(passages, key=lambda record: (record["metadata"]["chunk_index"], record["chunk_id"]))


@dataclass(frozen=True)
class VectorPage:
    """Some of the passages a person may read, with their vectors."""

    total: int  # passages there are for them, on all the pages
    passages: List[Dict[str, Any]]
    vectors: Any  # float32, a row for each of ``passages``
    notice: Optional[str] = None  # why there are none, in words for that person
    left_out: int = 0  # passages that are on no page: another model made their vectors


def _with_scores(retriever: HybridRetriever, found: Dict[str, List[Any]]) -> Iterator[Tuple[Any, ...]]:
    """What a vector search found, for ``Steps.found``: with similarities, not distances."""
    return zip(found["ids"], found["documents"], found["metadatas"], retriever.similarities(found))


def _looked_in(library: Library, asked_store: bool, scope: Optional[FrozenSet[str]]) -> Dict[str, Any]:
    """How a vector search went about it, for ``Steps.found``. If it passed documents
    over (see ``HybridRetriever``), ``left_out`` says how many."""
    assert library.retriever is not None
    how: Dict[str, Any] = {"method": "index", "index_name": library.index_name} if asked_store else {"method": "scan"}
    words_only = library.retriever.words_only
    left_out = len(words_only if scope is None else words_only & scope)
    return {**how, "left_out": left_out} if left_out else how


class RAGPipeline:
    """End-to-end RAG system combining retrieval and generation."""

    # Why the chat model saved in Settings is not the one that answers, in words
    # for the admin, or None when it is. Kept by ``src.api.sync``.
    chat_model_problem: Optional[str] = None

    def __init__(
        self,
        index_dir: Optional[str] = None,
        llm_model: Optional[str] = None,
        settings: Optional[Settings] = None,
        reranker: Optional[RerankerProtocol] = None,
        enable_reranker: Optional[bool] = None,
        expansion_pipeline: Optional[Any] = None,
        enable_expansion: Optional[bool] = None,
        cache: Optional[SafeCache] = None,
        enable_cache: Optional[bool] = None,
    ):
        """
        Args:
            index_dir: Where indices are stored. Defaults to ``indices/rag_system``
                under the project root, whatever directory the process starts in.
            llm_model: Ollama model name. Defaults to the chat model that the environment
                fixes, if it does (``src.providers.environment``), and else to ``settings.llm.model``.
            settings: Preconfigured ``Settings``; defaults to the cached singleton.
                Explicit arguments override it.
            reranker / expansion_pipeline / cache: Pre-built components to inject.
                When omitted they are built from settings (lazily for the first two).
            enable_reranker / enable_expansion / enable_cache: Override the
                corresponding setting; ``None`` follows settings.
        """
        self.settings = settings or get_settings()
        configure_from_settings(self.settings)

        # Tolerate Windows-style separators in user input.
        index_path = (
            Path(str(index_dir).replace("\\", "/")) if index_dir
            else data_path(Path("indices") / "rag_system", self.settings)
        )
        self.index_dir = str(index_path)
        # The text of the files is kept in the accounts' database, and only for the server's own library: one in a folder of
        # its own holds other files.
        self._has_texts = index_dir is None or self.settings.vector_store.backend == "database"
        # Named indexes are snapshots of the library, so they must forget what
        # the library forgets. Set by the app where named indexes exist.
        self.index_manager: Optional[Any] = None
        # Accounts deleted while this process ran: see ``forget_account``.
        self._gone: Set[str] = set()

        self.enable_cache = self.settings.cache.backend != "none" if enable_cache is None else bool(enable_cache)
        if cache is not None:
            self.cache = cache
        elif self.enable_cache:
            self.cache = make_cache(self.settings.cache)
        else:
            self.cache = make_cache(self.settings.cache.model_copy(update={"backend": "none"}))

        # Built from THIS pipeline's settings (not the global singleton) so an
        # injected Settings, e.g. profile=multilingual, is honored.
        ecfg = self.settings.embedder
        embedder = Embedder(
            model_name=ecfg.model_name,
            device=ecfg.device,
            normalize=ecfg.normalize,
            query_prefix=ecfg.query_prefix,
            passage_prefix=ecfg.passage_prefix,
            engine=ecfg.engine,
        )
        self.embedder = CachingEmbedder(embedder, self.cache) if self.enable_cache else embedder
        # For work done for no account. What that cached, ``forget_account`` would not find.
        self.uncached_embedder = embedder

        self.chunker = TextChunker(
            chunk_size=self.settings.chunker.chunk_size,
            overlap=self.settings.chunker.overlap,
        )

        # Backend-specific subdir: switching backends never loads an
        # incompatible index. Ingestion always writes here, even while a named
        # index is serving retrieval.
        self._default_store_dir = str(index_path / self.settings.vector_store.backend)
        self._open_library()

        lcfg = self.settings.llm
        # Kept, because the settings follow the chat model to wherever it is moved.
        self._ollama = ChatModelConfig(
            model=llm_model or lcfg.model,
            base_url=lcfg.base_url,
            request_timeout_s=lcfg.request_timeout_s,
        )
        self.llm = make_chat_provider(self._ollama)
        fixed = None if llm_model else fixed_chat_model(self.settings)
        if fixed is not None:
            self.set_chat_provider(fixed)

        # Optional stages are constructed on first use, only if enabled.
        self.enable_reranker = self.settings.reranker.enabled if enable_reranker is None else enable_reranker
        self._reranker: Optional[RerankerProtocol] = reranker
        self._reranker_failed_at: Optional[float] = None  # when its model could not be loaded, by ``time.monotonic``
        self.enable_expansion = (
            self.settings.query_expansion.enabled if enable_expansion is None else enable_expansion
        )
        self._expansion_pipeline = expansion_pipeline

        # Set when documents live in the database, where other instances may
        # change the corpus. Either way it survives a restart.
        self.corpus_version: Optional[int] = None
        if self.settings.vector_store.backend == "database":
            self._adopt(self._library.store)
        else:
            if self._has_an_earlier_name():
                logger.info(
                    "The library on this disk was stored by an earlier version, under the name %s. "
                    "It stays there and is used as before.", self._collection,
                )
            self._restore()

        logger.info(
            "Pipeline ready: index_dir=%s llm=%s reranker=%s expansion=%s cache=%s",
            self.index_dir, self.llm.model, self.enable_reranker, self.enable_expansion,
            self.cache.backend_name,
        )
        texts = self._texts()
        if texts is not None:
            texts.sweep(self)

    # ------------------------------------------------------------------ #
    # The live library, read whole. Each property reads it once; code that
    # needs two of them together reads ``self._library`` once instead.
    # ------------------------------------------------------------------ #

    @property
    def vector_store(self) -> VectorStoreProtocol:
        return self._library.store

    @property
    def _default_vector_store(self) -> Optional[VectorStoreProtocol]:
        return self._library.default_store

    @property
    def hybrid_retriever(self) -> Optional[HybridRetriever]:
        return self._library.retriever

    @property
    def bm25_retriever(self) -> Optional[BM25Retriever]:
        retriever = self._library.retriever
        return retriever.bm25 if retriever is not None else None

    @property
    def chunk_records(self) -> List[Dict[str, Any]]:
        return self._library.records

    @property
    def corpus(self) -> List[str]:
        return self._library.corpus

    @property
    def _documents(self) -> Dict[str, Dict[str, Any]]:
        return self._library.documents

    @property
    def document_count(self) -> int:
        return len(self._library.documents)

    @property
    def corpus_fingerprint(self) -> Optional[str]:
        """Changes with the chunks; drives retrieval-cache invalidation."""
        return self._library.fingerprint

    @property
    def active_index_name(self) -> Optional[str]:
        return self._library.index_name

    @property
    def library_problem(self) -> Optional[str]:
        """Why the stored library is not being served, in plain words; ``None``
        when it is. While set, nothing is searchable and files can only be added
        by replacing the library."""
        return self._library.problem

    @property
    def library_notice(self) -> Optional[str]:
        """What to tell someone who is not the admin while ``library_problem``
        is set, so their empty library is not taken for lost files."""
        return LIBRARY_UNAVAILABLE if self._library.problem else None

    @property
    def chat_model_missing(self) -> Optional[ChatModelMissing]:
        """Why there is no chat model to ask, as a code for a program and a
        sentence for whoever needs one, or ``None``. A hosted server has no
        Ollama of its own, so until the admin chooses a provider, and while the
        chosen one cannot be used, nothing can be restated, reworded or answered.
        Nor can it, on any server, without the API key that a provider takes. And
        where the model may not be used from where the request comes (src/where_offered.py).

        One that failed the last time is not missing: it is asked again (``ModelProvider.trouble``)."""
        if not where_offered.offered_here():
            return "not_offered_here", where_offered.ANSWERS
        if getattr(self.llm, "lacks_key", False):
            return "chat_model_not_in_use", CHAT_MODEL_NOT_IN_USE
        if self.settings.storage != "database" or self.llm.name != "ollama":
            return None
        return ("chat_model_not_in_use", CHAT_MODEL_NOT_IN_USE) if self.chat_model_problem else ("no_chat_model", NO_CHAT_MODEL)

    @property
    def chat_model_cannot_answer(self) -> Optional[ChatModelMissing]:
        """The same, and also of one that is asked all the same but could not
        answer the last time, for whoever wants to know how things stand. One that
        is not offered to whoever asks says only that."""
        in_trouble = self.chat_model_missing is None and self.llm.trouble is not None
        return ("chat_model_not_in_use", CHAT_MODEL_NOT_IN_USE) if in_trouble else self.chat_model_missing

    @property
    def _rewords(self) -> bool:
        """Whether a question is searched for in other words too: that is switched
        on, and there is a chat model to come up with them. One set for that alone
        runs in Ollama, which a hosted server does not have."""
        one_of_its_own = self.settings.query_expansion.expansion_model and self.settings.storage != "database"
        return (
            self.enable_expansion and where_offered.offered_here()
            and (bool(one_of_its_own) or self.chat_model_missing is None)
        )

    # ------------------------------------------------------------------ #
    # Ingestion
    # ------------------------------------------------------------------ #

    def ingest_documents(
        self,
        documents: List[str],
        metadatas: Optional[List[Dict]] = None,
        reset: bool = False,
        owner_id: Optional[str] = None,
        owner_cap: Optional[int] = None,
        instead_of: Optional[str] = None,
    ) -> Added:
        """Chunk raw text and add it to the library. One that is there already is not
        stored twice (see :meth:`_index_chunks`). With ``reset`` the documents take the
        place of what :meth:`reset_index` by ``owner_id`` would remove: everything where
        nobody signs in, and where people have accounts the owner's own files.

        ``owner_id`` makes the documents private to that account; without it
        they have no owner, as every file where nobody signs in. ``owner_cap`` bounds
        how many chunks the owner may hold in total. ``instead_of`` is a document of the same owner that the
        only one given takes the place of, in one step.
        """
        logger.info("Ingesting %d documents (reset=%s)", len(documents), reset)
        added_at = int(time.time())
        cuts: Dict[str, List[Dict[str, Any]]] = {}
        ids: List[str] = []
        for i, doc in enumerate(documents):
            meta = {k: v for k, v in (metadatas[i] if metadatas else {}).items() if k not in _FROM_THE_FILE}
            meta.setdefault("document_name", f"document_{i}")
            doc_id, holder = self._id_and_owner(doc, owner_id, reset)
            ids.append(doc_id)
            cuts[doc_id] = self.chunker.chunk_text(doc, metadata=_stamped(meta, holder, added_at), doc_id=doc_id)
        added = self._index_chunks(cuts, reset=reset, owner_id=owner_id, owner_cap=owner_cap, instead_of=instead_of)
        texts = self._texts()
        if texts is not None:
            texts.keep_texts(self, documents, metadatas, owner_id, added, instead_of, ids=ids)
        return added

    def id_of(self, text: str, owner_id: Optional[str], *, reset: bool = False) -> str:
        """The id of the document that ``text`` is when it is added for ``owner_id``."""
        return self._id_and_owner(text, owner_id, reset)[0]

    def _id_and_owner(self, text: str, owner_id: Optional[str], reset: bool) -> Tuple[str, Optional[str]]:
        """The document that ``text`` is when added for ``owner_id``, and whose it then is.

        Where people have accounts a file without an owner is the admin's own. Added again by
        an admin it is that file, not a second one with the same words. With ``reset`` it
        goes first, so there is none to be.
        """
        own = compute_doc_id(text, owner=owner_id)
        if reset or owner_id is None or not self.settings.auth.required:
            return own, owner_id
        library = self._library
        # Asked before anything is looked up: how long adding a text takes must not say that the admin has it.
        reads = library.reads_unowned(owner_id)
        unowned = compute_doc_id(text)
        there = library.documents.get(unowned)
        if not reads or own in library.documents or there is None or there["owner_id"] is not None:
            return own, owner_id
        return unowned, None

    def ingest_files(
        self,
        paths: List[Any],
        reset: bool = False,
        registry: Optional[Any] = None,
        max_file_size_bytes: Optional[int] = None,
        fail_fast: Optional[bool] = None,
        owner_id: Optional[str] = None,
        owner_cap: Optional[int] = None,
        instead_of: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Load and index files of any registered format.

        Failures are collected per file unless ``fail_fast`` is set; a file that
        holds no text is one, and so is one that there is no room for beside those before
        it. All the others are stored in one step. Returns ``{"successes": [path…], "failures":
        [{"path", "reason"}…], "incomplete": [{"path", "reason"}…], "already_here": [{"path",
        "doc_id", "document_name"}…], "chunks": int, "replaced": int, "not_cleaned": int}``, the
        last three as in :class:`Added`. ``incomplete`` are those of the successes that could not
        be read whole, and ``already_here`` those whose text the library had, each with the document
        that holds it. ``reset``, ``owner_id``, ``owner_cap`` and ``instead_of``
        work as in :meth:`ingest_documents`; with the last there is also ``kept``, as in :class:`Added`, and ``by``, the document
        that the one file is, or None if it was not stored.
        """
        from src.loaders import LoaderError, default_registry

        self._check_may_add(reset)
        cfg = self.settings.ingestion
        registry = registry or default_registry(cfg.ocr_lang)
        size_cap = cfg.max_file_size_bytes if max_file_size_bytes is None else max_file_size_bytes
        fail_fast = cfg.fail_fast if fail_fast is None else fail_fast
        logger.info("Ingesting %d files (reset=%s, fail_fast=%s)", len(paths), reset, fail_fast)

        read: List[Tuple[str, str, str]] = []  # of each file: its path as it was given, the whole one, the document it is
        failures: List[Dict[str, str]] = []
        incomplete: List[Dict[str, str]] = []
        cuts: Dict[str, List[Dict[str, Any]]] = {}
        texts, texts_read = self._texts(), {}
        added_at = int(time.time())
        # The log names a file by its place in the batch: an uploaded file's name
        # is its owner's business, and the reason quotes it.
        for number, path in enumerate(map(Path, paths), start=1):
            try:
                resolved = path.expanduser().resolve(strict=True)
                size = resolved.stat().st_size
                if size > size_cap:
                    raise LoaderError(
                        f"{resolved.name} is {size} bytes; exceeds max_file_size_bytes={size_cap}"
                    )
                loader = registry.find(resolved)
                logger.info("Loading file %d of %d (%d bytes) with %s", number, len(paths), size, loader.name)
                document = loader.load(resolved)
                doc_id, holder = self._id_and_owner(document.total_text, owner_id, reset)
                chunks = self._chunks_from_loaded_document(document, doc_id, holder, added_at)
                if not chunks:  # else it would pass for one that was added, or was there already
                    raise LoaderError(document.problem or NO_TEXT)
                cuts[doc_id] = chunks
                if texts is not None:
                    texts_read[doc_id] = texts.of_a_file(document)
                read.append((str(path), str(resolved), doc_id))
                missing = [document.problem, UNREAD_CHARACTERS if "\ufffd" in document.total_text else None]
                if any(missing):
                    logger.warning("File %d of %d could not be read whole", number, len(paths))
                    incomplete.append({"path": str(path), "reason": " ".join(filter(None, missing))})
            except Exception as exc:
                reason = f"{type(exc).__name__}: {exc}"
                logger.error("Failed to ingest file %d of %d (%s)", number, len(paths), type(exc).__name__)
                failures.append({"path": str(path), "reason": reason})
                if fail_fast:
                    raise

        added = Added(0)
        no_room: Dict[str, str] = {}
        if any(cuts.values()):
            added = self._index_chunks(
                cuts, reset=reset, owner_id=owner_id, owner_cap=owner_cap, no_room=None if fail_fast else no_room,
                instead_of=instead_of,
            )
            if texts is not None:
                texts.keep(self, texts_read, owner_id, added, instead_of)
        else:
            logger.warning("No chunks produced (all files failed or empty); index untouched")
        if no_room:
            left_out = {given: f"ValueError: {no_room[doc_id]}" for given, _, doc_id in read if doc_id in no_room}
            logger.warning("%d of %d files were not added: there is no room for them", len(left_out), len(paths))
            failures += [{"path": given, "reason": reason} for given, reason in left_out.items()]
            incomplete = [file for file in incomplete if file["path"] not in left_out]
            read = [file for file in read if file[2] not in no_room]

        # Of files that say the same, the last is the one that is stored.
        stored = {doc_id: n for n, (_, _, doc_id) in enumerate(read) if doc_id in added.documents}
        already_here = [
            {"path": given, **self.known_as(doc_id)} for n, (given, _, doc_id) in enumerate(read) if stored.get(doc_id) != n
        ]
        return {
            "successes": [resolved for _, resolved, _ in read], "failures": failures, "incomplete": incomplete,
            "already_here": already_here,
            "chunks": int(added), "replaced": added.replaced, "not_cleaned": added.not_cleaned,
            **({"files_removed": added.files_removed} if added.files_removed else {}),
            **({} if instead_of is None else {"kept": added.kept, "by": read[0][2] if read else None}),
        }

    def _texts(self) -> Any:
        """What keeps the text of the files, for pipelines of one's own (``src/pipelines/sources.py``). None while those are off:
        then nothing is read or written for it."""
        if not (self.settings.pipelines.enabled and self._has_texts):
            return None
        from src.pipelines import sources

        return sources

    def _forget_texts(self, doc_ids: Optional[Collection[str]], owners: Collection[Optional[str]] = ()) -> int:
        """Take away what is kept there of these documents (None: of all). Also while pipelines are off, since they may have been
        on: whoever deletes a file is told that it is gone. Returns how many places may still hold some of it."""
        if not self._has_texts:
            return 0
        from src.pipelines import sources

        return sources.forget(self, doc_ids, owners)

    def _forget_texts_but(self, share: _Share, began: int) -> int:
        """Where rows that did not open went with nothing to say of which file they were: take away what is kept of every
        file that does not stay. As :meth:`_forget_texts` returns."""
        logger.warning(
            "%d passages that did not open could not be told to be of a file. They are gone, and a file may have lost its "
            "last passages with them", share.unplaced,
        )
        if not self._has_texts:
            return 0
        from src.pipelines import sources

        return sources.forget_all_but(self, share.others, began)

    def known_as(self, doc_id: str) -> Dict[str, Any]:
        """A stored document by its id and its name, for whoever adds the same text again."""
        return {"doc_id": doc_id, "document_name": (self.document(doc_id) or {}).get("document_name")}

    def _chunks_from_loaded_document(
        self, document, doc_id: str, owner_id: Optional[str] = None, added_at: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """Chunk page by page, numbering chunks across pages so ids stay unique."""
        chunks: List[Dict[str, Any]] = []
        for page in document.pages:
            chunks.extend(self.chunker.chunk_text(
                page.text, metadata=_stamped(page.metadata, owner_id, added_at),
                doc_id=doc_id, chunk_index_offset=len(chunks),
            ))
        return chunks

    def _open_library(self) -> None:
        """Start on the default store, under the name its contents have on this disk.

        The default name was another one in earlier versions. A library stored under
        that is the one to use while there is none under today's. It keeps its name:
        whoever goes back to an earlier version would find nothing otherwise.
        """
        self._collection = self.settings.vector_store.collection_name
        store: Any = self._open_default_store()
        if (
            self._collection == DEFAULT_COLLECTION and self.settings.vector_store.backend != "database"
            and store.holds(EARLIER_COLLECTION) and not store.holds(DEFAULT_COLLECTION)
        ):
            self._collection = EARLIER_COLLECTION
            store = self._open_default_store()
        self._library = self._empty_library(store)

    def _empty_library(self, store: VectorStoreProtocol, problem: Optional[str] = None) -> Library:
        """A library that serves nothing: none is stored, or ``problem`` says why what is stored is not served."""
        return Library(store=store, problem=problem, reads_unowned=self._reads_unowned)

    def _reads_unowned(self, viewer: Optional[str], there: Optional[bool] = None) -> bool:
        """Whether the files without an owner are ``viewer``'s to read, and so to remove.

        Where nobody signs in they are everyone's. Where people have accounts they are from before files had
        owners, and the admin's own: to anyone else they are as if they were not there. The rule is applied
        when reading; nothing stored is rewritten for it.

        In a request the accounts are asked whatever is stored, so that how long it takes does not tell whether
        there is such a file. Outside one nothing times it, and the library can be in use where no accounts
        database is set up: there they are asked only where there is a file to ask about (``there``, and unless
        said, what the library holds).
        """
        if not self.settings.auth.required:
            return True
        if viewer is None:
            return False
        from src.auth import service

        if not service.in_a_request() and not (self._library.shared if there is None else there):
            return False
        return service.is_admin_account(viewer)

    def _has_an_earlier_name(self) -> bool:
        return self._collection != self.settings.vector_store.collection_name

    def _open_default_store(self) -> VectorStoreProtocol:
        cfg = self.settings.vector_store
        return make_vector_store(
            persist_directory=self._default_store_dir,
            collection_name=self._collection,
            backend=cfg.backend,
            index_type=cfg.faiss_index_type,
            hnsw_m=cfg.faiss_hnsw_m,
            hnsw_ef_construction=cfg.faiss_hnsw_ef_construction,
            hnsw_ef_search=cfg.faiss_hnsw_ef_search,
        )

    def _index_chunks(
        self, cuts: Dict[str, List[Dict[str, Any]]], reset: bool,
        owner_id: Optional[str] = None, owner_cap: Optional[int] = None, no_room: Optional[Dict[str, str]] = None,
        instead_of: Optional[str] = None,
    ) -> Added:
        """Embed and store documents, each given by its id as the chunks it is cut
        into now, then rebuild BM25.

        With ``reset`` what goes first is what :meth:`reset_index` by ``owner_id``
        would take, whose new files these are, and what would stay there stays here.
        The vectors must still fit those that stay, or nothing is stored.

        Where there is no room for all of them, none is stored and the reason is raised.
        Given ``no_room``, those that do fit are stored, and it holds the others by their
        ids, each with its reason.

        A document that is stored with just these chunks is left alone. One that is
        stored with others (it was cut by an earlier version, or before the passage
        size was changed), or with the vectors of another embedding model, has all
        of them replaced. The document ``instead_of``, if it is the owner's and another one, goes as they come:
        the vectors of the passages that they have in common are taken over.

        Nothing live changes until the new vectors are safely written, all in one
        step, so a failed ingest leaves the current corpus searchable.
        """
        self._check_may_add(reset)
        cuts = {doc_id: chunks for doc_id, chunks in cuts.items() if chunks}
        if not cuts:
            raise ValueError("No text content to index.")

        vectors: Dict[str, Any] = {}  # by chunk id: starting over does not embed again
        kept = 0
        began = int(time.time())
        while True:
            if self._changed_elsewhere():
                self.reload_corpus()
                self._check_may_add(reset)
            share = self._split(owner_id) if reset else None
            stored = self._library.records if share is None else share.records
            replaced = set() if instead_of is None or instead_of in cuts else self._passages_of_mine(instead_of, owner_id, stored)
            if replaced:
                stored = [r for r in stored if r["chunk_id"] not in replaced]
            embed_again = set() if reset else self._embedded_otherwise(cuts)
            fitting = cuts
            if no_room is not None:
                no_room.clear()
                beside = stored if share is None else [r for r in stored if r["chunk_id"] not in share.going]
                if share is not None and share.everything:
                    beside = []
                fitting = self._that_fit(cuts, beside, embed_again, owner_id, owner_cap, no_room)
            coming, gone = _to_exchange(fitting, stored, reset, embed_again)
            if share is not None and not share.everything:
                gone = set(share.going)
            if replaced and fitting:  # if it does not fit, the old one stays
                gone |= replaced
            elif not coming:
                logger.info("Nothing to add: every chunk is already indexed")
                return Added(0)
            stays = [r for r in stored if r["chunk_id"] not in gone]
            self._check_room(stays, coming, owner_id, owner_cap)
            to_embed = [c for c in coming if c["chunk_id"] not in vectors]
            at_hand = {} if reset else self._vectors_at_hand(to_embed, embed_again, instead_of if replaced else None)
            kept += len(at_hand)
            vectors.update(self._embed(to_embed, owner_id, at_hand))
            if share is not None and share.width is not None and len(vectors[coming[0]["chunk_id"]]) != share.width:
                raise ValueError(another_model_made(share.width, len(vectors[coming[0]["chunk_id"]])))

            store = self._open_default_store()
            library = None
            if self.corpus_version is None:
                # Made before the chunks are written: nothing can go wrong after that.
                new = [{key: c[key] for key in ("text", "chunk_id", "metadata")} for c in coming]
                library = self._library_of(store, stays + new)
            try:
                store.exchange(
                    None if share is not None and share.everything else gone,
                    texts=[c["text"] for c in coming],
                    embeddings=[vectors[c["chunk_id"]] for c in coming],
                    metadatas=[c["metadata"] for c in coming],
                    ids=[c["chunk_id"] for c in coming],
                    version=self.corpus_version,
                )
            except StoreChanged:
                continue
            if library is None:
                self._adopt(store)
            else:
                self._library = library
            not_cleaned = 0
            if share is not None:  # the text of what was just replaced is not to stay on the disk
                if self.index_manager is not None:
                    forgotten = (
                        self.index_manager.forget_all() if share.everything else self.index_manager.forget_documents(share.files)
                    )
                    not_cleaned = forgotten.not_cleaned
                not_cleaned += (not store.settle()) + (not self.cache.clear())
                not_cleaned += self._forget_texts(None) if share.everything else self._forget_texts(share.files, share.owners)
                if share.unplaced and not share.everything:
                    not_cleaned += self._forget_texts_but(share, began)
                logger.info(
                    "The library was replaced: %d files (%d passages) removed, %d files of other accounts stayed",
                    len(share.files), len(gone), len(share.others),
                )
            elif replaced:  # nor that of the file whose place was taken
                if self.index_manager is not None:
                    not_cleaned = self.index_manager.forget_documents({instead_of}).not_cleaned
                not_cleaned += not store.settle()
            logger.info(
                "Ingestion complete: %d chunks added, %d replaced, %d documents and %d chunks in total, fingerprint=%s",
                len(coming), len(gone), self.document_count, len(self.corpus), self.corpus_fingerprint,
            )
            added = Added(len(coming), replaced=len(gone), not_cleaned=not_cleaned, documents=_documents_of(coming))
            if replaced:
                added.kept = kept
            if share is not None:
                added.files_removed = len(share.files)
            return added

    def _passages_of_mine(self, doc_id: str, owner_id: Optional[str], stored: List[Dict[str, Any]]) -> Set[str]:
        """The ids of the passages of ``doc_id``, if it is ``owner_id``'s to give its place to another file: their own, or
        for an admin one without an owner."""
        unowned = owner_id is None or (self.settings.auth.required and self._library.reads_unowned(owner_id))
        return {
            r["chunk_id"] for r in stored
            if r["metadata"].get("document_id") == doc_id and _goes(r["metadata"].get("owner_id"), owner_id, unowned)
        }

    def _that_fit(
        self, cuts: Dict[str, List[Dict[str, Any]]], stored: List[Dict[str, Any]], embed_again: Collection[str],
        owner_id: Optional[str], owner_cap: Optional[int], no_room: Dict[str, str],
    ) -> Dict[str, List[Dict[str, Any]]]:
        """Those of the documents ``cuts`` that there is room for beside ``stored``, each beside the ones
        before it. ``no_room`` gets the others, with the reason: a long one keeps no other out."""
        if self.settings.ingestion.max_chunks is None and (owner_cap is None or not owner_id):
            return cuts
        fitting: Dict[str, List[Dict[str, Any]]] = {}
        stays = stored
        for doc_id, chunks in cuts.items():
            coming, gone = _to_exchange({doc_id: chunks}, stored, False, embed_again)
            beside = [r for r in stays if r["chunk_id"] not in gone] if gone else stays
            try:
                if coming:
                    self._check_room(beside, coming, owner_id, owner_cap)
            except ValueError as exc:
                no_room[doc_id] = str(exc)
                continue
            fitting[doc_id] = chunks
            stays = beside + coming
        return fitting

    def _check_room(
        self, stays: List[Dict[str, Any]], coming: List[Dict[str, Any]], owner_id: Optional[str], owner_cap: Optional[int],
    ) -> None:
        """Refuse the ``coming`` chunks if there is no room for all of them beside those that stay."""
        cap = self.settings.ingestion.max_chunks
        full = cap is not None and len(stays) + len(coming) > cap
        if owner_cap is not None and owner_id:
            mine = sum(1 for r in stays if (r["metadata"] or {}).get("owner_id") == owner_id)
            if full or mine + len(coming) > owner_cap:
                # The same words for both, and of the room only the account's own. If they said how full the
                # server is, a member could work out how much everyone has stored.
                raise ValueError(_no_room(
                    coming, "", "your account", owner_cap - mine,
                    f"each account can hold {owner_cap:,} passages on this server, or fewer while the server is full",
                ))
        if full and cap is not None:
            raise ValueError(_no_room(
                coming, " on this server", "it", cap - len(stays), f"the server holds up to {cap:,} passages in all",
            ))

    def _vectors_at_hand(
        self, chunks: List[Dict[str, Any]], embed_again: Collection[str], instead_of: Optional[str] = None,
    ) -> Dict[str, Any]:
        """The vectors, by the id of the chunk, of those of ``chunks`` that their document
        is stored with already, by text, under another id: it was cut anew, and they moved.
        About a fifth of a file from an earlier version. Not of the documents ``embed_again``.
        Likewise those that the document ``instead_of`` is stored with, whose place they take."""
        library = self._library
        passages: Dict[Tuple[str, str], Dict[str, Any]] = {}
        for doc_id in (_documents_of(chunks) & library.documents.keys()) - library.words_only - set(embed_again):
            passages.update({(doc_id, p["text"]): p for p in library.passages_of(doc_id)})
        if instead_of is not None and instead_of not in library.words_only:
            for doc_id in _documents_of(chunks):
                passages = {**{(doc_id, p["text"]): p for p in library.passages_of(instead_of)}, **passages}
        at_hand = {c["chunk_id"]: passages.get((c["metadata"]["document_id"], c["text"])) for c in chunks}
        found = {chunk_id: p for chunk_id, p in at_hand.items() if p is not None}
        others, _ = self._told_apart(library.default_store, [*{p["metadata"]["document_id"]: p for p in found.values()}.values()])
        found = {chunk_id: p for chunk_id, p in found.items() if p["metadata"]["document_id"] not in others}
        if not found or library.default_store is None:
            return {}
        vectors = library.default_store.get_embeddings([p["chunk_id"] for p in found.values()])
        return {} if vectors is None else dict(zip(found, vectors))

    def _embed(self, chunks: List[Dict[str, Any]], owner_id: Optional[str], at_hand: Dict[str, Any]) -> Dict[str, Any]:
        """The vector of each chunk, by its id: worked out now, unless it is ``at_hand``.
        The chunk says from then on which model made it."""
        if not chunks:
            return {}
        for chunk in chunks:
            chunk["metadata"][EMBEDDED_BY] = self.embedder.model_name
        if self.settings.ingestion.detect_language:
            # Advisory metadata only — never affects which chunks are retrieved.
            from src.language import get_language_detector

            detector = get_language_detector()
            for chunk in chunks:
                chunk["metadata"]["language"] = detector.detect(chunk["text"])
        new = [c for c in chunks if c["chunk_id"] not in at_hand]
        if not new:
            return at_hand
        with cache_partition(owner_id):
            embeddings = self.embedder.encode([c["text"] for c in new], show_progress=True, input_type="passage")
        return {**at_hand, **dict(zip((c["chunk_id"] for c in new), embeddings))}

    def _check_may_add(self, reset: bool) -> None:
        """Refuse to add files next to a stored library that is not being served:
        the new ones would mix with passages nobody knows the owners of."""
        if self._library.problem and not reset:
            raise ValueError(LIBRARY_UNAVAILABLE)

    def _retrieval(self) -> Any:
        """This pipeline's retrieval settings as they are now. Retrievers read
        them at each search, so a change made at runtime reaches them too."""
        return self.settings.retrieval

    def _serve(self, store: VectorStoreProtocol, records: List[Dict[str, Any]]) -> None:
        """Make ``records``, already held by ``store``, the live library."""
        self._library = self._library_of(store, records)

    def _library_of(self, store: VectorStoreProtocol, stored: List[Dict[str, Any]]) -> Library:
        known = self._library.by_chunk_id  # these have been through this
        records = [
            r if known.get(r["chunk_id"]) is r else {**r, "metadata": readable_metadata(r.get("metadata"))} for r in stored
        ]
        documents = _summarize(records)
        words_only = self._made_otherwise(store, stored, documents)
        for doc_id in words_only:
            documents[doc_id]["words_only"] = True
        bm25 = BM25Retriever(
            corpus=records,
            language=self.settings.bm25.language,
            use_stemmer=self.settings.bm25.use_stemmer,
            before=self.bm25_retriever,
        )
        chunk_ids = frozenset(r["chunk_id"] for r in records)
        return Library(
            store=store,
            default_store=store,
            retriever=HybridRetriever(
                self.embedder, store, bm25, chunk_ids=chunk_ids, retrieval_settings=self._retrieval, words_only=words_only,
            ),
            records=records,
            corpus=[r["text"] for r in records],
            documents=documents,
            # Cache entries keyed on the old fingerprint become unreachable.
            fingerprint=CacheKeys.corpus_fingerprint(r["chunk_id"] for r in records),
            reads_unowned=self._reads_unowned,
        )

    def _made_otherwise(
        self, store: VectorStoreProtocol, stored: List[Dict[str, Any]], documents: Dict[str, Dict[str, Any]],
    ) -> FrozenSet[str]:
        """Those of ``documents`` that another embedding model made the vectors of.

        Each says which one did, in the metadata of its chunks as they are ``stored``.
        In those of the live library that note is gone, so what was known of them holds.
        A name that is not the current one is tried on a single document, because a
        model can have two (a copy in a folder has the path for one). Documents that
        earlier versions stored have no note at all: see :meth:`_told_apart`. Where
        each had to be tried, what came out is noted, so that no start does it again.
        """
        before, current = self._library, self.embedder.model_name
        passages: Dict[Any, Dict[str, Any]] = {}  # the first of each document
        for record in stored:
            passages.setdefault((record.get("metadata") or {}).get("document_id"), record)
        others: Set[str] = set()
        unsure: Dict[Optional[str], List[Dict[str, Any]]] = {}
        for doc_id in sorted(documents, key=lambda doc_id: documents[doc_id]["added_at"] or 0):
            model = passages[doc_id]["metadata"].get(EMBEDDED_BY)
            if model is None and doc_id in before.documents:
                others |= before.words_only & {doc_id}
            elif model != current:
                unsure.setdefault(model, []).append(passages[doc_id])
        for model, firsts in unsure.items():
            if model is not None and model != UNKNOWN_MODEL:
                if self._unlike(store, firsts[:1]):
                    others |= _documents_of(firsts)
                continue
            unlike, tried_each = self._told_apart(store, firsts)
            others |= unlike
            if tried_each:
                self._note_models(store, firsts, unlike)
        if others - before.words_only:
            logger.warning(
                "Another embedding model than %s made the vectors of %d of %d documents. Until those are added again, "
                "searches find them by their words only", current, len(others), len(documents),
            )
        return frozenset(others)

    def _embedded_otherwise(self, cuts: Dict[str, List[Dict[str, Any]]]) -> Set[str]:
        """Those of the documents in ``cuts`` that are stored cut the same, but with
        vectors the current embedding model does not make of them. A model can be
        exchanged under its own name, so those that pass for its own are tried too."""
        library, others, firsts = self._library, set(), []
        for doc_id in sorted(cuts.keys() & library.documents.keys(), key=lambda i: library._rows[i][0]):
            passages = library.passages_of(doc_id)
            if doc_id in library.words_only:
                others.add(doc_id)
            elif {c["chunk_id"] for c in cuts[doc_id]} == {p["chunk_id"] for p in passages}:
                firsts.append(passages[0])
        return others | self._told_apart(library.default_store, firsts)[0]

    def _told_apart(self, store: Optional[VectorStoreProtocol], passages: List[Dict[str, Any]]) -> Tuple[Set[str], bool]:
        """Which documents have vectors of another model, given a passage of each, from
        the oldest to the newest, and whether each was tried for that. Nearly always all
        are of one model, so a few are tried, spread over them, and each only if those
        do not agree."""
        spread = {round(place) for place in np.linspace(0, len(passages) - 1, SPOT_CHECKS)} if passages else set()
        unlike = self._unlike(store, [passages[place] for place in sorted(spread)])
        if unlike and len(unlike) == len(spread):
            return _documents_of(passages), False
        if unlike and len(spread) < len(passages):
            return self._unlike(store, passages), True
        return unlike, False

    def _note_models(self, store: VectorStoreProtocol, passages: List[Dict[str, Any]], unlike: Set[str]) -> None:
        """Note with ``passages`` which model made their vectors, now that it was found out."""
        try:
            store.annotate({
                p["chunk_id"]: {EMBEDDED_BY: UNKNOWN_MODEL if p["metadata"]["document_id"] in unlike else self.embedder.model_name}
                for p in passages
            }, version=getattr(store, "version", None))
        except Exception as exc:  # what was found out holds all the same
            logger.warning(
                "Which embedding model made the vectors of %d documents could not be noted, so the next start "
                "tries each of them again: %s", len(passages), why_not(exc),
            )

    def _unlike(self, store: Optional[VectorStoreProtocol], passages: List[Dict[str, Any]]) -> Set[str]:
        """The documents of those of ``passages`` that the current embedding model gives
        another vector than ``store`` has for them. None where it has none to give."""
        vectors = store.get_embeddings([p["chunk_id"] for p in passages]) if store is not None and passages else None
        if vectors is None:
            return set()
        now = self.uncached_embedder.encode([p["text"] for p in passages], show_progress=False, input_type="passage")
        lengths = np.linalg.norm(vectors, axis=1) * np.linalg.norm(now, axis=1)
        alike = np.einsum("ij,ij->i", vectors, now) >= SAME_MODEL * lengths
        return {p["metadata"]["document_id"] for p, same in zip(passages, alike) if not same}

    def _vector_problem(self, store: VectorStoreProtocol, records: List[Dict[str, Any]]) -> Optional[str]:
        """Why the stored vectors cannot be searched with the current embedder, if they cannot."""
        if not records:
            return None
        sample = store.get_embeddings([records[0]["chunk_id"]])
        if sample is None:
            return (
                "The stored library could not be read (its vectors could not be read back). "
                "Restart once that is fixed, or delete all files and add them again."
            )
        stored, current = int(sample.shape[1]), int(self.embedder.dimension)
        if stored != current:
            way_out = "Switch back, or delete all files and add them again."
            if self.settings.auth.required:  # the admin deletes their own alone
                way_out = (
                    "Switch back, or delete your files and add them again. While other accounts have files here, "
                    "only switching back helps."
                )
            return (
                f"The stored library was made with a different embedding model ({stored} numbers per passage; "
                f"the current one makes {current}). {way_out}"
            )
        return None

    def _adopt(self, store: Any) -> None:
        """Serve whatever the database store currently holds."""
        # Rows the store could not open (encrypted with another key, say) are
        # still there: they are why nothing is served, and nothing is read.
        problem = getattr(store, "load_error", None)
        records = [] if problem else store.records()
        problem = problem or self._vector_problem(store, records)
        if problem:
            logger.error("Not serving the stored library: %s", problem)
            self._library = self._empty_library(store, problem)
        elif records:
            self._serve(store, records)
        else:
            self._library = self._empty_library(store)
        self.corpus_version = store.version

    def _restore(self) -> None:
        """After a restart, serve what the default store already holds on disk.

        A library that cannot be read back, or was made with another embedding
        model, is not served as an empty one: its passages are still in the
        store. Nothing is searchable until it is fixed, or replaced or wiped.
        """
        store = self._library.store
        try:
            stored = store.records()
            records = [r for r in stored if r.get("chunk_id") and r.get("text")]
            if len(records) < len(stored):
                logger.warning("%d of %d stored passages have lost their text and are left out", len(stored) - len(records), len(stored))
            problem = self._vector_problem(store, records)
        except Exception as exc:  # the server must still start, and say why nothing is there
            # The admin is told in full. The log is not: the text of an error can quote what is stored.
            logger.error("Not serving the stored library in %s, which could not be read", self.index_dir, exc_info=True)
            self._library = self._empty_library(store, (
                f"The stored library could not be read ({_first_line(exc)}). "
                "Restart once that is fixed, or delete all files and add them again."
            ))
            return
        if problem:
            logger.error("Not serving the stored library: %s", problem)
            self._library = self._empty_library(store, problem)
        elif records:
            self._serve(store, records)
            logger.info("Restored %d chunks of %d documents from %s", len(records), self.document_count, self.index_dir)

    def reload_corpus(self) -> None:
        """Pick up a corpus that another instance changed (database storage)."""
        self._adopt(self._open_default_store())

    def delete_documents(self, document_ids: Collection[str]) -> Removed:
        """Remove whole documents. Returns the chunks removed (see :class:`Removed`).

        The default store answers afterwards, as after an ingest: a named index
        built before no longer matches the corpus until it is rebuilt.
        """
        while True:
            removed = self._remove(set(document_ids), self._library.records)
            if removed is not None:
                return removed
            self.reload_corpus()

    def delete_documents_of(self, account: str) -> Removed:
        """Remove the private documents of ``account``. Returns the chunks
        removed; documents without an owner stay.

        Goes by what is stored now, not by what this process last read: another
        instance may have added a file since (database storage), and a library
        that is not being served still holds its passages. Raises when the store
        cannot say what it holds, so that nobody is told their files are gone
        when they are not.
        """
        while True:
            if self._changed_elsewhere():
                self.reload_corpus()
            library = self._library
            if library.problem is None:
                records, documents = library.records, library.documents
            else:
                records = library.store.records()
                documents = _summarize(records)
            removed = self._remove({d["doc_id"] for d in documents.values() if d["owner_id"] == account}, records)
            if removed is not None:
                return removed

    def forget_account(self, account: str) -> Removed:
        """Drop what is kept for an account that no longer exists: documents
        stored while it was being deleted, its cache entries and its recent
        searches. Returns the chunks removed.

        The account is remembered as gone, so that a search still under way for
        it drops what it keeps as well (see ``_working_for``).
        """
        self._gone.add(account)
        forgotten = self._forget_work(account)
        removed = self.delete_documents_of(account)
        return Removed(removed, removed.not_cleaned + (not forgotten))

    def _forget_work(self, account: str) -> bool:
        """Drop what was cached for ``account``, and its recent searches. False if some
        of what was cached may still be there."""
        get_metrics().recent_traces.discard(lambda search: getattr(search, "owner", None) == account)
        return self._forget_cached(account)

    def _forget_cached(self, account: str) -> bool:
        """Drop what was cached for ``account``. False if some of it may still be there."""
        return all([self.cache.delete_prefix(prefix) for prefix in CacheKeys.of_account(account)])  # each is tried

    @contextmanager
    def _working_for(self, account: Optional[str]) -> Iterator[None]:
        """What this block caches is for ``account`` alone (see
        ``cache_partition``), and goes again if the account was deleted meanwhile."""
        try:
            with cache_partition(account):
                yield
        finally:
            if account is not None and account in self._gone:
                self._forget_work(account)

    def _changed_elsewhere(self) -> bool:
        """Whether another instance changed the stored library since this one read it."""
        if self.corpus_version is None:
            return False
        from src.state import CORPUS, versions

        return versions().get(CORPUS, 0) != self.corpus_version

    def _remove(
        self, wanted: Set[str], records: List[Dict[str, Any]], going: Optional[Set[str]] = None,
    ) -> Optional[Removed]:
        """Remove the documents ``wanted`` from the store, which holds ``records``,
        and serve what is left. Returns the chunks removed, or ``None`` if another
        instance has changed the store since they were read: then nothing is removed.
        One that added a document again may have cut it anew, and only some of its
        passages would go.

        A wipe says in ``going`` which passages go, ``wanted`` being their documents:
        not all that go have one that can be told."""
        if going is None:
            going = {r["chunk_id"] for r in records if (r["metadata"] or {}).get("document_id") in wanted}
        gone = [r["chunk_id"] for r in records if r["chunk_id"] in going]
        gone += sorted(going - set(gone))  # the keys of rows that do not open
        if not gone:
            return Removed(0)
        store = self._open_default_store()
        # Named indexes hold the text too. They go first, because once the
        # passages are gone nothing says whose text an index holds, and again at
        # the end, because one may have been built from the passages meanwhile.
        if self.index_manager is not None:
            self.index_manager.forget_documents(wanted)
        try:
            cleaned = store.delete(gone, version=self.corpus_version)
        except StoreChanged:
            return None
        if self.corpus_version is not None:
            self._adopt(store)
        elif self._library.problem:
            self._library = self._empty_library(store)
            self._restore()  # what was wrong may still be, or may have gone with them
        else:
            kept = [r for r in records if r["chunk_id"] not in going]
            if kept:
                self._serve(store, kept)
            else:
                self._library = self._empty_library(store)
        # What the first round could not remove, this one tries again: only what it leaves is left.
        not_cleaned = 0 if self.index_manager is None else self.index_manager.forget_documents(wanted).not_cleaned
        owners = {_owner_of(r) for r in records if r["chunk_id"] in going}
        not_cleaned += self._forget_texts(wanted, owners)
        logger.info("Deleted %d documents (%d chunks); %d chunks remain", len(wanted), len(gone), len(self.corpus))
        return Removed(len(gone), not_cleaned + (not cleaned))

    # ------------------------------------------------------------------ #
    # Who may see what
    # ------------------------------------------------------------------ #

    def documents(self, viewer: Optional[str] = None) -> List[Dict[str, Any]]:
        """Summaries of the documents ``viewer`` may see, newest first: their own, and
        those without an owner where those are theirs to read (:meth:`_reads_unowned`)."""
        library = self._library
        readable = library.readable(viewer)
        seen = [d for d in library.documents.values() if readable is None or d["doc_id"] in readable]
        return sorted(reversed(seen), key=lambda d: -(d["added_at"] or 0))

    def holdings(self) -> Optional[Holdings]:
        """What the library holds in all, over every account: numbers, and whose files there are without which. For the
        admin's page (``src/admin_view.py``). None where the stored library is not being served."""
        library = self._library
        if library.problem:
            return None
        return Holdings(len(library.documents), len(library.corpus), frozenset(library.owned), len(library.shared))

    def document(self, doc_id: str) -> Optional[Dict[str, Any]]:
        """A stored document, whoever's it is. Whether somebody may see it is :meth:`readable_document`'s to say."""
        return self._documents.get(doc_id)

    def readable_document(self, viewer: Viewer, doc_id: str) -> Optional[Dict[str, Any]]:
        """The document as :meth:`documents` sums it up. ``None`` when ``viewer`` may not
        read it, as when there is no such document."""
        library = self._library
        return library.documents[doc_id] if library.may_read(viewer, doc_id) else None

    def visible_document_ids(self, viewer: Optional[str] = None) -> Optional[FrozenSet[str]]:
        """Ids of the documents ``viewer`` may see right now, or ``None`` when
        that is every document. For display only: a search works out what it
        may read for itself, from the library it searches (``viewer=``)."""
        return self._library.readable(viewer)

    def passages(self, viewer: Viewer, chunk_ids: Collection[str]) -> Dict[str, Dict[str, Any]]:
        """Those of the passages ``chunk_ids`` that ``viewer`` may read right now, as
        they are stored. Looked up one by one, so how long it takes says nothing
        about anyone else's files.

        One that is gone because its file was cut anew since, as a file from an earlier
        version is when it is added again, comes back as the passage with the same text
        or, failing that, the one that now stands at its place in the file. The id of
        that one says which text it has.
        """
        library = self._library
        readable = library.readable(viewer)
        found: Dict[str, Dict[str, Any]] = {}
        now: Dict[str, Tuple[Dict[str, Any], Dict[int, Any]]] = {}  # of a document: its passages by text and by place
        for chunk_id in chunk_ids:
            record = library.by_chunk_id.get(chunk_id)
            if record is not None:
                if readable is None or (record.get("metadata") or {}).get("document_id") in readable:
                    found[chunk_id] = record
                continue
            parts = parts_of(chunk_id)
            if parts is None or parts[0] not in library.documents or (readable is not None and parts[0] not in readable):
                continue
            doc_id, place, text = parts
            if doc_id not in now:
                passages = library.passages_of(doc_id)
                now[doc_id] = (
                    {p["chunk_id"].rpartition(":")[2]: p for p in passages}, {p["metadata"]["chunk_index"]: p for p in passages},
                )
            by_text, by_place = now[doc_id]
            record = by_text.get(text) or by_place.get(place)
            if record is not None:
                found[chunk_id] = record
        return found

    def document_passages(
        self, viewer: Viewer, doc_id: str,
    ) -> Optional[Tuple[Dict[str, Any], List[Dict[str, Any]]]]:
        """One document as :meth:`documents` sums it up, and its passages in the
        order of its text. ``None`` when ``viewer`` may not read it, as when there
        is no such document."""
        library = self._library
        if not library.may_read(viewer, doc_id):
            return None
        return library.documents[doc_id], library.passages_of(doc_id)

    def vector_page(
        self, viewer: Viewer, document_ids: Optional[Collection[str]], offset: int, limit: int,
    ) -> VectorPage:
        """Up to ``limit`` of the passages a search for ``viewer`` looks through, from
        ``offset`` on, with the vectors it compares a question to. ``document_ids``
        narrows it as it does a search.

        Documents go by their place in the library, which is the order they were added
        in, so one that is added while someone reads the pages comes after them all. The
        time does not tell it: all that come in one request have the same, in whole
        seconds. Other people's are not looked at:
        how long this takes says nothing about how much they have stored. Those
        with vectors of another model are only counted (``VectorPage.left_out``).
        """
        library = self._library  # once, as in a search: what may be read is judged from what is read
        if library.problem:
            return VectorPage(0, [], [], LIBRARY_UNAVAILABLE)
        documents, scope = library.documents, library.readable(viewer, document_ids)
        found = documents if scope is None else [doc_id for doc_id in scope if doc_id in documents]
        total = left_out = 0
        page: List[Dict[str, Any]] = []
        for doc_id in sorted(found, key=lambda doc_id: library._rows[doc_id][0]):
            count = documents[doc_id]["chunk_count"]
            if doc_id in library.words_only:
                left_out += count
                continue
            skip = max(offset - total, 0)
            total += count
            if skip < count and len(page) < limit:
                page += library.passages_of(doc_id)[skip:skip + limit - len(page)]
        if not page:
            return VectorPage(total, [], [], left_out=left_out)
        # From the store that files are added to: the live one can be a named index,
        # which may keep its vectors compressed.
        assert library.default_store is not None
        vectors = library.default_store.get_embeddings([record["chunk_id"] for record in page])
        if vectors is None:
            return VectorPage(total, [], [], VECTORS_UNREADABLE)
        return VectorPage(total, page, vectors, left_out=left_out)

    def embed_queries(self, viewer: Viewer, texts: Sequence[str]) -> List[np.ndarray]:
        """Each text as the vector a search for it by ``viewer`` would use. One by one,
        as searches do it: a batch can come out different in the last digits."""
        with self._working_for(None if viewer is NO_FILTER else viewer):
            return [self.embedder.encode(text, show_progress=False, input_type="query")[0] for text in texts]

    def packed(self, vectors: Any) -> Dict[str, Any]:
        """``vectors`` of this server's embedder as a browser gets them: base64 of
        little-endian float32, row by row, with what says which others they can be
        compared with."""
        return {
            "model": self.embedder.model_name,
            "dimension": self.embedder.dimension,
            "normalized": self.settings.embedder.normalize,
            "vectors_b64": base64.b64encode(np.asarray(vectors, dtype="<f4").tobytes()).decode("ascii"),
        }

    def can_read_anything(self, viewer: Viewer = NO_FILTER, document_ids: Optional[Collection[str]] = None) -> bool:
        """Whether a search for ``viewer`` would find anything to read right now.

        Only good for saying "nothing" early, before a chat model is asked to
        restate a question: what a search may read is decided by the search.
        """
        library = self._library
        if library.retriever is None:
            return False
        scope = library.readable(viewer, document_ids)
        return scope is None or any(doc_id in library.documents for doc_id in scope)

    def reset_index(self, by: Optional[str] = None) -> Removed:
        """Deleting all of one's files, by the account ``by``. Returns the chunks removed (see
        :class:`Removed`), how many files went and how many of other accounts stayed.

        Where people have accounts it removes the files of ``by`` and, for an admin,
        those without an owner, with all that was made of them: their passages, the
        text kept from them, the named indexes that hold any of it and cached results
        (a member's alone, of the cache). Other accounts' files stay. Where nobody signs
        in everything goes.

        For the admin also the way out of a stored library that could not be served: see :meth:`_split`.

        The caller counts each file in ``files`` as one that was deleted. Where stored rows
        no longer say of which file they are (no key for any of them, say, or saved index
        files that do not load) there is nothing to count them by, and they are not counted.
        """
        began = int(time.time())
        while True:
            if self._changed_elsewhere():
                self.reload_corpus()
            share = self._split(by)
            if share.everything:
                try:
                    removed = self._wipe(self.corpus_version if self.settings.auth.required else None)
                except StoreChanged:  # another instance added a file, which may be someone else's
                    continue
                break
            # Never the whole store at once: another instance may just have added someone's file.
            left = self._remove(share.files, share.records, share.going)
            if left is not None:
                # A member's passages were never cached for anyone else (``cache_partition``).
                not_cleaned = left.not_cleaned + (not (self._forget_cached(by) if share.mine and by else self.cache.clear()))
                if share.unplaced:
                    not_cleaned += self._forget_texts_but(share, began)
                removed = Removed(left, not_cleaned)
                break
        removed.files, removed.kept_of_others = len(share.files), len(share.others)
        logger.info(
            "Index reset: %d files (%d passages) removed, %d files of other accounts stayed",
            removed.files, int(removed), removed.kept_of_others,
        )
        return removed

    def _wipe(self, version: Optional[int] = None) -> Removed:
        """Delete the stored library whole, whoever's it is, and everything made from it. With ``version`` only
        while the stored passages are still at it, and :class:`StoreChanged` is raised otherwise."""
        removed = len(self.corpus)
        # The indexes first and once more at the end, for the reasons in ``_remove``.
        if self.index_manager is not None:
            self.index_manager.forget_all()
        if version is None:
            cleaned = self._open_default_store().delete_collection()
        else:
            self._open_default_store().exchange(None, [], [], [], [], version)
            cleaned = True
        self._open_library()
        if self._has_an_earlier_name():  # it was there as well, and has come to light now
            cleaned = self._open_default_store().delete_collection()
            self._open_library()
        if self.corpus_version is not None:
            self._adopt(self.vector_store)  # which holds what another instance has added since
        not_cleaned = 0 if self.index_manager is None else self.index_manager.forget_all().not_cleaned
        not_cleaned += (not (cleaned or self.vector_store.settle())) + (not self.cache.clear()) + self._forget_texts(None)
        return Removed(removed, not_cleaned)

    def _split(self, by: Optional[str]) -> _Share:
        """What of the stored library goes when ``by`` wipes it or replaces it, and what stays.

        Where nobody signs in every file is everyone's, and all of it goes. Where people
        have accounts the files of ``by`` go, and for an admin those without an owner;
        another account's stay.

        A library that is not being served goes by the same, as far as its passages can
        be read: whose each is, its words and its vector. What cannot be read so is of
        use to nobody, and goes. Where nothing of anyone else's can be read that way,
        everything goes. So it is where the saved index files do not load, where no
        stored row opens (no key, or another one) and where the vectors cannot be read
        back. A row that does not open goes whoever's it was, and the file that loses a
        passage to one goes whole (:func:`_with_a_passage_lost`).

        All of that is the admin's. A member's wipe takes what can be read to be theirs
        and nothing else, since what cannot be read may be anyone's: their passages that
        open, and of the rows that do not, those whose own record still opens and says
        that they are theirs. Where that cannot be told, nothing of it goes.
        """
        library = self._library
        records, shut, width = library.records, [], None
        member = by is not None and not self._reads_unowned(by, there=True)  # where people have accounts: not the admin
        if library.problem:
            try:
                records = library.store.records()
            except Exception:
                opened = getattr(library.store, "opened", None)  # the database store reads row by row
                if opened is None:
                    return _share_of([], set(), everything=False, mine=True) if member else _all_of([])
                records, shut, width = opened()
        if not self.settings.auth.required:
            return _all_of(records, shut)
        # A library that is not served holds nothing to go by: what is stored says whether there is a file to ask about.
        unowned = self._reads_unowned(by, there=any(_owner_of(r) is None for r in records))
        going = {r["chunk_id"] for r in records if _goes(_owner_of(r), by, unowned)}
        if member:  # a row without a file to count it by stays too: what is kept of the files could not be told apart by it
            shut = [(key, meta) for key, meta in shut if meta and meta.get("owner_id") == by and meta.get("document_id")]
        elif shut:
            lost = _with_a_passage_lost(records, shut)
            going |= {r["chunk_id"] for r in records if (r["metadata"] or {}).get("document_id") in lost}
        staying = [r["chunk_id"] for r in records if r["chunk_id"] not in going]
        if library.problem and not staying and not member:
            return _all_of(records, shut)
        if staying and width is None:
            store = library.default_store or library.store
            vectors = store.get_embeddings(staying if library.problem else staying[:1])
            if vectors is not None:
                width = int(vectors.shape[1])
            elif library.problem:  # and a store on disk can drop nothing without the vectors of what stays
                return _share_of([], set(), everything=False, mine=True) if member else _all_of(records, shut)
        return _share_of(records, going, everything=False, width=width, shut=shut, mine=member)

    # ------------------------------------------------------------------ #
    # Named-index activation
    # ------------------------------------------------------------------ #

    def iter_chunk_records(self):
        """Return ``(texts, chunk_ids, metadatas)`` for the live corpus.

        Named indexes must be built from these so that after a switch RRF still
        joins on ``chunk_id`` and citations still resolve from metadata.
        """
        records = self._library.records
        return tuple([r[key] for r in records] for key in ("text", "chunk_id", "metadata"))

    def get_corpus_embeddings(self, ids: Sequence[str]) -> Optional["np.ndarray"]:
        """Return the ingest-time embeddings for ``ids``, or ``None`` if unavailable,
        or if another embedding model made some of them.

        Reads the *default* store: after a switch ``vector_store`` may be a lossy
        topology (e.g. PQ) whose reconstructed vectors aren't a safe source.
        """
        library = self._library
        store = library.default_store
        made_otherwise = {r["chunk_id"] for doc_id in library.words_only for r in library.passages_of(doc_id)}
        if store is None or not made_otherwise.isdisjoint(ids):
            return None
        try:
            return store.get_embeddings(ids)
        except Exception:
            logger.warning("Could not fetch corpus embeddings from the default store", exc_info=True)
            return None

    def _answer_from(self, library: Library, vector_store: VectorStoreProtocol, name: Optional[str]) -> None:
        """Serve ``library`` from ``vector_store``: the passages, their owners and
        the BM25 index stay as they are."""
        current = library.retriever
        assert current is not None
        retriever = HybridRetriever(
            self.embedder, vector_store, current.bm25, chunk_ids=current.chunk_ids, retrieval_settings=self._retrieval,
            # A named index holds vectors of one model alone: see ``get_corpus_embeddings``.
            words_only=frozenset() if name else library.words_only,
        )
        self._library = replace(
            library, store=vector_store, retriever=retriever, index_name=name, index_use=uuid4().hex if name else None,
        )

    def activate_named_index(self, name: str, vector_store) -> None:
        """Make a named index the live vector store.

        The caller gates compatibility (same embedder + same corpus). Cached
        retrievals don't bleed across a switch, not even to an index rebuilt
        under the same name: ``Library.index_use`` is in the key.
        """
        library = self._library
        if library.retriever is None:
            raise ValueError("There is nothing to search with an index yet. Add a file first.")
        self._answer_from(library, vector_store, name)
        logger.info("Activated named index %r", name)

    def activate_default_index(self) -> None:
        """Revert live retrieval to the store built at ingestion time."""
        library = self._library
        if library.default_store is None or library.retriever is None:
            raise ValueError("There is no default index yet. Add a file first.")
        self._answer_from(library, library.default_store, name=None)
        logger.info("Reverted to the default index")

    # ------------------------------------------------------------------ #
    # Lazy optional stages
    # ------------------------------------------------------------------ #

    @property
    def reranker_missing(self) -> bool:
        """Whether this server has no model for the second reading, switched on or not."""
        return self._reranker is None and (self._reranker_failed_at is not None or reranker_is_missing(self.settings))

    def _get_reranker(self) -> Optional[RerankerProtocol]:
        """The reranker with its model loaded, or ``None``: it is switched off, or
        its model cannot be had, which must not stop a search."""
        if not self.enable_reranker:
            return None
        failed_at, now = self._reranker_failed_at, time.monotonic()
        if self._reranker is not None or (failed_at is not None and now - failed_at < RERANKER_RETRY_S):
            return self._reranker
        if failed_at is not None:
            self._reranker_failed_at = now  # the searches that come while this one tries again go without

        def chosen() -> Tuple[str, Optional[str]]:
            return self.settings.reranker_model, self.settings.reranker.device

        model, device = chosen()
        reranker = CrossEncoderReranker(model_name=model, device=device, engine=self.settings.embedder.engine)
        try:
            reranker.model  # loads it
        except Exception as exc:
            logger.warning(
                "Searches go without the second reading for %d minutes, or until the settings are saved again: "
                "%s could not be loaded (%s)", RERANKER_RETRY_S // 60, model, why_not(exc),
            )
            if chosen() == (model, device):
                self._reranker_failed_at = time.monotonic()
            return None
        # Someone may have chosen another while this one was being loaded: then
        # it is for this search alone, and the next one loads what is chosen now.
        if chosen() == (model, device):
            self._reranker, self._reranker_failed_at = reranker, None
        return reranker

    def _get_expansion_pipeline(self):
        if not self.enable_expansion:
            return None
        if self._expansion_pipeline is None:
            from src.query_expansion import HyDEExpander, MultiQueryExpander, QueryExpansionPipeline

            cfg = self.settings.query_expansion
            # A dedicated expansion model runs on Ollama; otherwise use the chat model.
            llm = make_chat_provider(replace(self._ollama, model=cfg.expansion_model)) if cfg.expansion_model else self.llm
            expanders = {
                "multi_query": lambda: MultiQueryExpander(
                    llm=llm, n_variants=cfg.multi_query_count, timeout_s=cfg.timeout_s, max_query_length=cfg.max_query_length,
                    max_variant_length=cfg.max_variant_length, language_hint=cfg.language_hint,
                ),
                "hyde": lambda: HyDEExpander(
                    llm=llm, n_docs=cfg.hyde_count, timeout_s=cfg.timeout_s, max_query_length=cfg.max_query_length,
                    max_doc_length=cfg.max_variant_length,
                ),
            }
            pipeline = QueryExpansionPipeline(
                strategies=[expanders[name]() for name in cfg.strategies],
                max_query_length=cfg.max_query_length,
            )
            if self.enable_cache and self.cache.backend_name != "null":
                pipeline = CachingExpansionPipeline(
                    pipeline,
                    cache=self.cache,
                    cache_key_model=cfg.expansion_model or self.settings.llm.model,
                    cache_key_params={
                        "n_variants": cfg.multi_query_count,
                        "n_hyde": cfg.hyde_count,
                        "strategies": sorted(cfg.strategies),
                        "max_query_length": cfg.max_query_length,
                    },
                    ttl_s=self.settings.cache.ttl_expansion_s,
                )
            self._expansion_pipeline = pipeline
        return self._expansion_pipeline

    # ------------------------------------------------------------------ #
    # Retrieval
    # ------------------------------------------------------------------ #

    def _retrieval_cache_key(
        self, query: str, k: int, document_ids: Optional[Collection[str]] = None, library: Optional[Library] = None,
    ) -> Optional[str]:
        """Cache key for ``(corpus, config, query, k)``; ``None`` when uncacheable.

        ``library`` is the one being searched (by default the live one). Any new
        knob that affects search output must be added to ``config``.
        """
        library = library or self._library
        if not self.enable_cache or self.cache.backend_name == "null" or library.fingerprint is None:
            return None
        s = self.settings
        words_only = library.words_only if document_ids is None else library.words_only.intersection(document_ids)
        config: Dict[str, Any] = {
            "candidates_per_modality": s.retrieval.candidates_per_modality,
            "rrf_k": s.retrieval.rrf_k,
            "active_index": [library.index_name, library.index_use],
            # Files that are embedded anew keep their fingerprint.
            "embedder": [self.embedder.model_name, sorted(words_only)],
        }
        if self._rewords:
            config["expansion"] = [
                sorted(s.query_expansion.strategies),
                s.query_expansion.multi_query_count,
                s.query_expansion.hyde_count,
                # The model that comes up with the other wordings: another one words them otherwise.
                s.query_expansion.expansion_model or s.llm.model,
            ]
        if self.enable_reranker:
            config["reranker"] = s.reranker_model
        if document_ids is not None:
            config["documents"] = sorted(document_ids)
        return CacheKeys.retrieval(library.fingerprint, config, query, k)

    def new_steps(self, question: str, k: int) -> Steps:
        """An empty record of every step, for :meth:`search` and :meth:`ask` to
        fill in when someone wants to see what became of their question."""
        s = self.settings
        candidates = max(s.retrieval.candidates_per_modality, k)
        return Steps(question, {
            "word_search": {"candidates": candidates},
            "meaning_search": {"candidates": candidates, "model": self.embedder.model_name},
            "merge": {"rrf_k": s.retrieval.rrf_k},
            "second_reading": {"model": s.reranker_model},
            "sent_on": {"k": k},
        })

    def search(
        self, query: str, k: int = 5, return_trace: bool = False, document_ids: Optional[Collection[str]] = None,
        *, viewer: Viewer = NO_FILTER, steps: Optional[Steps] = None,
    ):
        """
        Retrieve the top-``k`` chunks for ``query``.

        Hybrid (BM25 + vector, RRF-fused) retrieval, preceded by query expansion
        and followed by cross-encoder reranking when those are enabled. With
        ``return_trace=True`` returns ``(results, RetrievalTrace)``.

        ``viewer`` is who is searching: an account id, ``None`` for someone not
        logged in, or by default :data:`NO_FILTER`, which reads everything
        (see :data:`Viewer`). What they may read is judged from the library this
        search reads, at the moment it reads it; with nothing to read the result
        is empty. ``document_ids`` narrows the search to those documents (it
        never widens what ``viewer`` may read): nothing else is looked at, and
        ranks count within them. An empty collection finds nothing.

        ``steps`` (from :meth:`new_steps`) is filled with what each step really
        did, so with it a search always runs: it is not answered from the cache.
        """
        library = self._library  # read once: everything below uses this and nothing else
        retriever = library.retriever
        if retriever is None and viewer is NO_FILTER and library.problem is None:
            raise ValueError("No documents ingested! Call ingest_documents() first.")

        t0 = time.perf_counter()
        trace = RetrievalTrace(original_query=query, sanitized_query=query)

        scope = library.readable(viewer, document_ids, sign_in_required=self.settings.auth.required)
        with self._working_for(None if viewer is NO_FILTER else viewer):
            cache_key = self._retrieval_cache_key(query, k, scope, library)
            cached = self.cache.get(cache_key) if cache_key and steps is None else None
            if cached is not None:
                results = cached
                trace.from_cache = True
            elif retriever is None or (scope is not None and not scope):
                results = []
            else:
                reranker = self._get_reranker()
                if reranker is None and self.enable_reranker:
                    cache_key = None  # not to be answered from once the model can be had
                if self._rewords:
                    pool = self._expanded_search(query, k, trace, library, scope, steps)
                else:
                    pool_size = max(k, self.settings.retrieval.candidates_per_modality) if reranker else k
                    pool = self._search_phrasing("original", query, pool_size, trace, library, scope, steps)
                    if steps is not None:
                        missing = self.chat_model_missing or ("no_chat_model", NO_CHAT_MODEL)  # one may have come since
                        steps.did_not_run(missing[0] if self.enable_expansion else "switched_off", "reworded")
                trace.fused_pool = list(pool)
                results = self._rerank(reranker, query, pool, k, trace, steps) if reranker else pool[:k]
                if steps is not None:
                    if reranker is None:
                        steps.did_not_run("not_installed" if self.reranker_missing else "switched_off", "second_reading")
                    steps.sent_on(results, merge_kept=len(pool if reranker else results))

            trace.final_results = list(results)
            trace.total_latency_ms = (time.perf_counter() - t0) * 1000
            trace.cache_stats = self.cache.stats.snapshot()
            if steps is not None:
                steps.searched, steps.total_latency_ms = query, trace.total_latency_ms
            # Without its rewording it is not the answer once the chat model is back.
            if cache_key and not trace.from_cache and not trace.expansion_errors:
                self.cache.set(cache_key, list(results), ttl=self.settings.cache.ttl_retrieval_s)

            logger.debug("search chars=%d k=%d returned=%d cached=%s", len(query), k, len(results), trace.from_cache)
            self._record_search_metrics(trace, viewer)
        return (results, trace) if return_trace else results

    def _search_phrasing(
        self, name: str, query: str, k: int, trace: RetrievalTrace, library: Library,
        scope: Optional[FrozenSet[str]], steps: Optional[Steps],
    ) -> List[Dict[str, Any]]:
        """The hybrid search for one phrasing of a question. ``name`` tells its
        lists from those of the other phrasings, in ``trace`` and in ``steps``."""
        retriever = library.retriever
        assert retriever is not None
        found = retriever.search_in_full(query, k=k, doc_ids=scope)
        trace.per_strategy += [
            StrategyCandidates(f"vector:{name}", "vector", query, len(found.dense["ids"]), found.dense_ms),
            StrategyCandidates(f"bm25:{name}", "bm25", query, len(found.sparse), found.sparse_ms),
        ]
        trace.fusion_latency_ms += found.fusion_ms
        if steps is None:
            return found.results
        how = _looked_in(library, found.asked_store, scope)
        if name == "original":  # its own place among the passages, whatever other words are tried
            how["question_vector"] = {"text": query, **self.packed([found.embedding])}
        steps.found(
            f"vector:{name}", query, _with_scores(retriever, found.dense), found.dense_ms, candidates=found.candidates, **how,
        )
        steps.found(
            f"bm25:{name}", query, [(hit["chunk_id"], hit["text"], hit["metadata"], hit["score"]) for hit in found.sparse],
            found.sparse_ms, candidates=found.candidates,
        )
        fused = [{**e, "ranks": {f"{modality}:{name}": rank for modality, rank in e["ranks"].items()}} for e in found.fused]
        steps.merged(fused, found.rrf_k, found.fusion_ms)
        return found.results

    @staticmethod
    def _rerank(
        reranker: RerankerProtocol, query: str, pool, k: int, trace: RetrievalTrace, steps: Optional[Steps] = None,
    ) -> List[Dict[str, Any]]:
        t0 = time.perf_counter()
        # It reads the same passages either way; for the steps the scores of the rest are kept too.
        ranked = reranker.rerank(query, pool, top_n=k if steps is None else len(pool))
        results = ranked[:k]
        trace.reranker_used = True
        trace.rerank_input_size = min(len(pool), getattr(reranker, "max_passages", len(pool)))
        trace.rerank_output_size = len(results)
        trace.rerank_latency_ms = (time.perf_counter() - t0) * 1000
        if steps is not None:
            steps.read_again(query, ranked, kept=len(results), latency_ms=trace.rerank_latency_ms)
        return results

    def _expanded_search(
        self, query: str, k: int, trace: RetrievalTrace, library: Library,
        scope: Optional[FrozenSet[str]] = None, steps: Optional[Steps] = None,
    ) -> List[Dict[str, Any]]:
        """Retrieve for every query variant and HyDE document, then RRF-fuse all lists.

        ``library`` is the one being searched: the HyDE documents are looked up
        in it too, never in a newer one.
        """
        retriever = library.retriever
        assert retriever is not None
        expanded = self._get_expansion_pipeline().expand(query)
        trace.sanitized_query = expanded.original
        trace.expanded_queries = list(expanded.queries)
        trace.hyde_documents = list(expanded.hyde_documents)
        trace.strategies_used = list(expanded.strategies_used)
        trace.expansion_errors = list(expanded.errors)
        trace.expansion_latency_ms = expanded.expansion_latency_ms
        if steps is not None:
            steps.ran(
                "reworded", methods=list(expanded.strategies_used), phrasings=list(expanded.queries),
                imagined_answers=list(expanded.hyde_documents), errors=list(expanded.errors),
                model=self.settings.query_expansion.expansion_model or self.llm.model,
                latency_ms=expanded.expansion_latency_ms,
            )

        pool_size = max(self.settings.retrieval.candidates_per_modality, k)
        chunk_lookup: Dict[str, Dict[str, Any]] = {}
        ranked_lists: Dict[str, List[str]] = {}

        def collect(label: str, items: List[Dict[str, Any]]) -> None:
            ranked_lists[label] = [item["chunk_id"] for item in items if item.get("chunk_id")]
            for item in items:
                if item.get("chunk_id"):
                    chunk_lookup.setdefault(item["chunk_id"], item)

        for idx, q in enumerate(expanded.queries):
            name = "original" if idx == 0 else f"variant_{idx}"
            hits = self._search_phrasing(name, q, pool_size, trace, library, scope, steps)
            # Split back into per-modality rankings so the final fusion is flat.
            for modality in ("vector", "bm25"):
                rank = f"{modality}_rank"
                collect(f"{modality}:{name}", sorted((h for h in hits if h[rank] is not None), key=lambda h: h[rank]))

        # A HyDE document stands in for the query: vector-only, query input_type.
        for idx, hyde_doc in enumerate(expanded.hyde_documents):
            t0 = time.perf_counter()
            emb = self.embedder.encode(hyde_doc, show_progress=False, input_type="query")[0]
            raw, asked_store = retriever.nearest(emb, pool_size, scope)
            hits = [build_result(*row) for row in zip(raw["documents"], raw["ids"], raw["metadatas"])]
            latency_ms = (time.perf_counter() - t0) * 1000
            label = f"vector:hyde_{idx}"
            collect(label, hits)
            trace.per_strategy.append(StrategyCandidates(label, "vector", hyde_doc[:80] + "…", len(hits), latency_ms))
            if steps is not None:
                steps.found(label, hyde_doc, _with_scores(retriever, raw), latency_ms, **_looked_in(library, asked_store, scope))

        t0 = time.perf_counter()
        rrf_k = self.settings.retrieval.rrf_k
        fused = rrf_with_ranks(ranked_lists, k=rrf_k)
        fusion_ms = (time.perf_counter() - t0) * 1000
        trace.fusion_latency_ms += fusion_ms
        if steps is not None:
            steps.merged(fused, rrf_k, fusion_ms)
        return [
            {**chunk_lookup[e["item"]], "hybrid_score": float(e["score"]), "rrf_score": float(e["score"])}
            for e in fused
        ]

    def _record_search_metrics(self, trace: RetrievalTrace, viewer: Viewer) -> None:
        """Feed metrics from a completed trace. Never breaks a response.

        The recent traces remember whose search each was, so that only its
        owner reads its text: see ``RecordedTrace``.
        """
        try:
            m = get_metrics()
            m.retrievals_total.inc()
            m.retrieval_latency_ms.observe(trace.total_latency_ms)
            if trace.from_cache:
                m.cache_hits_total.inc()
                m.cache_ops_total.inc("full_retrieval", "hit")
            if trace.reranker_used:
                m.reranker_used_total.inc()
            for stage in ("expansion", "fusion", "rerank"):
                latency_ms = getattr(trace, f"{stage}_latency_ms")
                if latency_ms > 0:
                    m.retrieval_stage_latency_ms.observe(stage, value=latency_ms)
            for strategy in trace.strategies_used:
                m.expansion_strategy_usage_total.inc(strategy)
            m.recent_traces.append(RecordedTrace(owner=viewer if isinstance(viewer, str) else None, trace=trace.to_dict()))
        except Exception as exc:  # pragma: no cover
            logger.warning("A search could not be counted (%s)", type(exc).__name__)

    # ------------------------------------------------------------------ #
    # Generation
    # ------------------------------------------------------------------ #

    def standalone_question(
        self, question: str, history: Sequence[Tuple[str, str]], steps: Optional[Steps] = None,
        *, spending: Optional[Spending] = None,
    ) -> str:
        """Restate a follow-up so that it can be searched for on its own.

        "And for pets?" finds nothing by itself. The chat model rewrites it from
        the conversation; if that fails, or no call to it is left, or its reply
        holds no usable question, the previous question is put in front, which at
        least carries the topic along.
        """
        if not history:
            if steps is not None:
                steps.did_not_run("first_question", "restated")
            return question
        where_offered.check()  # not to be taken for a call that failed, or that there was none left for
        recent = _earlier_turns(history, 400)
        fallback = f"{recent[-1][0]} {question}"
        prompt = to_restate(question, recent)
        llm, note = self.llm, None if steps is None and spending is None else ChatNote()
        reply: Optional[str] = None
        picked: Optional[str] = None
        problem: Optional[str] = None
        if spending is not None:
            from src.pipelines.contracts import Refused  # only there are calls counted

            try:
                spending.turn("follow_up", len(prompt))
            except Refused:  # no call is left for now. The passages are found without one, and whoever asked is to have them
                if steps is not None:
                    steps.ran("restated", method="previous_question", problem="no_call_left", model=llm.model)
                return fallback
        t0 = time.perf_counter()
        try:
            reply = "".join(llm.stream_generate(prompt, None, max_tokens=120, temperature=0.0, **noting(note)))
        except Exception as exc:
            # The class only: a provider's error text can quote the prompt, earlier answers and all.
            logger.warning(
                "Could not rewrite a follow-up question (%s); searching with the previous one in front",
                type(exc).__name__,
            )
            get_metrics().provider_errors_total.inc(getattr(llm, "name", "ollama"), type(exc).__name__)
            problem = "model_failed"
        else:
            picked = _pick_question(reply, question, prompt)
            if picked is None:
                logger.info("The rewrite of a follow-up held no usable question; searching with the previous one in front")
                problem = "no_usable_question"
        if spending is not None:
            spending.noted("follow_up", llm, note)
        if steps is not None and note is not None:
            steps.ran(
                "restated", method="previous_question" if problem else "chat_model", problem=problem, model=llm.model,
                messages=note.messages, reply=reply, latency_ms=(time.perf_counter() - t0) * 1000,
            )
        return picked or fallback

    @staticmethod
    def after(history: Sequence[Tuple[str, str]]) -> Dict[str, Any]:
        """The conversation so far as an argument of a chat call, and no argument without one."""
        return {"history": _earlier_turns(history, HISTORY_ANSWER_CHARS)} if history else {}

    @staticmethod
    def length_of(question: str, passages: Sequence[str], history: Sequence[Tuple[str, str]]) -> int:
        """About how many characters the chat model is sent to answer from, for whoever counts what it takes."""
        turns = _earlier_turns(history, HISTORY_ANSWER_CHARS)
        read = sum(min(len(text), PASSAGE_CHARS) for text in passages)
        return len(question) + read + sum(len(part) for turn in turns for part in turn)

    def ask(
        self, question: str, k_docs: int = 3, return_sources: bool = True,
        document_ids: Optional[Collection[str]] = None, history: Sequence[Tuple[str, str]] = (),
        *, viewer: Viewer = NO_FILTER, steps: Optional[Steps] = None, spending: Optional[Spending] = None,
    ) -> Dict[str, Any]:
        """Retrieve relevant chunks and generate a grounded answer.

        The answer cites its passages by number: ``[1]`` is the first source.
        ``history`` holds the earlier ``(question, answer)`` turns when this is
        a follow-up. ``viewer``, ``document_ids`` and ``steps`` work as in :meth:`search`.
        ``spending`` is told of each call to the chat model (``src/pipelines/contracts.py``).
        With no passages to go on the chat model is not asked: the answer says
        there is nothing to read.
        """
        t0 = time.perf_counter()
        search_query, results = question, []
        if self.can_read_anything(viewer, document_ids):  # else restating the question is wasted
            search_query = self.standalone_question(question, history, steps, spending=spending)
            results = self.search(search_query, k=k_docs, document_ids=document_ids, viewer=viewer, steps=steps)
        t1 = time.perf_counter()
        llm, note = self.llm, None if steps is None and spending is None else ChatNote()
        if results and spending is not None:
            spending.turn("answer", self.length_of(question, [r["text"] for r in results], history))
        answer = (self.library_notice or NOTHING_TO_READ) if not results else llm.generate(
            prompt=question, context=[r["text"] for r in results],
            max_tokens=512, temperature=0.7, **self.after(history), **noting(note),
        )
        t2 = time.perf_counter()
        if results and spending is not None:
            spending.noted("answer", llm, note)
        if steps is not None and note is not None and results:
            steps.prompted(llm, note)
            steps.answered(llm, note, answer, cut_short=isinstance(answer, CutShort))

        response: Dict[str, Any] = {
            "question": question,
            "search_query": search_query,
            "answer": answer,
            "cut_short": isinstance(answer, CutShort),
            "metrics": {
                "retrieval_time_ms": round((t1 - t0) * 1000, 2),
                "generation_time_ms": round((t2 - t1) * 1000, 2),
                "total_time_ms": round((t2 - t0) * 1000, 2),
                "num_context_docs": len(results),
            },
        }
        if return_sources:
            response["sources"] = results
        return response

    def get_stats(self) -> Dict[str, Any]:
        """Pipeline statistics."""
        return {
            "documents_ingested": self.document_count,
            "chunks_indexed": len(self.corpus),
            "embedding_dimension": self.embedder.dimension,
            "rrf_k": self.settings.retrieval.rrf_k,
            "candidates_per_modality": self.settings.retrieval.candidates_per_modality,
            "reranker_enabled": self.enable_reranker,
            "reranker_model": self.settings.reranker_model if self.enable_reranker else None,
            "model": self.embedder.model_name,
            "vector_store_backend": self.settings.vector_store.backend,
            "chat_provider": self.llm.name,
            "chat_model": self.llm.model,
            "active_index_name": self.active_index_name,
        }

    # ------------------------------------------------------------------ #
    # Runtime mutation
    # ------------------------------------------------------------------ #

    def _ensure_owns_settings(self) -> None:
        """Detach from the shared ``Settings`` singleton before any mutation."""
        if not getattr(self, "_owns_settings", False):
            self.settings = self.settings.model_copy(deep=True)
            self._owns_settings = True

    def set_chat_provider(self, chat_cfg: ChatModelConfig, secret_store=None) -> None:
        """Replace the active chat provider live, without restarting."""
        self.llm = make_chat_provider(chat_cfg, secret_store=secret_store)
        self._expansion_pipeline = None  # rebuilt lazily against the new settings

        self._ensure_owns_settings()
        llm = self.settings.llm
        llm.model = chat_cfg.model
        llm.base_url = chat_cfg.base_url or llm.base_url
        llm.request_timeout_s = chat_cfg.request_timeout_s
        logger.info("Active chat provider: %s/%s", chat_cfg.provider, chat_cfg.model)

    def apply_live_settings(self, live) -> None:
        """Apply a ``LiveQuerySettings`` snapshot without rebuilding the index."""
        self._ensure_owns_settings()

        retrieval = self.settings.retrieval
        retrieval.candidates_per_modality = live.retrieval_candidates_per_modality
        retrieval.rrf_k = live.retrieval_rrf_k

        reranker = self.settings.reranker
        if (reranker.model_name, reranker.device) != (live.reranker.model, live.reranker.device):
            self._reranker = None
        reranker.enabled = live.reranker_enabled
        reranker.model_name = live.reranker.model
        reranker.device = live.reranker.device
        self.enable_reranker = live.reranker_enabled
        self._reranker_failed_at = None  # its model may have been added since

        expansion = self.settings.query_expansion
        if (sorted(expansion.strategies), expansion.multi_query_count, expansion.hyde_count) != (
            sorted(live.expansion_strategies), live.expansion_multi_query_count, live.expansion_hyde_count,
        ):
            self._expansion_pipeline = None
        expansion.enabled = live.expansion_enabled
        expansion.strategies = list(live.expansion_strategies)
        expansion.multi_query_count = live.expansion_multi_query_count
        expansion.hyde_count = live.expansion_hyde_count
        self.enable_expansion = live.expansion_enabled

        logger.info(
            "Live settings applied: reranker=%s expansion=%s rrf_k=%d candidates=%d",
            self.enable_reranker, self.enable_expansion, retrieval.rrf_k, retrieval.candidates_per_modality,
        )
