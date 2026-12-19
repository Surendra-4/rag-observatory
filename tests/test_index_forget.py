"""Deleting a file, or replacing or emptying the library, removes every named
index (and server-side export) holding its text. Synthetic vectors; no models."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import threading
import zipfile
from pathlib import Path

import numpy as np
import pytest

from src.indexing import IndexBusyError, IndexManager, IndexProfile, IndexRegistry, IndexRegistryError
from src.jobs import index_jobs
from src.jobs.base import Job, JobContext

DIM = 8


def _passages(*docs, per_doc=3):
    """Texts, ids and metadata as the pipeline makes them, with a marker per
    document so its text can be searched for on disk."""
    texts, ids, metas = [], [], []
    for doc in docs:
        for i in range(per_doc):
            texts.append(f"secret-{doc}-passage-{i}")
            ids.append(f"{doc}:{i}:h{i}")
            metas.append({"document_id": doc, "chunk_index": i, "owner_id": "alice"})
    return texts, ids, metas


def _vectors(n, seed=0):
    rng = np.random.default_rng(seed)
    v = rng.standard_normal((n, DIM)).astype(np.float32)
    return v / np.linalg.norm(v, axis=1, keepdims=True)


def _profile(name, backend="faiss"):
    index_type = "default" if backend == "chromadb" else "flat"
    return IndexProfile(name=name, backend=backend, index_type=index_type, embedding_model="synthetic")


def _create(manager, name, *docs, backend="faiss", make_active=False, profile=None):
    texts, ids, metas = _passages(*docs)
    return manager.create_index(profile or _profile(name, backend), texts, _vectors(len(texts)), metas, ids,
                                make_active=make_active)


def _text_found(root: Path, needle: str) -> bool:
    """Whether any file under ``root`` (recursively) contains ``needle``."""
    data = needle.encode("utf-8")
    return root.exists() and any(data in f.read_bytes() for f in root.rglob("*") if f.is_file())


def _archived_text(root: Path, needle: str) -> bool:
    """Whether any archive under ``root`` holds ``needle`` once unpacked (exports are compressed)."""
    data = needle.encode("utf-8")
    for archive in root.rglob("*.zip") if root.exists() else ():
        with zipfile.ZipFile(archive) as zf:
            if any(data in zf.read(member) for member in zf.namelist()):
                return True
    return False


@pytest.fixture
def manager(temp_dir):
    return IndexManager(
        registry=IndexRegistry(path=temp_dir / "reg.json"),
        indices_root=temp_dir / "named", exports_root=temp_dir / "exports",
    )


# --------------------------------------------------------------------------- #
# One file deleted
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("backend", ["faiss", "chromadb"])
def test_only_indexes_holding_the_file_are_removed(manager, backend):
    _create(manager, "before", "doc_a", "doc_b", backend=backend)          # built before doc_c was added
    _create(manager, "after", "doc_a", "doc_b", "doc_c", backend=backend)
    assert _text_found(manager.indices_root, "secret-doc_c-")

    assert manager.forget_documents(["doc_c"]) == ["after"]

    assert manager.registry.names() == ["before"]
    assert not manager.index_dir("after").exists()
    assert not _text_found(manager.indices_root, "secret-doc_c-")
    assert _text_found(manager.indices_root, "secret-doc_a-")              # the search does see text
    assert len(manager.load_index("before").records()) == 6
    assert IndexRegistry(path=manager.registry.path).names() == ["before"]


def test_a_single_id_is_not_read_as_characters(manager):
    _create(manager, "one", "doc_c")
    assert manager.forget_documents("doc_c") == ["one"]


def test_forgetting_a_file_no_index_holds_changes_nothing(manager):
    _create(manager, "kept", "doc_a")
    assert manager.forget_documents(["doc_zzz"]) == []
    assert manager.forget_documents([]) == []
    assert manager.registry.names() == ["kept"]


def test_document_found_from_the_chunk_id_when_metadata_lacks_it(manager):
    texts, ids, _ = _passages("doc_a")
    manager.create_index(_profile("bare"), texts, _vectors(3), None, ids)
    assert manager.forget_documents(["doc_a"]) == ["bare"]
    assert not _text_found(manager.indices_root, "secret-doc_a-")


def test_passages_without_any_document_are_only_removed_with_everything(manager):
    manager.create_index(_profile("anon"), ["one", "two"], _vectors(2), None, ["c0", "c1"])
    assert manager.forget_documents(["c0"]) == []
    assert manager.forget_all() == ["anon"]


# --------------------------------------------------------------------------- #
# The active index
# --------------------------------------------------------------------------- #


def test_removing_the_active_index_never_leaves_a_removed_name_active(manager):
    _create(manager, "before", "doc_a")
    _create(manager, "after", "doc_a", "doc_c", make_active=True)
    _create(manager, "also", "doc_c")
    assert manager.registry.active_name == "after"

    assert manager.forget_documents(["doc_c"]) == ["after", "also"]

    # As when an index is deleted by hand: a remaining one, else none. The
    # pipeline itself answers from its default index after any delete.
    assert manager.registry.active_name == "before"
    assert IndexRegistry(path=manager.registry.path).active_name == "before"
    assert manager.registry.names() == ["before"]

    _create(manager, "only_c", "doc_c", make_active=True)
    manager.forget_all()
    assert manager.registry.active_name is None
    assert IndexRegistry(path=manager.registry.path).active_name is None


def test_an_active_index_that_is_kept_stays_active(manager):
    _create(manager, "before", "doc_a", make_active=True)
    _create(manager, "after", "doc_a", "doc_c")
    manager.forget_documents(["doc_c"])
    assert manager.registry.active_name == "before"


# --------------------------------------------------------------------------- #
# Library replaced or emptied
# --------------------------------------------------------------------------- #


def test_forget_all_removes_every_index_its_files_and_exports(manager):
    _create(manager, "one", "doc_a", make_active=True)
    _create(manager, "two", "doc_b", backend="chromadb")
    manager.export_index("one", manager.exports_root)
    manager.export_index("two", manager.exports_root)
    shutil.copytree(manager.index_dir("one"), manager.indices_root / "orphan")  # left by a crashed build

    assert manager.forget_all() == ["one", "orphan", "two"]

    assert manager.registry.names() == [] and manager.registry.active_name is None
    assert IndexRegistry(path=manager.registry.path).names() == []
    assert list(manager.indices_root.iterdir()) == []
    assert list(manager.exports_root.iterdir()) == []
    for marker in ("secret-doc_a-", "secret-doc_b-"):
        assert not _text_found(manager.indices_root, marker)
        assert not _text_found(manager.exports_root, marker)


def test_forget_all_with_nothing_there(temp_dir):
    manager = IndexManager(registry=IndexRegistry(path=temp_dir / "r.json"), indices_root=temp_dir / "n")
    assert manager.exports_root is None
    assert manager.forget_all() == []


# --------------------------------------------------------------------------- #
# Exports kept on the server
# --------------------------------------------------------------------------- #


def test_exports_holding_the_file_are_removed(manager):
    _create(manager, "before", "doc_a")
    _create(manager, "after", "doc_a", "doc_c")
    for name in ("before", "after"):
        manager.export_index(name, manager.exports_root)
    manager.delete_index("after")  # an export outlives its index

    manager.forget_documents(["doc_c"])

    assert sorted(p.name for p in manager.exports_root.iterdir()) == ["before.zip"]
    assert not _text_found(manager.exports_root, "secret-doc_c-")


def test_an_archive_that_is_not_an_index_export_is_never_removed(manager):
    import zipfile

    _create(manager, "one", "doc_a")
    manager.export_index("one", manager.exports_root)
    with zipfile.ZipFile(manager.exports_root / "holiday photos.zip", "w") as zf:
        zf.writestr("beach.txt", "not an index")
    (manager.exports_root / "half written.zip").write_bytes(b"PK\x03\x04 cut short")

    manager.forget_documents(["doc_zzz"])  # in nothing: only what cannot be read goes
    assert sorted(p.name for p in manager.exports_root.iterdir()) == ["holiday photos.zip", "one.zip"]

    manager.forget_all()
    assert sorted(p.name for p in manager.exports_root.iterdir()) == ["holiday photos.zip"]


def test_old_export_without_a_manifest_is_read_from_its_metadata(manager):
    import zipfile

    _create(manager, "old", "doc_a", "doc_c")
    _create(manager, "older", "doc_a")
    for name in ("old", "older"):
        archive = manager.export_index(name, manager.exports_root)
        stripped = archive.with_suffix(".tmp")
        with zipfile.ZipFile(archive) as src, zipfile.ZipFile(stripped, "w") as dst:
            for item in src.namelist():
                if not item.endswith("_documents.json"):
                    dst.writestr(item, src.read(item))
        stripped.replace(archive)

    manager.forget_documents(["doc_c"])
    assert sorted(p.name for p in manager.exports_root.iterdir()) == ["older.zip"]


def test_export_and_import_keep_the_record_of_documents(manager, temp_dir):
    _create(manager, "orig", "doc_a", "doc_c")
    archive = manager.export_index("orig", temp_dir / "elsewhere")
    manager.import_index(archive, name="copy")
    assert manager.forget_documents(["doc_c"]) == ["copy", "orig"]


# --------------------------------------------------------------------------- #
# Missing, half-written or old files
# --------------------------------------------------------------------------- #


def test_missing_files_do_not_raise(manager):
    _create(manager, "gone", "doc_a", "doc_c")
    _create(manager, "kept", "doc_a")
    shutil.rmtree(manager.index_dir("gone"))
    manager.exports_root.mkdir()
    (manager.exports_root / "broken.zip").write_bytes(b"not a zip")

    # A registered index with no files holds no text: it is left alone.
    assert manager.forget_documents(["doc_c"]) == []
    assert manager.registry.names() == ["gone", "kept"]
    assert list(manager.exports_root.iterdir()) == []  # unreadable: it might hold the text

    assert manager.forget_all() == ["gone", "kept"]


def test_half_written_index_is_removed_when_it_cannot_be_read(manager):
    _create(manager, "half", "doc_a")
    _create(manager, "kept", "doc_a")
    (manager.index_dir("half") / "_documents.json").unlink()
    (manager.index_dir("half") / "index.json").write_text('{"ids": ["doc_a:0:h0"], "metad')

    assert manager.forget_documents(["doc_c"]) == ["half"]
    assert manager.registry.names() == ["kept"]
    assert not manager.index_dir("half").exists()


@pytest.mark.parametrize("backend", ["faiss", "chromadb"])
def test_index_built_before_manifests_is_read_from_its_metadata(manager, backend, monkeypatch):
    from src.faiss_store import FAISSVectorStore

    _create(manager, "legacy_hit", "doc_a", "doc_c", backend=backend)
    _create(manager, "legacy_miss", "doc_a", backend=backend)
    for name in ("legacy_hit", "legacy_miss"):
        (manager.index_dir(name) / "_documents.json").unlink()

    def no_vectors(self):
        raise AssertionError("loaded vectors to find the documents")

    monkeypatch.setattr(FAISSVectorStore, "_load", no_vectors)
    assert manager.forget_documents(["doc_c"]) == ["legacy_hit"]
    assert (manager.index_dir("legacy_miss") / "_documents.json").exists()  # written for next time
    assert manager.forget_documents(["doc_c"]) == []


def test_finding_documents_never_loads_vectors(manager, monkeypatch):
    from src.faiss_store import FAISSVectorStore

    _create(manager, "a", "doc_a", "doc_c")
    _create(manager, "b", "doc_b")

    def no_vectors(self):
        raise AssertionError("loaded vectors to find the documents")

    monkeypatch.setattr(FAISSVectorStore, "_load", no_vectors)
    assert manager.forget_documents(["doc_c"]) == ["a"]


def test_orphan_directory_holding_the_file_is_removed(manager):
    _create(manager, "crashed", "doc_a", "doc_c")
    _create(manager, "clean", "doc_b")
    for name in ("crashed", "clean"):  # files left without a registry entry
        manager.registry.remove(name)
    (manager.indices_root / "not a name").mkdir()

    assert manager.forget_documents(["doc_c"]) == ["crashed"]
    assert sorted(p.name for p in manager.indices_root.iterdir()) == ["clean", "not a name"]


def test_a_build_over_a_folder_left_behind_starts_afresh(manager):
    # Built on top, the old passages would stay without being named in the new
    # manifest, so deleting their file would never remove them.
    _create(manager, "x", "doc_a", "doc_z")
    manager.registry.remove("x")                  # left behind, as by a stop mid-build
    _create(manager, "x", "doc_a")

    assert len(manager.load_index("x").records()) == 3
    assert not _text_found(manager.indices_root, "secret-doc_z-")


# --------------------------------------------------------------------------- #
# A build still running
# --------------------------------------------------------------------------- #


def test_build_started_before_a_delete_does_not_register(manager):
    profile = _profile("late")          # made when the corpus is read
    manager.forget_documents(["doc_c"])  # the file is deleted while the job waits or embeds

    with pytest.raises(IndexRegistryError, match="deleted while it was being built"):
        _create(manager, "late", "doc_a", "doc_c", profile=profile)

    assert not manager.registry.exists("late")
    assert not manager.index_dir("late").exists()


def test_delete_while_the_index_is_being_written(manager, monkeypatch):
    real_build_store = manager._build_store
    calls = []

    def build_store(profile, *, persist_directory):
        store = real_build_store(profile, persist_directory=persist_directory)
        real_add = store.add_documents

        def add_documents(**kwargs):
            real_add(**kwargs)
            calls.append(manager.forget_documents(["doc_c"]))  # lands mid-build

        store.add_documents = add_documents
        return store

    monkeypatch.setattr(manager, "_build_store", build_store)
    with pytest.raises(IndexRegistryError, match="deleted while it was being built"):
        _create(manager, "midway", "doc_a", "doc_c")

    assert calls == [[]]   # the build's own files are left to the build
    assert not manager.registry.exists("midway")
    assert not manager.index_dir("midway").exists()
    assert not _text_found(manager.indices_root, "secret-doc_c-")


def test_build_without_the_deleted_file_is_unaffected(manager):
    profile = _profile("fine")
    manager.forget_documents(["doc_c"])
    _create(manager, "fine", "doc_a", profile=profile)
    assert manager.registry.exists("fine")


def test_build_after_the_file_is_added_again_is_allowed(manager):
    manager.forget_documents(["doc_c"])
    _create(manager, "again", "doc_a", "doc_c")  # its profile is made after the delete
    assert manager.registry.exists("again")


def test_replace_stops_builds_of_the_old_library(manager):
    old = _profile("old")
    manager.forget_all()
    with pytest.raises(IndexRegistryError, match="deleted while it was being built"):
        _create(manager, "old", "doc_a", profile=old)
    _create(manager, "new", "doc_a")
    assert manager.registry.names() == ["new"]


def test_build_job_fails_cleanly_when_its_files_were_deleted(manager):
    texts, ids, metas = _passages("doc_a", "doc_c")
    profile = _profile("job")
    manager.forget_documents(["doc_c"])
    with pytest.raises(IndexRegistryError, match="deleted while it was being built"):
        index_jobs.build_index_job(JobContext(Job("index_build")), manager=manager, profile=profile, texts=texts,
                                   embeddings=_vectors(len(texts)), metadatas=metas, ids=ids)
    assert manager.registry.names() == [] and list(manager.indices_root.iterdir()) == []


def test_index_removed_while_measured_fails_the_job(manager, monkeypatch):
    real = index_jobs.measure_index

    def measure(store, embeddings, ids, **kwargs):
        manager.forget_documents(["doc_c"])
        return real(store, embeddings, ids, **kwargs)

    monkeypatch.setattr(index_jobs, "measure_index", measure)
    texts, ids, metas = _passages("doc_a", "doc_c")
    with pytest.raises(IndexRegistryError, match="deleted while it was being measured"):
        index_jobs.build_index_job(JobContext(Job("index_build")), manager=manager, profile=_profile("m"),
                                   texts=texts, embeddings=_vectors(len(texts)), metadatas=metas, ids=ids,
                                   make_active=True)
    assert manager.registry.names() == [] and manager.registry.active_name is None


def test_a_second_build_of_the_same_name_waits_its_turn(manager, monkeypatch):
    real_build_store = manager._build_store
    inner = []

    def build_store(profile, *, persist_directory):
        if not inner:
            inner.append(True)
            with pytest.raises(IndexRegistryError, match="already being built"):
                _create(manager, "same", "doc_b")
        return real_build_store(profile, persist_directory=persist_directory)

    monkeypatch.setattr(manager, "_build_store", build_store)
    _create(manager, "same", "doc_a")
    assert manager.registry.exists("same")
    assert _text_found(manager.index_dir("same"), "secret-doc_a-")


def _during_rebuild(manager, monkeypatch, act):
    """Run ``act()`` while a rebuild of 'x' has its files on disk, before it checks
    itself and registers."""
    real_build_store = manager._build_store

    def build_store(profile, *, persist_directory):
        store = real_build_store(profile, persist_directory=persist_directory)
        real_add = store.add_documents

        def add_documents(**kwargs):
            real_add(**kwargs)
            act()

        store.add_documents = add_documents
        return store

    monkeypatch.setattr(manager, "_build_store", build_store)


def _rebuild(manager, *docs, profile=None):
    texts, ids, metas = _passages(*docs)
    return manager.create_index(profile or _profile("x"), texts, _vectors(len(texts)), metas, ids, overwrite=True)


def test_deleting_an_index_while_it_is_rebuilt_is_refused(manager, monkeypatch):
    # The delete would take the rebuild's new files, and the rebuild would then
    # register an index with nothing on disk.
    _create(manager, "x", "doc_a")
    refused = []

    def delete():
        with pytest.raises(IndexBusyError, match="being built right now") as exc:
            manager.delete_index("x")
        refused.append(str(exc.value))

    _during_rebuild(manager, monkeypatch, delete)
    _rebuild(manager, "doc_b")

    assert refused == ["Index 'x' is being built right now. Try again when that has finished."]
    assert manager.registry.names() == ["x"]
    assert len(manager.load_index("x").records()) == 3
    assert manager.delete_index("x").name == "x"    # once it is done, it goes
    assert not manager.index_dir("x").exists()


def test_what_runs_before_a_delete_runs_only_when_it_goes_ahead(manager, monkeypatch):
    # Where the server stops serving the index: never for a delete that is refused.
    _create(manager, "x", "doc_a")
    seen = []

    def delete():
        with pytest.raises(IndexBusyError):
            manager.delete_index("x", before_removing=lambda: seen.append("busy"))

    _during_rebuild(manager, monkeypatch, delete)
    _rebuild(manager, "doc_b")
    with pytest.raises(IndexRegistryError, match="No such index"):
        manager.delete_index("ghost", before_removing=lambda: seen.append("ghost"))
    manager.delete_index("x", before_removing=lambda: seen.append(manager.index_dir("x").exists()))

    assert seen == [True]   # once, while the files were still there
    assert not manager.index_dir("x").exists()


def test_no_export_of_a_rebuild_holding_a_file_deleted_meanwhile(manager, monkeypatch):
    # The delete leaves the rebuild's files to the rebuild; an export taken
    # after the delete looked at the exports would keep them for good.
    _create(manager, "x", "doc_a")
    profile = _profile("x")                       # the rebuild read doc_c before the delete

    def delete_then_export():
        manager.forget_documents(["doc_c"])
        with pytest.raises(IndexBusyError, match="being built"):
            manager.export_index("x", manager.exports_root)

    _during_rebuild(manager, monkeypatch, delete_then_export)
    with pytest.raises(IndexRegistryError, match="deleted while it was being built"):
        _rebuild(manager, "doc_a", "doc_c", profile=profile)

    assert not _archived_text(manager.exports_root, "secret-doc_c-")
    assert not manager.exports_root.exists() or not any(manager.exports_root.iterdir())


class _LockThatSaysWhenWaitedFor:
    """The manager's lock, setting ``waited_for`` when a thread finds it taken."""

    def __init__(self):
        self._lock = threading.RLock()
        self.waited_for = threading.Event()

    def __enter__(self):
        if not self._lock.acquire(blocking=False):
            self.waited_for.set()
            self._lock.acquire()
        return self

    def __exit__(self, *exc):
        self._lock.release()


