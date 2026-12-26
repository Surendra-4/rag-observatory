"""
OpenAI-compatible chat providers: OpenAI, Groq, OpenRouter.

These three services all speak the same wire format (``/chat/completions``,
``/models``, SSE ``data:`` deltas), so they share one implementation and only
differ in base URL, label, curated catalog, and a few request settings. Auth is
``Authorization: Bearer <key>`` everywhere.

The settings are where models differ. OpenAI's current models reason before
they answer: they call the output limit ``max_completion_tokens``, count their
reasoning against it, and refuse a temperature. The open-weights models behind
Groq and OpenRouter mostly take the older settings. Each provider starts with
what its current models expect, and a model that refuses a setting, or the
limit's name, or that much room, gets the request again changed to suit it.

OpenRouter additionally accepts (but does not require) ``HTTP-Referer`` and
``X-Title`` headers for attribution — we send a polite ``X-Title`` so usage
reports identify the caller.
"""

from __future__ import annotations

from typing import Any, Dict, List, Mapping, Optional

from src.providers.base import (
    ModelKind,
    ProviderCapabilities,
    ProviderLocation,
    ProviderModel,
)
from src.providers.online_base import STREAM_DONE, HTTPChatProvider, Refusable, dig
from src.providers.registry import register_provider

# Ids on a provider's model list that are not for chat: speech, images,
# embeddings, moderation and the like.
_NOT_CHAT = (
    "embed", "whisper", "tts", "speech", "transcribe", "audio", "realtime", "dall-e", "image", "sora",
    "moderation", "guard", "orpheus", "rerank",
)


def _leaves_nothing_open(form: Any) -> bool:
    """Whether a JSON schema is one that a model can be held to strictly: every object in it names all its fields, needs
    all of them and allows no other."""
    if isinstance(form, list):
        return all(_leaves_nothing_open(part) for part in form)
    if not isinstance(form, Mapping):
        return True
    if form.get("type") == "object" and (
        form.get("additionalProperties") is not False or set(form.get("properties", ())) != set(form.get("required", ()))
    ):
        return False
    return all(_leaves_nothing_open(part) for part in form.values())


# How many or how much there may be. Groq does not say whether it takes these (its page on structured outputs, read on
# 2026-12-25), and an API that takes none refuses the whole request. The desk looks at them itself.
_BOUNDS = {"minItems", "maxItems", "minimum", "maximum"}


def _without_bounds(form: Any) -> Any:
    if isinstance(form, list):
        return [_without_bounds(part) for part in form]
    if not isinstance(form, Mapping):
        return form
    return {
        name: {field: _without_bounds(part) for field, part in said.items()} if name == "properties" else _without_bounds(said)
        for name, said in form.items() if name not in _BOUNDS
    }


# --------------------------------------------------------------------------- #
# Shared OpenAI-compatible implementation
# --------------------------------------------------------------------------- #


