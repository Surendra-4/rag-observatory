"""An answer is small enough to be sent, whatever is stored.

A serverless host sends at most 4.5 MB in one answer that is not streamed. Earlier
versions stored text without sentence ends as one passage, however long it was, and
took any metadata: a few such passages are more than that. What does not fit stays
out, and the answer says how much there is.
"""

from __future__ import annotations

import json
from typing import Any, Callable, Dict, Iterator, List, NamedTuple

import pytest
from fastapi.testclient import TestClient

import src.providers.online_base as online_base
import src.rag_pipeline as rag_pipeline
from src.api.app import create_app
from src.api.errors import MISTAKES
from src.api.routes.conversations import PASSAGE_CHARS, SOURCES_BYTES, _that_fit
from src.api.routes.documents import LIST_BYTES
from src.api.routes.observability import TRACES_BYTES
from src.api.routes.search import RESULTS_BYTES
from src.config import Settings
from src.metadata import METADATA_BYTES
from src.observability import get_metrics, reset_metrics
from src.providers import ChatModelConfig
from src.providers.openai_compat import GroqProvider
from src.rag_pipeline import RAGPipeline
from src.retrieval_trace import PROMPT_BYTES, STEPS_BYTES, RecordedTrace, Steps
from tests.test_add_again import _add_as_before, _Words
from tests.test_steps_api import _events, _put_together, _Wire

API = "/api/v1"
MADE_UP = "-".join(["made", "up"])
MOST_SENT = 4_500_000
QUESTION = "Where do penguins live?"
PENGUIN = "\U0001f427"  # four bytes
SHORT = "Penguins live in Antarctica and eat fish."


class _Server(NamedTuple):
    client: TestClient
    pipeline: RAGPipeline
    says: Callable[..., _Wire]

    def store(self, *texts: str, **metadata: Any) -> None:
        """Keep each text as one passage with any metadata, as an earlier version did."""
        _add_as_before(self.pipeline, *texts, metadatas=[{"document_name": "Penguins", **metadata}] * len(texts))

    def post(self, path: str, **body: Any) -> Any:
        response = self.client.post(f"{API}{path}", json={"query": QUESTION, **body})
        assert response.status_code == 200, response.text[:500]
        return response


@pytest.fixture
def server(tmp_path, monkeypatch) -> Iterator[_Server]:
    monkeypatch.setattr(rag_pipeline, "Embedder", _Words)
    settings = Settings()
    settings.vector_store.backend = "faiss"
    pipeline = RAGPipeline(index_dir=str(tmp_path / "idx"), settings=settings, enable_reranker=False, enable_expansion=False)

    def says(reply: str) -> _Wire:
        wire = _Wire(reply)
        monkeypatch.setattr(online_base, "requests", wire)
        pipeline.llm = GroqProvider(ChatModelConfig(provider="groq", model="some-model"), api_key=MADE_UP)
        return wire

    app = create_app(init_pipeline=False)
    with TestClient(app) as client:
        app.state.pipeline = pipeline
        yield _Server(client, pipeline, says)


def _bytes(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False).encode())


def _long(count: int, penguins: int) -> Dict[str, str]:
    """Texts of that many penguins, by how they begin."""
    return {start: start + PENGUIN * penguins for start in (f"Penguins {n:03} " for n in range(count))}


def _check_beginnings(passages: List[Dict[str, Any]], texts: Dict[str, str]) -> None:
    """Every one of ``texts`` is there, as its beginning and with its length."""
    shown = {passage["text"][:13]: passage for passage in passages}
    assert shown.keys() == texts.keys() and len(shown) == len(passages)
    for start, passage in shown.items():
        assert texts[start].startswith(passage["text"]) and passage["chars"] == len(texts[start]) > len(passage["text"])


# --------------------------------------------------------------------------- #
# The passages of a search
# --------------------------------------------------------------------------- #


def test_the_widest_search_of_long_passages_can_be_sent(server):
    texts = _long(100, 30_000)  # 12 MB
    server.store(*texts.values())
    answer = server.post("/search", k=100, return_steps=True, return_trace=True)
    results = answer.json()["results"]
    assert len(answer.content) < MOST_SENT and _bytes(results) <= RESULTS_BYTES
    _check_beginnings(results, texts)
    assert min(len(result["text"]) for result in results) > 2_000
    assert all(result["metadata"]["document_name"] == "Penguins" for result in results)


def test_a_passage_as_long_as_its_file_leaves_the_others_whole(server):
    long = f"Penguins {PENGUIN * 1_400_000}"  # 5.6 MB
    server.store(long, SHORT)
    answer = server.post("/search", k=5)
    assert len(answer.content) < MOST_SENT
    shown = {result["chars"]: result["text"] for result in answer.json()["results"]}
    assert shown == {len(long): long[:PASSAGE_CHARS], len(SHORT): SHORT}


