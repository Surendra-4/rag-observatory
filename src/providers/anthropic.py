"""
Anthropic Claude provider.

Wire shape differs from OpenAI in three ways the base needs to know about:

* auth header is ``x-api-key`` (not ``Authorization: Bearer``) plus a required
  ``anthropic-version``
* ``system`` is a top-level field, not a message with role=system
* SSE events are typed (``content_block_delta`` carries text deltas)

Current Claude models think before they answer, and that thinking is paid for
out of ``max_tokens``; they also refuse a ``temperature``. So a request asks for
plenty of room, sets no temperature, and asks for low effort, which is enough to
answer from a handful of passages and keeps the wait short. It says nothing of
``thinking``: the newest (Claude Opus 5.6 and Sonnet 5.6) refuse to have it
turned off and think without being asked to, and not every older one takes the
setting that asks for it. A reply can begin with that thinking, so text is read
by the type of its block.

A request a safety classifier declines is retried by Anthropic on the model it
recommends (``fallbacks``), so a false alarm does not leave a question
unanswered; a model with no fallback (Claude Haiku 5.5, and models without the
classifiers) takes the setting and answers alone. Older models that refuse
either setting get the request again without it, and one that allows less room
says how much, and gets that.

Everything else (model listing, error mapping, generate parity) reuses the
:class:`HTTPChatProvider` plumbing.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from src.providers.base import (
    ModelKind,
    ProviderCapabilities,
    ProviderLocation,
    ProviderModel,
)
from src.providers.online_base import HTTPChatProvider, Refusable, dig
from src.providers.registry import register_provider

ANTHROPIC_API_VERSION = "2023-06-01"
# Needed for ``fallbacks: "default"``, and sent only with it.
FALLBACK_BETA = "server-side-fallback-2026-07-01"

ANTHROPIC_CAPABILITIES = ProviderCapabilities(
    name="anthropic", label="Anthropic", location=ProviderLocation.ONLINE,
    requires_api_key=True, supports_install=False, base_url_configurable=True,
    default_base_url="https://api.anthropic.com/v1",
    docs_url="https://docs.anthropic.com",
    notes="Anthropic Messages API. system prompt is sent as a top-level field.",
)

# Checked against Anthropic's model list on 26 December 2026. The first is the one used
# where RAG_LLM__PROVIDER names Anthropic and RAG_LLM__MODEL names no model.
_STATIC: List[ProviderModel] = [
    ProviderModel(id="claude-sonnet-5-6", label="Claude Sonnet 5.6",
                  context_window=1_000_000, supports_tools=True, multilingual=True,
                  description="The best combination of speed and intelligence."),
    ProviderModel(id="claude-opus-5-6", label="Claude Opus 5.6",
                  context_window=1_000_000, supports_tools=True, multilingual=True,
                  description="Anthropic's choice for most work, at a higher price than Claude Sonnet 5.6."),
    ProviderModel(id="claude-opus-5-5", label="Claude Opus 5.5",
                  context_window=1_000_000, supports_tools=True, multilingual=True,
                  description="The Opus before Claude Opus 5.6."),
    ProviderModel(id="claude-sonnet-5-5", label="Claude Sonnet 5.5",
                  context_window=1_000_000, supports_tools=True, multilingual=True,
                  description="The Sonnet before Claude Sonnet 5.6."),
    ProviderModel(id="claude-haiku-5-5", label="Claude Haiku 5.5",
                  context_window=1_000_000, supports_tools=True, multilingual=True,
                  description="Fastest and lowest cost."),
    ProviderModel(id="claude-fable-5-2", label="Claude Fable 5.2",
                  context_window=1_000_000, supports_tools=True, multilingual=True,
                  description="Most capable, at a higher price."),
]


class AnthropicProvider(HTTPChatProvider):
    capabilities = ANTHROPIC_CAPABILITIES
    DEFAULT_BASE_URL = "https://api.anthropic.com/v1"
    STATIC_MODELS = _STATIC
    SENDS_TEMPERATURE = False
    MIN_OUTPUT_TOKENS = 16_000  # thinking and the answer share it
    NOT_SETTINGS = frozenset({"model", "system", "messages"})

    def _auth_headers(self) -> Dict[str, str]:
        return {
            "x-api-key": self._require_api_key(),
            "anthropic-version": ANTHROPIC_API_VERSION,
            "Content-Type": "application/json",
        }

    def _chat_url(self, stream: bool = False) -> str:
        return f"{self.base_url}/messages"

    def _models_url(self) -> str:
        # One page holds 20 models unless asked for more, newest first, so the
        # older ones would be left off.
        return f"{self.base_url}/models?limit=1000"

    def _build_chat_payload(self, system, user, max_tokens, temperature, stream):
        # Anthropic wants system as a TOP-LEVEL field; messages contains only
        # user/assistant turns.
        # No temperature: current models refuse one.
        payload: Dict[str, Any] = {
            "model": self.config.model,
            "max_tokens": max(max_tokens, self.MIN_OUTPUT_TOKENS),
            "stream": stream,
            "messages": [{"role": "user", "content": user}],
            "output_config": {"effort": "low"},
            "fallbacks": "default",
        }
        if system:
            payload["system"] = system
        return payload

    def _messages_in(self, request: Dict[str, Any]) -> List[Dict[str, str]]:
        system = [{"role": "system", "content": request["system"]}] if "system" in request else []
        return system + request["messages"]

    def _refusable(self) -> Dict[str, Refusable]:
        return {
            "output_config": (("output_config", "effort"), lambda payload: payload.pop("output_config", None)),
            "fallbacks": (("fallbacks",), lambda payload: payload.pop("fallbacks", None)),
        }

    def _chat_headers(self, payload: Dict[str, Any]) -> Dict[str, str]:
        headers = self._auth_headers()
        if "fallbacks" in payload:
            headers["anthropic-beta"] = FALLBACK_BETA
        return headers

    def _finish_reason(self, data: Dict[str, Any]) -> Optional[str]:
        # A whole response carries it at the top; a stream, in ``message_delta``.
        if not isinstance(data, dict):
            return None
        return data.get("stop_reason") or (data.get("delta") or {}).get("stop_reason")

    def _answered_by(self, data: Any) -> Any:
        # A stream names the model as it opens, and again in a block of its own
        # when another one takes over partway (see ``fallbacks``).
        return dig(data, "model") or dig(data, "message", "model") or dig(data, "content_block", "to", "model")

    def _token_counts(self, data: Any) -> Dict[str, Any]:
        # A stream gives them as it opens and, as running totals, at its end.
        usage = dig(data, "usage") or dig(data, "message", "usage")
        read = [dig(usage, name) for name in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens")]
        return {
            "prompt": None if read[0] is None else sum(count or 0 for count in read),
            "answer": dig(usage, "output_tokens"),
            "thinking": dig(usage, "output_tokens_details", "thinking_tokens"),
        }

    def _stream_ends(self, event: Any) -> bool:
        # Every stream closes with this event; since API version 2023-06-01
        # there is no [DONE] line.
        return isinstance(event, dict) and event.get("type") == "message_stop"

    def _extract_nonstream_text(self, data: Dict[str, Any]) -> str:
        blocks = data.get("content", []) if isinstance(data, dict) else []
        out: List[str] = []
        for block in blocks:
            if isinstance(block, dict) and block.get("type") == "text":
                out.append(block.get("text", "") or "")
        return "".join(out)

    def _extract_stream_delta(self, event: Dict[str, Any]) -> str:
        if event.get("type") != "content_block_delta":
            return ""
        delta = event.get("delta") or {}
        if delta.get("type") != "text_delta":
            return ""
        return delta.get("text", "") or ""

    def _parse_models(self, data: Dict[str, Any]) -> List[ProviderModel]:
        items = data.get("data", []) if isinstance(data, dict) else []
        out: List[ProviderModel] = []
        for entry in items:
            if not isinstance(entry, dict):
                continue
            mid = entry.get("id")
            if not mid:
                continue
            out.append(ProviderModel(
                id=mid, kind=ModelKind.CHAT,
                label=entry.get("display_name") or mid,
            ))
        return out


register_provider(ANTHROPIC_CAPABILITIES, AnthropicProvider)
