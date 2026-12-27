"""
Model management API.

Endpoints (all under ``/api/v1``):

* ``GET    /models/providers``                  — provider capabilities + key status
* ``GET    /models/offline/installed``          — installed Ollama models
* ``GET    /models/offline/catalog``            — curated downloadable models
* ``POST   /models/offline/install``            — pull a model (SSE progress)
* ``DELETE /models/offline/{name}``             — delete an installed model
* ``GET    /models/online/{provider}``          — list an online provider's models
* ``PUT    /models/online/{provider}/key``      — store an API key (backend only)
* ``DELETE /models/online/{provider}/key``      — delete a stored API key
* ``GET    /models/online/{provider}/key``      — key status (configured? hint)
* ``POST   /models/online/{provider}/validate`` — validate the connection
* ``GET    /models/active``                     — the active chat model
* ``POST   /models/select``                     — switch the active chat model

Security: API keys are accepted in request bodies, stored only in the backend
``SecretStore``, and NEVER returned. The frontend only ever sees
``{configured, hint}``. Where the server's environment fixes the chat model
(``src.providers.environment``), nothing here changes it or any key, and of the
key in the environment there is not even a hint.
"""

from __future__ import annotations

import json
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Path
from fastapi.responses import StreamingResponse

from src import failures
from src.api.dependencies import (
    count_later,
    get_ingest_lock,
    get_pipeline,
    get_request_id,
    get_runtime_config,
    require_user_if_enabled,
    viewer_id,
)
from src.api.errors import UNEXPECTED
from src.api.routes.study import why_ollama_cannot
from src.api.schemas import (
    ActiveModelResponse,
    ApiKeyStatusResponse,
    ConnectionValidationResponse,
    DeleteModelResponse,
    InstallRequest,
    ModelListResponse,
    ProviderCapabilitiesSchema,
    ProviderModelSchema,
    ProvidersResponse,
    SelectModelRequest,
    SetApiKeyRequest,
)
from src.api.sync import apply_runtime_config
from src.config import get_settings
from src.logging_setup import get_logger, where_it_failed
from src.observability import get_metrics
from src.providers import (
    ChatModelConfig,
    ProviderError,
    SecretKeyMissing,
    SecretsUnreadable,
    get_provider_capabilities,
    get_secret_store,
    list_provider_capabilities,
    make_chat_provider,
)
from src.providers.environment import fixed_chat_model
from src.runtime_config import ChatModelFixed
from src.usage import Count

logger = get_logger(__name__)

router = APIRouter(tags=["models"], prefix="/models")


# --------------------------------------------------------------------------- #
# Serialization helpers
# --------------------------------------------------------------------------- #


def _model_to_schema(m) -> ProviderModelSchema:
    return ProviderModelSchema(**m.to_dict())


def _provider_for(name: str, *, model: str = "placeholder"):
    """Build a provider instance (key injected) just for listing/validation. The
    saved keys are only read for a provider that needs one."""
    return make_chat_provider(ChatModelConfig(provider=name, model=model))


def _answer_with_the_key_there_is(provider: str, pipeline: Any, runtime: Any, lock: Any) -> None:
    """A model in use holds the key it was made with, so it is made anew once that key was changed or removed. Where the
    keys are in the database, every instance does so by itself before its next request (``src.api.sync``)."""
    if pipeline.settings.storage != "database" and runtime.live.chat.provider == provider:
        with lock:
            apply_runtime_config(pipeline, runtime, rebuild_provider=True)


def _keys_can_change() -> None:
    if fixed_chat_model() is not None:
        raise ChatModelFixed()


def _record_provider_metric(provider: str, op: str) -> None:
    try:
        get_metrics().provider_ops_total.inc(provider, op)
    except Exception as exc:  # pragma: no cover - metrics must never break a response
        logger.warning("A request about a provider could not be counted (%s)", type(exc).__name__)


# --------------------------------------------------------------------------- #
# Providers
# --------------------------------------------------------------------------- #


