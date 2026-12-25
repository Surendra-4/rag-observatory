/** Who rose and who fell between rankings of the same passages: the rows, the lines between them, and the words. */

import type { ReactNode } from "react";
import { formatPlace, plural } from "@/lib/utils/format";

/** The passages one step ranked, best first. */
export type Ranking = {
  /** "Word search" */
  name: string;
  /** Its usual term, "BM25", or a pill that explains it. */
  term?: ReactNode;
  /** What follows a place in a sentence: "in word search", "after the merge". */
  said: string;
  /** Passage ids, best first. A hole (null) keeps the place of a passage that is not shown. */
  order: readonly (string | null)[];
};

/** The ranking a step came to. */
export type Outcome = Ranking & {
  /** How many of them, from the top, went on to the next step. All of them if left out. */
  kept?: number;
};

export type ShiftPassage = {
  id: string;
  /** "Handbook" */
  title: string;
  /** What tells it from the others of its file, and is never cut short: "passage 12". */
  detail?: string;
};

export type ShiftRow = {
  passage: ShiftPassage;
  /** Its place in each ranking it came from, from 1. Null where it had none. */
  from: Array<number | null>;
  /** Its place in the outcome. Null if it is not in it at all. */
  to: number | null;
  /** It did not go on to the next step. */
  dropped: boolean;
};

const placeIn = (ranking: Ranking, id: string): number | null => ranking.order.indexOf(id) + 1 || null;

/**
 * One row for each passage that any of the rankings names, in the order of the outcome. Those the outcome left out
 * come last, the ones that had been placed best first. A passage nobody described goes by its id, so that none is missing.
 */
export function shiftRows(passages: readonly ShiftPassage[], from: readonly Ranking[], to: Outcome): ShiftRow[] {
  const known = new Map(passages.map((passage) => [passage.id, passage]));
  const named = new Set([to, ...from].flatMap((ranking) => ranking.order.filter((id) => id !== null)));
  const rows = [...named].map((id): ShiftRow => {
    const place = placeIn(to, id);
    return {
      passage: known.get(id) ?? { id, title: id },
      from: from.map((ranking) => placeIn(ranking, id)),
      to: place,
      dropped: place === null || place > (to.kept ?? Infinity),
    };
  });
  const best = (row: ShiftRow) => Math.min(...row.from.map((place) => place ?? Infinity));
  return rows.sort((a, b) => (a.to ?? Infinity) - (b.to ?? Infinity) || best(a) - best(b) || 0);
}

/** The gap between the rows that went on and the rest, in rows. */
export const GAP = 0.75;

/** Heights are counted in rows from the top. */
type ShiftLine = { id: string; dropped: boolean; /** Where it leaves the ranking it came from. */ start: number; /** Where it reaches its row. */ end: number };

/** The middle of row `i`, with the gap below the `kept` rows that went on. */
const middleOf = (i: number, kept: number): number => i + 0.5 + (i >= kept ? GAP : 0);

/**
 * The lines from one of the rankings (`source`) to the rows, in the order to draw them: a later line lies over an
 * earlier one, so the lines of the best come last and the dropped are at the bottom. A passage without a place there has none.
 */
export function shiftLines(rows: readonly ShiftRow[], source: number): ShiftLine[] {
  const kept = rows.filter((row) => !row.dropped).length;
  return rows
    .flatMap((row, i) => {
      const place = row.from[source];
      return place === null ? [] : [{ id: row.passage.id, dropped: row.dropped, start: place - 0.5, end: middleOf(i, kept) }];
    })
    .reverse();
}

/** How far a passage came: 3 is up three places, −2 down two. Null with nothing to compare, or more than one thing. */
export function climbOf({ from, to }: ShiftRow): number | null {
  return from.length === 1 && from[0] !== null && to !== null ? from[0] - to : null;
}

const nameOf = ({ title, detail }: ShiftPassage): string => (detail ? `${title}, ${detail}` : title);

/** What the lines show of one passage: "Handbook, passage 12: 5th after the merge, 2nd after the second reading, up 3 places." */
export function describeShift(row: ShiftRow, from: readonly Ranking[], to: Outcome): string {
  const parts = [...from, to].map((ranking, i) => {
    const place = i < from.length ? row.from[i] : row.to;
    return `${place === null ? "no place" : formatPlace(place)} ${ranking.said}`;
  });
  const climb = climbOf(row);
  if (climb) parts.push(`${climb > 0 ? "up" : "down"} ${plural(Math.abs(climb), "place")}`);
  if (climb === 0) parts.push("the same place");
  if (row.dropped) parts.push("left out");
  return `${nameOf(row.passage)}: ${parts.join(", ")}.`;
}

/** What the whole chart shows, in a sentence. */
export function summarizeShifts(rows: readonly ShiftRow[], from: readonly Ranking[], to: Outcome): string {
  if (from.length > 1) {
    const both = rows.filter((row) => row.from.every((place) => place !== null)).length;
    const all = plural(rows.length, "passage");
    if (!both) return "No passage is in both lists.";
    if (both === rows.length) return `Both lists have the same ${all}.`;
    return `${both} of the ${all} ${both === 1 ? "is" : "are"} in both lists.`;
  }
  const climbs = rows.map((row) => climbOf(row) ?? 0);
  if (climbs.every((climb) => climb === 0)) return "Every passage kept its place.";
  const most = Math.max(...climbs);
  if (most <= 0) return `No passage rose ${to.said}.`;
  const { passage, from: [before], to: after } = rows[climbs.indexOf(most)];
  return `${nameOf(passage)} rose the most, from ${formatPlace(before!)} to ${formatPlace(after!)}.`;
}
