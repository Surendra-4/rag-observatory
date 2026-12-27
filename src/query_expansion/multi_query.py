"""Multi-query expansion: one LLM call rewrites the query into N phrasings.

Each phrasing becomes an extra retrieval query, fused with the original via
RRF. Failures return an empty result with ``error`` set, so retrieval
proceeds with the original query alone.
"""

from __future__ import annotations

import re
import time
from concurrent.futures import TimeoutError as FuturesTimeoutError
from typing import List, Optional

from src.config import get_settings
from src.logging_setup import get_logger
from src.prompting import TO_BE_READ, to_reword
from src.query_expansion.base import ExpansionResult, LLMExpander, dedupe_preserve_order, sanitize_query

logger = get_logger(__name__)

_PROMPT_TEMPLATE = (
    "You rewrite search queries. Produce {n} alternative phrasings of the "
    "question below. Each phrasing must preserve the original intent. "
    "Output ONE phrasing per line, no numbering, no commentary. "
    + TO_BE_READ + "\n\n{query}\n\nPhrasings:"
)

# LLMs sometimes add "1. ", "- " or "* " despite the prompt.
_LEADING_NOISE = re.compile(r"^\s*([\-*•]|\d+[\.\)])\s*")


def _parse_variants(output: str, max_variant_length: int) -> List[str]:
    """Split LLM output into clean variant strings."""
    lines: List[str] = []
    for raw in (output or "").splitlines():
        line = _LEADING_NOISE.sub("", raw).strip()
        if len(line) >= 2 and line[0] in '"\'' and line[-1] == line[0]:
            line = line[1:-1].strip()
        if line:
            lines.append(line[:max_variant_length])
    return lines


class MultiQueryExpander(LLMExpander):
    """Generate N rewritten variants of a query."""

    name = "multi_query"

    def __init__(
        self,
        llm=None,
        n_variants: Optional[int] = None,
        timeout_s: Optional[float] = None,
        max_query_length: Optional[int] = None,
        max_variant_length: Optional[int] = None,
        language_hint: Optional[bool] = None,
    ):
        super().__init__(llm, timeout_s, max_query_length)
        qcfg = get_settings().query_expansion
        self.n_variants = qcfg.multi_query_count if n_variants is None else n_variants
        self.max_variant_length = qcfg.max_variant_length if max_variant_length is None else max_variant_length
        self.language_hint = qcfg.language_hint if language_hint is None else language_hint
        if self.n_variants < 1:
            raise ValueError(f"n_variants must be >= 1, got {self.n_variants}")

    def expand(self, query: str) -> ExpansionResult:
        sanitized = sanitize_query(query, max_length=self.max_query_length)
        if not sanitized:
            return ExpansionResult(strategy=self.name, error="empty query")

        prompt = _PROMPT_TEMPLATE.format(n=self.n_variants, query=to_reword(sanitized))
        if self.language_hint:
            from src.language import get_language_detector, language_name

            lang = language_name(get_language_detector().detect(sanitized))
            if lang:
                prompt += f"\n\nWrite every phrasing in {lang}."

        start = time.perf_counter()
        error: Optional[str] = None
        variants: List[str] = []
        try:
            output = self._generate(prompt, max_tokens=max(256, 64 * self.n_variants), temperature=0.7)
            # Variants equal to the original add no retrieval signal.
            variants = dedupe_preserve_order([
                v for v in _parse_variants(output, self.max_variant_length)
                if v.lower() != sanitized.lower()
            ])[: self.n_variants]
            if not variants:
                error = "no usable variants in LLM output"
        except FuturesTimeoutError:
            error = "timeout"
            logger.warning("multi_query timed out")
        except Exception as exc:
            error = type(exc).__name__  # its text can quote the question, or name the server's Ollama address
            logger.warning("multi_query failed (%s)", error)

        return ExpansionResult(
            strategy=self.name,
            queries=tuple(variants),
            latency_ms=(time.perf_counter() - start) * 1000,
            error=error,
        )
