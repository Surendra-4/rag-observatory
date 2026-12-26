import { applying, EVERY_RECIPE, recipeFor } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import type { SettingKey } from "@/lib/learn/indexes";

/** The settings a kind is built and searched with. "Your own" has those of all its parts, and is asked only for what no other kind has. */
export function settingsOf(kind: IndexKind): SettingKey[] {
  const recipe = recipeFor(kind);
  const others = EVERY_RECIPE.filter((other) => other !== recipe).flatMap(({ params }) => params.map(({ key }) => key));
  const own = kind === "custom" ? recipe.params.filter(({ key, choices }) => !choices && !others.includes(key)) : applying(recipe, {});
  return own.map(({ key }) => key as SettingKey);
}

/** The recipe at which the address of a setting is: the first that has it. */
export const recipeWith = (key: string) => EVERY_RECIPE.find(({ kind }) => settingsOf(kind).some((one) => one === key));

/** The number of the figure of a kind of index, in the order of the page. */
export const figureNumber = (kind: IndexKind): number => EVERY_RECIPE.findIndex((recipe) => recipe.kind === kind) + 1;

/** The settings that are explained with a kind: one that several kinds have is explained at the first of them. */
export const explainedAt = (kind: IndexKind) => settingsOf(kind).filter((key) => recipeWith(key)?.kind === kind);
