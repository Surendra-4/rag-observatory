"""
Scoped search (``doc_ids``) in the database and FAISS stores.

Most searches are limited to the documents one account may see, so a scoped
search must return exactly what a search over only those documents would: the
true top-k by inner product within the scope, in order, and nothing outside it.
Every check compares with a brute-force numpy answer over the same vectors.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from typing import Any, Collection, Dict, List, Optional, Sequence, Tuple

import numpy as np
import pytest

from src.config import reset_settings_cache
from src.db.session import init_db, reset_engine
from src.faiss_store import FAISSVectorStore

DIM = 64
N_CHUNKS = 2000  # large enough that HNSW and IVF return far fewer results than asked for
N_DOCS = 150
EMPTY: Dict[str, List[Any]] = {"documents": [], "distances": [], "metadatas": [], "ids": []}


# --------------------------------------------------------------------------- #
# Corpus and brute-force answers
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Corpus:
    """What a store holds, row for row in ingestion order."""

    emb: np.ndarray
    ids: List[str]
    texts: List[str]
    metas: List[Dict[str, Any]]
    queries: np.ndarray
    deleted_docs: Tuple[str, ...] = ()

    def doc(self, row: int) -> Optional[str]:
        return self.metas[row].get("document_id")

    @property
    def documents(self) -> List[str]:
        """Distinct document ids, in order of first appearance."""
        return list(dict.fromkeys(d for d in map(self.doc, range(len(self.ids))) if d is not None))

    def rows_in(self, scope: Optional[Collection[Any]]) -> np.ndarray:
        """Rows a search over ``scope`` may return, in ingestion order."""
        if scope is None:
            return np.arange(len(self.ids))
        return np.array([r for r in range(len(self.ids)) if self.doc(r) is not None and self.doc(r) in scope], dtype=int)

    def without(self, chunk_ids: Collection[str]) -> "Corpus":
        keep = [r for r, cid in enumerate(self.ids) if cid not in chunk_ids]
        gone_docs = set(self.documents) - {self.doc(r) for r in keep}
        return replace(
            self,
            emb=self.emb[keep],
            ids=[self.ids[r] for r in keep],
            texts=[self.texts[r] for r in keep],
            metas=[self.metas[r] for r in keep],
            deleted_docs=tuple(sorted(gone_docs)),
        )

    def plus(self, other: "Corpus") -> "Corpus":
        return replace(
            self,
            emb=np.vstack([self.emb, other.emb]).astype(np.float32),
            ids=self.ids + other.ids,
            texts=self.texts + other.texts,
            metas=self.metas + other.metas,
        )

    def scope(self, kind: str) -> Collection[str]:
        docs = self.documents
        if kind == "one":
            return frozenset({docs[7]})
        if kind == "three":
            return [docs[3], docs[len(docs) // 2], docs[-1]]  # any collection, not only sets
        if kind == "three_and_unknown":
            return frozenset({docs[3], docs[len(docs) // 2], docs[-1], "no-such-document"})
        if kind == "half":
            return frozenset(docs[::2])
        if kind == "all_but_one":
            return frozenset(docs) - {docs[42]}
        raise ValueError(kind)


def _unit(rng: np.random.Generator, n: int) -> np.ndarray:
    v = rng.standard_normal((n, DIM)).astype(np.float32)
    return v / np.linalg.norm(v, axis=1, keepdims=True)


def _make_corpus(n_chunks: int, n_docs: int, seed: int, prefix: str = "") -> Corpus:
    """Chunks of ``n_docs`` documents spread across ingestion order, plus a few
    chunks without a document id (``{}`` or ``{"document_id": None}``)."""
    rng = np.random.default_rng(seed)
    owner = np.concatenate([np.arange(n_docs), rng.integers(0, n_docs, n_chunks - n_docs)])
    rng.shuffle(owner)
    metas: List[Dict[str, Any]] = [{"document_id": f"{prefix}doc-{d:03d}"} for d in owner]
    for row in range(5, n_chunks, 97):
        metas[row] = {} if row % 2 else {"document_id": None}
    return Corpus(
        emb=_unit(rng, n_chunks),
        ids=[f"{prefix}chunk-{i:04d}" for i in range(n_chunks)],
        texts=[f"{prefix}text {i}" for i in range(n_chunks)],
        metas=metas,
        queries=_unit(rng, 6),
    )


def _brute_force(view: Corpus, query: np.ndarray, scope: Optional[Collection[Any]], k: int):
    """True top-``k`` (ids, distances) within ``scope``; ties keep ingestion order."""
    rows = view.rows_in(scope)
    sims = view.emb[rows].astype(np.float64) @ query.astype(np.float64)
    order = np.argsort(-sims, kind="stable")[:k]
    # Guard the test data, not the store: float32 rounding may swap a near tie.
    edge = np.sort(sims)[::-1][: k + 1]
    assert np.all(-np.diff(edge) > 1e-6), "test data has a near tie; pick another seed"
    return [view.ids[rows[i]] for i in order], [1.0 - sims[i] for i in order]


def _assert_exact(got: Dict[str, List[Any]], view: Corpus, query: np.ndarray, scope, k: int) -> None:
    want_ids, want_distances = _brute_force(view, query, scope, k)
    assert got["ids"] == want_ids
    assert got["distances"] == pytest.approx(want_distances, abs=1e-5)
    row_of = {cid: r for r, cid in enumerate(view.ids)}
    assert got["documents"] == [view.texts[row_of[cid]] for cid in got["ids"]]
    assert got["metadatas"] == [view.metas[row_of[cid]] for cid in got["ids"]]
    if scope is not None:
        assert all((m or {}).get("document_id") in scope for m in got["metadatas"])


# --------------------------------------------------------------------------- #
# Stores
# --------------------------------------------------------------------------- #


@pytest.fixture(scope="module")
def corpus() -> Corpus:
    return _make_corpus(N_CHUNKS, N_DOCS, seed=20261218)


@pytest.fixture(scope="module")
def database(tmp_path_factory):
    """A throwaway SQLite database for ``DatabaseVectorStore``, as in test_hosted_mode."""
    path = tmp_path_factory.mktemp("scoped_db") / "chunks.db"
    with pytest.MonkeyPatch.context() as mp:
        mp.setenv("DATABASE_URL", f"sqlite:///{path}")
        reset_settings_cache()
        reset_engine()
        init_db()
        yield
    reset_settings_cache()
    reset_engine()


def _database_store(view: Corpus):
    from src.database_store import DatabaseVectorStore

    store = DatabaseVectorStore()
    store.replace_documents(view.texts, view.emb, view.metas, view.ids)
    return store


def _faiss_store(path, kind: str, view: Corpus, **kwargs) -> FAISSVectorStore:
    store = FAISSVectorStore(persist_directory=str(path), collection_name="scoped", index_type=kind, **kwargs)
    if view.ids:
        store.add_documents(view.texts, view.emb, view.metas, view.ids)
    return store


def _delete_some(store, view: Corpus, seed: int = 3) -> Corpus:
    """Delete ten whole documents, a few loose chunks and two chunks without a
    document id; return what is left."""
    rng = np.random.default_rng(seed)
    docs = view.documents
    whole = {docs[i] for i in rng.choice(len(docs), 10, replace=False)}
    rows = [r for r in range(len(view.ids)) if view.doc(r) in whole]
    rows += list(rng.choice(len(view.ids), 25, replace=False))
    rows += [r for r in range(len(view.ids)) if view.doc(r) is None][:2]
    gone = {view.ids[r] for r in rows}
    store.delete(sorted(gone))
    return view.without(gone)


STORES = ["database", "database-after-delete"] + [
    f"faiss-{kind}{variant}" for kind in ("flat", "hnsw", "ivf") for variant in ("", "-reloaded", "-after-delete")
]


@pytest.fixture(scope="module", params=STORES)
def loaded(request, corpus, tmp_path_factory):
    """(store, what it holds) for every store kind, fresh, reloaded and after a delete."""
    name: str = request.param
    if name.startswith("database"):
        request.getfixturevalue("database")
        store: Any = _database_store(corpus)
    else:
        kind = name.split("-")[1]
        path = tmp_path_factory.mktemp(name)
        store = _faiss_store(path, kind, corpus)
        if name.endswith("-reloaded"):
            store = FAISSVectorStore(persist_directory=str(path), collection_name="scoped")
            assert len(store) == len(corpus.ids)
    view = _delete_some(store, corpus) if name.endswith("-after-delete") else corpus
    return store, view


# --------------------------------------------------------------------------- #
# Scoped search on every store
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("kind", ["one", "three", "three_and_unknown", "half", "all_but_one"])
def test_scoped_search_returns_the_exact_top_k(loaded, kind):
    store, view = loaded
    scope = view.scope(kind)
    own_chunk = view.emb[view.rows_in(scope)[0]]  # a chunk of the scope finds itself first
    for query in [*view.queries, own_chunk]:
        _assert_exact(store.search(query, n_results=10, doc_ids=scope), view, query, scope, k=10)


def test_n_results_beyond_the_scope_returns_the_whole_scope(loaded):
    store, view = loaded
    scope = view.scope("three")
    size = len(view.rows_in(scope))
    for query in view.queries[:3]:
        got = store.search(query, n_results=10_000, doc_ids=scope)
        assert len(got["ids"]) == size
        _assert_exact(got, view, query, scope, k=size)


def test_empty_and_unknown_scopes_return_nothing(loaded):
    store, view = loaded
    scopes: List[Collection[str]] = [set(), frozenset(), [], (), {"no-such-document"}, ["no-such-document", "another"]]
    if view.deleted_docs:
        scopes.append(frozenset(view.deleted_docs))
    for scope in scopes:
        assert store.search(view.queries[0], n_results=10, doc_ids=scope) == EMPTY, scope


def test_chunks_without_a_document_id_are_never_in_scope(loaded):
    store, view = loaded
    orphans = [r for r in range(len(view.ids)) if view.doc(r) is None]
    everything = frozenset(view.documents)
    with_docs = len(view.rows_in(everything))
    for row in orphans[:3]:
        query = view.emb[row]  # the orphan itself would rank first without a scope
        for scope in (everything, everything | {None}):
            got = store.search(query, n_results=len(view.ids), doc_ids=scope)
            assert view.ids[row] not in got["ids"]
            assert all((m or {}).get("document_id") in everything for m in got["metadatas"])
            assert len(got["ids"]) == with_docs


def test_unscoped_search_is_unchanged(loaded):
    store, view = loaded
    for query in view.queries:
        got = store.search(query, n_results=10)
        if isinstance(store, FAISSVectorStore):
            # Straight from the index, as before: HNSW and IVF stay approximate here.
            sims, positions = store.index.search(np.asarray([query], dtype=np.float32), 10)
            assert got["ids"] == [view.ids[p] for p in positions[0] if p >= 0]
            assert got["distances"] == [float(1.0 - s) for s, p in zip(sims[0], positions[0]) if p >= 0]
        else:
            _assert_exact(got, view, query, None, k=10)


def test_concurrent_scoped_searches_match_serial_ones(loaded):
    """The API searches from a thread pool; reading vectors back must not race."""
    store, view = loaded
    rng = np.random.default_rng(11)
    docs = view.documents
    jobs = [
        (view.queries[i % len(view.queries)], frozenset(docs[j] for j in rng.choice(len(docs), 1 + i % 40, replace=False)))
        for i in range(160)
    ]
    expected = [store.search(q, n_results=10, doc_ids=s) for q, s in jobs]
    sample = view.ids[::50]
    vectors = store.get_embeddings(sample)

    def run(i: int):
        if i % 4 == 3:
            got = store.get_embeddings(sample)
            return got is None if vectors is None else np.array_equal(got, vectors)
        q, s = jobs[i]
        return store.search(q, n_results=10, doc_ids=s) == expected[i]

    with ThreadPoolExecutor(max_workers=8) as pool:
        assert all(pool.map(run, range(len(jobs))))


# --------------------------------------------------------------------------- #
# Ties
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("kind", ["database", "faiss-flat", "faiss-hnsw", "faiss-ivf"])
def test_tied_chunks_keep_ingestion_order(kind, request, tmp_path):
    """Chunks with the same vector tie exactly; a stable ranking keeps them in
    the order they were added. Query and vectors make every product exact."""
    view = _make_corpus(300, 30, seed=5)
    tied = [3, 17, 40, 41, 150, 299]
    emb = view.emb.copy()
    emb[tied] = np.eye(DIM, dtype=np.float32)[0]
    view = replace(view, emb=emb, metas=[{"document_id": f"doc-{r % 30:03d}"} for r in range(300)])
    if kind == "database":
        request.getfixturevalue("database")
        store: Any = _database_store(view)
    else:
        store = _faiss_store(tmp_path, kind.split("-")[1], view)
    scope = frozenset(view.doc(r) for r in tied) | {"doc-004", "doc-005"}
    got = store.search(np.eye(DIM, dtype=np.float32)[0], n_results=len(tied), doc_ids=scope)
    assert got["ids"] == [view.ids[r] for r in tied]
    assert got["distances"] == pytest.approx([0.0] * len(tied), abs=1e-6)


# --------------------------------------------------------------------------- #
# Database store: several instances on one database
# --------------------------------------------------------------------------- #


def test_two_database_stores_agree_after_either_writes(database, corpus):
    from src.database_store import DatabaseVectorStore

    first = replace(corpus, emb=corpus.emb[:800], ids=corpus.ids[:800], texts=corpus.texts[:800], metas=corpus.metas[:800])
    a = _database_store(first)
    b = DatabaseVectorStore()
    later = _make_corpus(200, 20, seed=9, prefix="later-")
    # More chunks of a document both already know, and new documents.
    later.metas[:5] = [{"document_id": first.documents[0]}] * 5
    view = first

    def agree(scopes: Sequence[Collection[str]]) -> None:
        for scope in scopes:
            for query in view.queries[:3]:
                got = a.search(query, n_results=10, doc_ids=scope)
                assert got == b.search(query, n_results=10, doc_ids=scope)
                if view.rows_in(scope).size:
                    _assert_exact(got, view, query, scope, k=10)
                else:
                    assert got == EMPTY

    agree([view.scope("one"), view.scope("half")])

    new_doc = later.documents[-1]
    assert new_doc.startswith("later-")

    a.add_documents(later.texts, later.emb, later.metas, later.ids)
    view = first.plus(later)
    b.reload()
    agree([{first.documents[0]}, {new_doc}, frozenset(later.documents) | {first.documents[5]}])

    gone = {cid for r, cid in enumerate(view.ids) if view.doc(r) in {new_doc, first.documents[5]}}
    b.delete(sorted(gone))
    view = view.without(gone)
    a.reload()
    agree([{new_doc}, {first.documents[5]}, frozenset(view.documents)])

    # A write reloads the whole table, so it also picks up the other one's write.
    extra = _make_corpus(30, 3, seed=10, prefix="extra-")
    more = _make_corpus(30, 3, seed=12, prefix="more-")
    b.add_documents(extra.texts, extra.emb, extra.metas, extra.ids)
    a.add_documents(more.texts, more.emb, more.metas, more.ids)
    view = view.plus(extra).plus(more)
    b.reload()
    agree([{"extra-doc-001"}, {"more-doc-002", "extra-doc-000"}, frozenset(view.documents)])


# --------------------------------------------------------------------------- #
# FAISS: indexes built from a recipe
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("factory", ["Flat", "HNSW16", "IVF8,Flat", "IVF8_HNSW16,Flat", "PQ8x4np,RFlat"])
def test_a_recipe_that_keeps_whole_vectors_is_exact_within_a_scope(corpus, tmp_path, factory):
    """However little of the library its own search looks at (here one IVF list)."""
    _faiss_store(tmp_path, "recipe", corpus, factory_string=factory, nprobe=1)
    store = FAISSVectorStore(persist_directory=str(tmp_path), collection_name="scoped")
    assert np.array_equal(store.get_embeddings(corpus.ids[::7]), corpus.emb[::7])
    for kind in ("one", "three", "half"):
        scope = corpus.scope(kind)
        for query in corpus.queries[:3]:
            _assert_exact(store.search(query, n_results=10, doc_ids=scope), corpus, query, scope, k=10)


def test_an_ivf_recipe_saved_without_its_direct_map_is_read_back_after_loading(corpus, tmp_path):
    saved = _faiss_store(tmp_path, "ivf", corpus, factory_string="IVF8,Flat", nprobe=1)
    saved.index.make_direct_map(False)
    saved._persist()
    store = FAISSVectorStore(persist_directory=str(tmp_path), collection_name="scoped")
    _assert_exact(store.search(corpus.queries[0], 10, corpus.scope("three")), corpus, corpus.queries[0], corpus.scope("three"), k=10)


# --------------------------------------------------------------------------- #
# FAISS: an IVF store with too few vectors to train
# --------------------------------------------------------------------------- #


def _assert_matches_brute_force(store: FAISSVectorStore, view: Corpus) -> None:
    """Unscoped and scoped searches are exact: the store is small enough to be
    searched exhaustively."""
    assert len(store) == len(view.ids)
    for query in view.queries[:3]:
        k = max(1, len(view.ids))
        got = store.search(query, n_results=k)
        if view.ids:
            _assert_exact(got, view, query, None, k=k)
            _assert_exact(store.search(query, n_results=3), view, query, None, k=3)
            scope = frozenset(view.documents[:1])
            _assert_exact(store.search(query, n_results=k, doc_ids=scope), view, query, scope, k=k)
        else:
            assert got == EMPTY
        for gone in view.deleted_docs[:2]:
            assert store.search(query, n_results=k, doc_ids={gone}) == EMPTY


@pytest.mark.parametrize("remaining", [15, 5, 1, 0])
def test_ivf_store_deletes_down_to_any_size(tmp_path, remaining):
    """Deleting rebuilds the index from the vectors that stay, the same way a
    first add of only those would; too few to train IVF must not fail."""
    full = _make_corpus(700, 70, seed=21)
    store = _faiss_store(tmp_path / "store", "ivf", full)
    keep = set(np.random.default_rng(remaining).choice(len(full.ids), remaining, replace=False))
    gone = {cid for r, cid in enumerate(full.ids) if r not in keep}
    store.delete(sorted(gone))
    view = full.without(gone)
    _assert_matches_brute_force(store, view)

    alone = _faiss_store(tmp_path / "alone", "ivf", view)
    assert type(store.index) is type(alone.index)
    for query in view.queries[:3]:
        for scope in (None, frozenset(view.documents[:2])):
            assert store.search(query, 5, scope) == alone.search(query, 5, scope)

    more = _make_corpus(3, 1, seed=22, prefix="more-")
    store.add_documents(more.texts, more.emb, more.metas, more.ids)
    view = view.plus(more)
    _assert_matches_brute_force(store, view)

    reloaded = FAISSVectorStore(persist_directory=str(tmp_path / "store"), collection_name="scoped")
    _assert_matches_brute_force(reloaded, view)
    assert reloaded.get_embeddings(view.ids) == pytest.approx(view.emb)


def test_ivf_store_trains_once_it_holds_enough_vectors(tmp_path):
    """A small IVF store is searched exactly; once it holds enough vectors to
    train its lists it becomes a real IVF index, and still reads vectors back."""
    small = _make_corpus(5, 2, seed=31)
    store = _faiss_store(tmp_path, "ivf", small)
    _assert_matches_brute_force(store, small)
    assert store.get_embeddings(small.ids) == pytest.approx(small.emb)

    big = _make_corpus(700, 70, seed=32, prefix="big-")
    store.add_documents(big.texts, big.emb, big.metas, big.ids)
    view = small.plus(big)
    assert type(store.index).__name__ == "IndexIVFFlat"
    assert store.get_embeddings(view.ids) == pytest.approx(view.emb)
    reloaded = FAISSVectorStore(persist_directory=str(tmp_path), collection_name="scoped")
    for current in (store, reloaded):
        for query in view.queries[:3]:
            for kind in ("one", "three", "half"):
                scope = view.scope(kind)
                _assert_exact(current.search(query, n_results=10, doc_ids=scope), view, query, scope, k=10)
