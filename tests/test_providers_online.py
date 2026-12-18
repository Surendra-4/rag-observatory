"""Tests for the four online providers.

All HTTP is mocked through ``src.providers.online_base.requests`` — no
network, no real keys. The fake responses are shaped exactly like the real
APIs documented in each provider module.
"""

from __future__ import annotations

import copy
from typing import Any, Dict, List, Optional

import pytest
import requests as _real_requests

import src.providers.online_base as online_base
from src.providers import (
    ChatModelConfig,
    ModelNotFoundError,
    ProviderAuthError,
    ProviderUnavailableError,
    SecretStore,
    list_provider_capabilities,
    make_chat_provider,
)
from src.providers.anthropic import AnthropicProvider
from src.providers.gemini import GeminiProvider
from src.providers.openai_compat import (
    GroqProvider,
    OpenAIProvider,
    OpenRouterProvider,
)

# --------------------------------------------------------------------------- #
# Fake HTTP harness
# --------------------------------------------------------------------------- #


class FakeResp:
    def __init__(self, status_code: int = 200, json_data: Optional[Dict] = None,
                 lines: Optional[List[bytes]] = None, text: str = ""):
        self.status_code = status_code
        self._json = json_data
        self._lines = lines or []
        self.text = text

    def json(self):
        return self._json

    def iter_lines(self):
        for line in self._lines:
            yield line


class FakeReq:
    """A drop-in for the ``requests`` module that online_base uses."""

    def __init__(self):
        self.next_response: Optional[FakeResp] = None
        self.next_exc: Optional[Exception] = None
        # Keyed by (method, idx) when the test wants distinct responses per call.
        self.scripted: List[FakeResp] = []
        self.calls: List[Dict[str, Any]] = []
        # Real requests.exceptions so the base class catches our raises.
        self.exceptions = _real_requests.exceptions

    def request(self, method, url, **kw):
        # A copy: the provider may go on to change the payload it sent.
        self.calls.append({"method": method, "url": url, **copy.deepcopy(kw)})
        if self.next_exc is not None:
            exc, self.next_exc = self.next_exc, None
            raise exc
        if self.scripted:
            return self.scripted.pop(0)
        return self.next_response


@pytest.fixture
def http(monkeypatch):
    fr = FakeReq()
    monkeypatch.setattr(online_base, "requests", fr)
    online_base.forget_refused_settings()  # what one test's model refused is not another's
    yield fr
    online_base.forget_refused_settings()


# --------------------------------------------------------------------------- #
# Helpers to instantiate each provider with a key
# --------------------------------------------------------------------------- #


def _openai(key="sk-test"):
    return OpenAIProvider(ChatModelConfig(provider="openai", model="gpt-6.2-sol"), api_key=key)


def _groq(key="gsk-test"):
    return GroqProvider(ChatModelConfig(provider="groq", model="llama-3.1-8b-instant"), api_key=key)


def _openrouter(key="or-test"):
    return OpenRouterProvider(
        ChatModelConfig(provider="openrouter", model="openai/gpt-6.2-sol"), api_key=key
    )


def _anthropic(key="sk-ant-test"):
    return AnthropicProvider(
        ChatModelConfig(provider="anthropic", model="claude-sonnet-5-5"), api_key=key
    )


def _gemini(key="goog-test"):
    return GeminiProvider(ChatModelConfig(provider="gemini", model="gemini-4-hydrogen"), api_key=key)


# --------------------------------------------------------------------------- #
# Registry
# --------------------------------------------------------------------------- #


def test_all_four_providers_registered():
    names = {c.name for c in list_provider_capabilities()}
    for required in {"ollama", "openai", "groq", "openrouter", "anthropic", "gemini"}:
        assert required in names


def test_make_chat_provider_injects_key_for_online_only(temp_dir):
    store = SecretStore(path=temp_dir / "s.json", key_path=temp_dir / "s.key")
    store.set_secret("openai", "sk-from-store")
    p = make_chat_provider(ChatModelConfig(provider="openai"), secret_store=store)
    assert isinstance(p, OpenAIProvider)
    assert p._api_key == "sk-from-store"

    # Ollama doesn't require a key → store is not consulted.
    store.set_secret("ollama", "should-not-be-used")
    p2 = make_chat_provider(ChatModelConfig(provider="ollama"), secret_store=store)
    assert p2._api_key is None


# --------------------------------------------------------------------------- #
# OpenAI-compatible: chat (non-stream + stream)
# --------------------------------------------------------------------------- #