@router.get("/providers", response_model=ProvidersResponse)
def list_providers(request_id: str = Depends(get_request_id)) -> ProvidersResponse:
    keys: dict[str, dict[str, Any]] = {}
    problem = None
    fixed = fixed_chat_model()
    try:
        keys = get_secret_store().describe()
    except SecretsUnreadable as exc:
        problem = str(exc)  # a local model needs no key, so the list still answers
    except SecretKeyMissing as exc:
        if fixed is None:
            raise
        problem = str(exc)  # nor does one that the environment fixes need a saved one
    if fixed is not None:
        keys[fixed.provider] = {"configured": True}  # whatever is saved for it is not used
    out = []
    hosted = get_settings().storage == "database"
    for caps in list_provider_capabilities():
        if hosted and not caps.requires_api_key:
            continue  # no local Ollama to talk to
        desc = keys.get(caps.name, {})
        out.append(ProviderCapabilitiesSchema(
            **caps.to_dict(),
            key_configured=bool(desc.get("configured", False)),
            key_hint=desc.get("hint"),
            key_unreadable=bool(desc.get("unreadable", False)),
        ))
    return ProvidersResponse(providers=out, problem=problem, request_id=request_id)


# --------------------------------------------------------------------------- #
# Offline (Ollama) models
# --------------------------------------------------------------------------- #


@router.get("/offline/installed", response_model=ModelListResponse)
def offline_installed(
    provider: str = "ollama",
    request_id: str = Depends(get_request_id),
) -> ModelListResponse:
    prov = _provider_for(provider)
    models = prov.list_models()  # raises ProviderError → mapped by handler
    _record_provider_metric(provider, "list_installed")
    return ModelListResponse(
        provider=provider,
        models=[_model_to_schema(m) for m in models],
        request_id=request_id,
    )


@router.get("/offline/catalog", response_model=ModelListResponse)
def offline_catalog(
    provider: str = "ollama",
    request_id: str = Depends(get_request_id),
) -> ModelListResponse:
    prov = _provider_for(provider)
    models = prov.list_catalog()
    return ModelListResponse(
        provider=provider,
        models=[_model_to_schema(m) for m in models],
        problem=prov.list_problem,
        request_id=request_id,
    )


@router.post("/offline/install")
def offline_install(
    req: InstallRequest,
    request_id: str = Depends(get_request_id),
):
    """Pull a model, streaming progress as SSE.

    Event types:
      * ``progress`` — ``{status, total, completed, percent, digest}``
      * ``done``     — ``{name, request_id}``
      * ``error``    — ``{message, request_id}``
    """
    prov = _provider_for(req.provider)

    def _sse(event: str, data: dict) -> str:
        return f"event: {event}\ndata: {json.dumps(data, default=str)}\n\n"

    def generate():
        def count(outcome: str) -> None:
            try:
                get_metrics().model_installs_total.inc(req.provider, outcome)
            except Exception as exc:  # pragma: no cover - metrics must never break a response
                logger.warning("The download of a model could not be counted (%s)", type(exc).__name__)

        try:
            for progress in prov.install_model(req.name):
                yield _sse("progress", {**progress, "request_id": request_id})
            count("success")
            yield _sse("done", {"name": req.name, "request_id": request_id})
        except ProviderError as exc:
            count("failure")
            logger.warning("install failed for %s (%s)", req.name, type(exc).__name__)
            yield _sse("error", {"message": exc.message, "request_id": request_id})
        except Exception as exc:
            count("failure")
            # The stream has begun, so src.api.errors can no longer log this and answer.
            logger.error("install failed for %s request_id=%s\n%s", req.name, request_id, where_it_failed(exc))
            failures.unforeseen(exc)
            yield _sse("error", {"message": UNEXPECTED, "request_id": request_id})

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Request-ID": request_id},
    )


@router.delete("/offline/{name:path}", response_model=DeleteModelResponse)
def offline_delete(
    name: str = Path(..., description="Model id to delete."),
    provider: str = "ollama",
    request_id: str = Depends(get_request_id),
) -> DeleteModelResponse:
    if not name.strip():
        raise HTTPException(status_code=422, detail="Say which model to delete.")
    prov = _provider_for(provider)
    prov.delete_model(name)
    _record_provider_metric(provider, "delete")
    return DeleteModelResponse(
        provider=provider, name=name, deleted=True, request_id=request_id
    )