class OpenAICompatibleProvider(HTTPChatProvider):
    """Speaks the OpenAI chat-completions wire format."""

    #: What the provider's current models call the output limit.
    LIMIT_NAME: str = "max_tokens"
    #: Both names the API takes for it; a model may refuse either.
    LIMIT_NAMES = ("max_completion_tokens", "max_tokens")
    #: Whether a request starts out with a temperature.
    SENDS_TEMPERATURE: bool = True
    #: How hard a reasoning model should think, where the provider's current
    #: models all reason. Low is enough to answer from a handful of passages.
    REASONING_EFFORT: Optional[str] = None

    def _auth_headers(self) -> Dict[str, str]:
        return {
            "Authorization": f"Bearer {self._require_api_key()}",
            "Content-Type": "application/json",
        }

    def _chat_url(self, stream: bool = False) -> str:
        return f"{self.base_url}/chat/completions"

    def _models_url(self) -> str:
        return f"{self.base_url}/models"

    def _build_chat_payload(self, system, user, max_tokens, temperature, stream):
        messages = [{"role": "user", "content": user}]
        if system:
            messages.insert(0, {"role": "system", "content": system})
        payload: Dict[str, Any] = {
            "model": self.config.model,
            "messages": messages,
            self.LIMIT_NAME: max(max_tokens, self.MIN_OUTPUT_TOKENS),
            "stream": stream,
        }
        if self.SENDS_TEMPERATURE:
            payload["temperature"] = temperature
        if self.REASONING_EFFORT:
            payload["reasoning_effort"] = self.REASONING_EFFORT
        return payload

    def _messages_in(self, request: Dict[str, Any]) -> List[Dict[str, str]]:
        return request["messages"]

    def _hold_to(self, payload: Dict[str, Any], form: Mapping[str, Any]) -> None:
        schema = {"name": "reply", "strict": _leaves_nothing_open(form), "schema": _without_bounds(form)}
        payload["response_format"] = {"type": "json_schema", "json_schema": schema}

    def _refusable(self) -> Dict[str, Refusable]:
        return {
            "response_format": (
                ("response_format", "response format", "json_schema"), lambda payload: payload.pop("response_format", None),
            ),
            "temperature": (("temperature",), lambda payload: payload.pop("temperature", None)),
            "stream_options": (("stream_options", "include_usage"), lambda payload: payload.pop("stream_options", None)),
            "reasoning_effort": (("reasoning_effort", "reasoning effort"), lambda payload: payload.pop("reasoning_effort", None)),
        }

    def _finish_reason(self, data: Dict[str, Any]) -> Optional[str]:
        try:
            return data["choices"][0].get("finish_reason")
        except (KeyError, IndexError, TypeError, AttributeError):
            return None

    def _answered_by(self, data: Any) -> Any:
        return dig(data, "model")

    def _token_counts(self, data: Any) -> Dict[str, Any]:
        # Groq puts a stream's counts in a field of its own.
        usage = dig(data, "usage") or dig(data, "x_groq", "usage")
        return {
            "prompt": dig(usage, "prompt_tokens"),
            "answer": dig(usage, "completion_tokens"),
            "thinking": dig(usage, "completion_tokens_details", "reasoning_tokens"),
        }

    def _stream_ends(self, event: Any) -> bool:
        # The last chunk says why the model stopped and the stream closes with
        # [DONE]; a simple compatible server sends only the [DONE]. Either is
        # an end: after the finish_reason only the usage chunk can follow.
        return event == STREAM_DONE or super()._stream_ends(event)

    def _extract_nonstream_text(self, data: Dict[str, Any]) -> str:
        try:
            return data["choices"][0]["message"]["content"] or ""
        except (KeyError, IndexError, TypeError):
            return ""

    def _extract_stream_delta(self, event: Dict[str, Any]) -> str:
        try:
            return event["choices"][0]["delta"].get("content", "") or ""
        except (KeyError, IndexError, TypeError):
            return ""

    def _parse_models(self, data: Dict[str, Any]) -> List[ProviderModel]:
        items = data.get("data", []) if isinstance(data, dict) else []
        out: List[ProviderModel] = []
        for entry in items:
            mid = entry.get("id") if isinstance(entry, dict) else None
            if not mid or any(word in mid.lower() for word in _NOT_CHAT):
                continue
            # OpenRouter says which of its endpoints serve each model; its
            # ":batch" models are served only through its batch API.
            endpoints = entry.get("endpoints")
            if isinstance(endpoints, list) and not any(str(e).endswith("/chat/completions") for e in endpoints):
                continue
            out.append(ProviderModel(
                id=mid, kind=ModelKind.CHAT,
                label=entry.get("name"),  # OpenRouter names its models; the others give only ids
                context_window=entry.get("context_length") or entry.get("context_window"),
            ))
        return out


# --------------------------------------------------------------------------- #
# OpenAI
# --------------------------------------------------------------------------- #


OPENAI_CAPABILITIES = ProviderCapabilities(
    name="openai", label="OpenAI", location=ProviderLocation.ONLINE,
    requires_api_key=True, supports_install=False, base_url_configurable=True,
    default_base_url="https://api.openai.com/v1",
    docs_url="https://platform.openai.com/docs",
    notes="Standard OpenAI chat-completions API. Bring your own key.",
)

# Checked against OpenAI's model list in December 2026.
_OPENAI_STATIC: List[ProviderModel] = [
    ProviderModel(id="gpt-6.2-sol", label="GPT-6.2 Sol", context_window=1_050_000,
                  supports_tools=True, multilingual=True,
                  description="OpenAI's go-to model for everyday work."),
    ProviderModel(id="gpt-6.3-astra", label="GPT-6.3 Astra", context_window=1_050_000,
                  supports_tools=True, multilingual=True,
                  description="Flagship for complex reasoning, at a higher price."),
    ProviderModel(id="gpt-6.1-terra", label="GPT-6.1 Terra", context_window=1_050_000,
                  supports_tools=True, multilingual=True,
                  description="Capable and cheaper than Sol."),
    ProviderModel(id="gpt-6-luna", label="GPT-6 Luna", context_window=1_050_000,
                  supports_tools=True, multilingual=True,
                  description="Most efficient, for high volume."),
]


