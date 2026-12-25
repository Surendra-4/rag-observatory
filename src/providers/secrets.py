"""
Backend-only secret storage for online-provider API keys.

Security contract (enforced by tests):

* Keys are persisted **server-side only** — never returned to the frontend,
  never written to ``localStorage``. The API exposes only ``configured: bool``
  plus a redacted hint (last 4 chars).
* At-rest encryption via ``cryptography.Fernet`` when available. The key comes
  from ``$RAG_SECRET_KEY`` (a urlsafe-base64 Fernet key) or, failing that, an
  auto-generated keyfile (``0600``) beside the store. Where there are both, new
  values are encrypted with ``$RAG_SECRET_KEY``, and those that were saved with
  the keyfile are still read with it. If ``cryptography`` is
  not installed we degrade to an obfuscated-but-unencrypted file (``0600``)
  and log a one-time warning — the platform still works locally.
* Values are never logged. :func:`redact_secret` is the only thing that turns
  a key into a printable string, and it always masks.

File format (JSON)::

    {"version": 1, "encrypted": true, "secrets": {"openai": "<token>", ...}}

where ``<token>`` is Fernet ciphertext (encrypted) or base64 (fallback).
"""

from __future__ import annotations

import base64
import stat
import threading
from pathlib import Path
from typing import Any, Dict, Optional

from src.logging_setup import get_logger

logger = get_logger(__name__)

SECRETS_VERSION = 1
_OBFUSCATION_WARNED = False


def redact_secret(value: Optional[str]) -> str:
    """Turn a secret into a safe, printable hint. Always masks the body."""
    if not value:
        return "<unset>"
    if len(value) <= 4:
        return "****"
    return f"****{value[-4:]}"


def _restrict_perms(path: Path) -> None:
    """Best-effort chmod to owner-only (0600). No-op on platforms w/o chmod."""
    try:
        path.chmod(stat.S_IRUSR | stat.S_IWUSR)
    except (OSError, NotImplementedError) as exc:  # pragma: no cover - platform dependent
        logger.warning("Others on this machine may be able to read %s: its mode could not be set (%s)", path, type(exc).__name__)


class SecretKeyMissing(RuntimeError):
    """API keys are kept in the database, and this server has no key to encrypt them with."""

    def __init__(self) -> None:
        super().__init__(
            "RAG_SECRET_KEY is not set on this server, so the API keys of chat models cannot be saved or read. "
            "Whoever runs the server can set it in the server's environment and start it again. "
            'This makes a key: python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"'
        )


class SecretsUnreadable(RuntimeError):
    """The saved API keys could not be read, which is not the same as there being none."""


