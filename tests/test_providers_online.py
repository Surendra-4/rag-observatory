"""Tests for the four online providers.

All HTTP is mocked through ``src.providers.online_base.requests`` — no
network, no real keys. The fake responses are shaped exactly like the real
APIs documented in each provider module.
"""

from __future__ import annotations

import copy
import json
import logging
import traceback
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple, Union
from urllib.parse import urlsplit

import pytest
import requests as _real_requests

import src.providers.online_base as online_base
from src.prompting import messages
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
from src.providers.base import ChatNote, CutShort, NoAnswerError, ProviderError, UsedUpError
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
    system, user = messages("Q?", ["c"])
    assert payload["messages"] == [{"role": "system", "content": system}, {"role": "user", "content": user}]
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
    assert http.calls[0]["headers"]["X-Title"] == "The RAG Observatory"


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


def test_each_live_list_is_read_whole(http):
    """Anthropic's and OpenRouter's lists come a page at a time, 20 and 500 to a
    page unless more are asked for (Gemini's, 50: see its test)."""
    http.next_response = FakeResp(json_data={"data": [], "has_more": False})
    _anthropic().list_models()
    _openrouter().list_models()
    anthropic, openrouter = (call["url"] for call in http.calls)
    assert anthropic == "https://api.anthropic.com/v1/models?limit=1000"
    assert openrouter == "https://openrouter.ai/api/v1/models?limit=1000"


def test_openrouter_models_served_only_in_batches_are_left_out(http):
    # OpenRouter's list says which endpoints serve each model.
    http.next_response = FakeResp(json_data={"data": [
        {"id": "openai/gpt-6.2-sol:batch", "name": "OpenAI: GPT-6.2 Sol (batch)", "endpoints": ["/api/v1/batches"]},
        {"id": "openai/gpt-6.2-sol", "name": "OpenAI: GPT-6.2 Sol",
         "endpoints": ["/api/v1/chat/completions", "/api/v1/completions", "/api/v1/messages", "/api/v1/responses"]},
        {"id": "some/model-without-the-field"},
    ]})
    assert [m.id for m in _openrouter().list_models()] == ["openai/gpt-6.2-sol", "some/model-without-the-field"]


def test_no_static_list_offers_a_retired_model():
    """The lists rot; this pins the ones known to be gone, so they never come back."""
    retired = {
        "claude-3-5-sonnet-latest", "claude-3-5-haiku-latest", "claude-3-opus-latest", "claude-3-haiku-20240307",
        "gemini-1.5-flash", "gemini-1.5-pro", "gemini-2.0-flash", "gemini-2.0-flash-lite",
        "mixtral-8x7b-32768", "gemma2-9b-it", "gpt-3.5-turbo", "o3-mini",
        # Shut down on Groq for free and developer accounts on 16 August 2026.
        "llama-3.3-70b-versatile", "llama-3.1-8b-instant",
    }
    offered = {
        m.id for provider in (OpenAIProvider, GroqProvider, OpenRouterProvider, AnthropicProvider, GeminiProvider)
        for m in provider.STATIC_MODELS
    }
    assert not offered & retired
    assert {"claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "gpt-6.2-sol", "gemini-4-hydrogen",
            "openai/gpt-oss-120b"} <= offered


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


_CAP = (
    "You have reached your API usage limits: your organization has crossed its monthly API usage threshold, set based on your "
    "organization's API tier. You will regain access on 2026-09-01 at 00:00 UTC."
)
_OWN_LIMIT = "You have reached your specified API usage limits. You will regain access on 2026-09-01 at 00:00 UTC."
_NO_CREDIT = "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."
_QUOTA = "You exceeded your current quota, please check your plan and billing details."


@pytest.mark.parametrize("make, status, error, day", [
    (_anthropic, 429, {"type": "rate_limit_error", "message": _CAP, "details": {"error_code": "enforced_spend_limit_reached"}}, True),
    (_anthropic, 400, {"type": "invalid_request_error", "message": _OWN_LIMIT}, True),
    (_anthropic, 400, {"type": "invalid_request_error", "message": _NO_CREDIT}, False),
    (_anthropic, 402, {"type": "billing_error", "message": "There is an issue with your billing or payment information."}, False),
    (_openai, 429, {"type": "insufficient_quota", "code": "insufficient_quota", "message": _QUOTA}, False),
], ids=["the cap of the tier", "a limit its owner set", "no credit", "a bill", "no quota"])
def test_an_account_that_may_spend_no_more_is_the_admins_business(http, monkeypatch, make, status, error, day):
    """Whoever asked is told that there is no answer for now, and when there will be, if the provider says. It is not their
    account and not their credit. The admin reads all of it, where the model is chosen, and that waiting a minute is no use."""
    now = [datetime(2026, 8, 30, tzinfo=timezone.utc).timestamp()]
    monkeypatch.setattr(online_base, "_now", lambda: now[0])
    provider = make()
    http.next_response = _refusal(json.dumps({"error": error}), status_code=status)
    with pytest.raises(UsedUpError) as info:
        list(provider.stream_generate("Q?"))
    label = provider.capabilities.label
    assert info.value.message == (
        f"{label} does not answer this server for now, because what its account may spend is used up."
        + (" It says it will answer again on 1 September 2026, 00:00 UTC." if day else "")
    )
    assert error["message"] in info.value.for_admin
    assert info.value.until == (datetime(2026, 9, 1, tzinfo=timezone.utc).timestamp() if day else None)
    assert provider.trouble is not None and provider.trouble.at_the_provider and "account of its key" in provider.trouble.way_out
    assert (provider.trouble.until is None) is not day

    # A day that is over already is not told as one to come.
    now[0] += 7 * 24 * 60 * 60
    http.next_response = _refusal(json.dumps({"error": error}), status_code=status)
    assert "will answer again" not in provider.generate("Q?")


def test_a_limit_of_a_minute_is_not_taken_for_one_of_the_account(http):
    said = (
        "This request would exceed your organization's rate limit of 2,000,000 input tokens per minute (org: 0f3a, model: claude-sonnet-5-6). "
        "For details, refer to: https://docs.claude.com/en/api/rate-limits. You can see the response headers for current usage. Please reduce "
        "the prompt length or the maximum tokens requested, or try again later. You may also contact sales at https://claude.com/contact-sales "
        "to discuss your options for a rate limit increase."
    )
    http.next_response = _refusal(json.dumps({"error": {"type": "rate_limit_error", "message": said}}), status_code=429)
    provider = _anthropic()
    with pytest.raises(ProviderUnavailableError) as info:
        list(provider.stream_generate("Q?"))
    assert info.value.message == (
        "Anthropic refused the request (HTTP 429): Please reduce the prompt length or the maximum tokens requested, or try again later."
    )
    assert not isinstance(info.value, UsedUpError) and provider.trouble is None and "contact sales" in info.value.for_admin


