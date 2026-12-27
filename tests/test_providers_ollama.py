"""Tests for OllamaProvider + the provider registry/factory.

All HTTP is mocked — no network, no running Ollama required.
"""

from __future__ import annotations

import json

import pytest
import requests as _real_requests

import src.providers.ollama as ollama_mod
from src.prompting import messages
from src.providers import (
    ChatModelConfig,
    ModelNotFoundError,
    ProviderError,
    ProviderUnavailableError,
    list_provider_capabilities,
    make_chat_provider,
)
from src.providers.base import ChatNote, CutShort, ModelKind, NoAnswerError
from src.providers.ollama import OllamaProvider, full_name
from src.providers.registry import get_provider_capabilities

# --------------------------------------------------------------------------- #
# Fake HTTP plumbing
# --------------------------------------------------------------------------- #


class FakeResp:
    def __init__(self, json_data=None, lines=None, status_ok=True, status_code=None):
        self._json = json_data
        self._lines = lines or []
        self.status_code = status_code or (200 if status_ok else 500)

    def raise_for_status(self):
        if self.status_code >= 400:
            raise _real_requests.exceptions.HTTPError(f"{self.status_code} Error", response=self)

    def json(self):
        return self._json

    def iter_lines(self):
        for line in self._lines:
            yield line


class FakeRequests:
    """Routes get/post/delete to preconfigured responses or raises."""

    def __init__(self):
        self.get_resp = None
        self.post_resp = None
        self.delete_resp = None
        self.raise_on = set()  # {"get", "post", "delete"}
        self.calls = []
        # Real requests.exceptions, so the provider catches what we raise.
        self.exceptions = _real_requests.exceptions

    def get(self, url, **kw):
        self.calls.append(("get", url, kw))
        if "get" in self.raise_on:
            raise _real_requests.exceptions.ConnectionError("refused")
        return self.get_resp

    def post(self, url, **kw):
        self.calls.append(("post", url, kw))
        if "post" in self.raise_on:
            raise _real_requests.exceptions.ConnectionError("refused")
        return self.post_resp

    def delete(self, url, **kw):
        self.calls.append(("delete", url, kw))
        if "delete" in self.raise_on:
            raise _real_requests.exceptions.ConnectionError("refused")
        return self.delete_resp


@pytest.fixture
def fake_requests(monkeypatch):
    fr = FakeRequests()
    monkeypatch.setattr(ollama_mod, "requests", fr)
    return fr


@pytest.fixture
def provider():
    return OllamaProvider(ChatModelConfig(provider="ollama", model="tinyllama",
                                          base_url="http://localhost:11434"))


_TAGS = {
    "models": [
        {"name": "tinyllama:latest", "size": 637_000_000,
         "details": {"parameter_size": "1.1B", "quantization_level": "Q4_0", "family": "llama"}},
        {"name": "nomic-embed-text:latest", "size": 270_000_000,
         "details": {"parameter_size": "137M", "quantization_level": "F16", "family": "nomic-bert"}},
    ]
}


# --------------------------------------------------------------------------- #
# Connection validation
# --------------------------------------------------------------------------- #


def test_validate_connection_ok(provider, fake_requests):
    fake_requests.get_resp = FakeResp(json_data=_TAGS)
    status = provider.validate_connection()
    assert status.ok is True
    assert status.provider == "ollama"
    assert status.models_available == 2
    assert status.latency_ms is not None


def test_validate_connection_failure_does_not_raise(provider, fake_requests):
    fake_requests.raise_on.add("get")
    status = provider.validate_connection()
    assert status.ok is False
    assert "not reachable" in status.message


# --------------------------------------------------------------------------- #
# Model listing
# --------------------------------------------------------------------------- #


def test_list_models_parses_tags(provider, fake_requests):
    fake_requests.get_resp = FakeResp(json_data=_TAGS)
    models = provider.list_models()
    by_id = {m.id: m for m in models}

    chat = by_id["tinyllama:latest"]
    assert chat.kind == ModelKind.CHAT
    assert chat.installed is True
    assert chat.size_bytes == 637_000_000
    assert chat.parameter_size == "1.1B"
    assert chat.quantization == "Q4_0"
    assert chat.multilingual is True  # llama family heuristic

    emb = by_id["nomic-embed-text:latest"]
    assert emb.kind == ModelKind.EMBEDDING  # name contains "embed"


def test_list_models_failure_raises_provider_error(provider, fake_requests):
    fake_requests.raise_on.add("get")
    with pytest.raises(ProviderError) as ei:
        provider.list_models()
    assert ei.value.provider == "ollama"
    assert ei.value.retriable is True


