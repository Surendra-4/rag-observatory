"""
Shared base for online (remote API) chat providers.

All online providers — OpenAI/Groq/OpenRouter (OpenAI-compatible), Anthropic,
Gemini — share the same shape: authenticated HTTP, a JSON chat call, an SSE
streaming variant, and a model-listing call. This base captures the common
plumbing (requests, error mapping, SSE line parsing, graceful generate) so the
concrete providers only declare the parts that actually differ.

No third-party SDKs: everything goes through ``requests`` (already a dep).
This keeps the dependency surface flat and the failure modes uniform.

Error mapping (consistent across providers):

* connection refused / timeout      → ProviderUnavailableError (retriable)
* 401 / 403                          → ProviderAuthError (not retriable)
* 404 (unknown model)               → ModelNotFoundError
* 429 / 5xx                          → ProviderUnavailableError (retriable)
* other 4xx                          → ProviderError

Models change faster than this code. A newer one may refuse a setting an older
one needs (a temperature, the old name of the output limit), and the provider's
400 says which. So each provider lists the settings a model may refuse, and a
refused one is left out and the request repeated: see ``_post_chat``.
"""

from __future__ import annotations

import dataclasses
import json
from typing import Any, Callable, Dict, FrozenSet, Iterator, List, Optional, Tuple

import requests

from src.logging_setup import get_logger
from src.providers.base import (
    ChatModelConfig,
    ConnectionStatus,
    ModelNotFoundError,
    ModelProvider,
    ProviderAuthError,
    ProviderError,
    ProviderModel,
    ProviderUnavailableError,
)

logger = get_logger(__name__)

#: A setting a model may refuse: the words that name it in the provider's error,
#: and how to take it out of the request.
Refusable = Tuple[Tuple[str, ...], Callable[[Dict[str, Any]], None]]

# What each model turned out to refuse, as ``(provider, base URL, model) ->
# setting names``, so only the first request to a model pays for finding out.
_REFUSED: Dict[Tuple[str, str, str], FrozenSet[str]] = {}

# Why a model stopped without writing anything, in each provider's own words.
_DECLINED = {"refusal", "content_filter", "safety", "prohibited_content", "blocklist", "recitation", "spii"}
_OUT_OF_ROOM = {"max_tokens", "length"}


def forget_refused_settings() -> None:
    """Start finding out again what each model accepts (for tests)."""
    _REFUSED.clear()