@pytest.mark.parametrize("make, said", [
    (_anthropic, "prompt is too long: 1200000 tokens > 1000000 maximum"),
    (_groq, "Please reduce the length of the messages or completion."),
    (_openrouter, "This endpoint's maximum context length is 131072 tokens. However, you requested about 140000 tokens."),
    (_gemini, "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576)."),
])
def test_what_is_too_long_for_the_model_says_what_to_do_about_it(http, make, said):
    http.next_response = _refusal(json.dumps({"error": {"message": said}}))
    with pytest.raises(ProviderError) as info:
        list(make().stream_generate("Q?"))
    assert info.value.message.endswith(f"(HTTP 400): {said.removesuffix('.')}. Try fewer passages, a shorter question or a new conversation.")
    http.next_response = _refusal('{"error":{"message":"Something else is wrong."}}')
    assert "Try fewer passages" not in make().generate("Q?")


def test_a_403_or_429_says_what_the_provider_said(http):
    """Both have more than one cause, and only the provider's words tell them apart."""
    # OpenRouter: a moderation flag is a 403, and nothing is wrong with the key.
    http.next_response = _refusal(
        '{"error":{"code":403,"message":"Your chosen model requires moderation and your input was flagged",'
        '"metadata":{"reasons":["violence"],"flagged_input":"...","provider_name":"OpenAI","model_slug":"openai/gpt-6.2-sol"}}}',
        status_code=403)
    with pytest.raises(ProviderAuthError) as info:
        list(_openrouter().stream_generate("Q?"))
    assert info.value.message == (
        "OpenRouter refused the request (HTTP 403): Your chosen model requires moderation and your input was flagged"
    )

    # Without words of its own the message is as before, and a key in the words is taken out.
    http.next_response = _refusal("<html>Too Many Requests</html>", status_code=429)
    with pytest.raises(ProviderUnavailableError, match=r"^OpenAI temporarily unavailable \(HTTP 429\)\.$"):
        list(_openai().stream_generate("Q?"))
    http.next_response = _refusal('{"error":{"message":"Incorrect API key provided: sk-test."}}', status_code=401)
    with pytest.raises(ProviderAuthError, match=r"^OpenAI rejected the API key \(HTTP 401\)\.$"):
        list(_openai().stream_generate("Q?"))
    http.next_response = _refusal('{"error":{"message":"Key sk-test is over its limit."}}', status_code=429)
    with pytest.raises(ProviderUnavailableError) as info:
        list(_openai().stream_generate("Q?"))
    assert "sk-test" not in info.value.message and online_base.KEY_PLACEHOLDER in info.value.message


_GEMINI_KEY = (
    '{"error": {"code": 400, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT", '
    '"details": [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID", "domain": "googleapis.com"}]}}'
)


@pytest.mark.parametrize("make, status, body, what, lasts", [
    (_groq, 401, '{"error":{"message":"Invalid API Key"}}', "Groq rejected the API key (HTTP 401).", True),
    (_gemini, 400, _GEMINI_KEY, "Google Gemini rejected the API key (HTTP 400).", True),
    (_openrouter, 402, '{"error":{"message":"Insufficient credits for: my question"}}', "OpenRouter wants to be paid before it answers (HTTP 402).", True),
    (_groq, 404, "", "Groq: model 'llama-3.1-8b-instant' not found (HTTP 404).", True),
    (_groq, 503, "down", "Groq temporarily unavailable (HTTP 503).", False),
    (_groq, None, "", "Groq cannot be reached right now.", False),
    # About this one question, or over in a minute.
    (_openrouter, 403, '{"error":{"message":"Your input was flagged"}}', None, False),
    (_groq, 400, '{"error":{"message":"The prompt is too long."}}', None, False),
    (_groq, 429, '{"error":{"message":"Rate limit reached."}}', None, False),
])
def test_a_provider_that_cannot_be_asked_is_known_from_the_last_question(http, monkeypatch, make, status, body, what, lasts):
    now = [1_000.0]
    monkeypatch.setattr(online_base.time, "monotonic", lambda: now[0])
    provider = make()
    assert provider.trouble is None  # nothing was asked yet, and nothing is to find out

    def ask() -> None:
        if status is None:
            http.next_exc = _fails_like_requests
        http.next_response = FakeResp(status_code=status or 200, text=body)
        with pytest.raises(ProviderError):
            list(provider.stream_generate("my question"))

    ask()
    trouble = provider.trouble
    assert (trouble and trouble.what) == what
    assert trouble is None or (trouble.way_out and "my question" not in repr(trouble) and "http" not in repr(trouble))
    now[0] += online_base.OUT_OF_REACH_S + 1
    assert (provider.trouble is not None) is lasts  # one that was out of reach may be back

    ask()
    http.next_response = FakeResp(lines=[b'data: {"choices": [{"delta": {"content": "Fish."}, "finish_reason": "stop"}]}'])
    if make is not _gemini:
        assert "".join(provider.stream_generate("my question")) == "Fish."
        assert provider.trouble is None  # it answered


# Groq's words for its per-minute limit, with a made-up organization id of the real shape.
_GROQ_ACCOUNT = "org_" + "01abcdefghjkmnpqrstvwxyz12"
_GROQ_LIMIT = (
    f"Rate limit reached for model `openai/gpt-oss-120b` in organization `{_GROQ_ACCOUNT}` service tier `on_demand` "
    "on requests per minute (RPM): Limit 10, Used 10, Requested 1. Please try again in 5.12s. "
    "Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing"
)


def _limit_body(message: str) -> str:
    return json.dumps({"error": {"message": message, "type": "requests", "code": "rate_limit_exceeded"}})


