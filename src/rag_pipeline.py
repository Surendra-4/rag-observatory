"""
RAG pipeline: chunk → embed → index → retrieve → fuse → rerank → generate.

One :class:`RAGPipeline` is shared by the whole API process. Searches are
read-only; ingestion and index switches replace the live :class:`Library` and
must be serialized by the caller (the API holds ``app.state.ingest_lock``).
"""

from __future__ import annotations

import enum
import re
import time
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from functools import cached_property
from pathlib import Path
from typing import TYPE_CHECKING, Any, Collection, Dict, FrozenSet, Iterator, List, Optional, Sequence, Set, Tuple, Union

from src.bm25_retriever import BM25Retriever
from src.cache.caching_embedder import CachingEmbedder
from src.cache.caching_expansion import CachingExpansionPipeline
from src.cache.factory import make_cache
from src.cache.keys import CacheKeys, cache_partition
from src.cache.safe import SafeCache
from src.chunker import TextChunker
from src.config import Settings, data_path, get_settings
from src.embedder import Embedder
from src.hybrid_retriever import HybridRetriever, build_result
from src.identity import compute_doc_id
from src.interfaces import RerankerProtocol, VectorStoreProtocol
from src.logging_setup import configure_from_settings, get_logger
from src.observability import get_metrics
from src.providers import ChatModelConfig, CutShort, make_chat_provider
from src.retrieval_trace import RecordedTrace, RetrievalTrace, StrategyCandidates
from src.rrf import rrf_with_ranks
from src.vector_store import make_vector_store

if TYPE_CHECKING:
    import numpy as np

logger = get_logger(__name__)

# How much of a conversation a follow-up question carries along.
HISTORY_TURNS = 4
HISTORY_ANSWER_CHARS = 1500
# "[1]" in an earlier answer pointed at that turn's passages, not at the new ones.
_CITATION = re.compile(r"\s*\[\d{1,3}(?:\s*,\s*\d{1,3})*\]")

#: What an answer says when there is nothing its asker may read.
NOTHING_TO_READ = "No documents have been ingested yet."
# What anyone may be told while the stored library is not being served. The
# reason itself (``library_problem``) is for the admin alone: it can quote the
# store's error, server paths included.
LIBRARY_UNAVAILABLE = (
    "The files stored on this server could not be opened, so nothing can be searched or added "
    "until the admin fixes that."
)


class _Unfiltered(enum.Enum):
    NO_FILTER = "no filter"


#: The default viewer of a search: everything may be read. For direct library
#: use, where there are no accounts.
NO_FILTER = _Unfiltered.NO_FILTER
#: Who is searching: an account id, ``None`` for someone not logged in (shared
#: documents only), or :data:`NO_FILTER`.
Viewer = Union[str, None, _Unfiltered]


def _earlier_turns(history: Sequence[Tuple[str, str]], answer_chars: int) -> List[Tuple[str, str]]:
    """The last few turns, with the old citation marks taken out of the answers."""
    return [(q, _CITATION.sub("", a)[:answer_chars]) for q, a in list(history)[-HISTORY_TURNS:]]


