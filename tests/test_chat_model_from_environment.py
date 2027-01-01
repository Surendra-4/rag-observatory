"""The chat model that whoever runs the server sets in its environment.

``RAG_LLM__PROVIDER`` and ``RAG_LLM_KEY`` fix it together: everything that asks a chat
model asks that one, Settings shows it and cannot change it, and nothing the server says
holds any part of the key. What was saved in Settings stays as it is and answers again
once the environment says nothing any more.

No request leaves the machine. What ``requests`` would send is caught as the bytes it is.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import random
import re
import secrets
import string
from functools import lru_cache
from typing import Any, Callable, Dict, Iterator, List, Optional, Tuple
from urllib.parse import urlsplit

import bcrypt
import numpy as np
import pytest
import requests
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select

import src.providers.online_base as online_base
from src.api.app import create_app
from src.api.routes.models import FIXED_WAY_OUT
from src.config import PROJECT_ROOT, Settings, llm_key, reset_settings_cache
from src.db.models import Base
from src.db.session import reset_engine, session_scope
from src.providers import (
    ChatModelConfig,
    ProviderAuthError,
    SecretStore,
    list_provider_capabilities,
    make_chat_provider,
    reset_secret_store,
)
from src.providers.anthropic import AnthropicProvider
from src.providers.base import ChatNote, NoAnswerError
from src.providers.environment import fixed_chat_model, to_say_at_the_start
from src.query_expansion import MultiQueryExpander
from src.runtime_config import ChatModelFixed, RuntimeConfigStore
from tests.test_study_api import API, MINE, _add, _people, _sentences, _setup

SONNET = "claude-sonnet-5-6"
ANTHROPIC = {"RAG_LLM__PROVIDER": "anthropic", "RAG_LLM__MODEL": SONNET}
REFUSED = "The chat model of this server is set by whoever runs it, so it cannot be changed here."
PART = 4  # so many characters of the key in a row are a part of it


def _made_up() -> str:
    """Forty letters that no word has four of in a row. A value made of any letters can: see ``_without_chance``."""
    return "".join(secrets.choice("QZXWVJK") for _ in range(40))


# Numbers written in letters, and what is made at random, hold four such letters in a row by chance. The vector of "What do
# penguins eat? penguins" has XWQQ in it every time, and so had 1 key in 65. So the walk below takes out what is known to be
# such a value: not by its name alone, but because it is one. Anything else that looks made at random is a mistake of its own.
_VECTORS = re.compile(r'(?<="vectors_b64":)( ?)"([A-Za-z0-9+/=]+)"')
_HASHES = re.compile(r"\$2b\$\d\d\$[./A-Za-z0-9]{53}(?![./A-Za-z0-9])")
_AT_RANDOM = re.compile(r"(?<![\w+-])(?=[\w+-]*[a-z])(?=(?:[\w+-]*[A-Z]){3})(?=[\w+-]*\d)[\w+-]{40,}", re.A)


def _is_a_vector(value: bytes) -> bool:
    """Whether it is what the embedding model gives: 384 numbers, as often as it says, each time of length 1."""
    if not value or len(value) % (384 * 4):
        return False
    lengths = np.linalg.norm(np.frombuffer(value, dtype="<f4").reshape(-1, 384), axis=1)
    return bool(np.allclose(lengths, 1, atol=1e-4))


@lru_cache(maxsize=None)
def _is_of_their_password(hashed: str) -> bool:
    return bcrypt.checkpw(MINE.encode(), hashed.encode())


def _without_chance(text: str) -> str:
    def unless_a_vector(found: "re.Match[str]") -> str:
        try:
            return f'{found[1]}"a vector"' if _is_a_vector(base64.b64decode(found[2], validate=True)) else found[0]
        except ValueError:  # not base64 as it stands
            return found[0]

    def unless_their_password(found: "re.Match[str]") -> str:
        return "a hash of what they typed" if _is_of_their_password(found[0]) else found[0]

    return _HASHES.sub(unless_their_password, _VECTORS.sub(unless_a_vector, text))


def _cell(value: Any) -> Any:
    return "a vector" if isinstance(value, bytes) and _is_a_vector(value) else value


def _parts_in(text: str, key: str) -> List[str]:
    made_at_random = _AT_RANDOM.findall(text)
    assert not made_at_random, f"four letters of a key can stand in {made_at_random[0][:60]} by chance: take it out by what it is"
    return [key[n:n + PART] for n in range(len(key) - PART + 1) if key[n:n + PART] in text]


@pytest.fixture(autouse=True)
def nothing_set(monkeypatch) -> Iterator[None]:
    for name in ("RAG_LLM_KEY", "RAG_LLM__PROVIDER", "RAG_LLM__MODEL", "VFR_LLM__PROVIDER"):
        monkeypatch.delenv(name, raising=False)
    reset_settings_cache()
    online_base.forget_what_models_need()
    yield
    reset_settings_cache()
    online_base.forget_what_models_need()


@pytest.fixture
def give(monkeypatch) -> Callable[..., str]:
    """Set the environment, with a key unless ``key`` is None. Returns the key."""

    def _give(key: Optional[str] = "", **env: str) -> str:
        key = _made_up() if key == "" else key
        for name, value in {**env, **({"RAG_LLM_KEY": key} if key else {})}.items():
            monkeypatch.setenv(name, value)
        reset_settings_cache()
        return key or ""

    return _give


class Provider:
    """What answers in place of every online provider: it keeps what it was sent, as the bytes it was."""

    def __init__(self) -> None:
        self.asked: List[requests.PreparedRequest] = []
        self.says: Callable[[requests.PreparedRequest], Tuple[int, Any]] = self.answers

    def answers(self, request: requests.PreparedRequest, text: str = "Fish [1].") -> Tuple[int, Any]:
        """As the documentation shows a reply of Claude Sonnet 5.6: the first block is its thinking, with no text."""
        if request.method == "GET":
            return 200, {"data": [{"type": "model", "id": SONNET, "display_name": "Claude Sonnet 5.6"}], "has_more": False}
        message = {
            "id": "msg_1", "type": "message", "role": "assistant", "model": SONNET, "stop_details": None, "stop_sequence": None,
            "usage": {"input_tokens": 25, "output_tokens": 40, "output_tokens_details": {"thinking_tokens": 30}},
        }
        thought = {"type": "thinking", "thinking": "", "signature": "made up"}
        if not self.body(request)["stream"]:
            return 200, {**message, "content": [thought, {"type": "text", "text": text}], "stop_reason": "end_turn"}
        return 200, [
            {"type": "message_start", "message": {**message, "content": [], "stop_reason": None}},
            {"type": "content_block_start", "index": 0, "content_block": {**thought, "signature": ""}},
            {"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": "made up"}},
            {"type": "content_block_stop", "index": 0},
            {"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": ""}},
            {"type": "ping"},
            *({"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": piece}} for piece in (text[:3], text[3:])),
            {"type": "content_block_stop", "index": 1},
            {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": message["usage"]},
            {"type": "message_stop"},
        ]

    @staticmethod
    def body(request: requests.PreparedRequest) -> Dict[str, Any]:
        assert isinstance(request.body, bytes)
        return json.loads(request.body)

    def send(self, _adapter: Any, request: requests.PreparedRequest, **_: Any) -> requests.Response:
        self.asked.append(request)
        status, said = self.says(request)
        response = requests.Response()
        response.status_code, response.request, response.url, response.encoding = status, request, request.url or "", "utf-8"
        whole = said if isinstance(said, str) else json.dumps(said)
        if isinstance(said, list):
            whole = "".join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in said)
        response.raw = io.BytesIO(whole.encode("utf-8"))
        return response


@pytest.fixture
def provider(monkeypatch) -> Provider:
    there = Provider()
    monkeypatch.setattr("requests.adapters.HTTPAdapter.send", lambda adapter, request, **how: there.send(adapter, request, **how))
    return there


# --------------------------------------------------------------------------- #
# Which model the environment fixes
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize("env, fixed", [
    ({"RAG_LLM__PROVIDER": "anthropic", "RAG_LLM__MODEL": "claude-opus-5-6"}, ("anthropic", "claude-opus-5-6")),
    ({"RAG_LLM__PROVIDER": " Anthropic ", "RAG_LLM__MODEL": f" {SONNET} "}, ("anthropic", SONNET)),
    ({"VFR_LLM__PROVIDER": "groq", "RAG_LLM__MODEL": "some-model"}, ("groq", "some-model")),
    # No model named, or only the local one: the first on the provider's own list.
    ({"RAG_LLM__PROVIDER": "anthropic"}, ("anthropic", SONNET)),
    ({"RAG_LLM__PROVIDER": "anthropic", "RAG_LLM__MODEL": "tinyllama"}, ("anthropic", SONNET)),
    ({"RAG_LLM__PROVIDER": "anthropic", "RAG_LLM__MODEL": " "}, ("anthropic", SONNET)),
    # Not enough to fix one.
    ({}, None),
    ({"RAG_LLM__PROVIDER": ""}, None),
    ({"RAG_LLM__MODEL": SONNET}, None),
    ({"RAG_LLM__PROVIDER": "ollama"}, None),
])
def test_a_provider_and_its_key_fix_the_chat_model(give, env, fixed):
    give(**env)
    model = fixed_chat_model()
    assert (model and (model.provider, model.model)) == fixed
    assert model is None or (model.base_url, model.request_timeout_s) == (None, 120)


@pytest.mark.parametrize("key", [None, " "])
def test_without_a_key_nothing_is_fixed(give, key):
    give(key, **ANTHROPIC)
    assert llm_key() is None and fixed_chat_model() is None


def test_every_online_provider_can_be_fixed_without_naming_a_model(give):
    online = [provider.name for provider in list_provider_capabilities() if provider.requires_api_key]
    assert len(online) >= 5
    for name in online:
        give(RAG_LLM__PROVIDER=name)
        model = fixed_chat_model()
        assert model is not None and model.provider == name and model.model not in ("", "tinyllama")


def test_a_provider_nobody_knows_stops_the_start_and_the_known_ones_are_named(give):
    """What was typed is not repeated: it may be the key, in the wrong place."""
    typed = _made_up()
    give(RAG_LLM__PROVIDER=typed)
    with pytest.raises(ValidationError) as stopped:
        create_app()
    said = str(stopped.value)
    assert "RAG_LLM__PROVIDER must be one of ollama, anthropic, gemini, groq, openai, openrouter." in said
    assert not _parts_in(said.upper(), typed)


@pytest.mark.parametrize("where", ["the environment", "the file"])
def test_the_key_is_in_nothing_that_shows_the_settings(give, monkeypatch, tmp_path, where):
    key = _made_up()
    monkeypatch.setitem(Settings.model_config, "env_file", str(tmp_path / ".env"))
    if where == "the file":
        (tmp_path / ".env").write_text(f"RAG_LLM_KEY={key}\nRAG_LLM__PROVIDER=anthropic\n", encoding="utf-8")
        give(None)
        assert fixed_chat_model() is None  # the start puts the file into the environment, and only that is read
    else:
        give(key, **ANTHROPIC)
    settings = Settings()
    assert settings.llm.provider == "anthropic"
    for shown in (settings.model_dump_json(), repr(settings), str(settings), json.dumps(Settings.model_json_schema())):
        assert not _parts_in(shown, key)

    model = fixed_chat_model(settings)
    made = make_chat_provider(ChatModelConfig(provider="anthropic", model=SONNET), secret_store=SecretStore(path=tmp_path / "s.json"))
    assert not _parts_in(f"{model!r} {made!r} {made.config!r} {vars(made.config)}", key)


# --------------------------------------------------------------------------- #
# What the log says at the start
# --------------------------------------------------------------------------- #

NOT_FIXED = "so the environment sets no chat model and the one in Settings is used."
ONLINE = "It can be one of anthropic, gemini, groq, openai, openrouter."


@pytest.mark.parametrize("env, with_key, level, said", [
    (ANTHROPIC, True, "INFO",
     f"The chat model is set in the server's environment: {SONNET} from Anthropic. Settings cannot change it."),
    ({"RAG_LLM__PROVIDER": "anthropic"}, True, "INFO",
     f"The chat model is set in the server's environment: {SONNET} from Anthropic. Settings cannot change it. "
     "RAG_LLM__MODEL names none, so it is the first that this version lists for Anthropic."),
    ({}, True, "WARNING", f"RAG_LLM_KEY is set, but RAG_LLM__PROVIDER is not, {NOT_FIXED} {ONLINE}"),
    ({"RAG_LLM__PROVIDER": "ollama"}, True, "WARNING",
     f"RAG_LLM_KEY is set, but RAG_LLM__PROVIDER names one that takes no key, {NOT_FIXED} {ONLINE}"),
    (ANTHROPIC, False, "WARNING", f"RAG_LLM__PROVIDER is set, but RAG_LLM_KEY is not, {NOT_FIXED}"),
    ({"RAG_LLM__PROVIDER": "ollama"}, False, None, None),
    ({"RAG_LLM__MODEL": "llama3.2:1b"}, False, None, None),
    ({}, False, None, None),
])
def test_the_start_says_once_what_is_fixed_or_what_is_missing(give, caplog, database_url, monkeypatch, env, with_key, level, said):
    monkeypatch.setenv("DATABASE_URL", database_url)
    key = give("" if with_key else None, **env)
    reset_engine()
    with caplog.at_level(logging.DEBUG), TestClient(create_app(init_pipeline=False)):
        pass
    reset_engine()
    told = [(r.levelname, r.getMessage()) for r in caplog.records if "RAG_LLM" in r.getMessage() or "chat model is set" in r.getMessage()]
    assert told == ([] if said is None else [(level, said)])
    assert not key or not _parts_in(caplog.text, key)
    assert (to_say_at_the_start(Settings()) is None) == (said is None)


# --------------------------------------------------------------------------- #
# What was saved in Settings
# --------------------------------------------------------------------------- #

SAVED = {"provider": "groq", "model": "some-model", "base_url": None, "request_timeout_s": 90}


@pytest.fixture
def store(tmp_path, monkeypatch) -> Callable[[], RuntimeConfigStore]:
    """The settings of a server that is started again and again. Its keys are in a store of their own."""
    monkeypatch.setattr("src.providers.secrets._STORE", SecretStore(path=tmp_path / "secrets.json"))
    return lambda: RuntimeConfigStore(Settings(), path=tmp_path / "runtime_config.json")


def test_the_environment_comes_before_what_was_saved_which_stays_as_it_was(give, store, monkeypatch):
    before = store()
    before.update_live({"chat": SAVED, "retrieval_rrf_k": 7})
    kept = before.path.read_bytes()

    give(**ANTHROPIC)
    fixed = store()
    in_use = {"provider": "anthropic", "model": SONNET, "base_url": None, "request_timeout_s": 90}
    assert fixed.live.chat.to_dict() == fixed.snapshot()["live"]["chat"] == in_use
    assert (fixed.live.retrieval_rrf_k, fixed.problem) == (7, None)
    for change in ({"provider": "openai", "model": "gpt-6.2-sol"}, {"model": "other"}, {"base_url": "https://proxy.example"}, {"provider": "ghost"}):
        with pytest.raises(ChatModelFixed, match=REFUSED):
            fixed.update_live({"chat": change, "retrieval_rrf_k": 9})
    assert before.path.read_bytes() == kept and fixed.live.retrieval_rrf_k == 7

    # Any other setting is changed as before, the time a model may take among them, and saved beside the old choice.
    assert fixed.update_live({"retrieval_rrf_k": 8, "chat": {"request_timeout_s": 60}}).chat.to_dict() == {**in_use, "request_timeout_s": 60}
    assert json.loads(before.path.read_text())["live"]["chat"] == {**SAVED, "request_timeout_s": 60}

    for name in (*ANTHROPIC, "RAG_LLM_KEY"):
        monkeypatch.delenv(name)
    again = store()
    assert again.live.chat.to_dict() == {**SAVED, "request_timeout_s": 60} and again.live.retrieval_rrf_k == 8


def test_a_model_of_the_provider_is_not_saved_as_the_local_one(give, store, monkeypatch):
    """With the first change of any setting all of them are saved. ``RAG_LLM__MODEL`` is no model of Ollama's here."""
    give(**ANTHROPIC)
    store().update_live({"retrieval_rrf_k": 8})
    for name in (*ANTHROPIC, "RAG_LLM_KEY"):
        monkeypatch.delenv(name)
    chat = store().live.chat
    assert (chat.provider, chat.model) == ("ollama", "tinyllama")