def test_a_limit_message_keeps_its_wait_and_leaves_out_the_account(http):
    """What the person asking reads: when to try again, and not whose account the key is on,
    how much it may use, how much is gone or where to buy more.
    Cut at 200 characters, Groq's message ended "Please try ag"."""
    http.next_response = _refusal(_limit_body(_GROQ_LIMIT), status_code=429)
    with pytest.raises(ProviderUnavailableError) as info:
        list(_groq().stream_generate("Q?"))
    assert info.value.message == (
        "Groq refused the request (HTTP 429): Rate limit reached for model `openai/gpt-oss-120b` service tier `on_demand` "
        "on requests per minute (RPM). Please try again in 5.12s."
    )
    assert "https://console.groq.com/settings/billing" in info.value.for_admin  # who reads what else it said
    # The answer box gets the same words.
    http.next_response = _refusal(_limit_body(_GROQ_LIMIT), status_code=429)
    shown = _groq().generate("Q?")
    assert "Please try again in 5.12s." in shown and _GROQ_ACCOUNT not in shown and "organization" not in shown

    # OpenAI names the project and the organization.
    http.next_response = _refusal(_limit_body(
        "Rate limit reached for gpt-6.2-sol in project proj_Abc123Def456Ghi789Jkl012 organization org-Abc123Def456Ghi789Jkl012 "
        "on tokens per min (TPM): Limit 30000, Used 29000, Requested 2000. Please try again in 2s. "
        "Visit https://platform.openai.com/account/rate-limits to learn more."
    ), status_code=429)
    with pytest.raises(ProviderUnavailableError) as info:
        list(_openai().stream_generate("Q?"))
    assert info.value.message == (
        "OpenAI refused the request (HTTP 429): Rate limit reached for gpt-6.2-sol on tokens per min (TPM). "
        "Please try again in 2s."
    )


def test_a_request_too_large_for_the_plan_is_said_in_the_providers_words(http):
    """Not the start of its JSON, and not the account."""
    http.next_response = _refusal(_limit_body(
        f"Request too large for model `openai/gpt-oss-120b` in organization `{_GROQ_ACCOUNT}` service tier `on_demand` "
        "on tokens per minute (TPM): Limit 8000, Requested 8540, please reduce your message size and try again. "
        "Need more tokens? Upgrade to Dev Tier today at https://console.groq.com/settings/billing"
    ), status_code=413)
    with pytest.raises(ProviderError) as info:
        list(_groq().stream_generate("Q?"))
    assert info.value.message == (
        "Groq request failed (HTTP 413): Request too large for model `openai/gpt-oss-120b` service tier `on_demand` "
        "on tokens per minute (TPM), please reduce your message size and try again."
    )
    # A body with no words of its own is still quoted, shortened where a word ends.
    http.next_response = _refusal("<html><body>" + "Payload too large. " * 30 + "</body></html>", status_code=413)
    with pytest.raises(ProviderError) as info:
        list(_groq().stream_generate("Q?"))
    quoted = info.value.message.removeprefix("Groq request failed (HTTP 413): ")
    assert quoted.startswith("<html><body>Payload too large.") and quoted.endswith("Payload too large.") and len(quoted) <= 200


def test_a_failure_partway_through_a_stream_leaves_out_the_account_too(http):
    http.next_response = FakeResp(lines=[
        b'data: {"choices":[{"delta":{"content":"Half an"}}]}',
        ("data: " + json.dumps({"error": {"message": _GROQ_LIMIT}})).encode(),
    ])
    with pytest.raises(ProviderUnavailableError) as info:
        list(_groq().stream_generate("Q?"))
    assert info.value.message.startswith("Groq stopped partway through the answer: Rate limit reached for model")
    assert "Please try again in 5.12s." in info.value.message and _GROQ_ACCOUNT not in info.value.message


@pytest.mark.parametrize("text, expected", [
    ("Short and whole.", "Short and whole."),
    ("Two  lines\nand   gaps.", "Two lines and gaps."),
    # The last whole sentence that fits; "5.12s" is not the end of one.
    ("Limit reached. Please try again in 5.12s. " + "More words follow here. " * 20, None),
    # No sentence ends in reach: the last whole word, and a mark that there was more.
    ("word " * 100, "word " * 59 + "word…"),
    # One sentence far longer than the room, after a very short one: not cut down to the short one.
    ("No. " + "word " * 100, "No. " + "word " * 58 + "word…"),
])
def test_explanations_are_shortened_where_a_sentence_or_a_word_ends(text, expected):
    brief = online_base._brief(text, 300)
    assert len(brief) <= 300
    if expected is None:
        assert brief.startswith("Limit reached. Please try again in 5.12s. More words follow here.")
        assert brief.endswith("More words follow here.")
    else:
        assert brief == expected


@pytest.mark.parametrize("text, expected", [
    ("Rate limit reached in organization `org_01abcdefghjkmnpqrstvwxyz12` on RPM.", "Rate limit reached on RPM."),
    ("Limit hit in project proj_Abc123Def456 organization org-Abc123Def456 today.", "Limit hit today."),
    ("No access for organization org-Abc123Def456.", "No access."),
    ("See org-Abc123Def456Ghi789 in your dashboard.", "See [account] in your dashboard."),
    # Nothing that names an account: left as it is.
    ("Your organization must be verified to use this model.", "Your organization must be verified to use this model."),
    ("The project settings are at /settings/organization/general.", "The project settings are at /settings/organization/general."),
    ("Reorganize the proj_x folder.", "Reorganize the proj_x folder."),
])
def test_account_ids_are_taken_out_of_what_a_provider_says(text, expected):
    assert online_base._without_account(text) == expected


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


def _openai_chunks(why):
    return [
        b'data: {"choices":[{"delta":{"content":"Three "},"finish_reason":null}]}',
        b'data: {"choices":[{"delta":{"content":"weeks"},"finish_reason":null}]}',
        b'data: {"choices":[{"delta":{},"finish_reason":"%s"}]}' % why.encode(), b"data: [DONE]",
    ]


def _anthropic_events(why):
    return [
        b'data: {"type":"message_start","message":{"content":[],"stop_reason":null}}',
        b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Three "}}',
        b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"weeks"}}',
        b'data: {"type":"message_delta","delta":{"stop_reason":"%s","stop_sequence":null}}' % why.encode(),
        b'data: {"type":"message_stop"}',
    ]


def _gemini_chunks(why):
    return [
        b'data: {"candidates":[{"content":{"parts":[{"text":"Three "}]}}]}',
        b'data: {"candidates":[{"content":{"parts":[{"text":"weeks"}]},"finishReason":"%s"}]}' % why.encode(),
    ]