def _openai_nonstream_resp(text="Hello, world."):
    return FakeResp(json_data={
        "choices": [{"message": {"role": "assistant", "content": text}}],
    })


def _openai_stream_lines(tokens):
    out = []
    for t in tokens:
        out.append(f'data: {{"choices":[{{"delta":{{"content":"{t}"}}}}]}}'.encode())
    out.append(b"data: [DONE]")
    return out


def test_openai_generate_non_stream(http):
    http.next_response = _openai_nonstream_resp("Hi")
    out = _openai().generate("Q?", context=["c"])
    assert out == "Hi"
    call = http.calls[0]
    assert call["url"].endswith("/chat/completions")
    assert call["headers"]["Authorization"].startswith("Bearer sk-")
    payload = call["json"]
    # System message folded in for RAG context (OpenAI-compat path).
    assert payload["messages"][0]["role"] == "system"
    assert "c" in payload["messages"][0]["content"]
    assert payload["messages"][-1] == {"role": "user", "content": "Q?"}
    assert payload["stream"] is False


def test_openai_stream_generate_yields_deltas(http):
    http.next_response = FakeResp(lines=_openai_stream_lines(["Hel", "lo"]))
    toks = list(_openai().stream_generate("Q?"))
    assert toks == ["Hel", "lo"]
    assert http.calls[0]["json"]["stream"] is True


def test_groq_uses_groq_base(http):
    http.next_response = _openai_nonstream_resp("ok")
    _groq().generate("Q?")
    assert "groq.com" in http.calls[0]["url"]


def test_openrouter_sends_attribution_header(http):
    http.next_response = _openai_nonstream_resp("ok")
    _openrouter().generate("Q?")
    assert http.calls[0]["headers"]["X-Title"] == "VectorFlow-RAG"


# --------------------------------------------------------------------------- #
# OpenAI-compatible: list_models with/without key, validate_connection
# --------------------------------------------------------------------------- #


def test_list_models_without_key_returns_static_catalog(http):
    p = OpenAIProvider(ChatModelConfig(provider="openai"))  # no key
    models = p.list_models()
    assert {m.id for m in models} == {m.id for m in OpenAIProvider.STATIC_MODELS}
    # No HTTP call was made.
    assert http.calls == []


def test_list_models_with_key_hits_api_and_merges_metadata(http):
    http.next_response = FakeResp(json_data={
        "data": [{"id": "gpt-6-luna"}, {"id": "some-unknown-id"}],
    })
    models = _openai().list_models()
    by_id = {m.id: m for m in models}
    assert by_id["gpt-6-luna"].context_window == 1_050_000  # merged from static
    assert by_id["gpt-6-luna"].label == "GPT-6 Luna"
    assert by_id["some-unknown-id"].context_window is None


def test_the_live_list_leaves_out_what_is_not_for_chat_and_opens_on_the_known_models(http):
    http.next_response = FakeResp(json_data={"data": [
        {"id": "whisper-large-v3"}, {"id": "zeta-new-model"}, {"id": "text-embedding-4-large"}, {"id": "gpt-image-2"},
        {"id": "gpt-6-luna"}, {"id": "omni-moderation-latest"}, {"id": "alpha-new-model"}, {"id": "gpt-6.2-sol"},
        {"id": "tts-2"}, {"id": "meta-llama/llama-prompt-guard-2-86m"},
    ]})
    assert [m.id for m in _openai().list_models()] == ["gpt-6.2-sol", "gpt-6-luna", "alpha-new-model", "zeta-new-model"]

    # OpenRouter says what each model is called and how much it can read.
    http.next_response = FakeResp(json_data={"data": [
        {"id": "deepseek/deepseek-v4.1-flash", "name": "DeepSeek: DeepSeek V4.1 Flash", "context_length": 1_048_576},
    ]})
    (model,) = _openrouter().list_models()
    assert (model.label, model.context_window) == ("DeepSeek: DeepSeek V4.1 Flash", 1_048_576)


def test_no_static_list_offers_a_retired_model():
    """The lists rot; this pins the ones known to be gone, so they never come back."""
    retired = {
        "claude-3-5-sonnet-latest", "claude-3-5-haiku-latest", "claude-3-opus-latest", "claude-3-haiku-20240307",
        "gemini-1.5-flash", "gemini-1.5-pro", "gemini-2.0-flash", "gemini-2.0-flash-lite",
        "mixtral-8x7b-32768", "gemma2-9b-it", "gpt-3.5-turbo", "o3-mini",
    }
    offered = {
        m.id for provider in (OpenAIProvider, GroqProvider, OpenRouterProvider, AnthropicProvider, GeminiProvider)
        for m in provider.STATIC_MODELS
    }
    assert not offered & retired
    assert {"claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gpt-6.2-sol", "gemini-4-hydrogen"} <= offered


