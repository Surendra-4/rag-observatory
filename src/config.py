"""
Centralized, environment-driven configuration for the RAG Observatory.

All defaults can be overridden via:
- Environment variables (prefix ``VFR_``, nested delimiter ``__``)
- A ``.env`` file at the project root (auto-loaded if present)
- Programmatic override: ``Settings(embedder=EmbedderSettings(...))``

Example::

    from src.config import get_settings
    settings = get_settings()
    embedder_model = settings.embedder.model_name

Override examples::

    VFR_EMBEDDER__MODEL_NAME=BAAI/bge-large-en
    VFR_LLM__MODEL=llama3.2:1b
    VFR_VECTOR_STORE__PERSIST_DIRECTORY=/data/vfr/chroma
    VFR_LOGGING__LEVEL=DEBUG
"""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path
from typing import List, Literal, NamedTuple, Optional

from pydantic import BaseModel, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Project root resolves to the directory containing src/ and tests/.
# This works regardless of whether the package is run from the project root,
# imported from a notebook, or executed inside a worktree.
PROJECT_ROOT: Path = Path(__file__).resolve().parent.parent
DEFAULT_INDEX_DIR: Path = PROJECT_ROOT / "indices"


def _to_path(value) -> Path:
    """
    Coerce ``value`` (str/Path/None) to a normalized ``Path``.

    Accepts both POSIX and Windows-style separators so that legacy strings
    like ``"indices\\chroma_db"`` still resolve correctly on macOS/Linux.
    """
    if value is None:
        return value  # type: ignore[return-value]
    if isinstance(value, Path):
        return value
    return Path(str(value).replace("\\", "/"))


# --------------------------------------------------------------------------- #
# Section models
# --------------------------------------------------------------------------- #


class AppSettings(BaseModel):
    """Top-level application metadata."""

    name: str = "The RAG Observatory"
    version: str = "0.2.0-foundation"
    project_root: Path = PROJECT_ROOT

    @field_validator("project_root", mode="before")
    @classmethod
    def _normalize(cls, v):
        return _to_path(v)


# English-baseline model defaults — used by the profile resolver to detect
# whether a field is still at its English default (and therefore safe to
# override) versus explicitly set by the user (which always wins).
ENGLISH_EMBEDDER_MODEL = "all-MiniLM-L6-v2"
ENGLISH_RERANKER_MODEL = "cross-encoder/ms-marco-MiniLM-L-6-v2"


class EmbedderSettings(BaseModel):
    """Embedding model configuration."""

    model_name: str = ENGLISH_EMBEDDER_MODEL
    # "onnx" runs the default embedder and reranker without PyTorch.
    engine: Literal["torch", "onnx"] = "torch"
    # ``device=None`` triggers auto-detection (cuda → mps → cpu) at runtime.
    device: Optional[str] = None
    normalize: bool = True

    # Instruction prefixes for asymmetric models (e.g. multilingual-e5 needs
    # "query: " / "passage: "). ``None`` means *auto-detect* from the model
    # name inside the embedder adapter — so model-specific behavior stays
    # encapsulated there and no caller needs to know which model is active.
    # ``""`` means *explicitly no prefix*.
    query_prefix: Optional[str] = None
    passage_prefix: Optional[str] = None


class ChunkerSettings(BaseModel):
    chunk_size: int = 500
    overlap: int = 50


class VectorStoreSettings(BaseModel):
    """Vector-store configuration."""

    backend: Literal["chromadb", "faiss", "database"] = "chromadb"
    persist_directory: Path = DEFAULT_INDEX_DIR / "chroma_db"
    collection_name: str = "vectorflow_docs"

    # FAISS backend only.
    faiss_index_type: Literal["hnsw", "flat", "ivf"] = "hnsw"
    faiss_hnsw_m: int = 32
    faiss_hnsw_ef_construction: int = 200
    faiss_hnsw_ef_search: int = 64

    @field_validator("persist_directory", mode="before")
    @classmethod
    def _normalize(cls, v):
        return _to_path(v)