class SecretStore:
    """Thread-safe, file-backed store for provider API keys.

    Parameters
    ----------
    path:
        JSON file to persist to. Defaults to ``<project_root>/var/secrets.json``.
    key_path:
        Where the Fernet keyfile lives, which encrypts when ``$RAG_SECRET_KEY`` is unset.
        Defaults to ``<path>.key``.
    """

    def __init__(self, path: Optional[Path] = None, key_path: Optional[Path] = None):
        from src.config import get_settings
        from src.state import SECRETS, DatabaseState, FileState, State

        settings = get_settings()
        in_database = path is None and settings.storage == "database"
        self.path = Path(path) if path else Path(settings.app.project_root) / "var" / "secrets.json"
        self._state: State = DatabaseState(SECRETS) if in_database else FileState(self.path, private=True)
        self.key_path = Path(key_path) if key_path else self.path.with_suffix(".key")
        self._lock = threading.RLock()
        self._fernet = self._init_fernet()
        # In-memory mirror of the on-disk secrets map (plaintext values).
        self._cache: Dict[str, str] = {}
        # Those that do not open, as they are stored: with the right key they would.
        self._unopened: Dict[str, str] = {}
        self._load()

    # ------------------------------------------------------------------ #
    # Crypto setup
    # ------------------------------------------------------------------ #

    @property
    def encrypted(self) -> bool:
        return self._fernet is not None

    def _init_fernet(self):
        """Return a Fernet instance or ``None`` if encryption is unavailable."""
        try:
            from cryptography.fernet import Fernet, MultiFernet
        except Exception:
            global _OBFUSCATION_WARNED
            if not _OBFUSCATION_WARNED:
                logger.warning(
                    "cryptography not installed — API keys will be stored "
                    "obfuscated but NOT encrypted. Install `cryptography` for "
                    "at-rest encryption."
                )
                _OBFUSCATION_WARNED = True
            return None

        ours = Fernet(self._resolve_fernet_key(Fernet))
        earlier = self._earlier_key(Fernet)
        # The first encrypts, and each is tried on what is stored.
        return MultiFernet([ours] if earlier is None else [ours, earlier])

    def _earlier_key(self, Fernet) -> Any:
        """The key in the keyfile, where ``$RAG_SECRET_KEY`` has taken its place: what was saved
        before that opens with no other."""
        from src.config import secret_key

        if not secret_key() or self._state.shared or not self.key_path.exists():
            return None
        try:
            return Fernet(self.key_path.read_bytes().strip())
        except (OSError, ValueError) as exc:
            logger.warning("The key file %s cannot be used (%s). API keys saved with it do not open.", self.key_path, type(exc).__name__)
            return None

    def _resolve_fernet_key(self, Fernet) -> bytes:
        """Resolve a Fernet key from env, else a persisted keyfile, else new."""
        from src.config import secret_key

        env_key = secret_key()
        if env_key:
            return env_key.encode("utf-8")

        if self._state.shared:
            raise SecretKeyMissing()
        if self.key_path.exists():
            return self.key_path.read_bytes().strip()

        # Generate and persist a fresh key with restrictive perms.
        key = Fernet.generate_key()
        self.key_path.parent.mkdir(parents=True, exist_ok=True)
        self.key_path.write_bytes(key)
        _restrict_perms(self.key_path)
        logger.info("Generated new secret-store encryption key at %s", self.key_path)
        return key

    # ------------------------------------------------------------------ #
    # Encode/decode a single value
    # ------------------------------------------------------------------ #

    def _encode(self, plaintext: str) -> str:
        raw = plaintext.encode("utf-8")
        if self._fernet is not None:
            return self._fernet.encrypt(raw).decode("ascii")
        # Fallback: base64 obfuscation (NOT security; just not plaintext-on-disk).
        return base64.b64encode(raw).decode("ascii")

    def _decode(self, provider: str, token: str) -> Optional[str]:
        try:
            if self._fernet is not None:
                return self._fernet.decrypt(token.encode("ascii")).decode("utf-8")
            return base64.b64decode(token.encode("ascii")).decode("utf-8")
        except Exception as exc:
            # A key rotation or corrupted entry — go on without it rather than crash.
            logger.warning(
                "The saved API key of %s does not open (%s): it was saved with another RAG_SECRET_KEY, or changed since. "
                "It is left as it is; the admin can enter it again.", provider, type(exc).__name__,
            )
            return None

    # ------------------------------------------------------------------ #
    # Persistence
    # ------------------------------------------------------------------ #

    def _load(self) -> None:
        """Read the saved keys. Raises where they cannot be read: taken for none at
        all, the next key to be saved would be written over them."""
        with self._lock:
            try:
                stored = (self._state.read() or {}).get("secrets", {})
            except Exception as exc:
                if self._state.shared:
                    logger.error("The saved API keys could not be read from the database (%s)", type(exc).__name__)
                    raise SecretsUnreadable(
                        "The saved API keys of chat models could not be read just now. Try again in a minute."
                    ) from exc
                logger.error("The saved API keys could not be read from %s (%s)", self.path, type(exc).__name__)
                raise SecretsUnreadable(
                    f"The file with the saved API keys of chat models, {self.path.name}, cannot be read. Whoever runs the "
                    "server can put it right, or move it away and start again: the keys then have to be entered again."
                ) from exc
            self._cache, self._unopened = {}, {}
            for provider, token in stored.items():
                value = self._decode(provider, token)
                if value is not None:
                    self._cache[provider] = value
                else:
                    self._unopened[provider] = token

    def _refresh(self) -> None:
        """Another instance may have changed a key stored in the database."""
        if self._state.shared:
            self._load()

    def _persist(self) -> None:
        self._state.write({
            "version": SECRETS_VERSION,
            "encrypted": self.encrypted,
            "secrets": {**self._unopened, **{p: self._encode(v) for p, v in self._cache.items()}},
        })

    # ------------------------------------------------------------------ #
    # Public API
    # ------------------------------------------------------------------ #

    def set_secret(self, provider: str, value: str) -> None:
        if not provider:
            raise ValueError("provider name is required")
        # A key pasted with a stray newline or space would fail every request.
        value = (value or "").strip()
        if not value:
            raise ValueError("The API key is empty.")
        with self._lock:
            self._refresh()
            self._cache[provider] = value
            self._unopened.pop(provider, None)
            self._persist()
        logger.info("Stored API key for provider=%s", provider)

    def get_secret(self, provider: str) -> Optional[str]:
        with self._lock:
            self._refresh()
            value = self._cache.get(provider)
        if value is None:
            return None
        # Also for keys saved before they were stripped on the way in.
        return value.strip() or None

    def delete_secret(self, provider: str) -> bool:
        with self._lock:
            self._refresh()
            existed = provider in self._cache or provider in self._unopened
            self._cache.pop(provider, None)
            self._unopened.pop(provider, None)
            if existed:
                self._persist()
        if existed:
            logger.info("Deleted API key for provider=%s", provider)
        return existed

    def describe(self) -> Dict[str, Dict[str, Any]]:
        """Frontend-safe view: which providers are configured + a redacted hint,
        and which have a key that does not open (``unreadable``).

        NEVER returns the raw key. This is the only thing the API surfaces.
        """
        with self._lock:
            self._refresh()
            return {
                **{provider: {"configured": False, "unreadable": True} for provider in self._unopened},
                **{
                    provider: {"configured": True, "hint": redact_secret(value)}
                    for provider, value in self._cache.items()
                },
            }


# --------------------------------------------------------------------------- #
# Process-wide singleton
# --------------------------------------------------------------------------- #

_STORE: Optional[SecretStore] = None
_STORE_LOCK = threading.Lock()


def get_secret_store() -> SecretStore:
    """Return the process-wide SecretStore singleton."""
    global _STORE
    if _STORE is None:
        with _STORE_LOCK:
            if _STORE is None:
                _STORE = SecretStore()
    return _STORE


def reset_secret_store() -> None:
    """Drop the singleton — primarily for tests that use a temp path."""
    global _STORE
    with _STORE_LOCK:
        _STORE = None
