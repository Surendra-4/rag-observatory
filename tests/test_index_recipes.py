"""
Tests for FAISS recipe validation/estimation and recipe-driven
index construction through IndexManager. Synthetic vectors only — no models.
"""

from __future__ import annotations

import re
import threading
import time

import numpy as np
import pytest

from src.indexing import (
    RECIPES,
    IndexManager,
    IndexProfile,
    IndexRegistry,
    build_factory_string,
    list_recipes,
    resolve_params,
    validate_recipe,
)
from src.indexing.recipes import RecipeError, estimate

# --------------------------------------------------------------------------- #
# Catalog
# --------------------------------------------------------------------------- #


def test_catalog_has_these_ten_recipes():
    assert set(RECIPES) == {
        "flat", "hnsw", "ivf", "pq",                       # basic
        "ivf_pq", "ivf_hnsw", "hnsw_pq", "opq_ivf_pq",     # advanced
        "index_refine_flat", "multi_d_adc",
    }


def test_basic_advanced_split():
    basic = {r.id for r in list_recipes("basic")}
    advanced = {r.id for r in list_recipes("advanced")}
    assert basic == {"flat", "hnsw", "ivf", "pq"}
    assert "opq_ivf_pq" in advanced
    assert basic.isdisjoint(advanced)


def test_unknown_recipe_raises():
    with pytest.raises(RecipeError):
        resolve_params("nope", {})


# --------------------------------------------------------------------------- #
# Every recipe constructs in real FAISS at a realistic dim
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("recipe_id", list(RECIPES.keys()))
def test_every_recipe_constructs(recipe_id):
    v = validate_recipe(recipe_id, None, dim=384, n_vectors=2000)
    assert v.ok, f"{recipe_id} failed: {v.errors}"
    assert v.factory_string
    assert v.estimate is not None
    assert v.estimate.memory_bytes > 0


# --------------------------------------------------------------------------- #
# Validation: illegal combinations + dimension divisibility + training reqs
# --------------------------------------------------------------------------- #


def test_pq_m_must_divide_dimension():
    # 100 is not divisible by 8.
    v = validate_recipe("pq", {"pq_m": 8}, dim=100)
    assert not v.ok
    assert any(e["field"] == "pq_m" for e in v.errors)


def test_pq_m_divides_ok():
    v = validate_recipe("pq", {"pq_m": 8}, dim=128)
    assert v.ok, v.errors


def test_opq_m_must_divide_dimension():
    v = validate_recipe("opq_ivf_pq", {"opq_m": 7}, dim=384)
    assert not v.ok
    assert any(e["field"] == "opq_m" for e in v.errors)


def test_nprobe_cannot_exceed_nlist():
    v = validate_recipe("ivf", {"nlist": 10, "nprobe": 50}, dim=384, construct=False)
    assert not v.ok
    assert any(e["field"] == "nprobe" for e in v.errors)


def test_param_range_enforced():
    v = validate_recipe("hnsw", {"M": 9999}, dim=384, construct=False)
    assert not v.ok
    assert any(e["field"] == "M" for e in v.errors)


@pytest.mark.parametrize("recipe_id, params, field", [
    ("pq", {"pq_m": 0}, "pq_m"),
    ("opq_ivf_pq", {"opq_m": 0}, "opq_m"),
    ("ivf", {"nlist": 0, "nprobe": -1}, "nlist"),
    ("pq", {"pq_nbits": 10**9}, "pq_nbits"),          # two to that power is a number nobody waits for
])
def test_a_setting_out_of_range_is_an_error_and_nothing_goes_by_it(recipe_id, params, field):
    v = validate_recipe(recipe_id, params, dim=384, n_vectors=5000)
    assert not v.ok and field in [e["field"] for e in v.errors]
    assert all("must be from" in e["message"] for e in v.errors)


@pytest.mark.parametrize("recipe_id, params, says", [
    ("hnsw", {"m": 8, "efConstrution": 400}, "It has M, efConstruction, efSearch."),
    ("flat", {"nlist": 8}, "It has none."),
])
def test_a_setting_a_recipe_does_not_have_is_refused(recipe_id, params, says):
    """Left out of the build without a word, it was then shown among the index's settings."""
    v = validate_recipe(recipe_id, params, dim=384)
    assert [e["field"] for e in v.errors] == list(params)
    for error, name in zip(v.errors, params):
        assert repr(name) in error["message"] and says in error["message"]
        assert len(error["message"]) <= 160  # the interface cuts longer ones
    assert len(validate_recipe(recipe_id, {"x" * 5000: 1}, dim=384).errors[0]["message"]) <= 160


def test_a_table_of_codes_too_large_for_a_server_is_refused_before_it_is_made(monkeypatch):
    """FAISS makes it, for an index that is still empty: 17 GB for the largest that could be asked about."""
    import faiss

    made = []
    monkeypatch.setattr(faiss, "index_factory", lambda *args: made.append(args))
    refused = validate_recipe("pq", {"pq_m": 8, "pq_nbits": 16}, dim=4096)
    assert [e["field"] for e in refused.errors] == ["pq_nbits"]
    assert "Set pq_nbits to 14 or less" in refused.errors[0]["message"] and len(refused.errors[0]["message"]) <= 160
    assert made == []
    assert validate_recipe("pq", {"pq_m": 8, "pq_nbits": 14}, dim=4096).ok
    assert validate_recipe("pq", {"pq_m": 8, "pq_nbits": 16}, dim=1024).ok
    assert len(made) == 2


