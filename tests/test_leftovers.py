"""A setting does what it says, and the second reading is done by the model that is named.

The settings API has no setting that nothing reads: each one shows in the next
question that is asked, and any other name is refused. Where the model for the
second reading cannot be loaded, searches go on without it and say so.

The chat model is the real local provider, over a network that is not there.
"""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, NamedTuple, Tuple

import pytest
import requests
from fastapi.testclient import TestClient
from PIL import Image

import src.providers.ollama as ollama
import src.rag_pipeline as rag_pipeline
from src.api.app import create_app
from src.api.dependencies import get_pipeline, get_runtime_config
from src.api.sync import apply_runtime_config
from src.cache.memory import MemoryCache
from src.cache.safe import SafeCache
from src.config import (
    ENGLISH_RERANKER_MODEL,
    PROJECT_ROOT,
    EmbedderSettings,
    IngestionSettings,
    LLMSettings,
    QueryExpansionSettings,
    Settings,
    VectorStoreSettings,
)
from src.providers import ChatModelConfig, get_provider_capabilities
from src.rag_pipeline import RAGPipeline
from src.runtime_config import RuntimeConfigStore

API = "/api/v1"
DOCS = [
    "Penguins eat fish, krill and squid, and they dive for all of it.",
    "A penguin colony huddles together to keep warm.",
    "Camels live in deserts and eat thorny plants.",
    "Otters crack shells open with a stone.",
    "Whales sing to each other.",
    "Bees dance to show where the flowers are.",
]
QUESTION = "What do penguins eat?"


class _Reply:
    def __init__(self, words: str):
        self.words = words

    def raise_for_status(self) -> None:
        pass

    def iter_lines(self) -> Iterator[bytes]:
        yield json.dumps({"response": self.words}).encode()
        yield json.dumps({"done": True, "done_reason": "stop"}).encode()


class _Ollama:
    """``requests``, as far as the local provider uses it: keeps what it is sent,
    and writes as many phrasings as it is asked for."""

    exceptions = requests.exceptions

    def __init__(self) -> None:
        self.sent: List[Dict[str, Any]] = []

    def post(self, url: str, json: Dict[str, Any], stream: bool, timeout: float) -> _Reply:
        self.sent.append({**json, "url": url, "timeout": timeout})
        wanted = re.search(r"Produce (\d+) alternative phrasings", json["prompt"])
        return _Reply("\n".join(f"penguin food {n}" for n in range(int(wanted[1]))) if wanted else f"Reply {len(self.sent)}.")


class _Readers:
    """The models loaded for the second reading, and the device of each. They like
    short passages, which puts them in an order no search does."""

    def __init__(self) -> None:
        self.loaded: List[Tuple[str, str]] = []
        self.missing = False

    def __call__(self, name: str, device: str) -> "_Readers":  # as ``CrossEncoder(name, device=...)``
        self.loaded.append((name, device))
        if self.missing:
            raise OSError(f"{name} is not on this computer and could not be downloaded")
        return self

    def predict(self, pairs: List[Tuple[str, str]], **_: Any) -> List[float]:
        return [-float(len(text)) for _, text in pairs]


@pytest.fixture
def readers(monkeypatch) -> _Readers:
    readers = _Readers()
    monkeypatch.setattr("sentence_transformers.CrossEncoder", readers)
    return readers


class _Server(NamedTuple):
    client: TestClient
    pipeline: RAGPipeline
    chat: _Ollama
    readers: _Readers

    def change(self, patch: Dict[str, Any]) -> None:
        response = self.client.patch(f"{API}/config/runtime/live", json=patch)
        assert response.status_code == 200, response.text

    def search(self) -> Dict[str, Any]:
        response = self.client.post(f"{API}/search", json={"query": QUESTION, "k": 2, "return_steps": True})
        assert response.status_code == 200, response.text
        return response.json()

    def steps(self) -> Dict[str, Any]:
        response = self.client.post(f"{API}/ask", json={"query": QUESTION, "k_docs": 2, "return_steps": True})
        assert response.status_code == 200, response.text
        return response.json()["steps"]

    def request(self) -> Dict[str, Any]:
        """The last thing the chat model was sent for a question."""
        self.steps()
        return self.chat.sent[-1]

    def reader(self) -> Tuple[str, str]:
        """The model that read the passages of a question again, and its device."""
        self.steps()
        return self.readers.loaded[-1]