class OpenAIProvider(OpenAICompatibleProvider):
    capabilities = OPENAI_CAPABILITIES
    DEFAULT_BASE_URL = "https://api.openai.com/v1"
    STATIC_MODELS = _OPENAI_STATIC
    # Every current OpenAI model reasons, so: the new limit name, room for the
    # reasoning, low effort, and no temperature.
    LIMIT_NAME = "max_completion_tokens"
    SENDS_TEMPERATURE = False
    REASONING_EFFORT = "low"
    MIN_OUTPUT_TOKENS = 8000
    # Groq and OpenRouter count without being asked.
    COUNT_TOKENS = {"stream_options": {"include_usage": True}}


register_provider(OPENAI_CAPABILITIES, OpenAIProvider)


# --------------------------------------------------------------------------- #
# Groq
# --------------------------------------------------------------------------- #


GROQ_CAPABILITIES = ProviderCapabilities(
    name="groq", label="Groq", location=ProviderLocation.ONLINE,
    requires_api_key=True, supports_install=False, base_url_configurable=True,
    default_base_url="https://api.groq.com/openai/v1",
    docs_url="https://console.groq.com/docs",
    notes="Ultra-low-latency inference for popular open-weights models.",
)

# Groq's production models, checked in December 2026. Its two Llama models
# were shut down on 16 August 2026 for free and developer accounts, so they
# are not offered; an enterprise key that still has them sees them listed live.
_GROQ_STATIC: List[ProviderModel] = [
    ProviderModel(id="openai/gpt-oss-120b", label="GPT-OSS 120B",
                  context_window=131_072, multilingual=True,
                  description="OpenAI's large open-weights model; reasons before answering."),
    ProviderModel(id="openai/gpt-oss-20b", label="GPT-OSS 20B",
                  context_window=131_072, multilingual=True,
                  description="Smaller, faster open-weights reasoning model."),
]


class GroqProvider(OpenAICompatibleProvider):
    capabilities = GROQ_CAPABILITIES
    DEFAULT_BASE_URL = "https://api.groq.com/openai/v1"
    STATIC_MODELS = _GROQ_STATIC
    LIMIT_NAME = "max_completion_tokens"


register_provider(GROQ_CAPABILITIES, GroqProvider)


# --------------------------------------------------------------------------- #
# OpenRouter — same wire format, plus polite attribution headers
# --------------------------------------------------------------------------- #


OPENROUTER_CAPABILITIES = ProviderCapabilities(
    name="openrouter", label="OpenRouter", location=ProviderLocation.ONLINE,
    requires_api_key=True, supports_install=False, base_url_configurable=True,
    default_base_url="https://openrouter.ai/api/v1",
    docs_url="https://openrouter.ai/docs",
    notes="Single key, many providers. Optional attribution headers are sent.",
)

# Checked against OpenRouter's public model list in December 2026.
_OPENROUTER_STATIC: List[ProviderModel] = [
    ProviderModel(id="openai/gpt-6.2-sol", label="OpenAI · GPT-6.2 Sol",
                  context_window=1_050_000, supports_tools=True, multilingual=True),
    ProviderModel(id="anthropic/claude-sonnet-5.5", label="Anthropic · Claude Sonnet 5.5",
                  context_window=1_000_000, supports_tools=True, multilingual=True),
    ProviderModel(id="google/gemini-4-hydrogen", label="Google · Gemini 4 Hydrogen",
                  context_window=1_048_576, supports_tools=True, multilingual=True),
    ProviderModel(id="meta-llama/llama-3.3-70b-instruct",
                  label="Meta · Llama 3.3 70B Instruct",
                  context_window=131_072, multilingual=True),
]


class OpenRouterProvider(OpenAICompatibleProvider):
    capabilities = OPENROUTER_CAPABILITIES
    DEFAULT_BASE_URL = "https://openrouter.ai/api/v1"
    STATIC_MODELS = _OPENROUTER_STATIC

    def _auth_headers(self) -> Dict[str, str]:
        headers = super()._auth_headers()
        headers["X-Title"] = "The RAG Observatory"
        return headers

    def _models_url(self) -> str:
        # One page holds 500 models unless asked for more, and the list is close to that.
        return f"{self.base_url}/models?limit=1000"


register_provider(OPENROUTER_CAPABILITIES, OpenRouterProvider)