def _start_until_done_or_waiting(lock, fn):
    """Run ``fn`` on a thread and return it once ``fn`` has finished or waits for
    the lock: as far as another thread could get at this instant."""
    errors: list = []

    def body():
        try:
            fn()
        except BaseException as exc:  # noqa: BLE001 - reported by the test
            errors.append(exc)
        finally:
            lock.waited_for.set()

    lock.waited_for.clear()
    thread = threading.Thread(target=body)
    thread.start()
    assert lock.waited_for.wait(timeout=10)
    return thread, errors


def test_a_rebuild_waits_for_an_export_so_the_archive_is_one_index(manager, monkeypatch):
    # Otherwise the archive takes the record of one index and the passages of
    # the other, and deleting a file it holds would not remove it.
    lock = _LockThatSaysWhenWaitedFor()
    monkeypatch.setattr(manager, "_lock", lock)
    _create(manager, "x", "doc_a", "doc_c")
    real_write = zipfile.ZipFile.write
    started: list = []

    def write(self, filename, arcname=None, *args, **kwargs):
        out = real_write(self, filename, arcname, *args, **kwargs)
        if not started and Path(str(arcname)).name in ("_documents.json", "index.json"):
            started.append(_start_until_done_or_waiting(lock, lambda: _rebuild(manager, "doc_b")))
        return out

    monkeypatch.setattr(zipfile.ZipFile, "write", write)
    archive = manager.export_index("x", manager.exports_root)
    monkeypatch.setattr(zipfile.ZipFile, "write", real_write)
    thread, errors = started[0]
    thread.join()

    assert errors == []
    assert manager._documents_in_archive(archive) == {"doc_a", "doc_c"}
    assert not _archived_text(manager.exports_root, "secret-doc_b-")
    assert _text_found(manager.index_dir("x"), "secret-doc_b-")   # the rebuild went ahead after
    manager.forget_documents(["doc_c"])
    assert not archive.exists()


