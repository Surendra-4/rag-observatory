/** The server's recipes beside the lab's: which are the same kind of index, what their settings are called, and what to start from. */

import { indexName } from "@/components/charts/indexKinds";
import type { RecipeSpec } from "@/lib/api/types";
import type { IndexKind } from "@/lib/lab/types";
import { SETTINGS } from "@/lib/learn/indexes";

export type ServerRecipe = RecipeSpec;
export type ServerParam = ServerRecipe["params"][number];

/** The recipes that are also a kind of index in the lab. They carry its name and its mark here too. */
const KINDS: Readonly<Record<string, IndexKind>> = { flat: "flat", ivf: "ivf", hnsw: "hnsw", pq: "pq", ivf_pq: "ivfpq" };

export const kindOf = (recipe: string): IndexKind | undefined => KINDS[recipe];

/** What a recipe is called on the page. */
export function recipeName(id: string, recipes: readonly ServerRecipe[]): string {
  const kind = kindOf(id);
  return kind ? indexName(kind) : recipes.find((recipe) => recipe.id === id)?.label ?? id;
}

/** What the lab calls the settings that have another name on the server. The others are called the same. */
const IN_THE_LAB: Readonly<Record<string, string>> = { pq_m: "m", pq_nbits: "nbits" };

/** What a setting is called and what it does: in the words of the lab where it has the setting too, else in the server's. */
export function explainSetting(param: ServerParam, recipe: ServerRecipe, recipes: readonly ServerRecipe[]): { label: string; what: string } {
  const known = Object.entries(SETTINGS).find(([key]) => key === (IN_THE_LAB[param.name] ?? param.name))?.[1];
  // Its own name for one ends with the word for it in brackets, and that word stands beside it already.
  if (!known) return { label: param.label.replace(` (${param.name})`, ""), what: param.description };
  // Where a recipe says something else about a setting than the lab's kinds do, that is worth knowing too.
  const usual = recipes.filter(({ id }) => kindOf(id)).flatMap(({ params }) => params).find(({ name }) => name === param.name)?.description;
  const special = !kindOf(recipe.id) && usual !== undefined && usual !== param.description;
  return { label: known.label, what: special ? `${known.what} ${param.description}` : known.what };
}

/** The settings that have to divide the numbers in a vector evenly. */
const DIVIDES = new Set(["pq_m", "opq_m"]);

/** The only values a setting can have. Null when any whole number in its range will do. */
export function valuesOf({ name, minimum, maximum }: ServerParam, dim: number): number[] | null {
  if (!DIVIDES.has(name) || dim < 1) return null;
  return Array.from({ length: maximum - minimum + 1 }, (_, i) => minimum + i).filter((value) => dim % value === 0);
}

/**
 * What the settings of a recipe start from: the server's defaults, made to fit the passages there are. The cells follow
 * their number, as the server advises and as in the lab. Every bit of a code takes twice as many passages to learn, so
 * a small library gets shorter codes.
 */
export function startingParams(recipe: ServerRecipe, passages: number, dim: number): Record<string, number> {
  const cells = Math.max(Math.round(Math.sqrt(passages)), 1);
  const fits: Record<string, (usual: number) => number> = {
    nlist: () => cells,
    nprobe: (usual) => Math.min(usual, cells),
    pq_nbits: (usual) => Math.min(usual, Math.floor(Math.log2(Math.max(passages, 2)))),
  };
  return Object.fromEntries(recipe.params.map((param) => {
    const { name, default: usual, minimum, maximum } = param;
    const value = Math.min(Math.max(fits[name]?.(usual) ?? usual, minimum), maximum);
    return [name, valuesOf(param, dim)?.findLast((allowed) => allowed <= value) ?? value];
  }));
}
