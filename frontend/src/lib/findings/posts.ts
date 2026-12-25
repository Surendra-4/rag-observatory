/** Posts by their day. A day is written as 2026-12-24. */

import type { Post } from "./types";

/** Of two from the same day, the one that came first stays first. */
export const newestFirst = (posts: readonly Post[]): Post[] => [...posts].sort((a, b) => b.date.localeCompare(a.date));

/** The posts to go on to after one, from the next in the list, and after its end from the start again: without those that it names itself under "Read next". */
export function othersAfter(post: Post, posts: readonly Post[]): Post[] {
  const at = posts.indexOf(post);
  const named = post.next?.map(({ href }) => href) ?? [];
  return [...posts.slice(at + 1), ...posts.slice(0, at)].filter(({ slug }) => !named.includes(`/findings/${slug}`));
}

/** "24 December 2026", on whichever side of midnight the reader is. */
export function dayInWords(day: string): string {
  // The browser would print "Invalid Date", or another day for one that there is not.
  if (!isDay(day)) throw new Error(`“${day}” is no day like 2026-12-24.`);
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** Whether a day is written so, and there is one: 2026-02-30 is not. */
export function isDay(day: string): boolean {
  const time = /^\d{4}-\d\d-\d\d$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN;
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(day);
}
