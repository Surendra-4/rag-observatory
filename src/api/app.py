"""
FastAPI app factory for the RAG Observatory.

Usage::

    # From a shell: with the host and port of the settings, and everything in .env
    python -m src.api

    # Via uvicorn
    uvicorn --factory src.api.app:create_app --env-file .env --host 127.0.0.1 --port 8000

    # Programmatic
    from src.api import create_app
    app = create_app()

There is no ``app`` in this module: constructing the pipeline at import time
would pay the model-load cost during test imports and other read-the-module-
and-leave scenarios.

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

import asyncio
import gc
import platform
import threading
import time
from contextlib import asynccontextmanager
from functools import partial
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import Depends, FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from src import failures, newsletter, usage, where_offered
from src.api import ratelimit
from src.api.dependencies import (
    get_current_user,
    get_request_id,
    require_admin_if_enabled,
    require_site_admin,
    require_user_if_enabled,
)
from src.api.errors import register_error_handlers
from src.api.middleware import (
    AsksOnce,
    CorrelationIdMiddleware,
    FailuresMiddleware,
    StrangersSendLittle,
    TimingMiddleware,
    WhereFrom,
)
from src.api.schemas import ErrorResponse, Spent, SpentCall, SpentCost, SpentStage
from src.config import OLD_PREFIX, PREFIX, Settings, get_settings, given_in, old_names_in_use
from src.logging_setup import configure_from_settings, get_logger, why_not
from src.pipelines import spec
from src.pipelines.contracts import Refused
from src.providers.environment import to_say_at_the_start

logger = get_logger(__name__)

#: How long a server that stops waits for its last write to the database.
WRITE_OUT_S = 5.0


def _build_lifespan(settings: Settings, init_pipeline: bool):
    """Return an async lifespan context manager bound to the chosen settings."""

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        configure_from_settings(settings)
        logger.info("Starting on Python %s", platform.python_version())
        app.state.started_at = time.monotonic()
        app.state.app_name = settings.app.name
        app.state.app_version = settings.app.version
        app.state.ingest_lock = threading.Lock()
        app.state.settings = settings

        old_names = old_names_in_use()
        if old_names:
            logger.info(
                "These settings are still read from their old names: %s. Names begin with %s now instead of %s; "
                "where both are given, the new one counts.", ", ".join(old_names), PREFIX, OLD_PREFIX,
            )
        for said in (to_say_at_the_start(settings), where_offered.to_say_at_the_start()):
            if said:
                logger.log(*said)
        if settings.database.encrypt_passages and settings.storage != "database":
            logger.warning(
                "RAG_DATABASE__ENCRYPT_PASSAGES is on, but files are kept on this machine's disk (RAG_STORAGE=local), "
                "where it does nothing. Encrypt the disk instead, or use RAG_STORAGE=database."
            )
        if settings.storage == "local":  # both need a lasting disk and process
            from src.indexing import IndexManager
            from src.indexing.benchmark import remove_leftovers
            from src.jobs import JobRegistry

            app.state.index_manager = IndexManager()
            try:
                # A build cut short by the last stop may hold text deleted meanwhile.
                app.state.index_manager.remove_condemned_folders()
                remove_leftovers(settings.app.project_root / "var" / "benchmarks")
            except Exception as exc:  # the server must still start
                logger.warning("Could not clear index folders left by writes cut short: %s", why_not(exc))
            app.state.job_registry = JobRegistry()
            _wire_job_metrics(app.state.job_registry)

        # A database setting that cannot work stops the start (building the
        # engine does not connect). Creating the tables is best-effort: a DB
        # outage must not block the rest of the service from starting. What fails
        # here is tried again by the requests that need the database.
        from src.db.session import get_engine, prepare

        get_engine()
        if settings.storage == "local":
            _say_what_is_in_use(settings)
        prepare(_make_tables_and_sweep)
        every_day = asyncio.create_task(_forget_old_usage_every_day())

        if init_pipeline:
            # Lazy import — keeps app construction cheap during test setup
            # where callers always override the pipeline via DI.
            from src.api.sync import InstanceSync, apply_runtime_config
            from src.providers import SecretsUnreadable
            from src.rag_pipeline import RAGPipeline
            from src.runtime_config import RuntimeConfigStore

            logger.info("Initializing RAGPipeline for HTTP service…")
            app.state.pipeline = RAGPipeline(settings=settings)
            if settings.storage == "database":
                _note_who_made_the_vectors(app.state.pipeline)
            # None on the hosted site, which has no named indexes.
            app.state.pipeline.index_manager = getattr(app.state, "index_manager", None)
            app.state.runtime_config = RuntimeConfigStore(settings=settings)
            problem = apply_runtime_config(app.state.pipeline, app.state.runtime_config)
            if settings.storage == "database":
                app.state.sync = InstanceSync(
                    app.state.pipeline, app.state.runtime_config, app.state.ingest_lock,
                    settings_taken=not isinstance(problem, SecretsUnreadable),
                )
            logger.info("Pipeline ready (backend=%s, cache=%s)",
                        settings.vector_store.backend,
                        app.state.pipeline.cache.backend_name)  # not the setting: Redis may have been away
        else:
            app.state.pipeline = None
            app.state.runtime_config = None

        if not gc.isenabled():  # src.api.hosted turned it off for the start
            gc.freeze()  # what is here now stays: not to be gone through, now or later
            gc.enable()
        try:
            yield
        finally:
            logger.info("FastAPI app shutting down")
            every_day.cancel()
            jr = getattr(app.state, "job_registry", None)
            if jr is not None:
                jr.shutdown(wait=False)
            await _write_out_what_waits()

    return lifespan


def _say_what_is_in_use(settings: Settings) -> None:
    """Which database and which key, and where they are named. A line in ``.env`` is enough to
    change them, and what was saved without it seems to be gone then."""
    from src.db.session import accounts_left_aside, get_engine

    url, named = get_engine().url, given_in("DATABASE_URL")
    logger.info(
        "Accounts and conversations are kept in %s, as %s says.",
        f"the file {url.database}" if url.get_backend_name() == "sqlite" else f"a {url.get_backend_name()} database",
        f"DATABASE_URL in {named}" if named else f"{PREFIX}DATABASE__URL (or its default)",
    )
    aside = accounts_left_aside()
    if aside:
        logger.warning(
            "There are accounts in %s too, and they are not in use: DATABASE_URL in %s names another database. "
            "To go on with them, take DATABASE_URL out and start again.", aside, named,
        )
    key_file = Path(settings.app.project_root) / "var" / "secrets.key"
    key_from = given_in(f"{PREFIX}SECRET_KEY") or given_in(f"{OLD_PREFIX}SECRET_KEY")
    if key_from:
        logger.info(
            "Conversations and the API keys of chat models are encrypted with %sSECRET_KEY from %s.%s", PREFIX, key_from,
            f" API keys saved without it are read with {key_file}." if key_file.is_file() else "",
        )
    else:
        logger.info(
            "The API keys of chat models are encrypted with the key in %s. Conversations are not encrypted: "
            "%sSECRET_KEY is not set.", key_file, PREFIX,
        )


def _make_tables_and_sweep() -> None:
    from src.auth.signups import forget_ended
    from src.db.session import init_db, session_scope
    from src.newsletter import sweeps

    init_db()
    with session_scope() as db:
        forget_ended(db)  # nobody may sign up again for a long time
        failures.forget_old(db)
        sweeps.forget_old(db)  # also where new findings by mail are off now: they may have been on
    usage.forget_old()


def _note_who_made_the_vectors(pipeline: Any) -> None:
    """The pipeline has just tried whether the passages that do not say which embedding
    model made their vectors go with the current one. The next start need not."""
    retriever = pipeline.hybrid_retriever
    if retriever is None:
        return  # nothing is stored, or it cannot be served: nothing was tried
    try:
        pipeline.vector_store.note_model(pipeline.embedder.model_name, retriever.words_only)
    except Exception as exc:
        logger.info("Which model made the vectors could not be noted; the next start tries again (%s)", type(exc).__name__)


async def _write_out_what_waits() -> None:
    """The pages that visitors opened since something was last written, which are only in memory, and
    what failed while the database was away. On a thread that ends with the process: a database that
    is away does not hold the stop up."""

    def write() -> None:
        usage.write_out()
        failures.write_out(stopping=True)

    writing = threading.Thread(target=write, daemon=True)
    writing.start()
    await run_in_threadpool(writing.join, WRITE_OUT_S)


async def _forget_old_usage_every_day() -> None:
    """For a server that runs for long: one that starts looks for itself."""
    from src.newsletter import sweeps

    while True:
        await asyncio.sleep(usage.SWEEP_EVERY_S)
        await run_in_threadpool(usage.forget_old)
        await run_in_threadpool(failures.forget_old_now)
        await run_in_threadpool(sweeps.run_now)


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
        except Exception as exc:  # pragma: no cover - metrics must never break jobs
            logger.warning("Job %s could not be counted (%s)", job.id, type(exc).__name__)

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
        description="A place to study retrieval-augmented generation (RAG) on your own files: ask questions, and open "
                    "every step from file to answer.",
        lifespan=_build_lifespan(resolved, init_pipeline),
    )

    app.add_middleware(AsksOnce)  # the first is the innermost: the others see its answers
    app.add_middleware(StrangersSendLittle)
    app.add_middleware(WhereFrom)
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
    app.add_middleware(FailuresMiddleware)

    register_error_handlers(app)
    app.add_exception_handler(ratelimit.TooManyRequests, ratelimit.refusal)
    app.add_exception_handler(where_offered.NotOffered, refused)  # also where there are no pipelines

    # Routes — local imports keep the public package surface minimal.
    from src.api.routes import (
        account,
        admin,
        admin_view,
        ask,
        auth,
        cache,
        conversations,
        documents,
        health,
        ingest,
        lab,
        models,
        observability,
        search,
        status,
        study,
        uploads,
    )
    from src.api.routes import config as config_routes
    from src.api.routes import failures as failure_routes
    from src.api.routes import usage as usage_routes

    app.include_router(health.router)
    # First, so its /auth/logout answers and /auth/{provider} does not take its paths.
    app.include_router(account.router, prefix="/api/v1")
    app.include_router(auth.router, prefix="/api/v1")
    # Its routes say who may use them: anyone, the account itself, or the admin.
    app.include_router(usage_routes.router, prefix="/api/v1")
    app.include_router(failure_routes.router, prefix="/api/v1")
    if resolved.pipelines.enabled:
        # Loaded only here: without them the server is what it was. Each router is filled in by one package. They come
        # before the others, since GET /documents/copies is no document. All of it belongs to an account, so it takes
        # one also on a server that asks nobody to sign in.
        from src.api.routes import budget, copies, cut, evaluate, export, pipelines, test_sets

        app.add_exception_handler(Refused, refused)
        for router in (copies.router, pipelines.router, cut.router, export.router, budget.router, test_sets.router, evaluate.router):
            app.include_router(router, prefix="/api/v1", dependencies=[Depends(get_current_user)])
    else:
        app.openapi = partial(_described_without_pipelines, app)  # type: ignore[method-assign]
    from src.api.routes import newsletter as newsletter_routes

    # Always there: a mail that was sent has to be able to stop the mails, whatever the settings are by then.
    app.include_router(newsletter_routes.stop_router, prefix="/api/v1")
    # The mail service's notices, where their signing secret is set and whether or not the feature is on: a sign-up that is
    # there has to be stoppable. Else the path is none, like any other that is not there.
    if resolved.newsletter.events_secret:
        app.add_exception_handler(Refused, refused)
        app.include_router(newsletter_routes.events_router, prefix="/api/v1")
    if newsletter.is_on(resolved):  # else nothing more of it is there
        from src.api.routes import admin_newsletter

        app.add_exception_handler(Refused, refused)  # also where there are no pipelines
        app.include_router(newsletter_routes.router, prefix="/api/v1")  # each route says who may use it
        app.include_router(admin_newsletter.router, prefix="/api/v1", dependencies=[Depends(require_site_admin)])
    # Access control lives here, so a new route is never open by accident. Single
    # admin-only routes inside the member routers declare it themselves. Rate
    # limits for what costs money or fills the server follow the guard.
    routers: list[tuple[Any, ...]] = [
        (status.router, require_user_if_enabled),
        (ingest.router, require_user_if_enabled, ratelimit.adding),
        (uploads.router, require_user_if_enabled, ratelimit.adding),
        (search.router, require_user_if_enabled, ratelimit.searches),
        (lab.router, require_user_if_enabled),  # /lab/embed counts as searches: see its route
        # Where the chat model is not offered, a question is refused before it is counted (src/where_offered.py).
        (ask.router, require_user_if_enabled, where_offered.answers_here, ratelimit.questions),
        (conversations.router, get_current_user, ratelimit.conversations),
        (cache.router, require_user_if_enabled),
        (documents.router, require_user_if_enabled),
        (study.router, require_user_if_enabled),
        (observability.router, require_user_if_enabled),
        (admin.router, require_admin_if_enabled),
        (admin_view.router, require_site_admin),
        (models.router, require_admin_if_enabled),
        (config_routes.router, require_admin_if_enabled),
    ]
    if resolved.storage == "local":
        from src.api.routes import indexes, jobs

        routers += [(indexes.router, require_admin_if_enabled), (jobs.router, require_admin_if_enabled)]
    for router, *guards in routers:
        app.include_router(router, prefix="/api/v1", dependencies=[Depends(guard) for guard in guards])

    return app


def _described_without_pipelines(app: FastAPI) -> Dict[str, Any]:
    """``/openapi.json`` of a server without pipelines. The fields that are for them leave themselves out
    (``OfPipelines`` in src/api/schemas.py), and here go the models that would stay behind with nothing that uses them."""
    described = FastAPI.openapi(app)
    of_pipelines = [Spent, SpentCall, SpentCost, SpentStage, *(model for model in vars(spec).values() if isinstance(model, type))]
    for model in of_pipelines:
        described["components"]["schemas"].pop(model.__name__, None)
    return described


async def refused(request: Request, exc: Exception) -> JSONResponse:
    """Something of a pipeline that is not done, in the app's usual error shape: see ``Refused``."""
    assert isinstance(exc, Refused)
    if exc.status >= 500:
        failures.note(request, exc, exc.code)
    body = ErrorResponse(code=exc.code, message=exc.message, details=exc.details, request_id=get_request_id(request))
    wait = (exc.details or {}).get("retry_after_s")
    return JSONResponse(
        status_code=exc.status, content=body.model_dump(mode="json"), headers=None if wait is None else {"Retry-After": str(wait)},
    )
