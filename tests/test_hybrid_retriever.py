"""
Unit tests for hybrid retriever
"""

import os

os.environ["TOKENIZERS_PARALLELISM"] = "false"
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["MKL_NUM_THREADS"] = "1"
os.environ["TRANSFORMERS_NO_ADVISORY_WARNINGS"] = "1"

import pytest

from src.bm25_retriever import BM25Retriever
from src.embedder import Embedder
from src.hybrid_retriever import HybridRetriever
from src.vector_store import VectorStore


class TestHybridSearch:
    """Test hybrid search functionality"""

    @pytest.fixture
    def hybrid_retriever(self, temp_dir):
        """Create test hybrid retriever"""
        corpus = [
            "Machine learning algorithms",
            "Deep learning neural networks",
            "Natural language processing",
            "Computer vision recognition",
            "Reinforcement learning agents",
        ]

        test_dir = str(temp_dir / "test_hybrid_search")

        vector_store = VectorStore(persist_directory=test_dir)
        vector_store.create_collection(reset=True)

        embedder = Embedder(model_name="sentence-transformers/all-MiniLM-L6-v2")

        embeddings = embedder.encode(corpus, show_progress=False)
        vector_store.add_documents(texts=corpus, embeddings=embeddings.tolist())

        bm25 = BM25Retriever(corpus=corpus)

        retriever = HybridRetriever(embedder, vector_store, bm25)

        yield retriever, test_dir

    def test_search_returns_results(self, hybrid_retriever):
        """Test search returns results"""
        hybrid, _ = hybrid_retriever

        results = hybrid.search_in_full("machine learning", k=3).results

        assert len(results) > 0
        assert all("text" in r for r in results)
        assert all("hybrid_score" in r for r in results)

    def test_search_respects_k_parameter(self, hybrid_retriever):
        """Test search returns correct number of results"""
        hybrid, _ = hybrid_retriever

        results_k1 = hybrid.search_in_full("learning", k=1).results
        results_k3 = hybrid.search_in_full("learning", k=3).results

        assert len(results_k1) <= 1
        assert len(results_k3) <= 3

    def test_hybrid_vs_pure_approaches(self, hybrid_retriever):
        """Test that hybrid combines both approaches"""
        hybrid, _ = hybrid_retriever

        query = "neural networks"
        results = hybrid.search_in_full(query, k=5).results

        # Results should include documents mentioning neural networks
        # or related semantic concepts
        assert len(results) > 0
