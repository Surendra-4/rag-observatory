"""
Prometheus text-format exporter for the metrics registry.

Covers the subset our primitives need (counters, gauges, and histograms rendered
as summaries with quantiles), so any Prometheus-compatible scraper works without
the official client library.
Format: https://prometheus.io/docs/instrumenting/exposition_formats/
"""

from __future__ import annotations

from typing import Any, Dict, Iterable, List

from src.observability.primitives import Counter, Gauge, Histogram, LabeledCounter, LabeledHistogram
from src.observability.registry import MetricsRegistry

_LABEL_VALUE_ESCAPE = str.maketrans({"\\": r"\\", "\"": r"\"", "\n": r"\n"})
_QUANTILES = (("0.5", "p50"), ("0.95", "p95"), ("0.99", "p99"))


def _format_labels(names: Iterable[str], values: Iterable[str], **extra: str) -> str:
    pairs = [*zip(names, values), *extra.items()]
    if not pairs:
        return ""
    return "{" + ",".join(f'{k}="{str(v).translate(_LABEL_VALUE_ESCAPE)}"' for k, v in pairs) + "}"


def _summary_lines(name: str, snap: Dict[str, Any], names=(), values=()) -> List[str]:
    labels = _format_labels(names, values)
    if snap["count"] == 0:
        return [f"{name}_count{labels} 0"]
    lines = [f"{name}{_format_labels(names, values, quantile=q)} {snap[key]}" for q, key in _QUANTILES]
    lines.append(f"{name}_count{labels} {snap['count']}")
    lines.append(f"{name}_sum{labels} {snap['mean'] * snap['count']}")
    return lines


def to_prometheus_text(reg: MetricsRegistry) -> str:
    """Render the registry as Prometheus exposition text."""
    lines: List[str] = []

    def header(metric, kind: str) -> None:
        if metric.description:
            lines.append(f"# HELP {metric.name} {metric.description}")
        lines.append(f"# TYPE {metric.name} {kind}")

    for c in reg.of_type(Counter):
        header(c, "counter")
        lines.append(f"{c.name} {c.value}")
    for lc in reg.of_type(LabeledCounter):
        header(lc, "counter")
        lines.extend(f"{lc.name}{_format_labels(lc.label_names, labels)} {value}" for labels, value in lc.items())
    for g in reg.of_type(Gauge):
        header(g, "gauge")
        lines.append(f"{g.name} {g.value}")
    for h in reg.of_type(Histogram):
        header(h, "summary")
        lines.extend(_summary_lines(h.name, h.snapshot()))
    for lh in reg.of_type(LabeledHistogram):
        header(lh, "summary")
        for labels, snap in lh.items():
            lines.extend(_summary_lines(lh.name, snap, lh.label_names, labels))

    return "\n".join(lines) + "\n"
