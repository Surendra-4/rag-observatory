"""Settings saved under the prefix they had before still count.

A server that was set up then has secrets among them that nobody can type again.
So whatever reads a setting takes its old name where the new one is not given, and
a server that starts says which of its settings those are.
"""

from __future__ import annotations

import logging
import os
from typing import Callable, Iterator, List

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic_settings import SettingsError

from src.api.app import create_app
from src.config import Settings, reset_settings_cache
from src.db.session import reset_engine
from src.providers import SecretStore
from src.sealing import passage_sealer

Give = Callable[..., None]
ENVIRONMENT, FILE = "the environment", "the file"
in_either_place = [ENVIRONMENT, FILE]
WORD = "-".join(["made", "up", "word"])


@pytest.fixture
def give(tmp_path, monkeypatch) -> Iterator[Give]:
    """Set names in the environment or in ``.env``, for a server that has none set."""
    for name in list(os.environ):
        if name.startswith(("RAG_", "VFR_")):
            monkeypatch.delenv(name)
    monkeypatch.setitem(Settings.model_config, "env_file", str(tmp_path / ".env"))

    def _give(where: str, **names: str) -> None:
        if where == FILE:
            with (tmp_path / ".env").open("a", encoding="utf-8") as lines:
                lines.writelines(f"{name}={value}\n" for name, value in names.items())
        else:
            for name, value in names.items():
                monkeypatch.setenv(name, value)

    reset_settings_cache()
    yield _give
    reset_settings_cache()


@pytest.mark.parametrize("where", in_either_place)
def test_a_setting_saved_under_its_old_name_is_read(give, where):
    give(where, VFR_STORAGE="database", VFR_LLM__MODEL="theirs", VFR_LIMITS__QUESTIONS="[5, 90]", VFR_RETRIEVAL='{"rrf_k": 7}')
    settings = Settings()
    assert (settings.storage, settings.llm.model) == ("database", "theirs")
    assert (settings.limits.questions, settings.retrieval.rrf_k) == ((5, 90), 7)


@pytest.mark.parametrize("old_in", in_either_place)
@pytest.mark.parametrize("new_in", in_either_place)
def test_the_new_name_wins_wherever_the_two_are_given(give, new_in, old_in):
    give(old_in, VFR_LLM__MODEL="before", VFR_LLM__BASE_URL="http://theirs:11434")
    give(new_in, RAG_LLM__MODEL="now")
    llm = Settings().llm
    assert (llm.model, llm.base_url) == ("now", "http://theirs:11434")  # each setting for itself, not a whole section


def test_the_key_is_read_under_both_names_and_the_new_one_wins(give, tmp_path):
    first, second = Fernet.generate_key().decode(), Fernet.generate_key().decode()

    def store() -> SecretStore:
        return SecretStore(path=tmp_path / "secrets.json", key_path=tmp_path / "made-by-the-store.key")

    def opened() -> List[object]:
        sealer = passage_sealer()
        assert sealer is not None
        return [sealer.open(sealed, "row", "text"), store().get_secret("groq")]

    give(ENVIRONMENT, VFR_SECRET_KEY=first)
    sealer = passage_sealer()
    assert sealer is not None
    sealed = sealer.seal(b"Penguins", "row", "text")
    store().set_secret("groq", WORD)

    give(ENVIRONMENT, RAG_SECRET_KEY="")  # there to be filled in, as in the example of a .env
    assert opened() == [b"Penguins", WORD]
    give(ENVIRONMENT, VFR_SECRET_KEY=second, RAG_SECRET_KEY=first)
    assert opened() == [b"Penguins", WORD]
    assert not (tmp_path / "made-by-the-store.key").exists()


# --------------------------------------------------------------------------- #
# What a server that starts says about them
# --------------------------------------------------------------------------- #


@pytest.fixture
def start(give, tmp_path, monkeypatch, caplog) -> Iterator[Callable[[], List[str]]]:
    """Start a server. Returns what it logs about the names of its settings."""
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path}/app.db")

    def _start() -> List[str]:
        reset_settings_cache()
        reset_engine()
        caplog.clear()
        with caplog.at_level(logging.INFO), TestClient(create_app(init_pipeline=False)):
            pass
        return [record.getMessage() for record in caplog.records if "VFR_" in record.getMessage()]

    yield _start
    reset_engine()


def test_a_server_says_once_which_settings_come_from_old_names_and_never_what_they_are(give, start, caplog):
    signing, key = "-".join([WORD] * 4), Fernet.generate_key().decode()
    give(FILE, VFR_LLM__MODEL="theirs", VFR_LLM__TEMPERATURE="0.2")  # the second is of no setting any more
    give(ENVIRONMENT, VFR_AUTH__JWT_SECRET=signing, VFR_SECRET_KEY=key, VFR_BM25='{"language": "german"}')
    give(ENVIRONMENT, VFR_PROFILE="multilingual", RAG_PROFILE="english")  # has its new name too
    assert start() == [
        "These settings are still read from their old names: VFR_AUTH__JWT_SECRET, VFR_BM25, VFR_LLM__MODEL, "
        "VFR_SECRET_KEY. Names begin with RAG_ now instead of VFR_; where both are given, the new one counts."
    ]
    for value in ("theirs", signing, key, "german"):
        assert value not in caplog.text


def test_a_server_set_up_with_the_new_names_says_nothing_of_old_ones(give, start):
    give(ENVIRONMENT, RAG_LLM__MODEL="ours", RAG_SECRET_KEY=Fernet.generate_key().decode())
    assert start() == []


# --------------------------------------------------------------------------- #
# Names of other programs: many may begin with RAG_
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("where", in_either_place)
def test_a_name_of_another_program_is_passed_over(give, where):
    before = Settings()
    give(where, RAG_HOME="/opt/rag", RAG_PORT="tcp://10.0.0.7:8000", RAG_LLM__TOP_P="0.9")
    # The names of whole sections: here they take a JSON object.
    give(where, RAG_LLM="gpt-4o", RAG_DATABASE="postgres://elsewhere/notes", RAG_CACHE="", RAG_LIMITS="5")
    assert Settings() == before


@pytest.mark.parametrize("where", in_either_place)
def test_a_whole_section_can_be_given_as_json(give, where):
    give(where, RAG_LLM='{"model": "ours"}')
    assert Settings().llm.model == "ours"
    give(where, RAG_LLM='{"model": ')  # cut short: said, not passed over
    with pytest.raises(SettingsError, match="llm"):
        Settings()
