"""
Lifecycle of named vector indexes: create, load, delete, export, import.

Index data lives under ``indices/named/<name>/``; metadata in
:class:`IndexRegistry`. The manager works on already-embedded data, so it has no
dependency on the pipeline or a model.

A named index is a snapshot holding the text of every passage it was built
from, so when documents leave the library the indexes (and server-side exports)
holding them are removed: see :meth:`IndexManager.forget_documents`.
"""

from __future__ import annotations

import json
import os
import shutil
import tempfile
import threading
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Set

import numpy as np

from src.indexing.profile import IndexProfile
from src.indexing.registry import IndexRegistry, IndexRegistryError, validate_index_name
from src.logging_setup import get_logger

logger = get_logger(__name__)

# Fixed collection name within an index directory — keeps the on-disk file
# names deterministic regardless of the global settings.
INDEX_COLLECTION = "index"
PROFILE_ARCHIVE_NAME = "_index_profile.json"
# Written into every index directory (and so into its exports): the documents
# its passages come from. Finding them must not mean loading vectors or text.
DOCUMENTS_MANIFEST = "_documents.json"


def _document_of(metadata: Optional[Mapping[str, Any]], chunk_id: Optional[str]) -> Optional[str]:
    """The document a passage belongs to: its ``document_id``, else the prefix
    of a pipeline chunk id (``<document_id>:<index>:<hash>``)."""
    doc = (metadata or {}).get("document_id")
    if doc:
        return str(doc)
    if chunk_id and ":" in chunk_id:
        return chunk_id.split(":", 1)[0]
    return None


def _documents_of(metadatas: Iterable[Optional[Mapping[str, Any]]], ids: Iterable[Optional[str]]) -> Set[str]:
    return {doc for meta, cid in zip(metadatas, ids) if (doc := _document_of(meta, cid))}


def _manifest_documents(data: Mapping[str, Any]) -> Set[str]:
    return {str(d) for d in data["document_ids"]}


def _sidecar_documents(data: Mapping[str, Any]) -> Set[str]:
    """Documents named by a FAISS sidecar (its ``ids`` and ``metadatas``)."""
    return _documents_of(data["metadatas"], data["ids"])


def _write_manifest(directory: Path, document_ids: Set[str]) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / DOCUMENTS_MANIFEST
    tmp = target.with_suffix(".tmp")
    tmp.write_text(json.dumps({"version": 1, "document_ids": sorted(document_ids)}), encoding="utf-8")
    os.replace(tmp, target)


def _is_index_name(name: str) -> bool:
    try:
        validate_index_name(name)
    except IndexRegistryError:
        return False
    return True