def test_what_fits_is_sent_as_it_is_stored(server):
    server.store(SHORT, notes="n" * (METADATA_BYTES - 100))
    [stored] = server.pipeline.chunk_records
    [result] = server.post("/search", k=100).json()["results"]
    assert (result["text"], result["chars"], result["metadata"]) == (SHORT, len(SHORT), stored["metadata"])


def test_metadata_makes_way_for_the_text(server):
    server.store(SHORT, document_name="Penguins " * 500_000, source_path="/srv/" + "x" * 2_000_000, notes="n" * 2_000_000)
    answer = server.post("/search", return_steps=True)
    assert len(answer.content) < MOST_SENT
    [result] = answer.json()["results"]
    assert (result["text"], result["chars"], result["metadata"]) == (SHORT, len(SHORT), None)
    assert result["document_name"].startswith("Penguins Penguins") and result["source_path"].startswith("/srv/xxx")
    [step] = answer.json()["steps"]["passages"].values()
    assert (step["text"], step["chars"]) == (SHORT, len(SHORT)) and step["document_name"].startswith("Penguins Penguins")


@pytest.mark.parametrize("stored, most", [(3000, STEPS_BYTES), (5400, 2_500_000)], ids=["a full hosted server", "more than one search can find"])
def test_the_steps_of_the_widest_search_fit_with_long_names_too(stored, most):
    """As many candidates, phrasings and imagined answers as the settings take, each with the longest question."""
    question = "\x01" * 2000  # six bytes each
    steps = Steps(question, {})
    ranks: Dict[str, Dict[str, int]] = {}
    for n in range(27):
        label = f"vector:variant_{n}"
        ids = [f"doc_{i % stored:016}:{i % stored}:{i % stored:08}" for i in range(n * 200, n * 200 + 200)]
        meta = {"document_id": ids[0][:20], "document_name": "n" * 9_000, "chunk_index": n, "page_number": n}
        steps.found(label, question[:1000], [(chunk_id, PENGUIN * 5000, meta, 1 / 3) for chunk_id in ids], 0.1)
        for rank, chunk_id in enumerate(ids, 1):
            ranks.setdefault(chunk_id, {})[label] = rank
    steps.merged([{"item": chunk_id, "score": 1 / 61, "ranks": found} for chunk_id, found in ranks.items()], 60, 0.1)
    shown = steps.to_dict(timings=True)
    assert _bytes(shown) <= most
    assert len(shown["passages"]) == len(shown["merge"]["passages"]) == stored  # all of them are there
    assert {passage["chars"] for passage in shown["passages"].values()} == {5000}
    assert {passage["document_name"][-1] for passage in shown["passages"].values()} == {"…"}


# --------------------------------------------------------------------------- #
# The passages and the prompt of an answer
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("streamed", [False, True], ids=["whole", "streamed"])
def test_an_answer_from_long_passages_can_be_sent(server, streamed):
    texts = _long(20, 60_000)  # 4.8 MB
    server.store(*texts.values())
    wire = server.says("In Antarctica [1].")
    sent = server.post("/ask", k_docs=20, return_steps=True, stream=streamed)
    if streamed:
        events = _events(sent.text)
        sources, steps = events[0][1]["sources"], _put_together(events)
        assert max(_bytes(data) for _, data in events) < MOST_SENT
    else:
        sources, steps = sent.json()["sources"], sent.json()["steps"]
        assert len(sent.content) < MOST_SENT
    assert _bytes(sources) <= RESULTS_BYTES
    _check_beginnings(sources, texts)

    # The chat model was sent as much of every passage as a page shows of it, and not five megabytes, which no model reads.
    # The steps show the beginning, and say how much it was.
    system, user = wire.bodies[0]["messages"]
    assert all(text[:PASSAGE_CHARS] in user["content"] and text[:PASSAGE_CHARS + 1] not in user["content"] for text in texts.values())
    rules, shown = steps["prompt"]["messages"]
    assert _bytes(steps["prompt"]["messages"]) <= PROMPT_BYTES and rules == system
    assert (shown["role"], shown["chars"]) == ("user", len(user["content"]))
    assert user["content"].startswith(shown["content"]) and len(shown["content"]) > 60_000  # most of the room


def test_the_parts_of_an_answer_fit_together():
    """With a megabyte to spare, and besides it 0.2 MB for the question and the answer itself."""
    assert STEPS_BYTES + RESULTS_BYTES + PROMPT_BYTES <= MOST_SENT - 1_200_000


# --------------------------------------------------------------------------- #
# Lists: files, recent searches, saved answers, mistakes in a request
# --------------------------------------------------------------------------- #


