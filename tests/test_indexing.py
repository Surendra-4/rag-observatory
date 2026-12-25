"""
Tests for the named-index subsystem: IndexProfile, IndexRegistry,
IndexManager. Uses FAISS with synthetic embeddings — no model load, no network.
"""

from __future__ import annotations

import json
import threading
import zipfile

import numpy as np
import pytest

from src.faiss_store import FAISSVectorStore
from src.indexing import (
    IndexManager,
    IndexProfile,
    IndexRegistry,
    IndexRegistryError,
    validate_index_name,
)
from src.indexing.manager import INDEX_COLLECTION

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
        build_params={"M": 16, "efConstruction": 100},
        search_params={"efSearch": 32},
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


# --------------------------------------------------------------------------- #
# IndexRegistry
# --------------------------------------------------------------------------- #


def test_name_validation():
    assert validate_index_name("my-index_1.v2") == "my-index_1.v2"
    for bad in ["", "../escape", "a/b", ".", "..", "x" * 65, "-leading", "abc\n"]:
        with pytest.raises(IndexRegistryError):
            validate_index_name(bad)


def test_register_get_list(registry):
    p = _faiss_profile("first")
    registry.register(p)
    assert registry.exists("first")
    assert registry.get("first").name == "first"
    assert [pr.name for pr in registry.list_profiles()] == ["first"]


def test_register_duplicate_rejected(registry):
    registry.register(_faiss_profile("dup"))
    with pytest.raises(IndexRegistryError):
        registry.register(_faiss_profile("dup"))
    # overwrite=True allowed
    registry.register(_faiss_profile("dup"), overwrite=True)


def test_registry_persists_across_instances(temp_dir):
    path = temp_dir / "reg.json"
    profile = IndexRegistry(path=path).register(_faiss_profile("persisted"))
    assert IndexRegistry(path=path).get("persisted") == profile


def test_a_registry_an_earlier_version_wrote_still_loads(temp_dir):
    """It also noted which index had last been switched to, and when each was last used."""
    path = temp_dir / "reg.json"
    path.write_text(json.dumps({
        "version": 1, "active": "old", "profiles": {"old": {**_faiss_profile("old").to_dict(), "last_used": 1766300000.0}},
    }))
    registry = IndexRegistry(path=path)
    assert registry.names() == ["old"]
    registry.register(_faiss_profile("new"))
    assert IndexRegistry(path=path).names() == ["old", "new"]


def test_registry_get_missing_raises(registry):
    with pytest.raises(IndexRegistryError):
        registry.get("nope")


@pytest.mark.parametrize("change", [
    lambda r: r.register(_faiss_profile("new")),
    lambda r: r.register(_faiss_profile("b"), overwrite=True),
    lambda r: r.remove("a"),
    lambda r: r.remove_many(["a", "b"]),
], ids=["register", "register-overwrite", "remove", "remove_many"])
def test_a_change_that_cannot_be_saved_leaves_memory_as_it_was(registry, change, monkeypatch):
    # Memory must never claim what the file does not hold: a build whose entry
    # could not be saved would otherwise stay listed with no files.
    registry.register(_faiss_profile("a"))
    registry.register(_faiss_profile("b"))
    before = registry.list_profiles()

    def disk_full():
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(registry, "_persist", disk_full)
    with pytest.raises(OSError):
        change(registry)

    after = registry.list_profiles()
    assert len(after) == len(before) and all(now is then for now, then in zip(after, before))
    monkeypatch.undo()
    registry.register(_faiss_profile("c"))  # and saving works again from there
    assert IndexRegistry(path=registry.path).names() == ["a", "b", "c"]


# --------------------------------------------------------------------------- #
# IndexManager — create / load / delete
# --------------------------------------------------------------------------- #


def test_create_index_builds_and_registers(manager):
    v = _vectors(10, 8)
    texts = [f"doc {i}" for i in range(10)]
    ids = [f"c{i}" for i in range(10)]
    metas = [{"document_name": "d"} for _ in range(10)]

    profile = manager.create_index(_faiss_profile("built"), texts, v, metas, ids)
    assert profile.num_vectors == 10
    assert profile.vector_dimension == 8
    assert manager.registry.get("built") is profile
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
        manager.create_index(_faiss_profile("unsaved"), [f"d{i}" for i in range(5)], _vectors(5, 8))

    assert manager.registry.names() == []
    assert list(manager.indices_root.iterdir()) == []
    assert manager._building == {}


def test_a_name_registered_after_the_first_check_is_not_written_over(manager, monkeypatch):
    # Two builds of one name, no overwrite: the second looked before the first
    # registered. It must stop before touching the first one's files.
    v = _vectors(5, 8)
    texts = [f"d{i}" for i in range(5)]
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
        manager.create_index(_faiss_profile("same"), ["second"] * 3, _vectors(3, 8, seed=4))

    assert len(manager.load_index("same").records()) == 5
    assert manager._building == {}


