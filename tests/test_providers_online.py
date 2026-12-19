"""Tests for the four online providers.

All HTTP is mocked through ``src.providers.online_base.requests`` — no
network, no real keys. The fake responses are shaped exactly like the real
APIs documented in each provider module.
"""

from __future__ import annotations

import copy
import logging
import traceback
from typing import Any, Callable, Dict, List, Optional, Union
from urllib.parse import urlsplit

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
from src.providers.base import NoAnswerError, ProviderError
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
        # An exception, or a function that builds one from the request.
        self.next_exc: Union[Exception, Callable[..., Exception], None] = None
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
            raise exc(method, url, kw) if callable(exc) else exc
        if self.scripted:
            return self.scripted.pop(0)
        return self.next_response


def _fails_like_requests(method: str, url: str, kw: Dict[str, Any]) -> Exception:
    """The failure ``requests`` would report for this request when nothing answers.

    A header value it cannot send is refused before anything goes out, with the
    value quoted in the message; otherwise the connection is refused, and the
    message holds the path and query of the URL.
    """
    prepared = _real_requests.Request(method, url, headers=kw.get("headers")).prepare()
    return _real_requests.exceptions.ConnectionError(
        f"HTTPSConnectionPool(host='{urlsplit(url).hostname}', port=443): Max retries exceeded with url: "
        f"{prepared.path_url} (Caused by NewConnectionError('Failed to establish a new connection: "
        "[Errno 111] Connection refused'))"
    )


@pytest.fixture
def http(monkeypatch):
    fr = FakeReq()
    monkeypatch.setattr(online_base, "requests", fr)
    online_base.forget_what_models_need()  # what one test's model needed is not another's
    yield fr
    online_base.forget_what_models_need()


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


# What the APIs say, word for word, when a model will not take a setting by that
# name, and when it takes the setting but not the value.
OPENAI_NAME_REFUSED = (
    '{"error":{"message":"Unsupported parameter: \'max_tokens\' is not supported with this model. '
    'Use \'max_completion_tokens\' instead.","type":"invalid_request_error","param":"max_tokens",'
    '"code":"unsupported_parameter"}}'
)
OPENAI_TEMPERATURE_REFUSED = (
    '{"error":{"message":"Unsupported value: \'temperature\' does not support 0.7 with this model. '
    'Only the default (1) value is supported.","type":"invalid_request_error","param":"temperature",'
    '"code":"unsupported_value"}}'
)
OPENAI_LIMIT_TOO_LARGE = (
    '{"error":{"message":"Invalid \'max_completion_tokens\': integer above maximum value. Expected a value '
    '<= 4096, but got 8000 instead.","type":"invalid_request_error","param":"max_completion_tokens",'
    '"code":"integer_above_max_value"}}'
)


@pytest.mark.parametrize("text, word, refused", [
    ("Unsupported parameter: 'reasoning_effort' is not supported with this model.", "reasoning_effort", True),
    ("Unrecognized request argument supplied: reasoning_effort", "reasoning_effort", True),
    ("property 'reasoning_effort' is unsupported, did you mean 'reasoning_format'?", "reasoning_effort", True),
    ("`temperature` is not supported with this model", "temperature", True),
    (OPENAI_TEMPERATURE_REFUSED, "temperature", True),
    ("fallbacks: Extra inputs are not permitted", "fallbacks", True),
    ("output_config.effort is not supported by this model", "output_config", True),
    ('{"error":{"message":"Invalid JSON payload received. Unknown name \\"temperature\\" at '
     '\'generation_config\': Cannot find field."}}', "temperature", True),
    # Named, but not refused.
    ("consider lowering the temperature of your prompt", "temperature", False),
    (OPENAI_LIMIT_TOO_LARGE, "max_completion_tokens", False),
    ("max_tokens: 16000 > 8192, which is the maximum allowed number of output tokens", "max_tokens", False),
    (OPENAI_NAME_REFUSED, "max_completion_tokens", False),  # the name to use instead
])
def test_a_setting_counts_as_refused_only_when_the_error_says_so(text, word, refused):
    assert online_base._refuses(text, word) is refused


