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
    # Vercel puts the caller's address in X-Forwarded-For, overwriting what was sent.
    "VFR_API__TRUSTED_PROXIES": "1",
    # Work still going when a response has gone may be paused and never finish,
    # so the password-reset mail is sent first.
    "VFR_AUTH__RESET_MAIL_BEFORE_RESPONSE": "true",
}.items():
    os.environ.setdefault(_name, _value)

# Preview builds, and `vercel dev`, are given the live site's DATABASE_URL, so
# they keep their tables in a schema of their own and never read or write the
# live data. Only an environment Vercel names gets one: where it names none,
# this is taken for the live site, which must stay where its data is.
if os.environ.get("VERCEL_ENV") in ("preview", "development"):
    os.environ.setdefault("VFR_DATABASE__SCHEMA_NAME", "preview")

from src.api.app import create_app  # noqa: E402

app = create_app()