def test_list_catalog_marks_installed(provider, fake_requests):
    """Ollama lists a model pulled as "tinyllama" as "tinyllama:latest"."""
    fake_requests.get_resp = FakeResp(json_data=_TAGS)
    installed = {m.id: m.installed for m in provider.list_catalog()}
    assert installed["tinyllama"] is True
    assert installed["nomic-embed-text"] is True
    assert installed["mistral"] is False


@pytest.mark.parametrize("one, other, same", [
    ("tinyllama", "tinyllama:latest", True),
    ("TinyLlama", "tinyllama:latest", True),
    ("llama3.2", "llama3.2:1b", False),
    ("hf.co/bartowski/Llama-3.2-1B-GGUF", "hf.co/bartowski/llama-3.2-1b-gguf:latest", True),
    ("localhost:5000/library/mistral", "localhost:5000/library/mistral:latest", True),  # a port, not a tag
])
def test_two_names_that_mean_one_model(one, other, same):
    assert (full_name(one) == full_name(other)) is same


def test_list_catalog_survives_server_down(provider, fake_requests):
    fake_requests.raise_on.add("get")
    catalog = provider.list_catalog()
    assert len(catalog) > 0  # still shows the catalog
    assert all(m.installed is False for m in catalog)


# --------------------------------------------------------------------------- #
# Install (streaming progress) + delete
# --------------------------------------------------------------------------- #


def test_install_model_yields_normalized_progress(provider, fake_requests):
    fake_requests.post_resp = FakeResp(lines=[
        b'{"status":"pulling manifest"}',
        b'{"status":"downloading","total":100,"completed":50,"digest":"sha256:abc"}',
        b'not-json-ignored',
        b'{"status":"success"}',
    ])
    events = list(provider.install_model("tinyllama"))
    assert events[0]["status"] == "pulling manifest"
    mid = events[1]
    assert mid["percent"] == 50.0
    assert mid["digest"] == "sha256:abc"
    assert events[-1]["status"] == "success"
    assert events[-1]["percent"] == 100.0


def test_install_model_error_event_raises(provider, fake_requests):
    fake_requests.post_resp = FakeResp(lines=[b'{"error":"model not found"}'])
    with pytest.raises(ProviderError) as ei:
        list(provider.install_model("bogus"))
    assert "model not found" in str(ei.value)


def test_install_requires_name(provider):
    with pytest.raises(ProviderError):
        list(provider.install_model(""))


def test_delete_model_ok(provider, fake_requests):
    fake_requests.delete_resp = FakeResp(json_data={})
    provider.delete_model("tinyllama")
    assert any(c[0] == "delete" for c in fake_requests.calls)


def test_delete_model_failure_raises(provider, fake_requests):
    fake_requests.raise_on.add("delete")
    with pytest.raises(ProviderError):
        provider.delete_model("tinyllama")


# --------------------------------------------------------------------------- #
# Chat
# --------------------------------------------------------------------------- #


def _tokens(*tokens, why="stop"):
    # Ollama's last line is marked done; without it the answer was cut off.
    lines = [json.dumps({"response": t, "done": False}).encode() for t in tokens]
    return FakeResp(lines=lines + [json.dumps({"response": "", "done": True, "done_reason": why}).encode()])


def test_generate_joins_tokens_and_sends_grounded_prompt(provider, fake_requests):
    fake_requests.post_resp = _tokens(" Hello", " world ")
    assert provider.generate("Q?", context=["a", "b"], max_tokens=64, temperature=0.1) == "Hello world"

    _, url, kw = fake_requests.calls[-1]
    assert url == "http://localhost:11434/api/generate"
    assert kw["json"]["model"] == "tinyllama"
    assert (kw["json"]["system"], kw["json"]["prompt"]) == messages("Q?", ["a", "b"])
    assert kw["json"]["options"] == {"num_predict": 64, "temperature": 0.1}
    # As it says of itself, which Build goes by to offer the two settings.
    assert ollama_mod.OllamaProvider.SENDS_TEMPERATURE and ollama_mod.OllamaProvider.MIN_OUTPUT_TOKENS == 0


def test_prompt_without_context_is_passthrough(provider, fake_requests):
    fake_requests.post_resp = _tokens("x")
    provider.generate("just this")
    sent = fake_requests.calls[-1][2]["json"]
    assert sent["prompt"] == "just this" and "system" not in sent


def test_stream_generate_yields_tokens_and_skips_blank_lines(provider, fake_requests):
    fake_requests.post_resp = FakeResp(lines=[b'{"response": "tok1"}', b"", b'{"response": "tok2"}', b'{"done": true}'])
    assert list(provider.stream_generate("Q")) == ["tok1", "tok2"]