@pytest.fixture(scope="module")
def library(tmp_path_factory) -> RAGPipeline:
    pipeline = RAGPipeline(index_dir=str(tmp_path_factory.mktemp("leftovers")), settings=Settings(), enable_cache=False)
    pipeline.ingest_documents(DOCS)
    return pipeline


@pytest.fixture
def server(library, readers, tmp_path, monkeypatch) -> Iterator[_Server]:
    """A new server: nobody has changed a setting."""
    chat = _Ollama()
    monkeypatch.setattr(ollama, "requests", chat)
    runtime = RuntimeConfigStore(Settings(), path=tmp_path / "runtime.json")
    apply_runtime_config(library, runtime, rebuild_provider=True)
    library._reranker = None
    app = create_app(init_pipeline=False)
    app.dependency_overrides[get_pipeline] = lambda: library
    app.dependency_overrides[get_runtime_config] = lambda: runtime
    with TestClient(app) as client:
        yield _Server(client, library, chat, readers)


# --------------------------------------------------------------------------- #
# Every setting has an effect
# --------------------------------------------------------------------------- #


def _asked(server: _Server) -> str:
    """The provider that gets the next question, at its own address: its key and the passages go there too."""
    llm = server.pipeline.llm
    assert llm.base_url == get_provider_capabilities(llm.name).default_base_url  # type: ignore[attr-defined]
    return llm.name


# Every setting the API has: another value for it, and where the next question shows that value.
EFFECTS: Dict[str, Tuple[Any, Callable[[_Server], Any]]] = {
    "chat.provider": ("groq", _asked),
    "chat.model": ("llama3.2:1b", lambda server: server.request()["model"]),
    "chat.base_url": ("http://127.0.0.1:11999", lambda server: server.request()["url"].removesuffix("/api/generate")),
    "chat.request_timeout_s": (7, lambda server: server.request()["timeout"]),
    "reranker_enabled": (False, lambda server: server.steps()["second_reading"]["ran"]),
    "reranker.model": ("some/other-reranker", lambda server: server.reader()[0]),
    "reranker.device": ("cuda:7", lambda server: server.reader()[1]),
    "expansion_enabled": (False, lambda server: server.steps()["question"]["reworded"]["ran"]),
    "expansion_strategies": (["hyde"], lambda server: server.steps()["question"]["reworded"]["methods"]),
    "expansion_multi_query_count": (5, lambda server: len(server.steps()["question"]["reworded"]["phrasings"][1:])),
    "expansion_hyde_count": (2, lambda server: len(server.steps()["question"]["reworded"]["imagined_answers"])),
    "retrieval_candidates_per_modality": (3, lambda server: server.steps()["meaning_search"]["candidates"]),
    "retrieval_rrf_k": (7, lambda server: server.steps()["merge"]["rrf_k"]),
}


@pytest.mark.parametrize("setting", EFFECTS)
def test_a_setting_shows_in_the_next_question(server, setting):
    server.change({"reranker_enabled": True, "expansion_enabled": True, "expansion_strategies": ["multi_query", "hyde"]})
    value, shown = EFFECTS[setting]
    assert shown(server) != value
    section, _, name = setting.rpartition(".")
    # Another provider needs a model of its own with it.
    changed = {name: value, **({"model": "some-model"} if setting == "chat.provider" else {})}
    server.change({section: changed} if section else changed)
    assert shown(server) == value


def test_the_settings_api_has_no_setting_that_nothing_reads(server):
    live = server.client.get(f"{API}/config/runtime").json()["live"]
    names = {
        f"{setting}.{name}" if name else setting
        for setting, value in live.items() for name in (value if isinstance(value, dict) else [""])
    }
    assert names == set(EFFECTS)