# Small models follow a short, firm instruction best, and one line is easy to pick out.
_REWRITE_ASK = (
    "Rewrite the last question so that it can be understood without the conversation. "
    "Keep its language and meaning, and add nothing new. Do not answer it. "
    "Reply with the rewritten question alone, on one line."
)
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
    shared with everyone.
    """
    out = {k: v for k, v in (meta or {}).items() if k not in ("owner_id", "added_at")}
    if owner_id:
        out["owner_id"] = owner_id
    if added_at is not None:
        out["added_at"] = added_at
    return out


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
            }
        doc["chunk_count"] += 1
        for key in ("document_name", "source_path"):
            if doc[key] is None:
                doc[key] = meta.get(key)
    return documents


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
    problem: Optional[str] = None  # why the stored library is not being served
    # Who may read which documents, from ``documents``.
    shared: FrozenSet[str] = field(init=False)
    owned: Dict[str, FrozenSet[str]] = field(init=False)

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

    def readable(
        self, viewer: Viewer, document_ids: Optional[Collection[str]] = None, *, sign_in_required: bool = False,
    ) -> Optional[FrozenSet[str]]:
        """The documents a search for ``viewer`` may read, within ``document_ids``
        when given: those can narrow it, never widen it. ``None`` means every
        document, so the search needs no filter.

        With ``sign_in_required`` an account gets its documents even when they
        are every one: a search without a filter takes another path, and how
        long it took would tell a member whether anyone else has files. A server
        without sign-in has one trusted user, and keeps the unfiltered path.
        """
        visible: Optional[FrozenSet[str]] = None
        if viewer is not NO_FILTER:
            mine = self.shared if viewer is None else self.shared | self.owned.get(viewer, frozenset())
            if (sign_in_required and viewer is not None) or len(mine) < len(self.documents):
                visible = mine
        if document_ids is None:
            return visible
        wanted = frozenset(document_ids)
        return wanted if visible is None else wanted & visible

    @cached_property
    def by_chunk_id(self) -> Dict[str, Dict[str, Any]]:
        return {record["chunk_id"]: record for record in self.records if record.get("chunk_id")}


class RAGPipeline:
    """End-to-end RAG system combining retrieval and generation."""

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
            llm_model: Ollama model name. Defaults to ``settings.llm.model``.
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
        )
        self.embedder = CachingEmbedder(embedder, self.cache) if self.enable_cache else embedder

        self.chunker = TextChunker(
            chunk_size=self.settings.chunker.chunk_size,
            overlap=self.settings.chunker.overlap,
        )

        # Backend-specific subdir: switching backends never loads an
        # incompatible index. Ingestion always writes here, even while a named
        # index is serving retrieval.
        self._default_store_dir = str(index_path / self.settings.vector_store.backend)
        self._library = Library(store=self._open_default_store())

        lcfg = self.settings.llm
        self.llm = make_chat_provider(ChatModelConfig(
            model=llm_model or lcfg.model,
            base_url=lcfg.base_url,
            request_timeout_s=lcfg.request_timeout_s,
        ))

        # Optional stages are constructed on first use, only if enabled.
        self.enable_reranker = self.settings.reranker.enabled if enable_reranker is None else enable_reranker
        self._reranker: Optional[RerankerProtocol] = reranker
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
            self._restore()

        logger.info(
            "Pipeline ready: index_dir=%s llm=%s reranker=%s expansion=%s cache=%s",
            self.index_dir, self.llm.model, self.enable_reranker, self.enable_expansion,
            self.cache.backend_name,
        )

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

    @active_index_name.setter
    def active_index_name(self, name: Optional[str]) -> None:
        self._library = replace(self._library, index_name=name)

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

    # ------------------------------------------------------------------ #
    # Ingestion
    # ------------------------------------------------------------------ #

    def ingest_documents(
        self,
        documents: List[str],
        metadatas: Optional[List[Dict]] = None,
        reset: bool = True,
        owner_id: Optional[str] = None,
        owner_cap: Optional[int] = None,
    ) -> int:
        """Chunk and index raw text. ``reset`` replaces the current corpus;
        otherwise the documents are added to it. Returns the chunks added.

        ``owner_id`` makes the documents private to that account; without it
        they are shared with everyone. ``owner_cap`` bounds how many chunks the
        owner may hold in total.
        """
        logger.info("Ingesting %d documents (reset=%s)", len(documents), reset)
        added_at = int(time.time())
        chunks: List[Dict[str, Any]] = []
        for i, doc in enumerate(documents):
            meta: Dict[str, Any] = dict(metadatas[i]) if metadatas else {}
            meta.setdefault("document_name", f"document_{i}")
            chunks.extend(self.chunker.chunk_text(
                doc, metadata=_stamped(meta, owner_id, added_at), doc_id=compute_doc_id(doc, owner=owner_id),
            ))
        return self._index_chunks(chunks, reset=reset, owner_id=owner_id, owner_cap=owner_cap)

    def ingest_files(
        self,
        paths: List[Any],
        reset: bool = True,
        registry: Optional[Any] = None,
        max_file_size_bytes: Optional[int] = None,
        fail_fast: Optional[bool] = None,
        owner_id: Optional[str] = None,
        owner_cap: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        Load and index files of any registered format.

        Failures are collected per file unless ``fail_fast`` is set. Returns
        ``{"successes": [path…], "failures": [{"path", "reason"}…], "chunks": int}``.
        ``owner_id`` and ``owner_cap`` work as in :meth:`ingest_documents`.
        """
        from src.loaders import LoaderError, default_registry

        self._check_may_add(reset)
        registry = registry or default_registry()
        cfg = self.settings.ingestion
        size_cap = cfg.max_file_size_bytes if max_file_size_bytes is None else max_file_size_bytes
        fail_fast = cfg.fail_fast if fail_fast is None else fail_fast
        logger.info("Ingesting %d files (reset=%s, fail_fast=%s)", len(paths), reset, fail_fast)

        successes: List[str] = []
        failures: List[Dict[str, str]] = []
        all_chunks: List[Dict[str, Any]] = []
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
                all_chunks.extend(self._chunks_from_loaded_document(loader.load(resolved), owner_id, added_at))
                successes.append(str(resolved))
            except Exception as exc:
                reason = f"{type(exc).__name__}: {exc}"
                logger.error("Failed to ingest file %d of %d (%s)", number, len(paths), type(exc).__name__)
                failures.append({"path": str(path), "reason": reason})
                if fail_fast:
                    raise

        added = 0
        if all_chunks:
            added = self._index_chunks(all_chunks, reset=reset, owner_id=owner_id, owner_cap=owner_cap)
        else:
            logger.warning("No chunks produced (all files failed or empty); index untouched")

        return {"successes": successes, "failures": failures, "chunks": added}

    def _chunks_from_loaded_document(
        self, document, owner_id: Optional[str] = None, added_at: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """Chunk page by page, numbering chunks across pages so ids stay unique."""
        doc_id = compute_doc_id(document.total_text, owner=owner_id)
        chunks: List[Dict[str, Any]] = []
        for page in document.pages:
            chunks.extend(self.chunker.chunk_text(
                page.text, metadata=_stamped(page.metadata, owner_id, added_at),
                doc_id=doc_id, chunk_index_offset=len(chunks),
            ))
        return chunks

    def _open_default_store(self) -> VectorStoreProtocol:
        return make_vector_store(
            persist_directory=self._default_store_dir, backend=self.settings.vector_store.backend,
        )

    def _index_chunks(
        self, chunks: List[Dict[str, Any]], reset: bool,
        owner_id: Optional[str] = None, owner_cap: Optional[int] = None,
    ) -> int:
        """Embed and store chunks, then rebuild BM25. Returns how many were added.

        Nothing live changes until the new vectors are safely written, so a
        failed ingest leaves the current corpus searchable.
        """
        self._check_may_add(reset)
        if not chunks:
            raise ValueError("No text content to index.")

        kept = [] if reset else self._library.records
        # IDs derive from content: the same text twice is one chunk, not a conflict.
        known = {r["chunk_id"] for r in kept}
        new = list({c["chunk_id"]: c for c in chunks if c["chunk_id"] not in known}.values())
        if not new:
            logger.info("Nothing to add: every chunk is already indexed")
            return 0

        # Neither message says how much is stored: that would tell a member how
        # much everyone else has added.
        cap = self.settings.ingestion.max_chunks
        if cap is not None and len(kept) + len(new) > cap:
            raise ValueError(
                f"There is not enough room on this server for this text: it holds up to {cap:,} passages "
                "in all (roughly 500 characters each). Add less text, or delete some files first."
            )
        if owner_cap is not None and owner_id:
            mine = sum(1 for r in kept if (r["metadata"] or {}).get("owner_id") == owner_id)
            if mine + len(new) > owner_cap:
                raise ValueError(
                    f"There is not enough room in your account for this text: each account can hold {owner_cap:,} "
                    "passages on this server (roughly 500 characters each). Add less text, or delete a file first."
                )

        if self.settings.ingestion.detect_language:
            # Advisory metadata only — never affects which chunks are retrieved.
            from src.language import get_language_detector

            detector = get_language_detector()
            for chunk in new:
                chunk["metadata"]["language"] = detector.detect(chunk["text"])

        texts = [c["text"] for c in new]
        with cache_partition(owner_id):
            embeddings = self.embedder.encode(texts, show_progress=True, input_type="passage")
        store = self._open_default_store()
        write = store.replace_documents if reset else store.add_documents
        write(
            texts=texts,
            embeddings=embeddings.tolist(),
            metadatas=[c["metadata"] for c in new],
            ids=[c["chunk_id"] for c in new],
        )

        if self.corpus_version is None:
            self._serve(store, kept + [{key: c[key] for key in ("text", "chunk_id", "metadata")} for c in new])
        else:
            self._adopt(store)
        if reset and self.index_manager is not None:
            self.index_manager.forget_all()  # they hold the text of the library just replaced
        logger.info(
            "Ingestion complete: %d chunks added, %d documents and %d chunks in total, fingerprint=%s",
            len(new), self.document_count, len(self.corpus), self.corpus_fingerprint,
        )
        return len(new)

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
        bm25 = BM25Retriever(
            corpus=records,
            language=self.settings.bm25.language,
            use_stemmer=self.settings.bm25.use_stemmer,
        )
        chunk_ids = frozenset(r["chunk_id"] for r in records)
        self._library = Library(
            store=store,
            default_store=store,
            retriever=HybridRetriever(self.embedder, store, bm25, chunk_ids=chunk_ids, retrieval_settings=self._retrieval),
            records=records,
            corpus=[r["text"] for r in records],
            documents=_summarize(records),
            # Cache entries keyed on the old fingerprint become unreachable.
            fingerprint=CacheKeys.corpus_fingerprint(r["chunk_id"] for r in records),
        )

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
            return (
                f"The stored library was made with a different embedding model ({stored} numbers per passage; "
                f"the current one makes {current}). Switch back, or delete all files and add them again."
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
            self._library = Library(store=store, problem=problem)
        elif records:
            self._serve(store, records)
        else:
            self._library = Library(store=store)
        self.corpus_version = store.version

    def _restore(self) -> None:
        """After a restart, serve what the default store already holds on disk.

        A library that cannot be read back, or was made with another embedding
        model, is not served as an empty one: its passages are still in the
        store. Nothing is searchable until it is fixed, or replaced or wiped.
        """
        store = self._library.store
        try:
            records = [r for r in store.records() if r.get("chunk_id") and r.get("text")]
            problem = self._vector_problem(store, records)
        except Exception as exc:  # the server must still start, and say why nothing is there
            logger.error("Could not read the stored library in %s", self.index_dir, exc_info=True)
            problem = (
                f"The stored library could not be read ({_first_line(exc)}). "
                "Restart once that is fixed, or delete all files and add them again."
            )
        if problem:
            logger.error("Not serving the stored library: %s", problem)
            self._library = Library(store=store, problem=problem)
        elif records:
            self._serve(store, records)
            logger.info("Restored %d chunks of %d documents from %s", len(records), self.document_count, self.index_dir)

    def reload_corpus(self) -> None:
        """Pick up a corpus that another instance changed (database storage)."""
        self._adopt(self._open_default_store())

    def delete_documents(self, document_ids: Collection[str]) -> int:
        """Remove whole documents. Returns the chunks removed.

        The default store answers afterwards, as after an ingest: a named index
        built before no longer matches the corpus until it is rebuilt.
        """
        return self._remove(set(document_ids), self._library.records)

    def delete_documents_of(self, account: str) -> int:
        """Remove the private documents of ``account``. Returns the chunks
        removed; shared documents stay.

        Goes by what is stored now, not by what this process last read: another
        instance may have added a file since (database storage), and a library
        that is not being served still holds its passages. Raises when the store
        cannot say what it holds, so that nobody is told their files are gone
        when they are not.
        """
        if self._changed_elsewhere():
            self.reload_corpus()
        library = self._library
        if library.problem is None:
            records, documents = library.records, library.documents
        else:
            records = library.store.records()
            documents = _summarize(records)
        return self._remove({d["doc_id"] for d in documents.values() if d["owner_id"] == account}, records)

    def forget_account(self, account: str) -> int:
        """Drop what is kept for an account that no longer exists: documents
        stored while it was being deleted, its cache entries and its recent
        searches. Returns the chunks removed.

        The account is remembered as gone, so that a search still under way for
        it drops what it keeps as well (see ``_working_for``).
        """
        self._gone.add(account)
        self._forget_work(account)
        return self.delete_documents_of(account)

    def _forget_work(self, account: str) -> None:
        for prefix in CacheKeys.of_account(account):
            self.cache.delete_prefix(prefix)
        get_metrics().recent_traces.discard(lambda search: getattr(search, "owner", None) == account)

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

    def _remove(self, wanted: Set[str], records: List[Dict[str, Any]]) -> int:
        """Remove the documents ``wanted`` from the store, which holds ``records``,
        and serve what is left. Returns the chunks removed."""
        gone = [r["chunk_id"] for r in records if (r["metadata"] or {}).get("document_id") in wanted]
        if not gone:
            return 0
        store = self._open_default_store()
        # Named indexes hold the text too. They go first, because once the
        # passages are gone nothing says whose text an index holds, and again at
        # the end, because one may have been built from the passages meanwhile.
        if self.index_manager is not None:
            self.index_manager.forget_documents(wanted)
        store.delete(gone)
        if self.corpus_version is not None:
            self._adopt(store)
        elif self._library.problem:
            self._library = Library(store=store)
            self._restore()  # what was wrong may still be, or may have gone with them
        else:
            kept = [r for r in records if (r["metadata"] or {}).get("document_id") not in wanted]
            if kept:
                self._serve(store, kept)
            else:
                self._library = Library(store=store)
        if self.index_manager is not None:
            self.index_manager.forget_documents(wanted)
        logger.info("Deleted %d documents (%d chunks); %d chunks remain", len(wanted), len(gone), len(self.corpus))
        return len(gone)

    # ------------------------------------------------------------------ #
    # Who may see what
    # ------------------------------------------------------------------ #

    def documents(self, viewer: Optional[str] = None) -> List[Dict[str, Any]]:
        """Summaries of the documents ``viewer`` may see, newest first: the
        shared ones (no owner) and their own."""
        seen = [d for d in self._documents.values() if d["owner_id"] is None or d["owner_id"] == viewer]
        return sorted(reversed(seen), key=lambda d: -(d["added_at"] or 0))

    def document(self, doc_id: str) -> Optional[Dict[str, Any]]:
        return self._documents.get(doc_id)

    def visible_document_ids(self, viewer: Optional[str] = None) -> Optional[FrozenSet[str]]:
        """Ids of the documents ``viewer`` may see right now, or ``None`` when
        that is every document. For display only: a search works out what it
        may read for itself, from the library it searches (``viewer=``)."""
        return self._library.readable(viewer)

    def passages(self, viewer: Viewer, chunk_ids: Collection[str]) -> Dict[str, Dict[str, Any]]:
        """Those of the passages ``chunk_ids`` that ``viewer`` may read right now, as
        they are stored. Looked up one by one, so how long it takes says nothing
        about anyone else's files."""
        library = self._library
        readable = library.readable(viewer)
        records = [library.by_chunk_id[chunk_id] for chunk_id in chunk_ids if chunk_id in library.by_chunk_id]
        return {
            record["chunk_id"]: record for record in records
            if readable is None or (record.get("metadata") or {}).get("document_id") in readable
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

    def reset_index(self) -> int:
        """Wipe the corpus, and the named indexes built from it, which hold its
        text too. Returns the chunks removed.

        Also the way out of a stored library that could not be served.
        """
        removed = len(self.corpus)
        self._open_default_store().delete_collection()
        self._library = Library(store=self._open_default_store())
        if self.index_manager is not None:
            self.index_manager.forget_all()
        if self.corpus_version is not None:
            self.corpus_version = self.vector_store.version  # type: ignore[attr-defined]
        self.cache.clear()
        logger.info("Index reset: %d chunks removed", removed)
        return removed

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
        """Return the ingest-time embeddings for ``ids``, or ``None`` if unavailable.

        Reads the *default* store: after a switch ``vector_store`` may be a lossy
        topology (e.g. PQ) whose reconstructed vectors aren't a safe source.
        """
        store = self._library.default_store
        if store is None:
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
        )
        self._library = replace(library, store=vector_store, retriever=retriever, index_name=name)

    def activate_named_index(self, name: str, vector_store) -> None:
        """Make a named index the live vector store.

        The caller gates compatibility (same embedder + same corpus). Cached
        retrievals don't bleed across a switch: the active name is in the key.
        """
        library = self._library
        if library.retriever is None:
            raise ValueError("Cannot activate an index before any documents are ingested.")
        self._answer_from(library, vector_store, name)
        logger.info("Activated named index %r", name)

    def activate_default_index(self) -> None:
        """Revert live retrieval to the store built at ingestion time."""
        library = self._library
        if library.default_store is None or library.retriever is None:
            raise ValueError("No default index available — ingest documents first.")
        self._answer_from(library, library.default_store, name=None)
        logger.info("Reverted to the default index")

    # ------------------------------------------------------------------ #
    # Lazy optional stages
    # ------------------------------------------------------------------ #

    def _get_reranker(self) -> Optional[RerankerProtocol]:
        if not self.enable_reranker:
            return None
        if self._reranker is None:
            from src.reranker import CrossEncoderReranker

            cfg = self.settings.reranker
            self._reranker = CrossEncoderReranker(model_name=cfg.model_name, device=cfg.device, top_n=cfg.top_n)
        return self._reranker

    def _get_expansion_pipeline(self):
        if not self.enable_expansion:
            return None
        if self._expansion_pipeline is None:
            from src.query_expansion import HyDEExpander, MultiQueryExpander, QueryExpansionPipeline

            cfg = self.settings.query_expansion
            expanders = {"multi_query": MultiQueryExpander, "hyde": HyDEExpander}
            # A dedicated expansion model runs on Ollama; otherwise use the chat model.
            llm = None if cfg.expansion_model else self.llm
            pipeline = QueryExpansionPipeline(
                strategies=[expanders[name](llm=llm) for name in cfg.strategies],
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
        config: Dict[str, Any] = {
            "candidates_per_modality": s.retrieval.candidates_per_modality,
            "rrf_k": s.retrieval.rrf_k,
            "active_index": library.index_name,
        }
        if self.enable_expansion:
            config["expansion"] = [
                sorted(s.query_expansion.strategies),
                s.query_expansion.multi_query_count,
                s.query_expansion.hyde_count,
            ]
        if self.enable_reranker:
            config["reranker"] = [s.reranker.model_name, s.reranker.top_n]
        if document_ids is not None:
            config["documents"] = sorted(document_ids)
        return CacheKeys.retrieval(library.fingerprint, config, query, k)

    def search(
        self, query: str, k: int = 5, return_trace: bool = False, document_ids: Optional[Collection[str]] = None,
        *, viewer: Viewer = NO_FILTER,
    ):
        """
        Retrieve the top-``k`` chunks for ``query``.

        Hybrid (BM25 + vector, RRF-fused) retrieval, preceded by query expansion
        and followed by cross-encoder reranking when those are enabled. With
        ``return_trace=True`` returns ``(results, RetrievalTrace)``.

        ``viewer`` is who is searching: an account id, ``None`` for someone not
        logged in (shared documents only), or by default :data:`NO_FILTER`, which
        reads everything. What they may read is judged from the library this
        search reads, at the moment it reads it; with nothing to read the result
        is empty. ``document_ids`` narrows the search to those documents (it
        never widens what ``viewer`` may read): nothing else is looked at, and
        ranks count within them. An empty collection finds nothing.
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
            cached = self.cache.get(cache_key) if cache_key else None
            if cached is not None:
                results = cached
                trace.from_cache = True
            elif retriever is None or (scope is not None and not scope):
                results = []
            else:
                reranker = self._get_reranker()
                if self.enable_expansion:
                    pool = self._expanded_search(query, k, trace, retriever, scope)
                else:
                    pool_size = max(k, self.settings.retrieval.candidates_per_modality) if reranker else k
                    pool = retriever.search(query, k=pool_size, doc_ids=scope)
                trace.fused_pool = list(pool)
                results = self._rerank(reranker, query, pool, k, trace) if reranker else pool[:k]

            trace.final_results = list(results)
            trace.total_latency_ms = (time.perf_counter() - t0) * 1000
            trace.cache_stats = self.cache.stats.snapshot()
            if cache_key and not trace.from_cache:
                self.cache.set(cache_key, list(results), ttl=self.settings.cache.ttl_retrieval_s)

            logger.debug("search chars=%d k=%d returned=%d cached=%s", len(query), k, len(results), trace.from_cache)
            self._record_search_metrics(trace, viewer)
        return (results, trace) if return_trace else results

    @staticmethod
    def _rerank(reranker: RerankerProtocol, query: str, pool, k: int, trace: RetrievalTrace) -> List[Dict[str, Any]]:
        t0 = time.perf_counter()
        results = reranker.rerank(query, pool, top_n=k)
        trace.reranker_used = True
        trace.rerank_input_size = len(pool)
        trace.rerank_output_size = len(results)
        trace.rerank_latency_ms = (time.perf_counter() - t0) * 1000
        return results

    def _expanded_search(
        self, query: str, k: int, trace: RetrievalTrace, retriever: HybridRetriever,
        scope: Optional[FrozenSet[str]] = None,
    ) -> List[Dict[str, Any]]:
        """Retrieve for every query variant and HyDE document, then RRF-fuse all lists.

        ``retriever`` is the one of the library being searched: the HyDE
        documents are looked up through it too, never through a newer one.
        """
        expanded = self._get_expansion_pipeline().expand(query)
        trace.sanitized_query = expanded.original
        trace.expanded_queries = list(expanded.queries)
        trace.hyde_documents = list(expanded.hyde_documents)
        trace.strategies_used = list(expanded.strategies_used)
        trace.expansion_errors = list(expanded.errors)
        trace.expansion_latency_ms = expanded.expansion_latency_ms

        pool_size = max(self.settings.retrieval.candidates_per_modality, k)
        chunk_lookup: Dict[str, Dict[str, Any]] = {}
        ranked_lists: Dict[str, List[str]] = {}

        def collect(label: str, source: str, items: List[Dict[str, Any]], latency_ms: float) -> None:
            ranked_lists[label] = [item["chunk_id"] for item in items if item.get("chunk_id")]
            for item in items:
                if item.get("chunk_id"):
                    chunk_lookup.setdefault(item["chunk_id"], item)
            trace.per_strategy.append(StrategyCandidates(
                label=label, modality=label.split(":")[0], source_query=source,
                candidates=items, latency_ms=latency_ms,
            ))

        for idx, q in enumerate(expanded.queries):
            name = "original" if idx == 0 else f"variant_{idx}"
            t0 = time.perf_counter()
            hits = retriever.search(q, k=pool_size, doc_ids=scope)
            latency_ms = (time.perf_counter() - t0) * 1000
            # Split back into per-modality rankings so the final fusion is flat.
            for modality in ("vector", "bm25"):
                rank = f"{modality}_rank"
                ranked = sorted((h for h in hits if h[rank] is not None), key=lambda h: h[rank])
                collect(f"{modality}:{name}", q, ranked, latency_ms)

        # A HyDE document stands in for the query: vector-only, query input_type.
        for idx, hyde_doc in enumerate(expanded.hyde_documents):
            t0 = time.perf_counter()
            emb = self.embedder.encode(hyde_doc, show_progress=False, input_type="query")[0]
            raw = retriever.vector_search(emb, pool_size, scope)
            hits = [build_result(*row) for row in zip(raw["documents"], raw["ids"], raw["metadatas"])]
            collect(f"vector:hyde_{idx}", hyde_doc[:80] + "…", hits, (time.perf_counter() - t0) * 1000)

        t0 = time.perf_counter()
        fused = rrf_with_ranks(ranked_lists, k=self.settings.retrieval.rrf_k)
        trace.fusion_latency_ms = (time.perf_counter() - t0) * 1000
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
            logger.debug("metric recording suppressed an exception: %s", exc)

    # ------------------------------------------------------------------ #
    # Generation
    # ------------------------------------------------------------------ #

    def standalone_question(self, question: str, history: Sequence[Tuple[str, str]]) -> str:
        """Restate a follow-up so that it can be searched for on its own.

        "And for pets?" finds nothing by itself. The chat model rewrites it from
        the conversation; if that fails, or its reply holds no usable question,
        the previous question is put in front, which at least carries the topic
        along.
        """
        if not history:
            return question
        recent = _earlier_turns(history, 400)
        fallback = f"{recent[-1][0]} {question}"
        turns = "\n".join(f"Question: {q}\nAnswer: {a}" for q, a in recent)
        prompt = f"{_REWRITE_ASK}\n\n{turns}\n\nLast question: {question}\nRewritten question:"
        try:
            reply = "".join(self.llm.stream_generate(prompt, None, max_tokens=120, temperature=0.0))
        except Exception as exc:
            # The class only: a provider's error text can quote the prompt, earlier answers and all.
            logger.warning(
                "Could not rewrite a follow-up question (%s); searching with the previous one in front",
                type(exc).__name__,
            )
            return fallback
        picked = _pick_question(reply, question, prompt)
        if picked is None:
            logger.info("The rewrite of a follow-up held no usable question; searching with the previous one in front")
        return picked or fallback

    @staticmethod
    def with_history(question: str, history: Sequence[Tuple[str, str]]) -> str:
        """The question as the chat model should read it: after the conversation so far."""
        if not history:
            return question
        turns = "\n\n".join(f"Question: {q}\nAnswer: {a}" for q, a in _earlier_turns(history, HISTORY_ANSWER_CHARS))
        return f"The conversation so far:\n\n{turns}\n\nNow answer this follow-up question: {question}"

    def ask(
        self, question: str, k_docs: int = 3, return_sources: bool = True,
        document_ids: Optional[Collection[str]] = None, history: Sequence[Tuple[str, str]] = (),
        *, viewer: Viewer = NO_FILTER,
    ) -> Dict[str, Any]:
        """Retrieve relevant chunks and generate a grounded answer.

        The answer cites its passages by number: ``[1]`` is the first source.
        ``history`` holds the earlier ``(question, answer)`` turns when this is
        a follow-up. ``viewer`` and ``document_ids`` work as in :meth:`search`.
        With no passages to go on the chat model is not asked: the answer says
        there is nothing to read.
        """
        t0 = time.perf_counter()
        search_query, results = question, []
        if self.can_read_anything(viewer, document_ids):  # else restating the question is wasted
            search_query = self.standalone_question(question, history)
            results = self.search(search_query, k=k_docs, document_ids=document_ids, viewer=viewer)
        t1 = time.perf_counter()
        answer = (self.library_notice or NOTHING_TO_READ) if not results else self.llm.generate(
            prompt=self.with_history(question, history), context=[r["text"] for r in results],
            max_tokens=512, temperature=0.7,
        )
        t2 = time.perf_counter()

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
            "reranker_model": self.settings.reranker.model_name if self.enable_reranker else None,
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
        llm.max_tokens = chat_cfg.max_tokens
        llm.temperature = chat_cfg.temperature
        llm.request_timeout_s = chat_cfg.request_timeout_s
        logger.info("Active chat provider: %s/%s", chat_cfg.provider, chat_cfg.model)

    def apply_live_settings(self, live) -> None:
        """Apply a ``LiveQuerySettings`` snapshot without rebuilding the index."""
        self._ensure_owns_settings()

        retrieval = self.settings.retrieval
        retrieval.k_default = live.retrieval_k_default
        retrieval.candidates_per_modality = live.retrieval_candidates_per_modality
        retrieval.rrf_k = live.retrieval_rrf_k

        reranker = self.settings.reranker
        if reranker.model_name != live.reranker.model:
            self._reranker = None
        reranker.enabled = live.reranker.enabled
        reranker.model_name = live.reranker.model
        reranker.top_n = live.reranker.top_n
        reranker.device = live.reranker.device
        self.enable_reranker = live.reranker_enabled

        expansion = self.settings.query_expansion
        if sorted(expansion.strategies) != sorted(live.expansion_strategies):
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
