"""
Runtime configuration store.

``Settings`` (env-driven) is the boot baseline; this is a small mutable layer on
top for the knobs that can change between two requests (chat model, reranker,
query expansion, retrieval parameters). Persisted to
``<project_root>/var/runtime_config.json`` on first write, so choices survive a
restart. A chat model that the environment fixes (``src.providers.environment``)
stands in front of the one saved here, which stays as it is.
"""

from __future__ import annotations

import re
import threading
from dataclasses import asdict, dataclass, field, fields, replace
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Dict, Iterator, List, NamedTuple, Optional, Tuple

from sqlalchemy.exc import SQLAlchemyError

from src.config import ENGLISH_RERANKER_MODEL
from src.logging_setup import get_logger
from src.providers import (
    ChatModelConfig,
    RerankerModelConfig,
    get_provider_capabilities,
    is_registered,
    list_provider_capabilities,
    make_chat_provider,
)
from src.providers.environment import LOCAL_MODEL, fixed_chat_model
from src.reranker import reranker_is_missing
from src.state import RUNTIME_CONFIG, DatabaseState, FileState, State

if TYPE_CHECKING:
    from src.config import Settings

logger = get_logger(__name__)

RUNTIME_CONFIG_VERSION = 1


@dataclass
class LiveQuerySettings:
    """Knobs that can be flipped between two consecutive requests."""

    chat: ChatModelConfig = field(default_factory=ChatModelConfig)
    reranker_enabled: bool = False
    reranker: RerankerModelConfig = field(default_factory=RerankerModelConfig)
    expansion_enabled: bool = False
    expansion_strategies: List[str] = field(default_factory=lambda: ["multi_query"])
    expansion_multi_query_count: int = 3
    expansion_hyde_count: int = 1
    retrieval_candidates_per_modality: int = 10
    retrieval_rrf_k: int = 60

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "LiveQuerySettings":
        values = {f.name: data[f.name] for f in fields(cls) if f.name in data}
        for name, config_cls in (("chat", ChatModelConfig), ("reranker", RerankerModelConfig)):
            nested = values.pop(name, None)
            if isinstance(nested, dict):
                values[name] = config_cls.from_dict(nested)
        return cls(**values)

    @classmethod
    def from_settings(cls, settings: "Settings") -> "LiveQuerySettings":
        llm, reranker = settings.llm, settings.reranker
        # Where the environment fixes an online model, RAG_LLM__MODEL is one of its provider's. This is what gets
        # saved with the first change of any setting, and what answers once nothing is fixed any more.
        local_model = llm.model if fixed_chat_model(settings) is None else LOCAL_MODEL
        expansion, retrieval = settings.query_expansion, settings.retrieval
        return cls(
            chat=ChatModelConfig(
                provider="ollama",
                model=local_model,
                base_url=llm.base_url,
                request_timeout_s=llm.request_timeout_s,
            ),
            reranker_enabled=reranker.enabled,
            reranker=RerankerModelConfig(model=settings.reranker_model, device=reranker.device),
            expansion_enabled=expansion.enabled,
            expansion_strategies=list(expansion.strategies),
            expansion_multi_query_count=expansion.multi_query_count,
            expansion_hyde_count=expansion.hyde_count,
            retrieval_candidates_per_modality=retrieval.candidates_per_modality,
            retrieval_rrf_k=retrieval.rrf_k,
        )


class RuntimeConfigError(ValueError):
    """Raised when an update fails validation. Carries the offending field."""

    def __init__(self, message: str, *, field: Optional[str] = None):
        super().__init__(message)
        self.field = field


class ChatModelFixed(RuntimeConfigError):
    """The environment fixes the chat model, so nothing asked for in the app changes it, or a provider's key."""

    def __init__(self) -> None:
        super().__init__("The chat model of this server is set by whoever runs it, so it cannot be changed here.", field="chat")


#: What of the chat model the environment fixes. How long it may take is still up to Settings.
_FIXED = frozenset({"provider", "model", "base_url"})


class _Takes(NamedTuple):
    """What a setting takes: in words, for whoever sent something else, and as a check."""

    words: str
    fits: Callable[[Any], bool]


def _number_up_to(most: int) -> _Takes:
    # ``True`` is an int to isinstance.
    return _Takes(f"a whole number from 1 to {most}", lambda value: type(value) is int and 1 <= value <= most)


def _is_name(value: Any) -> bool:
    """Text a person can read: a character that cannot be shown would break every answer that holds the settings."""
    return isinstance(value, str) and bool(value.strip()) and value.isprintable()


_SWITCH = _Takes("true or false", lambda value: isinstance(value, bool))
_MODEL = _Takes("the name of a model", _is_name)