@pytest.mark.parametrize("make, finished, ran_out, whole, streamed", [
    (_openai, "stop", "length", lambda why: {"choices": [{"message": {"content": "Three weeks"}, "finish_reason": why}]}, _openai_chunks),
    (_anthropic, "end_turn", "max_tokens", lambda why: {"content": [{"type": "text", "text": "Three weeks"}], "stop_reason": why}, _anthropic_events),
    (_gemini, "STOP", "MAX_TOKENS", lambda why: {"candidates": [{"content": {"parts": [{"text": "Three weeks"}]}, "finishReason": why}]}, _gemini_chunks),
], ids=["openai", "anthropic", "gemini"])
def test_an_answer_that_ran_out_of_room_is_marked(http, make, finished, ran_out, whole, streamed):
    """It reads like a whole one, so the mark is all that tells them apart."""
    for why, cut_short in ((finished, False), (ran_out, True)):
        http.next_response = FakeResp(json_data=whole(why))
        answer = make().generate("Q?")
        assert answer == "Three weeks" and isinstance(answer, CutShort) is cut_short

        http.next_response = FakeResp(lines=streamed(why))
        pieces = list(make().stream_generate("Q?"))
        assert "".join(pieces) == "Three weeks"
        assert [isinstance(piece, CutShort) for piece in pieces] == [False, False] + [True] * cut_short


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


def test_an_error_sent_partway_through_a_stream_is_a_provider_error(http):
    """Once a stream has begun its status is 200, so a failure comes as an event."""
    # Anthropic sends a named ``error`` event.
    http.next_response = FakeResp(lines=[
        b'event: message_start', b'data: {"type":"message_start","message":{"content":[],"stop_reason":null}}',
        b'event: content_block_delta',
        b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}',
        b'event: error', b'data: {"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}}',
    ])
    tokens: List[str] = []
    with pytest.raises(ProviderUnavailableError, match="^Anthropic stopped partway through the answer: Overloaded$"):
        for token in _anthropic().stream_generate("Q?"):
            tokens.append(token)
    assert tokens == ["Hel"]

    # OpenRouter puts an error object beside the usual fields, and ends the stream.
    http.next_response = FakeResp(lines=[
        b'data: {"choices":[{"index":0,"delta":{"content":"Hel"}}]}',
        b'data: {"id":"cmpl-abc123","object":"chat.completion.chunk","created":1234567890,"model":"openai/gpt-6.2-sol",'
        b'"provider":"openai","error":{"code":"server_error","message":"Provider disconnected unexpectedly"},'
        b'"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}',
    ])
    with pytest.raises(ProviderUnavailableError, match="Provider disconnected unexpectedly"):
        list(_openrouter().stream_generate("Q?"))

    # Before any words it is still that error, not "an empty answer"; and the key never shows.
    http.next_response = FakeResp(lines=[b'data: {"error":{"message":"Bad key or-test"}}'])
    with pytest.raises(ProviderUnavailableError) as info:
        list(_openrouter().stream_generate("Q?"))
    assert "or-test" not in info.value.message and online_base.KEY_PLACEHOLDER in info.value.message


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


# --------------------------------------------------------------------------- #
# A streamed answer is whole only once the API's own end of the stream arrives
# --------------------------------------------------------------------------- #

CUT_OFF = "stopped sending partway through the answer"


def _read(stream) -> Tuple[List[str], Optional[ProviderError]]:
    """The tokens a stream gave, and the error it ended with, if any."""
    tokens: List[str] = []
    try:
        for token in stream:
            tokens.append(token)
    except ProviderError as exc:
        return tokens, exc
    return tokens, None


def _chunk(delta: Dict[str, Any], finish_reason: Optional[str] = None) -> bytes:
    choice = {"index": 0, "delta": delta, "finish_reason": finish_reason}
    event = {"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 1, "model": "gpt-6.2-sol", "choices": [choice]}
    return f"data: {json.dumps(event)}".encode()


# OpenAI's documented stream: chunks, a last one with an empty delta and a
# finish_reason, then [DONE]; events are separated by blank lines.
OPENAI_STREAM = [
    _chunk({"role": "assistant", "content": ""}), b"",
    _chunk({"content": "Recycling goes out"}), b"",
    _chunk({"content": " on Thursday night."}), b"",
    _chunk({}, "stop"), b"",
    b"data: [DONE]", b"",
]
ANSWER = ["Recycling goes out", " on Thursday night."]


def test_an_openai_style_stream_ends_with_its_finish_reason_or_done(http):
    http.next_response = FakeResp(lines=OPENAI_STREAM)
    assert _read(_openai().stream_generate("Q?")) == (ANSWER, None)
    # A simple compatible server, like this project's stand-in, sends only [DONE].
    http.next_response = FakeResp(lines=_openai_stream_lines(ANSWER))
    assert _read(_groq().stream_generate("Q?")) == (ANSWER, None)
    # After the finish_reason only the usage chunk and [DONE] can follow: losing them loses no words.
    http.next_response = FakeResp(lines=OPENAI_STREAM[:-2])
    assert _read(_openai().stream_generate("Q?")) == (ANSWER, None)
    # OpenRouter's comment lines keep a slow stream open, and change nothing; nor
    # does an empty data line, which holds no words.
    keep_open = [b": OPENROUTER PROCESSING", b"", b"data:", b""]
    http.next_response = FakeResp(lines=keep_open + OPENAI_STREAM[:4] + keep_open + OPENAI_STREAM[4:])
    assert _read(_openrouter().stream_generate("Q?")) == (ANSWER, None)


@pytest.mark.parametrize("make", [_openai, _groq, _openrouter])
def test_an_openai_style_stream_cut_off_after_some_words_is_an_error(http, make):
    # The connection closes after some words: no finish_reason, no [DONE].
    http.next_response = FakeResp(lines=OPENAI_STREAM[:4])
    tokens, error = _read(make().stream_generate("Q?"))
    assert tokens == ["Recycling goes out"]
    assert isinstance(error, ProviderUnavailableError) and error.message == f"{make().capabilities.label} {CUT_OFF}."

    # A damaged line: words may be missing, so it is never a finished answer, even if the end follows.
    for after in ([], OPENAI_STREAM[4:]):
        http.next_response = FakeResp(lines=OPENAI_STREAM[:4] + [b"data: {not json", b""] + after)
        tokens, error = _read(make().stream_generate("Q?"))
        assert tokens == ["Recycling goes out"]
        assert isinstance(error, ProviderUnavailableError) and error.message.endswith(f"{CUT_OFF}: part of it could not be read.")


def test_a_stream_cut_off_before_any_words_is_still_no_answer(http):
    # As before: nothing written is the empty answer, whatever the stream's end.
    for make, lines in [
        (_openai, OPENAI_STREAM[:2]),
        (_anthropic, [b'data: {"type":"message_start","message":{"content":[],"stop_reason":null}}']),
        (_gemini, []),
    ]:
        http.next_response = FakeResp(lines=lines)
        tokens, error = _read(make().stream_generate("Q?"))
        assert tokens == [] and isinstance(error, NoAnswerError)
        assert error.message == f"{make().capabilities.label} returned an empty answer."


# Anthropic's documented stream: named events, a ping, and message_stop last.
ANTHROPIC_STREAM = [
    b"event: message_start",
    b'data: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","content":[],'
    b'"model":"claude-sonnet-5-5","stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":25,"output_tokens":1}}}',
    b"",
    b"event: content_block_start", b'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}', b"",
    b"event: ping", b'data: {"type": "ping"}', b"",
    b"event: content_block_delta",
    b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Recycling goes out"}}', b"",
    b"event: content_block_delta",
    b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" on Thursday night."}}', b"",
    b"event: content_block_stop", b'data: {"type":"content_block_stop","index":0}', b"",
    b"event: message_delta",
    b'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":15}}', b"",
    b"event: message_stop", b'data: {"type":"message_stop"}', b"",
]