class BM25Settings(BaseModel):
    language: str = "english"  # passed through to the stemmer when use_stemmer
    # When False, BM25 tokenizes without a language-specific stemmer
    # (Unicode-aware whitespace). Multilingual profiles set this False to
    # avoid applying English morphology rules to non-English tokens.
    use_stemmer: bool = True


class LLMSettings(BaseModel):
    model: str = "tinyllama"
    base_url: str = "http://localhost:11434"
    max_tokens: int = 512
    temperature: float = 0.7
    request_timeout_s: int = 120
    # Other addresses the chat model may be pointed at from Settings on a
    # server that requires sign-in (a proxy, a compatible server of your own).
    # Questions and the passages they are answered from are sent there.
    allowed_base_urls: List[str] = Field(default_factory=list)


class RetrievalSettings(BaseModel):
    """Retrieval-time tunables."""

    k_default: int = 5
    candidates_per_modality: int = 10
    rrf_k: int = 60


class CacheSettings(BaseModel):
    """Cache settings."""

    backend: Literal["none", "memory", "redis"] = "none"
    redis_url: str = "redis://localhost:6379/0"

    # Default TTL applied when a wrapper doesn't pass one explicitly.
    ttl_seconds: int = 3600

    # Expansion outputs are LLM-derived — long TTL keeps repeat-query UX consistent.
    ttl_expansion_s: Optional[int] = 24 * 3600
    # Full retrieval results are invalidated by corpus fingerprint, so even
    # large TTLs are safe; we cap at the default for predictable memory growth.
    ttl_retrieval_s: Optional[int] = 3600


class RerankerSettings(BaseModel):
    """Cross-encoder reranker settings — disabled by default."""

    enabled: bool = False
    model_name: str = "cross-encoder/ms-marco-MiniLM-L-6-v2"
    top_n: int = 3
    device: Optional[str] = None


class LoggingSettings(BaseModel):
    level: str = "INFO"
    format: Literal["text", "json"] = "text"
    file: Optional[Path] = None
    use_color: bool = True

    @field_validator("file", mode="before")
    @classmethod
    def _normalize(cls, v):
        if v in (None, ""):
            return None
        return _to_path(v)

    @field_validator("level", mode="before")
    @classmethod
    def _upper(cls, v):
        return str(v).upper() if v is not None else v


class QueryExpansionSettings(BaseModel):
    """Query expansion knobs. Off by default: adds 1–7 s per query on a CPU LLM."""

    enabled: bool = False
    # Executed in order.
    strategies: List[Literal["multi_query", "hyde"]] = ["multi_query"]
    multi_query_count: int = 3
    hyde_count: int = 1
    # Per-strategy wall-clock budget. Strategy returns empty + error on timeout
    # so retrieval still proceeds with the original query.
    timeout_s: float = 10.0
    # Cap on the user query length sent to the expansion LLM (prompt-injection
    # mitigation — adversarial queries can't grow expansion prompts unbounded).
    max_query_length: int = 500
    # Cap on individual expanded variant / HyDE doc length.
    max_variant_length: int = 1500
    # Override the LLM model for expansion. ``None`` → use settings.llm.model.
    expansion_model: Optional[str] = None
    # When True, detect the query language and hint the LLM to generate
    # same-language variants. Off by default; advisory only — affects only
    # the generation prompt, never retrieval routing.
    language_hint: bool = False


