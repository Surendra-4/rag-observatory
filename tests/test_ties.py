"""Passages that no search can tell apart: the same words, or one and the same vector.

They come in the order of the library, on every machine and for every length of the list, and a short list is the
beginning of a longer one. Every store and both searches keep to that (src/ranking.py).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from typing import Any, Dict, List, Tuple

import numpy as np
import pytest

from src.bm25_retriever import BM25Retriever
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.session import init_db, reset_engine
from src.hybrid_retriever import HybridRetriever
from src.ranking import best_first, products

DIM = 384
STORES = ["database", "faiss-flat", "faiss-hnsw", "faiss-ivf", "chromadb"]


# --------------------------------------------------------------------------- #
# The same words
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("scope", [None, {"a", "c"}], ids=["everything", "two of three documents"])
def test_passages_with_the_same_words_keep_the_order_of_the_library_however_long_the_list_is(scope):
    """Eighty passages, and only two scores are possible among those that are found."""
    texts = ["the rent is due", "the rent is due again in May", "a quiet garden", "the rent is due"] * 20
    corpus = [{"text": text, "chunk_id": f"c{row}", "metadata": {"document_id": "abc"[row % 3]}} for row, text in enumerate(texts)]
    may = [row for row in range(80) if scope is None or "abc"[row % 3] in scope]
    expected = [f"c{row}" for text in texts[:2] for row in may if texts[row] == text]
    retriever = BM25Retriever(corpus)
    for k in (1, 5, 11, 17, 30, 80):
        found = retriever.search("rent", k=k, doc_ids=scope)
        assert [hit["chunk_id"] for hit in found] == expected[:k] and len({hit["score"] for hit in found}) <= 2
        assert [hit["rank"] for hit in found] == list(range(1, len(found) + 1))


def test_a_question_without_a_word_that_counts_finds_nothing():
    retriever = BM25Retriever(["the rent is due", "a quiet garden"])
    assert [retriever.search(query, k=5) for query in ("", "?", "the of and", "nowhereword")] == [[], [], [], []]


# --------------------------------------------------------------------------- #
# The same vector
# --------------------------------------------------------------------------- #


def _library(n: int, seed: int) -> Tuple[np.ndarray, np.ndarray, List[int]]:
    """``n`` vectors, up to eight of which, anywhere, are one and the same; a question that is nearest to them; and their rows."""
    rng = np.random.default_rng(seed)
    vectors, question = rng.normal(size=(n, DIM)), rng.normal(size=DIM)
    same = sorted(rng.choice(n, size=min(n, 8), replace=False).tolist())
    vectors[same] = question + rng.normal(size=DIM) / 2
    vectors /= np.linalg.norm(vectors, axis=1, keepdims=True)
    return vectors.astype(np.float32), (question / np.linalg.norm(question)).astype(np.float32), same


def _records(n: int) -> List[Dict[str, Any]]:
    return [{"text": f"passage {row}", "chunk_id": f"c{row}", "metadata": {"document_id": f"d{row % 4}"}} for row in range(n)]


@pytest.fixture
def make_store(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/app.db")
    reset_settings_cache()
    reset_engine()
    init_db()
    made: List[Any] = []

    def make(kind: str, vectors: np.ndarray) -> Any:
        records = _records(len(vectors))
        if kind == "database":
            from src.database_store import DatabaseVectorStore

            store: Any = DatabaseVectorStore()
        elif kind == "chromadb":
            from src.vector_store import VectorStore

            store = VectorStore(persist_directory=str(tmp_path / f"chroma{len(made)}"), collection_name="ties")
        else:
            from src.faiss_store import FAISSVectorStore

            store = FAISSVectorStore(
                persist_directory=str(tmp_path / f"faiss{len(made)}"), collection_name="ties", index_type=kind.partition("-")[2])
        # In two goes, as files are added: ChromaDB then has the last ones in another index than the first.
        half = len(records) * 2 // 3
        add = store.replace_documents if kind == "database" else store.add_documents
        for start, end in (((0, len(records)),) if kind == "database" else ((0, half), (half, len(records)))):
            part = records[start:end]
            if part:
                add([r["text"] for r in part], vectors[start:end], [r["metadata"] for r in part], [r["chunk_id"] for r in part])
        made.append(store)
        return store

    yield make
    reset_settings_cache()
    reset_engine()


def _retriever(store: Any, n: int) -> HybridRetriever:
    records = _records(n)
    return HybridRetriever(None, store, BM25Retriever(records), chunk_ids=frozenset(r["chunk_id"] for r in records))


SCOPES = {"the store's own search": None, "every document": frozenset({"d0", "d1", "d2", "d3"}), "two of four": frozenset({"d1", "d3"})}


@pytest.mark.parametrize("kind", STORES)
def test_equal_vectors_are_equally_near_and_keep_the_order_of_the_library(kind, make_store):
    """The same passages for every length of the list, by the store's own search and by the vectors of a scope."""
    wrong = []
    for n, seeds in ((3, 4), (5, 4), (17, 4), (150, 2)):
        for seed in range(seeds):
            vectors, question, same = _library(n, seed)
            retriever = _retriever(make_store(kind, vectors), n)
            for name, scope in SCOPES.items():
                expected = [f"c{row}" for row in same if scope is None or f"d{row % 4}" in scope]
                whole = retriever.nearest(question, 20, scope)[0]
                right = whole["ids"][:len(expected)] == expected and len(set(whole["distances"][:len(expected)])) <= 1
                right = right and whole["distances"] == sorted(whole["distances"])
                for k in (1, 3, 5):
                    short = retriever.nearest(question, k, scope)[0]
                    right = right and short == {column: values[:k] for column, values in whole.items()}
                if not right:
                    wrong.append((name, n, seed))
    assert wrong == []


