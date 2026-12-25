/** What indexes are measured with: questions the person asked before, or passages of theirs that stand in for questions. */

import { EMBED_LIMITS } from "@/lib/api/lab";
import type { Conversation } from "@/lib/ask/conversations";

/** The texts of past questions, or the rows of passages. */
type Questions = { source: "past"; list: readonly string[] } | { source: "passages"; list: readonly number[] };

/** One benchmark's questions, and how many passages to find for each. */
export type Asked = Questions & { k: number };

/** What the person chose of it. The rest has a sensible start. */
export type Choice = { source?: Questions["source"]; howMany?: number; k?: number };

/** The most to choose from. 100 past questions are at least 7 searches, and by default a person can make 60 in a minute. */
const MOST = { past: 100, passages: 200 } as const;
/** How many to start with, where there are as many. */
export const USUALLY = 50;
/** With fewer of their own, one miss moves the recall so far that passages make the better start. */
const ENOUGH_ASKED = 5;
/** The most passages to look for with one question. */
const MOST_TO_FIND = 50;

/**
 * What the person asked before, the latest first and each of them once. A follow-up such as "And for pets?" means
 * nothing on its own, so it is taken as the search it was restated to.
 */
export function pastQuestions(conversations: readonly Conversation[]): string[] {
  const found = new Map<string, string>();
  for (const { turns } of conversations) {
    for (const turn of [...turns].reverse()) {
      const text = (turn.searchQuery ?? turn.question).trim();
      const same = text.toLowerCase().replace(/\s+/g, " ");
      if (text && text.length <= EMBED_LIMITS.chars && !found.has(same)) found.set(same, text);
    }
  }
  return [...found.values()].slice(0, MOST.past);
}

/** The rows of `howMany` passages, evenly spread over all of them, so that every file has its share. */
export function spreadOver(count: number, howMany: number): number[] {
  return Array.from({ length: howMany }, (_, i) => Math.floor(((i + 0.5) * count) / howMany));
}

export const mostPassages = (count: number): number => Math.min(MOST.passages, count);
export const mostToFind = (count: number): number => Math.min(MOST_TO_FIND, count);

/** How many to find to begin with: 10, as is usual, but about a tenth of a small library, where 10 would be most of it. */
export const usuallyToFind = (count: number): number => Math.min(count, Math.max(3, Math.min(10, Math.round(count / 10))));

/** What to ask, by a person's choice and as far as there is enough of it: `past` as from `pastQuestions`, and `count` passages. */
export function askedFor({ source, howMany = USUALLY, k: wanted }: Choice, past: readonly string[], count: number): Asked {
  const usual = past.length >= ENOUGH_ASKED ? "past" : "passages";
  const k = Math.min(wanted ?? usuallyToFind(count), mostToFind(count));
  return past.length && (source ?? usual) === "past"
    ? { source: "past", list: past.slice(0, howMany), k }
    : { source: "passages", list: spreadOver(count, Math.min(howMany, mostPassages(count))), k };
}

/** Whether the numbers of two benchmarks can be held against each other. */
export const sameAsked = (a: Asked, b: Asked): boolean =>
  a.source === b.source && a.k === b.k && a.list.length === b.list.length && a.list.every((one, i) => one === b.list[i]);
