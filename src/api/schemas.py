"""
Pydantic request/response models for the RAG Observatory HTTP API.

These are the **stable contract** with API consumers (the Next.js frontend
in ``frontend/``, external integrations). Adding fields is non-breaking;
removing or renaming fields requires a major version bump (``/api/v2/``).

Every response model carries ``request_id`` so consumers can correlate
logs across distributed callers.
"""

from __future__ import annotations

from typing import Annotated, Any, Dict, List, Literal, Optional

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    FiniteFloat,
    GetJsonSchemaHandler,
    StringConstraints,
    field_validator,
    model_serializer,
)
from pydantic_core import PydanticCustomError
from typing_extensions import TypedDict  # pydantic takes the one of ``typing`` only from Python 3.12 on

from src.config import get_settings
from src.pipelines.spec import Pipeline

# --------------------------------------------------------------------------- #
# Common
# --------------------------------------------------------------------------- #


class ErrorResponse(BaseModel):
    """Structured error payload returned by every failing endpoint."""

    code: str = Field(..., description="Machine-readable error code (snake_case).")
    message: str = Field(..., description="Human-readable summary.")
    details: Optional[Dict[str, Any]] = Field(
        default=None, description="Optional structured details (field errors, etc.)."
    )
    request_id: str = Field(..., description="Correlation ID echoed from request context.")


# --------------------------------------------------------------------------- #
# Health / Status
# --------------------------------------------------------------------------- #


class HealthResponse(BaseModel):
    status: str = Field("ok", description="Always 'ok' when the service is responsive.")
    app_version: str
    uptime_s: float
    request_id: str
    preview: bool = Field(
        default=False, description="True on a preview build, whose accounts and files are apart from the live site's.",
    )


class StatusResponse(BaseModel):
    """Comprehensive pipeline state — drives UI status panels."""

    app_name: str
    app_version: str
    vector_store_backend: str
    embedder_model: str
    embedder_dimension: int
    embedder_device: Optional[str] = None
    reranker_enabled: bool
    reranker_model: Optional[str] = None
    expansion_enabled: bool
    expansion_strategies: List[str] = Field(default_factory=list)
    cache_backend: str
    # The whole server for the admin; for anyone else only what they can read
    # (``RAGPipeline.documents``), and no fingerprint.
    documents_ingested: int
    chunks_indexed: int
    corpus_fingerprint: Optional[str]
    rrf_k: int
    candidates_per_modality: int
    # Which named index is serving live retrieval (None = default).
    active_index_name: Optional[str] = None
    # Running without a lasting disk: no named indexes, jobs or local models.
    hosted: bool = False
    # The largest file the web form may send, and the size of the parts a
    # bigger-than-one-request file is sent in.
    max_upload_bytes: Optional[int] = None
    upload_part_bytes: Optional[int] = None
    # Why the stored library is not being served, in plain words (admin only).
    library_problem: Optional[str] = None
    # How many of the passages stored in the database are encrypted: "all",
    # "some" or "none". For the admin of a hosted server only. With none
    # stored, "all" while encryption is on.
    passages_encrypted: Optional[str] = None
    # How files are read, for the admin only: "apart" (each in a process of its own, with a limit on its time
    # and memory), "together" (by the server itself, as no process could be started) or "off" (the same, by choice).
    files_read: Optional[str] = None
    uptime_s: float
    request_id: str


# --------------------------------------------------------------------------- #
# Ingestion
# --------------------------------------------------------------------------- #


