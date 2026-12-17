"""Shared pytest configuration."""

import os
import tempfile
from pathlib import Path

import pytest

# Set before any module builds Settings. A developer's `.env` is for running the
# app: in tests it would enable auth (401s) and point at a real database. Env
# vars beat `.env`; `setdefault` still lets an explicit shell export win.
os.environ.setdefault("VFR_AUTH__REQUIRED", "false")
os.environ.setdefault("DATABASE_URL", f"sqlite:///{tempfile.gettempdir()}/vfr_pytest.db")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("OMP_NUM_THREADS", "1")


@pytest.fixture
def temp_dir(tmp_path) -> Path:
    return tmp_path