@pytest.mark.parametrize("kind", ["database", "faiss-flat"])
def test_a_store_that_searches_a_scope_itself_keeps_to_it_too(kind, make_store):
    for n in (3, 5, 17):
        for seed in range(4):
            vectors, question, same = _library(n, seed)
            store = make_store(kind, vectors)
            for scope in ({"d0", "d1", "d2", "d3"}, {"d0", "d2"}):
                found = store.search(question, n_results=n, doc_ids=scope)
                expected = [f"c{row}" for row in same if f"d{row % 4}" in scope]
                assert found["ids"][:len(expected)] == expected and len(set(found["distances"][:len(expected)])) <= 1, (n, seed)


_ON_ANOTHER_MACHINE = """
import json, sys
import numpy as np
from tests.test_ties import _library, _retriever

class Kept:
    def __init__(self, vectors): self.vectors = vectors
    def get_embeddings(self, ids): return self.vectors[[int(one[1:]) for one in ids]]

told = []
for n in (5, 100, 443):
    for seed in range(20):
        vectors, question, _ = _library(n, seed)
        found = _retriever(Kept(vectors), n).nearest(question, 20, frozenset({"d0", "d1", "d2", "d3"}))[0]
        told.append([found["ids"], found["distances"]])
print(json.dumps(told))
"""


def test_the_number_of_threads_and_the_kind_of_processor_change_nothing():
    """The library that NumPy multiplies with can be told how many threads to take, and to work as on an older processor. (On one that
    is no x86 it takes no notice of the second.)"""
    def on(**how: str) -> Any:
        told = subprocess.run(
            [sys.executable, "-c", _ON_ANOTHER_MACHINE], cwd=PROJECT_ROOT, env={**os.environ, "PYTHONPATH": str(PROJECT_ROOT), **how},
            capture_output=True, text=True,
        )
        assert told.returncode == 0, told.stderr[-2000:]
        return json.loads(told.stdout.splitlines()[-1])

    here = on(OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1")
    assert on(OPENBLAS_NUM_THREADS="4", OMP_NUM_THREADS="4") == here
    assert on(OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", OPENBLAS_CORETYPE="Sandybridge") == here


# --------------------------------------------------------------------------- #
# The two rules
# --------------------------------------------------------------------------- #


def test_products_are_exact_to_nine_decimals_also_next_to_0_and_over_more_rows_than_go_at_once():
    rng = np.random.default_rng(1)
    vectors, question = rng.normal(size=(1300, 48)).astype(np.float32), rng.normal(size=48).astype(np.float32)
    vectors[7] -= (vectors[7] @ question) / (question @ question) * question  # all but across it
    exact = [round(sum(float(a) * float(b) for a, b in zip(row, question)), 9) for row in vectors]
    assert products(vectors, question).tolist() == pytest.approx(exact, abs=2e-9)
    assert products(np.repeat(vectors[7:8], 600, axis=0), question).tolist() == [products(vectors[7:8], question)[0]] * 600
    assert products(vectors[:0], question).tolist() == []


def test_the_best_come_first_and_of_equals_the_first():
    scores = np.array([1.0, 3.0, 2.0, 3.0, 0.0] * 30)
    order = [row for best in (3.0, 2.0, 1.0, 0.0) for row in range(150) if scores[row] == best]
    assert [best_first(scores, most).tolist() for most in (1, 40, 150, 900)] == [order[:1], order[:40], order, order]