class IngestionSettings(BaseModel):
    """File ingestion knobs."""

    # 100 MB default — large enough for typical PDFs/XLSX, small enough
    # to fail-fast on accidental ingestion of 1 GB binaries.
    max_file_size_bytes: int = 100 * 1024 * 1024
    # The largest file accepted through the web form. None = max_file_size_bytes.
    # A hosted server sets it lower: a big file arrives in parts that wait in
    # the database, and is read and embedded within one request.
    max_upload_bytes: Optional[int] = None
    # If True, ingest_files() raises on the first failing file; if False
    # (default), it collects failures and continues with the rest.
    fail_fast: bool = False
    # Upper bound on the whole corpus. None = unlimited.
    max_chunks: Optional[int] = None
    # Upper bound on one account's private documents, so that a single person
    # cannot fill a small shared server. The admin is exempt. None = unlimited.
    max_chunks_per_user: Optional[int] = None

    # Tesseract OCR language(s), e.g. "eng", "fra", "eng+fra". Language data
    # files (tessdata) are operator-installed; we never auto-download them.
    ocr_lang: str = "eng"
    # When True, tag each ingested chunk with an advisory ``language`` field
    # (via langid). Off by default — adds per-chunk cost and is purely
    # advisory metadata; it NEVER drives retrieval routing.
    detect_language: bool = False


class APISettings(BaseModel):
    """FastAPI server settings."""

    host: str = "127.0.0.1"
    port: int = 8000
    reload: bool = False
    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:3000"])
    # How many proxies in front of the server append to X-Forwarded-For. With
    # N > 0 the caller is the Nth address from the right (the one the outermost
    # trusted proxy saw); with 0 the header is ignored, as anyone can send it.
    trusted_proxies: int = Field(default=0, ge=0)


class DatabaseSettings(BaseModel):
    """Relational DB for users + per-user stats.

    ``url`` is a SQLAlchemy URL. Defaults to a local SQLite file so the app
    works with zero setup; production sets ``DATABASE_URL`` (Render/Heroku
    style, ``postgres://…``) which the engine normalizes to ``postgresql+psycopg2``.
    Ingested documents are NEVER stored here — only accounts + statistics.
    """

    url: str = "sqlite:///./var/app.db"
    echo: bool = False
    # A Postgres schema that holds every table instead of ``public``, so a Vercel
    # preview build sharing the live site's database never touches its data.
    schema_name: Optional[str] = None
    # Hosted mode: encrypt the text, metadata and vector of each stored passage
    # with a key derived from VFR_SECRET_KEY (see src/sealing.py).
    encrypt_passages: bool = False

    @field_validator("schema_name")
    @classmethod
    def _plain_schema_name(cls, v):
        # Checked strictly, because the name also goes into hand-written SQL.
        if v is not None and (
            not re.fullmatch(r"[a-z][a-z0-9_]{0,39}", v) or v in ("public", "information_schema") or v.startswith("pg_")
        ):
            raise ValueError(
                "VFR_DATABASE__SCHEMA_NAME must be at most 40 lower-case letters, digits and underscores, "
                "start with a letter, and not be public, information_schema or start with pg_."
            )
        return v


