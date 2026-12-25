import { EVERY_RECIPE } from "@/lib/lab/recipes";
import type { GlossaryId } from "@/lib/learn/glossary";
import { ANSWER_STEPS, FILE_STEPS, STEPS } from "@/lib/learn/steps";
import { learnHref } from "@/lib/learn/terms";
import { indexAnchor, recipeWith, settingAnchor, stepAnchor } from "./anchors";

type Place = { name: string; href: string };

/** Where else on the page a term comes up: the step or the index that goes by it first, then the others. */
export function placesOf(id: GlossaryId): Place[] {
  const steps = [...FILE_STEPS, ...ANSWER_STEPS];
  const named = steps.filter((step) => STEPS[step].term === id);
  const using = steps.filter((step) => STEPS[step].term !== id && STEPS[step].words.includes(id));
  const set = recipeWith(id);
  return [
    ...[...named, ...using].map((step) => ({ name: STEPS[step].name, href: learnHref(stepAnchor(step)) })),
    ...EVERY_RECIPE.filter((recipe) => recipe.kind === id).map(({ kind, name }) => ({ name, href: learnHref(indexAnchor(kind)) })),
    ...(set ? [{ name: set.name, href: learnHref(settingAnchor(id)) }] : []),
  ];
}
