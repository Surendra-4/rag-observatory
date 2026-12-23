"""
Model-provider abstraction: one interface over local and hosted chat models.

* API keys never live on a config object. They are injected at construction from
  the backend ``SecretStore`` and kept in a private attribute.
* Failures raise typed :class:`ProviderError` subclasses, which callers turn
  into structured API errors or SSE ``error`` events.
"""

from __future__ import annotations

import abc
from dataclasses import asdict, dataclass
from enum import Enum
from typing import Any, Dict, Iterable, Iterator, List, Optional

# --------------------------------------------------------------------------- #
# Errors
# --------------------------------------------------------------------------- #


class ProviderError(Exception):
    """Base class for all provider-layer failures.

    ``retriable`` lets callers decide whether a transient retry is sensible
    (timeouts, 5xx) versus a permanent misconfiguration (bad key, unknown
    model). ``provider`` carries the canonical provider name for logs/metrics.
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


class ProviderUnavailableError(ProviderError):
    """Provider endpoint is unreachable or the local runtime isn't running."""

    def __init__(self, message: str, *, provider: Optional[str] = None):
        super().__init__(message, provider=provider, retriable=True)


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
    room, or wrote nothing. Its message says which, in words for a person."""


class UnknownProviderError(ProviderError):
    """The named provider is not registered. Maps to 404 at the API layer."""

    def __init__(self, message: str, *, provider: Optional[str] = None):
        super().__init__(message, provider=provider, retriable=False)


# --------------------------------------------------------------------------- #
# Answers
# --------------------------------------------------------------------------- #


class CutShort(str):
    """Words of an answer that stops early because the model ran out of room.

    A whole answer is one itself. A stream ends with an empty one, so joining
    its pieces gives the words as ever.
    """


def join_answer(pieces: Iterable[str]) -> str:
    """The words of a streamed answer, still marked when it was cut short."""
    kept = list(pieces)
    text = "".join(kept).strip()
    return CutShort(text) if kept and isinstance(kept[-1], CutShort) else text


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
    """Selection of a chat model + decoding params.

    Note the deliberate absence of any ``api_key`` field: keys live only in
    the backend ``SecretStore`` and are injected into the provider instance.
    """

    provider: str = "ollama"
    model: str = "tinyllama"
    base_url: Optional[str] = None        # None → provider default
    max_tokens: int = 512
    temperature: float = 0.7
    request_timeout_s: int = 120

@dataclass
class RerankerModelConfig(_DictConfig):
    """Selection of a reranker model. Disabled by default (English baseline)."""

    provider: str = "cross_encoder"
    model: str = "cross-encoder/ms-marco-MiniLM-L-6-v2"
    enabled: bool = False
    top_n: int = 3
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

    def __init__(self, config: ChatModelConfig, *, api_key: Optional[str] = None):
        self.config = config
        # Private + name-mangled so it never lands in __dict__ dumps that get
        # logged or serialized. Redaction helpers are the only readers.
        self.__api_key = api_key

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
    ) -> str:
        """Generate a complete answer string, a ``CutShort`` one if it stops early."""

    @abc.abstractmethod
    def stream_generate(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
    ) -> Iterator[str]:
        """Yield answer tokens as they arrive, and an empty ``CutShort`` at the
        end if the model ran out of room. Raises ``ProviderError`` on failure."""

    def complete(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
    ) -> str:
        """The model's answer, for code that uses the text rather than shows it.

        :meth:`generate` turns every failure into a sentence for the answer box,
        and such a sentence must never be taken for an answer. This raises
        ``ProviderError`` on any failure instead, and ``NoAnswerError`` when the
        model wrote nothing.
        """
        text = join_answer(self.stream_generate(prompt, context, max_tokens, temperature))
        if not text:
            raise NoAnswerError(f"{self.capabilities.label} returned an empty answer.", provider=self.name)
        return text

    # -- shared prompt helper ------------------------------------------------ #

    @staticmethod
    def _system_prompt(context: List[str]) -> str:
        """Grounding instruction + numbered passages.

        The numbers are how an answer cites its sources: passage 1 is the first
        source the API returns, so ``[1]`` in the answer points at it.
        """
        passages = "\n\n".join(f"[{number}] {text}" for number, text in enumerate(context, 1))
        return (
            "Answer the question using only the numbered passages below. "
            "After each statement, cite the passage it comes from by its number in square brackets, "
            "like [1] or [2][3]. If the answer is not in the passages, say so.\n\n"
            "Passages:\n" + passages
        )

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
