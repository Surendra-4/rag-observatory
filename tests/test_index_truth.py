"""
The index tools say what they do.

A recipe that validates can be built, and one that cannot be is refused with a
way out. A setting that is shown changes the answers. Someone with few passages
gets a full answer from every kind of index. Synthetic vectors on fixed seeds,
no models.
"""

from __future__ import annotations

import json
import math
from dataclasses import replace
from pathlib import Path
from typing import Any, Callable, Dict, List

import faiss
import numpy as np
import pytest

from src.bm25_retriever import BM25Retriever
from src.faiss_store import FAISSVectorStore
from src.hybrid_retriever import HybridRetriever
from src.indexing import (
    RECIPES,
    IndexManager,
    IndexProfile,
    IndexRegistry,
    benchmark_recipes,
    exact_neighbors,
    resolve_params,
    validate_recipe,
)
from src.indexing.benchmark import evaluate_store
from src.indexing.recipes import _FACTORY_TEMPLATES, store_arguments

DIM = 32
# These hold codes instead of the vectors, so their answers are approximate even within a scope.
COMPRESSED = {"pq", "ivf_pq", "hnsw_pq", "opq_ivf_pq", "multi_d_adc"}
SMALL: Dict[str, int] = {"M": 8, "nlist": 8, "nprobe": 4, "pq_nbits": 4}


@pytest.fixture(autouse=True)
def one_faiss_thread():
    """Several threads add to a graph in any order, and no two graphs come out the same."""
    threads = faiss.omp_get_max_threads()
    faiss.omp_set_num_threads(1)
    yield
    faiss.omp_set_num_threads(threads)


def _passages(n: int, questions: int = 50, dim: int = DIM, seed: int = 0):
    """Unit vectors in loose groups, as passages on a few topics are, and questions like them."""
    rng = np.random.default_rng(seed)
    topics = rng.standard_normal((30, dim))
    total = n + questions
    vectors = topics[rng.integers(0, len(topics), total)] + 0.9 * rng.standard_normal((total, dim))
    vectors = (vectors / np.linalg.norm(vectors, axis=1, keepdims=True)).astype(np.float32)
    return vectors[:n], vectors[n:]


def _ids(n: int) -> List[str]:
    return [f"p{i}" for i in range(n)]


def _enough(recipe: str, n: int) -> int:
    """``n`` passages, or fewer for the recipe that needs seconds per thousand to learn its rotation."""
    return min(n, 400) if recipe == "opq_ivf_pq" else n


@pytest.fixture
def build(tmp_path) -> Callable[..., Any]:
    """Build a recipe as the server does, and read it back from disk."""
    manager = IndexManager(registry=IndexRegistry(path=tmp_path / "registry.json"), indices_root=tmp_path / "named")

    def _build(recipe: str, vectors: np.ndarray, documents=None, **settings: int):
        name = f"index-{len(manager.registry.names())}"
        profile = IndexProfile(
            name=name, backend="faiss", index_type=recipe, embedding_model="none",
            vector_dimension=vectors.shape[1], build_params=settings, search_params=settings,
        )
        metadatas = None if documents is None else [{"document_id": d} for d in documents]
        manager.create_index(profile, [f"passage {i}" for i in range(len(vectors))], vectors, metadatas, _ids(len(vectors)))
        return manager.load_index(name)

    return _build


def _recall(store, vectors: np.ndarray, questions: np.ndarray, k: int = 10) -> float:
    ids = _ids(len(vectors))
    truth = [[ids[row] for row in rows] for rows in exact_neighbors(vectors, questions, k)]
    return evaluate_store(store, questions, truth, k)["recall_at_k"]


# --------------------------------------------------------------------------- #
# What validates can be built, and what cannot be is refused
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("settings", [{}, SMALL], ids=["defaults", "small"])
@pytest.mark.parametrize("n", [100, 255, 256, 400])
@pytest.mark.parametrize("recipe", list(RECIPES))
def test_a_recipe_validates_exactly_when_it_can_be_built(build, recipe, n, settings):
    vectors, questions = _passages(n)
    settings = {name: value for name, value in settings.items() if name in RECIPES[recipe].param_defaults()}
    if validate_recipe(recipe, settings, dim=DIM, n_vectors=n).ok:
        assert build(recipe, vectors, **settings).search(questions[0], n_results=5)["ids"]
    else:
        with pytest.raises(RuntimeError):
            build(recipe, vectors, **settings)


