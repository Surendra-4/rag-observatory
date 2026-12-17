"""The shipped backends satisfy the Protocols the pipeline depends on."""

from __future__ import annotations

from src.faiss_store import FAISSVectorStore
from src.interfaces import RerankerProtocol, VectorStoreProtocol
from src.reranker import CrossEncoderReranker
from src.vector_store import VectorStore


def test_vector_stores_conform(temp_dir):
    assert isinstance(VectorStore(str(temp_dir / "chroma")), VectorStoreProtocol)
    assert isinstance(FAISSVectorStore(str(temp_dir / "faiss")), VectorStoreProtocol)


def test_reranker_conforms():
    assert isinstance(CrossEncoderReranker(), RerankerProtocol)  # model loads lazily


def test_wrong_shape_is_rejected():
    assert not isinstance(object(), VectorStoreProtocol)
    assert not isinstance(object(), RerankerProtocol)
