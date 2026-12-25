"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Note } from "@/components/ui/Note";
import { DataTable, useSorted } from "@/components/ui/DataTable";
import { Popover } from "@/components/ui/Popover";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { indexesApi } from "@/lib/api";
import type { BenchmarkResultRow } from "@/lib/api/types";
import { GLOSSARY } from "@/lib/learn/glossary";
import { MEASURES } from "@/lib/learn/indexes";
import { asError } from "@/lib/utils/asError";
import { cn } from "@/lib/utils/cn";
import { formatBytes, formatNumber, formatShare, formatTime, formatWhole, plural } from "@/lib/utils/format";
import { useRest } from "./lab/measure/Rest";
import { RecipeTag } from "./RecipeTag";
import { recipeName, startingParams, type ServerRecipe } from "./serverRecipes";
import { isOver, useServerJob } from "./useServerJob";

/** How many of the nearest passages each recipe is asked for. */
const K = 10;

type Comparison = {
  k: number;
  num_vectors: number;
  results: BenchmarkResultRow[];
  skipped: { recipe: string; reason: string }[];
  /** The file on the server that holds these results. */
  artifact: string | null;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** The numbers of a row that the table shows. */
const SHOWN = [
  "recall_at_k", "ndcg_at_k", "mrr", "latency_ms_p50", "latency_ms_p95", "queries_per_sec", "build_seconds", "index_size_bytes",
] as const satisfies readonly (keyof BenchmarkResultRow)[];

/** Whether what a job came to is a comparison as this page can show it. The server says of a result only that it is an object. */
function isComparison(result: unknown): result is Comparison {
  if (!isObject(result)) return false;
  const { k, num_vectors, results, skipped, artifact } = result;
  return typeof k === "number" && typeof num_vectors === "number" && (artifact === null || typeof artifact === "string")
    && Array.isArray(results) && results.every((row) => isObject(row) && typeof row.recipe === "string" && typeof row.factory_string === "string" && SHOWN.every((key) => typeof row[key] === "number"))
    && Array.isArray(skipped) && skipped.every((one) => isObject(one) && typeof one.recipe === "string" && typeof one.reason === "string");
}

/** Builds recipes over the passages on this server and measures each against an exact scan. The last comparison stays until the server restarts. */
export function CompareRecipes({ recipes, passages, dim }: {
  recipes: readonly ServerRecipe[];
  passages: number;
  /** The numbers in each vector. */
  dim: number;
}) {
  const { job, lost, refused, again, follow } = useServerJob("index_benchmark", ({ status }) => status === "succeeded");
  const [chosen, setChosen] = React.useState<ReadonlySet<string>>(new Set(["flat", "hnsw", "ivf_pq"]));
  const [starting, setStarting] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);
  const running = job !== null && !isOver(job);
  const asked = recipes.filter(({ id, unavailable }) => chosen.has(id) && !unavailable);

  const run = async () => {
    setStarting(true);
    setError(null);
    try {
      const params = Object.fromEntries(asked.map((recipe) => [recipe.id, startingParams(recipe, passages, dim)]));
      const { job_id } = await indexesApi.benchmarkRecipes({ recipes: asked.map(({ id }) => id), k: K, params, persist: true });
      follow(job_id, "Comparison");
    } catch (e) {
      setError(asError(e));
    } finally {
      setStarting(false);
    }
  };

  return (
    <section aria-labelledby="compare-recipes" className="mt-12 border-t border-border pt-8">
      <h3 id="compare-recipes" className="font-display text-[1.375rem] font-normal leading-tight tracking-[-0.01em]">Compare recipes</h3>
      <p className="mt-0.5 max-w-[50ch] text-fg-muted">
        Each recipe is built over the {plural(passages, "passage")} on this server, asked for the {K} nearest, and measured against an exact scan. None of them is kept.
      </p>
      <fieldset disabled={running} className="mt-4 min-w-0">
        <legend className="sr-only">Recipes to compare</legend>
        <div className="grid gap-x-8 gap-y-1 sm:grid-cols-2 sm:gap-y-3 lg:grid-cols-3">
          {recipes.map(({ id, unavailable, training_cost }) => (
            <Checkbox
              key={id} checked={chosen.has(id) && !unavailable} disabled={!!unavailable || running} label={<RecipeTag id={id} recipes={recipes} />}
              description={unavailable || (training_cost === "heavy" && "Takes far longer to build than the others.")}
              onChange={(on) => setChosen((all) => new Set(on ? [...all, id] : [...all].filter((one) => one !== id)))}
            />
          ))}
        </div>
      </fieldset>
      <Button variant="secondary" className="mt-5" onClick={run} loading={starting || running} disabled={asked.length === 0 || passages === 0}>
        {asked.length === 0 ? "Compare" : `Compare ${formatNumber(asked.length)}`}
      </Button>
      {running && (
        <div className="mt-5 max-w-3xl">
          <ProgressBar value={job.progress} label={job.message || "Waiting for its turn"} name="Comparing recipes" />
          <p className="mt-2 text-sm text-fg-muted">{lost ? "The server does not answer. It is asked again until it does." : "The server goes on with it when you leave this page."}</p>
        </div>
      )}
      {!job && lost && <p className="mt-4 text-sm text-fg-muted">The server did not say whether a comparison is running. It is asked again until it does.</p>}
      <ErrorBox className="mt-4" title={job ? "The server does not say how far the comparison is" : "The server did not say whether a comparison is running"} error={refused} onRetry={again} />
      <ErrorBox className="mt-4" title="The comparison did not start" error={error} />
      {job?.status === "failed" && <ErrorBox className="mt-4" title="The comparison failed" error={new Error(job.error || "The server did not say why.")} />}
      {job?.status === "succeeded" && (isComparison(job.result)
        ? <Compared comparison={job.result} recipes={recipes} />
        : <ErrorBox className="mt-4" title="The results cannot be shown" error={new Error("This page does not know the form they came in. Reload it: the server may have a newer one.")} />)}
    </section>
  );
}