# --------------------------------------------------------------------------- #
# What current models expect, and what happens when a model refuses a setting
# --------------------------------------------------------------------------- #


def _refusal(message: str, status_code: int = 400) -> FakeResp:
    return FakeResp(status_code=status_code, text=message)


def test_each_provider_asks_the_way_its_current_models_expect(http):
    http.next_response = _openai_nonstream_resp("ok")
    _openai().generate("Q?", max_tokens=512, temperature=0.7)
    sent = http.calls[-1]["json"]
    # Reasoning models: the new name for the limit, room to reason, and no temperature.
    assert (sent["max_completion_tokens"], sent["reasoning_effort"]) == (8000, "low")
    assert "temperature" not in sent and "max_tokens" not in sent

    _groq().generate("Q?", max_tokens=512, temperature=0.7)
    sent = http.calls[-1]["json"]
    assert (sent["max_completion_tokens"], sent["temperature"]) == (4096, 0.7) and "reasoning_effort" not in sent

    _openrouter().generate("Q?", max_tokens=9000, temperature=0.7)
    sent = http.calls[-1]["json"]
    assert (sent["max_tokens"], sent["temperature"]) == (9000, 0.7)  # more room is kept when asked for


def test_a_refused_setting_is_left_out_and_remembered(http):
    groq = _groq()
    http.scripted = [
        _refusal('{"error":{"message":"`temperature` is not supported with this model","param":"temperature"}}'),
        _refusal('{"error":{"message":"Unsupported parameter: \'max_completion_tokens\'. Use \'max_tokens\' instead."}}'),
        _openai_nonstream_resp("answer"),
    ]
    assert groq.generate("Q?", temperature=0.7) == "answer"
    first, second, third = (call["json"] for call in http.calls)
    assert "temperature" in first and "temperature" not in second
    assert "max_completion_tokens" in second and third["max_tokens"] == 4096 and "max_completion_tokens" not in third

    # The next request to that model starts from what was learned: one call, not three.
    http.next_response = _openai_nonstream_resp("again")
    assert _groq().generate("Q?", temperature=0.7) == "again"
    assert len(http.calls) == 4
    assert "temperature" not in http.calls[-1]["json"] and "max_tokens" in http.calls[-1]["json"]

    # Another model has not refused anything yet.
    other = GroqProvider(ChatModelConfig(provider="groq", model="openai/gpt-oss-120b"), api_key="gsk-test")
    other.generate("Q?", temperature=0.7)
    assert "temperature" in http.calls[-1]["json"] and "max_completion_tokens" in http.calls[-1]["json"]


def test_a_400_about_something_else_is_not_retried(http):
    http.scripted = [_refusal('{"error":{"message":"This model\'s maximum context length is 131072 tokens."}}')]
    with pytest.raises(online_base.ProviderError, match="maximum context length"):
        list(_groq().stream_generate("Q?"))
    assert len(http.calls) == 1

    # Nor is a refusal that is not a 400, even if it names a setting.
    http.scripted = [_refusal("temperature limit reached", status_code=429)]
    with pytest.raises(ProviderUnavailableError):
        list(_groq().stream_generate("Q?"))
    assert len(http.calls) == 2


def test_a_model_that_writes_nothing_says_why(http):
    http.next_response = FakeResp(json_data={"choices": [{"message": {"content": ""}, "finish_reason": "length"}]})
    assert _openai().generate("Q?") == "OpenAI ran out of room before it wrote an answer. Try a shorter question or fewer passages."

    http.next_response = FakeResp(lines=[b'data: {"choices":[{"delta":{},"finish_reason":"content_filter"}]}', b"data: [DONE]"])
    with pytest.raises(online_base.ProviderError, match="OpenAI declined to answer this question"):
        list(_openai().stream_generate("Q?"))

    http.next_response = FakeResp(lines=[b"data: [DONE]"])
    with pytest.raises(online_base.ProviderError, match="OpenAI returned an empty answer"):
        list(_openai().stream_generate("Q?"))


def test_list_models_falls_back_to_static_when_api_errors(http):
    http.next_response = FakeResp(status_code=500, text="boom")
    models = _openai().list_models()
    assert len(models) == len(OpenAIProvider.STATIC_MODELS)