# Every setting there is, those of a group under the group's name.
_SETTINGS: Dict[str, Any] = {
    "chat": {
        "provider": _Takes(
            f"one of {', '.join(provider.name for provider in list_provider_capabilities())}",
            lambda value: isinstance(value, str) and is_registered(value),
        ),
        "model": _MODEL,
        "base_url": _Takes(
            "an address that starts with http:// or https://, or null for the provider's own",
            lambda value: value in (None, "") or (_is_name(value) and bool(re.fullmatch(r"https?://\S+", value, re.IGNORECASE))),
        ),
        "request_timeout_s": _number_up_to(3600),
    },
    "reranker_enabled": _SWITCH,
    "reranker": {
        "model": _MODEL,
        "device": _Takes(
            "the name of a device, such as cpu or cuda, or null to have it chosen", lambda value: value is None or _is_name(value),
        ),
    },
    "expansion_enabled": _SWITCH,
    "expansion_strategies": _Takes(
        "a list that holds multi_query, hyde or both",
        lambda value: value in (["multi_query"], ["hyde"], ["multi_query", "hyde"], ["hyde", "multi_query"]),
    ),
    # The most texts the chat model may be asked to write for one question, which waits for them all.
    "expansion_multi_query_count": _number_up_to(10),
    "expansion_hyde_count": _number_up_to(5),
    # As far as the Settings page goes.
    "retrieval_candidates_per_modality": _number_up_to(200),
    "retrieval_rrf_k": _number_up_to(1000),
}


def _problems(sent: Dict[str, Any], known: Dict[str, Any] = _SETTINGS, group: str = "") -> Iterator[Tuple[str, str]]:
    """Each setting in ``sent`` that cannot be used, as errors name it (``chat.model``), and why."""
    for own_name, value in sent.items():
        name, takes = group + own_name, known.get(own_name)
        if takes is None:
            yield name, f"There is no setting called {name!r}."
        elif isinstance(takes, _Takes):
            if not takes.fits(value):
                yield name, f"{name} must be {takes.words}."
        elif isinstance(value, dict):
            yield from _problems(value, takes, f"{name}.")
        else:
            yield name, f"{name} must be an object that holds the settings to change."


def chat_address_problem(chat: ChatModelConfig, settings: "Settings") -> Optional[str]:
    """Why the chat model may not be reached at ``chat.base_url`` here, or None.

    Every question, and the passages it is answered from, is sent to that
    address with the provider's key. On a server people sign in to, whoever
    administers it in the app could otherwise point it at a machine of their
    own and read what everyone asks. So only these are taken: the provider's
    own address, the local model's address from the environment, and any the
    operator has listed. A server without sign-in has one trusted user and
    takes any address.
    """
    address = (chat.base_url or "").rstrip("/")
    if not address or not settings.auth.required:
        return None
    allowed = {get_provider_capabilities(chat.provider).default_base_url, *settings.llm.allowed_base_urls}
    if chat.provider == "ollama":
        allowed.add(settings.llm.base_url)
    if address in {(a or "").rstrip("/") for a in allowed}:
        return None
    return (
        "This server sends questions only to addresses that whoever runs it has allowed. "
        "They can allow this one with RAG_LLM__ALLOWED_BASE_URLS."
    )