class IndexManager:
    """Build, load, switch, delete, export and import named vector indexes."""

    def __init__(
        self,
        registry: Optional[IndexRegistry] = None,
        indices_root: Optional[Path] = None,
        exports_root: Optional[Path] = None,
    ):
        if indices_root is None:
            from src.config import get_settings

            project_root = Path(get_settings().app.project_root)
            indices_root = project_root / "indices" / "named"
            if exports_root is None:
                # Where the export route keeps archives. Only defaulted with the
                # indices root, so a manager on a test folder never touches it.
                exports_root = project_root / "var" / "exports"
        self.indices_root = Path(indices_root)
        self.indices_root.mkdir(parents=True, exist_ok=True)
        self.exports_root = Path(exports_root) if exports_root is not None else None
        self.registry = registry or IndexRegistry()

        # Guards the three below. A build registers under it, and forgetting
        # runs under it, so a build either registers first (and is then
        # removed) or sees what was forgotten and refuses to register.
        self._lock = threading.RLock()
        self._building: Set[str] = set()
        self._forgotten: Dict[str, float] = {}  # document id -> when it was forgotten
        self._forgot_all_at: Optional[float] = None

    # ------------------------------------------------------------------ #
    # Paths
    # ------------------------------------------------------------------ #

    def index_dir(self, name: str) -> Path:
        validate_index_name(name)
        return self.indices_root / name

    # ------------------------------------------------------------------ #
    # Store construction
    # ------------------------------------------------------------------ #

    def _build_store(self, profile: IndexProfile, *, persist_directory: Path):
        from src.vector_store import make_vector_store

        persist_directory.mkdir(parents=True, exist_ok=True)

        if profile.backend == "chromadb":
            return make_vector_store(
                persist_directory=str(persist_directory),
                collection_name=INDEX_COLLECTION,
                backend="chromadb",
            )
        if profile.backend == "faiss":
            kwargs = self._faiss_store_kwargs(profile)
            return make_vector_store(
                persist_directory=str(persist_directory),
                collection_name=INDEX_COLLECTION,
                backend="faiss",
                **kwargs,
            )
        raise IndexRegistryError(f"Unknown backend in profile: {profile.backend!r}")

    def _faiss_store_kwargs(self, profile: IndexProfile) -> Dict[str, Any]:
        """Translate a profile into FAISSVectorStore constructor kwargs.

        A recipe id becomes a ``factory_string``; anything else uses the plain
        hnsw/flat/ivf knobs.
        """
        from src.indexing import recipes as _recipes

        bp = dict(profile.build_params or {})
        sp = dict(profile.search_params or {})
        kwargs: Dict[str, Any] = {"index_type": profile.index_type}

        if profile.index_type in _recipes.RECIPES:
            params = _recipes.resolve_params(profile.index_type, {**bp, **sp})
            kwargs["factory_string"] = _recipes.build_factory_string(profile.index_type, params)
            for param, kwarg in (
                ("efSearch", "hnsw_ef_search"), ("M", "hnsw_m"),
                ("efConstruction", "hnsw_ef_construction"), ("nprobe", "nprobe"),
            ):
                if param in params:
                    kwargs[kwarg] = params[param]
            return kwargs

        if "hnsw_m" in bp:
            kwargs["hnsw_m"] = bp["hnsw_m"]
        if "hnsw_ef_construction" in bp:
            kwargs["hnsw_ef_construction"] = bp["hnsw_ef_construction"]
        if "hnsw_ef_search" in sp:
            kwargs["hnsw_ef_search"] = sp["hnsw_ef_search"]
        return kwargs

    # ------------------------------------------------------------------ #
    # Lifecycle
    # ------------------------------------------------------------------ #

    def create_index(
        self,
        profile: IndexProfile,
        texts: Sequence[str],
        embeddings: Sequence[Sequence[float]],
        metadatas: Optional[Sequence[Dict[str, Any]]] = None,
        ids: Optional[Sequence[str]] = None,
        *,
        make_active: bool = False,
        overwrite: bool = False,
    ) -> IndexProfile:
        """Build + populate a new named index, then register its profile.

        ``profile.created_at`` is taken as the moment the passages were read
        from the library: if any of their documents (or the whole library) was
        forgotten since, the index is not registered and its files are removed.
        """
        validate_index_name(profile.name)
        if self.registry.exists(profile.name) and not overwrite:
            raise IndexRegistryError(f"Index {profile.name!r} already exists")

        emb = np.asarray(embeddings, dtype=np.float32)
        if emb.ndim != 2:
            raise ValueError(f"embeddings must be 2D; got shape {emb.shape}")

        dim = int(emb.shape[1]) if emb.size else profile.vector_dimension
        profile.vector_dimension = dim
        profile.num_vectors = len(texts)
        profile.created_at = profile.created_at or time.time()
        profile.touch()
        documents = _documents_of(
            metadatas if metadatas is not None else [None] * len(texts),
            ids if ids is not None else [None] * len(texts),
        )

        target = self.index_dir(profile.name)
        self._start_writing(profile.name)
        try:
            if target.exists() and overwrite:
                shutil.rmtree(target, ignore_errors=True)
            # First, so any passage text on disk is always described.
            _write_manifest(target, documents)
            store = self._build_store(profile, persist_directory=target)
            if len(texts):
                store.add_documents(
                    texts=list(texts),
                    embeddings=emb.tolist(),
                    metadatas=list(metadatas) if metadatas is not None else None,
                    ids=list(ids) if ids is not None else None,
                )
            self._finish_writing(
                profile, documents, profile.created_at, "built", make_active=make_active, overwrite=overwrite
            )
        except BaseException:
            # A failed or refused build leaves no half-written text behind.
            shutil.rmtree(target, ignore_errors=True)
            self._stop_writing(profile.name)
            raise
        logger.info(
            "Created index %r (backend=%s type=%s dim=%d n=%d)",
            profile.name, profile.backend, profile.index_type, dim, profile.num_vectors,
        )
        return profile

    def load_index(self, name: str):
        """Return a live store handle for the named index (reads from disk)."""
        profile = self.registry.get(name)
        target = self.index_dir(name)
        if not target.exists():
            raise IndexRegistryError(
                f"Index directory missing for {name!r}: {target}"
            )
        store = self._build_store(profile, persist_directory=target)
        problem = getattr(store, "load_error", None)
        if problem:
            # Otherwise it would go live as an empty index and every search would find nothing.
            raise IndexRegistryError(f"Index {name!r} could not be loaded from disk ({problem}). Build it again.")
        return store

    def delete_index(self, name: str) -> IndexProfile:
        """Remove the profile from the registry and delete its directory."""
        profile = self.registry.remove(name)
        target = self.index_dir(name)
        if target.exists():
            shutil.rmtree(target, ignore_errors=True)
        logger.info("Deleted index %r", name)
        return profile

    # ------------------------------------------------------------------ #
    # Export / import
    # ------------------------------------------------------------------ #

    def export_index(self, name: str, dest: Path) -> Path:
        """Archive an index (data + profile) to a ``.zip`` at ``dest``.

        ``dest`` may be a directory (the archive is named ``<name>.zip``) or a
        full ``.zip`` path. Returns the archive path.
        """
        profile = self.registry.get(name)
        src_dir = self.index_dir(name)
        if not src_dir.exists():
            raise IndexRegistryError(f"Index directory missing for {name!r}")

        dest = Path(dest)
        if dest.is_dir() or dest.suffix != ".zip":
            dest.mkdir(parents=True, exist_ok=True)
            archive_path = dest / f"{name}.zip"
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            archive_path = dest

        import json

        with zipfile.ZipFile(archive_path, "w", zipfile.ZIP_DEFLATED) as zf:
            # Embed the profile so an import is fully self-describing.
            zf.writestr(PROFILE_ARCHIVE_NAME, json.dumps(profile.to_dict(), indent=2))
            for file in src_dir.rglob("*"):
                if file.is_file():
                    zf.write(file, arcname=str(Path("data") / file.relative_to(src_dir)))
        logger.info("Exported index %r to %s", name, archive_path)
        return archive_path

    def import_index(
        self,
        src: Path,
        name: Optional[str] = None,
        *,
        make_active: bool = False,
        overwrite: bool = False,
    ) -> IndexProfile:
        """Restore an archived index. ``name`` overrides the archived name.

        Like a build, it is not registered if any document it holds (or the
        whole library) was forgotten after it began, and then leaves no files.
        """
        src = Path(src)
        # Read under the lock, so never while a delete is at work: that delete
        # may be removing this very archive, and must fall before or after.
        with self._lock:
            started = time.time()
        if not src.exists():
            raise IndexRegistryError(f"Archive not found: {src}")

        import json

        with zipfile.ZipFile(src, "r") as zf:
            # Guard against zip-slip: no member may escape the extraction root.
            for member in zf.namelist():
                if member.startswith("/") or ".." in Path(member).parts:
                    raise IndexRegistryError(f"Unsafe path in archive: {member!r}")
            try:
                profile_data = json.loads(zf.read(PROFILE_ARCHIVE_NAME).decode("utf-8"))
            except KeyError as exc:
                raise IndexRegistryError(
                    f"Archive missing {PROFILE_ARCHIVE_NAME}; not a VectorFlow index export"
                ) from exc

            profile = IndexProfile.from_dict(profile_data)
            if name is not None:
                profile.name = name
            validate_index_name(profile.name)

            if self.registry.exists(profile.name) and not overwrite:
                raise IndexRegistryError(f"Index {profile.name!r} already exists")

            target = self.index_dir(profile.name)
            self._start_writing(profile.name)
            try:
                if target.exists():
                    shutil.rmtree(target, ignore_errors=True)
                target.mkdir(parents=True, exist_ok=True)

                with tempfile.TemporaryDirectory() as tmp:
                    zf.extractall(tmp)
                    data_dir = Path(tmp) / "data"
                    if data_dir.exists():
                        for file in data_dir.rglob("*"):
                            if file.is_file():
                                rel = file.relative_to(data_dir)
                                out = target / rel
                                out.parent.mkdir(parents=True, exist_ok=True)
                                shutil.copy2(file, out)

                profile.touch()
                # Unknown documents (None) are taken to include any deleted since.
                self._finish_writing(
                    profile, self._documents_held(target), started, "imported",
                    make_active=make_active, overwrite=overwrite,
                )
            except BaseException:
                # A failed or refused import leaves no half-written text behind.
                shutil.rmtree(target, ignore_errors=True)
                self._stop_writing(profile.name)
                raise
        logger.info("Imported index %r from %s", profile.name, src)
        return profile

    # ------------------------------------------------------------------ #
    # Forgetting deleted documents
    # ------------------------------------------------------------------ #

    def forget_documents(self, document_ids: Iterable[str]) -> List[str]:
        """Remove every named index holding a passage of these documents.

        Call it after the documents left the library. Each index directory, and
        each export kept under ``exports_root``, is judged by the documents it
        records; one whose record cannot be read (half-written, corrupt) is
        removed too, since it may hold the text. An index whose files are
        already gone holds nothing and is left alone. A build or import still
        running is left to finish: it refuses to register if it holds any of
        these documents. Returns the names of the indexes removed.
        """
        # One id passed bare would otherwise be read as its characters.
        wanted = {document_ids} if isinstance(document_ids, str) else set(document_ids)
        if not wanted:
            return []
        with self._lock:
            now = time.time()
            for doc in wanted:
                self._forgotten[doc] = now
            return self._forget(wanted)

    def forget_all(self) -> List[str]:
        """Remove every named index and export: the library was replaced or emptied.

        Builds still running from the old library refuse to register.
        Returns the names of the indexes removed.
        """
        with self._lock:
            self._forgot_all_at = time.time()
            return self._forget(None)

    def _forget(self, wanted: Optional[Set[str]]) -> List[str]:
        """Remove indexes and exports holding any ``wanted`` document, or all
        of them when ``None``. The caller holds ``self._lock``."""
        names = set(self.registry.names())
        if self.indices_root.is_dir():
            names |= {p.name for p in self.indices_root.iterdir() if p.is_dir() and _is_index_name(p.name)}

        entries: List[str] = []
        directories: List[Path] = []
        for name in sorted(names):
            directory = self.indices_root / name
            if name in self._building:
                # Its directory holds the running build, which checks itself
                # before registering; an older entry of that name lost its files
                # when the rebuild began, so only "everything" removes it.
                if wanted is None and self.registry.exists(name):
                    entries.append(name)
                continue
            if wanted is not None:
                held = self._documents_held(directory) if directory.exists() else set()
                if held is not None and not held & wanted:
                    continue
            if self.registry.exists(name):
                entries.append(name)
            if directory.exists():
                directories.append(directory)

        try:
            self.registry.remove_many(entries)
        finally:
            # The text goes even if saving the registry failed.
            for directory in directories:
                self._remove_tree(directory)
            self._forget_exports(wanted)

        removed = sorted(set(entries) | {d.name for d in directories})
        if removed:
            logger.info("Removed %d named indexes holding deleted documents: %s", len(removed), ", ".join(removed))
        return removed

    def _forget_exports(self, wanted: Optional[Set[str]]) -> None:
        if self.exports_root is None or not self.exports_root.is_dir():
            return
        for archive in sorted(self.exports_root.glob("*.zip")):
            held = self._documents_in_archive(archive)
            if held is not None and not (held if wanted is None else held & wanted):
                continue  # holds none of them, or is not an export of ours at all
            try:
                archive.unlink()
                logger.info("Removed index export %s", archive)
            except FileNotFoundError:
                pass
            except OSError as exc:
                logger.error("Could not remove index export %s, which holds deleted text: %s", archive, exc)

    def _documents_held(self, directory: Path) -> Optional[Set[str]]:
        """Documents whose passages ``directory`` holds; ``None`` if unknown.

        Reads the manifest. An index built before there was one is read from
        its passage metadata (never its vectors), and gets a manifest for next
        time.
        """
        try:
            manifest = directory / DOCUMENTS_MANIFEST
            if manifest.is_file():
                return _manifest_documents(json.loads(manifest.read_text(encoding="utf-8")))
            sidecar = directory / f"{INDEX_COLLECTION}.json"
            if sidecar.is_file():  # FAISS
                held = _sidecar_documents(json.loads(sidecar.read_text(encoding="utf-8")))
            elif (directory / "chroma.sqlite3").is_file():
                from src.vector_store import make_vector_store

                store = make_vector_store(
                    persist_directory=str(directory), collection_name=INDEX_COLLECTION, backend="chromadb",
                )
                held = {d for r in store.records() if (d := _document_of(r["metadata"], r["chunk_id"]))}
            elif not any(f.is_file() for f in directory.rglob("*")):
                return set()
            else:
                return None
        except Exception as exc:
            logger.warning("Cannot tell which documents %s holds (%s); treating it as holding any", directory, exc)
            return None
        try:
            _write_manifest(directory, held)
        except OSError as exc:
            logger.warning("Could not record the documents of %s: %s", directory, exc)
        return held

    @staticmethod
    def _documents_in_archive(archive: Path) -> Optional[Set[str]]:
        """Documents an export holds; ``None`` if it cannot be read.

        A readable archive without an index profile is somebody else's file
        that happens to be in the folder: it holds nothing of ours and is never
        removed.
        """
        try:
            with zipfile.ZipFile(archive) as zf:
                members = set(zf.namelist())
                if PROFILE_ARCHIVE_NAME not in members:
                    return set()
                manifest = f"data/{DOCUMENTS_MANIFEST}"
                if manifest in members:
                    return _manifest_documents(json.loads(zf.read(manifest)))
                sidecar = f"data/{INDEX_COLLECTION}.json"
                if sidecar in members:
                    return _sidecar_documents(json.loads(zf.read(sidecar)))
        except Exception as exc:
            logger.warning("Cannot read index export %s (%s); treating it as holding any document", archive, exc)
        return None

    @staticmethod
    def _remove_tree(directory: Path) -> None:
        shutil.rmtree(directory, ignore_errors=True)
        if directory.exists():
            logger.error("Could not fully remove %s, which holds deleted text", directory)

    def _forgotten_since(self, documents: Optional[Set[str]], since: float) -> bool:
        """Whether any of ``documents`` (or everything) was forgotten at or after
        ``since``. ``None`` means the documents are unknown: any forgetting counts."""
        if self._forgot_all_at is not None and self._forgot_all_at >= since:
            return True
        if documents is None:
            return any(at >= since for at in self._forgotten.values())
        return any(self._forgotten.get(doc, -1.0) >= since for doc in documents)

    def _start_writing(self, name: str) -> None:
        """Claim ``name`` while its files are written; forgetting leaves them to the writer."""
        with self._lock:
            if name in self._building:
                raise IndexRegistryError(f"Index {name!r} is already being built")
            self._building.add(name)

    def _stop_writing(self, name: str) -> None:
        """Give ``name`` up after a write that failed, once its files are gone."""
        with self._lock:
            self._building.discard(name)

    def _finish_writing(
        self,
        profile: IndexProfile,
        documents: Optional[Set[str]],
        since: float,
        done: str,
        *,
        make_active: bool,
        overwrite: bool,
    ) -> None:
        """Register a written index and give its name up, as one step.

        Forgetting leaves a claimed name to its writer, which checks here. The
        check, the registration and giving the name up share one hold of the
        lock: given up any later, a delete landing in between would pass over
        an index that had already checked, and the deleted text would stay.
        Refuses if any of ``documents`` was forgotten at or after ``since``.
        """
        with self._lock:
            if self._forgotten_since(documents, since):
                raise IndexRegistryError(
                    f"Index {profile.name!r} holds documents that were deleted while it was being {done}"
                )
            self.registry.register(profile, make_active=make_active, overwrite=overwrite)
            self._building.discard(profile.name)
