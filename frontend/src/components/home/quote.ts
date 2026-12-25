/** The line or two of a passage that say why a search found it. */

import type { TextRange } from "@/components/ui/CodeBlock";

export interface Quote {
  said: string;
  /** The passage has more before this, or after it. */
  before: boolean;
  after: boolean;
}

/** Characters in a quote, and how many of them may stand before what it is about. */
const ROOM = 125;
const LEAD = 30;

/** The words that word search skips: the server's list for English. */
const SKIPPED = new Set("a an and are as at be but by for if in into is it no not of on or such that the their then there these they this to was will with".split(" "));

interface Word extends TextRange {
  stem: string;
}

/** The words as word search takes them, with their endings cut off, so that “Voyager” also finds “voyage”. */
function wordsOf(text: string): Word[] {
  return Array.from(text.matchAll(/[\p{L}\p{N}]{2,}/gu), ({ 0: word, index }) => ({ word: word.toLowerCase(), start: index, end: index + word.length }))
    .filter(({ word }) => !SKIPPED.has(word))
    .map(({ word, start, end }) => ({ stem: word.replace(/(?<=\w{3})(?:ing|ed|er|es|e|s)$/, ""), start, end }));
}

/** The words of `text` that the question has too. */
export function sharedWords(question: string, text: string): Word[] {
  const asked = new Set(wordsOf(question).map(({ stem }) => stem));
  return wordsOf(text).filter(({ stem }) => asked.has(stem));
}

/** Where a quote's room holds the most different words. */
function densest(words: readonly Word[]): Word | undefined {
  const near = (first: Word) => new Set(words.filter(({ start, end }) => start >= first.start && end <= first.start + ROOM - LEAD).map(({ stem }) => stem)).size;
  return words.reduce<Word | undefined>((best, word) => (best && near(best) >= near(word) ? best : word), undefined);
}

/** The start of the sentence that `at` is in, or of a word, if the sentence begins too far back. */
function startBefore(text: string, at: number): number {
  const from = Math.max(at - LEAD, 0);
  const lead = text.slice(from, at);
  const sentence = [...lead.matchAll(/[.!?][”"’)]*\s+|\n/g)].at(-1);
  if (sentence) return from + sentence.index + sentence[0].length;
  if (from === 0) return 0;
  const word = lead.search(/\s/);
  return word < 0 ? at : from + word + 1;
}

/** The whole sentences, or rows of a table, that some words of a text stand in. */
export function sentencesWith(words: string, text: string): string {
  const start = text.indexOf(words);
  const stops = Array.from(text.matchAll(/[.!?][”"’)]*\s+|\n/g), ({ 0: stop, index }) => index + stop.length);
  return text.slice(stops.filter((at) => at <= start).at(-1) ?? 0, stops.find((at) => at >= start + words.length));
}

/** What to show of a passage: the place where most words of the question come together. */
export function quoteOf(text: string, question: string): Quote {
  const about = densest(sharedWords(question, text));
  // What stands near the end of the passage gets its room from before it.
  const start = about ? startBefore(text, Math.max(Math.min(about.start, text.length - ROOM + LEAD), 0)) : 0;
  // It ends with a word, and not with the line between two cells of a table.
  const end = text.length <= start + ROOM ? text.length : start + text.slice(start, text.lastIndexOf(" ", start + ROOM)).replace(/[\s|]+$/, "").length;
  return { said: text.slice(start, end), before: start > 0, after: end < text.length };
}
