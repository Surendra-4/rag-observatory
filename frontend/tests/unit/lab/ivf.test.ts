import { describe, expect, it } from "vitest";
import { ivf } from "@/lib/lab/ivf";
import type { BuiltIndex } from "@/lib/lab/types";
import { dot } from "@/lib/lab/vectors";
import { collection, exactHits, recall, rowsOf } from "./collection";

const large = collection(3000, 32, 40, 1);
const wide = collection(500, 384, 12, 2);

function cellsOf(index: BuiltIndex) {
  const anatomy = index.anatomy();
  if (anatomy.kind !== "ivf") throw new Error(`unexpected ${anatomy.kind}`);
  return anatomy;
}

/** The cells in the order of their centroids' similarity to a vector, the nearest first. */
function ranked(index: BuiltIndex, vector: Float32Array): number[] {
  const { centroids, nlist } = cellsOf(index);
  const similarity = Array.from({ length: nlist }, (_, c) => dot(vector, 0, centroids, c * index.dim, index.dim));
  return Array.from(similarity.keys()).sort((a, b) => similarity[b] - similarity[a]);
}

describe.each([
  ["3,000 vectors of 32 numbers", large],
  ["500 vectors of 384 numbers", wide],
])("ivf over %s", (_, { stored, questions }) => {
  const index = ivf.build(stored, {}, 1);

  it("gives exactly the results of the exact scan when it searches every cell", () => {
    for (const question of rowsOf(questions)) {
      const result = index.search(question, 10, { nprobe: index.params.nlist });
      expect(result.hits).toEqual(exactHits(stored, question, 10));
      expect(result.compared).toBe(index.params.nlist + stored.count);
    }
  });

  it("finds more of the true neighbours the more cells it searches", () => {
    const shares = [1, 2, 4, 8, 16].map((nprobe) => recall(index, stored, questions, 10, { nprobe }));
    for (let i = 1; i < shares.length; i++) expect(shares[i]).toBeGreaterThan(shares[i - 1]);
    expect(shares[0]).toBeLessThan(0.6);
    expect(shares[4]).toBeGreaterThan(0.95);
  });

  it("as suggested, finds more than nine in ten of them and leaves most vectors alone", () => {
    expect(recall(index, stored, questions, 10)).toBeGreaterThan(0.9);
    const compared = rowsOf(questions).reduce((sum, question) => sum + index.search(question, 10).compared, 0) / questions.count;
    expect(compared).toBeLessThan(0.5 * stored.count);
  });

  it("puts every vector into the cell of the centroid it is most similar to, so one cell is enough to find it again", () => {
    const { cellOf } = cellsOf(index);
    rowsOf(stored).forEach((vector, i) => {
      expect(cellOf[i]).toBe(ranked(index, vector)[0]);
      expect(index.search(vector, 1, { nprobe: 1 }).hits[0].id).toBe(i);
    });
  });
});

describe("ivf", () => {
  const { stored, questions } = large;
  const index = ivf.build(stored, {}, 1);

  it("tells which cells it searched, nearest first, and counts the centroids and the vectors in those cells", () => {
    const { nlist, cellOf } = cellsOf(index);
    for (const question of rowsOf(questions)) {
      const { steps, compared, hits } = index.search(question, 10, { nprobe: 3, explain: true });
      const probed = ranked(index, question).slice(0, 3);
      expect(steps).toEqual([{ type: "cells", probed }]);
      expect(compared).toBe(nlist + cellOf.filter((cell) => probed.includes(cell)).length);
      for (const { id } of hits) expect(probed).toContain(cellOf[id]);
    }
  });

  it("gives every centroid the length 1", () => {
    const { centroids, nlist } = cellsOf(index);
    for (let c = 0; c < nlist; c++) expect(dot(centroids, c * 32, centroids, c * 32, 32)).toBeCloseTo(1, 5);
  });

  it("states the size of what it stores beside the vectors: centroids, a number per vector, and where each cell starts", () => {
    expect(index.bytes).toBe(index.params.nlist * 32 * 4 + 3000 * 4 + (index.params.nlist + 1) * 4);
    expect(index.keepsVectors).toBe(true);
  });

  it("suggests about the square root of the count for the cells, and half as many again as the square root of that for how many to search", () => {
    const [nlist, nprobe] = ivf.params;
    expect([1, 100, 1000, 50_000, 1e9].map((count) => nlist.suggest?.(count, 384))).toEqual([1, 10, 32, 224, 1024]);
    expect([100, 1000, 50_000, 1e9].map((count) => nprobe.suggest?.(count, 384))).toEqual([5, 9, 23, 48]);
  });
});