class HTTPChatProvider(ModelProvider):
    """Base class for remote chat providers driven over HTTP.

    Subclasses set ``capabilities``, ``DEFAULT_BASE_URL``, ``STATIC_MODELS``
    and implement the small set of provider-specific hooks below.
    """

    DEFAULT_BASE_URL: str = ""
    #: A short list of current models: what is offered before a key is saved,
    #: what comes first once the provider's own list is read, and where labels
    #: and descriptions come from. It goes out of date; the live list does not.
    STATIC_MODELS: List[ProviderModel] = []
    #: The least room ever asked for. Models that think before they answer
    #: spend it on both, so the few hundred tokens a short answer needs would
    #: leave them cut off, or with nothing written at all.
    MIN_OUTPUT_TOKENS: int = 4096

    def __init__(self, config: ChatModelConfig, *, api_key: Optional[str] = None):
        super().__init__(config, api_key=api_key)
        self.base_url = (config.base_url or self.DEFAULT_BASE_URL).rstrip("/")
        self.request_timeout_s = config.request_timeout_s

    # -- provider-specific hooks (override) ---------------------------------- #

    def _auth_headers(self) -> Dict[str, str]:
        raise NotImplementedError

    def _chat_url(self, stream: bool = False) -> str:
        """The chat endpoint URL. ``stream`` is honored by providers (e.g.
        Gemini) that use a different path for streaming."""
        raise NotImplementedError

    def _models_url(self) -> str:
        raise NotImplementedError

    def _build_chat_payload(
        self, prompt: str, context: Optional[List[str]],
        max_tokens: int, temperature: float, stream: bool,
    ) -> Dict[str, Any]:
        raise NotImplementedError

    def _extract_nonstream_text(self, data: Dict[str, Any]) -> str:
        raise NotImplementedError

    def _extract_stream_delta(self, event: Dict[str, Any]) -> str:
        """Return the text delta from one parsed SSE JSON event ("" if none)."""
        raise NotImplementedError

    def _parse_models(self, data: Dict[str, Any]) -> List[ProviderModel]:
        raise NotImplementedError

    def _refusable(self) -> Dict[str, Refusable]:
        """Settings in the chat payload that some models refuse, by name."""
        return {}

    def _chat_headers(self, payload: Dict[str, Any]) -> Dict[str, str]:
        """Headers for a chat request; some settings need one of their own."""
        return self._auth_headers()

    def _finish_reason(self, data: Dict[str, Any]) -> Optional[str]:
        """Why the model stopped, read from a response or one stream event."""
        return None

    # -- shared HTTP plumbing ------------------------------------------------ #

    def _map_status_error(self, status_code: int, body: str) -> ProviderError:
        error: ProviderError
        if status_code in (401, 403):
            error = ProviderAuthError(
                f"{self.capabilities.label} rejected the API key (HTTP {status_code}).",
                provider=self.name,
            )
        elif status_code == 404:
            error = ModelNotFoundError(
                f"{self.capabilities.label}: model {self.config.model!r} not found (HTTP 404).",
                provider=self.name,
            )
        elif status_code == 429 or status_code >= 500:
            error = ProviderUnavailableError(
                f"{self.capabilities.label} temporarily unavailable (HTTP {status_code}).",
                provider=self.name,
            )
        else:
            error = ProviderError(
                f"{self.capabilities.label} request failed (HTTP {status_code}): {body[:200]}",
                provider=self.name,
            )
        error.status_code, error.body = status_code, body
        return error

    def _request(self, method: str, url: str, *, json_body=None, stream=False, timeout=None, headers=None):
        headers = headers if headers is not None else self._auth_headers()
        try:
            resp = requests.request(
                method, url, headers=headers, json=json_body, stream=stream,
                timeout=timeout or self.request_timeout_s,
            )
        except requests.exceptions.RequestException as exc:
            raise ProviderUnavailableError(
                f"{self.capabilities.label} unreachable: {exc}", provider=self.name
            ) from exc
        if resp.status_code >= 400:
            body = ""
            try:
                body = resp.text
            except Exception:  # pragma: no cover - defensive
                pass
            raise self._map_status_error(resp.status_code, body)
        return resp

    def _post_chat(self, payload: Dict[str, Any], *, stream: bool):
        """Send a chat request, leaving out whatever this model refuses.

        A 400 that names one of the provider's refusable settings is answered by
        taking that setting out and asking again; what was learned is kept for
        the next request. Any other failure is the caller's to handle.
        """
        key = (self.name, self.base_url, self.config.model)
        refusable = self._refusable()
        left_out = set(_REFUSED.get(key, ()))
        for name in left_out & set(refusable):
            refusable[name][1](payload)
        while True:
            try:
                return self._request(
                    "POST", self._chat_url(stream=stream), json_body=payload, stream=stream,
                    headers=self._chat_headers(payload),
                )
            except ProviderError as exc:
                said = exc.body.lower()
                refused = None if exc.status_code != 400 else next(
                    (name for name, (words, _) in refusable.items()
                     if name not in left_out and any(word in said for word in words)),
                    None,
                )
                if refused is None:
                    raise
                refusable[refused][1](payload)
                left_out.add(refused)
                _REFUSED[key] = frozenset(left_out)
                logger.info("%s refuses %s for %s; leaving it out", self.capabilities.label, refused, self.config.model)

    def _nothing_written(self, reason: Optional[str]) -> str:
        """What to tell someone when the model stopped without an answer."""
        label, why = self.capabilities.label, (reason or "").lower()
        if why in _DECLINED:
            return f"{label} declined to answer this question."
        if why in _OUT_OF_ROOM:
            return f"{label} ran out of room before it wrote an answer. Try a shorter question or fewer passages."
        return f"{label} returned an empty answer."

    def _iter_sse_json(self, response) -> Iterator[Dict[str, Any]]:
        """Yield parsed JSON objects from ``data:`` SSE lines (skips [DONE])."""
        for raw in response.iter_lines():
            if not raw:
                continue
            line = raw.decode("utf-8") if isinstance(raw, (bytes, bytearray)) else raw
            if not line.startswith("data:"):
                continue
            payload = line[len("data:"):].strip()
            if payload == "[DONE]":
                return
            try:
                yield json.loads(payload)
            except json.JSONDecodeError:
                continue

    # -- public interface ---------------------------------------------------- #

    def validate_connection(self) -> ConnectionStatus:
        import time

        if not self._api_key:
            return ConnectionStatus(
                ok=False, provider=self.name,
                message=f"No API key configured for {self.capabilities.label}.",
            )
        t0 = time.perf_counter()
        try:
            resp = self._request("GET", self._models_url(), timeout=10)
            models = self._parse_models(resp.json())
            return ConnectionStatus(
                ok=True, provider=self.name,
                message=f"Connected to {self.capabilities.label}",
                models_available=len(models),
                latency_ms=(time.perf_counter() - t0) * 1000,
            )
        except ProviderError as exc:
            return ConnectionStatus(ok=False, provider=self.name, message=exc.message)

    def list_models(self) -> List[ProviderModel]:
        """Live models when a key is set; otherwise the static curated catalog.

        When a key is present we hit the API and enrich each live id with any
        static metadata (context window, multilingual flag) we know about. The
        ones on the static list come first, in its order; the rest follow by
        name, so a long list still opens on a sensible choice.
        """
        if not self._api_key:
            return list(self.STATIC_MODELS)
        try:
            resp = self._request("GET", self._models_url(), timeout=15)
            live = self._parse_models(resp.json())
        except ProviderError as exc:
            logger.warning("list_models for %s failed, using static catalog: %s", self.name, exc)
            return list(self.STATIC_MODELS)
        place = {m.id: i for i, m in enumerate(self.STATIC_MODELS)}
        return sorted(self._merge_static_metadata(live), key=lambda m: (place.get(m.id, len(place)), m.id))

    def _merge_static_metadata(self, live: List[ProviderModel]) -> List[ProviderModel]:
        static_by_id = {m.id: m for m in self.STATIC_MODELS}
        merged: List[ProviderModel] = []
        for m in live:
            ref = static_by_id.get(m.id)
            if ref is None:
                merged.append(m)
                continue
            merged.append(dataclasses.replace(
                m,
                label=m.label or ref.label,
                context_window=m.context_window or ref.context_window,
                supports_tools=ref.supports_tools,
                multilingual=ref.multilingual,
                description=ref.description,
            ))
        return merged

    def generate(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
    ) -> str:
        """Complete answer. Degrades to an error string so /ask never 500s."""
        try:
            self._require_api_key()
            payload = self._build_chat_payload(prompt, context, max_tokens, temperature, stream=False)
            data = self._post_chat(payload, stream=False).json()
            return self._extract_nonstream_text(data).strip() or self._nothing_written(self._finish_reason(data))
        except ProviderError as exc:
            logger.error("%s generate failed: %s", self.name, exc)
            return f"[Error communicating with {self.capabilities.label}: {exc.message}]"

    def stream_generate(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
    ) -> Iterator[str]:
        """Yield tokens as they arrive. Raises ProviderError on failure (callers
        emit an error event), including when the model stops with nothing
        written: declined, or out of room."""
        self._require_api_key()
        payload = self._build_chat_payload(prompt, context, max_tokens, temperature, stream=True)
        resp = self._post_chat(payload, stream=True)
        wrote, reason = False, None
        for event in self._iter_sse_json(resp):
            reason = self._finish_reason(event) or reason
            delta = self._extract_stream_delta(event)
            if delta:
                wrote = True
                yield delta
        if not wrote:
            raise ProviderError(self._nothing_written(reason), provider=self.name)
