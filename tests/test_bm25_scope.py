"""A scoped keyword search knows nothing about the files outside its scope.

BM25 scores depend on word statistics of the whole index (how many chunks hold
a word, how long chunks are on average). If a scoped search used the index of
the whole library, someone could learn whether a word occurs in files they
cannot read just by watching how their own passages rank.
"""

from __future__ import annotations

import threading
from typing import Any, Dict, List

import pytest
from fastapi.testclient import TestClient

from src.api.app import create_app
from src.bm25_retriever import BM25Retriever
from src.config import reset_settings_cache
from src.db.session import reset_engine
from src.rag_pipeline import RAGPipeline

DOCS: Dict[str, List[str]] = {
    "doc-a": [
        "Penguins live in Antarctica and eat fish.",
        "Penguin chicks huddle together for warmth during winter storms.",
    ],
    "doc-b": [
        "Camels store fat in their humps and cross deserts.",
        "Running camels can reach high speeds across the desert sand.",
    ],
    "doc-c": [
        "Otters use stones as tools to open shellfish.",
        "Sea otters hold hands while sleeping so they do not drift apart.",
    ],
    "doc-d": [
        "Fish swim in rivers, lakes and the open sea.",
        "Running water carries fish and stones downstream in spring.",
        "Fish fish fish: the market sells fresh fish every morning.",
    ],
}
QUERIES = ["fish", "running camels in the desert", "otters stones fish", "penguins in winter", "sea water"]
SCOPES = [{"doc-a", "doc-d"}, {"doc-b"}, {"doc-a", "doc-b", "doc-c"}, {"doc-c", "doc-d"}]


def _corpus(docs: Dict[str, List[str]]) -> List[Dict[str, Any]]:
    return [
        {"text": text, "chunk_id": f"{doc}:{i}", "metadata": {"document_id": doc}}
        for doc, texts in docs.items()
        for i, text in enumerate(texts)
    ]


def _in_scope(corpus: List[Dict[str, Any]], scope) -> List[Dict[str, Any]]:
    return [c for c in corpus if (c.get("metadata") or {}).get("document_id") in scope]


def _ranked(results):
    return [(r["chunk_id"], r["rank"]) for r in results]


def _exact(results):
    return [(r["chunk_id"], r["rank"], r["score"]) for r in results]


def _count_builds(retriever: BM25Retriever, monkeypatch) -> List[frozenset]:
    """Record every scope the retriever builds an index for."""
    built: List[frozenset] = []
    original = retriever._build_scope

    def spy(key):
        built.append(key)
        return original(key)

    monkeypatch.setattr(retriever, "_build_scope", spy)
    return built


# --------------------------------------------------------------------------- #
# The property: a scoped search is a search of an index of only that scope
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("use_stemmer", [True, False])
@pytest.mark.parametrize("k", [10, 2])
def test_a_scoped_search_is_a_search_of_only_those_documents(use_stemmer, k):
    corpus = _corpus(DOCS)
    everything = BM25Retriever(corpus, use_stemmer=use_stemmer)
    for scope in SCOPES:
        alone = BM25Retriever(_in_scope(corpus, scope), use_stemmer=use_stemmer)
        for query in QUERIES:
            scoped = everything.search(query, k=k, doc_ids=scope)
            fresh = alone.search(query, k=k)
            assert _ranked(scoped) == _ranked(fresh), (scope, query)
            assert [r["score"] for r in scoped] == pytest.approx([r["score"] for r in fresh], rel=1e-6)
            assert [r["text"] for r in scoped] == [r["text"] for r in fresh]
            assert [r["metadata"] for r in scoped] == [r["metadata"] for r in fresh]


@pytest.mark.parametrize("use_stemmer", [True, False])
@pytest.mark.parametrize(
    "outsider",
    [
        {"text": "Fish, fish and more fish.", "chunk_id": "doc-x:0", "metadata": {"document_id": "doc-x"}},
        {  # long, so it also moves the average chunk length
            "text": "A very long private memo that mentions penguins and fish once and then goes on "
            + "about quarterly budgets, hiring plans, office moves and parking spaces " * 8,
            "chunk_id": "doc-x:0",
            "metadata": {"document_id": "doc-x"},
        },
        {"text": "Penguins and fish, from a chunk with no document at all.", "chunk_id": "loose"},
    ],
    ids=["same-words", "long", "no-document"],
)
def test_a_chunk_outside_the_scope_changes_nothing_inside_it(use_stemmer, outsider):
    corpus = _corpus(DOCS)
    before = BM25Retriever(corpus, use_stemmer=use_stemmer)
    after = BM25Retriever(corpus + [outsider], use_stemmer=use_stemmer)
    for scope in SCOPES:
        for query in ["fish", "penguins fish", "running fish"]:
            assert _exact(after.search(query, k=10, doc_ids=scope)) == _exact(
                before.search(query, k=10, doc_ids=scope)
            ), (scope, query)


