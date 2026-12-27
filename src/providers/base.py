"""
Model-provider abstraction: one interface over local and hosted chat models.

* API keys never live on a config object. They are injected at construction from
  the backend ``SecretStore`` and kept in a private attribute.
* Failures raise typed :class:`ProviderError` subclasses, which callers turn
  into structured API errors or SSE ``error`` events.
"""

from __future__ import annotations

import abc
import re
import time
from dataclasses import asdict, dataclass, field
from enum import Enum
from typing import Any, Dict, Iterable, Iterator, List, Optional

from src.prompting import Turns

# --------------------------------------------------------------------------- #
# Errors
# --------------------------------------------------------------------------- #


class ProviderError(Exception):
    """Base class for all provider-layer failures.

    ``retriable`` lets callers decide whether a transient retry is sensible
    (timeouts, 5xx) versus a permanent misconfiguration (bad key, unknown
    model). ``provider`` carries the canonical provider name for logs/metrics.

    Whoever asked a question reads ``message``, so it names no address of the server's and says
    nothing of the account its key is on. What it leaves out is in ``detail``, for the admin.
    """

    def __init__(self, message: str, *, provider: Optional[str] = None, retriable: bool = False):
        super().__init__(message)
        self.message = message
        self.provider = provider
        self.retriable = retriable
        # Set when the failure was an HTTP response, so a caller can read what
        # the provider objected to.
        self.status_code: Optional[int] = None
        self.body: str = ""
        self.detail: Optional[str] = None

    @property
    def for_admin(self) -> str:
        return self.detail or self.message


class ProviderUnavailableError(ProviderError):
    """Provider endpoint is unreachable or the local runtime isn't running."""

    def __init__(self, message: str, *, provider: Optional[str] = None):
        super().__init__(message, provider=provider, retriable=True)


class UsedUpError(ProviderUnavailableError):
    """What the account of the server's key may spend is used up. No minute of waiting changes that: the limit is raised, or
    credit added, at the provider, or the month ends. ``until``: when it says that it answers again, in Unix time."""

    def __init__(self, message: str, *, provider: Optional[str] = None, until: Optional[float] = None):
        super().__init__(message, provider=provider)
        self.until = until


class ProviderAuthError(ProviderError):
    """Authentication failed — missing/invalid API key. Not retriable."""

    def __init__(self, message: str, *, provider: Optional[str] = None):
        super().__init__(message, provider=provider, retriable=False)


class ModelNotFoundError(ProviderError):
    """The requested model id is not available from this provider."""

    def __init__(self, message: str, *, provider: Optional[str] = None):
        super().__init__(message, provider=provider, retriable=False)


class NoAnswerError(ProviderError):
    """The model stopped without writing an answer: it declined, ran out of
    room, or wrote nothing. Its message says which, in words for a person, and
    ``declined`` whether a safety check stopped it."""

    def __init__(self, message: str, *, provider: Optional[str] = None, declined: bool = False):
        super().__init__(message, provider=provider)
        self.declined = declined


class UnknownProviderError(ProviderError):
    """The named provider is not registered. Maps to 404 at the API layer."""

    def __init__(self, message: str, *, provider: Optional[str] = None):
        super().__init__(message, provider=provider, retriable=False)


@dataclass(frozen=True)
class Trouble:
    """Why a provider could not answer when it was last asked, as far as that says anything of the
    next question too: its key was refused, say, and not that one question was too long for it.

    The admin reads both sentences. Neither names an address or quotes what was sent.
    """

    what: str
    way_out: str
    #: When this is no longer taken for how things are, by ``time.monotonic``. None: not before it
    #: answers, or another key or model takes its place.
    until: Optional[float] = None
    #: Whether it is put right at the provider, and not where this server's key and model are set.
    at_the_provider: bool = False


#: What whoever asked can do where all of it is too long for the model.
SHORTER = "Try fewer passages, a shorter question or a new conversation."

# Where something is on the server or in its network: a web address, an IP address, a folder.
_ADDRESS = re.compile(r"\bhttps?://[^\s\"'<>)`]+|(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?![\w.])")
_FOLDER = re.compile(r"(?<![\w.:/])/(?:[^/\s:\"']+/)+|\b[A-Za-z]:\\(?:[^\\\s:\"']+\\)+")


def without_places(text: str) -> str:
    """``text`` as whoever asked may read it: a program on this server, or in its network, says where things are in its errors."""
    return _FOLDER.sub("", _ADDRESS.sub("[address]", text))


# --------------------------------------------------------------------------- #
# Answers
# --------------------------------------------------------------------------- #


class CutShort(str):
    """Words of an answer that stops early because the model ran out of room.

    A whole answer is one itself. A stream ends with an empty one, so joining
    its pieces gives the words as ever.
    """


class Unanswered(str):
    """The sentence that stands in the answer box in place of an answer, and
    the ``error`` it speaks of."""

    error: Exception

    def __new__(cls, sentence: str, error: Exception) -> "Unanswered":
        self = super().__new__(cls, sentence)
        self.error = error
        return self