# --------------------------------------------------------------------------- #
# A write a delete passed over, then cut short
# --------------------------------------------------------------------------- #

# Builds 'x' from doc_a + doc_c in a process of its own; once its files are on
# disk, doc_c is deleted (passing over the claimed 'x') and the process stops
# before the build can check itself or clean up.
_STOPPED_MID_BUILD = r"""
import os, sys
sys.path.insert(0, sys.argv[1])
from pathlib import Path
from src.indexing import IndexManager, IndexRegistry
from tests.test_index_forget import _passages, _profile, _vectors

root = Path(sys.argv[2])
manager = IndexManager(registry=IndexRegistry(path=root / "reg.json"),
                       indices_root=root / "named", exports_root=root / "exports")
real_build_store = manager._build_store

def build_store(profile, *, persist_directory):
    store = real_build_store(profile, persist_directory=persist_directory)
    real_add = store.add_documents

    def add_documents(**kwargs):
        real_add(**kwargs)
        manager.forget_documents(["doc_c"])
        os._exit(0)

    store.add_documents = add_documents
    return store

manager._build_store = build_store
texts, ids, metas = _passages("doc_a", "doc_c")
manager.create_index(_profile("x"), texts, _vectors(len(texts)), metas, ids, overwrite=sys.argv[3] == "overwrite")
"""


