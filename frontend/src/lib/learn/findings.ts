/**
 * The posts under Findings as the guide and the other posts link to them: the question of each, with the usual term in it.
 * They are typed here, since a post comes with all of its results, and the guide runs in the reader's browser.
 */

import type { StepId } from "./steps";

const QUESTIONS = {
  "chunk-size": "What chunk size should you choose?",
  "how-many-passages": "How many passages should you hand to the model (top k)?",
  "rank-fusion": "Is reciprocal rank fusion (RRF) actually useful?",
  "second-reading": "Should a second model (a reranker) read the best passages again?",
  "which-index": "Which vector index should you build?",
  "how-small": "Quantization: how small can a vector get before search suffers?",
} as const;

export type FindingSlug = keyof typeof QUESTIONS;
export type FindingLink = { href: string; label: string };

/** The way to a post. */
export const toFinding = (slug: FindingSlug): FindingLink => ({ href: `/findings/${slug}`, label: QUESTIONS[slug] });

/** The posts that put to the test what a step of the guide tells, or its part on the kinds of index. The chapter with a step names them. */
export const MEASURED_HERE: Readonly<Partial<Record<StepId | "indexes", readonly FindingLink[]>>> = {
  cut: [toFinding("chunk-size")],
  embed: [toFinding("how-small")],
  store: [toFinding("which-index")],
  meaning_search: [toFinding("rank-fusion")],
  word_search: [toFinding("rank-fusion")],
  merge: [toFinding("rank-fusion")],
  second_reading: [toFinding("second-reading")],
  sent_on: [toFinding("how-many-passages")],
  indexes: [toFinding("which-index"), toFinding("how-small")],
};