def test_faiss_makes_one_empty_index_at_a_time(monkeypatch):
    """Each may take as much memory as the largest table that is allowed, and everybody asks at once."""
    import faiss

    being_made, most = [], []

    def index_factory(*args):
        being_made.append(args)
        time.sleep(0.02)
        most.append(len(being_made))
        being_made.pop()

    monkeypatch.setattr(faiss, "index_factory", index_factory)
    asking = [threading.Thread(target=validate_recipe, args=("pq",), kwargs={"dim": 384}) for _ in range(5)]
    for thread in asking:
        thread.start()
    for thread in asking:
        thread.join()
    assert most == [1] * 5


def test_zero_dim_rejected():
    v = validate_recipe("flat", None, dim=0)
    assert not v.ok
    assert any(e["field"] == "dim" for e in v.errors)


def test_below_training_floor_errors():
    # Fewer vectors than centroids (n < nlist) is a HARD FAISS training failure
    # ("nx >= k") — so validation must REJECT it, not merely warn, otherwise the
    # build/benchmark job crashes at train() time.
    v = validate_recipe("ivf", {"nlist": 100}, dim=384, n_vectors=50)
    assert not v.ok
    assert any(
        "train" in e["message"].lower() or "vectors" in e["message"].lower()
        for e in v.errors
    )


def test_above_floor_but_below_preferred_warns():
    # Enough to train (n >= nlist) but below FAISS's ~39×nlist comfort zone:
    # valid, but warned.
    v = validate_recipe("ivf", {"nlist": 100}, dim=384, n_vectors=200)
    assert v.ok
    assert any("39" in w or "training" in w.lower() for w in v.warnings)


def test_min_training_points_reported():
    v = validate_recipe("ivf_pq", {"nlist": 64, "pq_nbits": 8}, dim=384, n_vectors=5000)
    assert v.estimate.min_training_points == 256  # 2^8 dominates nlist=64


# --------------------------------------------------------------------------- #
# What a person is told about them
# --------------------------------------------------------------------------- #

# Words the interface does not use, and what reads as code.
NOT_FOR_PEOPLE = re.compile(
    r"chunk|corpus|corpora|embedding|centroid|voronoi|quanti[sz]er|dimension|brute|\bANN\b|\bdim\b|[—!≥≈×~]|\[\d", re.IGNORECASE,
)


@pytest.mark.parametrize("recipe", RECIPES.values(), ids=list(RECIPES))
def test_every_word_about_a_recipe_is_for_people(recipe):
    said = [recipe.label, recipe.description]
    tries = [({}, n) for n in (1, 40, 300, 5000, 300_000)]
    for param in recipe.params:
        said += [param.label, param.description]
        tries += [({param.name: value}, n) for value in (param.minimum - 1, 7, param.maximum + 1) for n in (40, 5000)]
    for params, passages in tries:
        checked = validate_recipe(recipe.id, params, dim=384, n_vectors=passages)
        said += [error["message"] for error in checked.errors] + checked.warnings
    assert [text for text in said if NOT_FOR_PEOPLE.search(text)] == []


@pytest.mark.parametrize("recipe, params, passages, says", [
    ("ivf", {"nlist": 6000, "nprobe": 5000}, 0, "Cells searched (nprobe) must be from 1 to 4,096, not 5,000."),
    ("ivf", {"nlist": 10, "nprobe": 50}, 0, "Cells searched (nprobe) cannot be more than the number of cells, 10."),
    ("ivf", {"nlist": 0}, 0, "Cells (nlist) must be from 1 to 65,536, not 0."),
    ("pq", {"pq_m": 7}, 0, "Parts per vector (pq_m) must divide the 384 numbers of a vector evenly, as 6 does."),
    ("pq", {"pq_m": 0}, 0, "Parts per vector (pq_m) must be from 1 to 96, not 0."),
    ("pq", {}, 120,
     "Training for 8-bit codes (pq_nbits) takes at least 256 passages, and the library has 120. "
     "Set pq_nbits to 6 or less, or add files."),
    ("ivf", {}, 1,
     "Training for 100 cells (nlist) takes at least 100 passages, and the library has 1. "
     "Choose Exact scan (Flat) or Graph (HNSW), which need none, or add files."),
    ("opq_ivf_pq", {"nlist": 4, "nprobe": 4}, 300,
     "Training takes at least 384 passages, and the library has 300. "
     "Choose Clusters + compressed (IVF-PQ), which has no rotation to learn, or add files."),
])
def test_what_is_wrong_is_said_once_and_plainly(recipe, params, passages, says):
    checked = validate_recipe(recipe, params, dim=384, n_vectors=passages)
    assert [error["message"] for error in checked.errors] == [says]