def _stop_mid_build(manager, *, overwrite=False):
    repo = Path(__file__).resolve().parents[1]
    root = manager.indices_root.parent
    subprocess.run([sys.executable, "-c", _STOPPED_MID_BUILD, str(repo), str(root), "overwrite" if overwrite else ""],
                   check=True, timeout=120)


def _restart(manager):
    return IndexManager(registry=IndexRegistry(path=manager.registry.path),
                        indices_root=manager.indices_root, exports_root=manager.exports_root)


def _marked(manager, name):
    return (manager.indices_root / f".{name}.forgotten").is_file()


def test_a_build_passed_over_by_a_delete_and_cut_short_is_removed_at_start(manager):
    _create(manager, "kept", "doc_a")
    _stop_mid_build(manager)
    assert _marked(manager, "x") and _text_found(manager.index_dir("x"), "secret-doc_c-")

    restarted = _restart(manager)
    assert manager.index_dir("x").exists()          # making a manager removes nothing
    assert restarted.remove_condemned_folders() == ["x"]

    assert [p.name for p in manager.indices_root.iterdir()] == ["kept"]
    assert not _text_found(manager.indices_root, "secret-doc_c-")
    assert restarted.registry.names() == ["kept"]


def test_a_rebuild_cut_short_after_a_delete_loses_its_folder_but_not_its_entry(manager):
    # The old files went when the rebuild began: the folder is the unfinished rebuild.
    _create(manager, "x", "doc_a")
    _stop_mid_build(manager, overwrite=True)

    restarted = _restart(manager)
    assert restarted.remove_condemned_folders() == ["x"]

    assert restarted.registry.names() == ["x"]
    with pytest.raises(IndexRegistryError, match="directory missing"):
        restarted.load_index("x")
    assert list(manager.indices_root.iterdir()) == []