def test_generate_degrades_to_message_but_stream_raises(provider, fake_requests):
    fake_requests.raise_on.add("post")
    assert provider.generate("Q").startswith("[Error communicating with Ollama")
    # To the letter: where it was looked for is the server's own business.
    with pytest.raises(ProviderUnavailableError, match="^Ollama not reachable.$"):
        list(provider.stream_generate("Q"))


class _DropsPartway(FakeResp):
    def iter_lines(self):
        yield b'{"response": "Hel"}'
        raise _real_requests.exceptions.ChunkedEncodingError("Connection broken: IncompleteRead")


def test_every_chat_failure_is_a_provider_error(provider, fake_requests):
    fake_requests.post_resp = FakeResp(status_code=404, json_data={"error": 'model "tinyllama" not found, try pulling it first'})
    with pytest.raises(ModelNotFoundError, match="try pulling it first"):
        list(provider.stream_generate("Q"))
    fake_requests.post_resp = FakeResp(status_code=500, json_data={"error": "llama runner process has terminated"})
    with pytest.raises(ProviderUnavailableError, match="runner process has terminated"):
        list(provider.stream_generate("Q"))
    # Ollama reports a failure partway through as one more line.
    fake_requests.post_resp = FakeResp(lines=[b'{"response": "Hel"}', b'{"error": "out of memory"}'])
    with pytest.raises(ProviderError, match="out of memory"):
        list(provider.stream_generate("Q"))
    fake_requests.post_resp = _DropsPartway()
    with pytest.raises(ProviderUnavailableError, match="^Ollama stopped sending partway through the answer.$"):
        list(provider.stream_generate("Q"))


def test_an_answer_is_whole_only_once_the_line_marked_done_arrives(provider, fake_requests):
    """Ollama: a stream that ends with neither an error nor ``done: true`` is incomplete."""
    cut = [b'{"response": "Recycling goes out", "done": false}', b'{"response": " on Thurs", "done": false}']
    fake_requests.post_resp = FakeResp(lines=cut)
    tokens = []
    with pytest.raises(ProviderUnavailableError, match="^Ollama stopped sending partway through the answer.$"):
        for token in provider.stream_generate("Q"):
            tokens.append(token)
    assert tokens == ["Recycling goes out", " on Thurs"]  # already shown; the caller puts the error in their place
    fake_requests.post_resp = FakeResp(lines=cut)
    assert provider.generate("Q") == "[Error communicating with Ollama: Ollama stopped sending partway through the answer.]"

    # A line that is not JSON may have held words, so the answer is not whole either.
    fake_requests.post_resp = FakeResp(lines=cut[:1] + [b'{"response": " on Thu', b'{"done": true}'])
    with pytest.raises(ProviderUnavailableError, match="part of it could not be read"):
        list(provider.stream_generate("Q"))

    # Cut off before any words: as before, nothing was written.
    fake_requests.post_resp = FakeResp(lines=[])
    assert list(provider.stream_generate("Q")) == []
    fake_requests.post_resp = FakeResp(lines=[])
    assert provider.generate("Q") == "No response generated."


def test_complete_gives_only_text_the_model_wrote(provider, fake_requests):
    fake_requests.post_resp = _tokens(" Hello", " world ")
    assert provider.complete("Q") == "Hello world"
    fake_requests.post_resp = _tokens(" ", "")
    with pytest.raises(NoAnswerError, match="empty answer"):
        provider.complete("Q")
    fake_requests.raise_on.add("post")
    with pytest.raises(ProviderUnavailableError):
        provider.complete("Q")


def test_empty_answer(provider, fake_requests):
    fake_requests.post_resp = _tokens()
    assert provider.generate("Q") == "No response generated."


def test_an_answer_that_ran_out_of_room_is_marked(provider, fake_requests):
    for why, cut_short in (("stop", False), ("length", True)):
        fake_requests.post_resp = _tokens(" Three", " weeks ", why=why)
        answer = provider.generate("Q")
        assert answer == "Three weeks" and isinstance(answer, CutShort) is cut_short
        fake_requests.post_resp = _tokens("Three", " weeks", why=why)
        assert isinstance(provider.complete("Q"), CutShort) is cut_short
        fake_requests.post_resp = _tokens("Three", " weeks", why=why)
        pieces = list(provider.stream_generate("Q"))
        assert "".join(pieces) == "Three weeks" and isinstance(pieces[-1], CutShort) is cut_short

    # A model that thinks first can use up its room before it writes a word.
    fake_requests.post_resp = _tokens("", why="length")
    with pytest.raises(NoAnswerError, match="^Ollama ran out of room before it wrote an answer"):
        list(provider.stream_generate("Q"))
    fake_requests.post_resp = _tokens("", why="length")
    assert provider.generate("Q").startswith("Ollama ran out of room before it wrote an answer")


