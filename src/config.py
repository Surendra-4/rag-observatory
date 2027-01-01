"""
Centralized, environment-driven configuration for the RAG Observatory.

All defaults can be overridden via:
- Environment variables (prefix ``RAG_``, nested delimiter ``__``)
- A ``.env`` file at the project root (auto-loaded if present)
- Programmatic override: ``Settings(embedder=EmbedderSettings(...))``

Example::

    from src.config import get_settings
    settings = get_settings()
    embedder_model = settings.embedder.model_name

Override examples::

    RAG_EMBEDDER__MODEL_NAME=BAAI/bge-large-en
    RAG_LLM__MODEL=llama3.2:1b
    RAG_VECTOR_STORE__BACKEND=faiss
    RAG_LOGGING__LEVEL=DEBUG

A name that begins with ``VFR_``, as they all did before, still counts where the
new one is not given (see :data:`OLD_PREFIX`).
"""

from __future__ import annotations

import base64
import os
import re
from email.utils import parseaddr
from functools import lru_cache
from pathlib import Path
from typing import Dict, List, Literal, NamedTuple, Optional, Tuple, Type, cast

from dotenv import dotenv_values
from pydantic import BaseModel, Field, field_validator, model_validator
from pydantic_settings import (
    BaseSettings,
    DotEnvSettingsSource,
    EnvSettingsSource,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
)

# Project root resolves to the directory containing src/ and tests/.
# This works regardless of whether the package is run from the project root,
# imported from a notebook, or executed inside a worktree.
PROJECT_ROOT: Path = Path(__file__).resolve().parent.parent
DEFAULT_INDEX_DIR: Path = PROJECT_ROOT / "indices"

# What the names of the settings begin with, and what they began with before. A
# server that was set up then has its settings under the old names, and secrets
# among them that nobody can type again. So all that reads or sets a setting here
# knows both: ``Settings``, ``secret_key`` and ``set_default``.
PREFIX = "RAG_"
OLD_PREFIX = "VFR_"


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
    """How text is cut into passages, in characters (see src/chunker.py)."""

    chunk_size: int = Field(default=500, ge=1)
    # The most that is carried over from the passage before, from the first word that starts in it; 0 = nothing.
    overlap: int = Field(default=50, ge=0)


#: The name a library is stored under on this machine's disk, and what that was in
#: earlier versions: people still have libraries with it (see ``RAGPipeline._open_library``).
DEFAULT_COLLECTION = "documents"
EARLIER_COLLECTION = "vectorflow_docs"


class VectorStoreSettings(BaseModel):
    """Vector-store configuration."""

    backend: Literal["chromadb", "faiss", "database"] = "chromadb"
    persist_directory: Path = DEFAULT_INDEX_DIR / "chroma_db"
    collection_name: str = DEFAULT_COLLECTION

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


def _codes(value: str, form: str, name: str, what: str) -> str:
    """The codes of a comma-separated list, in capitals and once each. A typo stops the server from starting: a country
    whose code is misspelt would be refused, or a part that is left out let in."""
    codes = []
    for n, entry in enumerate(value.split(","), start=1):
        code = entry.strip().upper()
        if code and not re.fullmatch(form, code):
            raise ValueError(f"{name}: entry {n} is not {what}. Separate the codes with commas.")
        codes += [code] if code else []
    return ",".join(dict.fromkeys(codes))


