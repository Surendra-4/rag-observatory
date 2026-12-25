"""
Observability endpoints.

Read-only access to the metrics registry plus a Prometheus scrape target.
All endpoints are cheap (snapshot copies of bounded-size structures); a
dashboard polling every 1-5 seconds adds negligible load.

Every route here is admin-only: the counters add up what all accounts do,
so a member could watch other people's activity in them. A Prometheus
scraper on an instance with sign-in needs the admin's token.

Even the admin reads only how other people's searches ran, never what they
asked: see ``traces_recent``.

Routes:

* ``GET /api/v1/metrics/snapshot``    — full structured dump
* ``GET /api/v1/metrics/requests``    — per-endpoint count + latency
* ``GET /api/v1/metrics/cache``       — cache stats (process + namespace)
* ``GET /api/v1/metrics/retrieval``   — retrieval throughput + stage latency
* ``GET /api/v1/metrics/ingestion``   — ingestion counts + latency
* ``GET /api/v1/metrics/streams``     — SSE session metrics
* ``GET /api/v1/metrics/models``      — provider + model lifecycle
* ``GET /api/v1/metrics/indexes``     — index lifecycle + active index
* ``GET /api/v1/traces/recent``       — recent searches: how they ran
* ``GET /api/v1/metrics/prometheus``  — Prometheus exposition text
"""

from __future__ import annotations

from typing import Any, Dict, List

from fastapi import APIRouter, Depends, Query
from fastapi.responses import PlainTextResponse

from src.api.dependencies import (
    get_index_manager,
    get_pipeline,
    get_request_id,
    require_admin_if_enabled,
)
from src.config import get_settings
from src.observability import get_metrics, to_prometheus_text
from src.retrieval_trace import size_of

# On the router, so a route added here later is admin-only too.
router = APIRouter(tags=["observability"], dependencies=[Depends(require_admin_if_enabled)])

# The most that the list of recent searches takes as JSON: a serverless host sends 4.5 MB
# and no more. One search with every setting at its most takes 0.2 MB, in one wording after another.
TRACES_BYTES = 3_000_000


# --------------------------------------------------------------------------- #
# Snapshot — everything
# --------------------------------------------------------------------------- #


@router.get("/metrics/snapshot")
def metrics_snapshot(
    request_id: str = Depends(get_request_id),
) -> Dict[str, Any]:
    snap = get_metrics().snapshot()
    snap["request_id"] = request_id
    return snap


# --------------------------------------------------------------------------- #
# Per-area views
# --------------------------------------------------------------------------- #


@router.get("/metrics/requests")
def metrics_requests(request_id: str = Depends(get_request_id)) -> Dict[str, Any]:
    m = get_metrics()
    snap = m.snapshot()
    return {
        "request_id": request_id,
        "uptime_s": snap["uptime_s"],
        "requests_total": snap["labeled_counters"]["requests_total"],
        "request_latency_ms": snap["labeled_histograms"]["request_latency_ms"],
    }


@router.get("/metrics/cache")
def metrics_cache(
    pipeline=Depends(get_pipeline),
    request_id: str = Depends(get_request_id),
) -> Dict[str, Any]:
    m = get_metrics()
    return {
        "request_id": request_id,
        "backend": pipeline.cache.backend_name,
        "process_stats": pipeline.cache.stats.snapshot(),
        "retrieval_cache_hits_total": m.cache_hits_total.value,
        "cache_ops_total": m.snapshot()["labeled_counters"]["cache_ops_total"],
    }


@router.get("/metrics/retrieval")
def metrics_retrieval(request_id: str = Depends(get_request_id)) -> Dict[str, Any]:
    m = get_metrics()
    snap = m.snapshot()
    return {
        "request_id": request_id,
        "retrievals_total": snap["counters"]["retrievals_total"],
        "reranker_used_total": snap["counters"]["reranker_used_total"],
        "cache_hits_total": snap["counters"]["cache_hits_total"],
        "retrieval_latency_ms": snap["histograms"]["retrieval_latency_ms"],
        "retrieval_stage_latency_ms": snap["labeled_histograms"]["retrieval_stage_latency_ms"],
        "expansion_strategy_usage_total": snap["labeled_counters"]["expansion_strategy_usage_total"],
    }


