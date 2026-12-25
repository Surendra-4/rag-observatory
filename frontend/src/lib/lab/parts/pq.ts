/** Product quantisation, as in the index "Compressed" (`../pq.ts`), as the short form a composed index keeps of its vectors. */

import type { KeepMaker, Sorted } from "../parts";
import { BITS, PARTS, codeBytes, codeScore, compress, tablesFor } from "../pq";
import { dot, setting } from "../vectors";

export const pq: KeepMaker = {
  id: "pq",
  name: "Compressed",
  term: "PQ",
  params: [PARTS, BITS],
  factory: ({ m, nbits }) => `PQ${m}x${nbits}`,
  train(vectors, settings, seed, sorted, onProgress) {
    const { dim } = vectors;
    const parts = setting(PARTS, settings.m, vectors);
    const nbits = setting(BITS, settings.nbits, vectors);
    // In cells, a code describes what is left of a vector after subtracting the centre of its cell.
    const codes = compress(vectors, { parts, nbits, seed }, onProgress, sorted ? centresInUse(sorted, dim) : undefined);
    return {
      bytes: codeBytes(codes),
      scorer(query) {
        const tables = tablesFor(codes, query);
        if (!sorted) return (id) => codeScore(codes, tables, id);
        // Question · vector = question · centre + question · what is left. A search takes one cell after another, so
        // the first of the two is worked out once for each.
        let current = -1;
        let toCentre = 0;
        return (id, cell) => {
          if (cell !== current) {
            toCentre = dot(query, 0, sorted.centre(cell), 0, dim);
            current = cell;
          }
          return toCentre + codeScore(codes, tables, id);
        };
      },
    };
  },
};

/**
 * The centres of the cells that hold something, row by row, and for each vector the row of its own. There can be far more
 * cells than vectors.
 */
function centresInUse(sorted: Sorted, dim: number): { centroids: Float32Array; cellOf: Int32Array } {
  const rowOf = new Map<number, number>();
  for (const cell of sorted.cellOf) if (!rowOf.has(cell)) rowOf.set(cell, rowOf.size);
  const centroids = new Float32Array(rowOf.size * dim);
  for (const [cell, row] of rowOf) centroids.set(sorted.centre(cell), row * dim);
  return { centroids, cellOf: sorted.cellOf.map((cell) => rowOf.get(cell)!) };
}
