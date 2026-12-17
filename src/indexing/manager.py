"""
Lifecycle of named vector indexes: create, load, delete, export, import.

Index data lives under ``indices/named/<name>/``; metadata in
:class:`IndexRegistry`. The manager works on already-embedded data, so it has no
dependency on the pipeline or a model.
"""

from __future__ import annotations

import shutil
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, Optional, Sequence

import numpy as np

from src.indexing.profile import IndexProfile
from src.indexing.registry import IndexRegistry, IndexRegistryError, validate_index_name
from src.logging_setup import get_logger

logger = get_logger(__name__)

# Fixed collection name within an index directory — keeps the on-disk file
# names deterministic regardless of the global settings.
INDEX_COLLECTION = "index"
PROFILE_ARCHIVE_NAME = "_index_profile.json"


class IndexManager:
    """Build, load, switch, delete, export and import named vector indexes."""

    def __init__(
        self,
        registry: Optional[IndexRegistry] = None,
        indices_root: Optional[Path] = None,
    ):
        if indices_root is None:
            from src.config import get_settings

            indices_root = Path(get_settings().app.project_root) / "indices" / "named"
        self.indices_root = Path(indices_root)
        self.indices_root.mkdir(parents=True, exist_ok=True)
        self.registry = registry or IndexRegistry()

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
        """Build + populate a new named index, then register its profile."""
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

        target = self.index_dir(profile.name)
        if target.exists() and overwrite:
            shutil.rmtree(target, ignore_errors=True)

        store = self._build_store(profile, persist_directory=target)
        if len(texts):
            store.add_documents(
                texts=list(texts),
                embeddings=emb.tolist(),
                metadatas=list(metadatas) if metadatas is not None else None,
                ids=list(ids) if ids is not None else None,
            )

        self.registry.register(profile, make_active=make_active, overwrite=overwrite)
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
        """Restore an archived index. ``name`` overrides the archived name."""
        src = Path(src)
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
        self.registry.register(profile, make_active=make_active, overwrite=overwrite)
        logger.info("Imported index %r from %s", profile.name, src)
        return profile