class IngestTextRequest(BaseModel):
    documents: List[str] = Field(..., min_length=1, description="Raw text documents to ingest.")
    metadatas: Optional[List[Dict[str, Any]]] = Field(
        default=None,
        description="Per-document metadata. If provided, must match documents length. Each value is text, a finite "
                    "number of at most 64 bits, true, false or null: document_name and source_path are text, "
                    "page_number is a whole number. At most 10,000 bytes as JSON for one document.",
    )
    reset: bool = Field(
        default=False,
        description="Remove files first (admin only): your own and, where people have accounts, those without an owner. "
                    "Where nobody signs in, everything.",
    )
    share: bool = Field(
        default=False,
        description="Where nobody signs in: leave them without an owner. Where people have accounts every file belongs to the "
                    "account that adds it, and true is refused (403).",
    )


class IngestPathsRequest(BaseModel):
    paths: List[str] = Field(..., min_length=1, description="Absolute or working-tree-relative paths.")
    reset: bool = Field(
        default=False,
        description="Remove files first (admin only): your own and, where people have accounts, those without an owner. "
                    "Where nobody signs in, everything.",
    )
    share: bool = Field(
        default=False,
        description="Where nobody signs in: leave them without an owner. Where people have accounts every file belongs to the "
                    "account that adds it, and true is refused (403).",
    )
    fail_fast: Optional[bool] = Field(
        default=None,
        description="Override settings.ingestion.fail_fast. If None, uses config default.",
    )


# Of ``not_cleaned``, in the answer to everything that deletes text.
NOT_CLEANED = (
    "How many places on the server may still hold the deleted text, because they could not be cleared of it: "
    "stored indexes and their exports, the files of the library itself, the cache. No search finds it there. "
    "The server's log says which they are, and the server tries again: the library's files at the next change "
    "or start, an index at the next start."
)


class IngestionFailure(BaseModel):
    path: str
    reason: str


class AlreadyHere(BaseModel):
    path: str
    doc_id: str = Field(description="The document that holds its text.")
    document_name: Optional[str] = Field(default=None, description="What that one is called.")


class IngestionResponse(BaseModel):
    successes: List[str] = Field(default_factory=list)
    failures: List[IngestionFailure] = Field(
        default_factory=list,
        description="What was not added, each with the reason: it could not be read, or there is no room for it. "
                    "Nothing of these is stored, and everything in successes is.",
    )
    technical: List[IngestionFailure] = Field(
        default_factory=list,
        description="Of the files in failures, what the program that read them said; for the admin only.",
    )
    already_here: List[AlreadyHere] = Field(
        default_factory=list,
        description="Of those in successes, the ones whose text was in the library already, so that nothing new was "
                    "stored of them.",
    )
    incomplete: List[IngestionFailure] = Field(
        default_factory=list,
        description="Of the files in successes, those that could not be read whole, each with what is missing.",
    )
    chunks: int = Field(0, description="Passages stored by this request; 0 when all of its text was there already.")
    chunks_replaced: int = Field(
        0,
        description="Stored passages that those took the place of: every one of a document that was there already but "
                    "cut differently or embedded by another model, or, with reset, everything that was there.",
    )
    not_cleaned: int = Field(default=0, description=f"With reset. {NOT_CLEANED}")
    documents_ingested: int
    corpus_fingerprint: Optional[str] = Field(description="The server's corpus fingerprint; for the admin only.")
    request_id: str


class UploadCreateRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=255)
    size: int = Field(..., ge=1, description="The whole file, in bytes.")


class UploadCreatedResponse(BaseModel):
    upload_id: str
    part_size: int = Field(..., description="Bytes in every part but the last.")
    parts: int = Field(..., description="How many parts to send, numbered from 0.")
    request_id: str


class UploadPartResponse(BaseModel):
    received: int
    request_id: str


class UploadFinishRequest(BaseModel):
    reset: bool = Field(
        default=False,
        description="Remove files first (admin only): your own and, where people have accounts, those without an owner. "
                    "Where nobody signs in, everything.",
    )
    share: bool = Field(
        default=False,
        description="Where nobody signs in: leave them without an owner. Where people have accounts every file belongs to the "
                    "account that adds it, and true is refused (403).",
    )
    background: bool = Field(default=False, description="Answer at once with a job that adds the file, where the server runs jobs.")


