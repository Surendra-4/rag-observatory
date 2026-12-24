"use client";

import * as React from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmButton } from "@/components/ui/ConfirmButton";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { LayersIcon, PlusIcon } from "@/components/ui/icons";
import { EmptyState, PageHeader, Panel } from "@/components/ui/Page";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Waiting } from "@/components/ui/Section";
import { useToast } from "@/components/ui/Toast";
import { ApiError, indexesApi, statusApi } from "@/lib/api";
import type { CompatibilityReport, IndexProfile, RecipeSpec, StatusResponse } from "@/lib/api/types";
import { useJobProgress } from "@/lib/hooks/useJobProgress";
import { cn } from "@/lib/utils/cn";
import { formatNumber, formatWhen } from "@/lib/utils/format";
import { CompareRecipes } from "./CompareRecipes";
import { NewIndexSheet } from "./NewIndexSheet";

/** Build other ways to search the library, measure them, and choose the one in use. */
export function IndexLab() {
  const toast = useToast();
  const [indexes, setIndexes] = React.useState<IndexProfile[] | null>(null);
  const [status, setStatus] = React.useState<StatusResponse | null>(null);
  const [recipes, setRecipes] = React.useState<RecipeSpec[]>([]);
  const [error, setError] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [compat, setCompat] = React.useState<Record<string, CompatibilityReport>>({});
  const [creating, setCreating] = React.useState(false);
  const build = useJobProgress();
  const building = React.useRef<string | null>(null);

  const load = React.useCallback(async () => {
    setError(null);
    try {
      const s = await statusApi.getStatus();
      setStatus(s);
      if (s.hosted) return;
      const [list, r] = await Promise.all([indexesApi.listIndexes(), indexesApi.listRecipes().catch(() => ({ recipes: [] as RecipeSpec[] }))]);
      setIndexes(list.indexes);
      setRecipes(r.recipes);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    }
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  React.useEffect(() => {
    if (!build.done) return;
    if (build.progress?.status === "succeeded") toast(`Built ${building.current ?? "the index"}`);
    else toast(`Couldn’t build ${building.current ?? "the index"}`, "problem");
    void load();
  }, [build.done]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (name: string, action: () => Promise<unknown>, done: string) => {
    setBusy(name);
    setError(null);
    try {
      await action();
      toast(done);
      await load();
    } catch (e) {
      // A 409 explains why an index can't be used with the current settings.
      const report = e instanceof ApiError && e.status === 409 ? (e.details?.compatibility as CompatibilityReport | undefined) : undefined;
      if (report) setCompat((c) => ({ ...c, [name]: report }));
      else setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(null);
    }
  };
  const check = async (name: string) => {
    try {
      const res = await indexesApi.getCompatibility(name);
      setCompat((c) => ({ ...c, [name]: res.report }));
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    }
  };

  const header = (
    <PageHeader
      title="Indexes"
      description="Try faster or smaller ways to search your files, measure them against an exact search, and choose the one that answers questions."
      actions={status && !status.hosted && (
        <>
          <a href="#compare" className="chip">Compare recipes</a>
          <Button onClick={() => setCreating(true)}><PlusIcon />New index</Button>
        </>
      )}
    />
  );

  if (status?.hosted) {
    return (
      <>
        {header}
        <EmptyState icon={<LayersIcon />} title="The index lab runs on the full version">
          Building FAISS indexes from 11 recipes, measuring them (recall, NDCG, MRR, speed and size) and switching the live index need a server
          with its own disk. This online server keeps everything in its database instead.{" "}
          <a href="https://github.com/Surendra-4/rag-observatory#quickstart" className="link text-fg">Run it on your own computer</a>
        </EmptyState>
      </>
    );
  }
  if (!status || !indexes) return <>{header}{error ? <ErrorBox error={error} onRetry={load} /> : <Waiting label="Loading indexes" />}</>;

  const live = status.active_index_name ?? null;
  const label = (id: string) => recipes.find((r) => r.id === id)?.label ?? id;
  return (
    <div className="space-y-6">
      {header}
      <ErrorBox error={error} onRetry={load} />

      <Panel
        title="Answering questions now"
        actions={live && <Button variant="secondary" size="sm" loading={busy === "default"} onClick={() => act("default", indexesApi.activateDefault, "Back to the default index")}>Use default retrieval</Button>}
      >
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <p className="text-2xl font-extrabold tracking-[-0.02em]">{live ?? "default index"}</p>
          <div className="flex flex-wrap gap-2 text-sm">
            <Badge>{live ? "faiss" : status.vector_store_backend}</Badge>
            <Badge>{formatNumber(status.chunks_indexed)} passages</Badge>
            <Badge>{status.embedder_dimension ?? "—"} dimensions</Badge>
            <Badge>{status.embedder_model}</Badge>
          </div>
        </div>
      </Panel>

      {build.progress && !build.done && (
        <Panel title={`Building ${building.current ?? "index"}`} description="This runs in the background. You can leave this page.">
          <ProgressBar value={build.progress.progress} label={build.progress.message || "Starting"} />
        </Panel>
      )}
      {build.done && build.progress?.status === "failed" && <ErrorBox error={new Error(`The index couldn’t be built: ${build.progress.error}`)} />}

      <section aria-labelledby="your-indexes">
        <h2 id="your-indexes" className="mb-4 mt-10 text-xl font-extrabold tracking-[-0.01em]">Your indexes</h2>
        {indexes.length === 0 ? (
          <EmptyState icon={<LayersIcon />} title="No indexes yet" action={<Button onClick={() => setCreating(true)}><PlusIcon />New index</Button>}>
            Build one to compare it with the default. It is made from the passages in the library now.
          </EmptyState>
        ) : (
          <ul className="grid gap-4 lg:grid-cols-2">
            {indexes.map((idx) => {
              const inUse = idx.name === live;
              const recall = idx.metrics?.recall_at_k as number | undefined;
              const report = compat[idx.name];
              return (
                <li key={idx.name} className={cn("rounded-panel border bg-surface p-6", inUse ? "border-ink" : "border-border")}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="break-all text-lg font-extrabold">{idx.name}</span>
                        {inUse && <Badge tone="accent">In use</Badge>}
                      </p>
                      <p className="text-fg-muted">{label(idx.index_type)}</p>
                    </div>
                  </div>
                  <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
                    {[
                      ["Vectors", formatNumber(idx.num_vectors)],
                      ["Dimensions", String(idx.vector_dimension)],
                      ["Recall", recall != null ? recall.toFixed(3) : "Not measured"],
                      ["Built", formatWhen(idx.created_at)],
                    ].map(([k, v]) => (
                      <div key={k}><dt className="text-fg-muted">{k}</dt><dd className="font-bold">{v}</dd></div>
                    ))}
                  </dl>
                  {report && (
                    <div role="status" className={cn("mt-4 rounded-card p-4", report.action === "reuse" ? "bg-[#1E9E6A]/10" : report.action === "rebuild" ? "bg-warning/10" : "bg-danger/10")}>
                      <p className="font-semibold">{report.message}</p>
                      {report.issues.length > 0 && (
                        <ul className="mt-1 list-inside list-disc text-sm text-fg-muted">
                          {report.issues.map((issue, i) => <li key={i}>{issue.message}{issue.severity === "rebuild" && " (needs a rebuild)"}</li>)}
                        </ul>
                      )}
                    </div>
                  )}
                  <div className="mt-5 flex flex-wrap gap-2 border-t border-border pt-4">
                    <Button size="sm" disabled={inUse || !!busy} loading={busy === idx.name} onClick={() => act(idx.name, () => indexesApi.switchIndex(idx.name), `Now answering with ${idx.name}`)}>
                      {inUse ? "In use" : "Use"}
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => check(idx.name)}>Check</Button>
                    <span className="ml-auto"><ConfirmButton disabled={!!busy} confirm="Really delete" onConfirm={() => act(idx.name, () => indexesApi.deleteIndex(idx.name), `Deleted ${idx.name}`)}>Delete</ConfirmButton></span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <CompareRecipes recipes={recipes} passages={status.chunks_indexed} />

      <NewIndexSheet
        open={creating} onClose={() => setCreating(false)} recipes={recipes}
        dim={status.embedder_dimension ?? 0} nVectors={status.chunks_indexed}
        onCreated={(name, jobId) => { building.current = name; build.start(jobId); setCreating(false); toast(`Building ${name}`); }}
      />
    </div>
  );
}
