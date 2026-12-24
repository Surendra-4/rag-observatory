"""
FastAPI app factory for the RAG Observatory.

Usage::

    # Programmatic
    from src.api import create_app
    app = create_app()

    # Via uvicorn
    uvicorn src.api.app:app --host 127.0.0.1 --port 8000

The factory:

1. Instantiates a single :class:`RAGPipeline` on app.state at startup —
   models load once per process and are shared across all requests.
2. Registers CORS, correlation-ID, and timing middleware.
3. Registers structured-error handlers (see :mod:`src.api.errors`).
4. Mounts all route modules under the ``/api/v1/`` prefix.

For tests, callers can construct an app without auto-initializing a
pipeline (``init_pipeline=False``) and inject one via dependency override.
"""

from __future__ import annotations

import threading
import time
from contextlib import asynccontextmanager
from typing import Any, Optional

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from src.api import ratelimit
from src.api.dependencies import get_current_user, require_admin_if_enabled, require_user_if_enabled
from src.api.errors import register_error_handlers
from src.api.middleware import CorrelationIdMiddleware, TimingMiddleware
from src.config import Settings, get_settings
from src.logging_setup import configure_from_settings, get_logger

logger = get_logger(__name__)


def _build_lifespan(settings: Settings, init_pipeline: bool):
    """Return an async lifespan context manager bound to the chosen settings."""

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        configure_from_settings(settings)
        app.state.started_at = time.monotonic()
        app.state.app_name = settings.app.name
        app.state.app_version = settings.app.version
        app.state.ingest_lock = threading.Lock()
        app.state.settings = settings

        if settings.database.encrypt_passages and settings.storage != "database":
            logger.warning(
                "VFR_DATABASE__ENCRYPT_PASSAGES is on, but files are kept on this machine's disk (VFR_STORAGE=local), "
                "where it does nothing. Encrypt the disk instead, or use VFR_STORAGE=database."
            )
        if settings.storage == "local":  # both need a lasting disk and process
            from src.indexing import IndexManager
            from src.jobs import JobRegistry

            app.state.index_manager = IndexManager()
            try:
                # A build cut short by the last stop may hold text deleted meanwhile.
                app.state.index_manager.remove_condemned_folders()
            except Exception as exc:  # the server must still start
                logger.warning("Could not clear index folders left by writes cut short: %s", exc)
            app.state.job_registry = JobRegistry()
            _wire_job_metrics(app.state.job_registry)

        # A database setting that cannot work stops the start (building the
        # engine does not connect). Creating the tables is best-effort: a DB
        # outage must not block the rest of the service from starting.
        from src.auth.signups import forget_ended
        from src.db.session import get_engine, init_db, session_scope

        get_engine()
        try:
            init_db()
            with session_scope() as db:
                forget_ended(db)  # nobody may sign up again for a long time
        except Exception as exc:  # pragma: no cover - defensive
            logger.warning("DB init skipped/failed: %s", exc)

        if init_pipeline:
            # Lazy import — keeps app construction cheap during test setup
            # where callers always override the pipeline via DI.
            from src.api.sync import InstanceSync, apply_runtime_config
            from src.rag_pipeline import RAGPipeline
            from src.runtime_config import RuntimeConfigStore

            logger.info("Initializing RAGPipeline for HTTP service…")
            app.state.pipeline = RAGPipeline(settings=settings)
            # None on the hosted site, which has no named indexes.
            app.state.pipeline.index_manager = getattr(app.state, "index_manager", None)
            app.state.runtime_config = RuntimeConfigStore(settings=settings)
            apply_runtime_config(app.state.pipeline, app.state.runtime_config)
            if settings.storage == "database":
                app.state.sync = InstanceSync(
                    app.state.pipeline, app.state.runtime_config, app.state.ingest_lock,
                )
            logger.info("Pipeline ready (backend=%s, cache=%s)",
                        settings.vector_store.backend,
                        settings.cache.backend)
        else:
            app.state.pipeline = None
            app.state.runtime_config = None

        try:
            yield
        finally:
            logger.info("FastAPI app shutting down")
            jr = getattr(app.state, "job_registry", None)
            if jr is not None:
                jr.shutdown(wait=False)

    return lifespan