@pytest.mark.parametrize("name, patch", [
    ("chat.max_tokens", {"chat": {"model": "llama3.2:1b", "max_tokens": 256}}),
    ("retrieval_k_default", {"retrieval_rrf_k": 7, "retrieval_k_default": 9}),
    ("cache_enabled", {"cache_enabled": True}),
])
def test_a_name_that_is_no_setting_is_refused_and_nothing_changes(server, name, patch):
    before = server.client.get(f"{API}/config/runtime").json()["live"]
    refused = server.client.patch(f"{API}/config/runtime/live", json=patch)
    assert (refused.status_code, refused.json()["details"]) == (400, {"field": name})
    assert refused.json()["message"] == f"There is no setting called '{name}'."
    assert server.client.get(f"{API}/config/runtime").json()["live"] == before


@pytest.mark.parametrize("name, patch, takes", [
    ("retrieval_rrf_k", {"retrieval_rrf_k": "abc"}, "a whole number from 1 to 1000"),
    ("reranker_enabled", {"retrieval_rrf_k": 7, "reranker_enabled": "no"}, "true or false"),
    ("chat", {"chat": None}, "an object that holds the settings to change"),
    ("chat.model", {"chat": {"model": 5}}, "the name of a model"),
    # Of the right kind, and yet every search would fail with it, every answer, or every reading of the settings.
    ("retrieval_rrf_k", {"retrieval_rrf_k": 10**400}, "a whole number from 1 to 1000"),
    ("chat.request_timeout_s", {"chat": {"request_timeout_s": 0}}, "a whole number from 1 to 3600"),
    ("chat.model", {"chat": {"model": "\ud800"}}, "the name of a model"),
])
def test_a_value_a_setting_cannot_use_is_refused_and_nothing_changes(server, name, patch, takes):
    server.change({"chat": {"model": "llama3.2:1b"}})
    before = server.client.get(f"{API}/config/runtime").json()["live"]
    refused = server.client.patch(
        f"{API}/config/runtime/live", content=json.dumps(patch), headers={"Content-Type": "application/json"},
    )
    assert (refused.status_code, refused.json()["details"]) == (400, {"field": name})
    assert refused.json()["message"] == f"{name} must be {takes}."
    assert server.client.get(f"{API}/config/runtime").json()["live"] == before


@pytest.mark.parametrize("name", ["max_tokens", "temperature"])
def test_choosing_a_chat_model_takes_only_what_has_an_effect(server, name):
    choice = {"provider": "ollama", "model": "llama3.2:1b"}
    refused = server.client.post(f"{API}/models/select", json={**choice, name: 1})
    assert refused.status_code == 422 and refused.json()["details"]["errors"][0]["loc"] == ["body", name]
    assert server.client.post(f"{API}/models/select", json=choice).status_code == 200


# --------------------------------------------------------------------------- #
# A second reading whose model cannot be loaded
# --------------------------------------------------------------------------- #


def _ids(found: Dict[str, Any]) -> List[str]:
    return [result["chunk_id"] for result in found["results"]]


def test_searches_go_on_without_a_second_reading_that_cannot_be_had(server, readers, caplog):
    merged = _ids(server.search())
    readers.missing = True
    server.change({"reranker_enabled": True})
    for _ in range(3):
        found = server.search()
        assert _ids(found) == merged
        assert (found["steps"]["second_reading"]["ran"], found["steps"]["second_reading"]["reason"]) == (False, "not_installed")
    assert readers.loaded == [(ENGLISH_RERANKER_MODEL, readers.loaded[0][1])]  # tried once, not for every search
    assert caplog.text.count("second reading") == 1 and QUESTION not in caplog.text

    status = server.client.get(f"{API}/status").json()
    assert (status["reranker_enabled"], status["reranker_model"]) == (False, None)
    left_out = {left["step"]: left["why"] for left in server.client.get(f"{API}/study/setup").json()["left_out"]}
    assert left_out["second_reading"] == "The model that does it is not installed on this server."

    # Once the model can be had, saving the settings again is enough.
    readers.missing = False
    server.change({"reranker_enabled": True})
    found = server.search()
    assert found["steps"]["second_reading"]["ran"] and _ids(found) != merged
    assert server.client.get(f"{API}/status").json()["reranker_model"] == ENGLISH_RERANKER_MODEL


