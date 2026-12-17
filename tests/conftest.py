"""
Pytest configuration and fixtures for VectorFlow-RAG tests.

Centralizes pytest setup, environment configuration, and shared fixtures.
"""

import os
import shutil
import tempfile
from pathlib import Path

import numpy as np
import pytest

# ───────────────────────────────────────────────────────────────────────────
# Hermetic test environment (set at import time — before any module builds
# Settings). A developer's local `.env` is meant for running the app, not the
# suite: a production `.env` carries VFR_AUTH__REQUIRED=true (which would 401
# every API test that hits a gated endpoint without a token) and a live
# DATABASE_URL (which would point the DB layer at a real database). Env vars
# take precedence over `.env` in pydantic-settings, so these win; `setdefault`
# still lets an explicit shell export override them when intentionally testing
# those modes.
# ───────────────────────────────────────────────────────────────────────────
os.environ.setdefault("VFR_AUTH__REQUIRED", "false")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{tempfile.gettempdir()}/vfr_pytest.db")

# ═══════════════════════════════════════════════════════════════════════════
# PYTEST CONFIGURATION & MARKER REGISTRATION
# ═══════════════════════════════════════════════════════════════════════════


def pytest_configure(config):
    """Register custom markers and configure pytest."""
    # Register custom markers so pytest doesn't warn about unknown markers
    config.addinivalue_line("markers", "integration: marks tests as integration (require external services like Ollama)")
    config.addinivalue_line("markers", "unit: marks tests as unit tests")
    config.addinivalue_line("markers", "slow: marks tests as slow")


# ═══════════════════════════════════════════════════════════════════════════
# ENVIRONMENT SETUP
# ═══════════════════════════════════════════════════════════════════════════


@pytest.fixture(scope="session", autouse=True)
def setup_test_environment():
    """Set up test environment variables and configuration."""
    # Set random seed for reproducible tests
    np.random.seed(42)

    # Set environment variables for CI/CD and test environments
    os.environ["TOKENIZERS_PARALLELISM"] = "false"
    os.environ["OMP_NUM_THREADS"] = "1"
    os.environ["MKL_NUM_THREADS"] = "1"

    # Signal that we're in a test environment
    os.environ["PYTEST_RUNNING"] = "true"

    # If running in GitHub Actions CI, use mocking
    if os.environ.get("GITHUB_ACTIONS"):
        os.environ["MOCK_OLLAMA"] = "true"

    yield

    # Cleanup after all tests


# ═══════════════════════════════════════════════════════════════════════════
# SHARED FIXTURES
# ═══════════════════════════════════════════════════════════════════════════


@pytest.fixture
def temp_dir():
    """
    Provide a temporary directory that's automatically cleaned up.

    Yields:
        Path object pointing to a temporary directory
    """
    temp_path = Path(tempfile.mkdtemp(prefix="vectorflow_test_"))

    yield temp_path

    # Cleanup: Remove directory after test
    def cleanup_with_retry(path, retries=5):
        """Retry-safe deletion to handle Windows file locks."""
        for attempt in range(retries):
            try:
                if path.exists():
                    shutil.rmtree(path, ignore_errors=True)
                return
            except PermissionError:
                import time

                time.sleep(0.5)
        # If all retries fail, at least try ignore_errors
        shutil.rmtree(path, ignore_errors=True)

    cleanup_with_retry(temp_path)


def pytest_collection_modifyitems(config, items):
    """Skip integration tests that need a live Ollama when running in CI."""
    if os.environ.get("GITHUB_ACTIONS") or os.environ.get("CI"):
        skip = pytest.mark.skip(reason="Skipping integration tests in CI")
        for item in items:
            if "integration" in item.keywords and any(n in item.nodeid for n in ("ask", "rag_pipeline", "llm")):
                item.add_marker(skip)