@pytest.mark.parametrize("saved", ["{cut short", json.dumps({"version": 99, "active": None, "profiles": {}})],
                         ids=["unreadable", "other-version"])
def test_start_removes_nothing_unmarked_even_when_the_registry_reads_as_empty(manager, saved):
    # The registry then starts empty: every index would look unlisted.
    _create(manager, "a", "doc_a")
    _create(manager, "b", "doc_b")
    _create(manager, "unlisted", "doc_c")
    manager.registry.remove("unlisted")
    (manager.indices_root / ".not a name.forgotten").touch()   # not a marker of any index
    manager.registry.path.write_text(saved)

    restarted = _restart(manager)
    assert restarted.registry.names() == []
    assert restarted.remove_condemned_folders() == []
    assert sorted(p.name for p in manager.indices_root.iterdir()) == [".not a name.forgotten", "a", "b", "unlisted"]


def test_a_build_passed_over_by_a_delete_of_another_file_registers_unmarked(manager, monkeypatch):
    seen = []

    def delete():
        manager.forget_documents(["doc_c"])
        seen.append(_marked(manager, "x"))

    _during_rebuild(manager, monkeypatch, delete)
    _rebuild(manager, "doc_a")

    assert seen == [True]
    assert manager.registry.names() == ["x"] and not _marked(manager, "x")
    assert manager.remove_condemned_folders() == []
    assert len(manager.load_index("x").records()) == 3


