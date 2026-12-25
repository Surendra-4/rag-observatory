/**
 * Clusters + compressed (IVF-PQ): cells as in IVF, holding codes as in PQ. A code describes what is left
 * of a vector after subtracting the centroid of its cell. That is smaller than the vector itself, so the
 * same number of bits describes it a little more closely.
 */

import { CELLS, type Cells, PROBES, cellBytes, cellOfEach, nearestCells, sortIntoCells } from "./ivf";
import { BITS, type Codes, PARTS, RERANK, codeBytes, codeScore, compress, settle, tablesFor } from "./pq";
import type { BuiltIndex, Hit, Recipe } from "./types";
import { TopK, checkQuery, setting } from "./vectors";

/**
 * Scores every code of one cell, and returns how many there are. Question · vector = question · centroid
 * + question · what is left: the first is the score of the cell, the second comes from the tables.
 */
function scanCell(codes: Codes, tables: Float32Array, { members, starts }: Cells, cell: Hit, best: TopK): number {
  const to = starts[cell.id + 1];
  for (let i = starts[cell.id]; i < to; i++) best.offer(members[i], cell.score + codeScore(codes, tables, members[i]));
  return to - starts[cell.id];
}

export const ivfpq: Recipe = {
  kind: "ivfpq",
  name: "Clusters + compressed",
  params: [CELLS, PROBES, PARTS, BITS, RERANK],
  build(vectors, params, seed, onProgress): BuiltIndex {
    const cells = sortIntoCells(vectors, setting(CELLS, params.nlist, vectors), seed, (done) => onProgress?.(done * 0.4));
    const { nlist, centroids } = cells;
    const parts = setting(PARTS, params.m, vectors);
    const codes = compress(
      vectors,
      { parts, nbits: setting(BITS, params.nbits, vectors), seed },
      (done) => onProgress?.(0.4 + done * 0.6),
      { centroids, cellOf: cellOfEach(cells) },
    );
    const { m, nbits } = codes;
    const { count, dim } = vectors;
    const usualProbes = setting(PROBES, params.nprobe, vectors);
    const usualRerank = setting(RERANK, params.rerank, vectors);
    return {
      kind: "ivfpq",
      params: { nlist, m, nbits },
      count,
      dim,
      bytes: cellBytes(cells) + codeBytes(codes),
      keepsVectors: usualRerank > 0,
      search(query, k, opts) {
        checkQuery(query, dim);
        const rerank = setting(RERANK, opts?.rerank ?? usualRerank, vectors);
        const probed = nearestCells(cells, query, setting(PROBES, opts?.nprobe ?? usualProbes, vectors));
        const tables = tablesFor(codes, query);
        const best = new TopK(Math.min(Math.max(k, rerank), count));
        let scanned = 0;
        for (const cell of probed) scanned += scanCell(codes, tables, cells, cell, best);
        const result = settle(vectors, query, k, best, scanned, { rerank, explain: opts?.explain });
        result.compared += nlist;
        result.steps?.unshift({ type: "cells", probed: probed.map((cell) => cell.id) });
        return result;
      },
      anatomy: () => ({ kind: "ivfpq", nlist, centroids: centroids.slice(), cellOf: cellOfEach(cells), m, ksub: 2 ** nbits }),
    };
  },
};
