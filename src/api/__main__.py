"""
Foolproof launcher: ``python -m src.api``.

The FastAPI app is factory-only (no import-time ``app`` instance, so importing
the module never triggers a model load). That means a bare
``uvicorn src.api.app:app`` fails with ``Attribute "app" not found``. This
entry point wraps the correct factory invocation and pulls host/port/reload
from ``Settings.api`` (overridable via ``RAG_API__*`` env vars), so users
don't have to remember the ``--factory`` flag.

All of ``.env`` in the project folder counts, ``DATABASE_URL`` and
``RAG_SECRET_KEY`` included. What the environment sets under the same name comes before it.

Equivalent explicit command:

    uvicorn src.api.app:create_app --factory --env-file .env --host 127.0.0.1 --port 8000
"""

from __future__ import annotations

import uvicorn

from src.config import PROJECT_ROOT, get_settings


def main() -> None:
    api = get_settings().api
    env_file = PROJECT_ROOT / ".env"
    uvicorn.run(
        "src.api.app:create_app",
        factory=True,
        host=api.host,
        port=api.port,
        reload=api.reload,
        # Loaded into the environment: some names are read from there, not through the settings.
        env_file=env_file if env_file.is_file() else None,
    )


if __name__ == "__main__":
    main()
