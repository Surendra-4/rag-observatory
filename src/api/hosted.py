"""
ASGI entry point for serverless hosting (Vercel).

Selects hosted mode: all state in the database, torch-free models, login
required. Real environment variables still win. Secrets have no defaults, so a
misconfigured deployment fails to start instead of running open.
"""

import os

for _name, _value in {
    "VFR_STORAGE": "database",
    "VFR_EMBEDDER__ENGINE": "onnx",
    "VFR_AUTH__REQUIRED": "true",
    "VFR_INGESTION__MAX_CHUNKS": "3000",
    "VFR_INGESTION__MAX_CHUNKS_PER_USER": "1000",
    "VFR_INGESTION__MAX_UPLOAD_BYTES": str(32 * 1024 * 1024),
    "VFR_LOGGING__FORMAT": "json",
}.items():
    os.environ.setdefault(_name, _value)

from src.api.app import create_app  # noqa: E402

app = create_app()
