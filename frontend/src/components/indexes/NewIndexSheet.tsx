"use client";

import * as React from "react";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { ErrorBox } from "@/components/ui/ErrorBox";
import { Field, Input } from "@/components/ui/Input";
import { Note } from "@/components/ui/Note";
import { Facts } from "@/components/ui/Section";
import { Select } from "@/components/ui/Select";
import { Sheet } from "@/components/ui/Sheet";
import { Term, TermPill } from "@/components/ui/Term";
import { ApiError, indexesApi } from "@/lib/api";
import type { RecipeValidation } from "@/lib/api/types";
import { GLOSSARY } from "@/lib/learn/glossary";
import { INDEXES } from "@/lib/learn/indexes";
import { asError } from "@/lib/utils/asError";
import { cn } from "@/lib/utils/cn";
import { formatBytes, formatNumber, plural } from "@/lib/utils/format";
import { RecipeTag } from "./RecipeTag";
import { explainSetting, kindOf, startingParams, valuesOf, type ServerParam, type ServerRecipe } from "./serverRecipes";

/** The server's own rule for a name. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

type Problem = { field: string; message: string };

const SPEED: Readonly<Record<string, string>> = { exact: "Exact search", fast: "Fast search", medium: "Medium-fast search" };

/** Choose a recipe, set it, see what it takes, and build it. The server checks the settings a moment after each change. */
export function NewIndexSheet({ open, onClose, recipes, taken, building, dim, passages, onStarted }: {
  open: boolean;
  onClose: () => void;
  recipes: readonly ServerRecipe[];
  /** The names of the indexes there are. */
  taken: readonly string[];
  /** The one that is being built now. The next has to wait for it, so that each can be followed to its end. */
  building: string | null;
  /** The numbers in each vector. */
  dim: number;
  passages: number;
  onStarted: (name: string, jobId: string) => void;
}) {
  const form = React.useId();
  const [recipeId, setRecipeId] = React.useState("hnsw");
  const [every, setEvery] = React.useState(false);
  /** What was typed, by recipe: going back to one finds it as it was left. */
  const [typed, setTyped] = React.useState<Record<string, Record<string, string>>>({});
  const [ownName, setOwnName] = React.useState<string | null>(null);
  const [useIt, setUseIt] = React.useState(false);
  const [checked, setChecked] = React.useState<{ of: string; validation: RecipeValidation } | null>(null);
  /** The settings the server did not check, and why. */
  const [unchecked, setUnchecked] = React.useState<{ of: string; error: Error } | null>(null);
  const [refused, setRefused] = React.useState<{ of: string; problems: Problem[] } | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const [busy, setBusy] = React.useState(false);

  const recipe = recipes.find(({ id }) => id === recipeId);
  const name = ownName ?? freeName(recipeId, taken);
  const values: Record<string, string> = { ...(recipe && mapValues(startingParams(recipe, passages, dim), String)), ...typed[recipeId] };
  const whole = Object.values(values).every(isWhole);
  const params = mapValues(values, Number);
  const settings = JSON.stringify([recipeId, params, dim, passages]);

  const failed = unchecked?.of === settings ? unchecked.error : null;
  const checks = open && !!recipe && !recipe.unavailable && whole && !failed;
  React.useEffect(() => {
    if (!checks) return;
    const gone = new AbortController();
    const timer = window.setTimeout(() => {
      indexesApi.validateRecipe({ recipe: recipeId, params, dim, n_vectors: passages }, gone.signal).then(
        ({ validation }) => { if (!gone.signal.aborted) setChecked({ of: settings, validation }); },
        (error) => { if (!gone.signal.aborted) setUnchecked({ of: settings, error: asError(error) }); },
      );
    }, 250);
    return () => { window.clearTimeout(timer); gone.abort(); };
  }, [checks, settings]);

  const current = checked?.of === settings;
  const problems = refused?.of === settings ? refused.problems : current ? checked.validation.errors : [];
  const problemWith = (field: string) => problems.filter((problem) => problem.field === field).map(({ message }) => message).join(" ") || null;
  // What is wrong with no setting in particular is said under the recipes.
  const general = problems.filter(({ field }) => !(field in values));
  const same = taken.find((one) => sameName(one, name));
  const wrongName = !NAME.test(name)
    ? "Use letters from a to z, digits, dots, dashes and underscores, and start with a letter or a digit."
    : same ? `There is already an index called ${same}.` : null;
  const blocked = !recipe || !!recipe.unavailable || building !== null || passages === 0 || !whole || !!wrongName || problems.length > 0;

  const build = async (event: React.FormEvent) => {
    event.preventDefault();
    if (blocked || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { job_id } = await indexesApi.createIndex({ name, backend: "faiss", index_type: recipeId, build_params: params, search_params: params, make_active: useIt });
      setOwnName(null);
      setUseIt(false);
      onStarted(name, job_id);
    } catch (e) {
      const found = e instanceof ApiError ? e.details?.recipe_errors : null;
      if (Array.isArray(found)) setRefused({ of: settings, problems: found });
      else setError(asError(e));
    } finally {
      setBusy(false);
    }
  };

  const estimate = !failed && checked?.validation.recipe === recipeId ? checked.validation.estimate : null;
  const factory = GLOSSARY["factory-string"];
  return (
    <Sheet
      open={open} onClose={onClose} title="New index" description="Made from the passages on this server now. The index in use goes on answering while it is built."
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-fg-muted">{building ? `${building} is being built. The next one can start after that.` : passages > 0 ? plural(passages, "passage") : "Add files first"}</p>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" form={form} disabled={blocked} loading={busy}>Build</Button>
          </div>
        </div>
      }
    >
      <form id={form} onSubmit={build} noValidate className="space-y-9">
        <fieldset className="min-w-0">
          <legend className="font-display text-xl font-normal">Recipe</legend>
          <div className="mt-1 divide-y divide-border">
            {recipes.filter(({ id, mode }) => every || mode === "basic" || id === recipeId).map((one) => {
              const kind = kindOf(one.id);
              return (
                <label key={one.id} className={cn("flex gap-3 py-3.5", one.unavailable ? "cursor-not-allowed" : "cursor-pointer")}>
                  <input
                    type="radio" name={`${form}-recipe`} value={one.id} checked={one.id === recipeId} disabled={!!one.unavailable} onChange={() => setRecipeId(one.id)}
                    className="mt-1 h-4 w-4 shrink-0"
                  />
                  <span className="min-w-0">
                    <RecipeTag id={one.id} recipes={recipes} className={cn(one.unavailable && "opacity-60")} />
                    <span className="mt-0.5 block text-fg-muted">{one.unavailable || (kind ? INDEXES[kind].idea : one.description)}</span>
                    {!one.unavailable && (
                      <span className="mt-0.5 block text-sm text-fg-muted">
                        {SPEED[one.latency_class] ?? one.latency_class}, {one.requires_training ? `${one.training_cost} training` : "no training"}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>
          {general.map(({ message }) => <p key={message} role="alert" className="mt-1.5 font-semibold text-danger">{message}</p>)}
          <button type="button" className="link mt-2 min-h-6 text-sm" onClick={() => setEvery(!every)}>
            {every ? "Show only the basic recipes" : `Show all ${formatNumber(recipes.length)} recipes`}
          </button>
        </fieldset>

        {recipe && recipe.params.length > 0 && (
          <fieldset className="min-w-0">
            <legend className="font-display text-xl font-normal">Settings</legend>
            <div className="mt-3 space-y-5">
              {recipe.params.map((param) => (
                <Setting
                  key={param.name} id={`${form}-${param.name}`} param={param} only={valuesOf(param, dim)} {...explainSetting(param, recipe, recipes)} dim={dim} value={values[param.name]}
                  problem={isWhole(values[param.name]) ? problemWith(param.name) : "This has to be a whole number."}
                  onChange={(value) => setTyped((all) => ({ ...all, [recipeId]: { ...all[recipeId], [param.name]: value } }))}
                />
              ))}
            </div>
          </fieldset>
        )}

        <section aria-labelledby={`${form}-cost`}>
          <h3 id={`${form}-cost`} className="font-display text-xl font-normal">What it takes</h3>
          {estimate ? (
            <div aria-busy={!current} className={cn("transition-opacity", !current && "opacity-60")}>
              <Facts
                rows={[
                  ["Memory", formatBytes(estimate.memory_bytes)],
                  ["The vectors in full", formatBytes(passages * dim * 4)],
                  ...(estimate.min_training_points ? [["Passages it learns from", `at least ${formatNumber(estimate.min_training_points)}`] as [string, string]] : []),
                ]}
              />
              <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-t border-border py-2.5">
                <span className="text-fg-muted"><Term name={factory.name} term={factory.term} explanation={{ text: factory.definition }} /></span>
                <code className="break-all font-mono text-sm font-semibold">{checked?.validation.factory_string}</code>
              </div>
              {checked?.validation.warnings.map((warning) => <Note key={warning} tone="warning" className="mt-3">{warning}</Note>)}
            </div>
          ) : failed ? (
            <>
              <ErrorBox className="mt-2" title="The server did not work this out" error={failed} onRetry={() => setUnchecked(null)} />
              <p className="mt-2 text-fg-muted">You can build all the same: the server checks the settings again first.</p>
            </>
          ) : (
            <p className="mt-1 text-fg-muted">{problems.length > 0 || !whole ? "The server works this out once the settings are right." : "The server is working this out."}</p>
          )}
        </section>

        <div className="space-y-5">
          <Field label="Name" htmlFor={`${form}-name`} error={wrongName}>
            <Input id={`${form}-name`} value={name} onChange={(e) => setOwnName(e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
          <Checkbox checked={useIt} onChange={setUseIt} label="Use it as soon as it is built" description="A restart, or any change to the files, brings the default index back." />
        </div>
        <ErrorBox error={error} title="The build did not start" />
      </form>
    </Sheet>
  );
}

const isWhole = (text: string): boolean => /^\s*\d+\s*$/.test(text);

/** To the server two names are the same whatever their case, as they are the names of folders. */
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const mapValues = <A, B>(object: Record<string, A>, change: (value: A) => B): Record<string, B> =>
  Object.fromEntries(Object.entries(object).map(([key, value]) => [key, change(value)]));

/** "hnsw", or "hnsw-2" when there is one already. */
function freeName(recipe: string, taken: readonly string[]): string {
  const base = recipe.replaceAll("_", "-");
  let name = base;
  for (let n = 2; taken.some((one) => sameName(one, name)); n++) name = `${base}-${n}`;
  return name;
}

/** One setting of a recipe: any number in a range, or one of a list where only some numbers will do. */
function Setting({ id, param: { name, minimum, maximum }, only, label, what, dim, value, problem, onChange }: {
  id: string;
  param: ServerParam;
  /** The only values it can have, where there are such. */
  only: number[] | null;
  label: string;
  what: string;
  dim: number;
  value: string;
  problem: string | null;
  onChange: (value: string) => void;
}) {
  const may = only ? `It has to divide the ${formatNumber(dim)} numbers in a vector.` : `From ${formatNumber(minimum)} to ${formatNumber(maximum)}.`;
  const field = { id, value, onChange: ({ target }: { target: { value: string } }) => onChange(target.value) };
  return (
    <Field label={label} htmlFor={id} term={<TermPill term={name} />} hint={`${what} ${may}`} error={problem}>
      {only
        ? <Select {...field} options={only.map((one) => ({ value: String(one), label: formatNumber(one) }))} />
        : <Input {...field} type="number" inputMode="numeric" min={minimum} max={maximum} />}
    </Field>
  );
}
