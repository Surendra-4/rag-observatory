/**
 * Quoted words of a file, and which passages hold them. A place is counted in "ink", the characters of a file without its
 * white space, as `ink` and `Stretch.holds` on the server have it (src/pipelines/contracts.py, src/evaluation/contracts.py).
 *
 * The server alone gives the scores. What is worked out here only shows where they come from.
 */

import type { Mark, QuestionResult, Stretch, TestQuestion } from "@/lib/api/evaluate";

/** White space as Python's `str.split` sees it: not the mark at the start of some files, and four signs that JavaScript leaves out. */
const isBlank = (sign: string): boolean => (sign !== "\ufeff" && /\s/u.test(sign)) || /[\x1c-\x1f\x85]/.test(sign);

/** How much ink a text has. */
export function inkOf(text: string): number {
  let n = 0;
  for (const sign of text.normalize("NFC")) if (sign !== "\0" && !isBlank(sign)) n++;
  return n;
}

type Placed = Mark & { start: number; end: number };

/** Its words are in their file. */
export const isThere = (mark: Mark): mark is Placed => typeof mark.start === "number" && typeof mark.end === "number";

/** Whether all of `mark` is in the passage, at its place. */
export const holds = (passage: Stretch, mark: Mark): boolean =>
  isThere(mark) && passage.start >= 0 && passage.doc_id === mark.doc_id && passage.start <= mark.start && mark.end <= passage.end;

const holdsSome = (passage: Stretch, mark: Mark): boolean =>
  isThere(mark) && passage.start >= 0 && passage.doc_id === mark.doc_id && passage.start < mark.end && mark.start < passage.end;

/** The place, from 1, of the first passage that holds a mark. Null: none does. */
export function placeOf(mark: Mark, passages: readonly Stretch[]): number | null {
  const at = passages.findIndex((passage) => holds(passage, mark));
  return at < 0 ? null : at + 1;
}

/** What became of one mark. */
export type Fate =
  /** `sent`: it was in what the chat model got, or would get. */
  | { was: "found"; place: number; sent: boolean }
  /** The chat model gets it, though no passage that was found holds it: a larger piece or a neighbour does. */
  | { was: "sent" }
  | { was: "not_found" }
  /** No passage of the pipeline holds it whole. */
  | { was: "cut_apart" }
  /** Its words are no longer in the file, or the file is gone. */
  | { was: "gone" };

export function fateOf(question: TestQuestion, n: number, { found, sent, cut_apart }: Pick<QuestionResult, "found" | "sent" | "cut_apart">): Fate {
  const mark = question.marks[n];
  if (!isThere(mark)) return { was: "gone" };
  const [place, inPrompt] = [placeOf(mark, found), placeOf(mark, sent) !== null];
  if (place !== null) return { was: "found", place, sent: inPrompt };
  if (inPrompt) return { was: "sent" };
  return { was: cut_apart.includes(n) ? "cut_apart" : "not_found" };
}

/** A part of a passage. `mark`: the number, from 0, of the mark it belongs to. `whole`: the passage holds all of that one. */
export interface Part { text: string; mark: number | null; whole: boolean }

/** The text of a passage, divided where marked words begin and end. Of two marks that lie over each other the first is lit. */
export function lit(text: string, passage: Stretch, marks: readonly Mark[]): Part[] {
  const inIt = marks.flatMap((mark, n) => (isThere(mark) && holdsSome(passage, mark) ? [{ n, start: mark.start - passage.start, end: mark.end - passage.start, whole: holds(passage, mark) }] : []));
  const parts: Part[] = [];
  let ink = 0;
  /** White space that was read and not given to a part yet: between two signs of a mark it is in the mark. */
  let blank = "";
  const add = (more: string, mark: number | null, whole: boolean) => {
    const last = parts.at(-1);
    if (last && last.mark === mark) last.text += more;
    else parts.push({ text: more, mark, whole });
  };
  for (const sign of text.normalize("NFC")) {
    if (sign === "\0") continue;
    if (isBlank(sign)) { blank += sign; continue; }
    const mark = inIt.find(({ start, end }) => start <= ink && ink < end);
    if (blank) {
      const same = mark && parts.at(-1)?.mark === mark.n;
      add(blank, same ? mark.n : null, same ? mark.whole : false);
      blank = "";
    }
    add(sign, mark ? mark.n : null, mark?.whole ?? false);
    ink++;
  }
  if (blank) add(blank, null, false);
  return parts;
}