class LLMSettings(BaseModel):
    # An online provider, which with ``RAG_LLM_KEY`` (see ``llm_key``) fixes the chat model of
    # this server: Settings can then not change it. See src/providers/environment.py.
    provider: Optional[str] = None
    # A model of Ollama's or, where the provider is fixed, one of that provider's.
    model: str = "tinyllama"
    base_url: str = "http://localhost:11434"
    request_timeout_s: int = 120
    # Other addresses the chat model may be pointed at from Settings on a
    # server that requires sign-in (a proxy, a compatible server of your own).
    # Questions and the passages they are answered from are sent there.
    allowed_base_urls: List[str] = Field(default_factory=list)
    # Where the chat model may be used (src/where_offered.py). With the first two set, a chat model is asked and an account
    # made only for a request from one of the countries: ISO 3166-1 alpha-2 codes, separated by commas. The header is the
    # one in which the host tells the visitor's country, and has to be one that the host itself sets, over what a visitor
    # sends. For a part of a country that is left out, the other two: ISO 3166-2 codes, and the header that tells the part.
    country_header: Optional[str] = None
    countries: str = ""
    region_header: Optional[str] = None
    regions_left_out: str = ""

    @field_validator("country_header", "region_header")
    @classmethod
    def _header_name(cls, value: Optional[str]) -> Optional[str]:
        """A name that no header can have would never be found, and every visitor would be refused."""
        name = (value or "").strip()
        if not name:
            return None
        if not re.fullmatch(r"[A-Za-z0-9!#$%&'*+.^_`|~-]+", name):
            raise ValueError("RAG_LLM__COUNTRY_HEADER and RAG_LLM__REGION_HEADER each take the name of one request header.")
        return name

    @field_validator("countries")
    @classmethod
    def _country_codes(cls, value: str) -> str:
        return _codes(value, "[A-Z]{2}", "RAG_LLM__COUNTRIES", "a two-letter country code, such as ISO 3166-1 gives")

    @field_validator("regions_left_out")
    @classmethod
    def _region_codes(cls, value: str) -> str:
        return _codes(value, "[A-Z]{2}-[A-Z0-9]{1,3}", "RAG_LLM__REGIONS_LEFT_OUT", "an ISO 3166-2 code, such as XX-12")

    @field_validator("provider")
    @classmethod
    def _known_provider(cls, value: Optional[str]) -> Optional[str]:
        """A name that is not known stops the server from starting: going on with the
        model chosen in Settings would send every question to another company than
        the one meant. It is not quoted, as it may be a key in the wrong place."""
        name = (value or "").strip().lower()
        if not name:
            return None
        from src.providers import is_registered, list_provider_capabilities  # they read these settings

        if not is_registered(name):
            known = ", ".join(provider.name for provider in list_provider_capabilities())
            raise ValueError(f"RAG_LLM__PROVIDER must be one of {known}.")
        return name


