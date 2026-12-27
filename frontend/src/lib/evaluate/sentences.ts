/** The text of a file in pieces small enough to be marked: a sentence, a heading, a row of a table. */

import { carriedOver } from "@/components/files/cuts";
import type { DocumentPassage } from "@/lib/api/study";

/** The most characters of a quote, of a question, of a right answer, and the most quotes of a question: src/evaluation/contracts.py. */
export const QUOTE_CHARS = 1000;
export const QUESTION_CHARS = 2000;
export const ANSWER_CHARS = 5000;
export const MOST_MARKS = 10;
/** A quote longer than this is told to be long: about two sentences. */
export const LONG_QUOTE = 250;

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "sentence" }) : null;

/** A text without the breaks inside its sentences. The server looks for the words and not for the white space between them. */
export const tidy = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The number or the letter of an item, "1." or "b)", which is no sentence: alone it says nothing, and is hardly to be hit with a finger. */
const ITEM = /^\s*(?:\d{1,3}|\p{L})[.)][ \t]*$/u;

/** Every line and every sentence by itself, with the space after it. Together they are the text. */
export function sentencesOf(text: string): string[] {
  return text.split(/(?<=\n)/).flatMap((line) => (segmenter ? Array.from(segmenter.segment(line), ({ segment }) => segment) : line.match(/[^.!?]+[.!?]*\s*/g) ?? [line]))
    .reduce<string[]>((all, piece, i, { length }) => {
      // White space alone, and a stop left over from the sentence before, go with what they follow. So does an item with its number,
      // and a number at the very end, where the text was cut before the words of its item.
      const alone = !/[\p{L}\p{N}]/u.test(piece) || (i === length - 1 && ITEM.test(piece));
      if (all.length && (alone || ITEM.test(all[all.length - 1]))) all[all.length - 1] += piece;
      else all.push(piece);
      return all;
    }, []);
}

/** What a passage has that the one before it does not: files are shown as they read, and not with every overlap twice. */
export const newIn = (passage: DocumentPassage, before: DocumentPassage | undefined): string => passage.text.slice(carriedOver(passage, before, 0));
