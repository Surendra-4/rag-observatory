"""The examples of ``.env`` say what the settings are.

A name the server does not know is ignored when it starts, not reported, so a
line for a setting that has gone or been renamed looks as if it still did
something. ``.env.example`` lists every setting, each with its default.
"""

from __future__ import annotations

import os
import re
import secrets
from collections import Counter
from pathlib import Path
from typing import Any, Dict, Iterable, List, NamedTuple

import pytest
from pydantic import BaseModel, ValidationError

from src.config import OLD_PREFIX, PREFIX, PROJECT_ROOT, Settings

ALL, PRODUCTION = ".env.example", ".env.production.example"
# Read straight from the environment, not through src/config.py.
NOT_SETTINGS = ("DATABASE_URL", "RAG_SECRET_KEY", "RAG_LLM_KEY")


class Line(NamedTuple):
    name: str
    value: str
    said: str  # the text above it


def _lines(file: str) -> List[Line]:
    """The lines of an example that set something, commented out or not."""
    found = []
    text = (PROJECT_ROOT / file).read_text(encoding="utf-8")
    for paragraph in re.split(r"\n\s*\n", text):
        rows = [(row, re.match(r"(?:# ?)?([A-Z][A-Z0-9_]*)=(.*)", row)) for row in paragraph.splitlines()]
        said = " ".join(row.lstrip("# ") for row, sets in rows if not sets)
        found += [Line(sets[1], sets[2], said) for _, sets in rows if sets]
    return found


def _by_name(settings: BaseModel, prefix: str = PREFIX) -> Dict[str, Any]:
    """Each setting under the name it is set by."""
    found: Dict[str, Any] = {}
    for field, value in settings:
        name = f"{prefix}{field}".upper()
        found.update(_by_name(value, f"{name}__") if isinstance(value, BaseModel) else {name: value})
    return found


@pytest.fixture
def load(tmp_path, monkeypatch):
    """The settings of a server whose ``.env`` has these lines."""
    for name in list(os.environ):
        if name.startswith((PREFIX, OLD_PREFIX)) or name in NOT_SETTINGS:
            monkeypatch.delenv(name)

    def _load(lines: Iterable[Line] = ()) -> Dict[str, Any]:
        file = tmp_path / ".env"
        file.write_text("".join(f"{line.name}={line.value}\n" for line in lines), encoding="utf-8")
        return _by_name(Settings(_env_file=str(file)))

    return _load


def test_every_setting_is_listed_once_and_nothing_else_is(load):
    settings = Counter([*load(), *NOT_SETTINGS])
    assert Counter(line.name for line in _lines(ALL)) == settings
    assert Counter(line.name for line in _lines(PRODUCTION)) - settings == Counter()


def test_each_line_shows_the_default_or_says_that_there_is_none(load):
    defaults = load()
    wrong = []
    for line in _lines(ALL):
        if line.name not in defaults or not line.value:  # an empty one is there to be filled in
            continue
        default, shown = defaults[line.name], load([line])[line.name]
        if "Not set" in line.said:
            right = default in (None, PROJECT_ROOT) and shown != default
        else:
            right = shown == default or isinstance(default, Path) and PROJECT_ROOT / shown == default
        if not right:
            wrong.append(f"{line.name} shows {shown!r}, and the default is {default!r}")
    assert wrong == []


def test_a_file_from_before_the_settings_were_renamed_is_read_the_same(load):
    lines = [line for line in _lines(ALL) if "Not set" in line.said]  # each shows something other than the default
    before = [line._replace(name=line.name.replace(PREFIX, OLD_PREFIX, 1)) for line in lines]
    assert load(before) == load(lines) != load()


def test_the_examples_can_be_used_whole(load):
    load(_lines(ALL))
    with pytest.raises(ValidationError, match="RAG_AUTH__JWT_SECRET"):  # it has to be replaced
        load(_lines(PRODUCTION))
    load(line._replace(value=secrets.token_urlsafe(48)) if line.name == "RAG_AUTH__JWT_SECRET" else line for line in _lines(PRODUCTION))


def test_the_dockerfile_says_how_to_reach_an_ollama_outside_the_container(load):
    """It said that one works out of the box. Inside a container, "localhost" is the container."""
    said = (PROJECT_ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert "out of the box" not in said and "-e RAG_LLM__BASE_URL=http://host.docker.internal:11434" in said
    assert load()["RAG_LLM__BASE_URL"] == "http://localhost:11434"  # what it is without that
    assert set(re.findall(r"RAG_[A-Z_]+", said)) <= set(load())
