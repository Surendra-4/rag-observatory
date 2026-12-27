"""
Model providers: one interface over local Ollama and hosted APIs.

Importing this package registers every built-in provider, so the factory can
resolve any of them by name.
"""

from src.providers.base import (
    ChatModelConfig,
    ConnectionStatus,
    CutShort,
    ModelKind,
    ModelNotFoundError,
    ModelProvider,
    ProviderAuthError,
    ProviderCapabilities,
    ProviderError,
    ProviderLocation,
    ProviderModel,
    ProviderUnavailableError,
    RerankerModelConfig,
    UnknownProviderError,
    UsedUpError,
)
from src.providers.registry import (
    get_provider_capabilities,
    is_registered,
    list_provider_capabilities,
    make_chat_provider,
    register_provider,
)
from src.providers.secrets import (
    SecretKeyMissing,
    SecretStore,
    SecretsUnreadable,
    get_secret_store,
    redact_secret,
    reset_secret_store,
)

# Imported for their self-registration side effects.
from src.providers import anthropic, gemini, ollama, openai_compat  # noqa: E402,F401  isort: skip

__all__ = [
    "ChatModelConfig",
    "ConnectionStatus",
    "CutShort",
    "ModelKind",
    "ModelNotFoundError",
    "ModelProvider",
    "ProviderAuthError",
    "ProviderCapabilities",
    "ProviderError",
    "ProviderLocation",
    "ProviderModel",
    "ProviderUnavailableError",
    "RerankerModelConfig",
    "SecretKeyMissing",
    "SecretStore",
    "SecretsUnreadable",
    "UnknownProviderError",
    "UsedUpError",
    "get_provider_capabilities",
    "get_secret_store",
    "is_registered",
    "list_provider_capabilities",
    "make_chat_provider",
    "redact_secret",
    "register_provider",
    "reset_secret_store",
]