def test_the_key_goes_to_the_provider_it_was_given_for_and_nowhere_else(give, monkeypatch, tmp_path):
    fixed = give(**ANTHROPIC)
    kept = SecretStore(path=tmp_path / "saved.json")
    saved = {name: "-".join(["saved", "for", name]) for name in ("anthropic", "groq")}
    for name, value in saved.items():
        kept.set_secret(name, value)

    def goes_to(provider: str, base_url: Optional[str] = None) -> Optional[str]:
        return make_chat_provider(ChatModelConfig(provider=provider, model="m", base_url=base_url), secret_store=kept)._api_key

    assert goes_to("anthropic") == fixed
    assert goes_to("groq") == saved["groq"]
    assert goes_to("anthropic", "https://proxy.example/v1") == saved["anthropic"]
    assert goes_to("ollama") is None
    monkeypatch.delenv("RAG_LLM_KEY")
    assert goes_to("anthropic") == saved["anthropic"]


def test_an_expander_that_is_given_no_model_asks_the_fixed_one(give, monkeypatch):
    give(**ANTHROPIC)
    expander = MultiQueryExpander()
    assert (expander._llm.name, expander._llm.model) == ("anthropic", SONNET)
    give(None, RAG_QUERY_EXPANSION__EXPANSION_MODEL="llama3.2:1b")  # one of its own runs on Ollama, as before
    expander = MultiQueryExpander()
    assert (expander._llm.name, expander._llm.model) == ("ollama", "llama3.2:1b")


