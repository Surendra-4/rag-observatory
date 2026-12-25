import { trueNearest } from "@/lib/lab/bench";
import { flat } from "@/lib/lab/flat";
import { recallOver } from "@/lib/lab/metrics";
import type { BuiltIndex, Hit, SearchOptions, Vectors } from "@/lib/lab/types";
import { normalizeRows, rng, row } from "@/lib/lab/vectors";

/**
 * Vectors in groups that run into each other, and questions from the same groups that are not among them. Within
 * a group the vectors differ along 16 directions, along some much more than along others, as passages of text do.
 */
export function collection(count: number, dim: number, groups: number, seed: number, asked = 60): { stored: Vectors; questions: Vectors } {
  const random = rng(seed);
  const bell = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const directions = (howMany: number) => {
    const rows = Float32Array.from({ length: howMany * dim }, bell);
    normalizeRows(rows, dim);
    return rows;
  };
  const centres = directions(groups);
  const ways = directions(16);
  const data = new Float32Array((count + asked) * dim);
  for (let at = 0; at < data.length; at += dim) {
    const centre = Math.floor(random() * groups) * dim;
    for (let d = 0; d < dim; d++) data[at + d] = centres[centre + d];
    for (let way = 0; way < 16; way++) {
      const far = bell() / Math.sqrt(1 + way);
      for (let d = 0; d < dim; d++) data[at + d] += far * ways[way * dim + d];
    }
  }
  normalizeRows(data, dim);
  return {
    stored: { data: data.slice(0, count * dim), dim, count },
    questions: { data: data.slice(count * dim), dim, count: asked },
  };
}

/** The rows of a list of lists as vectors of length 1. */
export function vectorsOf(rows: number[][]): Vectors {
  const data = Float32Array.from(rows.flat());
  normalizeRows(data, rows[0].length);
  return { data, dim: rows[0].length, count: rows.length };
}

export function rowsOf(vectors: Vectors): Float32Array[] {
  return Array.from({ length: vectors.count }, (_, i) => row(vectors, i));
}

export function exactHits(stored: Vectors, question: Float32Array, k: number): Hit[] {
  return flat.build(stored, {}, 1).search(question, k).hits;
}

/** The share of the true nearest k that the index finds, over all questions. A copy of a vector is as right as the vector. */
export function recall(index: BuiltIndex, stored: Vectors, questions: Vectors, k: number, opts?: SearchOptions): number {
  const exact = flat.build(stored, {}, 1);
  const asked = rowsOf(questions);
  return recallOver(asked.map((one) => index.search(one, k, opts).hits), asked.map((one) => trueNearest(exact, one, k)), k).average;
}
