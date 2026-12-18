"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { DataTable, Panel } from "@/components/ui/Page";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { indexesApi } from "@/lib/api";
import type { BenchmarkResultRow, RecipeSpec } from "@/lib/api/types";
import { useJobProgress } from "@/lib/hooks/useJobProgress";
import { cn } from "@/lib/utils/cn";
import { formatBytes, formatLatencyMs, formatNumber } from "@/lib/utils/format";
import { explainSkip } from "./friendly";

const K = 10;

/** Measure recipes against an exact search on this library, side by side. */
export function CompareRecipes({ recipes, passages }: { recipes: RecipeSpec[]; passages: number }) {
  const [chosen, setChosen] = React.useState<Set<string>>(new Set(["flat", "hnsw", "ivf_pq"]));
  const [error, setError] = React.useState<Error | null>(null);
  const job = useJobProgress();
  const running = job.streaming && !job.done;
  const rows = ((job.progress?.result?.results as BenchmarkResultRow[] | undefined) ?? []).slice().sort((a, b) => b.recall_at_k - a.recall_at_k);
  const skipped = (job.progress?.result?.skipped as { recipe: string; reason: string }[] | undefined) ?? [];
  const label = (id: string) => recipes.find((r) => r.id === id)?.label ?? id;

  const run = async () => {
    setError(null);
    try {
      job.start((await indexesApi.benchmarkRecipes({ recipes: [...chosen], k: K, persist: true })).job_id);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    }
  };
  const toggle = (id: string) => setChosen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  type Row = (typeof rows)[number];
  // Compare what is shown: when every recipe reads "<1 ms", none of them won.
  const showRecall = (r: Row) => r.recall_at_k.toFixed(3);
  const showSpeed = (r: Row) => formatLatencyMs(r.latency_ms_p50);
  const showSize = (r: Row) => formatBytes(r.index_size_bytes);
  const bestOf = (value: (r: Row) => number, show: (r: Row) => string, higher: boolean) => {
    if (rows.length < 2) return null;
    const top = rows.reduce((a, b) => ((higher ? value(b) > value(a) : value(b) < value(a)) ? b : a));
    return rows.every((r) => show(r) === show(top)) ? null : show(top);
  };
  const best = {
    recall: bestOf((r) => r.recall_at_k, showRecall, true),
    speed: bestOf((r) => r.latency_ms_p50, showSpeed, false),
    size: bestOf((r) => r.index_size_bytes, showSize, false),
  };
  const Best = ({ on, children }: { on: boolean; children: React.ReactNode }) => (
    <span className={cn(on && "font-extrabold")}>{children}{on && <span className="ml-1.5 rounded-full bg-[#1E9E6A]/15 px-1.5 py-0.5 text-xs font-bold text-[#167A52] dark:text-[#6FD3A8]">best</span>}</span>
  );

  return (
    <Panel
      id="compare" className="mt-10 scroll-mt-28" title="Compare recipes"
      description={`Each recipe is built on the ${formatNumber(passages)} passages in the library and measured against an exact search, at the top ${K} results.`}
    >
      <fieldset disabled={running}>
        <legend className="sr-only">Recipes to compare</legend>
        <div className="flex flex-wrap gap-2">
          {recipes.map((r) => (
            <button key={r.id} type="button" className="chip" aria-pressed={chosen.has(r.id)} onClick={() => toggle(r.id)}>{r.label}</button>
          ))}
        </div>
      </fieldset>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button onClick={run} loading={running} disabled={chosen.size === 0}>Run benchmark</Button>
        <span className="text-sm text-fg-muted">{chosen.size} chosen. Runs in the background.</span>
      </div>
      <ErrorBox error={error} className="mt-4" />
      {job.progress && running && <ProgressBar className="mt-5" value={job.progress.progress} label={job.progress.message || "Starting"} />}
      {job.done && job.progress?.status === "failed" && <ErrorBox className="mt-4" error={new Error(`The comparison failed: ${job.progress.error || "unknown error"}`)} />}

      {rows.length > 0 && (
        <div className="mt-6 space-y-3">
          <DataTable head={["Recipe", { label: "Recall", right: true }, { label: "NDCG", right: true }, { label: "MRR", right: true }, { label: "Typical", right: true }, { label: "Slow", right: true }, { label: "Per second", right: true }, { label: "Size", right: true }]} minWidth="48rem">
            {rows.map((r) => (
              <tr key={r.recipe}>
                <td className="font-bold">{label(r.recipe)}</td>
                <td className="text-right">
                  <Best on={showRecall(r) === best.recall}>{showRecall(r)}</Best>
                  <span aria-hidden="true" className="ml-auto mt-1.5 block h-1.5 rounded-full bg-sunken"><span className="block h-full rounded-full bg-ink" style={{ width: `${r.recall_at_k * 100}%` }} /></span>
                </td>
                <td className="text-right">{(r.ndcg_at_k ?? 0).toFixed(3)}</td>
                <td className="text-right">{r.mrr.toFixed(3)}</td>
                <td className="text-right"><Best on={showSpeed(r) === best.speed}>{showSpeed(r)}</Best></td>
                <td className="text-right">{formatLatencyMs(r.latency_ms_p95)}</td>
                <td className="text-right">{formatNumber(Math.round(r.queries_per_sec))}</td>
                <td className="text-right"><Best on={showSize(r) === best.size}>{showSize(r)}</Best></td>
              </tr>
            ))}
          </DataTable>
          <p className="text-sm text-fg-muted">Recall is the share of the exact top {K} that the recipe also finds. Typical and slow are the median and the 95th percentile search time.</p>
          {typeof job.progress?.result?.artifact === "string" && <p className="break-all text-sm text-fg-muted">Saved to {job.progress.result.artifact}</p>}
        </div>
      )}
      {skipped.length > 0 && (
        <div className="mt-5 rounded-card bg-warning/10 p-4">
          <p className="font-bold">Skipped {skipped.length === 1 ? "1 recipe" : `${skipped.length} recipes`}</p>
          <ul className="mt-1 space-y-1">
            {skipped.map((s) => <li key={s.recipe}><span className="font-semibold">{label(s.recipe)}:</span> {explainSkip(s.reason)}</li>)}
          </ul>
        </div>
      )}
    </Panel>
  );
}