# --------------------------------------------------------------------------- #
# What goes to Anthropic, and what comes back
# --------------------------------------------------------------------------- #


@pytest.fixture
def sonnet(give, provider) -> AnthropicProvider:
    give(**ANTHROPIC)
    fixed = fixed_chat_model()
    assert fixed is not None
    made = make_chat_provider(fixed)
    assert isinstance(made, AnthropicProvider)
    return made


@pytest.mark.parametrize("stream", [False, True], ids=["whole", "streamed"])
def test_what_is_sent_to_claude_sonnet_5_6(sonnet, provider, stream):
    """No sampling field and no forced tool, which it refuses with a 400; ``thinking`` left out, which means that it
    decides how much to think; the least effort. https://platform.claude.com/docs/en/models/sonnet-5-6/migration-guide"""
    how = {"max_tokens": 512, "temperature": 0.7}
    said = "".join(sonnet.stream_generate("Q?", ["alpha"], **how)) if stream else sonnet.complete("Q?", ["alpha"], **how)
    assert said == "Fish [1]."

    [sent] = provider.asked
    assert (sent.method, sent.url) == ("POST", "https://api.anthropic.com/v1/messages")
    body = provider.body(sent)
    assert "alpha" in body["messages"][0]["content"] and body.pop("system")
    assert [turn["role"] for turn in body.pop("messages")] == ["user"]
    assert body == {
        "model": SONNET, "max_tokens": 16_000, "stream": stream, "output_config": {"effort": "low"}, "fallbacks": "default",
    }
    ours = {"x-api-key", "anthropic-version", "anthropic-beta", "content-type", "authorization"}
    assert {name.lower(): value for name, value in sent.headers.items() if name.lower() in ours} == {
        "x-api-key": llm_key(), "anthropic-version": "2023-06-01", "anthropic-beta": "server-side-fallback-2026-07-01",
        "content-type": "application/json",
    }