def test_validate_connection_without_key():
    p = OpenAIProvider(ChatModelConfig(provider="openai"))
    s = p.validate_connection()
    assert s.ok is False
    assert "No API key" in s.message


def test_validate_connection_ok(http):
    http.next_response = FakeResp(json_data={"data": [{"id": "gpt-4o"}]})
    s = _openai().validate_connection()
    assert s.ok is True
    assert s.models_available == 1


# --------------------------------------------------------------------------- #
# Error mapping
# --------------------------------------------------------------------------- #


def test_401_maps_to_auth_error_stream(http):
    http.next_response = FakeResp(status_code=401, text="bad key")
    with pytest.raises(ProviderAuthError):
        list(_openai().stream_generate("Q?"))


def test_404_maps_to_model_not_found_stream(http):
    http.next_response = FakeResp(status_code=404, text="nope")
    with pytest.raises(ModelNotFoundError):
        list(_openai().stream_generate("Q?"))


def test_5xx_maps_to_unavailable_stream(http):
    http.next_response = FakeResp(status_code=503, text="down")
    with pytest.raises(ProviderUnavailableError):
        list(_openai().stream_generate("Q?"))


def test_connection_refused_maps_to_unavailable(http):
    http.next_exc = _real_requests.exceptions.ConnectionError("refused")
    with pytest.raises(ProviderUnavailableError):
        list(_openai().stream_generate("Q?"))


def test_nonstream_generate_returns_graceful_error_on_auth(http):
    # Parity with OllamaClient.generate: non-streaming path NEVER raises;
    # it returns an error string the API can pass through.
    http.next_response = FakeResp(status_code=401, text="bad key")
    out = _openai().generate("Q?")
    assert out.startswith("[Error communicating with OpenAI")


# --------------------------------------------------------------------------- #
# Anthropic
# --------------------------------------------------------------------------- #


def test_anthropic_payload_uses_top_level_system(http):
    http.next_response = FakeResp(json_data={
        "content": [{"type": "text", "text": "ok"}],
    })
    _anthropic().generate("Q?", context=["alpha", "beta"])
    payload = http.calls[0]["json"]
    assert payload["model"] == "claude-sonnet-5-5"
    assert payload["messages"] == [{"role": "user", "content": "Q?"}]
    assert "system" in payload
    assert "alpha" in payload["system"] and "beta" in payload["system"]


def test_anthropic_asks_the_way_current_claude_models_expect(http):
    http.next_response = FakeResp(json_data={"content": [{"type": "text", "text": "ok"}]})
    _anthropic().generate("Q?", max_tokens=512, temperature=0.7)
    call = http.calls[0]
    payload = call["json"]
    assert "temperature" not in payload  # current models refuse one
    assert payload["max_tokens"] == 16_000  # their thinking is paid for out of it
    assert payload["output_config"] == {"effort": "low"}
    # A request a safety classifier declines is retried on the model Anthropic recommends.
    assert payload["fallbacks"] == "default"
    assert call["headers"]["anthropic-beta"] == "server-side-fallback-2026-07-01"


def test_anthropic_older_models_get_the_request_without_what_they_refuse(http):
    http.scripted = [
        _refusal('{"type":"error","error":{"type":"invalid_request_error","message":"fallbacks: Extra inputs are not permitted"}}'),
        _refusal('{"type":"error","error":{"type":"invalid_request_error","message":"output_config.effort is not supported by this model"}}'),
        FakeResp(json_data={"content": [{"type": "text", "text": "ok"}]}),
    ]
    assert _anthropic().generate("Q?") == "ok"
    plain = http.calls[-1]
    assert "fallbacks" not in plain["json"] and "output_config" not in plain["json"]
    assert "anthropic-beta" not in plain["headers"]  # the header goes with the setting
    assert plain["json"]["max_tokens"] == 16_000 and "temperature" not in plain["json"]


def test_anthropic_reads_past_thinking_and_explains_a_refusal(http):
    lines = [
        b'data: {"type":"message_start"}',
        b'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}',
        b'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"abc"}}',
        b'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Three weeks."}}',
        b'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
    ]
    http.next_response = FakeResp(lines=lines)
    assert list(_anthropic().stream_generate("Q?")) == ["Three weeks."]

    http.next_response = FakeResp(lines=[
        b'data: {"type":"message_start"}', b'data: {"type":"message_delta","delta":{"stop_reason":"refusal"}}',
    ])
    with pytest.raises(online_base.ProviderError, match="Anthropic declined to answer this question"):
        list(_anthropic().stream_generate("Q?"))

    http.next_response = FakeResp(json_data={"content": [{"type": "thinking", "thinking": ""}], "stop_reason": "max_tokens"})
    assert _anthropic().generate("Q?").startswith("Anthropic ran out of room")