def test_a_rotation_is_refused_with_fewer_passages_than_dimensions(build):
    """FAISS does not raise there: it writes past its memory and the process dies."""
    settings = {"opq_m": 8, "pq_m": 8, "nlist": 8, "nprobe": 4}
    refused = validate_recipe("opq_ivf_pq", settings, dim=264, n_vectors=263)
    assert not refused.ok and "264 passages" in refused.errors[0]["message"]

    vectors, questions = _passages(264, dim=264)
    assert validate_recipe("opq_ivf_pq", settings, dim=264, n_vectors=264).ok
    assert build("opq_ivf_pq", vectors, **settings).search(questions[0], n_results=5)["ids"]


@pytest.mark.parametrize("recipe, settings, n, setting, advice", [
    ("ivf", {}, 50, "nlist", "Set nlist to 50 or less"),
    ("pq", {}, 200, "pq_nbits", "Set pq_nbits to 7 or less"),
    ("index_refine_flat", {"pq_nbits": 12}, 3000, "pq_nbits", "Set pq_nbits to 11 or less"),
    ("multi_d_adc", {}, 200, "recipe", "Choose Clusters + compressed (IVF-PQ)"),
    ("opq_ivf_pq", {}, 300, "recipe", "Choose Clusters + compressed (IVF-PQ)"),
    ("pq", {}, 1, "pq_nbits", "Choose Exact scan (Flat) or Graph (HNSW)"),
])
def test_a_refusal_says_what_to_do_about_it(recipe, settings, n, setting, advice):
    refused = validate_recipe(recipe, settings, dim=384, n_vectors=n)
    assert not refused.ok
    [error] = refused.errors
    assert error["field"] == setting
    assert advice in error["message"]
    assert len(error["message"]) <= 160 and "faiss::" not in error["message"]  # the interface cuts longer ones


def test_following_the_advice_works():
    assert validate_recipe("ivf", {"nlist": 50}, dim=384, n_vectors=50).ok
    assert validate_recipe("pq", {"pq_nbits": 7}, dim=384, n_vectors=200).ok
    assert validate_recipe("ivf_pq", {"nlist": 100, "pq_nbits": 7}, dim=384, n_vectors=200).ok
    assert validate_recipe("ivf_pq", {}, dim=384, n_vectors=300).ok


def test_a_graph_over_codes_is_refused_where_its_table_outgrows_the_memory():
    """FAISS keeps the distance between every two codes: 6 GB at 12 bits with 96 sub-quantizers."""
    allowed = validate_recipe("hnsw_pq", {"pq_nbits": 10, "pq_m": 96}, dim=384, n_vectors=70_000)
    assert allowed.estimate is not None and allowed.estimate.memory_bytes < 1e9
    refused = validate_recipe("hnsw_pq", {"pq_nbits": 12, "pq_m": 96}, dim=384, n_vectors=70_000)
    assert [e["field"] for e in refused.errors] == ["pq_nbits"]


def test_a_recipe_marked_unavailable_is_listed_and_refused_with_its_reason(monkeypatch):
    marked = replace(RECIPES["flat"], unavailable="This server cannot build it. Choose HNSW.")
    monkeypatch.setitem(RECIPES, "flat", marked)
    assert marked.to_dict()["unavailable"] == marked.unavailable
    refused = validate_recipe("flat", None, dim=384, n_vectors=2000)
    assert refused.errors == [{"field": "recipe", "message": marked.unavailable}]


def test_faiss_is_asked_about_the_similarity_the_index_will_use(monkeypatch):
    """FAISS has its multi-index for L2 distance only. A check that leaves the
    metric out asks about L2, and gets a yes to an index that then fails."""
    monkeypatch.setitem(_FACTORY_TEMPLATES, "flat", "IMI2x8,Flat")
    refused = validate_recipe("flat", None, dim=384, n_vectors=2000)
    assert not refused.ok and "faiss::" not in refused.errors[0]["message"]


def test_a_benchmark_leaves_out_what_validation_refuses_and_says_why(tmp_path):
    vectors, _ = _passages(200)
    skipped: List[Dict[str, str]] = []
    results = benchmark_recipes(vectors, ["flat", "pq", "multi_d_adc"], workdir=tmp_path, skipped=skipped)
    assert [r.recipe for r in results] == ["flat"]
    assert skipped == [
        {"recipe": recipe, "reason": validate_recipe(recipe, None, dim=DIM, n_vectors=200).errors[0]["message"]}
        for recipe in ("pq", "multi_d_adc")
    ]


def test_multi_d_adc_is_the_index_its_description_says(build):
    vectors, questions = _passages(600)
    own, twin = build("multi_d_adc", vectors), build("ivf_pq", vectors, pq_nbits=8)
    assert "same index as Clusters + compressed (IVF-PQ) at 8 bits" in RECIPES["multi_d_adc"].description
    for question in questions:
        assert own.search(question, n_results=10) == twin.search(question, n_results=10)