def join_answer(pieces: Iterable[str]) -> str:
    """The words of a streamed answer, still marked when it was cut short."""
    kept = list(pieces)
    text = "".join(kept).strip()
    return CutShort(text) if kept and isinstance(kept[-1], CutShort) else text


@dataclass
class ChatNote:
    """What a chat model was sent and what its provider said about the answer,
    for a person who asked to see it.

    A caller passes one to ``generate`` or ``stream_generate`` and reads it
    afterwards. It is filled from the body of the request and of the reply,
    never from a header or a URL, so the API key has no way into it.
    """

    #: Every message as it was sent, in order. Empty when nothing was sent.
    messages: List[Dict[str, str]] = field(default_factory=list)
    #: What else the request held, by the provider's own names.
    settings: Dict[str, Any] = field(default_factory=dict)
    #: The model that wrote the answer, if the provider says.
    model: Optional[str] = None
    #: Why it stopped, in the provider's own word.
    stop_reason: Optional[str] = None
    #: Tokens the provider counted: ``prompt`` read, ``answer`` written with any
    #: thinking, and ``thinking`` for that part alone. Holds only what it reports.
    tokens: Dict[str, int] = field(default_factory=dict)
    #: Why there is no answer, where a sentence was given in place of one.
    error: Optional[Exception] = None


def noting(note: Optional[ChatNote]) -> Dict[str, Any]:
    """``note`` as an argument of a chat call, and no argument without one: a
    call that nobody asked to see is made exactly as if notes did not exist."""
    return {} if note is None else {"note": note}


# --------------------------------------------------------------------------- #
# Enums
# --------------------------------------------------------------------------- #


class ModelKind(str, Enum):
    """What a model is for. ``str`` mixin → serializes as a plain string."""

    CHAT = "chat"
    EMBEDDING = "embedding"
class ProviderLocation(str, Enum):
    OFFLINE = "offline"  # runs locally (Ollama) — no API key, full privacy
    ONLINE = "online"    # remote API — requires a key, leaves the machine


# --------------------------------------------------------------------------- #
# Metadata value objects (frozen → immutable, hashable, safe to share)
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class ProviderModel:
    """Metadata describing a single model offered by a provider.

    This is the *only* model shape the frontend sees. Offline-only fields
    (size/quantization/RAM) and online-only fields (pricing) are both optional
    so one schema serves every provider.
    """

    id: str
    kind: ModelKind = ModelKind.CHAT
    label: Optional[str] = None
    context_window: Optional[int] = None
    supports_streaming: bool = True
    supports_tools: bool = False
    multilingual: bool = False

    # Offline (Ollama) metadata
    installed: Optional[bool] = None
    size_bytes: Optional[int] = None
    parameter_size: Optional[str] = None     # e.g. "1.1B", "7B"
    quantization: Optional[str] = None        # e.g. "Q4_0"
    ram_estimate_bytes: Optional[int] = None  # rough working-set estimate

    # Online metadata (optional, advisory only — never used for routing)
    pricing: Optional[Dict[str, Any]] = None
    description: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        d["kind"] = self.kind.value
        return d


@dataclass(frozen=True)
class ProviderCapabilities:
    """What a provider, as a whole, can do. Drives which UI controls appear."""

    name: str            # canonical id: "ollama", "openai", ...
    label: str           # human label: "Ollama (local)", "OpenAI", ...
    location: ProviderLocation
    requires_api_key: bool
    supports_chat: bool = True
    supports_streaming: bool = True
    supports_model_listing: bool = True
    supports_install: bool = False       # only Ollama can pull/delete models
    supports_embeddings: bool = False
    base_url_configurable: bool = False
    default_base_url: Optional[str] = None
    docs_url: Optional[str] = None
    notes: str = ""

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        d["location"] = self.location.value
        return d


@dataclass(frozen=True)
class ConnectionStatus:
    """Result of :meth:`ModelProvider.validate_connection`."""

    ok: bool
    provider: str
    message: str = ""
    models_available: Optional[int] = None
    latency_ms: Optional[float] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


# --------------------------------------------------------------------------- #
# Config objects (mutable — runtime config mutates these; api_key never here)
# --------------------------------------------------------------------------- #


class _DictConfig:
    """Dict round-trip for config dataclasses; unknown keys are ignored."""

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)  # type: ignore[call-overload]

    @classmethod
    def from_dict(cls, data: Dict[str, Any]):
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})  # type: ignore[attr-defined]


@dataclass
class ChatModelConfig(_DictConfig):
    """Selection of a chat model, and how it is reached.

    Note the deliberate absence of any ``api_key`` field: keys live only in
    the backend ``SecretStore`` and are injected into the provider instance.
    """

    provider: str = "ollama"
    model: str = "tinyllama"
    base_url: Optional[str] = None        # None → provider default
    request_timeout_s: int = 120

@dataclass
class RerankerModelConfig(_DictConfig):
    """Selection of a reranker model."""

    model: str = "cross-encoder/ms-marco-MiniLM-L-6-v2"
    device: Optional[str] = None

