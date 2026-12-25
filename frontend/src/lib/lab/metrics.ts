/** What the lab's measurements come down to: the share of the truth that was found, and a list of times at a glance. */

import type { Hit } from "./types";

/** Similarities this close count as equal, as on the server: two copies of one vector can differ in the last digits. */
export const TIE = 1e-5;

/**
 * Recall at k for one question: the share of its true nearest k that were found.
 *
 * `truth` comes from the exact scan, best first. Where fewer than k are stored, the share is of what there is to
 * find. Where others are exactly as close as the k-th (the same file added twice, say), `truth` goes on past k, and
 * finding any of them is as good as finding the k-th, though not as good as finding a closer one.
 */
export function recallAtK(found: readonly Hit[], truth: readonly Hit[], k: number): number {
  const wanted = Math.min(k, truth.length);
  if (wanted <= 0) return 1;
  const last = truth[wanted - 1].score;
  const isCloser = (hit: Hit) => hit.score > last + TIE;
  const named = new Set(found.slice(0, k).map((hit) => hit.id));
  const right = truth.filter((hit) => named.has(hit.id));
  const closer = right.filter(isCloser).length;
  const placesLeft = wanted - truth.filter(isCloser).length;
  return (closer + Math.min(right.length - closer, placesLeft)) / wanted;
}

/** Recall at k for each question, and on average. */
export function recallOver(
  found: readonly (readonly Hit[])[],
  truth: readonly (readonly Hit[])[],
  k: number,
): { average: number; perQuestion: number[] } {
  const perQuestion = found.map((hits, question) => recallAtK(hits, truth[question], k));
  return { average: mean(perQuestion), perQuestion };
}

/** A list of times at a glance, in the unit the times came in. */
export type TimeSummary = {
  mean: number;
  median: number;
  /** 95 in 100 took no longer than this. */
  p95: number;
  slowest: number;
};

/** `times` has at least one entry, in any order. */
export function summarizeTimes(times: readonly number[]): TimeSummary {
  const sorted = [...times].sort((a, b) => a - b);
  return { mean: mean(times), median: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), slowest: sorted[sorted.length - 1] };
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** The value a share of the way up a sorted list, read off the line between its two neighbours (as numpy does, and so the server). */
function quantile(sorted: readonly number[], share: number): number {
  const place = (sorted.length - 1) * share;
  const below = sorted[Math.floor(place)];
  const above = sorted[Math.ceil(place)];
  return below + (above - below) * (place % 1);
}
