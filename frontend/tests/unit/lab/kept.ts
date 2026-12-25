import type { Kept } from "@/lib/lab/parts";
import type { Hit, Vectors } from "@/lib/lab/types";
import { TopK, dot } from "@/lib/lab/vectors";
import { exactHits, rowsOf } from "./collection";

/** The `most` vectors whose short forms score best, best first: a search that looks at every short form and at nothing else. */
export function bestKept(kept: Kept, { count }: Vectors, question: Float32Array, most: number): Hit[] {
  const score = kept.scorer(question);
  const best = new TopK(Math.min(most, count));
  for (let id = 0; id < count; id++) best.offer(id, score(id, -1));
  return best.sorted();
}

/**
 * Recall at 10 over all questions: the share of the true nearest 10 among the 10 that a short form scores best. Given
 * `checked`, that many of the best are compared with the real vectors first, and the 10 are taken from those.
 */
export function recallOf(kept: Kept, stored: Vectors, questions: Vectors, checked = 0): number {
  let found = 0;
  for (const question of rowsOf(questions)) {
    let ten = bestKept(kept, stored, question, Math.max(checked, 10));
    if (checked > 0) {
      const again = new TopK(10);
      for (const { id } of ten) again.offer(id, dot(question, 0, stored.data, id * stored.dim, stored.dim));
      ten = again.sorted();
    }
    const truth = new Set(exactHits(stored, question, 10).map((hit) => hit.id));
    found += ten.filter((hit) => truth.has(hit.id)).length;
  }
  return found / (10 * questions.count);
}

/** How far the scores of a short form are from the true similarities on average, over all pairs of a question and a vector. */
export function errorOf(kept: Kept, stored: Vectors, questions: Vectors): number {
  let off = 0;
  for (const question of rowsOf(questions)) {
    const score = kept.scorer(question);
    for (let id = 0; id < stored.count; id++) off += Math.abs(score(id, -1) - dot(question, 0, stored.data, id * stored.dim, stored.dim));
  }
  return off / (stored.count * questions.count);
}
