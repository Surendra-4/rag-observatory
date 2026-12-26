/**
 * Passages of a trial cut, put together again as the text they were cut from, with a number at each cut. The server says where
 * each passage stands in its file, in characters without white space, so what two neighbours share is known.
 */

import type { TriedPassage } from "@/lib/api/pipelines";

/** The text between one cut and the next. */
export interface CutStretch {
  passage: TriedPassage;
  /** What only this passage has. */
  own: string;
  /** From there to the cut: the next passage begins with this too. */
  shared: string;
  /** It begins on another page, or under other headings, than the one before. */
  apart: boolean;
}

const solid = (text: string): string => text.replace(/\s+/g, "");

/** Where in `text` the first `n` characters that are not white space end. */
function after(text: string, n: number): number {
  if (n <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < text.length; i++) if (!/\s/.test(text[i]) && ++seen === n) return i + 1;
  return text.length;
}

/** How many characters, without white space, the end of `passage` has in common with the start of the `next` one. */
function sharedBy(passage: TriedPassage, next: TriedPassage | undefined): number {
  if (!next || next.page !== passage.page) return 0;
  const [text, following] = [solid(passage.text), solid(next.text)];
  const n = Math.min(passage.end - next.start, text.length, following.length);
  // Cleaning can put words in that stand nowhere in the file. Then the places do not tell, and nothing is claimed.
  return n > 0 && text.endsWith(following.slice(0, n)) ? n : 0;
}

export function stretchesOf(passages: readonly TriedPassage[]): CutStretch[] {
  return passages.map((passage, i) => {
    const before = passages[i - 1];
    const [carried, shared] = [before ? sharedBy(before, passage) : 0, sharedBy(passage, passages[i + 1])];
    const from = after(passage.text, carried);
    // The next passage can begin before this stretch does, when what this one adds is shorter than what they share.
    const split = Math.max(from, after(passage.text, solid(passage.text).length - shared));
    return {
      passage,
      own: passage.text.slice(from, split).trim(),
      shared: passage.text.slice(split).trim(),
      apart: !!before && (before.page !== passage.page || before.headings.join("\n") !== passage.headings.join("\n") || before.large !== passage.large),
    };
  });
}
