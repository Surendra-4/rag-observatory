"""Ollama's install and delete requests, in the shape its API documents.

All HTTP is mocked — no network, no running Ollama required.
"""

from __future__ import annotations

from typing import Any, Dict, List, Tuple

import pytest

import src.providers.ollama as ollama_mod
from src.providers import ChatModelConfig
from src.providers.ollama import OllamaProvider


class _Resp:
    def __init__(self, lines: List[bytes]):
        self.status_code = 200
        self._lines = lines

    def raise_for_status(self):
        pass

    def iter_lines(self):
        yield from self._lines


class _Requests:
    def __init__(self):
        self.calls: List[Tuple[str, str, Dict[str, Any]]] = []

    def post(self, url, **kw):
        self.calls.append(("post", url, kw))
        return _Resp([b'{"status":"success"}'])

    def delete(self, url, **kw):
        self.calls.append(("delete", url, kw))
        return _Resp([])


@pytest.fixture
def fake(monkeypatch):
    fr = _Requests()
    monkeypatch.setattr(ollama_mod, "requests", fr)
    return fr


def test_install_and_delete_name_the_model_as_ollama_documents(fake):
    provider = OllamaProvider(ChatModelConfig(provider="ollama", model="tinyllama"))
    list(provider.install_model("llama3.2:3b"))
    provider.delete_model("llama3.2:3b")

    (pull_method, pull_url, pull), (delete_method, delete_url, delete) = fake.calls
    assert (pull_method, pull_url) == ("post", "http://localhost:11434/api/pull")
    assert pull["json"] == {"model": "llama3.2:3b", "stream": True}
    assert (delete_method, delete_url) == ("delete", "http://localhost:11434/api/delete")
    assert delete["json"] == {"model": "llama3.2:3b"}
