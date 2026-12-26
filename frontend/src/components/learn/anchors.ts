/**
 * The places of the course "How it works", for `learnHref`, which knows the page that each has moved to. A term has its bare id, as in /learn/glossary#bm25, because every
 * pill in the product leads there; the rest say what they are, since "prompt" is a term and a step.
 *
 * Every page with a step or a term on it reads this file, so it holds names alone. What asks the lab about a setting is in `kindSettings.ts`.
 */

import type { IndexKind } from "@/lib/lab/types";

/** What the course is, under its name. */
export const LINE = "Retrieval-augmented generation (RAG), chapter by chapter, and every step this site takes with your files and your questions.";
/** What the glossary is, under its name. */
export const GLOSSARY_LINE = "The words of retrieval-augmented generation (RAG), each by the plain name it goes by here and by its usual one.";

/** The list of the chapters, which /learn begins with. */
export const CHAPTERS_PART = { id: "chapters", title: "The chapters" } as const;

/**
 * The parts that come after it, in order: what no chapter has taken over yet, and the ways on to what has moved. The last two have moved whole. Their old
 * places, "indexes" and "glossary", are in the line that leads on: here a press on "Glossary" stays on the page, and an old link does not.
 */
export const SECTIONS = [
  { id: "file", title: "What happens to a file" },
  { id: "question", title: "What happens to a question" },
  { id: "kinds", title: "The kinds of index" },
  { id: "experiments", title: "Experiments" },
  { id: "terms", title: "Glossary" },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

export const stepAnchor = (id: string): string => `step-${id}`;
export const indexAnchor = (kind: IndexKind): string => `index-${kind}`;
export const settingAnchor = (key: string): string => `setting-${key}`;
export const experimentAnchor = (id: string): string => `experiment-${id}`;
/** A part of the glossary. No term is called so. */
export const termsAnchor = (group: string): string => `terms-${group}`;
