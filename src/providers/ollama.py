"""
Ollama (offline/local) provider: chat, model listing, install and delete.

Endpoints used (Ollama default ``http://localhost:11434``):

* ``POST /api/generate`` — chat generation (streams JSON lines)
* ``GET  /api/tags``    — installed models
* ``POST /api/pull``    — download a model (streams progress JSON lines)
* ``POST /api/delete``  — remove an installed model
"""

from __future__ import annotations

import json
from typing import Any, Dict, Iterator, List, Mapping, Optional

import requests

from src import where_offered
from src.logging_setup import get_logger
from src.prompting import Turns, messages
from src.providers.base import (
    SHORTER,
    ChatModelConfig,
    ChatNote,
    ConnectionStatus,
    CutShort,
    ModelKind,
    ModelNotFoundError,
    ModelProvider,
    NoAnswerError,
    ProviderCapabilities,
    ProviderError,
    ProviderLocation,
    ProviderModel,
    ProviderUnavailableError,
    Unanswered,
    join_answer,
    without_places,
)
from src.providers.registry import register_provider

logger = get_logger(__name__)

DEFAULT_BASE_URL = "http://localhost:11434"
#: What it says of a prompt that is longer than the context the model was loaded with.
_TOO_LONG = "exceeds the context length"

OLLAMA_CAPABILITIES = ProviderCapabilities(
    name="ollama",
    label="Ollama (local)",
    location=ProviderLocation.OFFLINE,
    requires_api_key=False,
    supports_chat=True,
    supports_streaming=True,
    supports_model_listing=True,
    supports_install=True,
    supports_embeddings=True,
    base_url_configurable=True,
    default_base_url=DEFAULT_BASE_URL,
    docs_url="https://ollama.com/library",
    notes="Runs fully offline. No API key. Models are downloaded once and cached locally.",
)


# Curated catalog of popular, freely-pullable models. Ollama has no public
# "list everything downloadable" API, so we ship a sensible, RAM-annotated
# shortlist. ``size_bytes`` is the approximate download size; ``ram_estimate``
# is a rough resident-set guide for non-expert users picking a model.
_GB = 1024 ** 3
_CATALOG: List[ProviderModel] = [
    ProviderModel(
        id="tinyllama", kind=ModelKind.CHAT, label="TinyLlama 1.1B",
        context_window=2048, parameter_size="1.1B", quantization="Q4_0",
        size_bytes=int(0.64 * _GB), ram_estimate_bytes=1 * _GB, multilingual=False,
        description="Smallest practical chat model; great for low-RAM machines and CI.",
    ),
    ProviderModel(
        id="llama3.2:1b", kind=ModelKind.CHAT, label="Llama 3.2 1B",
        context_window=131072, parameter_size="1B", quantization="Q4_K_M",
        size_bytes=int(1.3 * _GB), ram_estimate_bytes=2 * _GB, multilingual=True,
        description="Fast, capable small model with a very large context window.",
    ),
    ProviderModel(
        id="llama3.2:3b", kind=ModelKind.CHAT, label="Llama 3.2 3B",
        context_window=131072, parameter_size="3B", quantization="Q4_K_M",
        size_bytes=int(2.0 * _GB), ram_estimate_bytes=4 * _GB, multilingual=True,
        description="Strong quality-for-size; good default on 8GB+ machines.",
    ),
    ProviderModel(
        id="phi3:mini", kind=ModelKind.CHAT, label="Phi-3 Mini 3.8B",
        context_window=131072, parameter_size="3.8B", quantization="Q4_0",
        size_bytes=int(2.2 * _GB), ram_estimate_bytes=4 * _GB, multilingual=False,
        description="Microsoft Phi-3; reasoning-focused compact model.",
    ),
    ProviderModel(
        id="qwen2.5:3b", kind=ModelKind.CHAT, label="Qwen2.5 3B",
        context_window=32768, parameter_size="3B", quantization="Q4_K_M",
        size_bytes=int(1.9 * _GB), ram_estimate_bytes=4 * _GB, multilingual=True,
        description="Strong multilingual small model (incl. CJK).",
    ),
    ProviderModel(
        id="mistral", kind=ModelKind.CHAT, label="Mistral 7B",
        context_window=32768, parameter_size="7B", quantization="Q4_0",
        size_bytes=int(4.1 * _GB), ram_estimate_bytes=8 * _GB, multilingual=True,
        description="Well-rounded 7B; needs ~8GB RAM.",
    ),
    ProviderModel(
        id="llama3.1:8b", kind=ModelKind.CHAT, label="Llama 3.1 8B",
        context_window=131072, parameter_size="8B", quantization="Q4_K_M",
        size_bytes=int(4.7 * _GB), ram_estimate_bytes=10 * _GB, multilingual=True,
        description="High-quality general model; large context.",
    ),
    ProviderModel(
        id="nomic-embed-text", kind=ModelKind.EMBEDDING, label="Nomic Embed Text",
        context_window=8192, parameter_size="137M", quantization="F16",
        size_bytes=int(0.27 * _GB), ram_estimate_bytes=1 * _GB, multilingual=False,
        description="Local embedding model servable through Ollama.",
    ),
]


