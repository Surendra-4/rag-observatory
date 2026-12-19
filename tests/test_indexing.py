"""
Tests for the named-index subsystem: IndexProfile, IndexRegistry,
IndexManager. Uses FAISS with synthetic embeddings — no model load, no network.
"""

from __future__ import annotations

import threading
import zipfile

import numpy as np
import pytest

from src.indexing import (
    IndexManager,
    IndexProfile,
    IndexRegistry,
    IndexRegistryError,
    validate_index_name,
)

# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def _vectors(n=12, dim=8, seed=0):
    rng = np.random.default_rng(seed)
    v = rng.standard_normal((n, dim)).astype(np.float32)
    # normalize for inner-product/cosine parity
    v /= np.linalg.norm(v, axis=1, keepdims=True) + 1e-9
    return v


def _faiss_profile(name="idx1", dim=8, index_type="flat"):
    return IndexProfile(
        name=name,
        backend="faiss",
        index_type=index_type,
        embedding_model="all-MiniLM-L6-v2",
        vector_dimension=dim,
        build_params={"hnsw_m": 16, "hnsw_ef_construction": 100},
        search_params={"hnsw_ef_search": 32},
        chunk_size=500,
        chunk_overlap=50,
    )


@pytest.fixture
def registry(temp_dir):
    return IndexRegistry(path=temp_dir / "index_registry.json")


@pytest.fixture
def manager(temp_dir, registry):
    return IndexManager(registry=registry, indices_root=temp_dir / "named")


# --------------------------------------------------------------------------- #
# IndexProfile
# --------------------------------------------------------------------------- #


def test_profile_roundtrip_ignores_unknown_keys():
    p = _faiss_profile()
    assert IndexProfile.from_dict({**p.to_dict(), "compatibility_info": {"legacy": True}}) == p


def test_profile_touch_updates_last_used():
    p = _faiss_profile()
    before = p.last_used
    import time
    time.sleep(0.01)
    p.touch()
    assert p.last_used > before


# --------------------------------------------------------------------------- #
# IndexRegistry
# --------------------------------------------------------------------------- #


def test_name_validation():
    assert validate_index_name("my-index_1.v2") == "my-index_1.v2"
    for bad in ["", "../escape", "a/b", ".", "..", "x" * 65, "-leading"]:
        with pytest.raises(IndexRegistryError):
            validate_index_name(bad)


def test_register_get_list_active(registry):
    p = _faiss_profile("first")
    registry.register(p)
    # First registered index becomes active automatically.
    assert registry.active_name == "first"
    assert registry.exists("first")
    assert registry.get("first").name == "first"
    assert [pr.name for pr in registry.list_profiles()] == ["first"]


def test_register_duplicate_rejected(registry):
    registry.register(_faiss_profile("dup"))
    with pytest.raises(IndexRegistryError):
        registry.register(_faiss_profile("dup"))
    # overwrite=True allowed
    registry.register(_faiss_profile("dup"), overwrite=True)


def test_set_active_and_remove(registry):
    registry.register(_faiss_profile("a"))
    registry.register(_faiss_profile("b"))
    assert registry.active_name == "a"  # first wins
    registry.set_active("b")
    assert registry.active_name == "b"
    # removing the active one re-points to a remaining index
    registry.remove("b")
    assert registry.active_name == "a"
    registry.remove("a")
    assert registry.active_name is None


def test_registry_persists_across_instances(temp_dir):
    path = temp_dir / "reg.json"
    r1 = IndexRegistry(path=path)
    r1.register(_faiss_profile("persisted"))
    r2 = IndexRegistry(path=path)
    assert r2.exists("persisted")
    assert r2.active_name == "persisted"


def test_registry_get_missing_raises(registry):
    with pytest.raises(IndexRegistryError):
        registry.get("nope")


@pytest.mark.parametrize("change", [
    lambda r: r.register(_faiss_profile("new"), make_active=True),
    lambda r: r.register(_faiss_profile("b"), overwrite=True),
    lambda r: r.remove("a"),
    lambda r: r.remove_many(["a", "b"]),
    lambda r: r.set_active("b"),
], ids=["register", "register-overwrite", "remove", "remove_many", "set_active"])
def test_a_change_that_cannot_be_saved_leaves_memory_as_it_was(registry, change, monkeypatch):
    # Memory must never claim what the file does not hold: a build whose entry
    # could not be saved would otherwise stay listed (and active) with no files.
    registry.register(_faiss_profile("a"))
    registry.register(_faiss_profile("b"))
    before = ([(n, registry.get(n), registry.get(n).last_used) for n in registry.names()], registry.active_name)

    def disk_full():
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(registry, "_persist", disk_full)
    with pytest.raises(OSError):
        change(registry)

    assert ([(n, registry.get(n), registry.get(n).last_used) for n in registry.names()],
            registry.active_name) == before
    monkeypatch.undo()
    registry.register(_faiss_profile("c"))  # and saving works again from there
    assert IndexRegistry(path=registry.path).names() == ["a", "b", "c"]


# --------------------------------------------------------------------------- #
# IndexManager — create / load / switch / delete
# --------------------------------------------------------------------------- #


def test_create_index_builds_and_registers(manager):
    v = _vectors(10, 8)
    texts = [f"doc {i}" for i in range(10)]
    ids = [f"c{i}" for i in range(10)]
    metas = [{"document_name": "d"} for _ in range(10)]

    profile = manager.create_index(_faiss_profile("built"), texts, v, metas, ids,
                                   make_active=True)
    assert profile.num_vectors == 10
    assert profile.vector_dimension == 8
    assert manager.registry.active_name == "built"
    assert manager.index_dir("built").exists()