class AuthSettings(BaseModel):
    """Authentication + multi-user settings."""

    # When False (default, local/tests), data endpoints stay open and stats are
    # attributed to a user only when a token is present. When True (production),
    # the data endpoints require a valid token.
    required: bool = False

    # JWT signing. PRODUCTION MUST override jwt_secret with a long random value
    # (e.g. `python -c "import secrets;print(secrets.token_urlsafe(48))"`).
    jwt_secret: str = "dev-insecure-change-me-in-production-this-is-not-a-secret"
    jwt_algorithm: str = "HS256"
    jwt_expiry_minutes: int = 60 * 24 * 7  # 7 days

    # Where this backend is reachable publicly (used to build OAuth callback
    # URLs) and where to send the user after a successful OAuth login.
    public_base_url: str = "http://localhost:8000"
    frontend_url: str = "http://localhost:3000"

    # OAuth app credentials — operator-provided (None disables that provider).
    google_client_id: Optional[str] = None
    google_client_secret: Optional[str] = None
    github_client_id: Optional[str] = None
    github_client_secret: Optional[str] = None

    # Email (optional): password-reset links and, where sign-in is required, the
    # code that confirms the address someone signs up with. Without a mail server
    # sign-up asks for no code, and the reset link is logged for local use.
    smtp_host: Optional[str] = None
    smtp_port: int = 587
    smtp_user: Optional[str] = None
    smtp_password: Optional[str] = None
    smtp_from: Optional[str] = None
    reset_token_expiry_minutes: int = 60
    # Where a host stops a server's work once its response has gone (serverless),
    # the reset mail has to be sent before answering. Every reset request then
    # takes exactly the floor, known address or not, so how long it took does
    # not say whether there was a mail to send. The mail server has that long,
    # less a margin, to take the mail; one slower than that is given up on.
    reset_mail_before_response: bool = False
    reset_floor_seconds: float = Field(default=5.0, ge=0.5, le=30.0)

    # Who administers the instance: comma-separated addresses, e.g.
    # "a@example.com,b@example.com". Empty: the first account created does.
    admin_emails: str = ""

    @field_validator("admin_emails")
    @classmethod
    def _normalise_admin_emails(cls, value: str) -> str:
        """Each address in the one form accounts are stored in; a typo stops the
        server from starting rather than leaving the instance without its admin."""
        from src.auth.service import normalize_email  # the service reads these settings

        addresses = []
        for n, entry in enumerate(value.split(","), start=1):
            if not entry.strip():
                continue
            try:
                addresses.append(normalize_email(entry))
            except ValueError:
                raise ValueError(f"VFR_AUTH__ADMIN_EMAILS: entry {n} is not an email address.") from None
        return ",".join(addresses)

    @model_validator(mode="after")
    def _require_private_jwt_secret(self):
        """A guessable signing key lets anyone mint a token for any account."""
        known = {type(self).model_fields["jwt_secret"].default, "replace-with-a-long-random-string"}
        if self.required and (self.jwt_secret in known or len(self.jwt_secret) < 32):
            raise ValueError(
                "VFR_AUTH__REQUIRED=true needs a private VFR_AUTH__JWT_SECRET of at least 32 characters. "
                'Generate one: python -c "import secrets; print(secrets.token_urlsafe(48))"'
            )
        return self


class Limit(NamedTuple):
    """At most ``times`` in each window of ``seconds``. 0 times means no limit."""

    times: int
    seconds: int