def test_unscoped_search_still_uses_the_whole_library():
    corpus = _corpus(DOCS)
    r = BM25Retriever(corpus)
    every_doc = set(DOCS)
    assert _exact(r.search("running fish", k=10, doc_ids=every_doc)) == _exact(r.search("running fish", k=10))
    assert {res["metadata"]["document_id"] for res in r.search("fish", k=10)} >= {"doc-a", "doc-d"}


def test_a_word_only_outside_the_scope_does_not_match_inside_it():
    r = BM25Retriever(_corpus(DOCS))
    assert r.search("camels humps", k=10, doc_ids={"doc-a", "doc-c"}) == []
    hits = r.search("camels otters", k=10, doc_ids={"doc-a", "doc-c"})
    assert {h["chunk_id"] for h in hits} == {"doc-c:0", "doc-c:1"}


# --------------------------------------------------------------------------- #
# The per-scope indexes are cached, bounded and reused
# --------------------------------------------------------------------------- #


def test_a_scope_is_indexed_once_and_reused(monkeypatch):
    r = BM25Retriever(_corpus(DOCS))
    built = _count_builds(r, monkeypatch)
    first = r.search("fish", k=5, doc_ids={"doc-a", "doc-d"})
    again = r.search("penguins", k=5, doc_ids=["doc-d", "doc-a"])  # same set, other order and type
    assert first and again
    assert built == [frozenset({"doc-a", "doc-d"})]

    # Ids that are not in the library do not make it a different scope.
    r.search("fish", k=5, doc_ids={"doc-a", "doc-d", "doc_0000000000000000"})
    assert len(built) == 1

    # A scope holding every chunk is the whole library: its index already exists.
    r.search("fish", k=5, doc_ids=set(DOCS))
    assert len(built) == 1


def test_the_cache_of_scopes_is_bounded_and_keeps_the_recent_ones(monkeypatch):
    docs = {f"doc-{i:02d}": [f"Report {i} about fish and harbour number {i}."] for i in range(45)}
    r = BM25Retriever(_corpus(docs))
    built = _count_builds(r, monkeypatch)
    bound = r._scope_cache_size
    scopes = [{f"doc-{i:02d}", f"doc-{i + 1:02d}"} for i in range(bound + 8)]
    for scope in scopes:
        assert r.search("fish", k=5, doc_ids=scope)
    assert len(built) == len(scopes)
    assert len(r._scope_cache) == bound

    r.search("fish", k=5, doc_ids=scopes[-1])  # recent: still there
    assert len(built) == len(scopes)
    r.search("fish", k=5, doc_ids=scopes[0])  # the oldest was dropped: built again
    assert len(built) == len(scopes) + 1
    assert len(r._scope_cache) == bound


# --------------------------------------------------------------------------- #
# Scopes that hold nothing
# --------------------------------------------------------------------------- #


def test_an_empty_or_unknown_scope_finds_nothing_and_builds_nothing(monkeypatch):
    r = BM25Retriever(_corpus(DOCS))
    built = _count_builds(r, monkeypatch)
    assert r.search("fish", k=5, doc_ids=set()) == []
    assert r.search("fish", k=5, doc_ids=[]) == []
    assert r.search("fish", k=5, doc_ids={"doc_0000000000000000"}) == []
    assert built == []
    assert len(r._scope_cache) == 0


def test_chunks_without_a_document_are_outside_every_scope(monkeypatch):
    r = BM25Retriever(["fish in the sea", "fish in rivers"])
    built = _count_builds(r, monkeypatch)
    assert r.search("fish", k=5, doc_ids={"doc-a"}) == []
    assert built == []
    assert len(r.search("fish", k=5)) == 2


def test_a_scope_of_only_stopwords_finds_nothing():
    corpus = _corpus(DOCS) + [{"text": "and the of it", "chunk_id": "doc-e:0", "metadata": {"document_id": "doc-e"}}]
    r = BM25Retriever(corpus)
    assert r.search("fish", k=5, doc_ids={"doc-e"}) == []
    assert r.search("and the", k=5, doc_ids={"doc-e"}) == []