def test_its_models_are_listed_whole_with_the_known_ones_first(sonnet, provider):
    offered = ["claude-aaa-9", "claude-haiku-5-5", "claude-opus-5-6", SONNET]
    provider.says = lambda _: (200, {"data": [{"id": name, "display_name": name} for name in offered]})
    assert [model.id for model in sonnet.list_models()] == [SONNET, "claude-opus-5-6", "claude-haiku-5-5", "claude-aaa-9"]
    assert provider.asked[0].url == "https://api.anthropic.com/v1/models?limit=1000"


@pytest.mark.parametrize("words", ["", "Step one is"], ids=["before a word", "partway"])
def test_a_refusal_is_told_as_every_other_and_its_words_are_dropped(sonnet, provider, words):
    declined = {"stop_reason": "refusal", "stop_details": {"type": "refusal", "category": "bio", "explanation": "Declined."}}

    def says(request: requests.PreparedRequest) -> Tuple[int, Any]:
        status, reply = provider.answers(request, words)
        if isinstance(reply, dict):
            return status, {**reply, **declined}
        reply[-2]["delta"] = declined
        return status, reply

    provider.says = says
    for ask in (lambda: sonnet.complete("Q?"), lambda: "".join(sonnet.stream_generate("Q?"))):
        with pytest.raises(NoAnswerError, match="^Anthropic declined to answer this question.$") as refused:
            ask()
        assert refused.value.declined