def test_a_limit_that_is_too_large_is_lowered_not_renamed(http):
    http.scripted = [_refusal(OPENAI_LIMIT_TOO_LARGE), _openai_nonstream_resp("answer")]
    assert _openai().generate("Q?") == "answer"
    asked, retried = (call["json"] for call in http.calls)
    assert asked["max_completion_tokens"] == 8000
    # The name was right all along: only the value changes, to the most the error allows.
    assert retried["max_completion_tokens"] == 4096 and "max_tokens" not in retried

    # It worked, so it is remembered: the next request goes straight out with the lower limit.
    http.next_response = FakeResp(lines=_openai_stream_lines(["a", "b"]))
    assert list(_openai().stream_generate("Q?")) == ["a", "b"]
    assert len(http.calls) == 3 and http.calls[-1]["json"]["max_completion_tokens"] == 4096

    # A streamed request is answered the same way: its 400 comes before any token.
    online_base.forget_what_models_need()
    http.scripted = [_refusal(OPENAI_LIMIT_TOO_LARGE), FakeResp(lines=_openai_stream_lines(["c"]))]
    assert list(_openai().stream_generate("Q?")) == ["c"]
    assert [call["json"]["max_completion_tokens"] for call in http.calls[3:]] == [8000, 4096]


def test_a_limit_too_large_with_no_maximum_stated_goes_back_to_what_was_asked(http):
    http.scripted = [_refusal('{"error":{"message":"max_completion_tokens: integer above maximum value"}}'),
                     _openai_nonstream_resp("answer")]
    assert _openai().generate("Q?", max_tokens=700) == "answer"
    # 8000 is the room a reasoning model is given; 700 is what the caller asked for.
    assert [call["json"]["max_completion_tokens"] for call in http.calls] == [8000, 700]


@pytest.mark.parametrize("make, says, ok, limit_of, lowered", [
    (_anthropic,
     '{"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: 16000 > 8192, which is the '
     'maximum allowed number of output tokens for claude-sonnet-5-5"}}',
     FakeResp(json_data={"content": [{"type": "text", "text": "ok"}]}), lambda sent: sent["max_tokens"], 8192),
    (_openai,
     '{"error":{"message":"max_tokens is too large: 8000. This model supports at most 4096 completion tokens, '
     'whereas you provided 8000.","type":"invalid_request_error","param":"max_tokens","code":null}}',
     _openai_nonstream_resp("ok"), lambda sent: sent["max_completion_tokens"], 4096),
    (_groq,
     '{"error":{"message":"`max_completion_tokens` must be less than or equal to `2048`, the maximum value for '
     '`max_completion_tokens` is less than the `context_window` for this model","type":"invalid_request_error"}}',
     _openai_nonstream_resp("ok"), lambda sent: sent["max_completion_tokens"], 2048),
    (_openrouter,  # another provider's error, passed through inside OpenRouter's own
     '{"error":{"message":"Provider returned error","code":400,"metadata":{"raw":"{\\"type\\":\\"error\\",'
     '\\"error\\":{\\"type\\":\\"invalid_request_error\\",\\"message\\":\\"max_tokens: 4096 > 2048, which is the '
     'maximum allowed number of output tokens for claude-x\\"}}","provider_name":"Anthropic"}}}',
     _openai_nonstream_resp("ok"), lambda sent: sent["max_tokens"], 2048),
    (_gemini,
     '{"error":{"code":400,"message":"Unable to submit request because it has a maxOutputTokens value of 8192 but '
     'the supported range is from 1 (inclusive) to 2049 (exclusive). Update the value and try again.",'
     '"status":"INVALID_ARGUMENT"}}',
     FakeResp(json_data={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]}),
     lambda sent: sent["generationConfig"]["maxOutputTokens"], 2048),
])
def test_each_api_saying_the_limit_is_too_large_gets_it_lowered(http, make, says, ok, limit_of, lowered):
    http.scripted = [_refusal(says), ok]
    assert make().generate("Q?") == "ok"
    assert limit_of(http.calls[-1]["json"]) == lowered


def test_real_refusals_still_adjust_and_are_remembered_once_they_work(http):
    http.scripted = [_refusal(OPENAI_TEMPERATURE_REFUSED), _refusal(OPENAI_NAME_REFUSED), _openai_nonstream_resp("answer")]
    assert _openrouter().generate("Q?") == "answer"
    first, second, third = (call["json"] for call in http.calls)
    assert first["temperature"] == 0.7 and "temperature" not in second
    # The error names the setting to use instead, and that is the one used.
    assert second["max_tokens"] == 4096 and third["max_completion_tokens"] == 4096 and "max_tokens" not in third

    http.next_response = _openai_nonstream_resp("again")
    assert _openrouter().generate("Q?") == "again"
    assert len(http.calls) == 4
    assert "temperature" not in http.calls[-1]["json"] and http.calls[-1]["json"]["max_completion_tokens"] == 4096