def _wire_job_metrics(job_registry) -> None:
    """Record terminal job outcomes into the metrics registry (bounded labels)."""
    def _hook(job) -> None:
        try:
            from src.observability import get_metrics

            m = get_metrics()
            m.index_jobs_total.inc(job.type, job.status.value)
            # Per-recipe build metrics — index_type is a fixed recipe enum, so
            # cardinality stays bounded (never the unbounded index name).
            if job.type == "index_build" and isinstance(job.result, dict):
                itype = str(job.result.get("index_type", "unknown"))
                m.index_builds_total.inc(itype, job.status.value)
                if job.started_at and job.finished_at:
                    m.index_build_duration_ms.observe(
                        itype, value=(job.finished_at - job.started_at) * 1000
                    )
        except Exception:  # pragma: no cover - metrics must never break jobs
            pass

    job_registry.set_metrics_hook(_hook)


def create_app(
    settings: Optional[Settings] = None,
    init_pipeline: bool = True,
) -> FastAPI:
    """
    Construct and return the FastAPI app.

    Args:
        settings: pre-built Settings. Default = singleton from get_settings().
        init_pipeline: whether to construct a RAGPipeline on startup.
            Set to False in tests that inject their own via DI override.
    """
    resolved = settings or get_settings()

    app = FastAPI(
        title=resolved.app.name,
        version=resolved.app.version,
        description="Local-first hybrid retrieval RAG platform.",
        lifespan=_build_lifespan(resolved, init_pipeline),
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=resolved.api.cors_origins,
        allow_methods=["*"],
        allow_headers=["*"],
        allow_credentials=True,
    )
    # Order matters: correlation ID must run before timing so timing logs include it.
    app.add_middleware(TimingMiddleware)
    app.add_middleware(CorrelationIdMiddleware)

    register_error_handlers(app)
    app.add_exception_handler(ratelimit.TooManyRequests, ratelimit.refusal)

    # Routes — local imports keep the public package surface minimal.
    from src.api.routes import (
        account,
        admin,
        ask,
        auth,
        cache,
        conversations,
        documents,
        health,
        indexes,
        ingest,
        jobs,
        models,
        observability,
        search,
        status,
        uploads,
    )
    from src.api.routes import config as config_routes

    app.include_router(health.router)
    # First, so its /auth/logout answers and /auth/{provider} does not take its paths.
    app.include_router(account.router, prefix="/api/v1")
    app.include_router(auth.router, prefix="/api/v1")
    # Access control lives here, so a new route is never open by accident. Single
    # admin-only routes inside the member routers declare it themselves. Rate
    # limits for what costs money or fills the server follow the guard.
    routers: list[tuple[Any, ...]] = [
        (status.router, require_user_if_enabled),
        (ingest.router, require_user_if_enabled, ratelimit.adding),
        (uploads.router, require_user_if_enabled, ratelimit.adding),
        (search.router, require_user_if_enabled, ratelimit.searches),
        (ask.router, require_user_if_enabled, ratelimit.questions),
        (conversations.router, get_current_user, ratelimit.conversations),
        (cache.router, require_user_if_enabled),
        (documents.router, require_user_if_enabled),
        (observability.router, require_user_if_enabled),
        (admin.router, require_admin_if_enabled),
        (models.router, require_admin_if_enabled),
        (config_routes.router, require_admin_if_enabled),
    ]
    if resolved.storage == "local":
        routers += [(indexes.router, require_admin_if_enabled), (jobs.router, require_admin_if_enabled)]
    for router, *guards in routers:
        app.include_router(router, prefix="/api/v1", dependencies=[Depends(guard) for guard in guards])

    return app


# NOTE: We deliberately do NOT expose a module-level ``app = create_app()``.
# Constructing the pipeline at import time would pay the model-load cost
# during test imports and other read-the-module-and-leave scenarios.
# For uvicorn, use the factory entry point::
#
#     uvicorn --factory src.api.app:create_app --host 127.0.0.1 --port 8000
