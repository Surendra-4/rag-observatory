"""
Lifecycle of named vector indexes: create, load, delete, export.

Index data lives under ``indices/named/<name>/``; metadata in
:class:`IndexRegistry`. The manager works on already-embedded data, so it has no
dependency on the pipeline or a model.

An index is written in a folder aside and moved into its place once it is
complete, so a build that fails or is called off leaves the index it was to
replace as it was.

A named index is a snapshot holding the text of every passage it was built
from, so when documents leave the library the indexes (and server-side exports)
holding them are removed: see :meth:`IndexManager.forget_documents`.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import threading
import time
import uuid
import zipfile
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Sequence, Set

import numpy as np

from src.indexing.profile import IndexProfile
from src.indexing.recipes import resolve_params, store_arguments
from src.indexing.registry import IndexBusyError, IndexRegistry, IndexRegistryError, validate_index_name
from src.logging_setup import get_logger, why_not
from src.vector_store import make_vector_store, release_chroma_folder

logger = get_logger(__name__)

# Fixed collection name within an index directory — keeps the on-disk file
# names deterministic regardless of the global settings.
INDEX_COLLECTION = "index"
PROFILE_ARCHIVE_NAME = "_index_profile.json"
# Written into every index directory (and so into its exports): the documents
# its passages come from. Finding them must not mean loading vectors or text.
DOCUMENTS_MANIFEST = "_documents.json"
# ``<indices_root>/.<name>.<random>.aside``: an index being written, or one whose
# successor is taking its place. The leading dot keeps it apart from index folders.
_ASIDE = re.compile(r"\.(?P<name>.+)\.[0-9a-f]{32}\.aside")
# ``<indices_root>/.<name>.forgotten``: the index was deleted, but its folder could
# not be removed whole, so it may hold deleted text. Earlier versions wrote an index
# in its place, and left this when a file it might hold was deleted meanwhile.
FORGOTTEN_MARKER_SUFFIX = ".forgotten"


class Forgotten(List[str]):
    """The names of the indexes that were removed, and in ``not_cleaned`` how many
    stored ones, folders and exports, could not be removed whole: they may still
    hold the deleted text, and the log says which they are."""

    not_cleaned: int = 0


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


def _marked_name(filename: str) -> Optional[str]:
    """The index name a marker file stands for, or ``None`` if it is not one."""
    if not (filename.startswith(".") and filename.endswith(FORGOTTEN_MARKER_SUFFIX)):
        return None
    name = filename[1:-len(FORGOTTEN_MARKER_SUFFIX)]
    return name if _is_index_name(name) else None


def _busy_message(name: str) -> str:
    return f"Index {name!r} is being built right now. Try again when that has finished."


def _is_index_name(name: str) -> bool:
    try:
        validate_index_name(name)
    except IndexRegistryError:
        return False
    return True


class IndexManager:
    """Build, load, delete and export named vector indexes."""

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
        # removed) or sees what was forgotten and refuses to register. Loading,
        # deleting and exporting run whole under it too, and refuse a name being built.
        self._lock = threading.RLock()
        self._building: Dict[str, Path] = {}  # name -> the folder aside it is written in
        self._forgotten: Dict[str, float] = {}  # document id -> when it was forgotten
        self._forgot_all_at: Optional[float] = None

    # ------------------------------------------------------------------ #
    # Paths
    # ------------------------------------------------------------------ #

    def index_dir(self, name: str) -> Path:
        validate_index_name(name)
        return self.indices_root / name

    def _aside(self, name: str) -> Path:
        """A new folder name for ``name``, beside its place: see ``_ASIDE``."""
        return self.indices_root / f".{name}.{uuid.uuid4().hex}.aside"

    def _left_aside(self) -> Dict[Path, str]:
        """The folders aside that no build is writing, each with the name of its index."""
        writing = set(self._building.values())
        found = {p: _ASIDE.fullmatch(p.name) for p in sorted(self.indices_root.glob(".*.aside"))}
        return {p: match["name"] for p, match in found.items() if match and p not in writing}

    # ------------------------------------------------------------------ #
    # Store construction
    # ------------------------------------------------------------------ #

    def _build_store(self, profile: IndexProfile, *, persist_directory: Path):
        persist_directory.mkdir(parents=True, exist_ok=True)

        if profile.backend == "chromadb":
            return make_vector_store(
                persist_directory=str(persist_directory),
                collection_name=INDEX_COLLECTION,
                backend="chromadb",
            )
        if profile.backend == "faiss":
            settings = resolve_params(profile.index_type, {**profile.build_params, **profile.search_params})
            return make_vector_store(
                persist_directory=str(persist_directory),
                collection_name=INDEX_COLLECTION,
                backend="faiss",
                **store_arguments(profile.index_type, settings),
            )
        raise IndexRegistryError(f"Unknown backend in profile: {profile.backend!r}")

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
        overwrite: bool = False,
        before_registering: Optional[Callable[[], None]] = None,
    ) -> IndexProfile:
        """Build + populate a new named index, then register its profile.

        ``profile.created_at`` is taken as the moment the passages were read
        from the library: if any of their documents (or the whole library) was
        forgotten since, the index is not registered and its files are removed.
        ``before_registering`` runs once the index is written, before it takes
        its place: raising there calls the build off. A build that fails or is
        called off leaves nothing behind but the index it was to replace.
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
        documents = _documents_of(
            metadatas if metadatas is not None else [None] * len(texts),
            ids if ids is not None else [None] * len(texts),
        )

        written = self._start_writing(profile.name, overwrite=overwrite)
        try:
            # First, so any passage text on disk is always described.
            _write_manifest(written, documents)
            store = self._build_store(profile, persist_directory=written)
            if len(texts):
                store.add_documents(
                    texts=list(texts),
                    embeddings=emb.tolist(),
                    metadatas=list(metadatas) if metadatas is not None else None,
                    ids=list(ids) if ids is not None else None,
                )
            if profile.backend == "chromadb":
                store.close()  # its folder is about to be moved
            if before_registering is not None:
                before_registering()
            self._finish_writing(profile, documents, overwrite=overwrite)
        except BaseException:
            self._stop_writing(profile.name)
            raise
        logger.info(
            "Created index %r (backend=%s type=%s dim=%d n=%d)",
            profile.name, profile.backend, profile.index_type, dim, profile.num_vectors,
        )
        return profile

    def load_index(self, name: str):
        """Return a live store handle for the named index (reads from disk).

        Refused with :class:`IndexBusyError` while the index is being built
        again, and if it does not hold what it was built from: its files are
        missing or damaged, and searches would go by words alone. Runs whole
        under the manager's lock, so no build or delete changes the files while
        they are read.
        """
        with self._lock:
            if name in self._building:
                raise IndexBusyError(_busy_message(name))
            profile = self.registry.get(name)
            folder = self.index_dir(name)
            store = self._build_store(profile, persist_directory=folder) if folder.exists() else None
            held = None if store is None else store.get_stats()["total_documents"]
            if held != profile.num_vectors:
                logger.error("Index %r holds %s passages in %s, not %d", name, held, folder, profile.num_vectors)
                raise IndexRegistryError(f"Index {name!r} could not be loaded: its files are missing or damaged. Build it again.")
            return store

    def delete_index(self, name: str, *, before_removing: Optional[Callable[[], None]] = None) -> Forgotten:
        """Remove the profile from the registry and delete its directory. Returns
        what :meth:`forget_documents` does; an export of the index is kept.

        Refused with :class:`IndexBusyError` while the index is being built.
        ``before_removing`` runs once nothing stands in the way (the index
        exists and nobody is writing it), before anything is removed: the place
        to stop serving it.
        """
        with self._lock:
            if name in self._building:
                raise IndexBusyError(_busy_message(name))
            if not self.registry.exists(name):
                raise IndexRegistryError(f"No such index: {name!r}")
            if before_removing is not None:
                before_removing()
            self.registry.remove(name)
            deleted = Forgotten([name])
            deleted.not_cleaned = 0 if self._remove_folder(name) else 1
        logger.info("Deleted index %r", name)
        return deleted

    # ------------------------------------------------------------------ #
    # Export
    # ------------------------------------------------------------------ #

    def export_index(self, name: str, dest: Path) -> Path:
        """Archive an index (data + profile) to a ``.zip`` at ``dest``.

        ``dest`` may be a directory (the archive is named ``<name>.zip``) or a
        full ``.zip`` path. Returns the archive path.

        Runs whole under the manager's lock, and is refused with
        :class:`IndexBusyError` while the index is being built: so no write
        can change the files while they are read, and no forget can
        scan the exports before the archive is there. The archive is written
        beside its place and moved in when complete, so a failed export leaves
        no partial archive (and an earlier one stays as it was).
        """
        with self._lock:
            if name in self._building:
                raise IndexBusyError(_busy_message(name))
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

            # Named *.zip so that, if the process dies while writing it, the
            # next forget still finds it (and, unreadable, removes it).
            tmp = archive_path.with_name(f".{archive_path.stem}-{uuid.uuid4().hex}.zip")
            try:
                with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zf:
                    # With its profile, so the archive says what it holds.
                    zf.writestr(PROFILE_ARCHIVE_NAME, json.dumps(profile.to_dict(), indent=2))
                    for file in src_dir.rglob("*"):
                        if file.is_file():
                            zf.write(file, arcname=str(Path("data") / file.relative_to(src_dir)))
                os.replace(tmp, archive_path)
            except BaseException:
                tmp.unlink(missing_ok=True)
                raise
        logger.info("Exported index %r to %s", name, archive_path)
        return archive_path

    # ------------------------------------------------------------------ #
    # Forgetting deleted documents
    # ------------------------------------------------------------------ #

    def forget_documents(self, document_ids: Iterable[str]) -> Forgotten:
        """Remove every named index holding a passage of these documents.

        Call it after the documents left the library. Each index directory, and
        each export kept under ``exports_root``, is judged by the documents it
        records; one whose record cannot be read (half-written, corrupt) is
        removed too, since it may hold the text. An index whose files are
        already gone holds nothing and is left alone. A build still running is
        left to finish: it refuses to register if it holds any of these
        documents. Returns the names of the indexes removed, and how many could
        not be removed whole.
        """
        # One id passed bare would otherwise be read as its characters.
        wanted = {document_ids} if isinstance(document_ids, str) else set(document_ids)
        if not wanted:
            return Forgotten()
        with self._lock:
            now = time.time()
            for doc in wanted:
                self._forgotten[doc] = now
            return self._forget(wanted)

    def forget_all(self) -> Forgotten:
        """Remove every named index and export: the library was replaced or emptied.

        Builds still running from the old library refuse to register.
        Returns what :meth:`forget_documents` does.
        """
        with self._lock:
            self._forgot_all_at = time.time()
            return self._forget(None)

    def remove_condemned_folders(self) -> List[str]:
        """Remove the folders that a stop half-way left behind, or a delete that
        could not remove them, and return the names of their indexes. Call it
        when the server starts.

        Those are the folders aside, and the folder of each name with a marker
        (see ``FORGOTTEN_MARKER_SUFFIX``), whose entry, if it has one, stays and
        reads as missing. No other index folder is ever touched, registered or
        not, nor one being written now. A marker is kept, and tried again next
        time, if its folder could not be fully removed.
        """
        removed: List[str] = []
        with self._lock:
            for folder, name in self._left_aside().items():
                if self._remove_tree(folder):  # else logged, and tried again at the next start
                    removed.append(name)
            for marker in sorted(self.indices_root.glob(f".*{FORGOTTEN_MARKER_SUFFIX}")):
                marked = _marked_name(marker.name)
                if marked is None:
                    continue
                folder = self.indices_root / marked
                if folder.exists():
                    self._remove_tree(folder)
                    if folder.exists():
                        continue  # logged; the marker stays for the next start
                    removed.append(marked)
                try:
                    marker.unlink(missing_ok=True)
                except OSError as exc:
                    logger.error("Could not remove the marker of index %r: %s", marked, why_not(exc))
        if removed:
            logger.info("Removed %d index folders left by writes and deletes cut short: %s", len(removed), ", ".join(removed))
        return removed

    def _forget(self, wanted: Optional[Set[str]]) -> Forgotten:
        """Remove indexes and exports holding any ``wanted`` document, or all
        of them when ``None``. The caller holds ``self._lock``.

        A folder being written is left to its writer, which checks itself. The
        index it is to replace is judged like any other."""
        def holds_any(folder: Path) -> bool:
            if wanted is None:
                return True
            held = self._documents_held(folder)
            return held is None or not held.isdisjoint(wanted)

        names = set(self.registry.names())
        if self.indices_root.is_dir():
            names |= {p.name for p in self.indices_root.iterdir() if p.is_dir() and _is_index_name(p.name)}
        aside = [folder for folder in self._left_aside() if holds_any(folder)]
        removed = Forgotten()
        for name in sorted(names):
            folder = self.indices_root / name
            # An entry whose files are gone holds nothing: only "everything" removes it.
            if holds_any(folder) if folder.exists() else wanted is None:
                removed.append(name)

        try:
            self.registry.remove_many(removed)
        finally:
            # The text goes even if saving the registry failed.
            gone = [*map(self._remove_tree, aside), *map(self._remove_folder, removed)]
            removed.not_cleaned = gone.count(False) + self._forget_exports(wanted)

        if removed:
            logger.info("Removed %d named indexes holding deleted documents: %s", len(removed), ", ".join(removed))
        return removed

    def _forget_exports(self, wanted: Optional[Set[str]]) -> int:
        """Remove the exports holding any ``wanted`` document, or all of ours when
        ``None``. Returns how many could not be removed."""
        left = 0
        if self.exports_root is None or not self.exports_root.is_dir():
            return left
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
                logger.error("Could not remove index export %s, which holds deleted text: %s", archive, why_not(exc))
                left += 1
        return left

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
                store = make_vector_store(
                    persist_directory=str(directory), collection_name=INDEX_COLLECTION, backend="chromadb",
                )
                held = {d for r in store.records() if (d := _document_of(r["metadata"], r["chunk_id"]))}
            elif not any(f.is_file() for f in directory.rglob("*")):
                return set()
            else:
                return None
        except Exception as exc:
            logger.warning("Cannot tell which documents %s holds (%s); treating it as holding any", directory, why_not(exc))
            return None
        try:
            _write_manifest(directory, held)
        except OSError as exc:
            logger.warning("Could not record the documents of %s: %s", directory, why_not(exc))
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
            logger.warning("Cannot read index export %s (%s); treating it as holding any document", archive, why_not(exc))
        return None

    @staticmethod
    def _remove_tree(directory: Path) -> bool:
        """Remove a folder of an index. Returns whether all of it is gone."""
        shutil.rmtree(directory, ignore_errors=True)
        release_chroma_folder(str(directory))
        if directory.exists():
            logger.error("Could not fully remove %s, which holds the text of passages", directory)
            return False
        return True

    def _marker(self, name: str) -> Path:
        return self.indices_root / f".{name}{FORGOTTEN_MARKER_SUFFIX}"

    def _remove_folder(self, name: str) -> bool:
        """Remove the folder of a deleted index. Returns whether all of it is gone. One
        that is not, as when another program has a file of it open, is marked, so that
        the next start tries again. The caller holds ``self._lock``."""
        gone, marker = self._remove_tree(self.indices_root / name), self._marker(name)
        try:
            if gone:
                marker.unlink(missing_ok=True)
            else:
                marker.touch()
        except OSError as exc:
            logger.error("Could not note whether the folder of index %r is still to be removed: %s", name, why_not(exc))
        return gone

    def _forgotten_since(self, documents: Set[str], since: float) -> bool:
        """Whether any of ``documents`` (or everything) was forgotten at or after ``since``."""
        if self._forgot_all_at is not None and self._forgot_all_at >= since:
            return True
        return any(self._forgotten.get(doc, -1.0) >= since for doc in documents)

    # ------------------------------------------------------------------ #
    # Writing an index aside, and putting it in its place
    # ------------------------------------------------------------------ #

    def check_case(self, name: str) -> None:
        """Refuse a new ``name`` that another index, built or being built, has in
        other upper and lower case: on macOS and Windows the two would share a
        folder, and deleting one would take the other's files."""
        with self._lock:
            taken = {*self.registry.names(), *self._building}
        same = sorted(other for other in taken if other.lower() == name.lower())
        if same and name not in same:
            raise IndexRegistryError(
                f"There is an index called {same[0]!r}, and {name!r} differs from it only in upper and lower case. "
                "Choose another name."
            )

    def _start_writing(self, name: str, *, overwrite: bool) -> Path:
        """Claim ``name`` for a build, and return the folder aside to write it in.

        Refused if another build of ``name`` is running, if ``name`` is
        registered (unless ``overwrite``), or if another index has it but for
        its case: checked with the claim, under the lock, since another build
        may have begun or registered after the caller last looked.
        """
        with self._lock:
            if name in self._building:
                raise IndexBusyError(f"Index {name!r} is already being built. Try again when that has finished.")
            if not overwrite and self.registry.exists(name):
                raise IndexRegistryError(f"Index {name!r} already exists")
            self.check_case(name)
            if self._marker(name).exists():
                # What is left of a deleted index goes aside, to be removed from there: under
                # its marker the next start would take the new index for it.
                if self.index_dir(name).exists():
                    os.replace(self.index_dir(name), self._aside(name))
                self._marker(name).unlink()
            self._building[name] = self._aside(name)
            return self._building[name]

    def _stop_writing(self, name: str) -> None:
        """Give ``name`` up after a build that failed or was called off, once its files are gone."""
        with self._lock:
            self._remove_tree(self._building[name])
            del self._building[name]

    def _finish_writing(self, profile: IndexProfile, documents: Set[str], *, overwrite: bool) -> None:
        """Put a written index in its place, register it and give its name up, as one step.

        Refuses if any of ``documents`` was forgotten since the passages were
        read: forgetting leaves a folder being written to its writer, which
        checks here. The check, the registration and giving the name up share
        one hold of the lock: given up any later, a delete landing in between
        would pass over an index that had already checked, and the deleted text
        would stay. If anything goes wrong, the index it was to replace is put back.
        """
        with self._lock:
            if self._forgotten_since(documents, profile.created_at):
                raise IndexRegistryError(f"Index {profile.name!r} holds documents that were deleted while it was being built")
            written, place, replaced = self._building[profile.name], self.index_dir(profile.name), self._aside(profile.name)
            if place.exists():
                os.replace(place, replaced)
            release_chroma_folder(str(place))  # what is opened there next is the new index
            try:
                os.replace(written, place)
                self.registry.register(profile, overwrite=overwrite)
            except BaseException:
                if place.exists():
                    os.replace(place, written)  # removed with the failed build
                if replaced.exists():
                    os.replace(replaced, place)
                raise
            del self._building[profile.name]
            self._remove_tree(replaced)
