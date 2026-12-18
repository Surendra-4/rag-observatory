/**
 * An answer cites its passages by number: "[1]" is the first passage the server
 * returned, "[2][3]" or "[2, 3]" the second and third.
 */
const MARKS = /(?:\s*\[\d{1,3}(?:\s*,\s*\d{1,3})*\])+/g;
const STOP = /^[.,;:!?…]+/;

/** A stretch of the answer, or the number of a passage it cites. */
export type AnswerPart = string | number;

/**
 * The answer as text and passage numbers. The numbers come after the full stop
 * or comma that follows them in the text, so a sentence reads to its end before
 * its sources. A number with no passage behind it stays as written.
 */
export function splitCitations(answer: string, passages: number): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let last = 0;
  for (const match of answer.matchAll(MARKS)) {
    const numbers = (match[0].match(/\d+/g) ?? []).map(Number);
    if (!numbers.every((n) => n >= 1 && n <= passages)) continue;
    const end = match.index + match[0].length;
    const stop = STOP.exec(answer.slice(end))?.[0] ?? "";
    const before = answer.slice(last, match.index) + stop;
    if (before) parts.push(before);
    parts.push(...new Set(numbers));
    last = end + stop.length;
  }
  if (last < answer.length) parts.push(answer.slice(last));
  return parts;
}

/** The passages an answer cites, in the order it first cites them. */
export function citedPassages(answer: string, passages: number): number[] {
  return [...new Set(splitCitations(answer, passages).filter((part): part is number => typeof part === "number"))];
}

/** The answer as plain prose, for matching words and for showing an earlier turn. */
export const withoutCitations = (answer: string): string => answer.replace(MARKS, "");
