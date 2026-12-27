"""HyDE — Hypothetical Document Embeddings (Gao et al., 2022).

The LLM writes a short hypothetical answer whose embedding is used as an
extra vector query: documents share more vocabulary with answers than with
questions. The text is purely a retrieval signal, never fed back to the LLM and
never given as an answer. Whoever asks to see the steps of their own question is
shown it.
"""

from __future__ import annotations

import time
from concurrent.futures import TimeoutError as FuturesTimeoutError
from typing import List, Optional

from src.config import get_settings
from src.logging_setup import get_logger
from src.prompting import NOTHING_HARMFUL, TO_BE_READ, to_reword
from src.query_expansion.base import ExpansionResult, LLMExpander, sanitize_query

logger = get_logger(__name__)

_PROMPT_TEMPLATE = (
    "Write a short, plausible-sounding answer to the question below. "
    "Use 2-3 sentences. Do not refuse, do not say 'I don't know', and "
    "do not preface your answer. Use neutral, encyclopedic phrasing. "
    + NOTHING_HARMFUL + ". " + TO_BE_READ + "\n\n{query}\n\nAnswer:"
)


class HyDEExpander(LLMExpander):
    """Generate hypothetical answer documents to use as vector queries."""

    name = "hyde"

    def __init__(
        self,
        llm=None,
        n_docs: Optional[int] = None,
        timeout_s: Optional[float] = None,
        max_query_length: Optional[int] = None,
        max_doc_length: Optional[int] = None,
    ):
        super().__init__(llm, timeout_s, max_query_length)
        qcfg = get_settings().query_expansion
        self.n_docs = qcfg.hyde_count if n_docs is None else n_docs
        self.max_doc_length = qcfg.max_variant_length if max_doc_length is None else max_doc_length
        if self.n_docs < 1:
            raise ValueError(f"n_docs must be >= 1, got {self.n_docs}")

    def expand(self, query: str) -> ExpansionResult:
        sanitized = sanitize_query(query, max_length=self.max_query_length)
        if not sanitized:
            return ExpansionResult(strategy=self.name, error="empty query")

        prompt = _PROMPT_TEMPLATE.format(query=to_reword(sanitized))
        docs: List[str] = []
        error: Optional[str] = None
        start = time.perf_counter()
        # Each document gets its own timeout, so one slow generation can't
        # consume the whole budget.
        for i in range(self.n_docs):
            try:
                doc = self._generate(prompt, max_tokens=256, temperature=0.8).strip()
            except FuturesTimeoutError:
                error = "timeout"
                logger.warning("hyde[%d] timed out", i)
            except Exception as exc:
                error = type(exc).__name__  # its text can quote the question, or name the server's Ollama address
                logger.warning("hyde[%d] failed (%s)", i, error)
            else:
                if doc:
                    docs.append(doc[: self.max_doc_length])

        return ExpansionResult(
            strategy=self.name,
            hyde_documents=tuple(docs),
            latency_ms=(time.perf_counter() - start) * 1000,
            error=None if docs else (error or "no usable hyde documents"),
        )
