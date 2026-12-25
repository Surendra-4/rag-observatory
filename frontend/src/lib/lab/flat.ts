/** The exact scan: compare the question with every vector. Slow at scale, never wrong: every other index is measured against it. */

import type { BuiltIndex, Recipe, Vectors } from "./types";
import { TopK, checkQuery, dot } from "./vectors";

export const flat: Recipe = {
  kind: "flat",
  name: "Exact scan",
  params: [],
  build(vectors: Vectors): BuiltIndex {
    const { data, dim, count } = vectors;
    return {
      kind: "flat",
      params: {},
      count,
      dim,
      bytes: 0,
      keepsVectors: true,
      search(query, k, opts) {
        checkQuery(query, dim);
        const top = new TopK(Math.min(k, count));
        for (let i = 0; i < count; i++) top.offer(i, dot(query, 0, data, i * dim, dim));
        return { hits: top.sorted(), compared: count, passages: count, steps: opts?.explain ? [] : undefined };
      },
      anatomy: () => ({ kind: "flat" }),
    };
  },
};