def test_an_adjustment_is_remembered_only_once_a_request_with_it_works(http):
    http.scripted = [_refusal(OPENAI_TEMPERATURE_REFUSED), FakeResp(status_code=503, text="overloaded")]
    # A failure that says nothing about the request is raised as it is: it may be worth trying again.
    with pytest.raises(ProviderUnavailableError):
        list(_openrouter().stream_generate("Q?"))

    http.next_response = _openai_nonstream_resp("answer")
    _openrouter().generate("Q?")
    assert http.calls[-1]["json"]["temperature"] == 0.7  # nothing was learned from a request that never worked


def test_a_remembered_adjustment_that_stops_working_is_forgotten(http):
    http.scripted = [
        _refusal("Unsupported parameter: 'max_completion_tokens' is not supported with this model. Use 'max_tokens' instead."),
        _openai_nonstream_resp("one"),
    ]
    assert _groq().generate("Q?") == "one"

    # Later the model behind the name changes, and refuses what it once asked for.
    http.scripted = [_refusal(OPENAI_NAME_REFUSED), _openai_nonstream_resp("two")]
    assert _groq().generate("Q?") == "two"
    remembered, fresh = (call["json"] for call in http.calls[2:])
    assert "max_tokens" in remembered and "max_completion_tokens" in fresh  # the request as the caller made it

    # What is remembered now is what worked.
    http.next_response = _openai_nonstream_resp("three")
    assert _groq().generate("Q?") == "three"
    assert len(http.calls) == 5 and "max_completion_tokens" in http.calls[-1]["json"]


def test_when_asking_again_fails_the_first_error_is_the_one_raised(http):
    # Leaving the temperature out was our idea: an error about that would mislead.
    about_our_change = '{"error":{"message":"\'temperature\' is required for this model."}}'
    http.scripted = [_refusal(OPENAI_TEMPERATURE_REFUSED), _refusal(about_our_change)]
    out = _openrouter().generate("Q?")
    assert "does not support 0.7" in out and "is required" not in out

    http.scripted = [_refusal(OPENAI_TEMPERATURE_REFUSED), _refusal(about_our_change)]
    with pytest.raises(ProviderError, match="does not support 0.7"):
        list(_openrouter().stream_generate("Q?"))


def test_a_400_that_names_a_setting_in_passing_changes_nothing(http):
    http.scripted = [
        _refusal('{"error":{"message":"Your prompt could not be processed; consider lowering the temperature of '
                 'your prompt or rewording it.","type":"invalid_request_error"}}'),
        _openai_nonstream_resp("never sent"),
    ]
    out = _groq().generate("Q?", temperature=0.7)
    assert out.startswith("[Error communicating with Groq") and "lowering the temperature" in out
    assert len(http.calls) == 1


def test_asking_again_is_bounded(http):
    # Learn one thing first, so the worst case includes starting over without it.
    http.scripted = [_refusal(OPENAI_TEMPERATURE_REFUSED), _openai_nonstream_resp("ok")]
    assert _groq().generate("Q?") == "ok"
    before = len(http.calls)

    http.scripted = [
        _refusal('{"error":{"message":"Something about this request is wrong."}}'),  # starts over, unadjusted
        _refusal(OPENAI_TEMPERATURE_REFUSED),
        _refusal("Unsupported parameter: 'max_completion_tokens' is not supported with this model. Use 'max_tokens' instead."),
        _refusal("`max_tokens` must be less than or equal to `1000`, the maximum value for `max_tokens` is less than "
                 "the `context_window` for this model"),
    ] + [_refusal(OPENAI_TEMPERATURE_REFUSED)] * 10
    assert _groq().generate("Q?").startswith("[Error communicating with Groq")
    # One request, one more from the start, and one for each kind of change:
    # the temperature, the limit's name, the limit's value. Never more.
    assert len(http.calls) - before == 5
    assert len(http.scripted) == 9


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


