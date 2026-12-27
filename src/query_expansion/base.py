"""Expansion data model, query sanitization, and the shared LLM-strategy base."""

from __future__ import annotations

import contextvars
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import List, Optional, Protocol, runtime_checkable

from src.config import get_settings
from src.providers import ChatModelConfig, make_chat_provider
from src.providers.environment import fixed_chat_model

# Control characters that can confuse prompt construction (newlines preserved).
_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

# Invisible zero-width and bidi-control characters: they corrupt hashing,
# display and prompts. 200B-200F (ZWSP/ZWNJ/ZWJ/LRM/RLM), FEFF (BOM),
# 202A-202E (bidi embeddings/overrides), 2066-2069 (isolates).
_ZERO_WIDTH_AND_BIDI = re.compile("[\u200b-\u200f\ufeff\u202a-\u202e\u2066-\u2069]")

_WS_RUN = re.compile(r"\s+")


def sanitize_query(query: str, *, max_length: int) -> str:
    """Defensive cleanup applied before any LLM call.

    NFC-normalizes, strips control / zero-width / bidi characters, collapses
    whitespace, then truncates to ``max_length`` — so adversarial input can't
    grow prompts unboundedly or smuggle in hidden sequences.
    """
    if query is None:
        return ""
    cleaned = unicodedata.normalize("NFC", query)
    cleaned = _CONTROL_CHARS.sub("", cleaned)
    cleaned = _ZERO_WIDTH_AND_BIDI.sub("", cleaned)
    cleaned = _WS_RUN.sub(" ", cleaned).strip()
    return cleaned if max_length is None else cleaned[:max_length]


def dedupe_preserve_order(items: List[str]) -> List[str]:
    """Order-preserving, case-sensitive dedup. Empties dropped."""
    return list(dict.fromkeys(item for item in items if item))


@dataclass(frozen=True)
class ExpansionResult:
    """Output of a single expansion strategy."""

    strategy: str
    queries: tuple = ()
    hyde_documents: tuple = ()
    latency_ms: float = 0.0
    error: Optional[str] = None


@dataclass(frozen=True)
class ExpandedQuery:
    """All retrieval inputs derived from one user query.

    ``queries`` always begins with the sanitized original, followed by any
    LLM-generated variants (deduplicated, no empties).
    """

    original: str
    queries: tuple
    hyde_documents: tuple = ()
    strategies_used: tuple = ()
    errors: tuple = ()
    expansion_latency_ms: float = 0.0


@runtime_checkable
class ExpansionStrategy(Protocol):
    """Structural contract for an expansion strategy."""

    name: str

    def expand(self, query: str) -> ExpansionResult: ...


class LLMExpander:
    """Shared setup for strategies that ask a chat model, each call with a time limit."""

    def __init__(self, llm=None, timeout_s: Optional[float] = None, max_query_length: Optional[int] = None):
        settings = get_settings()
        qcfg = settings.query_expansion
        self.timeout_s = qcfg.timeout_s if timeout_s is None else timeout_s
        self.max_query_length = qcfg.max_query_length if max_query_length is None else max_query_length
        fixed = None if qcfg.expansion_model else fixed_chat_model(settings)  # that one runs on Ollama
        self._llm = llm or make_chat_provider(fixed or ChatModelConfig(
            model=qcfg.expansion_model or settings.llm.model,
            base_url=settings.llm.base_url,
            request_timeout_s=settings.llm.request_timeout_s,
        ))

    def _generate(self, prompt: str, *, max_tokens: int, temperature: float) -> str:
        """The text the model wrote for one prompt.

        Raises ``TimeoutError`` past ``timeout_s``, and ``ProviderError`` when the
        model failed or wrote nothing: a sentence saying so is no search query.
        """
        pool = ThreadPoolExecutor(max_workers=1)
        try:
            # With the context of the request: it says, among else, whether the model may be used for it.
            future = pool.submit(
                contextvars.copy_context().run, self._llm.complete, prompt=prompt, context=None,
                max_tokens=max_tokens, temperature=temperature,
            )
            return future.result(timeout=self.timeout_s)
        finally:
            # Not waiting: a model past its time would hold the search up until it answered.
            pool.shutdown(wait=False)
