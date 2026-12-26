"""
The chat model that whoever runs the server has set in its environment.

``RAG_LLM__PROVIDER``, where it names an online provider, and ``RAG_LLM_KEY`` fix it
together, with ``RAG_LLM__MODEL`` for one of the provider's models. Whether it is fixed,
and to what, is decided here and nowhere else:

* ``RAGPipeline`` and the query expanders begin with it
* ``RuntimeConfigStore`` puts it in the place of the one that was saved, and lets nobody change it
* ``make_chat_provider`` gives it the key

What Settings has saved, keys included, stays as it is and is used again once the
environment no longer fixes a model. The key is read when a provider is made. It is
on no object here, and in nothing that this module returns but :func:`key_for`.
"""

from __future__ import annotations

import logging
from typing import Optional, Tuple

from src.config import LLMSettings, Settings, get_settings, llm_key
from src.providers.base import ChatModelConfig
from src.providers.registry import get_provider_capabilities, get_provider_class, list_provider_capabilities

#: What ``RAG_LLM__MODEL`` holds when nobody has set it: a model of Ollama's.
LOCAL_MODEL: str = LLMSettings.model_fields["model"].default


def fixed_chat_model(settings: Optional[Settings] = None) -> Optional[ChatModelConfig]:
    """The chat model that the environment fixes, at its provider's own address, or None."""
    if llm_key() is None:
        return None
    llm = (settings or get_settings()).llm
    if llm.provider is None or not get_provider_capabilities(llm.provider).requires_api_key:
        return None
    return ChatModelConfig(
        provider=llm.provider, model=_named(llm) or _first_model(llm.provider), request_timeout_s=llm.request_timeout_s,
    )


def key_for(config: ChatModelConfig) -> Optional[str]:
    """``RAG_LLM_KEY``, where it is the key for ``config``. It goes to the provider that it was
    given for, at that provider's own address, and nowhere else."""
    fixed = fixed_chat_model()
    return llm_key() if fixed is not None and config.provider == fixed.provider and not config.base_url else None


def _named(llm: LLMSettings) -> Optional[str]:
    """The model in ``RAG_LLM__MODEL``, or None where that is blank or still the local one."""
    name = llm.model.strip()
    return None if name in ("", LOCAL_MODEL) else name


def _first_model(provider: str) -> str:
    """The first model on the list that this version came with, which is what a provider without a key gives."""
    return get_provider_class(provider)(ChatModelConfig(provider=provider)).list_models()[0].id


def to_say_at_the_start(settings: Settings) -> Optional[Tuple[int, str]]:
    """What the log says of it when the server starts, with its level: which model is fixed, or
    what is missing for one to be. None where the environment holds nothing about it."""
    llm, has_key = settings.llm, llm_key() is not None
    fixed = fixed_chat_model(settings)
    if fixed is not None:
        label = get_provider_capabilities(fixed.provider).label
        first = "" if _named(llm) else f" RAG_LLM__MODEL names none, so it is the first that this version lists for {label}."
        return logging.INFO, (
            f"The chat model is set in the server's environment: {fixed.model} from {label}. Settings cannot change it.{first}"
        )
    online = ", ".join(provider.name for provider in list_provider_capabilities() if provider.requires_api_key)
    as_before = "so the environment sets no chat model and the one in Settings is used."
    if has_key and llm.provider is None:
        return logging.WARNING, f"RAG_LLM_KEY is set, but RAG_LLM__PROVIDER is not, {as_before} It can be one of {online}."
    if has_key:
        return logging.WARNING, (
            f"RAG_LLM_KEY is set, but RAG_LLM__PROVIDER names one that takes no key, {as_before} It can be one of {online}."
        )
    if llm.provider is not None and get_provider_capabilities(llm.provider).requires_api_key:
        return logging.WARNING, f"RAG_LLM__PROVIDER is set, but RAG_LLM_KEY is not, {as_before}"
    return None