def test_complete_gives_only_text_the_model_wrote(http):
    http.next_response = _openai_nonstream_resp(" Hi ")
    assert _openai().complete("Q?") == "Hi"

    # Each way of writing nothing is an error, never a sentence that reads like an answer.
    for choice, says in [
        ({"message": {"content": ""}, "finish_reason": "content_filter"}, "declined to answer"),
        ({"message": {"content": ""}, "finish_reason": "length"}, "ran out of room"),
        ({"message": {"content": "  "}}, "returned an empty answer"),
    ]:
        http.next_response = FakeResp(json_data={"choices": [choice]})
        with pytest.raises(NoAnswerError, match=says):
            _openai().complete("Q?")
        # The answer box still gets the reason, in words.
        http.next_response = FakeResp(json_data={"choices": [choice]})
        assert says in _openai().generate("Q?")

    http.next_exc = _fails_like_requests
    with pytest.raises(ProviderUnavailableError):
        _openai().complete("Q?")


class _DropsPartway(FakeResp):
    """A stream whose connection breaks after the first token, as ``requests`` reports it."""

    def iter_lines(self):
        yield b'data: {"choices":[{"delta":{"content":"Hel"}}]}'
        raise _real_requests.exceptions.ChunkedEncodingError(
            "('Connection broken: IncompleteRead(0 bytes read, 2 more expected)', key sk-test)"
        )


class _NotJson(FakeResp):
    """A 200 whose body is not JSON: a proxy's page, say, or the wrong base URL."""

    def json(self):
        raise _real_requests.exceptions.JSONDecodeError("Expecting value", "<html>Sign in</html>", 0)


def test_a_stream_that_breaks_partway_ends_in_a_provider_error(http):
    http.next_response = _DropsPartway()
    tokens: List[str] = []
    with pytest.raises(ProviderUnavailableError, match="partway") as info:
        for token in _openai().stream_generate("Q?"):
            tokens.append(token)
    assert tokens == ["Hel"]
    assert "sk-test" not in str(info.value)


def test_a_body_that_is_not_json_is_a_provider_error(http):
    http.next_response = _NotJson()
    assert _openai().generate("Q?").startswith("[Error communicating with OpenAI: OpenAI answered with something that is not JSON")
    http.next_response = _NotJson()
    with pytest.raises(ProviderError, match="not JSON"):
        _openai().complete("Q?")
    http.next_response = _NotJson()
    status = _openai().validate_connection()
    assert status.ok is False and "not JSON" in status.message
    http.next_response = _NotJson()
    assert len(_openai().list_models()) == len(OpenAIProvider.STATIC_MODELS)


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


def test_gemini_sends_the_key_in_a_header_and_never_in_a_url(http):
    p = _gemini()
    http.next_response = FakeResp(json_data={"candidates": []})
    p.generate("Q?")
    http.next_response = FakeResp(lines=[b'data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}'])
    list(p.stream_generate("Q?"))
    http.next_response = FakeResp(json_data={"models": []})
    p.list_models()

    chat, stream, models = http.calls
    assert chat["url"].endswith("/models/gemini-4-hydrogen:generateContent")
    # Streaming uses a different path, and asks for server-sent events.
    assert stream["url"].endswith("/models/gemini-4-hydrogen:streamGenerateContent?alt=sse")
    assert models["url"].endswith("/models")
    # A URL ends up in error messages and logs; a header does not.
    for call in http.calls:
        assert call["headers"]["x-goog-api-key"] == "goog-test"
        assert "goog-test" not in call["url"]


# A made-up value in the shape of a Google key. It is put together here, piece
# by piece, so that a secret scanner reading this file does not take it for a
# real one.
GOOGLE_SHAPED = "AIza" + "Made" + "Up" + "For" + "Tests" + "123"


def test_a_gemini_network_failure_leaks_no_key(http, caplog):
    caplog.set_level(logging.DEBUG)
    p = _gemini(key=GOOGLE_SHAPED)
    http.next_exc = _fails_like_requests
    answer = p.generate("Q?")
    http.next_exc = _fails_like_requests
    with pytest.raises(ProviderUnavailableError) as info:
        list(p.stream_generate("Q?"))

    # The asker still learns what failed and where.
    assert answer.startswith("[Error communicating with Google Gemini: Google Gemini unreachable")
    assert "with url: /v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse" in str(info.value)
    assert "generate failed" in caplog.text
    # The asker sees ``str(exc)``; a traceback in a log also shows what it was raised from.
    shown = "".join(traceback.format_exception(info.type, info.value, info.tb))
    for text in (answer, str(info.value), shown, caplog.text):
        assert GOOGLE_SHAPED not in text


