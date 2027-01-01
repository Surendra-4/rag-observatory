"""A member's vector search is scored from their own passages' vectors.

A search limited to some documents reads those documents' vectors back from
the store once, keeps them (within a cap on bytes), and scores them exactly
itself. So how long a member's search takes depends on what they may read,
not on how much other people have stored, and the stores' own scoped search,
which looks at the whole library, is never used for it. Everything here is
compared with a brute-force answer over the same vectors, and with each
store's own scoped search.
"""

from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any, Collection, Dict, List, Optional

import numpy as np
import pytest

from src.bm25_retriever import BM25Retriever
from src.config import PROJECT_ROOT, reset_settings_cache
from src.db.session import init_db, reset_engine
from src.hybrid_retriever import HybridRetriever
from src.rag_pipeline import NO_FILTER, Library, RAGPipeline

DIM = 32
N_CHUNKS = 1500
N_DOCS = 120
K = 10
# Rows that hold one and the same passage, in different documents and across ingestion order.
DUPLICATES = [11, 140, 141, 600, 1003, 1498]

needs_onnx = pytest.mark.skipif(
    not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists(), reason="run scripts/fetch_models.py first",
)


# --------------------------------------------------------------------------- #
# A corpus, its stores, and brute-force answers
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class Corpus:
    emb: np.ndarray
    ids: List[str]
    texts: List[str]
    metas: List[Dict[str, Any]]
    queries: np.ndarray

    def doc(self, row: int) -> Optional[str]:
        return self.metas[row].get("document_id")

    @property
    def documents(self) -> List[str]:
        return list(dict.fromkeys(d for d in map(self.doc, range(len(self.ids))) if d is not None))

    def rows_in(self, scope: Collection[str]) -> np.ndarray:
        return np.array([r for r in range(len(self.ids)) if self.doc(r) in scope], dtype=int)

    def records(self) -> List[Dict[str, Any]]:
        return [{"text": t, "chunk_id": c, "metadata": m} for t, c, m in zip(self.texts, self.ids, self.metas)]

    def scope(self, kind: str) -> Collection[str]:
        docs = self.documents
        return {
            "one": frozenset({docs[7]}),
            "three": [docs[3], docs[len(docs) // 2], docs[-1]],  # any collection, not only sets
            "with_unknown": frozenset({docs[3], docs[60], "no-such-document"}),
            "half": frozenset(docs[::2]),
            "everything": frozenset(docs),
            "duplicates": frozenset(self.doc(r) for r in DUPLICATES) | {docs[5]},
        }[kind]


def _make_corpus(seed: int = 20261219) -> Corpus:
    rng = np.random.default_rng(seed)
    owner = np.concatenate([np.arange(N_DOCS), rng.integers(0, N_DOCS, N_CHUNKS - N_DOCS)])
    rng.shuffle(owner)
    metas: List[Dict[str, Any]] = [{"document_id": f"doc-{d:03d}"} for d in owner]
    for row in range(5, N_CHUNKS, 97):  # chunks without a document id are in no scope
        metas[row] = {}
    emb = rng.standard_normal((N_CHUNKS, DIM)).astype(np.float32)
    emb /= np.linalg.norm(emb, axis=1, keepdims=True)
    texts = [f"passage number {i} about topic {i % 17}" for i in range(N_CHUNKS)]
    for row in DUPLICATES:  # the same passage added to several documents: the same vector, an exact tie
        emb[row], texts[row] = emb[DUPLICATES[0]], texts[DUPLICATES[0]]
    for row in DUPLICATES[1:]:
        assert metas[row].get("document_id") not in (None, metas[DUPLICATES[0]].get("document_id"))
    queries = rng.standard_normal((5, DIM)).astype(np.float32)
    queries /= np.linalg.norm(queries, axis=1, keepdims=True)
    return Corpus(emb, [f"chunk-{i:04d}" for i in range(N_CHUNKS)], texts, metas, queries)


def _brute_force(corpus: Corpus, query: np.ndarray, scope: Collection[str], k: int, space: str):
    """The true top-``k`` (ids, distances) within ``scope``; ties keep ingestion order."""
    rows = corpus.rows_in(scope)
    vectors, q = corpus.emb[rows].astype(np.float64), query.astype(np.float64)
    distances = ((vectors - q) ** 2).sum(axis=1) if space == "l2" else 1.0 - vectors @ q
    order = np.argsort(distances, kind="stable")[:k]
    # Guard the test data, not the code: only exact ties may be closer than float32 can tell apart.
    edge = np.sort(distances)[: k + 1]
    assert all(gap == 0 or gap > 1e-6 for gap in np.diff(edge)), "test data has a near tie; pick another seed"
    return [corpus.ids[rows[i]] for i in order], [float(distances[i]) for i in order]


@pytest.fixture(scope="module")
def corpus() -> Corpus:
    return _make_corpus()


@pytest.fixture(scope="module")
def database(tmp_path_factory):
    path = tmp_path_factory.mktemp("scope_db") / "chunks.db"
    with pytest.MonkeyPatch.context() as mp:
        mp.setenv("DATABASE_URL", f"sqlite:///{path}")
        reset_settings_cache()
        reset_engine()
        init_db()
        yield
    reset_settings_cache()
    reset_engine()


def _store(kind: str, corpus: Corpus, path, request) -> Any:
    if kind == "database":
        request.getfixturevalue("database")
        from src.database_store import DatabaseVectorStore

        store: Any = DatabaseVectorStore()
        store.replace_documents(corpus.texts, corpus.emb, corpus.metas, corpus.ids)
        return store
    if kind == "chromadb":
        from src.vector_store import VectorStore

        store = VectorStore(persist_directory=str(path), collection_name="scope")
    else:
        from src.faiss_store import FAISSVectorStore

        index_type, _, factory = kind.removeprefix("faiss-").partition(":")
        store = FAISSVectorStore(persist_directory=str(path), collection_name="scope", index_type=index_type,
                                 factory_string=factory or None)
    store.add_documents(corpus.texts, corpus.emb, corpus.metas, corpus.ids)
    return store


def _retriever(store: Any, corpus: Corpus) -> HybridRetriever:
    """The retriever of a library holding ``corpus``, as the pipeline builds it."""
    return HybridRetriever(None, store, BM25Retriever(corpus=corpus.records()), chunk_ids=frozenset(corpus.ids))


STORES = ["database", "faiss-flat", "faiss-hnsw", "chromadb"]


@pytest.fixture(scope="module", params=STORES)
def loaded(request, corpus, tmp_path_factory):
    store = _store(request.param, corpus, tmp_path_factory.mktemp(request.param), request)
    return request.param, store


def _space(kind: str) -> str:
    return "l2" if kind == "chromadb" else "ip"  # ChromaDB's collections measure squared L2


class _Spy:
    """Counts the calls of one method of an object, and can slow it down."""

    def __init__(self, monkeypatch, target: Any, name: str, delay: float = 0.0, result: Any = "call"):
        self.calls: List[Any] = []
        self._lock = threading.Lock()
        real = getattr(target, name)

        def spy(*args, **kwargs):
            with self._lock:
                self.calls.append((args, kwargs))
            time.sleep(delay)
            return real(*args, **kwargs) if result == "call" else result

        monkeypatch.setattr(target, name, spy)


# --------------------------------------------------------------------------- #
# Exact, and the same as each store
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("kind", ["one", "three", "with_unknown", "half", "everything", "duplicates"])
def test_a_scoped_search_is_exact_and_never_asks_the_store_to_search(loaded, corpus, kind, monkeypatch):
    name, store = loaded
    retriever = _retriever(store, corpus)
    searched = _Spy(monkeypatch, store, "search")
    scope = corpus.scope(kind)
    own = corpus.emb[corpus.rows_in(scope)[0]]  # a chunk of the scope finds itself first
    row_of = {cid: r for r, cid in enumerate(corpus.ids)}
    for query in [*corpus.queries, own]:
        got = retriever.nearest(query, K, scope)[0]
        want_ids, want_distances = _brute_force(corpus, query, scope, K, _space(name))
        assert got["ids"] == want_ids
        assert got["distances"] == pytest.approx(want_distances, abs=1e-5)
        assert got["documents"] == [corpus.texts[row_of[c]] for c in got["ids"]]
        assert got["metadatas"] == [corpus.metas[row_of[c]] for c in got["ids"]]
    assert searched.calls == []


def test_it_returns_what_the_stores_own_scoped_search_returns(loaded, corpus):
    """The database store and FAISS search a scope exactly themselves: the same
    ids, order, distances and passages. ChromaDB's filtered search is
    approximate: the new answer is never worse, and agrees wherever it is right."""
    name, store = loaded
    retriever = _retriever(store, corpus)
    for kind in ("one", "three", "with_unknown", "half", "everything", "duplicates"):
        scope = corpus.scope(kind)
        for query in corpus.queries:
            ours = retriever.nearest(query, K, scope)[0]
            want = _brute_force(corpus, query, scope, K, _space(name))[0]
            try:
                theirs = store.search(query, n_results=K, doc_ids=scope)
            except Exception:  # an approximate index may give up on a small scope
                assert name == "chromadb"
                theirs = {"ids": [], "distances": [], "documents": []}
            if name != "chromadb":
                assert ours["ids"] == theirs["ids"] and ours["documents"] == theirs["documents"]
                assert ours["metadatas"] == theirs["metadatas"]
                assert ours["distances"] == pytest.approx(theirs["distances"], abs=1e-6)
                continue
            recall = len(set(theirs["ids"]) & set(want)) / len(want)
            assert ours["ids"] == want  # recall 1, so never below the store's
            if recall == 1.0:
                assert theirs["ids"] == want
            mine = dict(zip(ours["ids"], ours["distances"]))
            assert [mine[c] for c in theirs["ids"] if c in mine] == pytest.approx(
                [d for c, d in zip(theirs["ids"], theirs["distances"]) if c in mine], abs=1e-5)


def test_tied_passages_keep_ingestion_order(loaded, corpus):
    name, store = loaded
    retriever = _retriever(store, corpus)
    scope = corpus.scope("duplicates")
    got = retriever.nearest(corpus.emb[DUPLICATES[0]], len(DUPLICATES), scope)[0]
    assert got["ids"] == [corpus.ids[r] for r in DUPLICATES]
    assert len(set(got["distances"])) == 1  # an exact tie, not a near one
    if name != "chromadb":
        assert store.search(corpus.emb[DUPLICATES[0]], n_results=len(DUPLICATES), doc_ids=scope)["ids"] == got["ids"]


def test_an_empty_or_unknown_scope_finds_nothing(loaded, corpus):
    _, store = loaded
    retriever = _retriever(store, corpus)
    for scope in (set(), [], frozenset({"no-such-document"})):
        assert retriever.nearest(corpus.queries[0], K, scope) == (
            {"documents": [], "distances": [], "metadatas": [], "ids": []}, False)


# --------------------------------------------------------------------------- #
# When the store cannot give the vectors back
# --------------------------------------------------------------------------- #


def test_an_index_that_keeps_no_exact_vectors_answers_as_before(corpus, tmp_path, request, monkeypatch):
    """A named index built from a recipe may keep its vectors compressed: the
    store's own scoped search answers, as it always has."""
    store = _store("faiss-flat:SQ8", corpus, tmp_path, request)
    assert store.get_embeddings(corpus.ids[:3]) is None
    retriever = _retriever(store, corpus)
    searched = _Spy(monkeypatch, store, "search")
    for kind in ("three", "half"):
        scope = corpus.scope(kind)
        assert retriever.nearest(corpus.queries[0], K, scope) == (store.search(corpus.queries[0], n_results=K, doc_ids=scope), True)
    assert len(searched.calls) == 4 and not retriever._scopes


def test_a_store_that_gives_nothing_back_is_searched_itself(corpus, request, monkeypatch):
    store = _store("database", corpus, None, request)
    retriever = _retriever(store, corpus)
    _Spy(monkeypatch, store, "get_embeddings", result=None)
    scope = corpus.scope("three")
    assert retriever.nearest(corpus.queries[1], K, scope) == (store.search(corpus.queries[1], n_results=K, doc_ids=scope), True)
    assert not retriever._scopes and retriever._scope_bytes == 0


# --------------------------------------------------------------------------- #
# What is kept between searches
# --------------------------------------------------------------------------- #


def _scope_bytes(corpus: Corpus, scope: Collection[str]) -> int:
    rows = len(corpus.rows_in(scope))
    return rows * 8 + rows * DIM * 4  # row numbers and vectors (the database store needs no norms)


def test_what_is_kept_never_exceeds_the_cap_and_the_oldest_goes_first(corpus, request, monkeypatch):
    store = _store("database", corpus, None, request)
    retriever = _retriever(store, corpus)
    reads = _Spy(monkeypatch, store, "get_embeddings")
    # Four documents of the same size, so that the cap holds exactly two of them.
    by_size: Dict[int, List[str]] = {}
    for doc in corpus.documents:
        by_size.setdefault(len(corpus.rows_in({doc})), []).append(doc)
    a, b, c, d = (frozenset({doc}) for doc in next(docs for docs in by_size.values() if len(docs) >= 4)[:4])
    retriever.scope_vector_bytes = 2 * _scope_bytes(corpus, a)

    def search(scope):
        retriever.nearest(corpus.queries[0], K, scope)
        assert retriever._scope_bytes == sum(s.nbytes for s in retriever._scopes.values()) <= retriever.scope_vector_bytes

    for scope in (a, b, c):  # the third does not fit beside the first two: the first goes
        search(scope)
    assert list(retriever._scopes) == [b, c]
    search(b)  # used again: now the newest
    search(d)
    assert list(retriever._scopes) == [b, d]
    search(b)
    search(d)
    assert len(reads.calls) == 4  # a, b, c, d read once each; kept ones are not read again


def test_a_scope_too_big_to_keep_is_still_answered_exactly_and_never_by_the_store(corpus, request, monkeypatch):
    store = _store("database", corpus, None, request)
    retriever = _retriever(store, corpus)
    scope = corpus.scope("half")
    retriever.scope_vector_bytes = _scope_bytes(corpus, scope) - 1
    searched, reads = _Spy(monkeypatch, store, "search"), _Spy(monkeypatch, store, "get_embeddings")
    for query in corpus.queries[:2]:
        assert retriever.nearest(query, K, scope)[0]["ids"] == _brute_force(corpus, query, scope, K, "ip")[0]
    assert (searched.calls, len(reads.calls), retriever._scope_bytes) == ([], 2, 0)  # read for each search, kept for none


def test_parallel_searches_read_each_scope_once_and_agree_with_brute_force(corpus, request, monkeypatch):
    store = _store("database", corpus, None, request)
    retriever = _retriever(store, corpus)
    reads = _Spy(monkeypatch, store, "get_embeddings", delay=0.05)  # slow, so searches of a new scope overlap
    docs = corpus.documents
    scopes = [frozenset(docs[i::4]) for i in range(4)]
    jobs = [(scopes[i % 4], corpus.queries[i % 5]) for i in range(64)]

    def run(job):
        scope, query = job
        return retriever.nearest(query, K, scope)[0]["ids"] == _brute_force(corpus, query, scope, K, "ip")[0]

    with ThreadPoolExecutor(max_workers=16) as pool:
        assert all(pool.map(run, jobs))
    assert len(reads.calls) == 4

    # With room for one scope only, they push each other out all the time: still right, never torn.
    retriever = _retriever(store, corpus)
    retriever.scope_vector_bytes = max(_scope_bytes(corpus, s) for s in scopes)
    with ThreadPoolExecutor(max_workers=16) as pool:
        assert all(pool.map(run, jobs))
    assert retriever._scopes
    assert retriever._scope_bytes == sum(s.nbytes for s in retriever._scopes.values()) <= retriever.scope_vector_bytes
    assert not retriever._reading


# --------------------------------------------------------------------------- #
# Who gets a scope
# --------------------------------------------------------------------------- #


def test_an_account_is_always_given_a_scope_when_sign_in_is_required():
    # As a server with accounts makes it: the files without an owner are the admin's alone.
    accounts = {"reads_unowned": lambda viewer: viewer == "admin"}
    lib = Library(store=None, documents={  # type: ignore[arg-type]
        "old": {"owner_id": None}, "anns": {"owner_id": "ann"}, "admins": {"owner_id": "admin"},
    }, **accounts)
    alone = Library(store=None, documents={"anns": {"owner_id": "ann"}}, **accounts)  # type: ignore[arg-type]

    # Ann, who can read every document there is, is searched within them all the same.
    assert alone.readable("ann", sign_in_required=True) == {"anns"}
    assert alone.readable("ann", ["anns"], sign_in_required=True) == {"anns"}
    # A member reads their own; the admin also what has no owner.
    assert lib.readable("ann", sign_in_required=True) == {"anns"}
    assert lib.readable("admin", sign_in_required=True) == {"old", "admins"}
    # No account reads nothing, and NO_FILTER (index lab, benchmarks) everything.
    assert lib.readable(None, sign_in_required=True) == frozenset()
    assert lib.readable(NO_FILTER, sign_in_required=True) is None

    # An open server, where files without an owner are everyone's and there is one trusted user: no filter when there is
    # nothing to leave out.
    everyones = {"reads_unowned": lambda viewer: True}
    open_ = Library(store=None, documents={"shared": {"owner_id": None}, "anns": {"owner_id": "ann"}}, **everyones)  # type: ignore[arg-type]
    assert open_.readable("ann") is None and open_.readable(None) == {"shared"}
    assert open_.readable(NO_FILTER) is None
    assert Library(store=None, documents={"shared": {"owner_id": None}}, **everyones).readable(None) is None  # type: ignore[arg-type]
    # A library that does not say whose such a file is gives it to nobody.
    assert Library(store=None, documents={"shared": {"owner_id": None}}).readable("ann") == frozenset()  # type: ignore[arg-type]


@pytest.fixture
def onnx_env(tmp_path, monkeypatch):
    """Models that need no PyTorch, so FAISS may load in any order with them."""
    monkeypatch.setenv("RAG_EMBEDDER__ENGINE", "onnx")
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(tmp_path))
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/app.db")
    reset_settings_cache()
    reset_engine()
    yield monkeypatch
    reset_settings_cache()
    reset_engine()


def _pipeline(tmp_path, monkeypatch, backend: str, *, required: bool) -> RAGPipeline:
    monkeypatch.setenv("RAG_AUTH__REQUIRED", "true" if required else "false")
    monkeypatch.setenv("RAG_AUTH__JWT_SECRET", "t" * 48)
    if backend == "database":
        monkeypatch.setenv("RAG_STORAGE", "database")
    else:
        monkeypatch.setenv("RAG_VECTOR_STORE__BACKEND", backend)
    reset_settings_cache()
    reset_engine()
    if backend == "database":
        init_db()
    return RAGPipeline(index_dir=str(tmp_path / "idx"))


PENGUINS = "Penguins live in Antarctica and eat fish and krill."
CAMELS = "Camels live in deserts and store fat in their humps."
OTTERS = "Otters live in rivers and use stones as tools."


@needs_onnx
@pytest.mark.parametrize("backend", ["chromadb", "faiss", "database"])
def test_a_members_search_never_asks_the_store_and_finds_what_it_did(tmp_path, onnx_env, backend):
    rag = _pipeline(tmp_path, onnx_env, backend, required=True)
    rag.ingest_documents([PENGUINS, CAMELS], metadatas=[{"document_name": "Penguins"}, {"document_name": "Camels"}],
                         owner_id="ann")
    everyone = [r["chunk_id"] for r in rag.search("where do penguins live", k=2, viewer=NO_FILTER)]

    def spies():
        store = rag._library.store
        return _Spy(onnx_env, store, "search"), [_Spy(onnx_env, store, "_rows_in_scope")] if hasattr(store, "_rows_in_scope") else []

    # Ann can read every document there is, and is searched within them: the same passages, in the same order.
    searched, rows_in_scope = spies()
    assert [r["chunk_id"] for r in rag.search("where do penguins live", k=2, viewer="ann")] == everyone
    assert searched.calls == [] and all(spy.calls == [] for spy in rows_in_scope)
    rag.ingest_documents([OTTERS], metadatas=[{"document_name": "Otters"}], reset=False, owner_id="bob")
    searched, rows_in_scope = spies()
    assert [r["metadata"]["document_name"] for r in rag.search("rivers", k=3, viewer="ann")] in (
        ["Penguins", "Camels"], ["Camels", "Penguins"])
    assert searched.calls == [] and all(spy.calls == [] for spy in rows_in_scope)

    # Index lab, benchmarks and other internal callers still search the whole store.
    assert {r["metadata"]["document_name"] for r in rag.search("rivers", k=3, viewer=NO_FILTER)} == {"Penguins", "Camels", "Otters"}
    assert [c[1].get("doc_ids") for c in searched.calls] == [None]


@needs_onnx
def test_an_open_server_searches_without_a_filter_as_before(tmp_path, onnx_env):
    rag = _pipeline(tmp_path, onnx_env, "faiss", required=False)
    rag.ingest_documents([PENGUINS, CAMELS], owner_id="ann")
    searched = _Spy(onnx_env, rag._library.store, "search")
    rag.search("where do penguins live", k=2, viewer="ann")
    assert [c[1].get("doc_ids") for c in searched.calls] == [None]


@needs_onnx
def test_nothing_kept_outlives_the_library_it_was_read_from(tmp_path, onnx_env):
    """A retriever serves one library: adding or removing a file, or switching
    to a named index, makes a new one, which reads what it needs afresh."""
    rag = _pipeline(tmp_path, onnx_env, "chromadb", required=True)
    rag.ingest_documents([PENGUINS], metadatas=[{"document_name": "Penguins"}], owner_id="ann")
    rag.ingest_documents([CAMELS], metadatas=[{"document_name": "Camels"}], reset=False, owner_id="bob")
    names = lambda query: [r["metadata"]["document_name"] for r in rag.search(query, k=5, viewer="ann")]  # noqa: E731

    assert names("rivers") == ["Penguins"]
    first = rag._library.retriever
    assert len(first._scopes) == 1

    rag.ingest_documents([OTTERS], metadatas=[{"document_name": "Otters"}], reset=False, owner_id="ann")
    assert rag._library.retriever is not first and not rag._library.retriever._scopes
    assert names("rivers") == ["Otters", "Penguins"]  # the new file is in Ann's scope at once

    otters = next(d["doc_id"] for d in rag.documents("ann") if d["document_name"] == "Otters")
    rag.delete_documents([otters])
    assert names("rivers") == ["Penguins"]

    # A named index (FAISS, from the same vectors) answers with a retriever of its own.
    from src.faiss_store import FAISSVectorStore

    records = rag._library.records
    named = FAISSVectorStore(persist_directory=str(tmp_path / "named"), collection_name="lab", index_type="flat")
    named.add_documents([r["text"] for r in records], rag._library.store.get_embeddings([r["chunk_id"] for r in records]),
                        [r["metadata"] for r in records], [r["chunk_id"] for r in records])
    before = rag._library.retriever
    rag.activate_named_index("lab", named)
    reads = _Spy(onnx_env, named, "get_embeddings")
    assert rag._library.retriever is not before and not rag._library.retriever._scopes
    assert names("rivers") == ["Penguins"]
    assert len(reads.calls) == 1  # read from the named index, not taken from the old retriever
    rag.activate_default_index()
    assert not rag._library.retriever._scopes
