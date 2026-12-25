/** The recipes the lab offers, and what their settings may be for the passages at hand. */

import { formatNumber } from "@/lib/utils/format";
import type { ComposedRecipe } from "./custom";
import { flat } from "./flat";
import { hnsw } from "./hnsw";
import { ivf } from "./ivf";
import { ivfpq } from "./ivfpq";
import type { Settings } from "./parts";
import { COMPOSED } from "./parts/registry";
import { pq } from "./pq";
import { trees } from "./trees";
import type { IndexKind, ParamSpec, Recipe } from "./types";

/** The five basic kinds. The home page and a first visit to the Indexes room keep to these. */
export const RECIPES: readonly Recipe[] = [flat, ivf, hnsw, pq, ivfpq];

/** The idea an index rests on. Every kind belongs to one, and is coloured by it. */
export type FamilyId = "exact" | "part" | "links" | "less" | "both" | "own";

/** Every kind, under the idea it rests on, in the order the Build list shows them: the simplest first. */
export const FAMILIES: readonly { id: FamilyId; kinds: readonly IndexKind[] }[] = [
  { id: "exact", kinds: ["flat"] },
  { id: "part", kinds: ["ivf", "trees", "imi", "ivfhnsw"] },
  { id: "links", kinds: ["hnsw"] },
  { id: "less", kinds: ["sq", "pq", "opq", "lsh"] },
  { id: "both", kinds: ["ivfpq", "hnswpq", "opqivfpq"] },
  { id: "own", kinds: ["custom"] },
];

export function recipeFor(kind: IndexKind): Recipe {
  const recipe = [...RECIPES, trees, ...COMPOSED].find((one) => one.kind === kind);
  if (!recipe) throw new Error(`The lab has no recipe called “${kind}”.`);
  return recipe;
}

/** Every recipe the lab has, in the order of `FAMILIES`. */
export const EVERY_RECIPE: readonly Recipe[] = FAMILIES.flatMap(({ kinds }) => kinds.map(recipeFor));

/** The recipe of a kind that is put together from parts, with what only those can say (`custom.ts`); null for the others. */
export function composedFor(kind: IndexKind): ComposedRecipe | null {
  return COMPOSED.find((one) => one.kind === kind) ?? null;
}

/** What settings are suggested and checked by. A recipe made of parts (`custom.ts`) has a say in it, because its parts depend on each other. */
type Checked = Pick<Recipe, "name" | "params"> & {
  suggest?(spec: ParamSpec, settings: Settings, count: number, dim: number): number;
  problem?(key: string, settings: Settings, dim: number): string | null;
};

/** A setting that cannot be used as it is, and why, in words for the person choosing it. */
export type ParamProblem = { key: string; message: string };

const applies = ({ only }: ParamSpec, settings: Settings): boolean => !only || only(settings);

/** The settings of a recipe that apply, given the others: those of a part do not while that part is not chosen. */
export const applying = ({ params }: Pick<Recipe, "params">, settings: Settings): ParamSpec[] => params.filter((spec) => applies(spec, settings));

/** These settings without the ones that do not apply. One that the recipe does not have at all stays: that is a mistake to be told of. */
function inUse(recipe: Pick<Recipe, "params">, settings: Settings): Record<string, number> {
  const used = new Set(applying(recipe, settings).map(({ key }) => key));
  const idle = new Set(recipe.params.map(({ key }) => key).filter((key) => !used.has(key)));
  return Object.fromEntries(Object.entries(settings).filter(([key]) => !idle.has(key)));
}

/** What is wrong with these settings, build and search alike, for `count` passages of `dim` numbers each. */
export function checkParams(recipe: Checked, params: Settings, count: number, dim: number): ParamProblem[] {
  // A choice there is not leaves open which of the other settings apply, so nothing can be said of those.
  const unknown = recipe.params.flatMap((spec) => {
    const message = spec.key in params ? notAChoice(spec, params[spec.key]) : null;
    return message ? [{ key: spec.key, message }] : [];
  });
  if (unknown.length) return unknown;
  const settings = inUse(recipe, params);
  const specs = applying(recipe, settings);
  return Object.keys(settings).flatMap((key) => {
    const spec = specs.find((one) => one.key === key);
    const message = spec ? problemWith(recipe, spec, settings, count, dim) : `${recipe.name} has no setting called “${key}”.`;
    return message ? [{ key, message }] : [];
  });
}