class LimitsSettings(BaseModel):
    """How often the same caller may sign in, ask, search and add files.

    Counted in the accounts database, so a limit holds across every instance of
    the server. Each rule is set as ``[times, seconds]``, for example
    ``VFR_LIMITS__QUESTIONS=[20,60]`` for 20 a minute; ``[0,60]`` switches it off.
    """

    # None: on exactly when sign-in is required. An open local server has one
    # trusted user and stays as it was.
    enabled: Optional[bool] = None

    # Per the address typed (whether or not it has an account), per caller (an
    # IPv4 address or IPv6 /64) and, for IPv6 only, per block: the /48 a caller
    # is in, which holds 65,536 /64s and usually belongs to one site.
    sign_in_per_address_and_caller: Limit = Limit(10, 15 * 60)
    sign_in_per_caller: Limit = Limit(50, 15 * 60)
    sign_in_per_block: Limit = Limit(150, 15 * 60)
    sign_in_per_address: Limit = Limit(100, 60 * 60)
    sign_up_per_caller: Limit = Limit(10, 60 * 60)
    sign_up_per_block: Limit = Limit(30, 60 * 60)
    # Codes that confirm an address (with a mail server). How many are sent to one
    # address, of which one caller can ask for only a part: a code works only in
    # the browser that asked, so whoever asked first must not use up the rest.
    # How many the whole server sends in a day, of which one caller, or one
    # block, can use up only a part. And how many tries at a code a caller has.
    sign_up_code_per_address_and_caller: Limit = Limit(3, 60 * 60)
    sign_up_code_per_address: Limit = Limit(8, 60 * 60)
    sign_up_codes_per_caller_per_day: Limit = Limit(40, 24 * 60 * 60)
    sign_up_codes_per_block_per_day: Limit = Limit(120, 24 * 60 * 60)
    sign_up_codes_per_day: Limit = Limit(200, 24 * 60 * 60)
    sign_up_confirm_per_caller: Limit = Limit(30, 60 * 60)
    sign_up_confirm_per_block: Limit = Limit(90, 60 * 60)
    reset_request_per_address: Limit = Limit(3, 60 * 60)
    reset_request_per_caller: Limit = Limit(10, 60 * 60)
    reset_request_per_block: Limit = Limit(30, 60 * 60)
    reset_confirm_per_caller: Limit = Limit(20, 60 * 60)
    reset_confirm_per_block: Limit = Limit(60, 60 * 60)
    # Google and GitHub sign-in: going to the provider, and coming back from it
    # (which makes the server ask the provider for a token).
    oauth_start_per_caller: Limit = Limit(30, 15 * 60)
    oauth_start_per_block: Limit = Limit(90, 15 * 60)
    oauth_callback_per_caller: Limit = Limit(30, 15 * 60)
    oauth_callback_per_block: Limit = Limit(90, 15 * 60)
    # Per account. The admin is exempt from these.
    questions: Limit = Limit(20, 60)
    questions_per_day: Limit = Limit(300, 24 * 60 * 60)
    searches: Limit = Limit(60, 60)
    # With query expansion on, every search asks the chat model too.
    searches_per_day: Limit = Limit(2000, 24 * 60 * 60)
    adding: Limit = Limit(30, 10 * 60)  # adding text or files, starting or finishing an upload
    upload_parts: Limit = Limit(400, 10 * 60)
    conversations: Limit = Limit(60, 60)  # bringing a browser's conversations up to date, or deleting them
    # Per account, the admin included: each try is a guess at the current password.
    # Trying to delete the account counts here too.
    password_change: Limit = Limit(10, 15 * 60)

    @model_validator(mode="after")
    def _check_rules(self):
        for name, rule in self:
            if isinstance(rule, Limit) and (rule.times < 0 or rule.seconds < 1):
                raise ValueError(f"VFR_LIMITS__{name.upper()} needs 0 times or more, in at least 1 second.")
        return self


# --------------------------------------------------------------------------- #
# Profiles
# --------------------------------------------------------------------------- #

# Profile presets map a profile name to the model choices it implies.
# The resolver applies these ONLY to fields still at their English default —
# any explicit env/kwarg override always wins. Prefix handling is delegated
# to the embedder adapter (auto-detected from the model name), so presets
# carry model names + BM25 stemmer policy, nothing model-internal.
_PROFILE_PRESETS: dict = {
    "english": {},  # all defaults — the validated baseline
    "multilingual": {
        "embedder_model": "intfloat/multilingual-e5-small",
        "reranker_model": "jinaai/jina-reranker-v2-base-multilingual",
        "bm25_use_stemmer": False,
    },
    "multilingual_quality": {
        "embedder_model": "BAAI/bge-m3",
        "reranker_model": "BAAI/bge-reranker-v2-m3",
        "bm25_use_stemmer": False,
    },
}


# --------------------------------------------------------------------------- #
# Top-level Settings
# --------------------------------------------------------------------------- #