def test_a_second_reading_that_could_not_be_had_is_tried_again_after_a_while(server, readers, monkeypatch):
    """A download that failed once must not switch it off until someone saves the settings."""
    readers.missing = True
    server.change({"reranker_enabled": True})
    assert not server.search()["steps"]["second_reading"]["ran"]
    readers.missing = False
    assert not server.search()["steps"]["second_reading"]["ran"] and len(readers.loaded) == 1  # not every search waits for it
    monkeypatch.setattr(rag_pipeline, "RERANKER_RETRY_S", 0)
    assert server.search()["steps"]["second_reading"]["ran"] and len(readers.loaded) == 2
    assert server.client.get(f"{API}/status").json()["reranker_model"] == ENGLISH_RERANKER_MODEL


@pytest.mark.parametrize("missing", [False, True], ids=["loaded", "could not be loaded"])
def test_a_model_chosen_while_another_was_being_loaded_is_the_one_used(server, readers, monkeypatch, missing):
    """What was being loaded is no longer what the settings name, whether it could be had or not."""
    server.change({"reranker_enabled": True})
    load = readers.__call__

    def choose_another_meanwhile(name, device):
        if name == ENGLISH_RERANKER_MODEL:
            readers.missing = missing
            server.change({"reranker": {"model": "some/other-reranker"}})
        try:
            return load(name, device)
        finally:
            readers.missing = False

    monkeypatch.setattr("sentence_transformers.CrossEncoder", choose_another_meanwhile)
    server.search()
    assert server.search()["steps"]["second_reading"]["ran"]
    assert [name for name, _ in readers.loaded] == [ENGLISH_RERANKER_MODEL, "some/other-reranker"]


def test_the_cache_does_not_keep_a_search_that_missed_its_second_reading(readers, tmp_path):
    pipeline = RAGPipeline(
        index_dir=str(tmp_path / "library"), settings=Settings(), cache=SafeCache(MemoryCache()), enable_cache=True, enable_reranker=True,
    )
    pipeline.ingest_documents(DOCS)
    readers.missing = True
    merged = pipeline.search(QUESTION, k=2)
    readers.missing = False
    pipeline.apply_live_settings(RuntimeConfigStore(
        Settings(reranker={"enabled": True}), path=tmp_path / "runtime.json").live)
    again, trace = pipeline.search(QUESTION, k=2, return_trace=True)
    assert trace.reranker_used and [r["chunk_id"] for r in again] != [r["chunk_id"] for r in merged]


# --------------------------------------------------------------------------- #
# A pipeline goes by its own settings
# --------------------------------------------------------------------------- #