def test_an_anthropic_stream_ends_with_message_stop(http):
    http.next_response = FakeResp(lines=ANTHROPIC_STREAM)
    assert _read(_anthropic().stream_generate("Q?")) == (ANSWER, None)

    # Cut off after some words, and even after the stop reason: message_stop is the end.
    for cut, written in ((13, ANSWER[:1]), (len(ANTHROPIC_STREAM) - 3, ANSWER)):
        http.next_response = FakeResp(lines=ANTHROPIC_STREAM[:cut])
        tokens, error = _read(_anthropic().stream_generate("Q?"))
        assert tokens == written
        assert isinstance(error, ProviderUnavailableError) and error.message == f"Anthropic {CUT_OFF}."


# Gemini's documented stream: one GenerateContentResponse per event, the last with a finishReason.
GEMINI_STREAM = [
    b'data: {"candidates":[{"content":{"parts":[{"text":"Recycling goes out"}],"role":"model"},"index":0}]}', b"",
    b'data: {"candidates":[{"content":{"parts":[{"text":" on Thursday night."}],"role":"model"},"index":0}]}', b"",
    b'data: {"candidates":[{"content":{"parts":[{"text":""}],"role":"model"},"finishReason":"STOP","index":0}],'
    b'"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":8,"totalTokenCount":17}}', b"",
]


def test_a_gemini_stream_ends_with_a_finish_reason(http):
    http.next_response = FakeResp(lines=GEMINI_STREAM)
    assert _read(_gemini().stream_generate("Q?")) == (ANSWER, None)
    http.next_response = FakeResp(lines=GEMINI_STREAM[:4])
    tokens, error = _read(_gemini().stream_generate("Q?"))
    assert tokens == ANSWER
    assert isinstance(error, ProviderUnavailableError) and error.message == f"Google Gemini {CUT_OFF}."


class _HalfBody(FakeResp):
    """A 200 whose body stops partway, read the way ``requests`` reads it."""

    def json(self):
        return json.loads(self.text)


def test_a_whole_answer_cut_off_on_the_way_is_an_error_too(http):
    """Not streamed: a body cut short is not JSON, and a connection that breaks
    while it is read is a failure; neither is ever taken for an answer."""
    half = '{"choices":[{"index":0,"message":{"role":"assistant","content":"Recycling goes out on Thurs'
    http.next_response = _HalfBody(text=half)
    assert _openai().generate("Q?").startswith("[Error communicating with OpenAI:")
    http.next_response = _HalfBody(text=half)
    with pytest.raises(ProviderError, match="not JSON"):
        _anthropic().complete("Q?")
    http.next_exc = _real_requests.exceptions.ChunkedEncodingError("Connection broken: IncompleteRead(57 bytes read)")
    with pytest.raises(ProviderUnavailableError, match="cannot be reached right now"):
        _gemini().complete("Q?")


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
    system, user = messages("Q?", ["alpha", "beta"])
    assert payload["system"] == system
    assert payload["messages"] == [{"role": "user", "content": user}]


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
        b'data: {"type":"message_stop"}',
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


def test_a_safety_stop_partway_is_no_answer(http):
    """Anthropic: a refusal can come mid-stream, and partial output is to be discarded."""
    http.next_response = FakeResp(lines=[
        b'data: {"type":"message_start","message":{"content":[],"stop_reason":null}}',
        b'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Step one is"}}',
        b'data: {"type":"content_block_stop","index":0}',
        b'data: {"type":"message_delta","delta":{"stop_reason":"refusal","stop_sequence":null}}',
        b'data: {"type":"message_stop"}',
    ])
    tokens: List[str] = []
    with pytest.raises(NoAnswerError, match="Anthropic declined to answer this question"):
        for token in _anthropic().stream_generate("Q?"):
            tokens.append(token)
    assert tokens == ["Step one is"]  # already shown; the caller puts the reason in its place

    refused = {
        "type": "message", "role": "assistant", "model": "claude-sonnet-5-5",
        "content": [{"type": "text", "text": "Step one is"}], "stop_reason": "refusal",
        "stop_details": {"type": "refusal", "category": "cyber", "explanation": "This request was declined."},
    }
    http.next_response = FakeResp(json_data=refused)
    assert _anthropic().generate("Q?") == "Anthropic declined to answer this question."
    http.next_response = FakeResp(json_data=refused)
    with pytest.raises(NoAnswerError):
        _anthropic().complete("Q?")

    # OpenAI's content filter leaves words out of an answer the same way.
    http.next_response = FakeResp(json_data={"choices": [{"message": {"content": "Step one"}, "finish_reason": "content_filter"}]})
    assert _openai().generate("Q?") == "OpenAI declined to answer this question."


