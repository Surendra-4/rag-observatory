"use client";

import * as React from "react";
import { metricsApi } from "@/lib/api";
import { rewordingName } from "@/components/learn/ServerFacts";
import { ChevronIcon } from "@/components/ui/icons";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Waiting } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { usePolling } from "@/lib/hooks/usePolling";
import { GLOSSARY } from "@/lib/learn/glossary";
import { cn } from "@/lib/utils/cn";
import { formatTime, plural } from "@/lib/utils/format";

interface TraceRow {
  /** Its own, so that a search someone opened stays open when newer ones come in above it. */
  id: string;
  /** Not the admin's own search: the server sent how it ran, without its words. */
  someone_else: boolean;
  original_query?: string;
  total_latency_ms: number;
  expansion_latency_ms: number;
  fusion_latency_ms: number;
  rerank_latency_ms: number;
  reranker_used: boolean;
  from_cache: boolean;
  final_result_count: number;
  /** What the merge passed on. Without rewording or a second reading that is no more than were asked for. */
  fused_pool_size: number;
  strategies_used: string[];
  /** One for each list that was merged. None if the search came from the cache or had no file to search. */
  per_strategy: Array<{ label: string; latency_ms: number; candidate_count: number }>;
  /** The question itself plus its other wordings, or 0 where it was not reworded. */
  expanded_queries_count: number;
  rerank_input_size: number;
  rerank_output_size: number;
  [key: string]: unknown;
}

const COUNTS = [10, 20, 50, 100].map((n) => ({ value: n, label: String(n) }));
const SECOND_READING = GLOSSARY.reranker.name;
const OTHER_WORDINGS = GLOSSARY["multi-query"].name;
/** The server's names for the two searches. */
const SEARCHES: Record<string, string> = { bm25: GLOSSARY.bm25.name, vector: GLOSSARY["vector-search"].name };

/** "bm25:original" → "Word search"; "vector:variant_2" → "Meaning search, other wording 2". */
function listName(label: string): string {
  const [search, phrasing = ""] = label.split(":");
  const [kind, n] = phrasing.split("_");
  const name = Object.hasOwn(SEARCHES, search) ? SEARCHES[search] : "A search this page does not know yet";
  if (kind === "original") return name;
  if (kind === "variant") return `${name}, other wording ${n}`;
  if (kind === "hyde") return `${name}, imagined answer ${Number(n) + 1}`;
  return `${name}, a wording this page does not know yet`;
}

/** How each recent search ran, newest first, with where the time went. `total` is how many there were in all since the server started. */
export function TraceTable({ total }: { total?: number }) {
  const [limit, setLimit] = React.useState(20);
  const { data, error } = usePolling((signal) => metricsApi.getRecentTraces(limit, signal), 5000, true, limit);
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          {total !== undefined && <p className="text-lg font-semibold">{plural(total, "search", "searches")}.</p>}
          <p className="max-w-[50ch] text-fg-muted">How each search ran, newest first, with the words of only your own questions.</p>
        </div>
        <label className="flex items-center gap-2.5 text-sm font-medium text-fg-muted">
          Show the latest
          <Select className="!w-auto !py-1.5" value={limit} onChange={(e) => setLimit(Number(e.target.value))} options={COUNTS} />
        </label>
      </div>
      {error ? <ErrorBox title="The searches did not load. This page keeps trying by itself" error={error} /> : data ? <Traces traces={data.traces as TraceRow[]} leftOut={data.left_out} /> : <Waiting label="Loading the searches" />}
    </div>
  );
}

function Traces({ traces: oldestFirst, leftOut = 0 }: { traces: TraceRow[]; leftOut?: number }) {
  // The newest is what someone opens this to see.
  const traces = [...oldestFirst].reverse();
  if (!traces.length) return <p className="text-fg-muted">No searches since the server last started. They show up here within a few seconds.</p>;
  return (
    <>
      <ul className="divide-y divide-border border-b border-t border-border border-t-accent">
        {traces.map((t) => <Trace key={t.id} trace={t} />)}
      </ul>
      {leftOut > 0 && <p className="mt-3 text-sm text-fg-muted">{plural(leftOut, "older search", "older searches")} did not fit here, because the questions are so long.</p>}
    </>
  );
}

interface Stage {
  name: string;
  ms: number;
  /** How many passages a search found. */
  found?: number;
}

