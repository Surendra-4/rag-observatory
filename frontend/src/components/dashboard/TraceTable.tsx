"use client";

import * as React from "react";
import { metricsApi } from "@/lib/api";
import { Badge } from "@/components/ui/Badge";
import { ChevronIcon } from "@/components/ui/icons";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Waiting } from "@/components/ui/Section";
import { usePolling } from "@/lib/hooks/usePolling";
import { formatLatencyMs } from "@/lib/utils/format";

interface TraceRow {
  /** Not the admin's own search: the server sent how it ran, without its words. */
  someone_else?: boolean;
  original_query?: string;
  total_latency_ms?: number;
  expansion_latency_ms?: number;
  fusion_latency_ms?: number;
  rerank_latency_ms?: number;
  reranker_used?: boolean;
  from_cache?: boolean;
  final_result_count?: number;
  fused_pool_size?: number;
  strategies_used?: string[];
  per_strategy?: Array<{ label: string; latency_ms: number; candidate_count: number }>;
  expanded_queries?: string[];
  /** The question itself plus its other wordings. */
  expanded_queries_count?: number;
  rerank_input_size?: number;
  rerank_output_size?: number;
  [key: string]: unknown;
}

/** How each recent search ran, newest first, with where the time went. */
export function TraceTable() {
  const [limit, setLimit] = React.useState(20);
  const { data, error } = usePolling((signal) => metricsApi.getRecentTraces(limit, signal), 5000);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Waiting label="Loading traces" />;
  // The server sends them oldest first; the newest is what someone opens this to see.
  const traces = [...((data.traces as TraceRow[]) ?? [])].reverse();
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-fg-muted">Recent searches on this server and where their time went. You see the questions you asked; of other people’s searches, only the timings.</p>
        <label className="flex items-center gap-2 text-sm font-semibold">
          Show the latest
          <select className="field !w-auto !py-1.5" value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
            {[10, 20, 50, 100].map((n) => <option key={n}>{n}</option>)}
          </select>
        </label>
      </div>
      {!traces.length ? <p className="text-fg-muted">No searches since the server last started. They show up here within a few seconds.</p> : (
        <ul className="divide-y divide-border rounded-card border border-border">
          {traces.map((t, i) => <Trace key={i} trace={t} />)}
        </ul>
      )}
    </div>
  );
}

function Trace({ trace: t }: { trace: TraceRow }) {
  const [open, setOpen] = React.useState(false);
  const total = Math.max(t.total_latency_ms ?? 0, 0.001);
  const otherWordings = Math.max(0, (t.expanded_queries_count ?? t.expanded_queries?.length ?? 0) - 1);
  const stages: Array<[string, number]> = [
    ...(t.expansion_latency_ms ? [["Other wordings", t.expansion_latency_ms] as [string, number]] : []),
    ...(t.per_strategy ?? []).map((s) => [`Search: ${s.label}`, s.latency_ms] as [string, number]),
    ...(t.fusion_latency_ms ? [["Merging", t.fusion_latency_ms] as [string, number]] : []),
    ...(t.rerank_latency_ms ? [["Second reading", t.rerank_latency_ms] as [string, number]] : []),
  ];
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3.5 text-left hover:bg-surface-raised">
        {t.someone_else
          ? <span className="min-w-0 flex-1 text-fg-muted max-sm:basis-full">Someone else’s search</span>
          : <span dir="auto" className="min-w-0 flex-1 break-words font-semibold max-sm:basis-full">{String(t.original_query ?? "")}</span>}
        <span className="flex flex-wrap items-center gap-2 text-sm">
          {t.from_cache && <Badge tone="accent">From cache</Badge>}
          {t.reranker_used && <Badge>Reranked</Badge>}
          {(t.strategies_used?.length ?? 0) > 0 && <Badge>{t.strategies_used!.join(", ")}</Badge>}
          <span className="text-fg-muted">{t.final_result_count ?? "—"} of {t.fused_pool_size ?? "—"} kept</span>
          <span className="w-16 text-right font-bold">{formatLatencyMs(t.total_latency_ms)}</span>
          <ChevronIcon className={open ? "rotate-180" : ""} />
        </span>
      </button>
      {open && (
        <div className="space-y-4 border-t border-border bg-surface-raised px-4 py-4">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
            {([
              ["Other wordings", otherWordings ? `${otherWordings}` : "None"],
              ["Passages", `${t.fused_pool_size ?? "—"} found, ${t.final_result_count ?? "—"} kept`],
              ["Second reading", t.reranker_used ? `${t.rerank_input_size ?? "—"} → ${t.rerank_output_size ?? "—"}` : "Off"],
              ["Cache", t.from_cache ? "Answered from cache" : "Searched in full"],
            ] as Array<[string, string]>).map(([k, v]) => (
              <div key={k}><dt className="text-fg-muted">{k}</dt><dd className="font-bold">{v}</dd></div>
            ))}
          </dl>
          {stages.length > 0 && (
            <ul className="space-y-2">
              {stages.map(([label, ms], i) => (
                <li key={i} className="grid grid-cols-[minmax(0,12rem)_1fr_4.5rem] items-center gap-3 text-sm">
                  <span className="truncate">{label}</span>
                  <span aria-hidden="true" className="h-2 rounded-full bg-sunken"><span className="block h-full rounded-full bg-ink" style={{ width: `${Math.min(100, (ms / total) * 100)}%` }} /></span>
                  <span className="text-right font-semibold">{formatLatencyMs(ms)}</span>
                </li>
              ))}
            </ul>
          )}
          <details>
            <summary className="text-sm font-semibold">Raw data<ChevronIcon /></summary>
            <pre tabIndex={0} className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-card bg-surface p-4 font-mono text-sm">{JSON.stringify(t, null, 2)}</pre>
          </details>
        </div>
      )}
    </li>
  );
}
