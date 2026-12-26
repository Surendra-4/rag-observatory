"""
ASGI entry point for serverless hosting (Vercel).

Selects hosted mode: all state in the database, torch-free models, login
required. Real environment variables still win, under their old names too. Secrets
have no defaults, so a misconfigured deployment fails to start instead of running
open.
"""

import gc
import os

# A start makes 165,000 objects and hardly any garbage, and looking for some in them
# over and over took a seventh of its processor time. src.api.app turns this on again when
# the app is ready.
gc.disable()

from src.config import set_default  # noqa: E402

for _name, _value in {
    "RAG_STORAGE": "database",
    "RAG_EMBEDDER__ENGINE": "onnx",
    "RAG_AUTH__REQUIRED": "true",
    "RAG_INGESTION__MAX_CHUNKS": "3000",
    "RAG_INGESTION__MAX_CHUNKS_PER_USER": "1000",
    "RAG_INGESTION__MAX_UPLOAD_BYTES": str(32 * 1024 * 1024),
    # A request may take 300 seconds in all, and the function has 2 GB, of which the server itself uses some.
    "RAG_INGESTION__READ_SECONDS": "60",
    "RAG_INGESTION__READ_MEMORY_MB": "768",
    "RAG_LOGGING__FORMAT": "json",
    # Vercel puts the caller's address in X-Forwarded-For, overwriting what was sent.
    "RAG_API__TRUSTED_PROXIES": "1",
    # Work still going when a response has gone may be paused and never finish,
    # so the password-reset mail is sent first.
    "RAG_AUTH__RESET_MAIL_BEFORE_RESPONSE": "true",
    # Pipelines of one's own, should they be turned on (RAG_PIPELINES__ENABLED). The plan has 4 hours of processor time a
    # month, and 1,000 passages take a minute and a half of it.
    "RAG_PIPELINES__PER_ACCOUNT": "5",
    "RAG_PIPELINES__SETS_PER_ACCOUNT": "2",
    "RAG_PIPELINES__PASSAGES_PER_SET": "2000",
    "RAG_PIPELINES__PASSAGES_PER_ACCOUNT_PER_DAY": "1000",
    "RAG_PIPELINES__PASSAGES_PER_DAY": "1500",
    "RAG_PIPELINES__UNUSED_DAYS": "30",
    "RAG_PIPELINES__EXTRA_MODELS": "1",
    "RAG_PIPELINES__MOST_CALLS": "3",
    # What the provider of the chat model allows for everyone together, until its replies say otherwise.
    "RAG_CHAT_BUDGET__CALLS_PER_DAY": "100",
    "RAG_CHAT_BUDGET__TOKENS_PER_DAY": "200000",
    "RAG_CHAT_BUDGET__CALLS_PER_MINUTE": "10",
    "RAG_CHAT_BUDGET__TOKENS_PER_MINUTE": "8000",
    "RAG_CHAT_BUDGET__QUESTIONS_PER_ACCOUNT_PER_DAY": "30",
    "RAG_CHAT_BUDGET__MEASURING_PER_ACCOUNT_PER_DAY": "10",
}.items():
    set_default(_name, _value)

# Preview builds, and `vercel dev`, are given the live site's DATABASE_URL, so
# they keep their tables in a schema of their own and never read or write the
# live data. Only an environment Vercel names gets one: where it names none,
# this is taken for the live site, which must stay where its data is.
if os.environ.get("VERCEL_ENV") in ("preview", "development"):
    set_default("RAG_DATABASE__SCHEMA_NAME", "preview")

from src.api.app import create_app  # noqa: E402

app = create_app()
