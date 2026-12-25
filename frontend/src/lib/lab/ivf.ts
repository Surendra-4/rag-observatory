/**
 * Clusters (IVF): the vectors are sorted into cells, each around a centroid. A search ranks the
 * centroids and compares the question only with the vectors in the nearest cells. It misses a near
 * vector when that one lies in a cell it did not search.
 */

import { kmeans, nearestCentres } from "./kmeans";
import type { BuiltIndex, Hit, ParamSpec, Recipe, SearchResult, Vectors } from "./types";
import { TopK, checkQuery, dot, setting } from "./vectors";

/** About the square root of the count: then there are as many centroids to rank as vectors in a cell. */
const suggestCells = (count: number) => Math.min(Math.max(Math.round(Math.sqrt(count)), 1), 1024);

export const CELLS: ParamSpec = {
  key: "nlist",
  label: "Cells",
  when: "build",
  min: 1,
  max: 1024,
  step: 1,
  default: 32,
  suggest: suggestCells,
};

export const PROBES: ParamSpec = {
  key: "nprobe",
  label: "Cells searched",
  when: "search",
  min: 1,
  max: 1024,
  step: 1,
  default: 9,
  // Half as many again as the square root of the cells: among 281 to 20,000 real passages that finds 92 to 93% of the true
  // nearest, where the square root alone found 85 to 89%. Of fewer than nine cells it would be most of them, and half do.
  suggest: (count) => Math.min(Math.ceil(1.5 * Math.sqrt(suggestCells(count))), Math.ceil(suggestCells(count) / 2)),
};

export type Cells = {
  nlist: number;
  /** nlist * dim, every row of length 1. */
  centroids: Float32Array;
  /** The numbers of the vectors, cell after cell: those in cell c are members[starts[c] .. starts[c + 1]). */
  members: Int32Array;
  starts: Int32Array;
};

/**
 * Finds the centroids and puts every vector into the cell of the one it is most similar to. There are
 * fewer cells than wanted when there are fewer different vectors.
 */
export function sortIntoCells({ data, dim, count }: Vectors, wanted: number, seed: number, onProgress?: (done: number) => void): Cells {
  const vectors = data.subarray(0, count * dim);
  const centroids = kmeans(vectors, dim, wanted, seed, { cosine: true, onProgress: (done) => onProgress?.(done * 0.8) });
  const cellOf = nearestCentres(vectors, dim, centroids, { cosine: true, onProgress: (done) => onProgress?.(0.8 + done * 0.2) });

  const nlist = centroids.length / dim;
  const sorted = cellAfterCell(cellOf, nlist);
  onProgress?.(1);
  return { nlist, centroids, ...sorted };
}

/** The numbers of the vectors, put in the order of their cells. */
export function cellAfterCell(cellOf: Int32Array, cells: number): Pick<Cells, "members" | "starts"> {
  const starts = new Int32Array(cells + 1);
  for (const cell of cellOf) starts[cell + 1]++;
  for (let c = 0; c < cells; c++) starts[c + 1] += starts[c];
  const next = starts.slice();
  const members = new Int32Array(cellOf.length);
  for (let i = 0; i < cellOf.length; i++) members[next[cellOf[i]]++] = i;
  return { members, starts };
}

/** For each vector, its cell. */
export function cellOfEach({ nlist, members, starts }: Cells): Int32Array {
  const cellOf = new Int32Array(members.length);
  for (let c = 0; c < nlist; c++) for (let i = starts[c]; i < starts[c + 1]; i++) cellOf[members[i]] = c;
  return cellOf;
}

/** The nprobe cells whose centroids are most similar to the question, nearest first. */
export function nearestCells({ nlist, centroids }: Cells, query: Float32Array, nprobe: number): Hit[] {
  const dim = query.length;
  const top = new TopK(Math.min(nprobe, nlist));
  for (let c = 0; c < nlist; c++) top.offer(c, dot(query, 0, centroids, c * dim, dim));
  return top.sorted();
}

export function cellBytes({ centroids, members, starts }: Cells): number {
  return centroids.byteLength + members.byteLength + starts.byteLength;
}

/**
 * Compares the question with every vector of one cell, and returns how many there are. It is a function
 * of its own for speed: written inside the loop over the cells, the same loop took half as long again.
 */
function scanCell({ data, dim }: Vectors, { members, starts }: Cells, cell: number, query: Float32Array, top: TopK): number {
  const to = starts[cell + 1];
  for (let i = starts[cell]; i < to; i++) top.offer(members[i], dot(query, 0, data, members[i] * dim, dim));
  return to - starts[cell];
}

export const ivf: Recipe = {
  kind: "ivf",
  name: "Clusters",
  params: [CELLS, PROBES],
  build(vectors, params, seed, onProgress): BuiltIndex {
    const cells = sortIntoCells(vectors, setting(CELLS, params.nlist, vectors), seed, onProgress);
    const { nlist, centroids } = cells;
    const { count, dim } = vectors;
    const usualProbes = setting(PROBES, params.nprobe, vectors);
    return {
      kind: "ivf",
      params: { nlist },
      count,
      dim,
      bytes: cellBytes(cells),
      keepsVectors: true,
      search(query, k, opts) {
        checkQuery(query, dim);
        const probed = nearestCells(cells, query, setting(PROBES, opts?.nprobe ?? usualProbes, vectors));
        const top = new TopK(Math.min(k, count));
        let passages = 0;
        for (const { id: cell } of probed) passages += scanCell(vectors, cells, cell, query, top);
        const result: SearchResult = { hits: top.sorted(), compared: nlist + passages, passages };
        if (opts?.explain) result.steps = [{ type: "cells", probed: probed.map((cell) => cell.id) }];
        return result;
      },
      anatomy: () => ({ kind: "ivf", nlist, centroids: centroids.slice(), cellOf: cellOfEach(cells) }),
    };
  },
};
