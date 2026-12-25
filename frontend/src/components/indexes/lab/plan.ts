/** The parts an index is made of, station by station. */

import { STATIONS, type Parts, type Station } from "@/lib/lab/compose";
import { choicesFor } from "@/lib/lab/custom";
import type { Plan, Settings } from "@/lib/lab/parts";
import { checkParams, composedFor, recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { IndexKind, Recipe } from "@/lib/lab/types";
import { termOf } from "@/lib/learn/terms";

export type PartId = keyof Parts;

const NO_PARTS: Plan = { change: null, sort: null, keep: null, visit: "scan" };

/** The basic kinds have recipes of their own, but do the same as these parts. */
const FIRST_KINDS: Partial<Record<IndexKind, Plan>> = {
  flat: NO_PARTS,
  ivf: { ...NO_PARTS, sort: "ivf" },
  hnsw: { ...NO_PARTS, visit: "graph" },
  pq: { ...NO_PARTS, keep: "pq" },
  ivfpq: { ...NO_PARTS, sort: "ivf", keep: "pq" },
};

/** What an index with these settings does at each station; null for trees, which go through none. */
export const planOf = ({ kind, params }: { kind: IndexKind; params: Settings }): Plan | null => composedFor(kind)?.planOf(params) ?? FIRST_KINDS[kind] ?? null;

/** The part a plan has at a station; null where it leaves the vectors as they are, or scores every one. */
export function partAt(plan: Plan, station: Station): PartId | null {
  const chosen = plan[station];
  return chosen === "scan" ? null : chosen === "graph" ? "hnsw" : chosen;
}

/** The parts of a plan, in the order the vectors go through them. */
export const partsIn = (plan: Plan): { station: Station; id: PartId }[] =>
  STATIONS.flatMap((station) => {
    const id = partAt(plan, station);
    return id ? [{ station, id }] : [];
  });

/** The name of an index: "Graph", or "Your own: graph + compressed" for one that someone put together. */
export function calledFor(kind: IndexKind, settings: Settings): string {
  const { name } = recipeFor(kind);
  const parts = kind === "custom" && composedFor(kind)?.nameOf(settings);
  return parts ? `${name}: ${parts[0].toLowerCase()}${parts.slice(1)}` : name;
}

/** The usual name that goes with it: "HNSW". One that someone put together has only the line FAISS makes it from, and none where FAISS has no index like it. */
export function usualTerm(kind: IndexKind, settings: Settings, dim: number): ReturnType<typeof termOf> | null {
  if (kind !== "custom") return termOf(kind);
  const factory = composedFor(kind)?.inFaiss(settings, dim).factory;
  return factory ? { ...termOf("factory-string"), term: factory } : null;
}

/** How many numbers a vector has once it is changed. */
export const numbersLeft = (plan: Plan | null, { pca_d }: Settings, dim: number): number => (plan?.change === "pca" ? pca_d : dim);

/** What a question is scored against in place of the whole vectors; null where it is those. */
export const shortFormOf = ({ change, keep }: Plan): "sq" | "pq" | "lsh" | "pca" | null => keep ?? (change === "pca" ? change : null);

/** What someone chose, with the four parts of "Your own": those all count as chosen, so that none gives way to another in secret. */
export const withItsParts = (kind: IndexKind, chosen: Settings = {}): Settings => {
  const plan = kind === "custom" && planOf({ kind, params: chosen });
  return plan ? { ...choicesFor(plan), ...chosen } : chosen;
};

/**
 * What is chosen once a setting has another value. A new part of "Your own" keeps the settings it shares with the one
 * before, but may allow them less: then that choice goes, and what is suggested takes its place.
 */
export function chosenWith(recipe: Recipe, chosen: Settings, key: string, value: number, count: number, dim: number): Settings {
  const next = { ...withItsParts(recipe.kind, chosen), [key]: value };
  const isPart = (one: string) => recipe.params.some((spec) => spec.key === one && spec.choices);
  if (!isPart(key)) return next;
  const refused = checkParams(recipe, suggestedParams(recipe, count, dim, next), count, dim).map((problem) => problem.key);
  return Object.fromEntries(Object.entries(next).filter(([one]) => isPart(one) || !refused.includes(one)));
}

/** What is suggested for one setting, given everything else someone chose. */
export function suggestedFor(recipe: Recipe, chosen: Settings, key: string, count: number, dim: number): number {
  const { [key]: _, ...others } = withItsParts(recipe.kind, chosen);
  return suggestedParams(recipe, count, dim, others)[key];
}