def test_ollama_is_told_not_to_cut_a_prompt_that_is_too_long_and_says_so(provider, fake_requests):
    """Left to itself it drops the beginning, which is where the rules stand, and answers as if nothing were missing."""
    fake_requests.post_resp = _tokens("Fish.")
    provider.generate("Q", ["a"])
    sent = fake_requests.calls[-1][2]["json"]
    assert (sent["truncate"], sent["shift"]) == (False, False)
    refused = {"status_code": 400, "json_data": {"error": "the input length exceeds the context length"}}
    fake_requests.post_resp = FakeResp(**refused)
    with pytest.raises(ProviderError) as info:
        list(provider.stream_generate("Q", ["a"]))
    assert info.value.message == (
        "This is longer than the chat model on this server can read. Try fewer passages, a shorter question or a new conversation."
    )
    fake_requests.post_resp = FakeResp(**refused)
    assert "longer than the chat model on this server can read" in provider.generate("Q", ["a"])


def test_a_note_holds_the_prompt_as_it_went_out_and_how_the_answer_ended(provider, fake_requests):
    last = {"model": "tinyllama:latest", "response": "", "done": True, "done_reason": "stop", "prompt_eval_count": 25, "eval_count": 15}
    for streamed in (False, True):
        fake_requests.post_resp = FakeResp(lines=[b'{"response": "Fish."}', json.dumps(last).encode()])
        note = ChatNote()
        if streamed:
            assert list(provider.stream_generate("What do they eat?", ["Penguins eat fish."], note=note)) == ["", "Fish."]
        else:
            assert provider.generate("What do they eat?", ["Penguins eat fish."], note=note) == "Fish."
        body = fake_requests.calls[-1][2]["json"]
        assert note.messages == [{"role": "system", "content": body["system"]}, {"role": "user", "content": body["prompt"]}]
        assert note.settings == {"options": body["options"], "stream": True}
        assert (note.model, note.stop_reason, note.error) == ("tinyllama:latest", "stop", None)
        assert note.tokens == {"prompt": 25, "answer": 15}  # it does not count the thinking apart


def test_a_note_changes_nothing_that_is_sent(provider, fake_requests):
    for note in ({}, {"note": ChatNote()}):
        fake_requests.post_resp = _tokens("Fish.")
        provider.generate("Q", ["a"], **note)
    plain, noted = fake_requests.calls
    assert noted == plain


def test_a_note_keeps_why_there_is_no_answer(provider, fake_requests):
    for resp, error, says in (
        (_tokens(""), NoAnswerError, "Ollama returned an empty answer."),
        (_tokens("", why="length"), NoAnswerError, "Ollama ran out of room"),
        (FakeResp(status_code=500, json_data={"error": "out of memory"}), ProviderUnavailableError, "out of memory"),
    ):
        fake_requests.post_resp = resp
        note = ChatNote()
        provider.generate("Q", note=note)
        assert isinstance(note.error, error) and says in str(note.error)
        assert note.messages == [{"role": "user", "content": "Q"}]


# --------------------------------------------------------------------------- #
# Registry / factory
# --------------------------------------------------------------------------- #


def test_factory_builds_ollama_without_key():
    p = make_chat_provider(ChatModelConfig(provider="ollama", model="tinyllama"))
    assert isinstance(p, OllamaProvider)
    assert p._api_key is None  # offline → no key injected


def test_unknown_provider_raises():
    with pytest.raises(ProviderError):
        make_chat_provider(ChatModelConfig(provider="does-not-exist"))


def test_capabilities_listed_and_offline_first():
    caps = list_provider_capabilities()
    names = [c.name for c in caps]
    assert "ollama" in names
    # ollama is offline → must sort before any online provider
    assert names[0] == "ollama"


def test_ollama_capabilities_flags():
    caps = get_provider_capabilities("ollama")
    assert caps.requires_api_key is False
    assert caps.supports_install is True
    assert caps.location.value == "offline"


@pytest.mark.parametrize("said, told", [
    ("unable to load model: /home/owner/.ollama/models/blobs/sha256-dde5aa3fc5ff", "unable to load model: sha256-dde5aa3fc5ff"),
    ('Post "http://127.0.0.1:41233/completion": EOF', 'Post "[address]": EOF'),
    (r"open C:\Users\owner\.ollama\models\x: denied", "open x: denied"),
])
def test_no_place_on_the_server_is_told(provider, fake_requests, said, told):
    fake_requests.post_resp = FakeResp(status_code=500, json_data={"error": said})
    assert provider.generate("Q") == f"[Error communicating with Ollama: Ollama: {told}]"
    fake_requests.post_resp = FakeResp(lines=[b'{"response": "Hel"}', json.dumps({"error": said}).encode()])
    with pytest.raises(ProviderError) as info:
        list(provider.stream_generate("Q"))
    assert str(info.value) == f"Ollama: {told}"