def _files(server: _Server, monkeypatch, count: int, **named: str) -> Any:
    """The answer to GET /documents of a library of ``count`` files that are called this."""
    doc = {"owner_id": None, "chunk_count": 1, "added_at": 1, "words_only": False, "document_name": None, "source_path": None}
    monkeypatch.setattr(server.pipeline, "documents", lambda viewer: [{**doc, "doc_id": f"doc_{n:016}", **named} for n in range(count)])
    answer = server.client.get(f"{API}/documents")
    assert answer.status_code == 200 and answer.json()["total_documents"] == len(answer.json()["documents"]) == count
    return answer


@pytest.mark.parametrize("count, name, path", [
    (1000, "Notes " + "n" * 4900, "/" + "p" * 4900),  # as much metadata as is taken today
    (100, "Notes " + PENGUIN * 20_000, "/notes"),  # what an earlier version took
    (3000, "Notes " + "\x01" * 1000, "/" + "\x01" * 1000),  # every passage a hosted server holds, each a file
])
def test_a_list_of_files_with_long_names_can_be_sent(server, monkeypatch, count, name, path):
    answer = _files(server, monkeypatch, count, document_name=name, source_path=path)
    assert len(answer.content) <= LIST_BYTES
    first = answer.json()["documents"][0]
    assert first["document_name"][-1] == "…" and name.startswith(first["document_name"][:-1]) and len(first["document_name"]) > 40
    assert path.startswith(first["source_path"].rstrip("…"))


def test_names_that_fit_are_listed_whole(server, monkeypatch):
    names = {"document_name": '"' * 251 + ".txt", "source_path": "/srv/" + "x" * 400}
    listed = _files(server, monkeypatch, 1000, **names).json()["documents"]
    assert all({key: doc[key] for key in names} == names for doc in listed)


def test_one_file_with_a_name_of_megabytes_can_be_opened(server):
    server.store(SHORT, document_name="Penguins " * 500_000)
    [doc] = server.client.get(f"{API}/documents").json()["documents"]
    for path in (f"/documents/{doc['doc_id']}", f"/documents/{doc['doc_id']}/passages"):
        answer = server.client.get(f"{API}{path}")
        assert len(answer.content) < 2 * METADATA_BYTES
        assert answer.json()["document_name"].startswith("Penguins Penguins") and answer.json()["document_name"].endswith("…")


def test_the_oldest_of_the_recent_searches_make_way(server):
    reset_metrics()
    for n in range(100):
        get_metrics().recent_traces.append(RecordedTrace(None, {"original_query": f"{n} {PENGUIN * 2000}", "expanded_queries": [PENGUIN * 2000] * 20}))
    answer = server.client.get(f"{API}/traces/recent?limit=90")
    assert len(answer.content) <= TRACES_BYTES
    told = answer.json()
    assert [int(trace["original_query"].split()[0]) for trace in told["traces"]] == list(range(10 + told["left_out"], 100))
    assert 0 < told["left_out"] < 90
    few = server.client.get(f"{API}/traces/recent?limit=5").json()
    assert (len(few["traces"]), few["left_out"]) == (5, 0)
    reset_metrics()


def test_a_saved_answer_from_long_passages_can_be_sent():
    """One conversation always goes, so its passages have to fit by themselves: a hundred took 8 MB."""
    def passage(name: str, text: str) -> Dict[str, Any]:
        return {"chunk_id": "doc_1:0:0", "hybrid_score": 0.1, "document_name": name, "text": text[:PASSAGE_CHARS], "chars": len(text)}

    long = [passage("Penguins", PENGUIN * 30_000), *[passage("Otters " + PENGUIN * 20_000, SHORT)] * 98]
    sent = _that_fit([*long, passage("Penguins", SHORT)])
    assert _bytes(sent) <= SOURCES_BYTES and len(sent) == 100
    assert sent[0]["chars"] == 30_000 and 2_000 < len(sent[0]["text"]) < PASSAGE_CHARS
    assert (sent[1]["text"], sent[1]["document_name"][-1]) == (SHORT, "…")
    assert sent[-1] == passage("Penguins", SHORT)


def test_a_request_with_a_million_mistakes_is_told_of_some(server):
    answer = server.client.post(f"{API}/ingest/text", json={"documents": [1] * 100_000})
    details = answer.json()["details"]
    assert answer.status_code == 422 and len(answer.content) < 20_000
    assert len(details["errors"]) == MISTAKES and details["left_out"] == 100_000 - MISTAKES
    few = server.client.post(f"{API}/ingest/text", json={"documents": [1, 2], "k" * 100_000: 1}).json()["details"]
    assert len(few["errors"]) == 2 and "left_out" not in few