class Settings(BaseSettings):
    """Composite settings root — loaded from env, ``.env``, or defaults."""

    model_config = SettingsConfigDict(
        env_prefix="VFR_",
        env_nested_delimiter="__",
        env_file=str(PROJECT_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
        # A setting that fails validation is named, not quoted: the values
        # include the signing secret and the mail password.
        hide_input_in_errors=True,
    )

    # Capability profile. ``english`` (default) is the extensively-validated
    # baseline and is never changed by the resolver. Other profiles opt into
    # multilingual model choices — but only for fields the user hasn't
    # explicitly overridden.
    profile: Literal["english", "multilingual", "multilingual_quality"] = "english"

    # Where documents, settings and API keys live. "database" keeps everything
    # in DATABASE_URL, for hosts without a lasting disk. It leaves out what needs
    # one: named FAISS indexes, background jobs and local Ollama models.
    storage: Literal["local", "database"] = "local"

    app: AppSettings = Field(default_factory=AppSettings)
    embedder: EmbedderSettings = Field(default_factory=EmbedderSettings)
    chunker: ChunkerSettings = Field(default_factory=ChunkerSettings)
    vector_store: VectorStoreSettings = Field(default_factory=VectorStoreSettings)
    bm25: BM25Settings = Field(default_factory=BM25Settings)
    llm: LLMSettings = Field(default_factory=LLMSettings)
    retrieval: RetrievalSettings = Field(default_factory=RetrievalSettings)
    cache: CacheSettings = Field(default_factory=CacheSettings)
    reranker: RerankerSettings = Field(default_factory=RerankerSettings)
    logging: LoggingSettings = Field(default_factory=LoggingSettings)
    api: APISettings = Field(default_factory=APISettings)
    ingestion: IngestionSettings = Field(default_factory=IngestionSettings)
    query_expansion: QueryExpansionSettings = Field(default_factory=QueryExpansionSettings)
    database: DatabaseSettings = Field(default_factory=DatabaseSettings)
    auth: AuthSettings = Field(default_factory=AuthSettings)
    limits: LimitsSettings = Field(default_factory=LimitsSettings)

    @model_validator(mode="after")
    def _apply_storage(self):
        if self.storage == "database":
            self.vector_store.backend = "database"
        return self

    @model_validator(mode="after")
    def _apply_profile(self):
        """
        Apply profile presets to fields still at their English default.

        Explicit overrides always win: if the embedder model differs from the
        English default, the user set it deliberately and we leave it. This
        keeps the English baseline byte-for-byte intact under the default
        profile while letting ``profile=multilingual`` swap models in one knob.
        """
        preset = _PROFILE_PRESETS.get(self.profile, {})
        if not preset:
            return self  # english — no changes

        if self.embedder.model_name == ENGLISH_EMBEDDER_MODEL:
            self.embedder.model_name = preset["embedder_model"]
        if self.reranker.model_name == ENGLISH_RERANKER_MODEL:
            self.reranker.model_name = preset["reranker_model"]
        # Only flip the stemmer if it's still at the English default config
        # (use_stemmer=True AND language=english). A user who set a specific
        # language clearly wants stemming for a known monolingual corpus.
        if self.bm25.use_stemmer and self.bm25.language == "english":
            self.bm25.use_stemmer = preset["bm25_use_stemmer"]
        return self


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return the cached ``Settings`` singleton."""
    return Settings()


def reset_settings_cache() -> None:
    """Clear the cached singleton — primarily for tests that mutate env."""
    get_settings.cache_clear()


def data_path(relative, settings: Optional[Settings] = None) -> Path:
    """Where a relative data path (the accounts file, the stored library) lives.

    Under the project root, so it does not depend on the directory the server
    was started in. Earlier versions did depend on it: a server that was always
    started from somewhere else has its data there. So when nothing exists
    under the project root yet and that old place has the data, the old place
    is kept and a warning says so; starting empty would hide people's files
    and let the next person to sign up become the admin. Only for the built-in
    project root: one set on purpose is taken at its word.
    """
    root = Path((settings or get_settings()).app.project_root)
    anchored = (root / _to_path(relative)).resolve()
    if anchored.exists() or root.resolve() != PROJECT_ROOT.resolve():
        return anchored
    earlier = (Path.cwd() / _to_path(relative)).resolve()
    if earlier == anchored or not earlier.exists():
        return anchored
    import logging

    logging.getLogger(__name__).warning(
        "Using %s, where an earlier version kept this data. New installs keep it in %s: "
        "stop the server and move it there to make this warning go away.", earlier, anchored,
    )
    return earlier