@router.get("/metrics/ingestion")
def metrics_ingestion(request_id: str = Depends(get_request_id)) -> Dict[str, Any]:
    m = get_metrics()
    snap = m.snapshot()
    return {
        "request_id": request_id,
        "ingestions_total": snap["labeled_counters"]["ingestions_total"],
        "chunks_ingested_total": snap["counters"]["chunks_ingested_total"],
        "ingest_failures_total": snap["counters"]["ingest_failures_total"],
        "ingest_latency_ms": snap["histograms"]["ingest_latency_ms"],
    }


@router.get("/metrics/streams")
def metrics_streams(request_id: str = Depends(get_request_id)) -> Dict[str, Any]:
    m = get_metrics()
    snap = m.snapshot()
    return {
        "request_id": request_id,
        "active_streams": snap["gauges"]["active_streams"],
        "stream_sessions_total": snap["counters"]["stream_sessions_total"],
        "stream_duration_ms": snap["histograms"]["stream_duration_ms"],
    }


# --------------------------------------------------------------------------- #
# model + index lifecycle views
# --------------------------------------------------------------------------- #


@router.get("/metrics/models")
def metrics_models(request_id: str = Depends(get_request_id)) -> Dict[str, Any]:
    """Provider + model lifecycle metrics."""
    snap = get_metrics().snapshot()
    lc = snap["labeled_counters"]
    return {
        "request_id": request_id,
        "provider_ops_total": lc.get("provider_ops_total", []),
        "provider_chat_total": lc.get("provider_chat_total", []),
        "provider_errors_total": lc.get("provider_errors_total", []),
        "model_installs_total": lc.get("model_installs_total", []),
        "model_switch_total": lc.get("model_switch_total", []),
    }


@router.get("/metrics/indexes")
def metrics_indexes(
    pipeline=Depends(get_pipeline),
    manager=Depends(get_index_manager),
    request_id: str = Depends(get_request_id),
) -> Dict[str, Any]:
    """Index lifecycle metrics + current active-index *state*.

    The active index name is reported as a value (never a metric label) so
    metric cardinality stays bounded regardless of how many indexes exist.
    """
    snap = get_metrics().snapshot()
    return {
        "request_id": request_id,
        "active_index": pipeline.active_index_name,
        "index_count": len(manager.registry.names()),
        "index_switch_total": snap["counters"].get("index_switch_total", 0),
        "benchmark_runs_total": snap["counters"].get("benchmark_runs_total", 0),
        "index_jobs_total": snap["labeled_counters"].get("index_jobs_total", []),
        "index_builds_total": snap["labeled_counters"].get("index_builds_total", []),
        "index_build_duration_ms": snap["labeled_histograms"].get("index_build_duration_ms", []),
    }


# --------------------------------------------------------------------------- #
# Recent traces (ring buffer)
# --------------------------------------------------------------------------- #


@router.get("/traces/recent")
def traces_recent(
    limit: int = Query(default=20, ge=1, le=500),
    user=Depends(require_admin_if_enabled),
    request_id: str = Depends(get_request_id),
) -> Dict[str, Any]:
    """The latest searches, oldest first.

    With sign-in required the admin reads their own searches in full; of
    everyone else's only the counts and timings, marked ``someone_else``: the
    question, its rewordings and the passages are their own business. Whose
    search it was is never sent. On a server without sign-in everything shows.

    ``left_out`` is how many of the oldest there was no room for in the answer.
    """
    open_server = not get_settings().auth.required
    reader = user.id if user is not None else None
    found = get_metrics().recent_traces.snapshot(limit=limit)
    shown: List[Dict[str, Any]] = []
    size = 0
    for entry in reversed(found):
        search = entry.seen_by(reader, open_server=open_server)
        size += size_of(search)
        if size > TRACES_BYTES:
            break
        shown.append(search)
    return {"request_id": request_id, "limit": limit, "traces": shown[::-1], "left_out": len(found) - len(shown)}


# --------------------------------------------------------------------------- #
# Prometheus exposition text
# --------------------------------------------------------------------------- #


@router.get("/metrics/prometheus", response_class=PlainTextResponse)
def metrics_prometheus() -> str:
    """
    Prometheus text-format scrape target.

    Returns ``text/plain`` (Prometheus exposition v0.0.4). Compatible
    with any Prom-text scraper without further configuration.
    """
    return to_prometheus_text(get_metrics())