def test_results_keep_their_shape_and_drop_non_matches():
    r = BM25Retriever(_corpus(DOCS))
    hits = r.search("otters", k=10, doc_ids={"doc-c", "doc-d"})
    assert {h["chunk_id"] for h in hits} == {"doc-c:0", "doc-c:1"}  # doc-d chunks score 0
    assert [h["rank"] for h in hits] == [1, 2]
    for h in hits:
        assert set(h) == {"text", "score", "rank", "chunk_id", "metadata"}
        assert isinstance(h["score"], float) and h["score"] > 0
        assert h["metadata"] == {"document_id": "doc-c"}
    assert len(r.search("fish", k=1, doc_ids={"doc-a", "doc-d"})) == 1


# --------------------------------------------------------------------------- #
# Requests run on a thread pool
# --------------------------------------------------------------------------- #


def test_two_threads_searching_different_scopes_get_their_own_answers():
    corpus = _corpus(DOCS)
    r = BM25Retriever(corpus)
    r._scope_cache_size = 1  # every search evicts the other thread's index: the most contention
    plan = {
        "west": ({"doc-a", "doc-d"}, "fish penguins"),
        "east": ({"doc-b", "doc-c"}, "running otters stones"),
    }
    expected = {
        name: _exact(BM25Retriever(_in_scope(corpus, scope)).search(query, k=10))
        for name, (scope, query) in plan.items()
    }
    got: Dict[str, List[Any]] = {name: [] for name in plan}
    errors: List[BaseException] = []
    start = threading.Barrier(len(plan))

    def work(name: str) -> None:
        scope, query = plan[name]
        try:
            start.wait()
            for _ in range(40):
                got[name].append(_exact(r.search(query, k=10, doc_ids=scope)))
        except BaseException as exc:  # reported below, not lost in the thread
            errors.append(exc)

    threads = [threading.Thread(target=work, args=(name,)) for name in plan]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert errors == []
    for name in plan:
        assert expected[name]
        assert got[name] == [expected[name]] * 40
    assert len(r._scope_cache) <= 1


# --------------------------------------------------------------------------- #
# Over HTTP: one account probes for words in another account's private file
# --------------------------------------------------------------------------- #

API = "/api/v1"


@pytest.fixture
def client(temp_dir, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{temp_dir}/accounts.db")
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(temp_dir))
    reset_settings_cache()
    reset_engine()
    app = create_app(init_pipeline=False)
    with TestClient(app) as c:
        app.state.pipeline = RAGPipeline(index_dir=str(temp_dir / "idx"))
        yield c
    reset_engine()
    reset_settings_cache()


def _signup(client, email):
    r = client.post(f"{API}/auth/signup", json={"email": email, "password": "password1"})
    assert r.status_code == 201
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_search_ranks_do_not_reveal_words_in_someone_elses_private_file(client):
    _signup(client, "admin@example.com")
    ann, bob = _signup(client, "ann@example.com"), _signup(client, "bob@example.com")
    for text, name in [
        ("Board minutes: Project Hartwell will be cancelled and forty people let go in March.", "Ann's minutes"),
        ("Lunch menu for the week: soup, salad and bread.", "Ann's menu"),
    ]:
        body = {"documents": [text], "metadatas": [{"document_name": name}], "reset": False}
        assert client.post(f"{API}/ingest/text", headers=ann, json=body).status_code == 200

    def probe(word: str) -> int:
        """Bob's own passage with ``word`` against two of his own with a reference word:
        it ranks first only if ``word`` is rarer, which once depended on Ann's files."""
        ref = "qzxreference"
        body = {
            "documents": [f"{word} alpha beta gamma delta", f"{ref} alpha beta gamma delta", f"{ref} epsilon zeta eta theta"],
            "metadatas": [{"document_name": n} for n in ("probe", "ref1", "ref2")],
            "reset": False,
        }
        assert client.post(f"{API}/ingest/text", headers=bob, json=body).status_code == 200
        hits = client.post(f"{API}/search", headers=bob, json={"query": f"{word} {ref}", "k": 5}).json()["results"]
        assert {h["document_name"] for h in hits} <= {"probe", "ref1", "ref2"}  # nothing of Ann's comes back
        rank = next(h["bm25_rank"] for h in hits if h["document_name"] == "probe")
        for doc in client.get(f"{API}/documents", headers=bob).json()["documents"]:
            assert client.delete(f"{API}/documents/{doc['doc_id']}", headers=bob).status_code == 200
        return rank

    in_anns_files = [probe(word) for word in ("hartwell", "salad")]
    nowhere = [probe(word) for word in ("giraffe", "merger")]
    assert in_anns_files == nowhere
