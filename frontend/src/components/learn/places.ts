import { EVERY_RECIPE } from "@/lib/lab/recipes";
import { chapterName, chapterPath, type ChapterSlug } from "@/lib/learn/addresses";
import { GLOSSARY, type GlossaryId } from "@/lib/learn/glossary";
import { ANSWER_STEPS, FILE_STEPS, STEPS } from "@/lib/learn/steps";
import { learnHref } from "@/lib/learn/terms";
import { indexAnchor, settingAnchor, stepAnchor } from "./anchors";
import { recipeWith } from "./kindSettings";

export type Place = { name: string; href: string };

/** Where in the course a term comes up: the step or the index that goes by it first, then the others, or the chapter that tells it. */
export function placesOf(id: GlossaryId): Place[] {
  const steps = [...FILE_STEPS, ...ANSWER_STEPS];
  const named = steps.filter((step) => STEPS[step].term === id);
  const using = steps.filter((step) => STEPS[step].term !== id && STEPS[step].words.includes(id));
  const set = recipeWith(id);
  const [chapter, section] = GLOSSARY[id].told?.split("/") ?? [];
  return [
    ...[...named, ...using].map((step) => ({ name: STEPS[step].name, href: learnHref(stepAnchor(step)) })),
    ...EVERY_RECIPE.filter((recipe) => recipe.kind === id).map(({ kind, name }) => ({ name, href: learnHref(indexAnchor(kind)) })),
    ...(set ? [{ name: set.name, href: learnHref(settingAnchor(id)) }] : []),
    ...(chapter ? [{ name: chapterName(chapter as ChapterSlug), href: `${chapterPath(chapter as ChapterSlug)}#${section}` }] : []),
  ];
}

/** Those of every term. The server works them out for the page of the glossary, which then needs nothing of the lab. */
export const everyPlace = (): Record<GlossaryId, Place[]> => Object.fromEntries((Object.keys(GLOSSARY) as GlossaryId[]).map((id) => [id, placesOf(id)])) as Record<GlossaryId, Place[]>;