def test_no_part_of_the_key_is_in_what_a_provider_says_of_it(sonnet, provider, caplog):
    key = llm_key() or ""
    masked = ["*" * 20, "...", "…", "•" * 12, "***...***", "x" * 9, "####"]
    for quoted in (key, *(f"{key[:start]}{mask}{key[-end:]}" for mask in masked for start, end in ((8, 4), (0, 4), (5, 6)))):
        for status in (400, 401, 403, 429):
            provider.says = lambda _: (status, {"type": "error", "error": {"type": "x", "message": f"Key provided: {quoted}. See the docs..."}})
            with pytest.raises(online_base.ProviderError) as failed:
                sonnet.complete("Q?")
            told = [failed.value.message, failed.value.for_admin, sonnet.validate_connection().message]
            sonnet.list_models()
            told += [sonnet.list_problem or "", str(sonnet.generate("Q?")), caplog.text]
            assert [_parts_in(text, key) for text in told] == [[]] * len(told)
            assert "See the docs..." in failed.value.for_admin  # only the key is taken out
    provider.says = lambda _: (401, {"type": "error", "error": {"type": "x", "message": "invalid x-api-key"}})
    with pytest.raises(ProviderAuthError):
        sonnet.complete("Q?")


@pytest.mark.parametrize("key", ["QZWVJKQZWVJKQZWVJKQZWVJKQZWVJKQZWVJKXXZZ", "XXZZXQZWVJKQZWVJKQZWVJKQZWVJKQZWVJKQXXXQ"])
def test_a_mask_of_x_that_runs_into_the_x_of_the_key_hides_none_of_it(give, provider, key):
    """A provider that masks with x, and a key that goes on with x: "xxxxxxxxxXXZZ" reads as a longer mask before "ZZ"."""
    give(key, **ANTHROPIC)
    made = make_chat_provider(ChatModelConfig(provider="anthropic", model=SONNET))
    for quoted in (f"{'x' * 9}{key[-4:]}", f"{key[:5]}{'X' * 6}{key[-6:]}", f"{key[:4]}{'x' * 4}"):
        provider.says = lambda _: (401, {"type": "error", "error": {"type": "x", "message": f"Key provided: {quoted}. See the docs..."}})
        with pytest.raises(online_base.ProviderError) as failed:
            made.complete("Q?")
        assert _parts_in(failed.value.message, key) == _parts_in(failed.value.for_admin, key) == []
        assert "See the docs..." in failed.value.for_admin


def test_a_key_with_a_line_break_in_it_is_not_quoted_either(give, provider, caplog):
    """``requests`` refuses to send it, and shows it in its error with the break written as ``\\n``."""
    key = give(f"{_made_up()}\n{_made_up()}", **ANTHROPIC)
    made = make_chat_provider(ChatModelConfig(provider="anthropic", model=SONNET))
    told = [made.validate_connection().message, str(made.generate("Q?")), caplog.text]
    assert provider.asked == [] and [_parts_in(text, key) for text in told] == [[]] * 3


def test_a_note_for_the_steps_holds_no_part_of_the_key(sonnet, provider):
    note = ChatNote()
    assert "".join(sonnet.stream_generate("Q?", ["alpha"], note=note)) == "Fish [1]."
    assert (note.model, note.tokens["thinking"]) == (SONNET, 30)
    assert not _parts_in(repr(note), llm_key() or "")


# --------------------------------------------------------------------------- #
# A whole server: hosted, with sign-in, as the live site is
# --------------------------------------------------------------------------- #


@pytest.fixture
def start(tmp_path, monkeypatch, database_url, provider) -> Iterator[Callable[..., TestClient]]:
    """Start the server: again, or with ``beside`` another instance of it."""
    if not (PROJECT_ROOT / "models" / "embedder" / "model.onnx").exists():
        pytest.skip("run scripts/fetch_models.py first")
    running: List[TestClient] = []
    usual = {
        "DATABASE_URL": database_url, "RAG_STORAGE": "database", "RAG_EMBEDDER__ENGINE": "onnx", "RAG_AUTH__REQUIRED": "true",
        "RAG_AUTH__JWT_SECRET": "t" * 48, "RAG_SECRET_KEY": Fernet.generate_key().decode(), "RAG_APP__PROJECT_ROOT": str(tmp_path / "server"),
    }
    for name, value in usual.items():
        monkeypatch.setenv(name, value)

    def stop() -> None:
        while running:
            running.pop().__exit__(None, None, None)
        reset_settings_cache()
        reset_engine()
        reset_secret_store()

    def _start(beside: bool = False) -> TestClient:
        if not beside:
            stop()
        running.append(TestClient(create_app()).__enter__())
        return running[-1]

    yield _start
    stop()