def test_a_delete_before_a_claimed_build_has_a_folder_still_marks_it(manager, monkeypatch):
    real_start = manager._start_writing
    seen = []

    def start_writing(name, **kwargs):
        real_start(name, **kwargs)
        manager.forget_documents(["doc_c"])
        seen.append((_marked(manager, name), manager.index_dir(name).exists()))

    monkeypatch.setattr(manager, "_start_writing", start_writing)
    with pytest.raises(IndexRegistryError, match="deleted while it was being built"):
        _create(manager, "x", "doc_a", "doc_c")

    assert seen == [(True, False)]
    assert list(manager.indices_root.iterdir()) == []   # neither folder nor marker
    assert manager._building == set()


def test_a_build_whose_mark_cannot_be_removed_is_not_registered(manager, monkeypatch):
    real_unlink = Path.unlink

    def unlink(self, *args, **kwargs):
        if self.name.endswith(".forgotten"):
            raise PermissionError(13, "Permission denied")
        return real_unlink(self, *args, **kwargs)

    def delete_another_file():
        manager.forget_documents(["doc_zzz"])
        monkeypatch.setattr(Path, "unlink", unlink)

    _during_rebuild(manager, monkeypatch, delete_another_file)
    with pytest.raises(PermissionError):
        _rebuild(manager, "doc_a")
    monkeypatch.setattr(Path, "unlink", real_unlink)

    assert manager.registry.names() == []
    assert not manager.index_dir("x").exists()
    assert manager._building == set()
    assert manager.remove_condemned_folders() == []   # only the marker was left
    assert list(manager.indices_root.iterdir()) == []


def test_start_cleanup_leaves_a_name_being_written_alone(manager, monkeypatch):
    seen = []

    def delete_then_clean():
        manager.forget_documents(["doc_zzz"])
        seen.append(manager.remove_condemned_folders())
        seen.append((_marked(manager, "x"), manager.index_dir("x").exists()))

    _during_rebuild(manager, monkeypatch, delete_then_clean)
    _rebuild(manager, "doc_a")

    assert seen == [[], (True, True)]
    assert manager.registry.names() == ["x"] and not _marked(manager, "x")


