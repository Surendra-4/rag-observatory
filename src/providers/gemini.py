"""
Google Gemini (Generative Language API) provider.

Three quirks the base needs to know about:

* Auth is the ``x-goog-api-key`` **header**. Google also takes the key as a
  ``?key=`` URL parameter, but never use that: ``requests`` puts the URL in the
  text of a failed request, and that text reaches the person asking and the log.
* The model id is part of the **path**: ``/models/<model>:generateContent``.
* Streaming uses a **different path** (``:streamGenerateContent?alt=sse``)
  from the non-streaming one — that's exactly what the ``stream`` flag on
  :meth:`_chat_url` is for.

A streamed answer is complete once a chunk carries a ``finishReason``; the
chunks before it have none.

Current Gemini models think before they answer and count that against
``maxOutputTokens``, so a request asks for more room than the answer needs
(a model that allows less says so, and gets what it allows). Google advises
leaving their temperature alone, so none is sent.

Everything else (SSE ``data:`` parsing, error mapping, generate parity) reuses
the :class:`HTTPChatProvider` plumbing.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple

from src.providers.base import (
    ModelKind,
    ProviderCapabilities,
    ProviderLocation,
    ProviderModel,
)
from src.providers.online_base import HTTPChatProvider, dig
from src.providers.registry import register_provider

GEMINI_CAPABILITIES = ProviderCapabilities(
    name="gemini", label="Google Gemini", location=ProviderLocation.ONLINE,
    requires_api_key=True, supports_install=False, base_url_configurable=True,
    default_base_url="https://generativelanguage.googleapis.com/v1beta",
    docs_url="https://ai.google.dev/gemini-api/docs",
    notes="Generative Language API. The key is sent in a request header.",
)

# Checked against Google's model list in December 2026.
_STATIC: List[ProviderModel] = [
    ProviderModel(id="gemini-4-hydrogen", label="Gemini 4 Hydrogen",
                  context_window=1_000_000, supports_tools=True, multilingual=True,
                  description="Fast and efficient, for everyday work."),
    ProviderModel(id="gemini-4-neon", label="Gemini 4 Neon",
                  context_window=1_000_000, supports_tools=True, multilingual=True,
                  description="More capable, still quick."),
    ProviderModel(id="gemini-4-carbon", label="Gemini 4 Carbon",
                  context_window=1_000_000, supports_tools=True, multilingual=True,
                  description="Google's strongest reasoning model."),
    ProviderModel(id="gemini-3.5-flash-lite", label="Gemini 3.5 Flash-Lite",
                  context_window=1_000_000, supports_tools=True, multilingual=True,
                  description="Fastest and lowest cost."),
]


def _strip_models_prefix(name: str) -> str:
    return name[len("models/"):] if name.startswith("models/") else name


class GeminiProvider(HTTPChatProvider):
    capabilities = GEMINI_CAPABILITIES
    DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
    STATIC_MODELS = _STATIC
    SENDS_TEMPERATURE = False
    MIN_OUTPUT_TOKENS = 8192  # thinking and the answer share it
    NOT_SETTINGS = frozenset({"systemInstruction", "contents"})

    def _auth_headers(self) -> Dict[str, str]:
        # A header, never the URL: see the module docstring.
        return {"x-goog-api-key": self._require_api_key(), "Content-Type": "application/json"}

    def _chat_url(self, stream: bool = False) -> str:
        if stream:
            return f"{self.base_url}/models/{self.config.model}:streamGenerateContent?alt=sse"
        return f"{self.base_url}/models/{self.config.model}:generateContent"

    def _models_url(self) -> str:
        # One page holds 50 models unless asked for more, and the list is longer.
        return f"{self.base_url}/models?pageSize=1000"

    def _limit_slot(self, payload: Dict[str, Any]) -> Optional[Tuple[Dict[str, Any], str]]:
        config = payload.get("generationConfig")
        return (config, "maxOutputTokens") if isinstance(config, dict) and "maxOutputTokens" in config else None

    def _build_chat_payload(self, system, user, max_tokens, temperature, stream):
        payload: Dict[str, Any] = {
            "contents": [{"role": "user", "parts": [{"text": user}]}],
            "generationConfig": {"maxOutputTokens": max(max_tokens, self.MIN_OUTPUT_TOKENS)},
        }
        if system:
            payload["systemInstruction"] = {"parts": [{"text": system}]}
        return payload

    def _messages_in(self, request: Dict[str, Any]) -> List[Dict[str, str]]:
        system = [{"role": "system", **request["systemInstruction"]}] if "systemInstruction" in request else []
        return [
            {"role": turn["role"], "content": "".join(part["text"] for part in turn["parts"])}
            for turn in system + request["contents"]
        ]

    def _finish_reason(self, data: Dict[str, Any]) -> Optional[str]:
        if not isinstance(data, dict):
            return None
        candidates = data.get("candidates") or []
        # A prompt blocked outright has no candidates, only the reason.
        return (candidates[0].get("finishReason") if candidates else None) or (data.get("promptFeedback") or {}).get("blockReason")

    def _answered_by(self, data: Any) -> Any:
        return dig(data, "modelVersion")

    def _token_counts(self, data: Any) -> Dict[str, Any]:
        usage = dig(data, "usageMetadata")
        written, thinking = dig(usage, "candidatesTokenCount"), dig(usage, "thoughtsTokenCount")
        return {
            "prompt": dig(usage, "promptTokenCount"),
            # Unlike the others, Gemini counts the answer without the thinking.
            "answer": None if written is None and thinking is None else (written or 0) + (thinking or 0),
            "thinking": thinking,
        }

    def _extract_nonstream_text(self, data: Dict[str, Any]) -> str:
        return self._extract_candidates_text(data)

    def _extract_stream_delta(self, event: Dict[str, Any]) -> str:
        return self._extract_candidates_text(event)

    @staticmethod
    def _extract_candidates_text(data: Dict[str, Any]) -> str:
        if not isinstance(data, dict):
            return ""
        candidates = data.get("candidates") or []
        if not candidates:
            return ""
        parts = (candidates[0].get("content") or {}).get("parts") or []
        return "".join(p.get("text", "") for p in parts if isinstance(p, dict))

    def _parse_models(self, data: Dict[str, Any]) -> List[ProviderModel]:
        items = data.get("models", []) if isinstance(data, dict) else []
        out: List[ProviderModel] = []
        for entry in items:
            if not isinstance(entry, dict):
                continue
            raw_name = entry.get("name") or ""
            mid = _strip_models_prefix(raw_name)
            # The list also holds embedding, image and speech models.
            methods = entry.get("supportedGenerationMethods")
            if not mid or (methods is not None and "generateContent" not in methods):
                continue
            out.append(ProviderModel(
                id=mid,
                kind=ModelKind.CHAT,
                label=entry.get("displayName") or mid,
                context_window=entry.get("inputTokenLimit"),
            ))
        return out


register_provider(GEMINI_CAPABILITIES, GeminiProvider)
