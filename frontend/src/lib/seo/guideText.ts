/**
 * The page "How it works" as a text, but for the list of the chapters, which have texts of their own (`chapterText.ts`): what
 * `components/learn/LearnPage.tsx` shows to someone without an account, with all of it open, in its order. The words are those of
 * `lib/learn`. The small titles, which the components keep to themselves, are here a second time, and
 * `tests/unit/seo/guide.test.tsx` holds them to the page. Its drawings are left out. The glossary is here too.
 */

import { GLOSSARY_LINE, LINE, SECTIONS, experimentAnchor, indexAnchor, stepAnchor } from "@/components/learn/anchors";
import { placesOf } from "@/components/learn/places";
import { saysTheSame, termsIn } from "@/components/learn/terms";
import { FAMILIES } from "@/lib/lab/recipes";
import { GLOSSARY_PATH, chapterName, chapterWith } from "@/lib/learn/addresses";
import { GLOSSARY, GLOSSARY_GROUPS } from "@/lib/learn/glossary";
import { LAB_GUIDE } from "@/lib/learn/guide";
import { FAMILY_WORDS, INDEXES } from "@/lib/learn/indexes";
import { ANSWER_STEPS, FILE_STEPS, STEPS, TWO_HALVES, type StepId } from "@/lib/learn/steps";
import { learnHref } from "@/lib/learn/terms";
import { absolute } from "@/lib/site";
import { heading, link, list, p, strong, type Block, type Words } from "./document";

export const GUIDE = { title: "How it works", line: LINE } as const;
export const TERMS = { title: "Glossary", line: GLOSSARY_LINE } as const;
export const GLOSSARY_IN_SHORT = `${Object.keys(GLOSSARY).length} terms, each by a plain name and by its usual one.`;

type SectionId = (typeof SECTIONS)[number]["id"];

/** A plain name with its usual term, unless that only says the name again. */
export const withTerm = (name: string, term: string): string => (name.toLowerCase().endsWith(term.toLowerCase()) ? name : `${name} (${term})`);

/** All of the guide under its title. */
export const textOfGuide = (): Block[] => SECTIONS.flatMap(({ id, title }) => [heading(2, title), ...PARTS[id]()]);

/** What is in each part of the guide that has not moved whole, in a line. */
export const inPart: Readonly<Partial<Record<SectionId, () => string>>> = {
  file: () => `${TWO_HALVES.file} ${FILE_STEPS.map((id) => STEPS[id].name).join(", ")}.`,
  question: () => `${TWO_HALVES.question} ${ANSWER_STEPS.map((id) => STEPS[id].name).join(", ")}.`,
  experiments: () => `${LAB_GUIDE.map(({ title }) => title).join(". ")}.`,
};

const PARTS: Readonly<Record<SectionId, () => Block[]>> = {
  file: () => [p(TWO_HALVES.file), ...FILE_STEPS.flatMap(step)],
  question: () => [p(TWO_HALVES.question), ...ANSWER_STEPS.flatMap(step)],
  kinds: () => [
    p("How each one searches, what it misses and what its settings do is told in the chapter ", link(absolute(learnHref("indexes")), chapterName("vector-indexes")), "."),
    ...FAMILIES.flatMap(({ id, kinds }) => [heading(3, FAMILY_WORDS[id].heading), list(kinds.map((kind) => [link(absolute(learnHref(indexAnchor(kind))), withTerm(INDEXES[kind].name, INDEXES[kind].term))]))]),
  ],
  experiments: () => [
    p("To do with files of your own, once you have an account."),
    ...LAB_GUIDE.flatMap(({ id, title, learn }, i) => moved(experimentAnchor(id), `${i + 1}. ${title}`, learn)),
  ],
  terms: () => [p("What each of these ", String(Object.keys(GLOSSARY).length), " terms means is in the ", link(absolute(GLOSSARY_PATH), "glossary"), ".")],
};

/** A step or an experiment: what it does, and the way to the chapter that tells it. */
function moved(anchor: string, title: string, lead: string): Block[] {
  return [heading(3, title), p(strong(lead)), p(link(absolute(learnHref(anchor)), `In the chapter “${chapterName(chapterWith(anchor)!)}”`))];
}

const step = (id: StepId, i: number): Block[] => moved(stepAnchor(id), `${i + 1}. ${STEPS[id].name}`, STEPS[id].what);

/** The glossary under its title: every term by both names, what it means, and where the course speaks of it. */
export const textOfGlossary = (): Block[] => [
  p(TERMS.line),
  ...GLOSSARY_GROUPS.flatMap(({ id: group, title }) => [
    heading(2, title),
    list(termsIn(group).map((id): Words => {
      const { name, term, definition } = GLOSSARY[id];
      const places = placesOf(id);
      return [
        strong(saysTheSame(id) ? name : `${name} (${term})`), `: ${definition}`,
        ...(places.length ? [" Where it comes up: ", ...places.flatMap((place, i): Words => [...(i ? [", "] : []), link(absolute(place.href), place.name)])] : []),
      ];
    })),
  ]),
];