def test_start_cleanup_copes_with_no_folder_at_all(manager):
    shutil.rmtree(manager.indices_root)
    assert manager.remove_condemned_folders() == []


def test_failed_build_leaves_no_files(manager, monkeypatch):
    real_build_store = manager._build_store

    def build_store(profile, *, persist_directory):
        store = real_build_store(profile, persist_directory=persist_directory)

        def add_documents(**kwargs):
            raise RuntimeError("disk full")

        store.add_documents = add_documents
        return store

    monkeypatch.setattr(manager, "_build_store", build_store)
    with pytest.raises(RuntimeError):
        _create(manager, "broken", "doc_a")
    assert not manager.index_dir("broken").exists()


# --------------------------------------------------------------------------- #
# Concurrency
# --------------------------------------------------------------------------- #


def test_concurrent_builds_and_deletes_never_keep_deleted_text(manager):
    with_c = [_profile(f"with_c_{i}") for i in range(4)]
    without_c = [_profile(f"without_c_{i}") for i in range(4)]  # all read before the delete
    errors: list = []

    def build(profile, docs):
        try:
            _create(manager, profile.name, *docs, profile=profile)
        except IndexRegistryError as exc:
            errors.append(str(exc))

    threads = [threading.Thread(target=build, args=(p, ("doc_a", "doc_c"))) for p in with_c]
    threads += [threading.Thread(target=build, args=(p, ("doc_b",))) for p in without_c]
    threads.append(threading.Thread(target=manager.forget_documents, args=(["doc_c"],)))
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert sorted(manager.registry.names()) == sorted(p.name for p in without_c)
    assert all("deleted while it was being built" in e for e in errors)
    assert not _text_found(manager.indices_root, "secret-doc_c-")
    assert sorted(p.name for p in manager.indices_root.iterdir()) == sorted(p.name for p in without_c)


class _TellingLock:
    """The manager's lock, able to run something the moment it is next let go:
    the first instant at which another thread's delete could get in."""

    def __init__(self):
        self._lock = threading.RLock()
        self.depth = 0
        self.on_release = None

    def __enter__(self):
        self._lock.acquire()
        self.depth += 1
        return self

    def __exit__(self, *exc):
        self.depth -= 1
        self._lock.release()
        if self.depth == 0 and self.on_release is not None:
            run, self.on_release = self.on_release, None
            run()


def _delete_right_after_registering(manager, monkeypatch, forget):
    """Make ``forget(manager)`` run at the first instant another thread could run
    it once an index is registered: at once if the lock is not held, otherwise
    as the lock is let go. Returns the list its result is appended to."""
    lock = _TellingLock()
    monkeypatch.setattr(manager, "_lock", lock)
    real_register = manager.registry.register
    removed = []

    def register(profile, **kwargs):
        real_register(profile, **kwargs)
        monkeypatch.setattr(manager.registry, "register", real_register)  # once
        if lock.depth == 0:
            removed.append(forget(manager))
        else:
            lock.on_release = lambda: removed.append(forget(manager))

    monkeypatch.setattr(manager.registry, "register", register)
    return removed


def _forget_doc_c(manager):
    return manager.forget_documents(["doc_c"])


def test_a_delete_landing_just_after_a_build_registers_still_removes_it(manager, monkeypatch):
    # Forgetting leaves a name alone while it is being written, trusting the
    # writer to check itself. This writer already has: it must not still count.
    removed = _delete_right_after_registering(manager, monkeypatch, _forget_doc_c)
    _create(manager, "just_done", "doc_a", "doc_c")

    assert removed == [["just_done"]]
    assert manager.registry.names() == []
    assert not manager.index_dir("just_done").exists()
    assert not _text_found(manager.indices_root, "secret-doc_c-")


def test_emptying_the_library_just_after_a_build_registers_removes_it_whole(manager, monkeypatch):
    removed = _delete_right_after_registering(manager, monkeypatch, lambda m: m.forget_all())
    _create(manager, "just_done", "doc_a")

    assert removed == [["just_done"]]
    assert manager.registry.names() == []
    assert not manager.index_dir("just_done").exists()   # not only its entry


def test_a_delete_landing_just_after_a_build_keeps_an_index_without_the_file(manager, monkeypatch):
    removed = _delete_right_after_registering(manager, monkeypatch, _forget_doc_c)
    _create(manager, "unrelated", "doc_a")

    assert removed == [[]]
    assert manager.registry.names() == ["unrelated"]
    assert _text_found(manager.index_dir("unrelated"), "secret-doc_a-")