def _save_groq(c: TestClient, admin: Dict[str, str], key: str) -> None:
    assert c.put(f"{API}/models/online/groq/key", headers=admin, json={"api_key": key}).status_code == 200
    assert c.post(f"{API}/models/select", headers=admin, json={"provider": "groq", "model": "some-model"}).status_code == 200


def _without_id(answer: Any) -> Dict[str, Any]:
    assert answer.status_code == 200, answer.text
    return {name: value for name, value in answer.json().items() if name != "request_id"}


def test_everything_that_asks_a_chat_model_asks_the_fixed_one(start, give, provider, monkeypatch):
    c = start()
    people = _people(c)
    _add(c, people.ann, "Penguins.txt", _sentences(3))
    theirs = "-".join(["saved", "by", "the", "admin"])
    _save_groq(c, people.admin, theirs)

    key = give(**ANTHROPIC)
    c = start()
    changed = c.patch(f"{API}/config/runtime/live", headers=people.admin, json={
        "expansion_enabled": True, "expansion_strategies": ["multi_query", "hyde"], "retrieval_rrf_k": 42,
    })
    assert changed.status_code == 200 and changed.json()["live"]["chat"]["provider"] == "anthropic"
    follow_up = {"query": "And the fish?", "return_steps": True, "history": [{"question": "What do penguins eat?", "answer": "Fish."}]}
    whole = c.post(f"{API}/ask", headers=people.ann, json=follow_up).json()
    assert whole["answer"] == "Fish [1]."
    assert (whole["steps"]["prompt"]["provider"], whole["steps"]["prompt"]["model"]) == ("anthropic", SONNET)
    streamed = c.post(f"{API}/ask", headers=people.ann, json={**follow_up, "stream": True}).text
    assert "event: done" in streamed and "event: error" not in streamed

    # The follow-up restated, its other wordings, an imagined answer and the answer itself, twice.
    assert len(provider.asked) >= 8
    assert {(sent.url, sent.headers["x-api-key"], provider.body(sent)["model"]) for sent in provider.asked} == {
        ("https://api.anthropic.com/v1/messages", key, SONNET),
    }

    # A setting that another instance changes has every instance make its chat model anew.
    beside = start(beside=True)
    assert beside.patch(f"{API}/config/runtime/live", headers=people.admin, json={"retrieval_rrf_k": 43}).status_code == 200
    assert _setup(c, people.ann)["search"]["merge_constant"] == 43
    assert (c.app.state.pipeline.llm.name, c.app.state.pipeline.llm._api_key) == ("anthropic", key)

    # Without the settings the model that was saved answers again, with the key that was saved.
    for name in (*ANTHROPIC, "RAG_LLM_KEY"):
        monkeypatch.delenv(name)
    llm = start().app.state.pipeline.llm
    assert (llm.name, llm.model, llm._api_key, llm.base_url) == ("groq", "some-model", theirs, "https://api.groq.com/openai/v1")


def test_what_settings_is_told_of_a_fixed_model_and_what_it_is_refused(start, give, provider):
    c = start()
    people = _people(c)
    admin = people.admin
    _save_groq(c, admin, "-".join(["saved", "by", "the", "admin"]))
    c.put(f"{API}/models/online/anthropic/key", headers=admin, json={"api_key": "-".join(["an", "older", "one"])})
    give(**ANTHROPIC)
    c = start()

    assert _without_id(c.get(f"{API}/models/active", headers=admin)) == {
        "provider": "anthropic", "model": SONNET, "base_url": None, "location": "online", "fixed": True, "problem": None, "cannot_answer": None,
    }
    assert _without_id(c.get(f"{API}/models/online/anthropic/key", headers=admin)) == {
        "provider": "anthropic", "configured": True, "hint": None, "unreadable": False,
    }
    told = {one["name"]: one for one in c.get(f"{API}/models/providers", headers=admin).json()["providers"]}
    assert [told["anthropic"][name] for name in ("key_configured", "key_hint", "key_unreadable")] == [True, None, False]
    assert told["groq"]["key_configured"]  # still there, for when nothing is fixed
    for who in people:
        assert _setup(c, who)["chat_model"] == {"provider": "anthropic", "provider_label": "Anthropic", "model": SONNET, "fixed": True}

    def saved() -> List[Any]:
        with session_scope() as db:
            table = Base.metadata.tables["app_state"]
            return [tuple(row) for row in db.execute(select(table).order_by(*table.primary_key.columns))]

    before = saved()
    for answer in (
        c.post(f"{API}/models/select", headers=admin, json={"provider": "groq", "model": "some-model"}),
        c.post(f"{API}/models/select", headers=admin, json={"provider": "anthropic", "model": "claude-opus-5-6"}),
        c.patch(f"{API}/config/runtime/live", headers=admin, json={"chat": {"model": "claude-opus-5-6"}, "retrieval_rrf_k": 9}),
        c.patch(f"{API}/config/runtime/live", headers=admin, json={"chat": {"base_url": "https://proxy.example/v1"}}),
        c.put(f"{API}/models/online/anthropic/key", headers=admin, json={"api_key": MINE}),
        c.put(f"{API}/models/online/groq/key", headers=admin, json={"api_key": MINE}),
        c.delete(f"{API}/models/online/anthropic/key", headers=admin),
        c.delete(f"{API}/models/online/groq/key", headers=admin),
    ):
        assert (answer.status_code, answer.json()["code"], answer.json()["message"]) == (409, "chat_model_fixed", REFUSED)
    assert saved() == before
    # A member is turned away as from every setting, and does not learn more.
    assert c.delete(f"{API}/models/online/groq/key", headers=people.ann).status_code == 403

    # What the admin can still do: see whether the provider takes the key.
    tried = _without_id(c.post(f"{API}/models/online/anthropic/validate", headers=admin))
    assert (tried["ok"], tried["message"], tried["models_available"]) == (True, "Connected to Anthropic", 1)