class UploadCancelledResponse(BaseModel):
    cancelled: bool
    request_id: str


# --------------------------------------------------------------------------- #
# Search & Q&A
# --------------------------------------------------------------------------- #


class RetrievalResult(BaseModel):
    """One chunk returned by retrieval, with full provenance."""

    model_config = ConfigDict(extra="allow")

    text: str = Field(description="Its beginning, if all of it does not fit in an answer: at most 20,000 characters.")
    chars: int = Field(description="How long the whole passage is.")
    chunk_id: Optional[str] = None
    doc_id: Optional[str] = None
    document_name: Optional[str] = None
    source_path: Optional[str] = None
    page_number: Optional[int] = None
    chunk_index: Optional[int] = None
    hybrid_score: float
    rrf_score: Optional[float] = None
    vector_rank: Optional[int] = None
    bm25_rank: Optional[int] = None
    rerank_score: Optional[float] = None
    metadata: Optional[Dict[str, Any]] = Field(default=None, description="Null if it does not fit in an answer.")
    begins_mid_word: bool = Field(
        default=False,
        description="Its first word is only the end of one: the file was cut by an earlier version, and not added again since.",
    )


class SpentCall(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    purpose: str = Field(alias="for", description="answer, follow_up, question, rereading, steps, judging or suggesting.")
    model: Optional[str] = None
    read: int = Field(description="Tokens, as the provider counted them.")
    wrote: int


class SpentCost(BaseModel):
    usd: float
    prices_of: str = Field(description="The day the price was looked up: 2026-12-25.")


class SpentStage(BaseModel):
    stage: str
    ms: float = Field(description="For a member rounded up to the next 50, as all times.")


class Spent(BaseModel):
    """What an answer took: every call to the chat model, tokens, about what they cost, and the time."""

    calls: List[SpentCall] = []
    read: int = 0
    wrote: int = 0
    cost: Optional[SpentCost] = Field(default=None, description="Null where the price of a model is not known: none is guessed.")
    stages: List[SpentStage] = []
    left_today: Optional[int] = Field(default=None, description="Questions this account has left today. Null: no limit.")
    under_way: int = Field(
        default=0, description="Calls that a mode stopped waiting for. They count, but what they take is in none of these numbers.",
    )


class OfPipelines(BaseModel):
    """A model with fields that mean something only on a server with pipelines (src/pipelines). On any other the
    description of the API does not name them either (``/openapi.json``): there they are neither read nor sent."""

    @classmethod
    def __get_pydantic_json_schema__(cls, core_schema: Any, handler: GetJsonSchemaHandler) -> Dict[str, Any]:
        return handler(core_schema if get_settings().pipelines.enabled else _without_pipelines(core_schema))

    @field_validator("pipeline", "draft", mode="before", check_fields=False)
    @classmethod
    def _only_where_there_are_pipelines(cls, sent: Any) -> Any:
        return sent if get_settings().pipelines.enabled else None


def _without_pipelines(core_schema: Any) -> Any:
    if core_schema["type"] == "model-fields":
        fields = {name: said for name, said in core_schema["fields"].items() if name not in ("pipeline", "draft", "spent", "pipelines")}
        return {**core_schema, "fields": fields}
    return {**core_schema, "schema": _without_pipelines(core_schema["schema"])} if "schema" in core_schema else core_schema


class _MayNameAPipeline(OfPipelines):
    """A request that can name a pipeline to go through, in place of the site's own way (src/pipelines).

    Where ``pipelines.enabled`` is off, whatever a request says of one is left out before anybody looks at it, as every
    field is that the server does not know."""

    pipeline: Optional[Annotated[str, StringConstraints(min_length=1, max_length=64)]] = Field(
        default=None, description="The id of a pipeline of this account. Not there: as the site does it. Only where the server has pipelines.",
    )


class _WithSteps(OfPipelines):
    """A response that holds ``steps`` only when they were asked for. Without
    them it has no such key, not an empty one. So it is with ``spent``."""

    # Every step of the person's own search or answer, with what it found: see
    # ``Steps`` in src/retrieval_trace.py. For a member on a server with sign-in,
    # without its ``*_ms`` timings.
    steps: Optional[Dict[str, Any]] = None
    # What it took (src/chat_desk.py), where the server has pipelines.
    spent: Optional[Spent] = None

    # No return type: with one, that would be documented in place of the fields.
    @model_serializer(mode="wrap")
    def _leave_out_what_is_not_there(self, handler):
        response = handler(self)
        for name in ("steps", "spent"):
            if getattr(self, name) is None:
                response.pop(name, None)
        return response


#: The most characters a question may have. The page has the same number, and says so before one is sent: QUESTION_CHARS
#: in frontend/src/lib/ask/question.ts. The routes refuse a longer one in words for a person (``refuse_long`` in
#: routes/search.py), which a limit in the schema would not.
QUESTION_CHARS = 2000
_LONGEST: Dict[str, Any] = {"maxLength": QUESTION_CHARS}  # for whoever reads the schema


class SearchRequest(_MayNameAPipeline):
    query: str = Field(..., min_length=1, json_schema_extra=_LONGEST)
    k: int = Field(default=5, ge=1, le=100)
    return_trace: bool = False
    # Every step with what it found, not only counts. Works with or without the trace.
    return_steps: bool = False
    # Limit the search to these documents (ids from GET /documents). Empty or
    # missing means every document the caller may see.
    document_ids: Optional[List[str]] = Field(default=None, max_length=200)
    # A pipeline that is not saved, to try a change to one. It counts, if both are sent.
    draft: Optional[Pipeline] = None


class SearchResponse(_WithSteps):
    query: str
    results: List[RetrievalResult]
    # Without its ``*_ms`` timings for a member on a server with sign-in.
    trace: Optional[Dict[str, Any]] = None
    request_id: str


# What the server reads of a conversation (HISTORY_TURNS and HISTORY_ANSWER_CHARS
# in src/rag_pipeline.py, and HISTORY_LIMITS in the browser, say the same): the
# last few turns, each question whole and the start of each answer. More is cut
# off, not refused, so one long answer cannot block every follow-up after it.
HISTORY_TURNS = 4
HISTORY_QUESTION_CHARS = QUESTION_CHARS
HISTORY_ANSWER_CHARS = 1500
# Only a history far past any real conversation is refused, so that a request
# stays under a megabyte or so even in four-byte characters.
HISTORY_MAX_TURNS = 100
HISTORY_MAX_CHARS = 200_000


class ConversationTurn(BaseModel):
    question: str = Field(..., min_length=1)
    # Empty when none was written: the question still says what the talk is about.
    answer: str


class AskRequest(_MayNameAPipeline):
    query: str = Field(..., min_length=1, json_schema_extra=_LONGEST)
    k_docs: int = Field(default=3, ge=1, le=20)
    return_sources: bool = True
    # Every step from the question to the answer, the prompt as it was sent included.
    return_steps: bool = False
    # Limit the search to these documents (ids from GET /documents). Empty or
    # missing means every document the caller may see.
    document_ids: Optional[List[str]] = Field(default=None, max_length=200)
    # Earlier turns, oldest first, when this is a follow-up question.
    history: Optional[List[ConversationTurn]] = Field(default=None, max_length=HISTORY_MAX_TURNS)
    stream: bool = Field(
        default=False,
        description="If True, response is text/event-stream with token events.",
    )

    @field_validator("history")
    @classmethod
    def _as_read(cls, turns: Optional[List[ConversationTurn]]) -> Optional[List[ConversationTurn]]:
        """The last few turns, each cut to what the server reads."""
        if turns is None:
            return None
        if sum(len(t.question) + len(t.answer) for t in turns) > HISTORY_MAX_CHARS:
            # Not a ValueError: the error must stay readable as JSON in the 422 it becomes.
            raise PydanticCustomError(
                "history_too_long", "The earlier turns hold more than {max_chars} characters.", {"max_chars": HISTORY_MAX_CHARS},
            )
        return [
            ConversationTurn(question=t.question[:HISTORY_QUESTION_CHARS], answer=t.answer[:HISTORY_ANSWER_CHARS])
            for t in turns[-HISTORY_TURNS:]
        ]


class AskMetrics(BaseModel):
    # Exact for the admin and on a server without sign-in; for a member, rounded
    # up to the next 50 ms (see ``routes/ask.py``).
    retrieval_time_ms: float
    generation_time_ms: float
    total_time_ms: float
    num_context_docs: int


class AskResponse(_WithSteps):
    question: str
    # What was searched for: the question itself, or a follow-up restated on its own.
    search_query: Optional[str] = None
    # Cites its sources by position: "[1]" is the first entry of ``sources``.
    answer: str
    # The model ran out of room, so the answer stops early.
    cut_short: bool = False
    sources: Optional[List[RetrievalResult]] = None
    metrics: AskMetrics
    request_id: str


# --------------------------------------------------------------------------- #
# Conversations (see src/conversations.py)
# --------------------------------------------------------------------------- #


def _first(n: int) -> AfterValidator:
    """The first ``n`` characters. A longer text is cut, not refused: a refusal
    would keep everything sent along with it from being saved, every time."""
    return AfterValidator(lambda text: text[:n])


# Made up by the browser, for conversations and for turns.
MadeUpId = Annotated[str, StringConstraints(pattern=r"^[0-9A-Za-z_-]{1,64}$")]
# Versions and times: whole numbers that a browser can hold.
Whole = Annotated[int, Field(ge=0, lt=2**53)]
# Far past what a browser sends at once (SEND_CHARS in frontend/src/lib/ask/conversations.ts).
SYNC_MAX_CHARS = 2_000_000


class LookIn(BaseModel):
    """The file a conversation was limited to, by name too, for when it is gone."""

    id: str = Field(max_length=200)
    name: Optional[Annotated[str, _first(300)]] = None


class SentPassage(BaseModel):
    """A passage of an answer: which one, and how it was found. Its words stay in the library."""

    chunk_id: Optional[str] = Field(default=None, max_length=200)
    doc_id: Optional[str] = Field(default=None, max_length=200)
    hybrid_score: FiniteFloat
    rrf_score: Optional[FiniteFloat] = None
    vector_rank: Optional[Whole] = None
    bm25_rank: Optional[Whole] = None
    rerank_score: Optional[FiniteFloat] = None


class AskedThrough(TypedDict):
    """A pipeline by its id, and by the name it had then, for when it is gone. Not a model: every model of a route is in
    ``/openapi.json``, also where no field that is named there has it."""

    id: Annotated[str, _first(64)]
    name: Annotated[str, _first(100)]


class _Turn(OfPipelines):
    id: MadeUpId
    question: Annotated[str, _first(QUESTION_CHARS)]
    mode: Literal["answer", "passages"]
    # As far as the person saw it: empty when none was written.
    answer: Annotated[str, _first(100_000)]
    state: Literal["done", "failed"]
    error: Optional[Annotated[str, _first(1000)]] = None
    # Why the answer is not whole, when it stops early.
    cut_short: Optional[Literal["room", "stopped"]] = None
    search_query: Optional[Annotated[str, _first(2000)]] = None
    pipeline: Optional[AskedThrough] = Field(default=None, description="Not there: it was asked as the site does it.")


class SentTurn(_Turn):
    sources: List[SentPassage] = Field(max_length=100)
    # The turn after it in this browser, if the server has that one already.
    before: Optional[MadeUpId] = None


class SentConversation(BaseModel):
    id: MadeUpId
    at: Whole = Field(description="When it was last asked in, in milliseconds.")
    look_in: Optional[LookIn] = None
    turns: List[SentTurn] = Field(min_length=1, max_length=1000)


class ConversationSyncRequest(BaseModel):
    # The version of each conversation this browser has from the server.
    have: Dict[MadeUpId, Whole] = Field(default_factory=dict, max_length=200)
    # Conversations with turns the server does not have yet, and only those turns.
    changed: List[SentConversation] = Field(default_factory=list, max_length=100)

    @field_validator("changed")
    @classmethod
    def _not_too_much(cls, changed: List[SentConversation]) -> List[SentConversation]:
        if sum(len(t.question) + len(t.answer) for c in changed for t in c.turns) > SYNC_MAX_CHARS:
            raise PydanticCustomError(
                "too_much_at_once", "These conversations hold more than {max_chars} characters.", {"max_chars": SYNC_MAX_CHARS},
            )
        return changed


class SavedPassage(RetrievalResult):
    """A passage of a saved answer, as the library has it now."""

    cut_since: bool = Field(
        default=False,
        description="The file was cut anew since, so the passage of then is gone: this is what stands at that place in "
                    "the file now, which may be more, less or other text than the answer was written from.",
    )


class SavedTurn(_Turn):
    # Of the last turn only. A passage whose file is gone keeps its place, since
    # the answer cites by number, but its ``text`` is empty.
    sources: List[SavedPassage]

    # No return type: with one, that would be documented in place of the fields.
    @model_serializer(mode="wrap")
    def _leave_out_what_is_not_there(self, handler):
        turn = handler(self)
        if self.pipeline is None:
            turn.pop("pipeline", None)
        return turn


class SavedConversationResponse(BaseModel):
    id: str
    rev: int
    at: int
    look_in: Optional[LookIn] = None
    turns: List[SavedTurn]


class ConversationSyncResponse(BaseModel):
    # New to this browser, or changed since the version it has. Whole.
    conversations: List[SavedConversationResponse]
    # What was handed in and is all there is: the version it has now, by id.
    saved: Dict[str, int]
    # Deleted for good, on whichever device.
    deleted: List[str]
    # No longer kept, to make room for more recent ones.
    dropped: List[str]
    # Some could not be opened, so they are missing here.
    unreadable: bool = False
    # There is more to send than fits in one answer: ask again.
    more: bool = False
    request_id: str


class ConversationsDeletedResponse(BaseModel):
    deleted: bool = True
    request_id: str


# --------------------------------------------------------------------------- #
# Cache
# --------------------------------------------------------------------------- #


class CacheStatsResponse(BaseModel):
    backend: str
    hits: int
    misses: int
    sets: int
    deletes: int
    errors: int
    hit_ratio: float
    request_id: str


class CacheClearResponse(BaseModel):
    backend: str
    message: str
    request_id: str


# --------------------------------------------------------------------------- #
# Documents / Admin
# --------------------------------------------------------------------------- #


class DocumentSummary(BaseModel):
    doc_id: str
    document_name: Optional[str] = None
    source_path: Optional[str] = None
    chunk_count: int
    # True where nobody signs in and the file has no owner, so that it is everyone's. Never where people have accounts.
    shared: bool = False
    can_delete: bool = False
    added_at: Optional[int] = Field(default=None, description="Unix time it was added, when known.")
    words_only: bool = Field(
        default=False,
        description="Another embedding model made its vectors, so a search finds it by its words only, unless it goes "
                    "through a named index. Adding it again ends that.",
    )


class DocumentListResponse(BaseModel):
    """The documents the caller may see: their own, and for the admin, or where nobody signs in, those without an owner."""

    documents: List[DocumentSummary]
    total_documents: int
    total_chunks: int
    corpus_fingerprint: Optional[str]
    request_id: str


class DocumentDeleteResponse(BaseModel):
    deleted: bool
    doc_id: str
    chunks_removed: int
    not_cleaned: int = Field(default=0, description=NOT_CLEANED)
    request_id: str


class IndexResetResponse(BaseModel):
    cleared: bool
    previous_chunks: int = Field(description="How many passages were removed.")
    not_cleaned: int = Field(default=0, description=NOT_CLEANED)
    kept_of_others: int = Field(
        default=0,
        description="Files of other accounts that stayed, told to the admin alone: 0 for anyone else, and where nobody signs in.",
    )
    request_id: str


# --------------------------------------------------------------------------- #
# Model management
# --------------------------------------------------------------------------- #


class ProviderModelSchema(BaseModel):
    """Frontend-facing model metadata (mirrors providers.ProviderModel)."""

    model_config = ConfigDict(protected_namespaces=())

    id: str
    kind: str = "chat"
    label: Optional[str] = None
    context_window: Optional[int] = None
    supports_streaming: bool = True
    supports_tools: bool = False
    multilingual: bool = False
    installed: Optional[bool] = None
    size_bytes: Optional[int] = None
    parameter_size: Optional[str] = None
    quantization: Optional[str] = None
    ram_estimate_bytes: Optional[int] = None
    pricing: Optional[Dict[str, Any]] = None
    description: Optional[str] = None


class ProviderCapabilitiesSchema(BaseModel):
    """Frontend-facing provider capabilities (mirrors ProviderCapabilities)."""

    name: str
    label: str
    location: str
    requires_api_key: bool
    supports_chat: bool = True
    supports_streaming: bool = True
    supports_model_listing: bool = True
    supports_install: bool = False
    supports_embeddings: bool = False
    base_url_configurable: bool = False
    default_base_url: Optional[str] = None
    docs_url: Optional[str] = None
    notes: str = ""
    # Whether this provider currently has an API key configured (online only).
    key_configured: bool = False
    key_hint: Optional[str] = None
    # One is saved, but it does not open: it has to be entered again.
    key_unreadable: bool = False


class ProvidersResponse(BaseModel):
    providers: List[ProviderCapabilitiesSchema]
    problem: Optional[str] = Field(
        default=None, description="Why the saved API keys cannot be read, if they cannot: which providers have one is not known then.",
    )
    request_id: str


class ModelListResponse(BaseModel):
    provider: str
    models: List[ProviderModelSchema]
    problem: Optional[str] = Field(default=None, description="Why these are not what the provider itself lists, if they are not.")
    request_id: str


class InstallRequest(BaseModel):
    name: str = Field(..., min_length=1, description="Model id to pull, e.g. 'llama3.2:1b'.")
    provider: str = Field(default="ollama", description="Offline provider to install into.")


class DeleteModelResponse(BaseModel):
    provider: str
    name: str
    deleted: bool
    request_id: str


class SetApiKeyRequest(BaseModel):
    api_key: str = Field(..., min_length=1, description="Stored backend-side only; never returned.")


class ApiKeyStatusResponse(BaseModel):
    provider: str
    configured: bool
    hint: Optional[str] = None
    unreadable: bool = Field(default=False, description="One is saved, but it does not open: it has to be entered again.")
    request_id: str


class ConnectionValidationResponse(BaseModel):
    provider: str
    ok: bool
    message: str = ""
    models_available: Optional[int] = None
    latency_ms: Optional[float] = None
    request_id: str


class SelectModelRequest(BaseModel):
    """Switch the active chat model at runtime."""

    model_config = ConfigDict(protected_namespaces=(), extra="forbid")

    provider: str = Field(..., description="Provider name, e.g. 'ollama' or 'openai'.")
    model: str = Field(..., min_length=1, description="Model id within that provider.")
    base_url: Optional[str] = None
    request_timeout_s: Optional[int] = Field(default=None, ge=1, le=3600)


class ActiveModelResponse(BaseModel):
    """The chat model the pipeline is currently using."""

    model_config = ConfigDict(protected_namespaces=())

    provider: str
    model: str
    base_url: Optional[str] = None
    location: Optional[str] = None  # offline/online (from capabilities)
    fixed: bool = Field(
        default=False, description="Whether it is set in the server's environment. Then no request changes it or a provider's key.",
    )
    problem: Optional[str] = Field(default=None, description="Why the model saved in Settings is not the one in use, if it is not.")
    cannot_answer: Optional[str] = Field(
        default=None,
        description="Why the one in use cannot write an answer now, and what to do about it, as far as the server knows "
                    "without asking its provider. Only in GET /models/active.",
    )
    request_id: str


# --------------------------------------------------------------------------- #
# Runtime configuration
# --------------------------------------------------------------------------- #


class RuntimeConfigResponse(BaseModel):
    """Runtime-config snapshot."""

    version: int
    live: Dict[str, Any]
    problem: Optional[str] = Field(default=None, description="Why some of what was saved is not in use, if it is not.")
    request_id: str


class LiveSettingsResponse(BaseModel):
    live: Dict[str, Any]
    request_id: str


# --------------------------------------------------------------------------- #
# Index management
# --------------------------------------------------------------------------- #


class RecipeListResponse(BaseModel):
    recipes: List[Dict[str, Any]]
    request_id: str


class RecipeValidateRequest(BaseModel):
    recipe: str = Field(..., description="Recipe id, e.g. 'ivf_pq'.")
    params: Optional[Dict[str, Any]] = None
    # FAISS makes tables as wide as this to answer. No embedding model goes further.
    dim: int = Field(..., ge=1, le=4096, description="Vector dimension.")
    n_vectors: int = Field(default=0, ge=0)


class RecipeValidateResponse(BaseModel):
    validation: Dict[str, Any]
    request_id: str


class IndexListResponse(BaseModel):
    indexes: List[Dict[str, Any]]
    active: Optional[str] = None
    problem: Optional[str] = Field(default=None, description="Why indexes built earlier are missing here, if any are.")
    request_id: str


class IndexDetailResponse(BaseModel):
    index: Dict[str, Any]
    request_id: str


class CreateIndexRequest(BaseModel):
    """Build a new named index from the currently-ingested corpus."""

    name: str = Field(..., min_length=1, max_length=64)
    backend: Literal["faiss", "chromadb"] = "faiss"
    index_type: str = Field(default="hnsw", description="Recipe id.")
    build_params: Optional[Dict[str, Any]] = None
    search_params: Optional[Dict[str, Any]] = None
    make_active: bool = False
    overwrite: bool = False
    description: str = ""


class JobAcceptedResponse(BaseModel):
    job_id: str
    type: str
    status: str
    request_id: str


class IndexActionResponse(BaseModel):
    index_name: str
    action: str
    active: Optional[str] = None
    request_id: str


class IndexDeletedResponse(IndexActionResponse):
    not_cleaned: int = Field(default=0, description=NOT_CLEANED)


class CompatibilityResponse(BaseModel):
    report: Dict[str, Any]
    request_id: str


class BenchmarkRequest(BaseModel):
    """Benchmark several FAISS recipes over the current corpus (background job)."""

    recipes: List[str] = Field(..., min_length=1, description="Recipe ids to compare.")
    k: int = Field(default=10, ge=1, le=100)
    params: Optional[Dict[str, Dict[str, Any]]] = Field(
        default=None, description="Per-recipe param overrides keyed by recipe id."
    )
    persist: bool = Field(default=True, description="Write a schema-versioned artifact.")


class JobResponse(BaseModel):
    job: Dict[str, Any]
    request_id: str


class JobListResponse(BaseModel):
    jobs: List[Dict[str, Any]]
    request_id: str
