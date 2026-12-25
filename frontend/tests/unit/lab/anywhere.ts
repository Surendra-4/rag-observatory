import type { Vectors } from "@/lib/lab/types";
import { normalizeRows, rng } from "@/lib/lab/vectors";

/** Vectors of length 1 that point anywhere: the same ones for the same seed. */
export function anywhere(count: number, dim: number, seed: number): Vectors {
  const next = rng(seed);
  const data = Float32Array.from({ length: count * dim }, () => next() - 0.5);
  normalizeRows(data, dim);
  return { data, dim, count };
}