def test_a_key_the_provider_refuses_is_said_to_be_for_whoever_runs_the_server(start, give, provider):
    c = start()
    people = _people(c)
    _add(c, people.ann, "Penguins.txt", _sentences(3))
    give(**ANTHROPIC)
    c = start()
    provider.says = lambda _: (401, {"type": "error", "error": {"type": "authentication_error", "message": "invalid x-api-key"}})
    asked = c.post(f"{API}/ask", headers=people.ann, json={"query": "penguins"}).json()
    assert asked["answer"] == "[Error communicating with Anthropic: Anthropic rejected the API key (HTTP 401).]"
    told = c.get(f"{API}/models/active", headers=people.admin).json()["cannot_answer"]
    assert told == f"Anthropic rejected the API key (HTTP 401). {FIXED_WAY_OUT}"
    provider.says = lambda _: (529, {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}})
    c.post(f"{API}/ask", headers=people.ann, json={"query": "penguins"})
    told = c.get(f"{API}/models/active", headers=people.admin).json()["cannot_answer"]
    assert told == "Anthropic temporarily unavailable (HTTP 529). The next question tries it again."


def test_a_fixed_model_needs_no_key_to_encrypt_the_saved_ones_with(start, give, monkeypatch):
    c = start()
    people = _people(c)
    _add(c, people.ann, "Penguins.txt", _sentences(3))
    give(**ANTHROPIC)
    monkeypatch.delenv("RAG_SECRET_KEY")
    c = start()
    assert c.post(f"{API}/ask", headers=people.ann, json={"query": "penguins"}).json()["answer"] == "Fish [1]."
    told = c.get(f"{API}/models/providers", headers=people.admin)
    assert told.status_code == 200 and told.json()["problem"].startswith("RAG_SECRET_KEY is not set on this server")
    assert {one["name"]: one["key_configured"] for one in told.json()["providers"]}["anthropic"]


# What each route that takes a body is sent. Any other is sent an empty one, which is an answer too.
BODIES: Dict[str, Dict[str, Any]] = {
    "/ask": {"query": "penguins", "return_steps": True, "history": [{"question": "What do penguins eat?", "answer": "Fish."}]},
    "/search": {"query": "penguins", "return_trace": True, "return_steps": True},
    "/models/select": {"provider": "anthropic", "model": SONNET},
    "/models/online/{provider}/key": {"api_key": MINE},
    "/config/runtime/live": {"expansion_enabled": True},
    "/study/chunk-preview": {"text": _sentences(3), "chunk_size": 100, "overlap": 10},
    "/lab/embed": {"texts": ["penguins"]},
}