# --------------------------------------------------------------------------- #
# A setting that is shown has its effect
# --------------------------------------------------------------------------- #

TWO_VALUES = {
    "M": (4, 32), "efConstruction": (8, 200), "efSearch": (10, 200), "nlist": (8, 40), "nprobe": (1, 8),
    "pq_m": (4, 16), "pq_nbits": (3, 6), "opq_m": (2, 16), "k_factor": (1, 8),
}
# Everything else is held at values low enough to leave room for a difference.
OTHERS = {"M": 4, "efConstruction": 40, "efSearch": 10, "nlist": 40, "nprobe": 4, "pq_m": 8, "pq_nbits": 6, "opq_m": 8}


@pytest.mark.parametrize("recipe, setting", [(r, p.name) for r, spec in RECIPES.items() for p in spec.params])
def test_every_setting_shown_changes_the_answers(build, recipe, setting):
    vectors, questions = _passages(_enough(recipe, 1500), questions=200)
    # A graph over a few cells finds the nearest of them however sparse it is.
    others = {**OTHERS, "nlist": 1000} if recipe == "ivf_hnsw" else OTHERS

    def answers(value: int) -> List[List[str]]:
        store = build(recipe, vectors, **{**others, setting: value})
        return [store.search(q, n_results=10)["ids"] for q in questions]

    low, high = TWO_VALUES[setting]
    assert answers(low) != answers(high)


def test_a_graph_built_with_a_deeper_search_finds_more(build, tmp_path):
    vectors, questions = _passages(3000)
    shallow = {"M": 4, "efSearch": 10, "efConstruction": 8}
    deep = {**shallow, "efConstruction": 200}
    for recipe, codes in (("hnsw", {}), ("hnsw_pq", {"pq_m": 16})):
        found = [_recall(build(recipe, vectors, **codes, **s), vectors, questions) for s in (shallow, deep)]
        assert found[1] > found[0] + 0.1, recipe

    measured = [
        benchmark_recipes(vectors, ["hnsw"], workdir=tmp_path / str(i), queries=questions, params={"hnsw": s})[0].recall_at_k
        for i, s in enumerate((shallow, deep))
    ]
    assert measured[1] > measured[0] + 0.1


def test_a_graph_over_short_codes_keeps_its_links_at_the_defaults(build):
    """A deeper build leaves about four of 40. Over 3,000 real passages the
    recall was then 0.45, and 0.58 at the defaults."""
    vectors, _ = _passages(1000, dim=384)

    def links(**settings: int) -> float:
        neighbors = faiss.vector_to_array(build("hnsw_pq", vectors, **settings).index.hnsw.neighbors)
        return (neighbors >= 0).sum() / len(vectors)

    assert links() > 5 * links(efConstruction=200)


def test_the_exact_second_look_finds_what_the_codes_lost(build):
    vectors, questions = _passages(1500)
    codes = {"pq_m": 4, "pq_nbits": 6}
    plain = _recall(build("pq", vectors, **codes), vectors, questions)
    assert _recall(build("index_refine_flat", vectors, **codes), vectors, questions) > plain + 0.2  # at its default
    assert _recall(build("index_refine_flat", vectors, **codes, k_factor=1), vectors, questions) == plain


def test_an_index_saved_before_it_had_a_second_look_gets_the_default_one(build):
    vectors, _ = _passages(400)
    folder = Path(build("index_refine_flat", vectors, k_factor=1).persist_directory)
    saved = json.loads((folder / "index.json").read_text())
    del saved["refine_k_factor"]
    (folder / "index.json").write_text(json.dumps(saved))
    defaults = store_arguments("index_refine_flat", resolve_params("index_refine_flat", None))
    assert FAISSVectorStore(str(folder), "index", **defaults).index.k_factor == 4


@pytest.mark.parametrize("recipe", ["ivf", "ivf_hnsw"])
def test_looking_in_every_cell_finds_everything(build, recipe):
    vectors, questions = _passages(1500)
    everything = build(recipe, vectors, nlist=200, nprobe=200, M=4)
    assert _recall(everything, vectors, questions) == 1.0


@pytest.mark.parametrize("recipe", sorted(COMPRESSED | {"index_refine_flat"}))
def test_no_build_time_goes_into_codes_that_are_never_used(recipe):
    """FAISS by default reorders PQ codes for a filter that no search here turns
    on, which takes 20 to 30 seconds whatever the size of the library."""
    factory = validate_recipe(recipe, None, dim=384, n_vectors=1000).factory_string
    index = faiss.index_factory(384, factory, faiss.METRIC_INNER_PRODUCT)
    codes = faiss.try_extract_index_ivf(index) or getattr(index, "storage", None) or getattr(index, "base_index", index)
    assert faiss.downcast_index(codes).do_polysemous_training is False