/**
 * A sensible value for every setting that applies, for `count` passages of `dim` numbers each: what the recipe suggests, or
 * its default, lowered as far as it takes for `checkParams` to have nothing against it. Settings already `chosen` stay as
 * they are, and the others are made to fit them.
 */
export function suggestedParams(recipe: Checked, count: number, dim: number, chosen: Settings = {}): Record<string, number> {
  return fitParams(recipe, count, dim, chosen, {});
}

/**
 * The settings `chosen`, and every other one that applies as `wanted`, or else as suggested, but lowered as far as it takes
 * for `checkParams` to have nothing against it. What is chosen and does not apply is left out.
 */
export function fitParams(recipe: Checked, count: number, dim: number, chosen: Settings, wanted: Settings): Record<string, number> {
  let params: Record<string, number> = { ...chosen };
  // Choices first: they decide which of the others apply. Search settings last: the cells to search cannot be more than the cells there are.
  const turns = [({ choices }: ParamSpec) => !!choices, ({ when }: ParamSpec) => when === "build", ({ when }: ParamSpec) => when === "search"];
  for (const isNow of turns) {
    for (const spec of recipe.params.filter(isNow)) {
      const { key, min, max, step } = spec;
      if (params[key] !== undefined || !applies(spec, params)) continue;
      const value = wanted[key] ?? recipe.suggest?.(spec, params, count, dim) ?? spec.suggest?.(count, dim) ?? spec.default;
      params[key] = allowedBelow(spec, Math.min(Math.max(value, min), max));
      while (params[key] > min && problemWith(recipe, spec, params, count, dim)) params[key] -= step;
    }
    params = inUse(recipe, params);
  }
  return params;
}

/** Why a value is none of those a setting offers; null if it is one, or if the setting is an amount. */
export const notAChoice = ({ label, choices }: ParamSpec, value: number): string | null =>
  (choices && !choices.some((choice) => choice.value === value) ? `${label} must be one of these: ${choices.map((choice) => choice.label).join(", ")}.` : null);

/** The settings that count passages, or cells with passages in them. */
const COUNT_PASSAGES: ReadonlySet<string> = new Set(["nlist", "nprobe", "rerank", "search_k", "efSearch", "efConstruction"]);

/** The first thing wrong with one setting. A label may name one thing or many, so what follows it is always "must", "can" or "cannot". */
function problemWith(recipe: Checked, spec: ParamSpec, settings: Settings, count: number, dim: number): string | null {
  const { key, label, min, max, step } = spec;
  const value = settings[key];
  if (!Number.isFinite(value)) return `${label} must be a number.`;
  if (value < min) return `${label} cannot be less than ${formatNumber(min)}.`;
  if (value > max) return `${label} cannot be more than ${formatNumber(max)}.`;
  const below = allowedBelow(spec, value);
  if (value - below > 1e-9) {
    const either = [below, below + step].filter((allowed) => allowed <= max).map(formatNumber).join(" or ");
    return `${label} can be ${either}, not ${formatNumber(value)}.`;
  }
  const cells = settings.nlist ?? 4 ** settings.imi_bits; // in two-part clusters: one for every pair of centres
  if (key === "nprobe" && value > cells) return `${label} cannot be more than the number of cells, ${formatNumber(cells)}.`;
  // A search passes over empty cells, so it can look into no more of them than there are passages. The least a setting can be is always allowed.
  if (COUNT_PASSAGES.has(key) && value > Math.max(count, min)) return `${label} cannot be more than the number of passages, ${formatNumber(count)}.`;
  if ((key === "m" || key === "pca_d") && value > dim) return `${label} cannot be more than the numbers in a vector, ${formatNumber(dim)}.`;
  return recipe.problem?.(key, settings, dim) ?? null;
}

/** The nearest value at or below this one that the setting's steps reach. */
function allowedBelow({ min, step }: ParamSpec, value: number): number {
  return min + Math.floor((value - min) / step + 1e-9) * step;
}
