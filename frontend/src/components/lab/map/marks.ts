/** What a search found, set against what the exact scan found. */

import { TIE } from "@/lib/lab/metrics";

/** A passage a search returned. The hits of an index fit as they are. */
export type MapHit = { id: number; score?: number };

export type Mark = {
  id: number;
  /** "found": it belongs there. "missed": the exact scan has it, the index did not return it. "instead": the index returned it, the exact scan has closer ones. */
  kind: "found" | "missed" | "instead";
  /** Its place in the answer, from 1; for a missed one, its place in the exact scan. */
  place: number;
  score?: number;
};

/** Equally close, by the measure of the benchmark. */
const isTie = (a: MapHit, b: MapHit) => a.score !== undefined && b.score !== undefined && Math.abs(a.score - b.score) <= TIE;

/**
 * The passages to mark: those found, in their order, then those missed. Two passages with the same text are equally
 * close, and an index that returned the other one of the two has missed nothing.
 */
export function marksOf(found: readonly MapHit[], exact?: readonly MapHit[] | null): Mark[] {
  const marks: Mark[] = found.map(({ id, score }, i) => ({ id, score, kind: "found", place: i + 1 }));
  if (!exact) return marks;
  // Where others are exactly as close as the last one asked for, the exact scan lists them too, and any of them will do.
  let asked = exact.length;
  while (asked > Math.max(found.length, 1) && isTie(exact[asked - 1], exact[asked - 2])) asked--;
  const returned = new Set(found.map((hit) => hit.id));
  const missed = exact.slice(0, asked).flatMap<Mark>(({ id, score }, i) => (returned.has(id) ? [] : [{ id, score, kind: "missed", place: i + 1 }]));
  const placeOf = new Map(exact.map((hit, i) => [hit.id, i]));
  for (const mark of marks) {
    const place = placeOf.get(mark.id) ?? -1;
    if (place >= 0 && place < asked) continue;
    const measured = exact[place] ?? mark; // the score of an index that compresses is only close to the real one
    const twin = missed.findIndex((other) => isTie(other, measured));
    if (twin >= 0) missed.splice(twin, 1);
    else mark.kind = "instead";
  }
  return [...marks, ...missed];
}