def test_anthropic_reads_an_answer_from_the_fallback_model(http):
    # The documented response when the requested model declines and the fallback answers.
    http.next_response = FakeResp(json_data={
        "type": "message", "role": "assistant", "model": "claude-opus-4-8",
        "content": [
            {"type": "fallback", "from": {"model": "claude-sonnet-5-5"}, "to": {"model": "claude-opus-4-8"},
             "trigger": {"type": "refusal", "category": "cyber"}},
            {"type": "text", "text": "Hi! How can I help you today?"},
        ],
        "stop_reason": "end_turn", "stop_details": None,
    })
    assert _anthropic().generate("Q?") == "Hi! How can I help you today?"


def test_anthropic_a_full_context_window_is_running_out_of_room(http):
    http.next_response = FakeResp(json_data={"content": [], "stop_reason": "model_context_window_exceeded"})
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
    http.next_response = FakeResp(lines=[b'data: {"candidates":[{"content":{"parts":[{"text":"ok"}]},"finishReason":"STOP"}]}'])
    list(p.stream_generate("Q?"))
    http.next_response = FakeResp(json_data={"models": []})
    p.list_models()

    chat, stream, models = http.calls
    assert chat["url"].endswith("/models/gemini-4-hydrogen:generateContent")
    # Streaming uses a different path, and asks for server-sent events.
    assert stream["url"].endswith("/models/gemini-4-hydrogen:streamGenerateContent?alt=sse")
    assert models["url"].endswith("/models?pageSize=1000")  # one page of 50 would leave models off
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

    # The asker learns what failed, and the admin where.
    assert answer == "[Error communicating with Google Gemini: Google Gemini cannot be reached right now.]"
    assert str(info.value) == "Google Gemini cannot be reached right now."
    assert "with url: /v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse" in info.value.for_admin
    assert "generate failed" in caplog.text
    # The asker sees ``str(exc)``; a traceback in a log also shows what it was raised from.
    shown = "".join(traceback.format_exception(info.type, info.value, info.tb))
    for text in (answer, str(info.value), info.value.for_admin, shown, caplog.text):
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

    assert "is not set up right on this server" in answer and "Invalid leading whitespace" in status.message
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
    system, user = messages("Q?", ["ctx"])
    assert payload["contents"] == [{"role": "user", "parts": [{"text": user}]}]
    # Thinking is paid for out of the limit, and Google advises leaving the temperature alone.
    assert payload["generationConfig"] == {"maxOutputTokens": 8192}
    assert payload["systemInstruction"] == {"parts": [{"text": system}]}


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
        b'data: {"candidates":[{"content":{"parts":[{"text":"lo"}]},"finishReason":"STOP"}]}',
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


# --------------------------------------------------------------------------- #
# Notes: what was sent and how it ended, for a person who asks to see it
# --------------------------------------------------------------------------- #

PASSAGES = ["Recycling goes out on Thursdays.", "The bins are blue."]


def _data(**event: Any) -> bytes:
    return f"data: {json.dumps(event)}".encode()


# 25 tokens read and 15 written, 9 of those while thinking, the way each API counts them.
OPENAI_USAGE = {"prompt_tokens": 25, "completion_tokens": 15, "completion_tokens_details": {"reasoning_tokens": 9}}
ANTHROPIC_USAGE = {"output_tokens": 15, "output_tokens_details": {"thinking_tokens": 9}}
ANTHROPIC_READ = {"input_tokens": 3, "cache_read_input_tokens": 20, "cache_creation_input_tokens": 2}
GEMINI_USAGE = {"promptTokenCount": 25, "candidatesTokenCount": 6, "thoughtsTokenCount": 9, "totalTokenCount": 40}


def _openai_style(*last_events: bytes) -> Tuple[Dict[str, Any], List[bytes]]:
    whole = {
        "model": "the-one-that-wrote", "usage": OPENAI_USAGE,
        "choices": [{"message": {"role": "assistant", "content": "".join(ANSWER)}, "finish_reason": "stop"}],
    }
    words = [_data(model="the-one-that-wrote", choices=[{"index": 0, "delta": {"content": text}}]) for text in ANSWER]
    return whole, [*words, *last_events, b"data: [DONE]"]


_STOP = {"index": 0, "delta": {}, "finish_reason": "stop"}
OPENAI_NOTED = _openai_style(_data(choices=[_STOP]), _data(choices=[], usage=OPENAI_USAGE))
GROQ_NOTED = _openai_style(_data(choices=[_STOP], x_groq={"id": "req_1", "usage": OPENAI_USAGE}))
ANTHROPIC_NOTED = (
    {"model": "the-one-that-wrote", "content": [{"type": "text", "text": "".join(ANSWER)}], "stop_reason": "end_turn",
     "usage": {**ANTHROPIC_READ, **ANTHROPIC_USAGE}},
    [
        _data(type="message_start", message={"model": "the-one-that-wrote", "content": [], "stop_reason": None,
                                             "usage": {**ANTHROPIC_READ, "output_tokens": 1}}),
        *(_data(type="content_block_delta", index=0, delta={"type": "text_delta", "text": text}) for text in ANSWER),
        _data(type="message_delta", delta={"stop_reason": "end_turn"}, usage=ANTHROPIC_USAGE), _data(type="message_stop"),
    ],
)
GEMINI_NOTED = (
    {"modelVersion": "the-one-that-wrote", "usageMetadata": GEMINI_USAGE,
     "candidates": [{"content": {"parts": [{"text": "".join(ANSWER)}]}, "finishReason": "STOP"}]},
    [
        *(_data(candidates=[{"content": {"parts": [{"text": text}]}}], modelVersion="the-one-that-wrote") for text in ANSWER),
        _data(candidates=[{"content": {"parts": []}, "finishReason": "STOP"}], usageMetadata=GEMINI_USAGE),
    ],
)


def _as_sent(body: Dict[str, Any]) -> List[Tuple[str, str]]:
    """The messages in the body of a request, by each API's own definition."""
    if "contents" in body:
        turns = [("system", body["systemInstruction"]["parts"]), *((t["role"], t["parts"]) for t in body["contents"])]
        return [(role, "".join(part["text"] for part in parts)) for role, parts in turns]
    top_level = [("system", body["system"])] if "system" in body else []
    return top_level + [(m["role"], m["content"]) for m in body["messages"]]