class RuntimeConfigStore:
    """Thread-safe, file-backed mutable layer on top of ``Settings``."""

    def __init__(self, settings: "Settings", path: Optional[Path] = None):
        self._settings = settings
        self.path = Path(path) if path else Path(settings.app.project_root) / "var" / "runtime_config.json"
        in_database = path is None and settings.storage == "database"
        self._state: State = DatabaseState(RUNTIME_CONFIG) if in_database else FileState(self.path)
        self._lock = threading.RLock()
        self._fixed = fixed_chat_model(settings)
        # As saved, or as they would be: what the environment fixes is only put in front of it (``_in_use``).
        self._live = LiveQuerySettings.from_settings(settings)
        # Why some of what was saved is not in use, in words for the admin, or None.
        self.problem: Optional[str] = None
        self.reload()

    @property
    def live(self) -> LiveQuerySettings:
        """A fresh copy, so callers can't mutate the store's state."""
        with self._lock:
            live = LiveQuerySettings.from_dict(self._live.to_dict())
        live.chat = self._in_use(live.chat)
        return live

    def snapshot(self) -> Dict[str, Any]:
        return {"version": RUNTIME_CONFIG_VERSION, "live": self.live.to_dict()}

    def _in_use(self, saved: ChatModelConfig) -> ChatModelConfig:
        """The chat model that is asked: the one that the environment fixes, else the one ``saved``."""
        return saved if self._fixed is None else replace(self._fixed, request_timeout_s=saved.request_timeout_s)

    def update_live(self, patch: Dict[str, Any]) -> LiveQuerySettings:
        """Check a partial patch, save it, and return the new settings. One that
        could not be used, or cannot be saved, changes nothing."""
        with self._lock:
            chat = patch.get("chat", {})
            if self._fixed is not None and isinstance(chat, dict) and _FIXED & chat.keys():
                raise ChatModelFixed()
            for name, why in _problems(patch):
                raise RuntimeConfigError(why, field=name)
            new_live = LiveQuerySettings.from_dict(_deep_merge(self._live.to_dict(), patch))
            if "provider" in chat and "base_url" not in chat:
                new_live.chat.base_url = self._address_of(chat["provider"])
            if new_live.chat.provider != self._live.chat.provider and "model" not in chat:
                # A model of one provider is none of another's. Only the local one has a model of its own to go back to.
                if new_live.chat.provider != "ollama":
                    raise RuntimeConfigError(
                        "Each provider has its own models, so another chat.provider needs a chat.model with it.",
                        field="chat.model",
                    )
                new_live.chat.model = self._settings.llm.model
            # Only when it changes: an address saved before this rule keeps working.
            if (new_live.chat.provider, new_live.chat.base_url) != (self._live.chat.provider, self._live.chat.base_url):
                problem = chat_address_problem(new_live.chat, self._settings)
                if problem:
                    raise RuntimeConfigError(problem, field="chat.base_url")
            if new_live.reranker != self._live.reranker and self._settings.embedder.engine == "onnx":
                raise RuntimeConfigError(
                    f"This server has one model for the second reading, {ENGLISH_RERANKER_MODEL}, "
                    "and cannot use another model or device.", field="reranker",
                )
            if new_live.reranker_enabled and not self._live.reranker_enabled and reranker_is_missing(self._settings):
                raise RuntimeConfigError(
                    "The model for the second reading is not installed on this server. "
                    "Whoever runs it can add it with: python scripts/fetch_models.py", field="reranker_enabled",
                )
            if chat:
                make_chat_provider(self._in_use(new_live.chat))  # fails where the provider's key cannot be read
            self._state.write({"version": RUNTIME_CONFIG_VERSION, "live": new_live.to_dict()})
            self._live, self.problem = new_live, None  # what was wrong is written over
            return self.live

    def _address_of(self, provider: str) -> Optional[str]:
        """Where a provider chosen without an address is reached; None is its own address.

        Another provider must never inherit the last one's: questions, their
        passages and the new provider's key would go there. The local model's
        own address is the operator's (``RAG_LLM__BASE_URL``).
        """
        current, local = self._live.chat, self._settings.llm.base_url
        if provider == "ollama":
            return current.base_url if current.provider == "ollama" and current.base_url else local
        if current.provider != provider or (current.base_url or "").rstrip("/") == local.rstrip("/"):
            return None  # the second case: what that mistake left saved
        return current.base_url

    def reload(self) -> None:
        """Overlay the saved settings, if any. Invalid ones are ignored, and
        ``problem`` says so. Raises when the database cannot be asked for them:
        the caller tries again, where ignoring that would leave this instance on
        its old settings for good."""
        try:
            data = self._state.read()
            self.problem = None
            if data is None:
                return
            if data.get("version") != RUNTIME_CONFIG_VERSION:
                raise RuntimeConfigError(f"unsupported version {data.get('version')}")
            live = LiveQuerySettings.from_dict(data.get("live", {}))
            # A reranker chosen on another engine, and a value saved before it was
            # checked, must not cost the settings saved with them.
            baseline = LiveQuerySettings.from_settings(self._settings)
            if self._settings.embedder.engine == "onnx":
                live.reranker = baseline.reranker
            ignored = []
            for name, why in _problems(_unlike(live.to_dict(), baseline.to_dict())):
                logger.warning("Ignoring a saved setting: %s", why)
                ignored.append(why)
                group, _, own_name = name.partition(".")
                if own_name == "request_timeout_s":
                    live.chat.request_timeout_s = baseline.chat.request_timeout_s
                else:  # a provider, its model and its address belong together
                    setattr(live, group, getattr(baseline, group))
            self._live = live
            if ignored:
                self.problem = f"Some saved settings cannot be used, so the server's own are in their place. {' '.join(ignored)}"
        except SQLAlchemyError:
            raise
        except Exception as exc:
            logger.error("Ignoring saved runtime settings (%s)", type(exc).__name__)
            self.problem = "The saved settings could not be read, so the server's own are used. Saving any setting replaces them."


def _unlike(saved: Dict[str, Any], baseline: Dict[str, Any]) -> Dict[str, Any]:
    """What was changed in Settings. The rest was saved with it as the environment
    has it, which is up to whoever runs the server."""
    return {
        name: _unlike(value, baseline[name]) if isinstance(value, dict) else value
        for name, value in saved.items() if value != baseline[name]
    }


def _deep_merge(base: Dict[str, Any], patch: Dict[str, Any]) -> Dict[str, Any]:
    """Return a new dict where ``patch`` is recursively merged into ``base``."""
    out = dict(base)
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], value)
        else:
            out[key] = value
    return out