def _fill(manager, name, word, *, n=5, backend="faiss", overwrite=False):
    """Build ``name`` from ``n`` passages that begin with ``word``."""
    profile = IndexProfile(name=name, backend=backend, index_type="flat", embedding_model="m")
    vectors = _vectors(n, 8, seed=len(word))
    manager.create_index(profile, [f"{word} {i}" for i in range(n)], vectors, None, [f"c{i}" for i in range(n)], overwrite=overwrite)
    return vectors


def _words(manager, name):
    return [record["text"].split()[0] for record in manager.load_index(name).records()]


@pytest.mark.parametrize("deleted_first", [False, True], ids=["over the old one", "after deleting it"])
@pytest.mark.parametrize("n", [5, 1100])  # from 1,000 on ChromaDB keeps its graph in files of its own
@pytest.mark.parametrize("backend", ["faiss", "chromadb"])
def test_an_index_can_be_built_again(manager, backend, n, deleted_first):
    """ChromaDB holds on to a folder it has opened, for as long as the server runs."""
    _fill(manager, "again", "old", n=n, backend=backend)
    assert _words(manager, "again") == ["old"] * n
    if deleted_first:
        manager.delete_index("again")
    vectors = _fill(manager, "again", "newer", n=n, backend=backend, overwrite=not deleted_first)
    assert _words(manager, "again") == ["newer"] * n
    assert manager.load_index("again").search(vectors[3], n_results=1)["ids"] == ["c3"]
    assert [p.name for p in manager.indices_root.iterdir()] == ["again"]


def test_chromadb_keeps_no_file_open_of_an_index_built_or_deleted(manager):
    """They would stay open, under a name that is gone, for as long as the server runs."""
    from chromadb.api.shared_system_client import SharedSystemClient

    def kept_open():
        return [folder for folder in SharedSystemClient._identifier_to_system if str(manager.indices_root) in folder]

    _fill(manager, "built", "old", backend="chromadb")
    assert kept_open() == []
    manager.load_index("built")
    assert kept_open() == [str(manager.index_dir("built"))]
    manager.delete_index("built")
    assert kept_open() == []


@pytest.mark.parametrize("backend", ["faiss", "chromadb"])
def test_a_rebuild_whose_entry_cannot_be_saved_leaves_the_old_index_as_it_was(manager, monkeypatch, backend):
    _fill(manager, "kept", "old", backend=backend)
    before = manager.registry.get("kept")

    def disk_full():
        raise OSError(28, "No space left on device")

    with monkeypatch.context() as patch:
        patch.setattr(manager.registry, "_persist", disk_full)
        with pytest.raises(OSError):
            _fill(manager, "kept", "newer", backend=backend, overwrite=True)
    assert manager.registry.get("kept") is before
    assert _words(manager, "kept") == ["old"] * 5
    assert [p.name for p in manager.indices_root.iterdir()] == ["kept"]


def test_two_names_that_differ_only_in_case_are_never_built_side_by_side(manager, monkeypatch):
    """The caller looked for the name before the other build of it had begun."""
    build_store = manager._build_store
    refused = []

    def build_store_meanwhile(profile, *, persist_directory):
        if profile.name == "Mine":
            with pytest.raises(IndexRegistryError, match="'Mine'") as exc:
                _fill(manager, "mine", "second", overwrite=True)
            refused.append(exc.value)
        return build_store(profile, persist_directory=persist_directory)

    monkeypatch.setattr(manager, "_build_store", build_store_meanwhile)
    _fill(manager, "Mine", "first")
    assert len(refused) == 1 and manager.registry.names() == ["Mine"]


def test_delete_index_removes_dir(manager):
    v = _vectors(5, 8)
    manager.create_index(_faiss_profile("gone"), [f"d{i}" for i in range(5)], v)
    d = manager.index_dir("gone")
    assert d.exists()
    manager.delete_index("gone")
    assert not d.exists()
    assert not manager.registry.exists("gone")


# --------------------------------------------------------------------------- #
# IndexManager — export
# --------------------------------------------------------------------------- #


def test_an_export_holds_the_whole_index(manager, temp_dir):
    v = _vectors(8, 8, seed=2)
    manager.create_index(_faiss_profile("exp"), [f"doc {i}" for i in range(8)], v, None, [f"c{i}" for i in range(8)])

    archive = manager.export_index("exp", temp_dir / "out")
    assert archive == temp_dir / "out" / "exp.zip"
    with zipfile.ZipFile(archive) as zf:
        assert IndexProfile.from_dict(json.loads(zf.read("_index_profile.json"))) == manager.registry.get("exp")
        zf.extractall(temp_dir / "copy")
    store = FAISSVectorStore(persist_directory=str(temp_dir / "copy" / "data"), collection_name=INDEX_COLLECTION)
    assert store.search(v[0], n_results=1)["ids"] == ["c0"]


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