def test_create_then_load_and_search(manager):
    v = _vectors(10, 8, seed=1)
    texts = [f"doc {i}" for i in range(10)]
    ids = [f"c{i}" for i in range(10)]
    manager.create_index(_faiss_profile("searchable"), texts, v, None, ids)

    store = manager.load_index("searchable")
    res = store.search(v[0], n_results=3)
    assert len(res["documents"]) == 3
    # the nearest neighbor to v[0] is itself
    assert res["ids"][0] == "c0"


def test_create_duplicate_rejected(manager):
    v = _vectors(5, 8)
    texts = [f"d{i}" for i in range(5)]
    manager.create_index(_faiss_profile("dup"), texts, v)
    with pytest.raises(IndexRegistryError):
        manager.create_index(_faiss_profile("dup"), texts, v)


def test_build_whose_entry_cannot_be_saved_is_not_registered(manager, monkeypatch):
    def disk_full():
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(manager.registry, "_persist", disk_full)
    with pytest.raises(OSError):
        manager.create_index(_faiss_profile("unsaved"), [f"d{i}" for i in range(5)], _vectors(5, 8),
                             make_active=True)

    assert manager.registry.names() == [] and manager.registry.active_name is None
    assert not manager.index_dir("unsaved").exists()
    assert manager._building == set()


@pytest.mark.parametrize("writer", ["create", "import"])
def test_a_name_registered_after_the_first_check_is_not_written_over(manager, temp_dir, monkeypatch, writer):
    # Two builds of one name, no overwrite: the second looked before the first
    # registered. It must stop before touching the first one's files.
    v = _vectors(5, 8)
    texts = [f"d{i}" for i in range(5)]
    manager.create_index(_faiss_profile("src"), ["other"] * 3, _vectors(3, 8, seed=3))
    archive = manager.export_index("src", temp_dir / "out")
    real_exists = manager.registry.exists
    first = []

    def exists(name):
        answer = real_exists(name)
        if name == "same" and not first:   # the second build's early check, then the first runs whole
            first.append(threading.Thread(target=manager.create_index, args=(_faiss_profile("same"), texts, v)))
            first[0].start()
            first[0].join()
        return answer

    monkeypatch.setattr(manager.registry, "exists", exists)
    with pytest.raises(IndexRegistryError, match="already exists"):
        if writer == "create":
            manager.create_index(_faiss_profile("same"), ["second"] * 3, _vectors(3, 8, seed=4))
        else:
            manager.import_index(archive, name="same")

    assert len(manager.load_index("same").records()) == 5
    assert manager._building == set()


def test_delete_index_removes_dir(manager):
    v = _vectors(5, 8)
    manager.create_index(_faiss_profile("gone"), [f"d{i}" for i in range(5)], v)
    d = manager.index_dir("gone")
    assert d.exists()
    manager.delete_index("gone")
    assert not d.exists()
    assert not manager.registry.exists("gone")


# --------------------------------------------------------------------------- #
# IndexManager — export / import
# --------------------------------------------------------------------------- #


def test_export_then_import_roundtrip(manager, temp_dir):
    v = _vectors(8, 8, seed=2)
    texts = [f"doc {i}" for i in range(8)]
    ids = [f"c{i}" for i in range(8)]
    manager.create_index(_faiss_profile("exp"), texts, v, None, ids)

    archive = manager.export_index("exp", temp_dir / "out")
    assert archive.exists() and archive.suffix == ".zip"

    # import under a new name
    imported = manager.import_index(archive, name="exp_copy")
    assert imported.name == "exp_copy"
    assert manager.registry.exists("exp_copy")

    # data survived: nearest neighbor still resolves
    store = manager.load_index("exp_copy")
    res = store.search(v[0], n_results=1)
    assert res["ids"][0] == "c0"


def test_failed_export_leaves_no_partial_archive(manager, temp_dir, monkeypatch):
    v = _vectors(8, 8, seed=2)
    manager.create_index(_faiss_profile("exp"), [f"doc {i}" for i in range(8)], v, None, [f"c{i}" for i in range(8)])
    good = manager.export_index("exp", temp_dir / "out")
    members = zipfile.ZipFile(good).namelist()
    real_write = zipfile.ZipFile.write

    def write(self, *args, **kwargs):
        real_write(self, *args, **kwargs)
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(zipfile.ZipFile, "write", write)
    with pytest.raises(OSError):
        manager.export_index("exp", temp_dir / "out")

    assert sorted(p.name for p in (temp_dir / "out").iterdir()) == ["exp.zip"]
    assert zipfile.ZipFile(good).namelist() == members   # the earlier export is untouched


def test_import_duplicate_rejected(manager, temp_dir):
    v = _vectors(5, 8)
    manager.create_index(_faiss_profile("orig"), [f"d{i}" for i in range(5)], v)
    archive = manager.export_index("orig", temp_dir / "out")
    with pytest.raises(IndexRegistryError):
        manager.import_index(archive)  # same name "orig" already exists
    # overwrite allowed
    manager.import_index(archive, overwrite=True)


def test_import_rejects_archive_without_profile(manager, temp_dir):
    import zipfile

    bad = temp_dir / "bad.zip"
    with zipfile.ZipFile(bad, "w") as zf:
        zf.writestr("data/whatever.txt", "x")
    with pytest.raises(IndexRegistryError):
        manager.import_index(bad, name="bad")


def test_import_rejects_zip_slip(manager, temp_dir):
    import json
    import zipfile

    erk = temp_dir / "evil.zip"
    with zipfile.ZipFile(erk, "w") as zf:
        zf.writestr("_index_profile.json", json.dumps(_faiss_profile("evil").to_dict()))
        zf.writestr("../escape.txt", "pwned")
    with pytest.raises(IndexRegistryError):
        manager.import_index(erk, name="evil")
