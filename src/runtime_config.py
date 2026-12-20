"""
Runtime configuration store.

``Settings`` (env-driven) is the boot baseline; this is a small mutable layer on
top for the knobs that can change between two requests (chat model, reranker,
query expansion, retrieval parameters). Persisted to
``<project_root>/var/runtime_config.json`` on first write, so choices survive a
restart.
"""

from __future__ import annotations

import threading
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional

from src.logging_setup import get_logger
from src.providers import ChatModelConfig, RerankerModelConfig, get_provider_capabilities, is_registered
from src.state import RUNTIME_CONFIG, DatabaseState, FileState, State

if TYPE_CHECKING:
    from src.config import Settings

logger = get_logger(__name__)

RUNTIME_CONFIG_VERSION = 1
_VALID_EXPANSION_STRATEGIES = {"multi_query", "hyde"}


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
    retrieval_k_default: int = 5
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
        expansion, retrieval = settings.query_expansion, settings.retrieval
        return cls(
            chat=ChatModelConfig(
                provider="ollama",
                model=llm.model,
                base_url=llm.base_url,
                max_tokens=llm.max_tokens,
                temperature=llm.temperature,
                request_timeout_s=llm.request_timeout_s,
            ),
            reranker_enabled=reranker.enabled,
            reranker=RerankerModelConfig(
                provider="cross_encoder",
                model=reranker.model_name,
                enabled=reranker.enabled,
                top_n=reranker.top_n,
                device=reranker.device,
            ),
            expansion_enabled=expansion.enabled,
            expansion_strategies=list(expansion.strategies),
            expansion_multi_query_count=expansion.multi_query_count,
            expansion_hyde_count=expansion.hyde_count,
            retrieval_k_default=retrieval.k_default,
            retrieval_candidates_per_modality=retrieval.candidates_per_modality,
            retrieval_rrf_k=retrieval.rrf_k,
        )


class RuntimeConfigError(ValueError):
    """Raised when an update fails validation. Carries the offending field."""

    def __init__(self, message: str, *, field: Optional[str] = None):
        super().__init__(message)
        self.field = field


def _validate(live: LiveQuerySettings) -> None:
    def require(ok: bool, field: str, message: str) -> None:
        if not ok:
            raise RuntimeConfigError(message, field=field)

    chat = live.chat
    require(is_registered(chat.provider), "chat.provider", f"Unknown chat provider: {chat.provider!r}")
    require(bool(chat.model), "chat.model", "chat.model is required")
    require(chat.max_tokens >= 1, "chat.max_tokens", "chat.max_tokens must be >= 1")
    require(0.0 <= chat.temperature <= 2.0, "chat.temperature", "chat.temperature must be between 0.0 and 2.0")
    bad = [s for s in live.expansion_strategies if s not in _VALID_EXPANSION_STRATEGIES]
    require(not bad, "expansion_strategies", f"Unknown expansion strategies: {bad}")
    for name in ("retrieval_k_default", "retrieval_candidates_per_modality", "retrieval_rrf_k"):
        require(getattr(live, name) >= 1, name, f"{name} must be >= 1")
    require(live.reranker.top_n >= 1, "reranker.top_n", "reranker.top_n must be >= 1")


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
        "They can allow this one with VFR_LLM__ALLOWED_BASE_URLS."
    )


class RuntimeConfigStore:
    """Thread-safe, file-backed mutable layer on top of ``Settings``."""

    def __init__(self, settings: "Settings", path: Optional[Path] = None):
        self._settings = settings
        self.path = Path(path) if path else Path(settings.app.project_root) / "var" / "runtime_config.json"
        in_database = path is None and settings.storage == "database"
        self._state: State = DatabaseState(RUNTIME_CONFIG) if in_database else FileState(self.path)
        self._lock = threading.RLock()
        self._live = LiveQuerySettings.from_settings(settings)
        self.reload()

    @property
    def live(self) -> LiveQuerySettings:
        """A fresh copy, so callers can't mutate the store's state."""
        with self._lock:
            return LiveQuerySettings.from_dict(self._live.to_dict())

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            return {"version": RUNTIME_CONFIG_VERSION, "live": self._live.to_dict()}

    def update_live(self, patch: Dict[str, Any]) -> LiveQuerySettings:
        """Validate, apply and persist a partial patch. Returns the new settings."""
        with self._lock:
            new_live = LiveQuerySettings.from_dict(_deep_merge(self._live.to_dict(), patch))
            _validate(new_live)
            # Only when it changes: an address saved before this rule keeps working.
            if (new_live.chat.provider, new_live.chat.base_url) != (self._live.chat.provider, self._live.chat.base_url):
                problem = chat_address_problem(new_live.chat, self._settings)
                if problem:
                    raise RuntimeConfigError(problem, field="chat.base_url")
            self._live = new_live
            self._state.write(self.snapshot())
            return self.live

    def reload(self) -> None:
        """Overlay the saved settings, if any. Invalid ones are ignored."""
        try:
            data = self._state.read()
            if data is None:
                return
            if data.get("version") != RUNTIME_CONFIG_VERSION:
                raise RuntimeConfigError(f"unsupported version {data.get('version')}")
            live = LiveQuerySettings.from_dict(data.get("live", {}))
            _validate(live)
            self._live = live
        except Exception as exc:
            logger.warning("Ignoring saved runtime settings: %s", exc)


def _deep_merge(base: Dict[str, Any], patch: Dict[str, Any]) -> Dict[str, Any]:
    """Return a new dict where ``patch`` is recursively merged into ``base``."""
    out = dict(base)
    for key, value in patch.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge(out[key], value)
        else:
            out[key] = value
    return out