def test_validate_connection_says_what_went_wrong_without_the_key(http):
    p = _gemini(key=GOOGLE_SHAPED)
    http.next_exc = _fails_like_requests
    unreachable = p.validate_connection()
    http.next_response = _refusal('{"error":{"message":"API key not valid: %s"}}' % GOOGLE_SHAPED)
    rejected = p.validate_connection()

    assert "unreachable" in unreachable.message and "API key not valid" in rejected.message
    for status in (unreachable, rejected):
        assert status.ok is False and GOOGLE_SHAPED not in status.message


def test_an_error_body_that_echoes_the_key_is_scrubbed(http):
    # Some APIs repeat the request in their error, key and all.
    http.next_response = _refusal('{"error":{"message":"API key not valid.","request":{"x-goog-api-key":"%s"}}}' % GOOGLE_SHAPED)
    with pytest.raises(online_base.ProviderError) as info:
        list(_gemini(key=GOOGLE_SHAPED).stream_generate("Q?"))
    err = info.value
    assert "API key not valid" in err.message and online_base.KEY_PLACEHOLDER in err.body
    for text in (str(err), err.message, err.body):
        assert GOOGLE_SHAPED not in text

    # The message quotes only the start of the body. The key is taken out
    # before the cut, so not even its first letters are left where it falls.
    http.next_response = _refusal("x" * 195 + GOOGLE_SHAPED)
    with pytest.raises(online_base.ProviderError) as info:
        list(_gemini(key=GOOGLE_SHAPED).stream_generate("Q?"))
    assert GOOGLE_SHAPED[:4] not in info.value.message


def test_a_refused_setting_is_still_found_in_an_error_that_echoes_the_key(http):
    # The body is read for a refused setting after the key is out of it. The
    # second error is about something the change did not touch, so it is the
    # one the caller needs to see.
    http.scripted = [
        _refusal('{"error":{"message":"`temperature` is not supported with this model","authorization":"Bearer gsk-test"}}'),
        _refusal('{"error":{"message":"This model\'s maximum context length is 131072 tokens.","authorization":"Bearer gsk-test"}}'),
    ]
    out = _groq().generate("Q?", temperature=0.7)
    assert "temperature" in http.calls[0]["json"] and "temperature" not in http.calls[1]["json"]
    assert "maximum context length" in out and "gsk-test" not in out


@pytest.mark.parametrize("make", [_openai, _groq, _openrouter, _anthropic, _gemini])
def test_a_key_saved_with_a_stray_newline_is_not_quoted_back(http, caplog, make):
    """``requests`` refuses a header value that ends in a newline, and quotes the
    value in its error; the quote escapes the newline, so the saved key itself is
    not in the text, only the key without it."""
    caplog.set_level(logging.DEBUG)
    p = make(key="pasted-key-123\n")
    http.next_exc = _fails_like_requests
    answer = p.generate("Q?")
    http.next_exc = _fails_like_requests
    with pytest.raises(ProviderUnavailableError) as info:
        list(p.stream_generate("Q?"))
    http.next_exc = _fails_like_requests
    status = p.validate_connection()

    assert "Invalid leading whitespace" in answer
    shown = "".join(traceback.format_exception(info.type, info.value, info.tb))
    for text in (answer, shown, status.message, caplog.text):
        assert "pasted-key-123" not in text


def test_the_scrub_leaves_text_alone_when_there_is_no_key(http):
    for p in (_gemini(key=None), _openai(key="")):
        assert p._scrub("Google Gemini unreachable: /v1beta/models") == "Google Gemini unreachable: /v1beta/models"
        assert p._scrub("") == ""
    # Nor does a key of only whitespace put the placeholder between every letter.
    assert _gemini(key=" \n")._scrub("no key here") == "no key here"

    # Without a key nothing is sent, and the reason given is the same as before.
    assert _gemini(key=None).generate("Q?") == (
        "[Error communicating with Google Gemini: Google Gemini requires an API key but none is configured.]"
    )
    with pytest.raises(ProviderAuthError, match="requires an API key"):
        list(_gemini(key=None).stream_generate("Q?"))
    assert http.calls == []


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