@pytest.mark.parametrize("answers", ["it answers", "it repeats the key", "it repeats the ends of the key"])
def test_the_key_is_in_no_answer_no_log_line_and_no_table(start, give, provider, caplog, answers):
    """Every route there is, as the admin, as a member and as nobody, whatever the provider says."""
    key = _made_up()

    def refuses(quoted: str) -> Callable[[requests.PreparedRequest], Tuple[int, Any]]:
        return lambda _: (401, {"type": "error", "error": {"type": "authentication_error", "message": f"Incorrect API key provided: {quoted}."}})

    if answers != "it answers":
        provider.says = refuses(key if answers == "it repeats the key" else f"{key[:8]}{'*' * 24}{key[-4:]}")
    caplog.set_level(logging.DEBUG)
    give(key, **ANTHROPIC)
    c = start()
    people = _people(c)
    doc_id = _add(c, people.admin, "Penguins.txt", _sentences(3))
    _add(c, people.ann, "Ann's penguins.txt", _sentences(4))  # else a member has nothing to ask the chat model about
    places = {"{provider}": "anthropic", "{doc_id}": doc_id}

    def last(route: Tuple[str, str]) -> Tuple[bool, bool, str]:
        path, method = route  # what ends a session or takes the files away comes after what reads them
        return "/auth/" in path and method != "GET" or "/account" in path, method == "DELETE", path

    routes = [(path, method.upper()) for path, methods in c.get("/openapi.json").json()["paths"].items() for method in methods]
    seen: Dict[Tuple[str, str], List[int]] = {}
    said: List[Tuple[str, str]] = [("the description of the API", c.get("/openapi.json").text)]
    for path, method in sorted(routes, key=last):
        address = path
        for place, value in places.items():
            address = address.replace(place, value)
        body = BODIES.get(path.removeprefix(API), {})
        for who, headers in {"the admin": people.admin, "a member": people.ann, "nobody": {}}.items():
            for sent in [body, {**body, "stream": True}] if path == f"{API}/ask" else [body]:
                with_body = {} if method in ("GET", "DELETE") else {"json": sent}
                answer = c.request(method, address, headers=headers, follow_redirects=False, **with_body)
                seen.setdefault((path.removeprefix(API), method), []).append(answer.status_code)
                said.append((f"{method} {path} as {who}", f"{answer.text} {dict(answer.headers)}"))

    assert len(seen) == len(routes) > 50
    # The walk went in where the chat model is asked, shown and tried, not only up to the door.
    for path, method in (
        ("/ask", "POST"), ("/search", "POST"), ("/models/active", "GET"), ("/models/providers", "GET"), ("/models/online/{provider}", "GET"),
        ("/models/online/{provider}/key", "GET"), ("/models/online/{provider}/validate", "POST"), ("/config/runtime", "GET"),
        ("/config/runtime/live", "PATCH"), ("/study/setup", "GET"), ("/status", "GET"), ("/health", "GET"),
    ):
        assert 200 in seen[path, method], (path, seen[path, method])
    assert set(seen["/models/select", "POST"]) == set(seen["/models/online/{provider}/key", "PUT"]) == {409, 403, 401}
    assert len(provider.asked) > 10
    went = {(urlsplit(sent.url).hostname, key in str(sent.headers)) for sent in provider.asked}
    assert went == {("api.anthropic.com", True), ("localhost", False)}  # the second is asked for the models of an Ollama

    with session_scope() as db:
        for table in Base.metadata.sorted_tables:
            said.append((f"the table {table.name}", repr([tuple(map(_cell, row)) for row in db.execute(select(table))])))
    said.append(("the log", caplog.text + repr([record.__dict__ for record in caplog.records])))
    searched = [(where, _without_chance(text)) for where, text in said]
    assert {where: parts for where, text in searched if (parts := _parts_in(text, key))} == {}
    # Nor by chance for any other key: no four letters that a key is made of stand in a row anywhere.
    assert {where: found[0] for where, text in searched if (found := re.search(f"[QZXWVJK]{{{PART}}}", text))} == {}

    # And the walk is not blind: four letters more, wherever they are put, are found. Also in a vector and in a hash.
    dice, tail = random.Random(answers), key[-PART:]
    for where in (f"POST {API}/ask as a member", "the table users", "the table chunks", "the log"):
        text = next(text for name, text in said if name == where)
        places = [found.start(2) + 7 for found in _VECTORS.finditer(text)] + [found.start() + 20 for found in _HASHES.finditer(text)]
        for at in [0, len(text), *places, *(dice.randrange(len(text)) for _ in range(20))]:
            planted = _without_chance(text[:at] + tail + text[at:])
            assert tail in planted, (where, at)


@pytest.mark.parametrize("value, is_one", [
    (np.full(384, 384 ** -0.5, dtype="<f4").tobytes(), True), (np.full((3, 384), 384 ** -0.5, dtype="<f4").tobytes(), True),
    (np.full(384, 0.5, dtype="<f4").tobytes(), False), (b"QZXW" * 384, False), (b"QZXW", False), (b"", False),
], ids=["one", "three", "of another length", "letters", "four letters", "nothing"])
def test_only_a_vector_is_taken_for_one(value, is_one):
    assert _is_a_vector(value) is is_one
    said = f'{{"vectors_b64": "{base64.b64encode(value).decode()}", "message": "QZXW"}}'
    assert _without_chance(said) == ('{"vectors_b64": "a vector", "message": "QZXW"}' if is_one else said)


def test_a_hash_goes_only_if_it_is_that_of_the_password_and_nothing_else_that_looks_made_at_random_stays():
    theirs, another = (bcrypt.hashpw(word.encode(), bcrypt.gensalt(4)).decode() for word in (MINE, "-".join(["another", "word"])))
    assert _without_chance(f"('ann', '{theirs}', '{another}')") == f"('ann', 'a hash of what they typed', '{another}')"
    # A value of this kind that somebody adds is said by name at once, and not in one run of a hundred.
    drawn = "".join(random.Random(3).choices(string.ascii_letters + string.digits, k=43))
    with pytest.raises(AssertionError, match="by chance: take it out by what it is"):
        _parts_in(f'{{"state": "{drawn}"}}', "QZXW" * 10)
    for said in ("QZXWVJK" * 6, "Body_ingest_files_api_v1_ingest_files_post", "cross-encoder/ms-marco-MiniLM-L-6-v2", "3f2b9c" * 8):
        _parts_in(said, "never")


def test_without_these_settings_settings_works_as_before(start, provider):
    c = start()
    people = _people(c)
    admin = people.admin
    theirs = "-".join(["saved", "by", "the", "admin"])
    _save_groq(c, admin, theirs)
    assert _without_id(c.get(f"{API}/models/active", headers=admin)) == {
        "provider": "groq", "model": "some-model", "base_url": None, "location": "online", "fixed": False, "problem": None, "cannot_answer": None,
    }
    assert _without_id(c.get(f"{API}/models/online/groq/key", headers=admin))["hint"] == f"****{theirs[-4:]}"
    assert c.app.state.pipeline.llm._api_key == theirs
    assert c.delete(f"{API}/models/online/groq/key", headers=admin).json()["configured"] is False