def test_a_name_is_free_again_as_soon_as_its_build_registers(manager, monkeypatch):
    # The name must not stay claimed after registering, nor be let go a second
    # time later: that would let go of the next build of the same name.
    seen = []
    removed = _delete_right_after_registering(manager, monkeypatch, lambda m: seen.append(set(m._building)) or [])
    _create(manager, "again", "doc_a")
    assert removed == [[]] and seen == [set()]

    real_build_store = manager._build_store
    claimed = []

    def build_store(profile, *, persist_directory):
        claimed.append(set(manager._building))
        return real_build_store(profile, persist_directory=persist_directory)

    monkeypatch.setattr(manager, "_build_store", build_store)
    texts, ids, metas = _passages("doc_b")
    manager.create_index(_profile("again"), texts, _vectors(len(texts)), metas, ids, overwrite=True)
    assert claimed == [{"again"}] and manager._building == set()


def test_import_refuses_documents_deleted_while_it_ran(manager, temp_dir, monkeypatch):
    _create(manager, "orig", "doc_a", "doc_c")
    archive = manager.export_index("orig", temp_dir / "elsewhere")
    real_copy = shutil.copy2
    removed = []

    def copy2(src, dst, **kwargs):
        if not removed:
            removed.append(manager.forget_documents(["doc_c"]))  # lands while the files are copied
        return real_copy(src, dst, **kwargs)

    monkeypatch.setattr(shutil, "copy2", copy2)
    with pytest.raises(IndexRegistryError, match="deleted while it was being imported"):
        manager.import_index(archive, name="copy")

    assert removed == [["orig"]]   # the import's own files are left to the import
    assert manager.registry.names() == []
    assert not manager.index_dir("copy").exists()
    assert not _text_found(manager.indices_root, "secret-doc_c-")


def test_import_started_before_a_delete_does_not_register(manager, temp_dir, monkeypatch):
    # The archive is opened, then the file is deleted before any of it is written.
    _create(manager, "orig", "doc_a", "doc_c")
    archive = manager.export_index("orig", temp_dir / "elsewhere")
    real_start = manager._start_writing

    def start_writing(name, **kwargs):
        manager.forget_documents(["doc_c"])
        real_start(name, **kwargs)

    monkeypatch.setattr(manager, "_start_writing", start_writing)
    with pytest.raises(IndexRegistryError, match="deleted while it was being imported"):
        manager.import_index(archive, name="copy")

    assert manager.registry.names() == []
    assert not manager.index_dir("copy").exists()


def test_a_delete_landing_just_after_an_import_registers_still_removes_it(manager, temp_dir, monkeypatch):
    _create(manager, "orig", "doc_a", "doc_c")
    archive = manager.export_index("orig", temp_dir / "elsewhere")
    removed = _delete_right_after_registering(manager, monkeypatch, _forget_doc_c)
    manager.import_index(archive, name="copy")

    assert removed == [["copy", "orig"]]
    assert manager.registry.names() == []
    assert not _text_found(manager.indices_root, "secret-doc_c-")


def test_import_is_unaffected_by_a_delete_of_another_file(manager, temp_dir, monkeypatch):
    _create(manager, "orig", "doc_a")
    archive = manager.export_index("orig", temp_dir / "elsewhere")
    real_copy = shutil.copy2

    def copy2(src, dst, **kwargs):
        manager.forget_documents(["doc_c"])
        return real_copy(src, dst, **kwargs)

    monkeypatch.setattr(shutil, "copy2", copy2)
    manager.import_index(archive, name="copy")

    assert sorted(manager.registry.names()) == ["copy", "orig"]
    assert _text_found(manager.index_dir("copy"), "secret-doc_a-")


def test_failed_import_leaves_no_files(manager, temp_dir, monkeypatch):
    _create(manager, "orig", "doc_a")
    archive = manager.export_index("orig", temp_dir / "elsewhere")

    def copy2(src, dst, **kwargs):
        Path(dst).write_bytes(b"secret-doc_a-half")
        raise OSError("disk full")

    monkeypatch.setattr(shutil, "copy2", copy2)
    with pytest.raises(OSError):
        manager.import_index(archive, name="copy")

    assert not manager.index_dir("copy").exists()
    assert manager.registry.names() == ["orig"]


def test_export_root_defaults_to_the_servers_export_folder(monkeypatch, temp_dir):
    from src.config import get_settings

    monkeypatch.setattr(get_settings().app, "project_root", temp_dir)
    manager = IndexManager(registry=IndexRegistry(path=temp_dir / "r.json"))
    assert manager.exports_root == temp_dir / "var" / "exports"
    assert manager.indices_root == temp_dir / "indices" / "named"


def test_manifest_lists_each_document_once(manager):
    _create(manager, "m", "doc_b", "doc_a")
    data = json.loads((manager.index_dir("m") / "_documents.json").read_text())
    assert data["document_ids"] == ["doc_a", "doc_b"]
