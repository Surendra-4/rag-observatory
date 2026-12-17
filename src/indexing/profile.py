"""IndexProfile — the named, persisted identity of a vector index.

Holds everything needed to reconstruct an index (backend, recipe, params), check
whether it can serve the live corpus, and display it. Serialized to the registry
JSON; ``build_params`` / ``search_params`` are free-form recipe parameters.
"""

from __future__ import annotations

import time
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, Optional


@dataclass
class IndexProfile:
    """A named vector index and its reconstruction + display metadata."""

    name: str
    backend: str     # "chromadb" | "faiss"
    index_type: str  # "default" (chroma) | recipe id (faiss)
    embedding_model: str
    embedding_provider: str = "sentence_transformers"
    vector_dimension: int = 0
    build_params: Dict[str, Any] = field(default_factory=dict)
    search_params: Dict[str, Any] = field(default_factory=dict)
    corpus_fingerprint: Optional[str] = None
    chunk_size: int = 500
    chunk_overlap: int = 50
    normalize: bool = True
    num_vectors: int = 0
    metrics: Dict[str, Any] = field(default_factory=dict)
    created_at: float = field(default_factory=time.time)
    last_used: float = field(default_factory=time.time)
    description: str = ""

    def touch(self) -> None:
        """Mark this index as just used."""
        self.last_used = time.time()

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "IndexProfile":
        """Build from a dict, ignoring unknown keys (older/newer files)."""
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})
