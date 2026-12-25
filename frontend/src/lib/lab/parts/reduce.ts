/**
 * Fewer numbers (PCA, principal component analysis): of every vector only what it has along the directions in which the
 * vectors differ most is kept, one number for each. What is lost is what differs least.
 *
 * What is cut off is missing from the length of a vector, from one more than from another. So all are made length 1 again,
 * which the parts after this one count on, and which finds slightly more. A score is then a similarity as before, but the
 * similarity of what was kept, and that comes out higher: question and passage agree least in what was cut off. On real
 * passages of 384 numbers, the ten nearest score 0.48 on average, and 0.58 when 64 numbers are kept. So the order is what
 * counts, and the scores cannot be compared with those of whole vectors.
 *
 * The average of the vectors stays in them. FAISS takes it out, which changes no distance, but does change which vectors
 * are most similar: on the same passages, with all 384 numbers kept, that alone lost 19 of the 100 nearest.
 *
 * n vectors differ along n - 1 directions at most. With 300 of them, 299 numbers or more rank them as whole vectors do.
 */

import { dotEach } from "../kmeans";
import type { ChangeMaker, Settings } from "../parts";
import type { ParamSpec } from "../types";
import { dot, setting } from "../vectors";
import { centred, products, sampleOf, strongestFirst } from "./matrix";

const KEPT: ParamSpec = {
  key: "pca_d",
  label: "Numbers kept",
  when: "build",
  min: 8,
  max: 384,
  step: 8,
  default: 128,
  // A third: of real passages with 384 numbers, that finds 87 of the 100 nearest. In steps of 16, so that a vector can still
  // be cut into equal parts.
  suggest: (_, dim) => Math.min(Math.max(Math.round(dim / 48) * 16, 8), 384),
};

/** How many vectors the directions are learned from at most. */
const SAMPLE = 10_000;

/** As many as asked for, or all there are if that is fewer. */
function numbersKept(settings: Settings, dim: number): number {
  return Math.min(setting(KEPT, settings.pca_d, { data: new Float32Array(0), dim, count: 0 }), dim);
}

export const pca: ChangeMaker = {
  id: "pca",
  name: "Fewer numbers",
  term: "PCA",
  params: [KEPT],
  factory: ({ pca_d }) => `PCA${pca_d}`,
  dimAfter: numbersKept,
  train(vectors, settings, seed, onProgress) {
    const { dim } = vectors;
    const kept = numbersKept(settings, dim);
    const { rows } = strongestFirst(products(centred(sampleOf(vectors, SAMPLE, seed)), dim), dim);
    const directions = Float32Array.from(rows.subarray(0, kept * dim));
    onProgress?.(1);
    return {
      dim: kept,
      bytes: directions.byteLength,
      apply(from, fromAt, to, toAt) {
        dotEach(from, fromAt, directions, dim, to, toAt);
        const length = Math.sqrt(dot(to, toAt, to, toAt, kept));
        if (length > 0) for (let i = toAt; i < toAt + kept; i++) to[i] /= length;
      },
    };
  },
};
