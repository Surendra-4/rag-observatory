"""
Process-local metrics registry and the canonical metric catalog.

Each process has its own registry; with multiple workers, scrape each one via
the Prometheus exporter. Label values must stay bounded (route templates, enums)
— never request ids, queries or index names.
"""

from __future__ import annotations

import threading
import time
from typing import Any, Dict, List

from src.observability.primitives import (
    Counter,
    Gauge,
    Histogram,
    LabeledCounter,
    LabeledHistogram,
    RingBuffer,
)


class MetricsRegistry:
    """Every metric is an attribute; exporters iterate by primitive type."""

    def __init__(self, trace_buffer_size: int = 100, error_buffer_size: int = 100):
        self._start_time = time.monotonic()

        # HTTP
        self.requests_total = LabeledCounter(
            "requests_total", ("endpoint", "status_code"), "HTTP requests by endpoint and status code")
        self.request_latency_ms = LabeledHistogram(
            "request_latency_ms", ("endpoint",), description="HTTP request latency per endpoint")

        # Retrieval
        self.retrievals_total = Counter("retrievals_total", "Search calls")
        self.retrieval_latency_ms = Histogram("retrieval_latency_ms", description="End-to-end search latency")
        self.retrieval_stage_latency_ms = LabeledHistogram(
            "retrieval_stage_latency_ms", ("stage",), description="Per-stage latency within search")
        self.expansion_strategy_usage_total = LabeledCounter(
            "expansion_strategy_usage_total", ("strategy",), "Times each expansion strategy was invoked")
        self.reranker_used_total = Counter("reranker_used_total", "Searches that ran the cross-encoder reranker")
        self.cache_hits_total = Counter("cache_hits_total", "Full-retrieval cache hits")
        self.cache_ops_total = LabeledCounter(
            "cache_ops_total", ("namespace", "op"), "Cache operations by namespace and op")

        # Ingestion
        self.ingestions_total = LabeledCounter(
            "ingestions_total", ("mode",), "Ingestion calls by mode (text/files/paths)")
        self.ingest_latency_ms = Histogram("ingest_latency_ms", description="Ingestion call latency")
        self.chunks_ingested_total = Counter("chunks_ingested_total", "Total chunks produced across ingestions")
        self.ingest_failures_total = Counter("ingest_failures_total", "Per-file ingest failures (not whole-batch)")

        # Model providers
        self.provider_ops_total = LabeledCounter(
            "provider_ops_total", ("provider", "op"), "Provider operations (list/validate/set_key/delete) by provider")
        self.model_installs_total = LabeledCounter(
            "model_installs_total", ("provider", "status"), "Offline model install attempts by provider and outcome")
        self.model_switch_total = LabeledCounter(
            "model_switch_total", ("provider", "kind"), "Active-model switch events by provider and model kind")
        self.provider_chat_total = LabeledCounter(
            "provider_chat_total", ("provider", "status"), "Chat generations by provider and outcome")
        self.provider_errors_total = LabeledCounter(
            "provider_errors_total", ("provider", "error_type"), "Provider-layer errors by provider and error class")

        # Index lifecycle
        self.index_jobs_total = LabeledCounter(
            "index_jobs_total", ("type", "status"), "Background jobs by type and terminal status")
        self.index_builds_total = LabeledCounter(
            "index_builds_total", ("index_type", "status"), "Index builds by FAISS recipe and outcome")
        self.index_build_duration_ms = LabeledHistogram(
            "index_build_duration_ms", ("index_type",), description="Index build wall-clock by recipe")
        self.index_switch_total = Counter("index_switch_total", "Active-index switch events")
        self.benchmark_runs_total = Counter("benchmark_runs_total", "Index benchmark runs")

        # Streaming
        self.active_streams = Gauge("active_streams", "Currently-open SSE streams")
        self.stream_sessions_total = Counter("stream_sessions_total", "Lifetime SSE sessions opened")
        self.stream_duration_ms = Histogram("stream_duration_ms", description="Completed SSE session duration")

        self.recent_traces = RingBuffer("recent_traces", trace_buffer_size, "Recent RetrievalTrace snapshots")
        self.recent_errors = RingBuffer("recent_errors", error_buffer_size, "Recent error events")

    def of_type(self, kind: type) -> List[Any]:
        """All metrics of one primitive type, in declaration order."""
        return [m for m in vars(self).values() if type(m) is kind]

    @property
    def uptime_s(self) -> float:
        return time.monotonic() - self._start_time

    def snapshot(self) -> Dict[str, Any]:
        """Full structured dump suitable for JSON serialization."""
        return {
            "uptime_s": self.uptime_s,
            "counters": {m.name: m.value for m in self.of_type(Counter)},
            "gauges": {m.name: m.value for m in self.of_type(Gauge)},
            "labeled_counters": {m.name: _records(m, "value") for m in self.of_type(LabeledCounter)},
            "histograms": {m.name: m.snapshot() for m in self.of_type(Histogram)},
            "labeled_histograms": {m.name: _records(m, "stats") for m in self.of_type(LabeledHistogram)},
            "ring_buffer_sizes": {m.name: len(m) for m in self.of_type(RingBuffer)},
        }


def _records(metric, value_key: str) -> List[Dict[str, Any]]:
    """Labeled metric → JSON-friendly ``{label: …, value_key: …}`` records."""
    return [{**dict(zip(metric.label_names, labels)), value_key: value} for labels, value in metric.items()]


_REGISTRY: "MetricsRegistry | None" = None
_REGISTRY_LOCK = threading.Lock()


def get_metrics() -> MetricsRegistry:
    """Return the process-local MetricsRegistry singleton."""
    global _REGISTRY
    if _REGISTRY is None:
        with _REGISTRY_LOCK:
            if _REGISTRY is None:
                _REGISTRY = MetricsRegistry()
    return _REGISTRY


def reset_metrics() -> None:
    """Replace the singleton with a fresh registry (tests)."""
    global _REGISTRY
    with _REGISTRY_LOCK:
        _REGISTRY = MetricsRegistry()