# --------------------------------------------------------------------------- #
# Searches limited to some documents
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("recipe", list(RECIPES))
def test_someone_with_few_passages_gets_a_full_answer(build, recipe):
    """Searching as an account does once an index is live: through the retriever, over its own documents."""
    n = _enough(recipe, 1500)
    vectors, questions = _passages(n, questions=30)
    owner = np.array(["everyone else"] * n, dtype=object)
    order = np.random.default_rng(1).permutation(n)
    sizes = {"five": 5, "twenty": 20, "hundred": 100}
    taken = 0
    for name, size in sizes.items():
        owner[order[taken:taken + size]] = name
        taken += size
    records = [{"text": f"passage {i}", "chunk_id": f"p{i}", "metadata": {"document_id": o}} for i, o in enumerate(owner)]
    retriever = HybridRetriever(
        None, build(recipe, vectors, documents=list(owner)), BM25Retriever(corpus=records), chunk_ids=frozenset(_ids(n)),
    )

    for name, size in sizes.items():
        own = np.flatnonzero(owner == name)
        for question in questions:
            found, _ = retriever.nearest(question, 10, {name})
            assert len(found["ids"]) == min(10, size)
            assert {m["document_id"] for m in found["metadatas"]} == {name}
            if recipe not in COMPRESSED:
                nearest = own[np.argsort(-(vectors[own] @ question), kind="stable")[:10]]
                assert found["ids"] == [f"p{row}" for row in nearest]


@pytest.mark.parametrize("recipe", list(RECIPES))
def test_a_scope_of_everything_is_answered_as_no_scope_is(build, recipe):
    """With every cell and the whole graph looked at, limiting a search to all
    documents gives the index's own answer: the same passages at the same distances."""
    n = _enough(recipe, 1000)
    vectors, questions = _passages(n, questions=20)
    store = build(recipe, vectors, documents=["all"] * n, nlist=8, nprobe=8, efSearch=1000, k_factor=1000)
    for question in questions:
        own = store.search(question, n_results=10)
        scoped = store.search(question, n_results=10, doc_ids={"all"})
        assert scoped["distances"] == pytest.approx(own["distances"], abs=1e-5)


def test_a_scoped_search_rotates_the_question_and_not_every_passage(build, monkeypatch):
    """OPQ keeps its vectors rotated, and FAISS rotates them back one by one: 130 ms for 1,000 passages."""
    vectors, questions = _passages(400)
    store = build("opq_ivf_pq", vectors, documents=["all"] * 400)
    monkeypatch.setattr(faiss.IndexPreTransform, "reconstruct_batch", None)
    assert len(store.search(questions[0], n_results=10, doc_ids={"all"})["ids"]) == 10


@pytest.mark.parametrize("recipe", list(RECIPES))
def test_nearer_passages_have_smaller_distances(build, recipe):
    vectors, questions = _passages(_enough(recipe, 1000), questions=20)
    store = build(recipe, vectors)
    for question in questions:
        found = store.search(question, n_results=10)
        assert found["distances"] == sorted(found["distances"])
        true = [1 - float(vectors[int(cid[1:])] @ question) for cid in found["ids"]]
        assert found["distances"] == pytest.approx(true, abs=0.3)


def test_validation_warns_when_a_search_looks_at_too_few_passages():
    def says_it(n: int, **settings: int) -> bool:
        warnings = validate_recipe("ivf", settings, dim=384, n_vectors=n).warnings
        return any("fewer results than asked for" in w for w in warnings)

    assert says_it(100)                          # 8 of 100 cells hold about 8 of the 100 passages
    assert says_it(1000, nprobe=1)               # about 10
    assert not says_it(1000)                     # about 80
    assert not says_it(100, nlist=8, nprobe=4)   # about 50


# --------------------------------------------------------------------------- #
# The memory estimate
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("recipe", list(RECIPES))
def test_the_memory_estimate_is_near_what_the_index_takes(build, recipe):
    n = _enough(recipe, 1000)
    vectors, _ = _passages(n, questions=0)
    index = build(recipe, vectors).index
    taken = faiss.serialize_index(index).nbytes
    if recipe == "hnsw_pq":  # its table of distances between codes is not saved, but worked out again on loading
        taken += faiss.downcast_index(index.storage).pq.sdc_table.size() * 4
    estimate = validate_recipe(recipe, None, dim=DIM, n_vectors=n).estimate
    assert estimate is not None
    assert math.isclose(estimate.memory_bytes, taken, rel_tol=0.1)
