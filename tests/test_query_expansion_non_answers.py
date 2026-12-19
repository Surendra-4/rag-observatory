"""A model that writes no answer must add nothing to a search.

Query expansion asks the chat model for rewritten questions (multi-query) and
for a made-up answer to search with (HyDE). When the model declines, runs out
of room, writes nothing, or cannot be reached, the search goes on with the
question alone, and no sentence about the failure is searched with or cached.

The provider is a real one; only its HTTP is faked.
"""

from __future__ import annotations

from typing import Any, List

import pytest
import requests

import src.providers.online_base as online_base
from src.cache.caching_expansion import CachingExpansionPipeline
from src.cache.memory import MemoryCache
from src.cache.safe import SafeCache
from src.providers import ChatModelConfig
from src.providers.openai_compat import OpenAIProvider
from src.query_expansion import HyDEExpander, MultiQueryExpander, QueryExpansionPipeline
from src.rag_pipeline import RAGPipeline

DOCS = [
    "Photosynthesis converts light energy into chemical energy in plant chloroplasts.",
    "Mitochondria generate ATP via oxidative phosphorylation in eukaryotic cells.",
    "BM25 is a sparse keyword retrieval algorithm based on TF-IDF.",
    "The capital of France is Paris, located on the Seine river.",
]
QUESTION = "How do plants turn light into energy"


class _Resp:
    status_code = 200
    text = ""

    def __init__(self, data: Any):
        self._data = data

    def json(self) -> Any:
        return self._data


class _Http:
    """Stands in for ``requests`` in the provider: every request gets the same answer."""

    exceptions = requests.exceptions

    def __init__(self, answer: Any):
        self.answer = answer

    def request(self, method: str, url: str, **kw: Any) -> _Resp:
        if isinstance(self.answer, Exception):
            raise self.answer
        return _Resp(self.answer)


NON_ANSWERS = {
    "declined": {"choices": [{"message": {"content": ""}, "finish_reason": "content_filter"}]},
    "out of room": {"choices": [{"message": {"content": ""}, "finish_reason": "length"}]},
    "empty": {"choices": [{"message": {"content": "   "}}]},
    "network failure": requests.exceptions.ConnectionError("Connection refused"),
}


class _Swappable:
    """Lets one search pipeline, slow to build, try each expansion in turn."""

    def __init__(self) -> None:
        self.inner: Any = QueryExpansionPipeline([])

    @property
    def strategies(self) -> List[Any]:
        return self.inner.strategies

    def expand(self, query: str):
        return self.inner.expand(query)


@pytest.fixture(scope="module")
def searcher(tmp_path_factory):
    expansion = _Swappable()
    rag = RAGPipeline(
        index_dir=str(tmp_path_factory.mktemp("non_answers")),
        expansion_pipeline=expansion, enable_expansion=True, enable_cache=False,
    )
    rag.ingest_documents(DOCS)
    return rag, expansion


def _chat_model(monkeypatch, answer: Any) -> OpenAIProvider:
    monkeypatch.setattr(online_base, "requests", _Http(answer))
    online_base.forget_what_models_need()
    return OpenAIProvider(ChatModelConfig(provider="openai", model="gpt-6.2-sol"), api_key="sk-test")


@pytest.mark.parametrize("answer", list(NON_ANSWERS.values()), ids=list(NON_ANSWERS))
def test_each_strategy_reports_a_non_answer_as_a_failure(monkeypatch, answer):
    llm = _chat_model(monkeypatch, answer)
    variants = MultiQueryExpander(llm=llm, n_variants=2).expand(QUESTION)
    hyde = HyDEExpander(llm=llm, n_docs=2).expand(QUESTION)
    assert variants.queries == () and variants.error
    assert hyde.hyde_documents == () and hyde.error


@pytest.mark.parametrize("answer", list(NON_ANSWERS.values()), ids=list(NON_ANSWERS))
def test_a_non_answer_adds_nothing_to_the_search_or_the_cache(monkeypatch, searcher, answer):
    rag, switch = searcher
    switch.inner = QueryExpansionPipeline([])
    plain = [r["text"] for r in rag.search(QUESTION, k=3)]

    llm = _chat_model(monkeypatch, answer)
    expansion = CachingExpansionPipeline(
        QueryExpansionPipeline([MultiQueryExpander(llm=llm, n_variants=2), HyDEExpander(llm=llm, n_docs=1)]),
        cache=SafeCache(MemoryCache()), ttl_s=86_400,
    )
    switch.inner = expansion
    expanded = expansion.expand(QUESTION)
    assert expanded.queries == (QUESTION,) and expanded.hyde_documents == ()
    assert expanded.strategies_used == () and len(expanded.errors) == 2

    # Whatever the cache keeps for this question holds no variant either.
    assert expansion.expand(QUESTION).queries == (QUESTION,)

    # The search finds what it finds with the question alone.
    assert [r["text"] for r in rag.search(QUESTION, k=3)] == plain
