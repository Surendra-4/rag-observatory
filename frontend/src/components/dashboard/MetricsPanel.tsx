"use client";

import * as React from "react";
import { metricsApi } from "@/lib/api";
import type { HistogramSnapshot, MetricsSnapshot } from "@/lib/api/types";
import { Badge } from "@/components/ui/Badge";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { DataTable, Panel, Stat } from "@/components/ui/Page";
import { Tabs } from "@/components/ui/Tabs";
import { useAuth } from "@/lib/auth/AuthContext";
import { usePolling } from "@/lib/hooks/usePolling";
import { formatLatencyMs, formatNumber, formatPercent, formatUptime } from "@/lib/utils/format";
import { TraceTable } from "./TraceTable";

/** Every series of a labelled counter, added up. */
const total = (data: MetricsSnapshot, name: string) =>
  (data.labeled_counters?.[name] ?? []).reduce((sum, row) => sum + (row.value ?? 0), 0);

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "speed", label: "Speed" },
  { id: "requests", label: "Requests" },
  { id: "traces", label: "Traces" },
];

/**
 * Live counts for this server since it started, refreshed every few seconds.
 * Admins only: the counts add up what everyone does, so the server refuses
 * them to members. For a member it asks for nothing and shows nothing.
 */
export function MetricsPanel() {
  const isAdmin = useAuth().user?.is_admin ?? false;
  const [tab, setTab] = React.useState(() => (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab")) || "overview");
  const { data, error } = usePolling(metricsApi.getMetricsSnapshot, 5000, isAdmin);
  if (!isAdmin) return null;
  return (
    <Panel
      title="This server" description={data ? `Running for ${formatUptime(data.uptime_s)}. Updates every 5 seconds.` : "Counted since it last started."}
    >
      <Tabs tabs={TABS} active={tab} onChange={setTab} label="Server" className="mb-6" />
      {error ? <ErrorBox error={error} /> : !data ? <p className="text-fg-muted">Loading metrics…</p> : (
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
          {tab === "overview" && <Overview data={data} />}
          {tab === "speed" && <Speed data={data} />}
          {tab === "requests" && <Requests data={data} />}
          {tab === "traces" && <TraceTable />}
        </div>
      )}
    </Panel>
  );
}

function Overview({ data }: { data: MetricsSnapshot }) {
  const searches = data.counters?.retrievals_total ?? 0;
  const cached = data.counters?.cache_hits_total ?? 0;
  const rows: Array<[string, string]> = [
    ["Answers written by a model", formatNumber(total(data, "provider_chat_total"))],
    ["Model errors", formatNumber(total(data, "provider_errors_total"))],
    ["Model changes", formatNumber(total(data, "model_switch_total"))],
    ["Models installed", formatNumber(total(data, "model_installs_total"))],
    ["Indexes built", formatNumber(total(data, "index_builds_total"))],
    ["Index changes", formatNumber(data.counters?.index_switch_total)],
    ["Benchmarks run", formatNumber(data.counters?.benchmark_runs_total)],
    ["Reranked searches", formatNumber(data.counters?.reranker_used_total)],
  ];
  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Searches" value={formatNumber(searches)} hint="Throughput since start" />
        <Stat label="Answered from cache" value={formatPercent(searches ? cached / searches : null)} hint={`${formatNumber(cached)} searches`} />
        <Stat label="Answers started" value={formatNumber(data.counters?.stream_sessions_total)} hint={`${formatNumber(data.gauges?.active_streams)} being written now`} />
        <Stat label="Passages added" value={formatNumber(data.counters?.chunks_ingested_total)} hint={`${formatNumber(data.counters?.ingest_failures_total)} files failed`} />
      </div>
      <div>
        <h3 className="mb-2 font-extrabold">Models and indexes</h3>
        <dl className="grid gap-x-10 sm:grid-cols-2">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-6 border-b border-border py-2.5"><dt className="text-fg-muted">{k}</dt><dd className="font-bold [font-variant-numeric:tabular-nums]">{v}</dd></div>
          ))}
        </dl>
      </div>
      <p className="text-sm text-fg-muted">Holding {formatNumber(data.ring_buffer_sizes?.recent_traces)} recent traces and {formatNumber(data.ring_buffer_sizes?.recent_errors)} recent errors.</p>
    </div>
  );
}

function Speed({ data }: { data: MetricsSnapshot }) {
  const steps: Array<[string, HistogramSnapshot | undefined]> = [
    ["Finding passages", data.histograms?.retrieval_latency_ms],
    ["Adding files", data.histograms?.ingest_latency_ms],
    ["Writing an answer", data.histograms?.stream_duration_ms],
  ];
  const scale = Math.max(1, ...steps.map(([, h]) => h?.p99 ?? h?.p95 ?? 0));
  return (
    <div className="space-y-6">
      <ul className="space-y-6">
        {steps.map(([label, h]) => (
          <li key={label}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-6">
              <span className="font-bold">{label}</span>
              <span className="text-sm text-fg-muted">{h?.count ? `${formatNumber(h.count)} times` : "Not yet"}</span>
            </div>
            {!h?.count ? <p className="mt-2 rounded-card bg-surface-raised px-4 py-3 text-sm text-fg-muted">Nothing to time since the server started.</p> : <>
            <div aria-hidden="true" className="relative mt-2 h-3 rounded-full bg-sunken">
              <span className="absolute inset-y-0 left-0 rounded-full bg-border-strong/50" style={{ width: `${((h?.p95 ?? 0) / scale) * 100}%` }} />
              <span className="absolute inset-y-0 left-0 rounded-full bg-ink" style={{ width: `${((h?.p50 ?? 0) / scale) * 100}%` }} />
            </div>
            <dl className="mt-2 flex flex-wrap gap-x-6 text-sm">
              <div className="flex gap-1.5"><dt className="text-fg-muted">Typical</dt><dd className="font-bold">{formatLatencyMs(h?.p50)}</dd></div>
              <div className="flex gap-1.5"><dt className="text-fg-muted">Slow</dt><dd className="font-bold">{formatLatencyMs(h?.p95)}</dd></div>
              <div className="flex gap-1.5"><dt className="text-fg-muted">Slowest 1%</dt><dd className="font-bold">{formatLatencyMs(h?.p99)}</dd></div>
            </dl>
            </>}
          </li>
        ))}
      </ul>
      <p className="text-sm text-fg-muted">Half of all runs finish within the typical time (dark bar), and 19 in 20 within the slow one (light bar).</p>
    </div>
  );
}

function Requests({ data }: { data: MetricsSnapshot }) {
  const rows = (data.labeled_counters?.requests_total ?? []).slice().sort((a, b) => b.value - a.value).slice(0, 25);
  if (!rows.length) return <p className="text-fg-muted">No requests counted yet.</p>;
  return (
    <DataTable head={["Endpoint", "Status", { label: "Count", right: true }]} minWidth="30rem">
      {rows.map((row, i) => (
        <tr key={i}>
          <td className="break-all font-mono text-sm">{String(row.endpoint)}</td>
          <td><Badge tone={Number(row.status_code) >= 400 ? "danger" : "neutral"}>{String(row.status_code)}</Badge></td>
          <td className="text-right">{formatNumber(row.value)}</td>
        </tr>
      ))}
    </DataTable>
  );
}
