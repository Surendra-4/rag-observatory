import { describe, expect, it } from "vitest";
import { ivf } from "@/lib/lab/ivf";
import { ivfpq } from "@/lib/lab/ivfpq";
import { pq } from "@/lib/lab/pq";
import type { BuiltIndex } from "@/lib/lab/types";
import { dot, row } from "@/lib/lab/vectors";
import { collection, exactHits, recall, rowsOf } from "./collection";

const large = collection(3000, 32, 40, 1);
const wide = collection(500, 384, 12, 2);

function partsOf(index: BuiltIndex) {
  const anatomy = index.anatomy();
  if (anatomy.kind !== "ivfpq") throw new Error(`unexpected ${anatomy.kind}`);
  return anatomy;
}

describe.each([
  ["3,000 vectors of 32 numbers", large, { m: 8 }],
  ["500 vectors of 384 numbers", wide, { m: 48 }],
])("ivfpq over %s", (_, { stored, questions }, params) => {
  const index = ivfpq.build(stored, params, 1);

  it("finds more of the true neighbours the more cells it searches, and nearly all when it searches every one and re-checks", () => {
    const shares = [1, 3, 9, 1024].map((nprobe) => recall(index, stored, questions, 10, { nprobe, rerank: 100 }));
    for (let i = 1; i < shares.length; i++) expect(shares[i]).toBeGreaterThan(shares[i - 1]);
    expect(shares[3]).toBeGreaterThan(0.98);
  });

  it("as suggested, finds about nine in ten of them and leaves most codes alone", () => {
    expect(recall(index, stored, questions, 10)).toBeGreaterThan(0.88);
    const compared = rowsOf(questions).reduce((sum, question) => sum + index.search(question, 10).compared, 0) / questions.count;
    expect(compared).toBeLessThan(0.55 * stored.count);
  });

  it("finds more than half of them from codes alone", () => {
    expect(recall(index, stored, questions, 10, { rerank: 0 })).toBeGreaterThan(0.5);
  });

  it("scores closer to the real vectors than codes of the same size do without cells", () => {
    const { m, nbits } = index.params;
    const error = (codes: BuiltIndex) => {
      const squares = rowsOf(questions).flatMap((question) =>
        codes.search(question, stored.count, { nprobe: 1024, rerank: 0 }).hits.map(({ id, score }) => (score - dot(question, 0, row(stored, id), 0, stored.dim)) ** 2),
      );
      return squares.reduce((sum, square) => sum + square, 0) / squares.length;
    };
    expect(error(index)).toBeLessThan(0.95 * error(pq.build(stored, { m, nbits }, 1)));
  });
});

describe("ivfpq", () => {
  const { stored, questions } = large;
  const index = ivfpq.build(stored, { m: 8, nbits: 8 }, 1);

  it("scores as the real vectors do when what is left of every vector has an entry of its own", () => {
    for (const nbits of [4, 6, 8]) {
      const few = collection(2 ** nbits, 30, 5, nbits, 10);
      const exact = ivfpq.build(few.stored, { nlist: 3, m: 7, nbits }, 1);
      for (const question of rowsOf(few.questions)) {
        const { hits } = exact.search(question, 10, { nprobe: 3, rerank: 0 });
        exactHits(few.stored, question, 10).forEach((hit, i) => {
          expect(hits[i].id).toBe(hit.id);
          expect(hits[i].score).toBeCloseTo(hit.score, 5);
        });
      }
    }
  });

  it("tells what it did, step by step, and counts all of it", () => {
    const { nlist, cellOf } = partsOf(index);
    const cells = ivf.build(stored, {}, 1);
    for (const question of rowsOf(questions)) {
      const { steps, compared } = index.search(question, 10, { nprobe: 4, rerank: 30, explain: true });
      const probed = cells.search(question, 10, { nprobe: 4, explain: true }).steps;
      const scanned = cellOf.filter((cell) => probed?.[0].type === "cells" && probed[0].probed.includes(cell)).length;
      const candidates = index.search(question, 30, { nprobe: 4, rerank: 0 }).hits.map((hit) => hit.id);
      expect(steps).toEqual([...(probed ?? []), { type: "codes", scanned }, { type: "rerank", candidates }]);
      expect(compared).toBe(nlist + scanned + candidates.length);
    }
  });

  it("states the size of the cells and of the codes together", () => {
    expect(index.params).toEqual({ nlist: 55, m: 8, nbits: 8 });
    expect(index.bytes).toBe(ivf.build(stored, {}, 1).bytes + 256 * 32 * 4 + 3000 * 8);
  });

  it("does without the vectors unless the best are re-checked", () => {
    const data = stored.data.slice();
    const alone = ivfpq.build({ ...stored, data }, { rerank: 0 }, 1);
    const before = rowsOf(questions).map((question) => alone.search(question, 10));
    data.fill(0);
    expect(rowsOf(questions).map((question) => alone.search(question, 10))).toEqual(before);
    expect(alone.keepsVectors).toBe(false);
    expect(ivfpq.build(stored, {}, 1).keepsVectors).toBe(true);
  });

  it("shows the same cells as IVF does for the same settings and seed", () => {
    const { kind, ...cells } = ivf.build(stored, {}, 1).anatomy();
    expect(kind).toBe("ivf");
    expect(partsOf(index)).toEqual({ kind: "ivfpq", ...cells, m: 8, ksub: 256 });
  });
});
