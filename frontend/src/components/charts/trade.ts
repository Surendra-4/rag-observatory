/** What was measured of an index, which of several is the best trade between finding and speed, and all of it in words. */

import type { IndexKind } from "@/lib/lab/types";
import { formatRatio, formatShare, formatTime, roundTime } from "@/lib/utils/format";

export type Measured = {
  id: string;
  kind: IndexKind;
  /** What it is called: its own name, or "Graph, 16 links". */
  name: string;
  /** The share of the true nearest that it found, from 0 to 1. */
  recall: number;
  /** How long one question takes, in milliseconds. */
  ms: number;
};

type Timed = Pick<Measured, "ms">;

/** The share of the true nearest that an index has to find to be worth its speed. */
export const ENOUGH = 0.95;

/** Two times nearer to each other than this many milliseconds are about the same. It is one step of the clock in most browsers, and far less than anybody notices. */
export const SAME_MS = 0.1;

/**
 * Whether two times are about the same: the one rule for it, for every sentence, chart, card and table that holds times
 * against each other. Less than `SAME_MS` apart, which is no more than one measurement differs from the next: the same index
 * took 0.071, 0.031 and 0.062 ms. Or, among longer times, so near that they print as one number or as "1 times as fast".
 */
export const aboutTheSame = (a: number, b: number): boolean =>
  Math.abs(a - b) < SAME_MS || roundTime(a) === roundTime(b) || formatRatio(Math.max(a, b) / Math.min(a, b)) === "1";

/** What is said of a time that is about the same as the one before it. */
export const SAME = "about the same";

/** What that means, for beside the numbers. */
export const SAME_MEANS = `Times less than ${formatTime(SAME_MS)} apart are ${SAME}: measured again, they can change places.`;

/** Whether an index beats the exact scan by a time that counts. */
export const clearlyFaster = (index: Timed, exact: Timed): boolean => index.ms < exact.ms && !aboutTheSame(index.ms, exact.ms);

/** What the best one is called wherever it is marked. */
export const BEST = "Best trade";

/** The exact scan among them: the others are measured against it. */
export const exactOf = <T extends Measured>(indexes: readonly T[]): T | undefined => indexes.find((index) => index.kind === "flat");

/** From the fastest to the slowest, and of equally fast ones the one that finds more first. */
export const byTime = <T extends Measured>(indexes: readonly T[]): T[] => [...indexes].sort((a, b) => a.ms - b.ms || b.recall - a.recall);

/**
 * Those with the best trade: the fastest that still find enough of the true nearest. All that are about as fast as the very
 * fastest are among them, the one that finds the most first. The exact scan takes part, and in a small library it wins: it
 * finds everything and needs no building, so an index beats it only by a time that counts. Empty when none finds enough, or
 * when there is nothing to choose between.
 */
export function bestTrades<T extends Measured>(indexes: readonly T[]): T[] {
  if (indexes.length < 2) return [];
  const exact = exactOf(indexes);
  const good = indexes.filter((index) => findsEnough(index) && (!exact || index === exact || clearlyFaster(index, exact)));
  const least = Math.min(...good.map(({ ms }) => ms));
  return good.filter(({ ms }) => aboutTheSame(ms, least)).sort((a, b) => b.recall - a.recall || a.ms - b.ms);
}

/** The best trade: the first of those, or null. */
export const bestTrade = <T extends Measured>(indexes: readonly T[]): T | null => bestTrades(indexes)[0] ?? null;

/** The margin is for an average over questions, which is not exact in binary. */
export const findsEnough = ({ recall }: Pick<Measured, "recall">): boolean => recall >= ENOUGH - 1e-9;

/**
 * The places of rows by a time, from 0 for the fastest. Rows whose times are about the same share one, because which of them
 * comes first is chance. All that are about as fast as the exact scan share its place. Rows without a time have none.
 */
export function placesByTime<T>(rows: readonly T[], msOf: (row: T) => number | undefined, exact: T | undefined): ReadonlyMap<T, number> {
  const timed = rows.flatMap((row) => { const ms = msOf(row); return ms === undefined ? [] : [{ row, ms }]; }).sort((a, b) => a.ms - b.ms);
  const scan = exact && msOf(exact);
  const places = new Map<T, number>();
  let [place, first] = [-1, NaN]; // the first time of this place, which the others there are held against
  for (const { row, ms } of timed) {
    const besideScan = scan !== undefined && aboutTheSame(ms, scan);
    const shares = place >= 0 && (scan !== undefined && aboutTheSame(first, scan) ? besideScan : !besideScan && aboutTheSame(ms, first));
    if (!shares) [place, first] = [place + 1, ms];
    places.set(row, place);
  }
  return places;
}

/** Whether a row of a table that is sorted by a time is about the same as the row above it: it shares its place, or just missed that. */
export function sameAsAbove<T>(rows: readonly T[], at: number, places: ReadonlyMap<T, number>, msOf: (row: T) => number | undefined): boolean {
  if (at < 1) return false;
  const [above, row] = [rows[at - 1], rows[at]];
  const [before, ms] = [msOf(above), msOf(row)];
  return before !== undefined && ms !== undefined && (places.get(above) === places.get(row) || aboutTheSame(before, ms));
}

/** The one that finds the most, for when none finds enough. Of two, the faster. */
export const closest = <T extends Measured>(indexes: readonly T[]): T => [...indexes].sort((a, b) => b.recall - a.recall || a.ms - b.ms)[0];

/** "4.4 times as fast as the exact scan", or "about as fast as the exact scan". Null when there is nothing to hold it against. */
export function againstExact(index: Timed, exact: Timed | undefined): string | null {
  if (!exact || exact === index || !(index.ms > 0) || !(exact.ms > 0)) return null;
  if (aboutTheSame(index.ms, exact.ms)) return "about as fast as the exact scan";
  return index.ms < exact.ms ? `${formatRatio(exact.ms / index.ms)} times as fast as the exact scan` : `${formatRatio(index.ms / exact.ms)} times as long as the exact scan`;
}

/** How many times as fast as the exact scan, in short: "4.4×". Null where that is not clearly faster, or there is nothing to hold it against. */
export const timesAsFast = (index: Timed, exact: Timed | undefined): string | null =>
  exact && index.ms > 0 && clearlyFaster(index, exact) ? `${formatRatio(exact.ms / index.ms)}×` : null;

/** One index in a sentence. */
export function describeMeasured(index: Measured, exact: Measured | undefined): string {
  const against = againstExact(index, exact);
  const found = `${index.name}: finds ${formatShare(index.recall)} of the true nearest in ${formatTime(index.ms)} a question${against ? `, ${against}` : ""}.`;
  return index === exact ? `${found} The others are measured against it.` : found;
}