@pytest.mark.parametrize("make, replies, why", [
    (_openai, OPENAI_NOTED, "stop"), (_groq, GROQ_NOTED, "stop"), (_openrouter, OPENAI_NOTED, "stop"),
    (_anthropic, ANTHROPIC_NOTED, "end_turn"), (_gemini, GEMINI_NOTED, "STOP"),
], ids=["openai", "groq", "openrouter", "anthropic", "gemini"])
def test_a_note_holds_what_went_out_and_what_came_back_about_it(http, make, replies, why):
    whole, stream = replies
    for streamed in (False, True):
        http.next_response = FakeResp(lines=stream) if streamed else FakeResp(json_data=whole)
        note = ChatNote()
        if streamed:
            # An empty piece comes first: the request was taken, the words are still to come.
            assert _read(make().stream_generate("When does it go out?", PASSAGES, note=note)) == (["", *ANSWER], None)
        else:
            assert make().generate("When does it go out?", PASSAGES, note=note) == "".join(ANSWER)

        body = http.calls[-1]["json"]
        assert [(m["role"], m["content"]) for m in note.messages] == _as_sent(body)
        assert [m["role"] for m in note.messages] == ["system", "user"]
        assert all(passage in note.messages[1]["content"] for passage in PASSAGES)
        apart = {"model", "messages", "system", "contents", "systemInstruction"}
        assert note.settings == {name: value for name, value in body.items() if name not in apart}
        assert (note.model, note.stop_reason, note.error) == ("the-one-that-wrote", why, None)
        assert note.tokens == {"prompt": 25, "answer": 15, "thinking": 9}


@pytest.mark.parametrize("make", [_openai, _groq, _openrouter, _anthropic, _gemini])
def test_a_note_changes_nothing_that_is_sent_except_to_have_openais_stream_counted(http, make):
    http.next_response = FakeResp(json_data={}, lines=[])
    for call in ("generate", "stream_generate"):
        for note in ({}, {"note": ChatNote()}):
            reply = getattr(make(), call)("Q?", PASSAGES, **note)
            if call == "stream_generate":
                assert _read(reply)[0] == ([""] if note else [])
    whole, whole_noted, stream, stream_noted = ({k: v for k, v in sent.items() if k != "timeout"} for sent in http.calls)
    assert whole_noted == whole
    counted = {"stream_options": {"include_usage": True}} if make is _openai else {}
    assert stream_noted == {**stream, "json": {**stream["json"], **counted}}
    assert "stream_options" not in stream["json"]


def test_a_server_that_cannot_count_still_answers_and_the_note_says_what_it_took(http):
    http.scripted = [
        _refusal('{"error":{"message":"Unsupported parameter: \'stream_options\'.","param":"stream_options"}}'),
        FakeResp(lines=OPENAI_STREAM),
    ]
    note = ChatNote()
    assert _read(_openai().stream_generate("Q?", note=note)) == (["", *ANSWER], None)
    refused, taken = (call["json"] for call in http.calls)
    assert "stream_options" in refused and "stream_options" not in taken
    assert note.settings == {name: value for name, value in taken.items() if name not in {"model", "messages"}}
    assert (note.stop_reason, note.tokens) == ("stop", {})


def test_a_note_keeps_why_there_is_no_answer(http):
    for why, declined in (("content_filter", True), ("length", False)):
        http.next_response = FakeResp(json_data={"choices": [{"message": {"content": ""}, "finish_reason": why}]})
        note = ChatNote()
        shown = _openai().generate("Q?", note=note)
        assert isinstance(note.error, NoAnswerError) and note.error.message == shown
        assert (note.error.declined, note.stop_reason) == (declined, why)

    http.next_exc = _fails_like_requests
    note = ChatNote()
    shown = _openai().generate("Q?", note=note)
    assert isinstance(note.error, ProviderUnavailableError) and note.error.message in shown
    assert note.messages == [{"role": "user", "content": "Q?"}]  # it was sent, or tried to be

    note = ChatNote()
    _openai(key=None).generate("Q?", note=note)
    assert isinstance(note.error, ProviderAuthError) and note.messages == []  # nothing was


@pytest.mark.parametrize("make, key", [
    (_openai, "sk-test"), (_groq, "gsk-test"), (_openrouter, "or-test"), (_anthropic, "sk-ant-test"), (_gemini, "goog-test"),
])
def test_a_note_never_holds_the_key_even_when_the_server_repeats_it(http, make, key):
    says = f"as {key} said"
    echo = {
        "model": says, "modelVersion": says, "stop_reason": says, "content": [{"type": "text", "text": "Hi"}],
        "choices": [{"message": {"content": "Hi"}, "finish_reason": says}],
        "candidates": [{"content": {"parts": [{"text": "Hi"}]}, "finishReason": says}],
    }
    for reply in (FakeResp(json_data=echo), _refusal(f"bad key {key}", 401), _refusal(f"bad key {key}", 500)):
        http.next_response = reply
        note = ChatNote()
        make().generate("Q?", PASSAGES, note=note)
        assert note.messages and key not in repr(note)
        assert (online_base.KEY_PLACEHOLDER in repr(note.model)) is (reply.status_code == 200)


def test_a_note_names_the_model_that_took_over_partway(http):
    http.next_response = FakeResp(lines=[
        _data(type="message_start", message={"model": "claude-sonnet-5-5", "content": [], "stop_reason": None}),
        _data(type="content_block_start", index=0, content_block={
            "type": "fallback", "from": {"model": "claude-sonnet-5-5"}, "to": {"model": "claude-opus-4-8"},
        }),
        _data(type="content_block_delta", index=1, delta={"type": "text_delta", "text": "Hi"}),
        _data(type="message_delta", delta={"stop_reason": "end_turn"}), _data(type="message_stop"),
    ])
    note = ChatNote()
    assert _read(_anthropic().stream_generate("Q?", note=note)) == (["", "Hi"], None)
    assert note.model == "claude-opus-4-8"


# --------------------------------------------------------------------------- #
# What whoever asked is told, and what the admin is
# --------------------------------------------------------------------------- #

GATEWAY = "http://gateway.team.internal:8622/v1"


def _gateway(key="sk-test") -> OpenAIProvider:
    return OpenAIProvider(ChatModelConfig(provider="openai", model="gpt-test", base_url=GATEWAY), api_key=key)


