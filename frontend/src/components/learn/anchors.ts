/**
 * The addresses on the page "How it works", for `learnHref`. A term has its bare id, as in /learn#bm25, because every
 * pill in the product leads there; the rest say what they are, since "prompt" is a term and a step.
 */

import { applying, EVERY_RECIPE, recipeFor } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import type { SettingKey } from "@/lib/learn/indexes";

/** The parts of the page, in order. */
export const SECTIONS = [
  { id: "file", title: "What happens to a file" },
  { id: "question", title: "What happens to a question" },
  { id: "indexes", title: "The kinds of index" },
  { id: "experiments", title: "Experiments" },
  { id: "glossary", title: "Glossary" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

export const stepAnchor = (id: string): string => `step-${id}`;
export const indexAnchor = (kind: IndexKind): string => `index-${kind}`;
export const settingAnchor = (key: string): string => `setting-${key}`;

/** The settings a kind is built and searched with. "Your own" has those of all its parts, and is asked only for what no other kind has. */
export function settingsOf(kind: IndexKind): SettingKey[] {
  const recipe = recipeFor(kind);
  const others = EVERY_RECIPE.filter((other) => other !== recipe).flatMap(({ params }) => params.map(({ key }) => key));
  const own = kind === "custom" ? recipe.params.filter(({ key, choices }) => !choices && !others.includes(key)) : applying(recipe, {});
  return own.map(({ key }) => key as SettingKey);
}

/** The recipe at which the address of a setting is: the first that has it. */
export const recipeWith = (key: string) => EVERY_RECIPE.find(({ kind }) => settingsOf(kind).some((one) => one === key));
export const experimentAnchor = (id: string): string => `experiment-${id}`;

/** The places that hold a figure, in the order of the page. */
const FIGURES = [stepAnchor("cut"), stepAnchor("merge"), ...EVERY_RECIPE.map(({ kind }) => indexAnchor(kind))];

/** The number of the figure at a place. It stays the same while steps are closed, which are then not there to be counted. */
export const figureNumber = (anchor: string): number => FIGURES.indexOf(anchor) + 1;
