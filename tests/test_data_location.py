"""Where the accounts file and the stored library are kept on disk."""

from __future__ import annotations

import logging

import pytest

import src.config as config
from src.config import data_path, get_settings, reset_settings_cache
from src.db.session import reset_engine, resolve_database_url


@pytest.fixture
def places(tmp_path, monkeypatch):
    """A built-in project root and a different directory the server is started in."""
    code, elsewhere = tmp_path / "code", tmp_path / "elsewhere"
    code.mkdir()
    elsewhere.mkdir()
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setattr(config, "PROJECT_ROOT", code)
    monkeypatch.chdir(elsewhere)
    reset_settings_cache()
    reset_engine()
    settings = get_settings()
    settings.app.project_root = code
    yield code.resolve(), elsewhere.resolve(), settings
    reset_settings_cache()
    reset_engine()


def test_new_data_goes_under_the_project_root_whatever_the_starting_directory(places):
    code, _, _ = places
    assert data_path("var/app.db") == code / "var" / "app.db"
    assert data_path("indices/rag_system") == code / "indices" / "rag_system"


def test_data_an_earlier_version_left_in_the_starting_directory_is_still_used(places, caplog):
    code, elsewhere, _ = places
    (elsewhere / "var").mkdir()
    (elsewhere / "var" / "app.db").write_bytes(b"accounts")
    with caplog.at_level(logging.WARNING):
        assert data_path("var/app.db") == elsewhere / "var" / "app.db"
    # The person running the server is told where the data is and where it belongs.
    assert str(elsewhere / "var" / "app.db") in caplog.text and str(code / "var" / "app.db") in caplog.text


def test_once_data_exists_under_the_project_root_it_wins(places, caplog):
    code, elsewhere, _ = places
    for place in (code, elsewhere):
        (place / "indices" / "rag_system").mkdir(parents=True)
    with caplog.at_level(logging.WARNING):
        assert data_path("indices/rag_system") == code / "indices" / "rag_system"
    assert caplog.text == ""


def test_a_project_root_set_on_purpose_never_borrows_the_starting_directory(places, tmp_path):
    _, elsewhere, settings = places
    chosen = tmp_path / "chosen"
    settings.app.project_root = chosen
    (elsewhere / "indices" / "rag_system").mkdir(parents=True)
    (elsewhere / "var").mkdir()
    (elsewhere / "var" / "app.db").write_bytes(b"someone else's accounts")
    assert data_path("indices/rag_system") == chosen.resolve() / "indices" / "rag_system"
    assert data_path("var/app.db") == chosen.resolve() / "var" / "app.db"


def test_started_from_the_project_root_nothing_changes(places, monkeypatch, caplog):
    code, _, _ = places
    monkeypatch.chdir(code)
    (code / "var").mkdir()
    with caplog.at_level(logging.WARNING):
        assert data_path("var/app.db") == code / "var" / "app.db"
    assert caplog.text == ""


@pytest.mark.parametrize("scheme", ["sqlite", "sqlite+pysqlite"])
def test_a_relative_sqlite_file_is_kept_under_the_project_root_in_every_spelling(places, scheme):
    code, _, settings = places
    settings.database.url = f"{scheme}:///var/app.db"
    assert resolve_database_url() == f"{scheme}:///{code / 'var' / 'app.db'}"


def test_the_accounts_of_an_earlier_version_are_found_again(places):
    _, elsewhere, settings = places
    (elsewhere / "var").mkdir()
    (elsewhere / "var" / "app.db").write_bytes(b"")
    settings.database.url = "sqlite:///./var/app.db"
    assert resolve_database_url() == f"sqlite:///{elsewhere / 'var' / 'app.db'}"


@pytest.mark.parametrize("url", [
    "sqlite:////somewhere/else.db",
    "sqlite:///:memory:",
    "sqlite://",
    "sqlite:///C:\\data\\app.db",
    "sqlite:///file:shared?mode=memory&cache=shared&uri=true",
    "postgresql+psycopg2://u:p@host:5432/db",
])
def test_other_database_addresses_are_left_as_they_are(places, url):
    _, _, settings = places
    settings.database.url = url
    assert resolve_database_url() == url
