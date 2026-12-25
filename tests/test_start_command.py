"""``python -m src.api`` takes the whole of ``.env``, as ``uvicorn --env-file`` does.

Where the database is and the secret key are read from the environment, not
through the settings. Started without them, the server kept the accounts in a
local file and stored conversations unencrypted, and said nothing about it.
"""

from __future__ import annotations

import importlib
import logging
import os
import re
from typing import Any, Dict, Iterator, Tuple
from unittest.mock import patch

import pytest
import uvicorn
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

import src.api.__main__ as command
from src.api import app
from src.auth.service import create_local_user
from src.config import Settings, reset_settings_cache
from src.db.session import reset_engine, resolve_database_url, session_scope
from src.sealing import passage_sealer

IN_THE_FILE = "postgresql+psycopg2://someone@db.example/ours"
MINE = "-".join(["made", "up", "word"])


@pytest.fixture
def start(tmp_path, monkeypatch) -> Iterator[Any]:
    """Starts the server in a project of its own, as far as listening. Returns
    the database it would open, and whether it has a key to encrypt with."""
    seen: Dict[str, Tuple[str, bool]] = {}

    def run(server: uvicorn.Server, sockets: Any = None) -> None:
        server.started = True
        seen["server"] = resolve_database_url(), passage_sealer() is not None

    monkeypatch.setattr(uvicorn.Server, "run", run)
    # It would set the level of its loggers for every test after this one, over the one that the app gives them.
    monkeypatch.setattr(uvicorn.Config, "configure_logging", lambda config: None)
    monkeypatch.setattr(command, "PROJECT_ROOT", tmp_path)

    def _start(**environment: str) -> Tuple[str, bool]:
        with patch.dict(os.environ, environment):
            command.main()
        return seen["server"]

    with patch.dict(os.environ):
        for name in ("DATABASE_URL", "RAG_SECRET_KEY", "VFR_SECRET_KEY"):
            os.environ.pop(name, None)
        reset_settings_cache()
        yield _start
    reset_settings_cache()


@pytest.mark.parametrize("prefix", ["RAG_", "VFR_"])  # the second in a file from before the settings were renamed
def test_the_database_and_the_key_in_the_file_are_the_ones_used(start, tmp_path, prefix):
    key = Fernet.generate_key().decode()
    (tmp_path / ".env").write_text(f"DATABASE_URL={IN_THE_FILE}\n{prefix}SECRET_KEY={key}\n", encoding="utf-8")
    assert start() == (IN_THE_FILE, True)


def test_what_the_environment_says_comes_before_the_file(start, tmp_path):
    (tmp_path / ".env").write_text(f"DATABASE_URL={IN_THE_FILE}\n", encoding="utf-8")
    assert start(DATABASE_URL="sqlite://") == ("sqlite://", False)


def test_it_starts_without_a_file(start):
    database, sealed = start()
    assert database.startswith("sqlite:///") and not sealed


@pytest.fixture
def told(tmp_path, monkeypatch, caplog) -> Iterator[Any]:
    """What a server with this ``.env`` logs at its start of its database and its key."""
    monkeypatch.setattr("src.config.PROJECT_ROOT", tmp_path)
    monkeypatch.setitem(Settings.model_config, "env_file", str(tmp_path / ".env"))
    for name in ("DATABASE_URL", "RAG_DATABASE__URL", "RAG_SECRET_KEY", "VFR_SECRET_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("RAG_APP__PROJECT_ROOT", str(tmp_path))

    def _told(**in_the_file: str) -> str:
        (tmp_path / ".env").write_text("".join(f"{name}={value}\n" for name, value in in_the_file.items()), encoding="utf-8")
        caplog.clear()
        with patch.dict(os.environ, in_the_file), caplog.at_level(logging.INFO):  # uvicorn puts them there
            reset_settings_cache()
            reset_engine()
            with TestClient(app.create_app(init_pipeline=False)):
                pass
        return "\n".join(record.getMessage() for record in caplog.records if record.name == "src.api.app")

    yield _told
    reset_settings_cache()
    reset_engine()


def test_the_start_says_which_database_and_which_key_are_used(told, tmp_path):
    ours, theirs, key = tmp_path / "var" / "app.db", tmp_path / "theirs.db", Fernet.generate_key().decode()
    said = told()
    assert f"kept in the file {ours}, as RAG_DATABASE__URL (or its default) says." in said
    assert f"encrypted with the key in {tmp_path / 'var' / 'secrets.key'}. Conversations are not encrypted" in said

    # The file is there now and nobody has an account in it, so nobody misses one.
    said = told(DATABASE_URL=f"sqlite:///{theirs}", VFR_SECRET_KEY=key)
    assert f"kept in the file {theirs}, as DATABASE_URL in .env says." in said and str(ours) not in said
    assert "encrypted with RAG_SECRET_KEY from .env." in said and key not in said

    told()
    with session_scope() as db:
        create_local_user(db, email="ann@example.com", password=MINE)
    (tmp_path / "var" / "secrets.key").write_bytes(Fernet.generate_key())
    said = told(DATABASE_URL=f"sqlite:///{theirs}", RAG_SECRET_KEY=key)
    assert f"There are accounts in {ours} too, and they are not in use: DATABASE_URL in .env names another database." in said
    assert f"saved without it are read with {tmp_path / 'var' / 'secrets.key'}." in said and "ann@" not in said
    assert "too, and they are not in use" not in told(DATABASE_URL=f"sqlite:///{ours}")


def test_the_other_command_the_app_tells_names_something_that_is_there():
    [(module, name)] = re.findall(r"uvicorn .*?([\w.]+):(\w+)", app.__doc__)
    assert callable(getattr(importlib.import_module(module), name))