@pytest.mark.parametrize("value", ["many", None, [8], float("inf"), float("nan")])
def test_a_setting_that_is_no_number_is_refused_by_its_name(value):
    with pytest.raises(RecipeError, match=r"^Links per passage \(M\) must be a whole number\.$"):
        validate_recipe("hnsw", {"M": value}, dim=384)


# --------------------------------------------------------------------------- #
# Factory string shapes
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("recipe, params, expected", [
    ("flat", {}, "Flat"),
    ("hnsw", {"M": 32}, "HNSW32"),
    ("ivf", {"nlist": 64}, "IVF64,Flat"),
    ("pq", {}, "PQ8x8np"),
    ("ivf_pq", {"nlist": 256}, "IVF256,PQ8x8np"),
    ("ivf_hnsw", {"M": 16}, "IVF100_HNSW16,Flat"),
    ("hnsw_pq", {}, "HNSW32,PQ8x8np"),
    ("opq_ivf_pq", {"opq_m": 16, "nlist": 256}, "OPQ16,IVF256,PQ8x8np"),
    ("index_refine_flat", {}, "PQ8x8np,RFlat"),
    ("multi_d_adc", {}, "IVF100,PQ8np"),
])
def test_factory_strings(recipe, params, expected):
    assert build_factory_string(recipe, resolve_params(recipe, params)) == expected


def test_the_rotation_is_learned_for_the_codes_it_serves_by_default():
    """With 16 blocks for 8 codes it found less (0.55 of the top 10 against 0.60
    over 3,000 passages) and took twice as long to learn."""
    defaults = RECIPES["opq_ivf_pq"].param_defaults()
    assert defaults["opq_m"] == defaults["pq_m"]


# --------------------------------------------------------------------------- #
# Estimation monotonicity (sanity)
# --------------------------------------------------------------------------- #


def test_pq_uses_less_memory_than_flat():
    flat = estimate("flat", resolve_params("flat", {}), dim=384, n_vectors=100_000)
    pq = estimate("ivf_pq", resolve_params("ivf_pq", {"pq_m": 8}), dim=384, n_vectors=100_000)
    assert pq.memory_bytes < flat.memory_bytes
    assert pq.bytes_per_vector < flat.bytes_per_vector


# --------------------------------------------------------------------------- #
# End-to-end: build + train + search through the manager for several recipes
# --------------------------------------------------------------------------- #


def _data(n, dim, seed=0):
    rng = np.random.default_rng(seed)
    v = rng.standard_normal((n, dim)).astype(np.float32)
    v /= np.linalg.norm(v, axis=1, keepdims=True) + 1e-9
    texts = [f"doc {i}" for i in range(n)]
    ids = [f"c{i}" for i in range(n)]
    return texts, v, ids


@pytest.fixture
def manager(temp_dir):
    reg = IndexRegistry(path=temp_dir / "reg.json")
    return IndexManager(registry=reg, indices_root=temp_dir / "named")


@pytest.mark.parametrize("recipe_id,params", [
    ("flat", {}),
    ("hnsw", {"M": 16}),
    ("ivf", {"nlist": 8, "nprobe": 4}),
    ("ivf_pq", {"nlist": 8, "nprobe": 4, "pq_m": 8, "pq_nbits": 4}),
    ("hnsw_pq", {"M": 16, "pq_m": 8, "pq_nbits": 4}),
])
def test_recipe_build_train_search_roundtrip(manager, recipe_id, params):
    dim = 32  # divisible by pq_m=8
    n = 600   # enough to train PQ (2^4=16 centroids) and IVF
    texts, v, ids = _data(n, dim, seed=7)

    profile = IndexProfile(
        name=f"r_{recipe_id}",
        backend="faiss",
        index_type=recipe_id,
        embedding_model="synthetic",
        vector_dimension=dim,
        build_params=params,
        search_params=params,
    )
    manager.create_index(profile, texts, v, None, ids)

    store = manager.load_index(profile.name)
    res = store.search(v[0], n_results=5)
    assert len(res["documents"]) == 5
    # self should be among the top results for any reasonable recipe
    assert "c0" in res["ids"]


def test_recipe_index_persists_and_reloads(manager):
    dim = 32
    texts, v, ids = _data(400, dim, seed=3)
    profile = IndexProfile(
        name="persist_ivfpq", backend="faiss", index_type="ivf_pq",
        embedding_model="synthetic", vector_dimension=dim,
        build_params={"nlist": 8, "pq_m": 8, "pq_nbits": 4},
        search_params={"nprobe": 4},
    )
    manager.create_index(profile, texts, v, None, ids)

    # Fresh manager instance → must reload the factory index from disk.
    reg2 = IndexRegistry(path=manager.registry.path)
    mgr2 = IndexManager(registry=reg2, indices_root=manager.indices_root)
    store = mgr2.load_index("persist_ivfpq")
    assert len(store) == 400
    res = store.search(v[0], n_results=3)
    assert len(res["ids"]) == 3