# --------------------------------------------------------------------------- #
# Provider base class
# --------------------------------------------------------------------------- #


class ModelProvider(abc.ABC):
    """Abstract base for chat-capable model providers.

    Concrete providers implement connection validation, model listing, and the
    two generation methods. Offline providers additionally implement install /
    delete (guarded by ``capabilities.supports_install``).
    """

    capabilities: ProviderCapabilities  # set as a class attribute by subclasses
    #: What becomes of two things that a caller asks for. Whether a request says how much room there is for chance (a
    #: temperature): False where the provider's current models refuse one, so that none is sent.
    SENDS_TEMPERATURE: bool = True
    #: And the least room for a reply that is ever asked for, in tokens, whatever the caller says. 0: just what they say.
    MIN_OUTPUT_TOKENS: int = 0
    # Why the models last listed are not what the provider itself says it has, in
    # words for the admin; None when they are.
    list_problem: Optional[str] = None
    # Whether not even a part of its key may be shown. The admin sees the last four characters of
    # a key they saved themselves; one from the server's environment is not theirs to see.
    hides_all_of_its_key: bool = False

    def __init__(self, config: ChatModelConfig, *, api_key: Optional[str] = None):
        self.config = config
        # Private + name-mangled so it never lands in __dict__ dumps that get
        # logged or serialized. Redaction helpers are the only readers.
        self.__api_key = api_key
        self._trouble: Optional[Trouble] = None

    # -- how it stands ------------------------------------------------------- #

    @property
    def lacks_key(self) -> bool:
        """Whether nothing can be asked of it: it takes an API key, and has none."""
        return self.capabilities.requires_api_key and not self.__api_key

    @property
    def trouble(self) -> Optional[Trouble]:
        """What stands in the way of an answer, as far as is known from the last one: nothing is asked to find out."""
        trouble = self._trouble
        return None if trouble is None or (trouble.until is not None and time.monotonic() > trouble.until) else trouble

    # -- identity ------------------------------------------------------------ #

    @property
    def name(self) -> str:
        return self.capabilities.name

    @property
    def model(self) -> str:
        return self.config.model

    @property
    def _api_key(self) -> Optional[str]:
        """Subclass-internal accessor for the injected secret."""
        return self.__api_key

    def _require_api_key(self) -> str:
        if not self.__api_key:
            raise ProviderAuthError(
                f"{self.capabilities.label} requires an API key but none is configured.",
                provider=self.name,
            )
        return self.__api_key

    # -- abstract surface ---------------------------------------------------- #

    @abc.abstractmethod
    def validate_connection(self) -> ConnectionStatus:
        """Cheap reachability/auth probe. Never raises — returns a status."""

    @abc.abstractmethod
    def list_models(self) -> List[ProviderModel]:
        """Return models this provider can serve right now."""

    @abc.abstractmethod
    def generate(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
        *,
        history: Turns = (),
        note: Optional[ChatNote] = None,
    ) -> str:
        """Generate a complete answer string, a ``CutShort`` one if it stops early,
        or an ``Unanswered`` one if there is none.
        What is sent is what :func:`src.prompting.messages` makes of ``prompt``, the
        passages in ``context`` and ``history``, the earlier turns of a conversation.
        ``note``, when given, is filled with what was sent and how it ended."""

    @abc.abstractmethod
    def stream_generate(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
        *,
        history: Turns = (),
        note: Optional[ChatNote] = None,
    ) -> Iterator[str]:
        """Yield answer tokens as they arrive, and an empty ``CutShort`` at the
        end if the model ran out of room. Raises ``ProviderError`` on failure.

        With a ``note`` the first piece is empty: it comes once the request has
        been taken, so what was sent can be shown while the model thinks."""

    def complete(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
        *,
        history: Turns = (),
    ) -> str:
        """The model's answer, for code that uses the text rather than shows it.

        :meth:`generate` turns every failure into a sentence for the answer box,
        and such a sentence must never be taken for an answer. This raises
        ``ProviderError`` on any failure instead, and ``NoAnswerError`` when the
        model wrote nothing.
        """
        text = join_answer(self.stream_generate(prompt, context, max_tokens, temperature, history=history))
        if not text:
            raise NoAnswerError(f"{self.capabilities.label} returned an empty answer.", provider=self.name)
        return text

    # -- optional offline operations (default: unsupported) ------------------ #

    def list_catalog(self) -> List[ProviderModel]:
        """Downloadable/free models not necessarily installed. Offline only."""
        return []

    def install_model(self, name: str) -> Iterator[Dict[str, Any]]:
        """Yield progress dicts while installing a model. Offline only."""
        raise ProviderError(
            f"{self.capabilities.label} does not support model installation.",
            provider=self.name,
        )

    def delete_model(self, name: str) -> None:
        """Delete an installed model. Offline only."""
        raise ProviderError(
            f"{self.capabilities.label} does not support model deletion.",
            provider=self.name,
        )
