"""
Pydantic request/response models for the RAG Observatory HTTP API.

These are the **stable contract** with API consumers (the future Next.js
frontend, the monitoring dashboard, external integrations). Adding
fields is non-breaking; removing or renaming fields requires a major
version bump (``/api/v2/``).

Every response model carries ``request_id`` so consumers can correlate
logs across distributed callers.
"""

from __future__ import annotations

from typing import Annotated, Any, Dict, List, Literal, Optional

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, FiniteFloat, StringConstraints, field_validator
from pydantic_core import PydanticCustomError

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
    # (their own documents and the shared ones), and no fingerprint.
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
    uptime_s: float
    request_id: str


# --------------------------------------------------------------------------- #
# Ingestion
# --------------------------------------------------------------------------- #


class IngestTextRequest(BaseModel):
    documents: List[str] = Field(..., min_length=1, description="Raw text documents to ingest.")
    metadatas: Optional[List[Dict[str, Any]]] = Field(
        default=None,
        description="Per-document metadata. If provided, must match documents length.",
    )
    reset: bool = Field(
        default=True,
        description="Wipe the index before ingesting.",
    )
    share: bool = Field(
        default=False,
        description="Let everyone search these documents (admin only). Otherwise only the caller can.",
    )


class IngestPathsRequest(BaseModel):
    paths: List[str] = Field(..., min_length=1, description="Absolute or working-tree-relative paths.")
    reset: bool = True
    share: bool = False
    fail_fast: Optional[bool] = Field(
        default=None,
        description="Override settings.ingestion.fail_fast. If None, uses config default.",
    )


class IngestionFailure(BaseModel):
    path: str
    reason: str


class IngestionResponse(BaseModel):
    successes: List[str] = Field(default_factory=list)
    failures: List[IngestionFailure] = Field(default_factory=list)
    chunks: int = Field(0, description="Total chunks added across successful files/docs.")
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
    reset: bool = False
    share: bool = False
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

    text: str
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
    metadata: Optional[Dict[str, Any]] = None


class SearchRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=2000)
    k: int = Field(default=5, ge=1, le=100)
    return_trace: bool = False
    # Limit the search to these documents (ids from GET /documents). Empty or
    # missing means every document the caller may see.
    document_ids: Optional[List[str]] = Field(default=None, max_length=200)


class SearchResponse(BaseModel):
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
HISTORY_QUESTION_CHARS = 2000  # as long as a question may be
HISTORY_ANSWER_CHARS = 1500
# Only a history far past any real conversation is refused, so that a request
# stays under a megabyte or so even in four-byte characters.
HISTORY_MAX_TURNS = 100
HISTORY_MAX_CHARS = 200_000


class ConversationTurn(BaseModel):
    question: str = Field(..., min_length=1)
    # Empty when none was written: the question still says what the talk is about.
    answer: str


class AskRequest(BaseModel):
    query: str = Field(..., min_length=1, max_length=2000)
    k_docs: int = Field(default=3, ge=1, le=20)
    return_sources: bool = True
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


class AskResponse(BaseModel):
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


class _Turn(BaseModel):
    id: MadeUpId
    question: Annotated[str, _first(2000)]
    mode: Literal["answer", "passages"]
    # As far as the person saw it: empty when none was written.
    answer: Annotated[str, _first(100_000)]
    state: Literal["done", "failed"]
    error: Optional[Annotated[str, _first(1000)]] = None
    # Why the answer is not whole, when it stops early.
    cut_short: Optional[Literal["room", "stopped"]] = None
    search_query: Optional[Annotated[str, _first(2000)]] = None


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


class SavedTurn(_Turn):
    # Of the last turn only. A passage whose file is gone keeps its place, since
    # the answer cites by number, but its ``text`` is empty.
    sources: List[RetrievalResult]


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
    # True when everyone can search it; otherwise it is the caller's own.
    shared: bool = False
    can_delete: bool = False
    added_at: Optional[int] = Field(default=None, description="Unix time it was added, when known.")


class DocumentListResponse(BaseModel):
    """The documents the caller may see: their own and the shared ones."""

    documents: List[DocumentSummary]
    total_documents: int
    total_chunks: int
    corpus_fingerprint: Optional[str]
    request_id: str


class DocumentDeleteResponse(BaseModel):
    deleted: bool
    doc_id: str
    chunks_removed: int
    request_id: str


class IndexResetResponse(BaseModel):
    cleared: bool
    previous_chunks: int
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


class ProvidersResponse(BaseModel):
    providers: List[ProviderCapabilitiesSchema]
    request_id: str


class ModelListResponse(BaseModel):
    provider: str
    models: List[ProviderModelSchema]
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

    model_config = ConfigDict(protected_namespaces=())

    provider: str = Field(..., description="Provider name, e.g. 'ollama' or 'openai'.")
    model: str = Field(..., min_length=1, description="Model id within that provider.")
    base_url: Optional[str] = None
    max_tokens: Optional[int] = Field(default=None, ge=1, le=32768)
    temperature: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    request_timeout_s: Optional[int] = Field(default=None, ge=1, le=3600)


class ActiveModelResponse(BaseModel):
    """The chat model the pipeline is currently using."""

    model_config = ConfigDict(protected_namespaces=())

    provider: str
    model: str
    base_url: Optional[str] = None
    location: Optional[str] = None  # offline/online (from capabilities)
    request_id: str


# --------------------------------------------------------------------------- #
# Runtime configuration
# --------------------------------------------------------------------------- #


class RuntimeConfigResponse(BaseModel):
    """Runtime-config snapshot."""

    version: int
    live: Dict[str, Any]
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
    dim: int = Field(..., ge=1, le=65536, description="Vector dimension.")
    n_vectors: int = Field(default=0, ge=0)


class RecipeValidateResponse(BaseModel):
    validation: Dict[str, Any]
    request_id: str


class IndexListResponse(BaseModel):
    indexes: List[Dict[str, Any]]
    active: Optional[str] = None
    request_id: str


class IndexDetailResponse(BaseModel):
    index: Dict[str, Any]
    request_id: str


class CreateIndexRequest(BaseModel):
    """Build a new named index from the currently-ingested corpus."""

    name: str = Field(..., min_length=1, max_length=64)
    backend: str = Field(default="faiss")
    index_type: str = Field(default="hnsw", description="Recipe id or legacy type.")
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