const right = "whitespace-nowrap text-end tabular-nums";

function Compared({ comparison: { k, num_vectors, results, skipped, artifact }, recipes }: { comparison: Comparison; recipes: readonly ServerRecipe[] }) {
  const { rows, sort, onSort } = useSorted(results, {
    recipe: (row) => recipeName(row.recipe, recipes),
    recall: (row) => row.recall_at_k,
    ndcg: (row) => row.ndcg_at_k,
    mrr: (row) => row.mrr,
    time: (row) => row.latency_ms_p50,
    slow: (row) => row.latency_ms_p95,
    perSecond: (row) => row.queries_per_sec,
    build: (row) => row.build_seconds,
    size: (row) => row.index_size_bytes,
  }, { by: "recall", down: true });
  // A phone has room for how much each finds and how long it takes.
  const { rest, toggle } = useRest(6);
  const [left, wideOnly] = [cn(right, rest), !!rest];
  const found = (row: BenchmarkResultRow) => formatShare(row.recall_at_k);
  const time = (row: BenchmarkResultRow) => formatTime(row.latency_ms_p50);
  const size = (row: BenchmarkResultRow) => formatBytes(row.index_size_bytes);
  const best = {
    found: bestOf(results, (row) => -row.recall_at_k, found),
    time: bestOf(results, (row) => row.latency_ms_p50, time),
    size: bestOf(results, (row) => row.index_size_bytes, size),
  };
  return (
    <div className="mt-6">
      <p className="mb-3">Measured over {plural(num_vectors, "passage")}, asking for the {k} nearest.</p>
      <DataTable
        caption="The recipes compared" compact pinFirst sort={sort} onSort={onSort}
        head={[
          { label: "Recipe", sort: "recipe" },
          { label: MEASURES.recall.label, right: true, sort: "recall" },
          { label: "NDCG", right: true, sort: "ndcg", wideOnly },
          { label: "MRR", right: true, sort: "mrr", wideOnly },
          { label: "Typical time", right: true, sort: "time" },
          { label: "Slow time", right: true, sort: "slow", wideOnly },
          { label: "Per second", right: true, sort: "perSecond", wideOnly },
          { label: MEASURES.build.label, right: true, sort: "build", wideOnly },
          { label: "Size of the index", right: true, sort: "size", wideOnly },
        ]}
      >
        {rows.map((row) => (
          <tr key={row.recipe}>
            <td>
              <RecipeTag id={row.recipe} recipes={recipes} short />
              <code className="block font-mono text-[0.8125rem] text-fg-muted">{row.factory_string}</code>
            </td>
            <td className={right}><Marked best={found(row) === best.found}>{found(row)}</Marked></td>
            <td className={left}>{row.ndcg_at_k.toFixed(3)}</td>
            <td className={left}>{row.mrr.toFixed(3)}</td>
            <td className={cn(right, rest && "max-sm:!pe-1")}><Marked best={time(row) === best.time}>{time(row)}</Marked></td>
            <td className={left}>{formatTime(row.latency_ms_p95)}</td>
            <td className={left}>{formatWhole(row.queries_per_sec)}</td>
            <td className={left}>{formatTime(row.build_seconds * 1000)}</td>
            <td className={left}><Marked best={size(row) === best.size}>{size(row)}</Marked></td>
          </tr>
        ))}
      </DataTable>
      {toggle}
      <Popover title="What is measured" trigger={<button type="button" className="link mt-3 min-h-6 text-sm">What these numbers mean</button>}>
        <dl className="space-y-3">
          {[
            [MEASURES.recall.label, MEASURES.recall.what],
            ["Slow time", GLOSSARY.p95.definition],
            ["Under each name", GLOSSARY["factory-string"].definition],
          ].map(([label, what]) => (
            <div key={label}>
              <dt className="font-semibold">{label}</dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      </Popover>
      {skipped.length > 0 && (
        <Note tone="warning" className="mt-4" title={`${plural(skipped.length, "recipe")} could not be measured`}>
          <ul className="space-y-1">
            {skipped.map(({ recipe, reason }) => <li key={recipe}><span className="font-semibold">{recipeName(recipe, recipes)}:</span> {reason}</li>)}
          </ul>
        </Note>
      )}
      {artifact && <p className="mt-3 break-all text-sm text-fg-muted">The server keeps these results in <code className="font-mono">{artifact}</code></p>}
    </div>
  );
}

/** What the best one reads, by the lowest `value`. Compared as shown: where all read the same, none of them won. */
function bestOf(rows: readonly BenchmarkResultRow[], value: (row: BenchmarkResultRow) => number, show: (row: BenchmarkResultRow) => string): string | null {
  const [first] = [...rows].sort((a, b) => value(a) - value(b));
  return first && rows.some((row) => show(row) !== show(first)) ? show(first) : null;
}

function Marked({ best, children }: { best: boolean; children: string }) {
  if (!best) return children;
  return (
    <span className="font-semibold text-accent-text">
      <span className="me-1.5 text-xs font-semibold">best</span>
      {children}
    </span>
  );
}
