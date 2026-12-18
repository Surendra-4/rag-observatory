"use client";

import * as React from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Input } from "@/components/ui/Input";
import { Sheet } from "@/components/ui/Sheet";
import { indexesApi } from "@/lib/api";
import type { RecipeSpec, RecipeValidation } from "@/lib/api/types";
import { cn } from "@/lib/utils/cn";
import { formatBytes, formatNumber } from "@/lib/utils/format";

/** Choose a recipe, adjust it, see what it will cost, build. Every setting is checked by the server first. */
export function NewIndexSheet({ open, onClose, recipes, dim, nVectors, onCreated }: {
  open: boolean; onClose: () => void; recipes: RecipeSpec[]; dim: number; nVectors: number; onCreated: (name: string, jobId: string) => void;
}) {
  const [advanced, setAdvanced] = React.useState(false);
  const [recipeId, setRecipeId] = React.useState("hnsw");
  const [params, setParams] = React.useState<Record<string, number>>({});
  const [name, setName] = React.useState("");
  const [validation, setValidation] = React.useState<RecipeValidation | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);
  const spec = recipes.find((r) => r.id === recipeId) ?? null;
  const shown = recipes.filter((r) => advanced || r.mode === "basic" || r.id === recipeId);

  React.useEffect(() => {
    if (!spec) return;
    setParams(Object.fromEntries(spec.params.map((p) => [p.name, p.default])));
    setName((n) => (!n || /^[a-z0-9_]+-\d+$/.test(n) ? `${spec.id.replace(/_/g, "-")}-${(Date.now() % 10000).toString().padStart(4, "0")}` : n));
  }, [spec]);

  // Checked by the server (statically and by building it in FAISS) a moment after each change.
  React.useEffect(() => {
    if (!spec || dim <= 0) return;
    const t = setTimeout(() => {
      indexesApi.validateRecipe({ recipe: recipeId, params, dim, n_vectors: nVectors }).then((r) => setValidation(r.validation)).catch(() => setValidation(null));
    }, 250);
    return () => clearTimeout(t);
  }, [recipeId, params, dim, nVectors, spec]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await indexesApi.createIndex({ name: name.trim(), backend: "faiss", index_type: recipeId, build_params: params, search_params: params, make_active: false });
      onCreated(name.trim(), res.job_id);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setBusy(false);
    }
  };
  const est = validation?.estimate;
  const ready = !!validation?.ok && !!name.trim() && nVectors > 0;

  return (
    <Sheet
      open={open} onClose={onClose} title="New index" description="Made from the passages in the library now. The index in use keeps working while it builds."
      footer={
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-fg-muted">{nVectors > 0 ? `${formatNumber(nVectors)} passages` : "Add files first"}</p>
          <div className="flex gap-2"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={create} disabled={!ready} loading={busy}>Build index</Button></div>
        </div>
      }
    >
      <fieldset>
        <legend className="mb-3 text-lg font-extrabold">1. Recipe</legend>
        <div className="space-y-2">
          {shown.map((r) => (
            <label key={r.id} className={cn("flex cursor-pointer gap-3 rounded-card border p-4 transition-colors", r.id === recipeId ? "border-ink bg-surface-raised" : "border-border hover:border-border-strong")}>
              <input type="radio" name="recipe" value={r.id} checked={r.id === recipeId} onChange={() => setRecipeId(r.id)} className="mt-1 h-4 w-4" />
              <span className="min-w-0">
                <span className="font-bold">{r.label}</span>
                <span className="mt-0.5 block text-sm text-fg-muted">{r.description}</span>
                <span className="mt-2 flex flex-wrap gap-1.5"><Badge>{r.latency_class} search</Badge><Badge>{r.requires_training ? `training: ${r.training_cost}` : "no training"}</Badge></span>
              </span>
            </label>
          ))}
        </div>
        <button type="button" className="link mt-3 text-sm" onClick={() => setAdvanced(!advanced)}>{advanced ? "Show the basic recipes only" : `Show all ${recipes.length} recipes`}</button>
      </fieldset>

      <fieldset className="mt-8 space-y-5">
        <legend className="mb-3 text-lg font-extrabold">2. Settings</legend>
        <Field label="Name" htmlFor="index-name" hint="Letters, numbers and dashes."><Input id="index-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        {spec?.params.map((p) => (
          <Field key={p.name} label={p.label} htmlFor={`param-${p.name}`} hint={`${p.description} ${p.minimum} to ${formatNumber(p.maximum)}.`}>
            <Input id={`param-${p.name}`} type="number" min={p.minimum} max={p.maximum} value={params[p.name] ?? p.default} onChange={(e) => setParams((x) => ({ ...x, [p.name]: Number(e.target.value) }))} />
          </Field>
        ))}
      </fieldset>

      <section aria-live="polite" className="mt-8">
        <h3 className="mb-3 text-lg font-extrabold">3. What it will cost</h3>
        {!validation ? <p className="text-fg-muted">Checking these settings…</p> : validation.ok ? (
          <div className="rounded-card bg-surface-raised p-5">
            <dl className="grid grid-cols-2 gap-4">
              <div><dt className="text-sm text-fg-muted">Memory</dt><dd className="text-xl font-extrabold">{est ? formatBytes(est.memory_bytes) : "—"}</dd></div>
              <div><dt className="text-sm text-fg-muted">Search speed</dt><dd className="text-xl font-extrabold capitalize">{est?.latency_class ?? "—"}</dd></div>
              <div><dt className="text-sm text-fg-muted">Training</dt><dd className="text-xl font-extrabold capitalize">{est?.training_cost ?? "—"}</dd></div>
              <div><dt className="text-sm text-fg-muted">FAISS recipe</dt><dd className="break-all font-mono text-sm font-bold">{validation.factory_string}</dd></div>
            </dl>
            {validation.warnings.map((w, i) => <p key={i} className="mt-3 text-sm text-warning">{w}</p>)}
          </div>
        ) : (
          <ul role="alert" className="space-y-1 rounded-card bg-danger/10 p-4">
            {validation.errors.map((e, i) => <li key={i}><span className="font-semibold">{e.field}:</span> {e.message}</li>)}
          </ul>
        )}
      </section>
      <ErrorBox error={error} className="mt-6" />
    </Sheet>
  );
}