def full_name(name: str) -> str:
    """The name Ollama lists a model under, for comparing two names: without a tag it is
    the model's ``latest``, and capitals do not count."""
    name = name.lower()
    return name if ":" in name.rpartition("/")[2] else f"{name}:latest"


class OllamaProvider(ModelProvider):
    """Offline provider backed by a local Ollama server."""

    capabilities = OLLAMA_CAPABILITIES

    def __init__(self, config: ChatModelConfig, *, api_key: Optional[str] = None):
        super().__init__(config, api_key=api_key)
        self.base_url = (config.base_url or DEFAULT_BASE_URL).rstrip("/")
        self.request_timeout_s = config.request_timeout_s

    # -- chat ---------------------------------------------------------------- #

    def generate(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
        *,
        history: Turns = (),
        note: Optional[ChatNote] = None,
    ) -> str:
        """Complete answer. Degrades to an error string so /ask never 500s."""
        error: Exception = NoAnswerError("Ollama returned an empty answer.", provider=self.name)
        sentence = "No response generated."
        try:
            answer = join_answer(self.stream_generate(prompt, context, max_tokens, temperature, history=history, note=note))
            if answer:
                return answer
        except NoAnswerError as exc:
            error, sentence = exc, exc.message
        except where_offered.NotOffered:  # no answer to give and nothing that failed: whoever asked is refused
            raise
        except Exception as exc:
            # Not the message: Ollama's error text can repeat the prompt.
            logger.error("Ollama request failed (%s)", type(exc).__name__)
            error = exc
            sentence = f"[Error communicating with Ollama: {exc}]" if isinstance(exc, ProviderError) else "Ollama's answer could not be read."
        if note is not None:
            note.error = error
        return Unanswered(sentence, error)

    def stream_generate(
        self,
        prompt: str,
        context: Optional[List[str]] = None,
        max_tokens: int = 512,
        temperature: float = 0.7,
        *,
        history: Turns = (),
        note: Optional[ChatNote] = None,
    ) -> Iterator[str]:
        """Yield tokens as they arrive, and an empty ``CutShort`` at the end if
        the model ran out of room. Raises ``ProviderError`` on failure (callers
        emit an error event), including a stream that stops after some words
        without its last line, the one marked ``done``."""
        yield from self._stream(*messages(prompt, context, history), max_tokens, temperature, note)

    def reply(
        self, system: str, user: str, *, form: Optional[Mapping[str, Any]] = None,
        max_tokens: int = 512, temperature: float = 0.2, note: Optional[ChatNote] = None,
    ) -> str:
        """The model's reply to a system part and a user part of the caller's own, as ``HTTPChatProvider.reply``."""
        text = join_answer(self._stream(system, user, max_tokens, temperature, note, form))
        if not text:
            raise NoAnswerError("Ollama returned an empty answer.", provider=self.name)
        return text

    def _stream(
        self, system: Optional[str], user: str, max_tokens: int, temperature: float, note: Optional[ChatNote],
        form: Optional[Mapping[str, Any]] = None,
    ) -> Iterator[str]:
        where_offered.check()  # every question goes to the model this way: see src/where_offered.py
        request: Dict[str, Any] = {
            "model": self.model,
            "prompt": user,
            "options": {"num_predict": max_tokens, "temperature": temperature},
            "stream": True,
            # Else Ollama cuts what is longer than the model reads, and says nothing: the rules would go first. With these it says
            # so before the first word, or that the answer had no more room. An older one passes over what it does not know.
            "truncate": False,
            "shift": False,
        }
        if system:
            request["system"] = system
        if form is not None:
            request["format"] = form
        if note is not None:
            # What Ollama makes of the two.
            note.messages = [{"role": role, "content": text} for role, text in (("system", system), ("user", user)) if text is not None]
            note.settings = {name: request[name] for name in ("options", "stream")}
        try:
            response = requests.post(
                f"{self.base_url}/api/generate",
                json=request,
                stream=True,
                timeout=self.request_timeout_s,
            )
            response.raise_for_status()
        except requests.exceptions.HTTPError as exc:
            raise self._refused(exc.response) from exc
        except requests.exceptions.RequestException as exc:
            # Without its address, which the reason names too: whoever asked reads this.
            raise ProviderUnavailableError("Ollama not reachable.", provider=self.name) from exc
        if note is not None:
            yield ""
        wrote = done = cut_short = False
        try:
            for data in self._iter_json_lines(response, strict=True):
                # A failure partway through comes as one more line.
                if data.get("error"):
                    raise ProviderError(f"Ollama: {without_places(str(data['error']))}", provider=self.name)
                if data.get("response"):
                    wrote = True
                    yield data["response"]
                done = done or data.get("done") is True
                cut_short = cut_short or data.get("done_reason") == "length"
                if note is not None and done:
                    note.model, note.stop_reason = data.get("model"), data.get("done_reason")
                    counts = {"prompt": data.get("prompt_eval_count"), "answer": data.get("eval_count")}
                    note.tokens = {name: count for name, count in counts.items() if count is not None}
        except requests.exceptions.RequestException as exc:
            raise ProviderUnavailableError("Ollama stopped sending partway through the answer.", provider=self.name) from exc
        # Ollama: a stream that ends with neither an error nor ``done`` is incomplete.
        if wrote and not done:
            raise ProviderUnavailableError("Ollama stopped sending partway through the answer.", provider=self.name)
        if cut_short:
            if not wrote:  # a model that thinks first can use up all its room on that
                raise NoAnswerError(
                    "Ollama ran out of room before it wrote an answer. Try a shorter question or fewer passages.",
                    provider=self.name,
                )
            yield CutShort()

    def _refused(self, response) -> ProviderError:
        """The error for a chat request Ollama refused, in its words when it gives them."""
        status = getattr(response, "status_code", 0) or 0
        try:
            said = without_places(str(response.json().get("error") or ""))
        except (AttributeError, ValueError):  # no body, or not one Ollama wrote
            said = ""
        message = f"Ollama: {said}" if said else f"Ollama refused the request (HTTP {status})."
        if _TOO_LONG in said:
            message = f"This is longer than the chat model on this server can read. {SHORTER}"
        if status == 404:
            return ModelNotFoundError(message, provider=self.name)
        if status == 429 or status >= 500:
            return ProviderUnavailableError(message, provider=self.name)
        return ProviderError(message, provider=self.name)

    def _iter_json_lines(self, response, *, strict: bool = False) -> Iterator[Dict[str, Any]]:
        """Each line's JSON; Ollama documents every line as one JSON object.

        A line that is not JSON is passed over, unless ``strict``: in an answer
        it means words may be missing, so it is a ``ProviderUnavailableError``.
        """
        for line in response.iter_lines():
            if not line:
                continue
            try:
                yield json.loads(line.decode("utf-8"))
            except ValueError:  # not JSON, or not even text
                if strict:
                    raise ProviderUnavailableError(
                        "Ollama stopped sending partway through the answer: part of it could not be read.",
                        provider=self.name,
                    ) from None

    # -- connection + listing ----------------------------------------------- #

    def validate_connection(self) -> ConnectionStatus:
        import time

        t0 = time.perf_counter()
        try:
            resp = requests.get(f"{self.base_url}/api/tags", timeout=5)
            resp.raise_for_status()
            models = resp.json().get("models", [])
            return ConnectionStatus(
                ok=True, provider=self.name,
                message=f"Connected to Ollama at {self.base_url}",
                models_available=len(models),
                latency_ms=(time.perf_counter() - t0) * 1000,
            )
        except Exception as exc:
            return ConnectionStatus(
                ok=False, provider=self.name,
                message=f"Ollama not reachable at {self.base_url}: {exc}",
            )

    def list_models(self) -> List[ProviderModel]:
        """Installed models, parsed from ``/api/tags``."""
        try:
            resp = requests.get(f"{self.base_url}/api/tags", timeout=10)
            resp.raise_for_status()
            entries = resp.json().get("models", [])
        except Exception as exc:
            raise ProviderError(
                f"Could not list Ollama models: {exc}", provider=self.name, retriable=True
            ) from exc

        out: List[ProviderModel] = []
        for entry in entries:
            details = entry.get("details", {}) or {}
            name = entry.get("name") or entry.get("model") or ""
            family = (details.get("family") or "").lower()
            kind = ModelKind.EMBEDDING if "embed" in name.lower() else ModelKind.CHAT
            out.append(ProviderModel(
                id=name,
                kind=kind,
                label=name,
                installed=True,
                size_bytes=entry.get("size"),
                parameter_size=details.get("parameter_size"),
                quantization=details.get("quantization_level"),
                # Heuristic: known multilingual families.
                multilingual=any(f in family for f in ("qwen", "gemma", "llama", "mistral")),
            ))
        return out

    def list_catalog(self) -> List[ProviderModel]:
        """Curated downloadable models, annotated with which are installed. Where
        Ollama does not say which are, ``list_problem`` says so."""
        import dataclasses

        installed: set = set()
        self.list_problem = None
        try:
            installed = {full_name(m.id) for m in self.list_models()}
        except ProviderError as exc:  # server down → still show the catalog, just unmarked
            logger.warning("The models to download are shown without which are installed: Ollama could not say (%s)", type(exc).__name__)
            self.list_problem = f"Which of these are installed is not known. {exc.message}"
        return [dataclasses.replace(m, installed=full_name(m.id) in installed) for m in _CATALOG]

    # -- install / delete --------------------------------------------------- #

    def install_model(self, name: str) -> Iterator[Dict[str, Any]]:
        """Pull a model, yielding normalized progress dicts.

        Each yielded dict: ``{"status", "total", "completed", "percent", "digest"}``.
        The final event has ``status="success"`` and ``percent=100``: a download
        that ends without it was cut off, and raises ``ProviderUnavailableError``.
        """
        if not name:
            raise ProviderError("model name is required", provider=self.name)
        try:
            resp = requests.post(
                f"{self.base_url}/api/pull",
                # Ollama's API names the model ``model``; ``name`` is the old spelling.
                json={"model": name, "stream": True},
                stream=True,
                timeout=self.request_timeout_s,
            )
            resp.raise_for_status()
        except Exception as exc:
            raise ProviderError(
                f"Failed to start install for {name!r}: {exc}", provider=self.name, retriable=True
            ) from exc

        cut_off = f"The download of {name} stopped before it was complete. Start it again: Ollama goes on from there."
        status = ""
        # Lenient: a damaged progress line costs one step of the progress bar, not a word.
        lines = self._iter_json_lines(resp)
        while True:
            try:
                data = next(lines, None)
            except requests.exceptions.RequestException as exc:
                raise ProviderUnavailableError(cut_off, provider=self.name) from exc
            if data is None:
                break
            if "error" in data:
                raise ProviderError(
                    f"Ollama install error: {data['error']}", provider=self.name
                )
            total = data.get("total")
            completed = data.get("completed")
            percent = None
            if total:
                percent = round((completed or 0) / total * 100, 1)
            status = data.get("status", "")
            if status == "success":
                percent = 100.0
            yield {
                "status": status,
                "total": total,
                "completed": completed,
                "percent": percent,
                "digest": data.get("digest"),
            }
        if status != "success":
            raise ProviderUnavailableError(cut_off, provider=self.name)

    def delete_model(self, name: str) -> None:
        if not name:
            raise ProviderError("model name is required", provider=self.name)
        try:
            resp = requests.delete(
                f"{self.base_url}/api/delete",
                json={"model": name},
                timeout=self.request_timeout_s,
            )
            resp.raise_for_status()
        except Exception as exc:
            raise ProviderError(
                f"Failed to delete {name!r}: {exc}", provider=self.name, retriable=True
            ) from exc
        logger.info("Deleted Ollama model %s", name)


# Register at import so the factory can resolve "ollama".
register_provider(OLLAMA_CAPABILITIES, OllamaProvider)