function Trace({ trace: t }: { trace: TraceRow }) {
  const [open, setOpen] = React.useState(false);
  const total = Math.max(t.total_latency_ms, 0.001);
  const stages: Stage[] = [
    ...(t.expansion_latency_ms > 0 ? [{ name: GLOSSARY["query-expansion"].name, ms: t.expansion_latency_ms }] : []),
    ...t.per_strategy.map((s) => ({ name: listName(s.label), ms: s.latency_ms, found: s.candidate_count })),
    { name: GLOSSARY.rrf.name, ms: t.fusion_latency_ms },
    ...(t.reranker_used ? [{ name: SECOND_READING, ms: t.rerank_latency_ms }] : []),
  ];
  const how = [...(t.from_cache ? ["From cache"] : []), ...(t.reranker_used ? [SECOND_READING] : []), ...t.strategies_used.map(rewordingName)];
  return (
    <li>
      <button
        type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="-mx-3 grid w-[calc(100%+1.5rem)] grid-cols-[minmax(0,1fr)_auto_1.25rem] items-baseline gap-x-4 gap-y-0.5 px-3 py-3 text-start text-sm text-fg-muted transition-colors duration-150 hover:bg-surface-raised sm:grid-cols-[minmax(0,1fr)_minmax(0,15rem)_4rem_4.5rem_1.25rem]"
      >
        {t.someone_else
          ? <span className="text-base">Someone else’s search</span>
          : <span dir="auto" className="break-words font-display text-[1.125rem] italic leading-snug text-fg">{t.original_query}</span>}
        {/* On a phone they go under the question. */}
        <span className="max-sm:col-span-full max-sm:row-start-2 max-sm:flex max-sm:flex-wrap max-sm:gap-x-3 sm:contents">
          <span className="min-w-0 max-sm:order-1">{how.join(", ")}</span>
          <span className="whitespace-nowrap tabular-nums sm:text-end">{t.final_result_count} kept</span>
        </span>
        <span className="whitespace-nowrap text-end text-base font-semibold tabular-nums text-fg">{formatTime(t.total_latency_ms)}</span>
        <ChevronIcon className={cn("self-center justify-self-end transition-transform duration-150", open && "rotate-180")} />
      </button>
      {open && (
        <div className="space-y-5 pb-6 pt-1 sm:ps-6">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
            {([
              [OTHER_WORDINGS, t.expanded_queries_count > 1 ? String(t.expanded_queries_count - 1) : "None"],
              ["Passages", t.fused_pool_size > t.final_result_count ? `${t.fused_pool_size} after the merge, ${t.final_result_count} kept` : `${t.final_result_count} kept`],
              [SECOND_READING, t.reranker_used ? `${t.rerank_input_size} read, ${t.rerank_output_size} kept` : "Did not run"],
              ["From the cache", t.from_cache ? "Yes" : "No"],
            ] as Array<[string, string]>).map(([k, v]) => (
              <div key={k}><dt className="text-fg-muted">{k}</dt><dd className="font-semibold">{v}</dd></div>
            ))}
          </dl>
          {t.per_strategy.length === 0 ? (
            <p className="max-w-[50ch] text-sm text-fg-muted">
              {t.from_cache ? "This search was answered from the cache, so nothing was searched or merged." : "There was no file to search."}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {stages.map(({ name, ms, found }, i) => (
                <li key={i} className="grid grid-cols-[minmax(0,1fr)_4rem_4.5rem] items-center gap-3 text-sm sm:grid-cols-[minmax(0,15rem)_1fr_4.5rem]">
                  <span>{name}{found !== undefined && <span className="text-fg-muted"> {found} found</span>}</span>
                  <span aria-hidden="true" className="h-1 bg-border forced-colors:border forced-colors:border-[CanvasText]"><span className="block h-full bg-ink forced-colors:bg-[CanvasText]" style={{ width: `${Math.min(100, (ms / total) * 100)}%` }} /></span>
                  <span className="text-end font-semibold tabular-nums">{formatTime(ms)}</span>
                </li>
              ))}
            </ul>
          )}
          <details>
            <summary className="text-sm font-semibold">Raw data<ChevronIcon /></summary>
            <pre tabIndex={0} className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-surface p-4 font-mono text-sm">{JSON.stringify(t, null, 2)}</pre>
          </details>
        </div>
      )}
    </li>
  );
}
