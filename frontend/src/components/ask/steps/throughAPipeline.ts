/**
 * What is true of the usual steps where a question went through a pipeline of one's own: it can leave out a step that the site
 * always takes, or take it another way. Of an answer as the site makes it, all of this says what was always said.
 */

import type { RetrievalResult } from "@/lib/api";
import type { MergeStep, NotRun, RankedList, SearchSteps } from "@/lib/api/steps";
import { NOT_RUN } from "@/lib/learn/steps";
import { ofItsOwnSet } from "@/lib/utils/evidence";

/** The server tells the three steps of a pipeline only of a question that went through one. */
export const isThrough = (steps: Partial<SearchSteps> | null | undefined): boolean => !!steps?.narrowed;

/** How many files were not searched, because the pipeline's passages are not made for them yet. The server says it only where there are any. */
export const notMadeOf = (steps: Partial<SearchSteps> | null | undefined): number => steps?.narrowed?.not_made ?? 0;

/** Why a step did not run, for each reason. What a pipeline leaves out is its owner's choice, and no setting of the admin's. */
export function reasonsIn(steps: SearchSteps): Readonly<Record<NotRun, string>> {
  const { narrowed } = steps;
  if (!narrowed) return NOT_RUN;
  return { ...NOT_RUN, switched_off: NOT_RUN.not_chosen, ...(narrowed.searched === 0 && !!narrowed.of && { nothing_to_read: "This pipeline left no passage to search." }) };
}

export const reasonIn = (steps: SearchSteps, reason: string | null): string => (reason ? reasonsIn(steps)[reason as NotRun] ?? NOT_RUN.not_chosen : "");

/** The one search that ran, where a pipeline has no other: then there is nothing to merge. */
export function onlySearch(steps: SearchSteps): "meaning_search" | "word_search" | null {
  if (!isThrough(steps) || steps.meaning_search.ran === steps.word_search.ran) return null;
  return steps.meaning_search.ran ? "meaning_search" : "word_search";
}

/** Whether the lists were merged by the places in them: then each score is what those add up to. The steps do not name the other way, by scores. */
export const byPlace = ({ rrf_k, passages }: MergeStep): boolean =>
  passages.every(({ score, ranks }) => Math.abs(score - Object.values(ranks).reduce((sum, place) => sum + 1 / (rrf_k + place), 0)) < 1e-6);

/** Of which search of a mode a list is, by its name: "vector:round_2_variant_1" is of the second. */
export const searchOf = ({ label }: RankedList): number => Number(/^[^:]*:round_(\d+)/.exec(label)?.[1] ?? 1);

/** The lists that the merge was made of. A mode merges each of its searches by itself, and the steps hold one of these merges. */
export const mergedOf = ({ merge }: SearchSteps, lists: readonly RankedList[]): readonly RankedList[] =>
  (merge.of_search === undefined ? lists : lists.filter((list) => searchOf(list) === merge.of_search));

const NTH = ["first", "second", "third", "fourth", "fifth", "sixth"];
/** "the second search" */
export const nthSearch = (n: number): string => (NTH[n - 1] ? `the ${NTH[n - 1]} search` : `search ${n}`);

/** Whether the passages are of a set that the pipeline made for itself. Those are not on the map, which is drawn of the library's. */
export const ofAnotherCut = (steps: SearchSteps): boolean => isThrough(steps) && Object.keys(steps.passages).some(ofItsOwnSet);

/** `steps` with every passage that was sent. A pipeline can bring one in that neither search had found, and the steps then name it without its words. */
export function withSources<T extends SearchSteps>(steps: T, sources: readonly RetrievalResult[]): T {
  const missing = sources.filter(({ chunk_id }) => chunk_id && !(chunk_id in steps.passages));
  if (!isThrough(steps) || !missing.length) return steps;
  const passages = Object.fromEntries(missing.map(({ chunk_id, doc_id = null, document_name = null, chunk_index = null, page_number = null, text, chars }) => (
    [chunk_id, { doc_id, document_name, chunk_index, page_number, text, chars: chars ?? Array.from(text).length }]
  )));
  return { ...steps, passages: { ...steps.passages, ...passages } };
}