def _told(provider, http, **answer) -> Dict[str, str]:
    """What becomes of the same failure in an answer, in a streamed one, and where the admin tests the connection."""
    def fail() -> None:
        for name, value in answer.items():
            setattr(http, name, value)

    fail()
    whole = provider.generate("Q?")
    fail()
    with pytest.raises(ProviderError) as info:
        list(provider.stream_generate("Q?"))
    fail()
    return {"whole": whole, "streamed": str(info.value), "admin": provider.validate_connection().message}


@pytest.mark.parametrize("failure, said", [
    (_real_requests.exceptions.ConnectionError(
        "HTTPConnectionPool(host='gateway.team.internal', port=8622): Max retries exceeded with url: /v1/chat/completions"),
     "OpenAI cannot be reached right now."),
    (_real_requests.exceptions.ReadTimeout("HTTPConnectionPool(host='gateway.team.internal', port=8622): Read timed out."),
     "OpenAI took too long to answer."),
])
def test_only_the_admin_is_told_where_a_chat_model_is_looked_for(http, caplog, failure, said):
    caplog.set_level(logging.DEBUG)
    told = _told(_gateway(), http, next_exc=failure)
    assert told["whole"] == f"[Error communicating with OpenAI: {said}]" and told["streamed"] == said
    assert "gateway.team.internal" in told["admin"] and "8622" in told["admin"]
    assert "gateway" not in caplog.text


@pytest.mark.parametrize("status, body, said", [
    (400, '{"error":{"message":"No route to http://gateway.team.internal:8622/v1/models from 10.1.2.3:55000"}}',
     "OpenAI request failed (HTTP 400): No route to [address] from [address]"),
    (429, '{"error":{"message":"gateway.team.internal is busy. Try again in 3 seconds."}}',
     "OpenAI refused the request (HTTP 429): [address] is busy. Try again in 3 seconds."),
    (400, "<html>nginx at gateway.team.internal</html>", "OpenAI request failed (HTTP 400)."),
])
def test_a_gateway_that_names_itself_is_not_quoted(http, status, body, said):
    told = _told(_gateway(), http, next_response=_refusal(body, status_code=status))
    assert told["streamed"] == said and told["whole"] == f"[Error communicating with OpenAI: {said}]"
    assert "gateway.team.internal" in told["admin"]


def test_a_stream_that_breaks_off_does_not_say_where_it_came_from(http):
    class Breaks(FakeResp):
        def iter_lines(self, *a, **k):
            yield b'data: {"choices":[{"delta":{"content":"Half"}}]}'
            raise _real_requests.exceptions.ConnectionError("HTTPConnectionPool(host='gateway.team.internal', port=8622): Read timed out.")

    http.next_response = Breaks()
    with pytest.raises(ProviderUnavailableError) as info:
        list(_gateway().stream_generate("Q?"))
    assert str(info.value) == "OpenAI stopped sending partway through the answer."
    assert "gateway.team.internal" in info.value.for_admin


@pytest.mark.parametrize("words, told", [
    ("Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Used 7431, Requested 1210. "
     "Please try again in 4.8s.",
     "Rate limit reached for model `openai/gpt-oss-120b` on tokens per minute (TPM). Please try again in 4.8s."),
    ("This request would exceed your organization's rate limit of 50,000 input tokens per minute. Try again later.", "Try again later."),
    ("You exceeded your current quota. * Quota exceeded for metric: free_tier_requests, limit: 20, model: gemini-4-hydrogen. "
     "Please retry in 36.2s.",
     "You exceeded your current quota. * Quota exceeded for metric: free_tier_requests, model: gemini-4-hydrogen. "
     "Please retry in 36.2s."),
    ("This request requires more credits, or fewer max_tokens. You requested up to 4096 tokens, but can only afford 1234.",
     "This request requires more credits, or fewer max_tokens."),
    ("Your credit balance is $3.20 of $50.", "The limit of the account that this server uses is reached."),
    ("Daily limit reached. Try again in 7h12m30.5s.", "Daily limit reached. Try again in 7h12m30.5s."),
])
def test_how_much_an_account_may_use_is_not_told(http, words, told):
    http.next_response = _refusal(_limit_body(words), status_code=429)
    with pytest.raises(ProviderUnavailableError) as info:
        list(_groq().stream_generate("Q?"))
    assert info.value.message == f"Groq refused the request (HTTP 429): {told}"
    if told != words:
        assert words in info.value.for_admin


def test_the_numbers_of_a_limit_are_in_the_log(http, caplog):
    """For whoever runs the server. Only they: the rest of an error can repeat the question."""
    http.next_response = _refusal(_limit_body(_GROQ_LIMIT + " You asked: how many jars of quince?"), status_code=429)
    _groq().generate("Q?")
    assert "Groq refused a request over a limit of the server's account: Limit 10, Used 10, Requested 1" in caplog.text
    assert "quince" not in caplog.text


def test_numbers_that_are_about_the_question_stay(http):
    words = "This model's maximum context length is 8192 tokens, and the messages have 9000."
    http.next_response = _refusal(_limit_body(words), status_code=400)
    with pytest.raises(ProviderError, match="8192 tokens, and the messages have 9000"):
        list(_groq().stream_generate("Q?"))


@pytest.mark.parametrize("make", [_openai, _groq, _openrouter, _anthropic, _gemini])
def test_what_a_provider_says_of_its_requests_is_what_it_sends(make):
    """``SENDS_TEMPERATURE`` and ``MIN_OUTPUT_TOKENS`` are what Build goes by to offer a setting, and an exported file to send it."""
    provider = make()

    def numbers(max_tokens: int, temperature: float) -> List[float]:
        def within(value: Any) -> List[float]:
            if isinstance(value, dict):
                return [number for one in value.values() for number in within(one)]
            return [value] if isinstance(value, (int, float)) and not isinstance(value, bool) else []

        return within(provider._build_chat_payload("Rules.", "Q?", max_tokens, temperature, stream=False))

    least = type(provider).MIN_OUTPUT_TOKENS
    assert (0.123 in numbers(64, 0.123)) is type(provider).SENDS_TEMPERATURE
    assert least in numbers(1, 0.123) and least in numbers(least - 1, 0.123) and least + 1 in numbers(least + 1, 0.123)
    assert 1 not in numbers(1, 0.123)


def test_every_online_provider_is_among_those_that_are_held_to_what_they_say():
    online = {c.name for c in list_provider_capabilities() if c.requires_api_key}
    assert online == {make().name for make in (_openai, _groq, _openrouter, _anthropic, _gemini)}
