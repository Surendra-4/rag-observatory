"""
Google Gemini (Generative Language API) provider.

Three quirks the base needs to know about:

* Auth is a ``?key=`` **query parameter**, not a header — ``_auth_headers``
  returns only ``Content-Type`` and the key is folded into each URL.
* The model id is part of the **path**: ``/models/<model>:generateContent``.
* Streaming uses a **different path** (``:streamGenerateContent?alt=sse``)
  from the non-streaming one — that's exactly what the ``stream`` flag on
  :meth:`_chat_url` is for.

Current Gemini models think before they answer and count that against
``maxOutputTokens``, so a request asks for more room than the answer needs.
Google advises leaving their temperature alone, so none is sent.

Everything else (SSE ``data:`` parsing, error mapping, generate parity) reuses
the :class:`HTTPChatProvider` plumbing.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from src.providers.base import (
    ModelKind,
    ProviderCapabilities,
    ProviderLocation,
    ProviderModel,
)
from src.providers.online_base import HTTPChatProvider
from src.providers.registry import register_provider

GEMINI_CAPABILITIES = ProviderCapabilities(
    name="gemini", label="Google Gemini", location=ProviderLocation.ONLINE,
    requires_api_key=True, supports_install=False, base_url_configurable=True,
    default_base_url="https://generativelanguage.googleapis.com/v1beta",
    docs_url="https://ai.google.dev/gemini-api/docs",
    notes="Generative Language API. The key is sent as a URL parameter.",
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
    MIN_OUTPUT_TOKENS = 8192  # thinking and the answer share it

    def _auth_headers(self) -> Dict[str, str]:
        # Key travels in the URL — the only fixed header is content type. We
        # still call ``_require_api_key`` here so missing-key requests fail
        # consistently with the rest of the providers.
        self._require_api_key()
        return {"Content-Type": "application/json"}

    def _chat_url(self, stream: bool = False) -> str:
        model = self.config.model
        path = "streamGenerateContent" if stream else "generateContent"
        url = f"{self.base_url}/models/{model}:{path}?key={self._require_api_key()}"
        if stream:
            url += "&alt=sse"
        return url

    def _models_url(self) -> str:
        return f"{self.base_url}/models?key={self._require_api_key()}"

    def _build_chat_payload(self, prompt, context, max_tokens, temperature, stream):
        payload: Dict[str, Any] = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"maxOutputTokens": max(max_tokens, self.MIN_OUTPUT_TOKENS)},
        }
        if context:
            payload["systemInstruction"] = {"parts": [{"text": self._system_prompt(context)}]}
        return payload

    def _finish_reason(self, data: Dict[str, Any]) -> Optional[str]:
        if not isinstance(data, dict):
            return None
        candidates = data.get("candidates") or []
        # A prompt blocked outright has no candidates, only the reason.
        return (candidates[0].get("finishReason") if candidates else None) or (data.get("promptFeedback") or {}).get("blockReason")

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