class RetrievalSettings(BaseModel):
    """Retrieval-time tunables. How many passages come back is up to each request."""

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
    model_name: str = "cross-encoder/ms-marco-MiniLM-L-6-v2"  # see ``Settings.reranker_model``
    top_n: int = 3  # for code that calls a reranker itself: a search keeps as many as it was asked for
    # The most passages it reads for one search, the best of the merge first. Each takes a processor up to an
    # eighth of a second, and a question in many words finds a thousand. No fewer than one search may ask for.
    max_passages: int = Field(default=200, ge=100)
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
    """Query expansion knobs. Off by default: with it on, a search waits for the chat model first."""

    enabled: bool = False
    # Executed in order.
    strategies: List[Literal["multi_query", "hyde"]] = ["multi_query"]
    multi_query_count: int = 3
    hyde_count: int = 1
    # How long one call to the chat model may take: one for all the phrasings, and
    # one for each HyDE answer. What is late is left out, and the search goes on.
    timeout_s: float = 10.0
    # Cap on the user query length sent to the expansion LLM (prompt-injection
    # mitigation — adversarial queries can't grow expansion prompts unbounded).
    max_query_length: int = 500
    # Cap on individual expanded variant / HyDE doc length.
    max_variant_length: int = 1500
    # A model on the Ollama server that does only this. ``None``: the chat model in use.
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
    # Read each file in a process of its own, which is stopped when it takes too long or too much
    # memory, so that one bad file cannot stop the server (see src/loaders/apart.py). Where no process
    # can be started, the server reads files itself, within the same time as far as it can.
    read_apart: bool = True
    # The most one file may take before it is given up on: seconds, and megabytes of memory.
    read_seconds: float = Field(default=300.0, gt=0, le=24 * 60 * 60)
    read_memory_mb: int = Field(default=2048, ge=64)
    # Upper bound on the whole corpus. None = unlimited.
    max_chunks: Optional[int] = None
    # Upper bound on one account's private documents, so that a single person
    # cannot fill a small shared server. The admin is exempt. None = a third of
    # max_chunks, or unlimited where that is not set either.
    max_chunks_per_user: Optional[int] = None
    # The most texts one request may add with POST /ingest/text. Each can be of one
    # word, so its size says little of how many documents it makes. The web form sends
    # one for each paragraph when it is asked to split a text.
    max_documents_per_request: int = Field(default=500, ge=1)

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
    """Relational DB for the accounts and what is kept with them: statistics,
    conversations, sessions, limits and how the site is used. A file sent in parts waits here until the
    last one is in. With ``storage`` at "database" it also holds the documents,
    the settings and the API keys.

    ``url`` is a SQLAlchemy URL. Defaults to a local SQLite file so the app
    works with zero setup; production sets ``DATABASE_URL`` (Render/Heroku
    style, ``postgres://…``) which the engine normalizes to ``postgresql+psycopg2``.
    """

    url: str = "sqlite:///./var/app.db"
    echo: bool = False
    # A Postgres schema that holds every table instead of ``public``, so a Vercel
    # preview build sharing the live site's database never touches its data.
    schema_name: Optional[str] = None
    # Hosted mode: encrypt the text, metadata and vector of each stored passage
    # with a key derived from RAG_SECRET_KEY (see src/sealing.py).
    encrypt_passages: bool = False

    @field_validator("schema_name")
    @classmethod
    def _plain_schema_name(cls, v):
        # Checked strictly, because the name also goes into hand-written SQL.
        if v is not None and (
            not re.fullmatch(r"[a-z][a-z0-9_]{0,39}", v) or v in ("public", "information_schema") or v.startswith("pg_")
        ):
            raise ValueError(
                "RAG_DATABASE__SCHEMA_NAME must be at most 40 lower-case letters, digits and underscores, "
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
    # Where an answer to these mails goes. None or blank: to the address they come from.
    smtp_reply_to: Optional[str] = None
    reset_token_expiry_minutes: int = 60
    # Where a host stops a server's work once its response has gone (serverless),
    # the reset mail has to be sent before answering. Every reset request then
    # takes exactly the floor, known address or not, so how long it took does
    # not say whether there was a mail to send. The mail server has that long,
    # less a margin, to take the mail; one slower than that is given up on. How
    # the site is used is then counted before answering too (``count_later`` in
    # src/api/dependencies.py).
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
                raise ValueError(f"RAG_AUTH__ADMIN_EMAILS: entry {n} is not an email address.") from None
        return ",".join(addresses)

    @model_validator(mode="after")
    def _require_private_jwt_secret(self):
        """A guessable signing key lets anyone mint a token for any account."""
        known = {type(self).model_fields["jwt_secret"].default, "replace-with-a-long-random-string"}
        if self.required and (self.jwt_secret in known or len(self.jwt_secret) < 32):
            raise ValueError(
                "RAG_AUTH__REQUIRED=true needs a private RAG_AUTH__JWT_SECRET of at least 32 characters. "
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
    ``RAG_LIMITS__QUESTIONS=[20,60]`` for 20 a minute; ``[0,60]`` switches it off.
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
    # How many reset mails the whole server sends in a day. Over it none goes out, and
    # only the log says so: the answer is the same as ever, or it would tell who has an account.
    reset_mails_per_day: Limit = Limit(200, 24 * 60 * 60)
    # How many welcome mails, one to each new account with a confirmed address, the whole server sends in a day. Over it
    # none goes out and only the log says so.
    welcome_mails_per_day: Limit = Limit(200, 24 * 60 * 60)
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
    # The passages of a file, and the vectors of passages. A page of 1,000 vectors takes
    # 2.4 MB: at 240 a minute, the 10 GB a month of Vercel's free plan would last 18 minutes.
    readings: Limit = Limit(240, 60)
    readings_per_day: Limit = Limit(1000, 24 * 60 * 60)
    adding: Limit = Limit(30, 10 * 60)  # adding text or files, starting or finishing an upload, deleting all of one's files
    upload_parts: Limit = Limit(400, 10 * 60)
    conversations: Limit = Limit(60, 60)  # bringing a browser's conversations up to date, or deleting them
    # Bringing them up to date alone: an answer holds up to 3 MB of them. Deleting them is never over for the day.
    conversations_per_day: Limit = Limit(1000, 24 * 60 * 60)
    # Trying how a text would be cut: two a second for a whole minute, as a slider
    # moves. The longest text takes a quarter of a second of processor time, so a day
    # of them costs about what a day of the longest searches does.
    previews: Limit = Limit(120, 60)
    previews_per_day: Limit = Limit(1000, 24 * 60 * 60)
    # What the pages tell of how they are used: things done, not requests. Per account,
    # the admin's too, so that nobody fills the database. What is over a limit is not
    # counted, and nobody is told.
    usage: Limit = Limit(300, 60)
    usage_per_day: Limit = Limit(5000, 24 * 60 * 60)
    # The same of people who are not signed in: for each caller and block, so that one
    # cannot make up the numbers, and for all together. Counted in the memory of each
    # running server and nowhere else: no page they open may wake the database.
    usage_by_visitors_per_caller: Limit = Limit(60, 15 * 60)
    usage_by_visitors_per_block: Limit = Limit(180, 15 * 60)
    usage_by_visitors: Limit = Limit(600, 60)
    # What a page tells of an error that broke it, signed in or not (src/failures.py): for each caller and block, and for
    # all together. In the memory of each running server too. Nobody is told that it was too much.
    page_errors_per_caller: Limit = Limit(10, 15 * 60)
    page_errors_per_block: Limit = Limit(30, 15 * 60)
    page_errors: Limit = Limit(60, 15 * 60)
    # Pipelines of one's own (section ``pipelines`` below): saving pipelines and test sets, and the slices of work
    # that making passages and measuring are done in. The admin is exempt.
    saving: Limit = Limit(60, 60)
    making: Limit = Limit(240, 60 * 60)
    measuring: Limit = Limit(240, 60 * 60)
    # Per account, the admin included: each try is a guess at the current password.
    # Trying to delete the account counts here too.
    password_change: Limit = Limit(10, 15 * 60)
    # New findings by mail (src/newsletter). Asking for them: per address typed, caller and block, and the confirming
    # mails that the whole server sends in a day. Then pressing the links in those mails, to confirm and to stop.
    newsletter_ask_per_address: Limit = Limit(3, 24 * 60 * 60)
    newsletter_ask_per_caller: Limit = Limit(10, 60 * 60)
    newsletter_ask_per_block: Limit = Limit(30, 60 * 60)
    newsletter_confirm_mails_per_day: Limit = Limit(30, 24 * 60 * 60)
    newsletter_act_per_caller: Limit = Limit(30, 60 * 60)
    newsletter_act_per_block: Limit = Limit(90, 60 * 60)
    # Notices from the mail service (src/newsletter/events.py), counted before their signature is looked at. A service
    # sends one for each mail that fails, and again for one that was not taken.
    newsletter_events_per_caller: Limit = Limit(600, 60 * 60)
    newsletter_events_per_block: Limit = Limit(1800, 60 * 60)
    # Tests of a finding's mail to another address than the admin's own, for the whole server: so that a stolen session
    # of the admin cannot use the site to write to strangers at will. Tests to the admin's own address are not held by it.
    newsletter_test_elsewhere_per_day: Limit = Limit(10, 24 * 60 * 60)

    @model_validator(mode="after")
    def _check_rules(self):
        for name, rule in self:
            if isinstance(rule, Limit) and (rule.times < 0 or rule.seconds < 1):
                raise ValueError(f"RAG_LIMITS__{name.upper()} needs 0 times or more, in at least 1 second.")
        return self


class UsageSettings(BaseModel):
    """Counting how the site is used (see src/usage.py), in the accounts database."""

    # False: nothing is counted, for anyone. What was counted before stays until it is a year old.
    counted: bool = True


class AlertsSettings(BaseModel):
    """Telling whoever runs the site by mail that something failed on it (src/failures.py). What fails is kept for the
    admin's Dashboard on every server, whatever is set here."""

    # Who gets the mail. None or blank: nobody. It goes out through the mail server of the accounts (``auth.smtp_*``).
    to: Optional[str] = None
    # At most so many in a day (UTC) from the whole site: the mail server has a limit of its own, and the codes and links
    # that people wait for come first. 0: none.
    mails_per_day: int = Field(default=5, ge=0)

    @field_validator("to")
    @classmethod
    def _one_address(cls, value: Optional[str]) -> Optional[str]:
        """A typo stops the server from starting, and does not leave its owner waiting for a mail that never comes."""
        from src.auth.service import normalize_email  # the service reads these settings

        if not (value or "").strip():
            return None
        try:
            return normalize_email(value or "")
        except ValueError:
            raise ValueError("RAG_ALERTS__TO is not an email address.") from None


class MailSettings(BaseModel):
    """What the mails say of who sends them (src/mailing). Both empty: a name and a place are the owner's to give."""

    # The name the welcome mail and a newsletter issue are signed with. Empty: no signature, and the welcome begins
    # "This is the RAG Observatory, a place to …".
    signed_by: str = ""
    # The country in the footer's "The RAG Observatory, run from …". Empty: ", run from …" is left out.
    run_from: str = ""


#: What a signing secret of the mail service may begin with, as the service shows it.
_MARKED = "whsec_"


def signing_key(shown: str) -> bytes:
    """The key of a signing secret as a mail service shows it (src/newsletter/events.py): base64 of 24 to 64 bytes, with
    or without ``whsec_`` in front. ValueError where it is none."""
    key = base64.b64decode(shown.removeprefix(_MARKED), validate=True)
    if not 24 <= len(key) <= 64:
        raise ValueError("Not 24 to 64 bytes.")
    return key


class NewsletterSettings(BaseModel):
    """New findings by mail (src/newsletter). It is there only where this is on and a mail server is set (``auth.smtp_host``):
    else no route of it answers, the site shows no form, and nothing of it is written. Two routes are there without that:
    the one that stops the mails, and the one for the mail service's notices, where ``events_secret`` is set."""

    enabled: bool = False
    # Issue mails, those to try one included, that the whole server sends in a day (UTC). What the mail service allows
    # is shared with the codes and links that people wait for. 0: none.
    mails_a_day: int = Field(default=50, ge=0)
    # Issue mails that one request sends at most.
    batch: int = Field(default=10, ge=1)
    # The place named under each issue ("City, State 000000, Country"), which some mail services ask for. Blank: left out.
    sent_from: str = ""
    # The name of a header by which a mail service refuses a second copy of the same mail. Blank: not sent.
    idempotency_header: str = ""
    # Who these mails come from, as "Name <findings@your-mail-domain>": an address the mail server may send for. A finding
    # is not to arrive from the address of the codes and links. Blank: the sender of all other mail (auth.smtp_from).
    sender: str = ""
    # How long the record of a sign-up that was stopped is kept.
    proof_days: int = Field(default=1095, ge=1)
    # After how many days a sign-up that was never confirmed is deleted.
    unconfirmed_days: int = Field(default=7, ge=1)
    # The secret with which the mail service signs its notices that a mail bounced or was marked as spam, as it shows it.
    # Blank: the address for those notices is not there.
    events_secret: Optional[str] = None
    # What the names of the three headers of such a notice begin with, before -id, -timestamp and -signature: "webhook" in
    # the published scheme; a service may use its own.
    events_headers: str = "webhook"

    @field_validator("events_secret")
    @classmethod
    def _a_signing_secret(cls, value: Optional[str]) -> Optional[str]:
        """Checked at start: with a secret that is none, no notice could ever be proven. The value is never quoted."""
        value = (value or "").strip()
        if not value:
            return None
        try:
            signing_key(value)
        except ValueError:
            raise ValueError(
                "RAG_NEWSLETTER__EVENTS_SECRET is not a signing secret: write it as the mail service shows it, "
                "base64 of 24 to 64 bytes, with or without whsec_ in front."
            ) from None
        return value

    @field_validator("events_headers")
    @classmethod
    def _start_of_a_header(cls, value: str) -> str:
        value = value.strip()
        if not re.fullmatch(r"[A-Za-z0-9-]{1,40}", value):
            raise ValueError(
                "RAG_NEWSLETTER__EVENTS_HEADERS is not the start of a header's name: 1 to 40 letters, digits and -."
            )
        return value

    @field_validator("idempotency_header")
    @classmethod
    def _name_of_a_header(cls, value: str) -> str:
        """A typo stops the server from starting, and not every mail from going out."""
        value = value.strip()
        if value and not re.fullmatch(r"[!-9;-~]+", value):  # printable, no space and no colon
            raise ValueError("RAG_NEWSLETTER__IDEMPOTENCY_HEADER is not a name of a header.")
        return value

    @field_validator("sender")
    @classmethod
    def _an_address(cls, value: str) -> str:
        """As above: a typo stops the server from starting. One line, with an address in it."""
        value = value.strip()
        address = parseaddr(value)[1]
        if value and (not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+", address) or "\n" in value or "\r" in value):
            raise ValueError("RAG_NEWSLETTER__SENDER is not a sender: write it as Name <address>.")
        return value


class PipelinesSettings(BaseModel):
    """Pipelines of one's own, and measuring them (src/pipelines, src/evaluation).

    ``None`` is no limit, which is right for a server of one's own. The hosted site sets all of them in
    src/api/hosted.py: its processor time and its database are small, and shared.
    """

    # False: no route of it answers, no page shows it, and nothing of it is read or written.
    enabled: bool = False
    # What one account may have.
    per_account: Optional[int] = Field(default=None, ge=1)
    sets_per_account: Optional[int] = Field(default=None, ge=1)  # sets of passages, for pipelines that cut in their own way
    passages_per_set: Optional[int] = Field(default=None, ge=1)
    # How many passages are made in a day (UTC): for one account, and for everyone together, the admin included.
    passages_per_account_per_day: Optional[int] = Field(default=None, ge=1)
    passages_per_day: Optional[int] = Field(default=None, ge=1)
    # A set that was not searched for so many days goes. It can be made again.
    unused_days: Optional[int] = Field(default=None, ge=1)
    # Making a set, and measuring, are done in slices, each of them one request: at most so long, and so many passages.
    slice_seconds: float = Field(default=15.0, gt=0)
    slice_passages: int = Field(default=64, ge=1)
    # How much the sets that a running server keeps at hand take together; the least used go first.
    memory_mb: int = Field(default=64, ge=1)
    # How many models a running server keeps in memory beside those of the library. A pipeline can need two: one for its
    # vectors, and one that reads the best passages again (src/pipelines/extra_models.py).
    extra_models: int = Field(default=2, ge=1)
    # The most one question may take, however many steps its pipeline has: calls to the chat model, and seconds.
    most_calls: int = Field(default=6, ge=1)
    most_seconds: float = Field(default=60.0, gt=0)
    # Measuring: what one account may keep. Of the runs the oldest goes when there is one too many.
    test_sets_per_account: int = Field(default=10, ge=1)
    questions_per_test_set: int = Field(default=200, ge=1)
    runs_per_account: int = Field(default=30, ge=1)


class ChatBudgetSettings(BaseModel):
    """How the calls to the chat model are shared out, where its provider allows only so many (src/chat_desk.py).

    In use where ``pipelines.enabled`` is on and ``calls_per_day`` is set. The provider says with every reply how many it
    really allows; these numbers count until it has.
    """

    calls_per_day: Optional[int] = Field(default=None, ge=1)
    tokens_per_day: Optional[int] = Field(default=None, ge=1)
    calls_per_minute: Optional[int] = Field(default=None, ge=1)
    tokens_per_minute: Optional[int] = Field(default=None, ge=1)
    # So many of a hundred calls are kept for questions, which may use the others too. Measuring and suggesting may use only the others.
    share_for_questions: int = Field(default=60, ge=0, le=100)
    # What one account may use of each share in a day.
    questions_per_account_per_day: Optional[int] = Field(default=None, ge=1)
    measuring_per_account_per_day: Optional[int] = Field(default=None, ge=1)
    # How long a question waits for its turn. Everything else is told at once when to come back.
    wait_seconds: float = Field(default=20.0, ge=0)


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
        env_prefix=PREFIX,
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
    usage: UsageSettings = Field(default_factory=UsageSettings)
    alerts: AlertsSettings = Field(default_factory=AlertsSettings)
    mail: MailSettings = Field(default_factory=MailSettings)
    newsletter: NewsletterSettings = Field(default_factory=NewsletterSettings)
    pipelines: PipelinesSettings = Field(default_factory=PipelinesSettings)
    chat_budget: ChatBudgetSettings = Field(default_factory=ChatBudgetSettings)

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: Type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> Tuple[PydanticBaseSettingsSource, ...]:
        """An old name counts where the new one is given neither in the environment
        nor in ``.env``.

        By name first, not by place: uvicorn takes ``.env`` into the environment as it
        starts, and the settings have to be the same before and after that.
        """
        env, dotenv = cast(EnvSettingsSource, env_settings), cast(DotEnvSettingsSource, dotenv_settings)
        env.env_vars, dotenv.env_vars = _ours(env), _ours(dotenv)
        return (
            init_settings,
            env,
            dotenv,
            EnvSettingsSource(settings_cls, env_prefix=OLD_PREFIX),
            DotEnvSettingsSource(settings_cls, env_file=dotenv.env_file, env_prefix=OLD_PREFIX),
            file_secret_settings,
        )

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

    @property
    def reranker_model(self) -> str:
        """The model that reads the best passages a second time: the onnx engine
        has the one it ships with, whatever ``reranker.model_name`` says."""
        return ENGLISH_RERANKER_MODEL if self.embedder.engine == "onnx" else self.reranker.model_name


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return the cached ``Settings`` singleton."""
    return Settings()


def reset_settings_cache() -> None:
    """Clear the cached singleton — primarily for tests that mutate env."""
    get_settings.cache_clear()


_SECTIONS: Dict[str, Type[BaseModel]] = {
    name: field.annotation
    for name, field in Settings.model_fields.items()
    if isinstance(field.annotation, type) and issubclass(field.annotation, BaseModel)
}


def _ours(source: EnvSettingsSource) -> Dict[str, Optional[str]]:
    """What ``source`` holds, without the likes of ``RAG_LLM=gpt-4o``. Other programs
    have names that begin with ``RAG_`` too, and this one is that of a whole section
    here, which takes a JSON object. Anything else must not stop the server."""
    sections = {f"{PREFIX}{name}".lower() for name in _SECTIONS}
    return {
        name: value for name, value in source.env_vars.items()
        if name not in sections or (value or "").lstrip().startswith("{")
    }


def secret_key() -> Optional[str]:
    """``RAG_SECRET_KEY``, which provider keys, passages and conversations are
    encrypted with, or ``None`` where there is none. It is taken from the
    environment alone, so it is no field of ``Settings``."""
    return os.environ.get(f"{PREFIX}SECRET_KEY") or os.environ.get(f"{OLD_PREFIX}SECRET_KEY") or None


def llm_key() -> Optional[str]:
    """``RAG_LLM_KEY``, the API key of the provider that ``RAG_LLM__PROVIDER`` names, or
    ``None`` where there is none. As ``secret_key`` it is taken from the environment alone
    and is no field of ``Settings``, so nothing that shows the settings can show it."""
    return os.environ.get("RAG_LLM_KEY", "").strip() or None


def given_in(name: str) -> Optional[str]:
    """Where ``name``, which is read from the environment and no field of ``Settings``, is set:
    "the environment" or ".env", which goes into it at the start. ``None`` where it is not."""
    value = os.environ.get(name)
    if not value:
        return None
    env_file = PROJECT_ROOT / ".env"
    return ".env" if env_file.is_file() and dotenv_values(env_file).get(name) == value else "the environment"


def set_default(name: str, value: str) -> None:
    """Give a setting a value in the environment, unless it has one there. One under
    its old name counts too: a default written beside it would win over it."""
    if OLD_PREFIX + name.removeprefix(PREFIX) not in os.environ:
        os.environ.setdefault(name, value)


def old_names_in_use() -> List[str]:
    """The old names that settings still come from. Not what they are set to: there
    are secrets among them."""
    settings = {*Settings.model_fields, *(f"{name}__{field}" for name, model in _SECTIONS.items() for field in model.model_fields)}
    given = {name for source in (EnvSettingsSource(Settings), DotEnvSettingsSource(Settings)) for name in _ours(source)}
    names = [name for name in settings if f"{OLD_PREFIX}{name}".lower() in given and f"{PREFIX}{name}".lower() not in given]
    if secret_key() != (os.environ.get(f"{PREFIX}SECRET_KEY") or None):
        names.append("SECRET_KEY")
    return sorted(f"{OLD_PREFIX}{name}".upper() for name in names)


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