@pytest.mark.skipif(not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first")
def test_a_pipeline_runs_the_engine_of_its_own_settings(readers, tmp_path):
    """The settings of the process say torch."""
    from src.onnx_models import OnnxCrossEncoder, OnnxSentenceModel

    own = Settings(embedder=EmbedderSettings(engine="onnx"))
    pipeline = RAGPipeline(index_dir=str(tmp_path / "library"), settings=own, enable_cache=False, enable_reranker=True)
    assert isinstance(pipeline.embedder.model, OnnxSentenceModel) and pipeline.embedder.device == "cpu"
    pipeline.ingest_documents(DOCS)
    _, trace = pipeline.search(QUESTION, k=2, return_trace=True)
    assert trace.reranker_used and isinstance(pipeline._reranker.model, OnnxCrossEncoder)  # type: ignore[union-attr]
    assert readers.loaded == []


def _pipeline(folder: Path, **own: Any) -> RAGPipeline:
    """A pipeline with settings of its own, and the documents in its library."""
    pipeline = RAGPipeline(index_dir=str(folder), settings=Settings(**own), enable_cache=False)
    pipeline.ingest_documents(DOCS)
    return pipeline


def test_a_pipeline_keeps_its_vectors_as_its_own_settings_say(tmp_path):
    exact = _pipeline(tmp_path / "exact", vector_store=VectorStoreSettings(
        backend="faiss", collection_name="ours", faiss_index_type="flat",
    ))
    assert type(exact.vector_store.index).__name__ == "IndexFlatIP"
    assert (tmp_path / "exact" / "faiss" / "ours.faiss").exists()

    graph = _pipeline(tmp_path / "graph", vector_store=VectorStoreSettings(
        backend="faiss", faiss_hnsw_m=8, faiss_hnsw_ef_construction=40, faiss_hnsw_ef_search=16,
    ))
    hnsw = graph.vector_store.index.hnsw
    assert (hnsw.nb_neighbors(1), hnsw.efConstruction, hnsw.efSearch) == (8, 40, 16)


def test_a_pipeline_rewrites_questions_as_its_own_settings_say(tmp_path, monkeypatch):
    chat = _Ollama()
    monkeypatch.setattr(ollama, "requests", chat)
    pipeline = _pipeline(
        tmp_path, llm=LLMSettings(base_url="http://ours:11434", request_timeout_s=7),
        query_expansion=QueryExpansionSettings(
            enabled=True, strategies=["multi_query", "hyde"], expansion_model="a-model-for-this",
            max_query_length=2000, max_variant_length=5, language_hint=True,
        ),
    )
    asked = " ".join([QUESTION] * 30)  # more than the settings of the process let through
    _, trace = pipeline.search(asked, k=2, return_trace=True)
    assert (trace.expanded_queries, trace.hyde_documents) == ([asked, "pengu"], ["Reply"])
    assert [f"\n{asked}\n" in sent["prompt"] for sent in chat.sent] == [True, True]  # whole, in the block that marks it as text to be read
    assert "Write every phrasing in " in chat.sent[0]["prompt"]

    # The model for this stays on Ollama wherever the chat model is.
    pipeline.set_chat_provider(ChatModelConfig(provider="groq", model="some-model", base_url="http://elsewhere/v1"))
    pipeline.search(QUESTION, k=2)
    assert len(chat.sent) == 4
    assert {(sent["url"], sent["model"], sent["timeout"]) for sent in chat.sent} == {
        ("http://ours:11434/api/generate", "a-model-for-this", 7),
    }


def test_a_pipeline_waits_for_other_wordings_as_long_as_its_own_settings_say(tmp_path, monkeypatch):
    searched = threading.Event()

    class _Slow(_Ollama):
        def post(self, *sent: Any, **more: Any) -> _Reply:
            searched.wait(3)  # the settings of the process would wait for this: up to 10 seconds
            return super().post(*sent, **more)

    monkeypatch.setattr(ollama, "requests", _Slow())
    pipeline = _pipeline(tmp_path, query_expansion=QueryExpansionSettings(enabled=True, timeout_s=0.1))
    _, trace = pipeline.search(QUESTION, k=2, return_trace=True)
    searched.set()
    assert trace.expansion_errors == ["multi_query: timeout"]


def test_a_pipeline_reads_pictures_in_the_language_of_its_own_settings(tmp_path, monkeypatch, read_here):
    monkeypatch.setattr("src.loaders.image_ocr_loader.shutil.which", lambda program: program)
    monkeypatch.setattr("pytesseract.image_to_string", lambda picture, lang: f"This was read in {lang}.")
    Image.new("L", (8, 8)).save(tmp_path / "scan.png")
    pipeline = _pipeline(tmp_path / "library", ingestion=IngestionSettings(ocr_lang="fra"))
    pipeline.ingest_files([tmp_path / "scan.png"], reset=True)
    assert pipeline.corpus == ["This was read in fra."]