def test_anthropic_headers(http):
    http.next_response = FakeResp(json_data={"content": []})
    _anthropic().generate("Q?")
    h = http.calls[0]["headers"]
    assert h["x-api-key"] == "sk-ant-test"
    assert h["anthropic-version"] == "2023-06-01"


def test_anthropic_stream_extracts_text_deltas(http):
    lines = [
        b'data: {"type":"message_start"}',
        b'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}',
        b'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}',
        b'data: {"type":"message_stop"}',
    ]
    http.next_response = FakeResp(lines=lines)
    toks = list(_anthropic().stream_generate("Q?"))
    assert toks == ["Hel", "lo"]


def test_anthropic_nonstream_concatenates_text_blocks(http):
    http.next_response = FakeResp(json_data={
        "content": [
            {"type": "text", "text": "Hel"},
            {"type": "tool_use", "name": "x"},  # ignored
            {"type": "text", "text": "lo"},
        ],
    })
    assert _anthropic().generate("Q?") == "Hello"


# --------------------------------------------------------------------------- #
# Gemini
# --------------------------------------------------------------------------- #


def test_gemini_url_contains_key_and_picks_stream_path(http):
    http.next_response = FakeResp(json_data={"candidates": []})
    p = _gemini()

    p.generate("Q?")
    url1 = http.calls[-1]["url"]
    assert ":generateContent" in url1
    assert "key=goog-test" in url1
    assert "alt=sse" not in url1

    # Streaming uses a different path.
    http.next_response = FakeResp(lines=[b'data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}'])
    list(p.stream_generate("Q?"))
    url2 = http.calls[-1]["url"]
    assert ":streamGenerateContent" in url2
    assert "alt=sse" in url2
    assert "key=goog-test" in url2


def test_gemini_payload_shape(http):
    http.next_response = FakeResp(json_data={"candidates": []})
    _gemini().generate("Q?", context=["ctx"], max_tokens=64, temperature=0.1)
    payload = http.calls[-1]["json"]
    assert payload["contents"][0]["role"] == "user"
    assert payload["contents"][0]["parts"][0]["text"] == "Q?"
    # Thinking is paid for out of the limit, and Google advises leaving the temperature alone.
    assert payload["generationConfig"] == {"maxOutputTokens": 8192}
    assert "ctx" in payload["systemInstruction"]["parts"][0]["text"]


def test_gemini_explains_a_blocked_or_cut_off_answer(http):
    http.next_response = FakeResp(json_data={"promptFeedback": {"blockReason": "SAFETY"}})
    assert _gemini().generate("Q?") == "Google Gemini declined to answer this question."
    http.next_response = FakeResp(lines=[b'data: {"candidates":[{"content":{"parts":[]},"finishReason":"MAX_TOKENS"}]}'])
    with pytest.raises(online_base.ProviderError, match="ran out of room"):
        list(_gemini().stream_generate("Q?"))


def test_gemini_nonstream_extracts_concatenated_text(http):
    http.next_response = FakeResp(json_data={
        "candidates": [{"content": {"parts": [{"text": "Hel"}, {"text": "lo"}]}}],
    })
    assert _gemini().generate("Q?") == "Hello"


def test_gemini_stream_yields_part_text(http):
    http.next_response = FakeResp(lines=[
        b'data: {"candidates":[{"content":{"parts":[{"text":"Hel"}]}}]}',
        b'data: {"candidates":[{"content":{"parts":[{"text":"lo"}]}}]}',
    ])
    toks = list(_gemini().stream_generate("Q?"))
    assert toks == ["Hel", "lo"]


def test_gemini_parse_models_strips_prefix(http):
    http.next_response = FakeResp(json_data={
        "models": [
            {"name": "models/gemini-4-neon", "displayName": "Gemini 4 Neon",
             "inputTokenLimit": 1_000_000, "supportedGenerationMethods": ["generateContent", "countTokens"]},
            {"name": "models/gemini-4-hydrogen", "displayName": "Gemini 4 Hydrogen"},
            {"name": "models/gemini-embedding-002", "supportedGenerationMethods": ["embedContent"]},
        ],
    })
    models = _gemini().list_models()
    by_id = {m.id: m for m in models}
    assert list(by_id) == ["gemini-4-hydrogen", "gemini-4-neon"]  # known order; the embedding model left out
    assert by_id["gemini-4-neon"].context_window == 1_000_000
