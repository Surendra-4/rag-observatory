"use client";

import * as React from "react";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Input } from "@/components/ui/Input";
import { Waiting } from "@/components/ui/Section";
import { Panel } from "@/components/ui/Page";
import { useToast } from "@/components/ui/Toast";
import { Toggle } from "@/components/ui/Toggle";
import { runtimeConfigApi } from "@/lib/api";

/**
 * Runtime retrieval controls — *live* settings that apply to the running
 * pipeline immediately (no rebuild). Index-construction settings live in the
 * Indexes tab because changing them requires a rebuild.
 */
interface LiveState {
  reranker_enabled: boolean;
  expansion_enabled: boolean;
  retrieval_k_default: number;
  retrieval_rrf_k: number;
  retrieval_candidates_per_modality: number;
  cache_enabled: boolean;
}

const SWITCHES = [
  { key: "reranker_enabled", label: "Read the best passages twice", hint: "A second model checks the top results and reorders them. Better order, a little slower." },
  { key: "expansion_enabled", label: "Try other wordings", hint: "The chat model rewrites the question several ways and searches for each. Finds more, costs extra model calls." },
  { key: "cache_enabled", label: "Remember recent searches", hint: "The same question is answered from memory until the library changes." },
] as const;

const NUMBERS = [
  { key: "retrieval_k_default", label: "Passages returned", hint: "When a request doesn’t say how many.", min: 1, max: 100 },
  { key: "retrieval_candidates_per_modality", label: "Considered by each search", hint: "How deep the word and meaning searches look.", min: 1, max: 200 },
  { key: "retrieval_rrf_k", label: "Merging constant (RRF k)", hint: "Higher makes first place count for less.", min: 1, max: 1000 },
] as const;

export function RetrievalTab() {
  const [live, setLive] = React.useState<Record<string, unknown> | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const toast = useToast();

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const cfg = await runtimeConfigApi.getRuntimeConfig();
      setLive(cfg.live);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const patch = async (body: Record<string, unknown>) => {
    setSaving(true);
    setError(null);
    try {
      const res = await runtimeConfigApi.patchLive(body);
      setLive(res.live);
      toast("Saved");
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setSaving(false);
    }
  };

  if (loading && !live) return <Waiting label="Loading search settings" />;
  const v = (live ?? {}) as unknown as LiveState;

  return (
    <div className="space-y-6">
      <ErrorBox error={error} onRetry={load} />
      <Panel title="How files are searched" description="Changes apply to everyone, straight away. Nothing needs rebuilding.">
        <ul className="divide-y divide-border">
          {SWITCHES.map(({ key, label, hint }) => (
            <li key={key} className="flex items-center justify-between gap-6 py-4 first:pt-0 last:pb-0">
              <div className="max-w-[60ch]"><p className="font-bold">{label}</p><p className="text-fg-muted">{hint}</p></div>
              <Toggle checked={!!v[key]} disabled={saving} label={label} onChange={(on) => patch({ [key]: on })} />
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title="Fine tuning" description="Saved when you leave a field.">
        <div className="grid gap-6 sm:grid-cols-3">
          {NUMBERS.map(({ key, ...field }) => (
            <NumberField key={key} id={key} {...field} value={Number(v[key] ?? 0)} disabled={saving} onCommit={(value) => patch({ [key]: value })} />
          ))}
        </div>
      </Panel>
    </div>
  );
}

function NumberField({ id, label, hint, value, min, max, onCommit, disabled }: {
  id: string; label: string; hint: string; value: number; min: number; max: number; onCommit: (v: number) => void; disabled?: boolean;
}) {
  const [local, setLocal] = React.useState(String(value));
  React.useEffect(() => setLocal(String(value)), [value]);

  const commit = () => {
    const n = Number(local);
    if (Number.isFinite(n) && n >= min && n <= max && n !== value) onCommit(n);
    else setLocal(String(value));
  };

  return (
    <Field label={label} htmlFor={id} hint={`${hint} ${min} to ${max}.`}>
      <Input
        id={id} type="number" min={min} max={max} value={local} disabled={disabled} onChange={(e) => setLocal(e.target.value)}
        onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      />
    </Field>
  );
}