# --------------------------------------------------------------------------- #
# Online providers
# --------------------------------------------------------------------------- #


@router.get("/online/{provider}", response_model=ModelListResponse)
def online_models(
    provider: str = Path(..., description="Online provider name."),
    request_id: str = Depends(get_request_id),
) -> ModelListResponse:
    get_provider_capabilities(provider)  # 404-maps unknown provider via handler
    prov = _provider_for(provider)
    models = prov.list_models()
    _record_provider_metric(provider, "list_online")
    return ModelListResponse(
        provider=provider,
        models=[_model_to_schema(m) for m in models],
        problem=prov.list_problem,
        request_id=request_id,
    )


@router.put("/online/{provider}/key", response_model=ApiKeyStatusResponse, dependencies=[Depends(_keys_can_change)])
def set_api_key(
    req: SetApiKeyRequest,
    provider: str = Path(...),
    pipeline=Depends(get_pipeline),
    runtime=Depends(get_runtime_config),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> ApiKeyStatusResponse:
    caps = get_provider_capabilities(provider)
    if not caps.requires_api_key:
        # Storing a key for an offline provider is meaningless; reject clearly.
        raise ProviderError(
            f"{caps.label} does not use an API key.", provider=provider
        )
    store = get_secret_store()
    store.set_secret(provider, req.api_key)
    _answer_with_the_key_there_is(provider, pipeline, runtime, lock)
    _record_provider_metric(provider, "set_key")
    count(viewer_id(user), "setting_changed", kind="models")
    desc = store.describe().get(provider, {})
    return ApiKeyStatusResponse(
        provider=provider, configured=True, hint=desc.get("hint"), request_id=request_id
    )


@router.delete("/online/{provider}/key", response_model=ApiKeyStatusResponse, dependencies=[Depends(_keys_can_change)])
def delete_api_key(
    provider: str = Path(...),
    pipeline=Depends(get_pipeline),
    runtime=Depends(get_runtime_config),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> ApiKeyStatusResponse:
    store = get_secret_store()
    store.delete_secret(provider)
    _answer_with_the_key_there_is(provider, pipeline, runtime, lock)
    count(viewer_id(user), "setting_changed", kind="models")
    return ApiKeyStatusResponse(
        provider=provider, configured=False, hint=None, request_id=request_id
    )


@router.get("/online/{provider}/key", response_model=ApiKeyStatusResponse)
def get_api_key_status(
    provider: str = Path(...),
    request_id: str = Depends(get_request_id),
) -> ApiKeyStatusResponse:
    fixed = fixed_chat_model()
    if fixed is not None and provider == fixed.provider:
        return ApiKeyStatusResponse(provider=provider, configured=True, request_id=request_id)
    store = get_secret_store()
    desc = store.describe().get(provider, {})
    return ApiKeyStatusResponse(
        provider=provider,
        configured=bool(desc.get("configured", False)),
        hint=desc.get("hint"),
        unreadable=bool(desc.get("unreadable", False)),
        request_id=request_id,
    )


@router.post("/online/{provider}/validate", response_model=ConnectionValidationResponse)
def validate_connection(
    provider: str = Path(...),
    request_id: str = Depends(get_request_id),
) -> ConnectionValidationResponse:
    get_provider_capabilities(provider)
    prov = _provider_for(provider)
    status = prov.validate_connection()  # never raises
    _record_provider_metric(provider, "validate")
    return ConnectionValidationResponse(
        provider=provider,
        ok=status.ok,
        message=status.message,
        models_available=status.models_available,
        latency_ms=status.latency_ms,
        request_id=request_id,
    )


# --------------------------------------------------------------------------- #
# Active model selection
# --------------------------------------------------------------------------- #


#: What to do about a model that cannot answer, where the environment fixes it.
FIXED_WAY_OUT = "Whoever runs this server can put that right in its environment, where the chat model and its key are set."


def _cannot_answer(pipeline: Any) -> Optional[str]:
    """Why the model in use cannot write an answer now and what to do about it, for the admin, who reads it beside the
    fields that change it. No provider is asked: it is what the last question to it came to."""
    llm = pipeline.llm
    if llm.lacks_key:
        label = llm.capabilities.label
        try:
            unreadable = get_secret_store().describe().get(llm.name, {}).get("unreadable", False)
        except SecretsUnreadable as exc:
            return str(exc)
        if unreadable:
            return f"The saved API key for {label} cannot be opened. Enter it again, or choose another model."
        return f"No API key for {label} is saved. Enter one, or choose another model."
    if llm.trouble:
        # One that does not pass by itself. The admin has no field that would change it.
        if llm.trouble.until is None and not llm.trouble.at_the_provider and fixed_chat_model() is not None:
            return f"{llm.trouble.what} {FIXED_WAY_OUT}"
        return f"{llm.trouble.what} {llm.trouble.way_out}"
    if pipeline.chat_model_missing:  # a hosted server without one: there is no Ollama to ask
        return None
    why = why_ollama_cannot(llm)
    return why and why[1]


@router.get("/active", response_model=ActiveModelResponse)
def active_model(
    pipeline=Depends(get_pipeline),
    runtime=Depends(get_runtime_config),
    request_id: str = Depends(get_request_id),
) -> ActiveModelResponse:
    """The model that is asked now, and why it cannot answer, if it cannot. Where the one saved
    in Settings could not be taken, that is still the one before it, and ``problem`` says why."""
    chat, problem = runtime.live.chat, None
    if pipeline.chat_model_problem is not None:
        problem = (
            f"The model saved here, {chat.model} from {get_provider_capabilities(chat.provider).label}, is not in use. "
            f"{pipeline.chat_model_problem} Once that is put right, choose it again."
        )
        chat = pipeline.llm.config
    location = None
    try:
        location = get_provider_capabilities(chat.provider).location.value
    except ProviderError:
        pass  # one this version does not know: the answer names it, and has no location
    return ActiveModelResponse(
        provider=chat.provider,
        model=getattr(pipeline.llm, "model", chat.model),
        base_url=chat.base_url,
        location=location,
        fixed=fixed_chat_model() is not None,
        problem=problem,
        cannot_answer=_cannot_answer(pipeline),
        request_id=request_id,
    )


@router.post("/select", response_model=ActiveModelResponse)
def select_model(
    req: SelectModelRequest,
    pipeline=Depends(get_pipeline),
    runtime=Depends(get_runtime_config),
    lock=Depends(get_ingest_lock),
    user=Depends(require_user_if_enabled),
    count: Count = Depends(count_later),
    request_id: str = Depends(get_request_id),
) -> ActiveModelResponse:
    """Switch the active chat model at runtime. Refused (409) where the server's environment fixes it.

    Persists the choice to the runtime config and hot-swaps the live provider
    on the pipeline — no restart. Serialized by the ingest lock so a model
    switch can't interleave with an in-flight ingestion's pipeline mutation.
    """
    chat = req.model_dump(exclude_none=True)  # Settings sends no address and no time limit
    if "base_url" in chat:
        chat["base_url"] = chat["base_url"].strip() or None
    # update_live validates (provider registered, ranges, address) and persists.
    new_live = runtime.update_live({"chat": chat})

    with lock:
        problem = apply_runtime_config(pipeline, runtime, rebuild_provider=True)
    if problem is not None:  # saved, but the model before it still answers
        raise problem

    try:
        get_metrics().model_switch_total.inc(req.provider, "chat")
    except Exception as exc:  # pragma: no cover
        logger.warning("The switch to another model could not be counted (%s)", type(exc).__name__)

    location = None
    try:
        location = get_provider_capabilities(req.provider).location.value
    except ProviderError:
        pass  # never here: update_live takes no provider this version does not know

    logger.info("Active chat model selected: %s/%s", req.provider, req.model)
    count(viewer_id(user), "setting_changed", kind="models")
    return ActiveModelResponse(
        provider=req.provider, model=req.model, base_url=new_live.chat.base_url,
        location=location, request_id=request_id,
    )
