import { describe, expect, it, vi } from "vitest";
import { sampleOf } from "@/lib/lab/parts/matrix";
import { opq } from "@/lib/lab/parts/opq";
import type { Changed, Settings } from "@/lib/lab/parts";
import { codeScore, compress, pq, tablesFor } from "@/lib/lab/pq";
import type { Vectors } from "@/lib/lab/types";
import { dot, row } from "@/lib/lab/vectors";
import { changeAll, repeated } from "./changed";
import { collection, recall, rowsOf, vectorsOf } from "./collection";

// Every test here computes without a pause: a time limit could only fail one that is right but slow, on a busy machine.
vi.setConfig({ testTimeout: 0 });

const usual = collection(1000, 48, 20, 3);
const some = collection(100, 48, 5, 2).stored;
const few = collection(40, 96, 5, 1).stored;
/** As many passages as a few files have, and as many numbers as the site keeps for each. */
const library = collection(300, 384, 12, 1);

/**
 * How far a vector lies from what its codes say, squared, on average. What codes say is read back number by number, as
 * their scores for the questions (1, 0, ...), (0, 1, ...) and so on.
 */
function loss(vectors: Vectors, m: number, nbits: number): number {
  const { data, dim, count } = vectors;
  const codes = compress(vectors, { parts: m, nbits, seed: 1 });
  let sum = 0;
  for (let d = 0; d < dim; d++) {
    const tables = tablesFor(codes, new Float32Array(dim).fill(1, d, d + 1));
    for (let i = 0; i < count; i++) sum += (data[i * dim + d] - codeScore(codes, tables, i)) ** 2;
  }
  return sum / count;
}

function lossAfter(vectors: Vectors, settings: Settings, m: number, nbits: number): number {
  return loss(changeAll(opq.train(vectors, settings, 1), vectors), m, nbits);
}

/** The largest difference that the change makes to the similarity of two vectors, or of one with itself: its squared length. */
function farthestOff(part: Changed, vectors: Vectors): number {
  const changed = changeAll(part, vectors);
  const { dim, count } = vectors;
  let most = 0;
  for (let i = 0; i < count; i++) {
    for (let j = 0; j <= i; j++) {
      const before = dot(vectors.data, i * dim, vectors.data, j * dim, dim);
      most = Math.max(most, Math.abs(dot(changed.data, i * dim, changed.data, j * dim, dim) - before));
    }
  }
  return most;
}

describe("opq", () => {
  it.each<[string, Vectors, Settings]>([
    ["with nothing learned", some, { m: 6, opq_iters: 0 }],
    ["with its suggested settings", some, {}],
    ["where the parts are not equally long", some, { m: 7, opq_iters: 1 }],
    ["with more parts than numbers", some, { m: 100, opq_iters: 1 }],
    ["with fewer vectors than numbers", few, { m: 8 }],
    ["with vectors that are all the same", vectorsOf(Array.from({ length: 30 }, () => [3, 1, 4, 1, 5, 9, 2, 6])), { m: 2 }],
    ["with vectors that differ in one number", vectorsOf(Array.from({ length: 30 }, (_, i) => [3, 1, 4, 1, 5, 9, 2, i])), { m: 2 }],
    ["with one vector", vectorsOf([[3, 1, 4, 1, 5, 9, 2, 6]]), { m: 2 }],
  ])("keeps the length and the similarity of all vectors, %s", (_, vectors, settings) => {
    const part = opq.train(vectors, settings, 1);
    expect(part.dim).toBe(vectors.dim);
    expect(farthestOff(part, vectors)).toBeLessThan(1e-6);
    // A turn that was learned from other vectors is a turn for these as well.
    const strangers = collection(20, vectors.dim, 3, 99).stored;
    expect(farthestOff(part, strangers)).toBeLessThan(1e-6);
  });

  it("keeps the length and the similarity of all vectors, where an entry of a codebook loses all of its own", () => {
    // That happens while the turn is learned, in three of these ten collections.
    for (let seed = 1; seed <= 10; seed++) {
      const { stored } = collection(24, 16, 5, seed);
      expect(farthestOff(opq.train(stored, { m: 8, nbits: 4, opq_iters: 20 }, 1), stored)).toBeLessThan(1e-6);
    }
  });

  it.each<[string, typeof usual, Settings, { lossLeft: number; foundMore: number }]>([
    // Measured with six seeds: 31 to 33% of the loss is left, and 6 to 11 more of the 100 nearest are found (68 without).
    ["1,000 vectors of 48 numbers", usual, { m: 6, nbits: 8 }, { lossLeft: 0.4, foundMore: 0.03 }],
    // SLOW, the only one here: about a second of work. Measured with three seeds: 4 to 5%, and 21 to 22 more (67 without).
    ["300 vectors of 384 numbers", library, { m: 16, nbits: 5, opq_iters: 1 }, { lossLeft: 0.1, foundMore: 0.1 }],
  ])("makes codes of %s lose much less, and a search over them find more", (_, { stored, questions }, settings, { lossLeft, foundMore }) => {
    const { m, nbits } = settings;
    const part = opq.train(stored, settings, 1);
    const turned = changeAll(part, stored);
    expect(loss(turned, m, nbits)).toBeLessThan(lossLeft * loss(stored, m, nbits));
    // No re-check: it is the codes alone that the turn makes better.
    const before = recall(pq.build(stored, { m, nbits, rerank: 0 }, 1), stored, questions, 10);
    const after = recall(pq.build(turned, { m, nbits, rerank: 0 }, 1), turned, changeAll(part, questions), 10);
    expect(before).toBeGreaterThan(0.6);
    expect(after).toBeGreaterThan(before + foundMore);
  });

  it("deals out the directions so that no part has much more to describe than another", () => {
    // Eight vectors that vary along four directions by exactly 1000 : 130 : 110 : 90. Along a fifth all lie equally far out,
    // farther than along the others, but that is no difference between them. The rows of these signs are at right angles.
    const sign = (a: number, b: number) => 1 - 2 * ((0b10010110 >> (a & b)) & 1);
    const eight = [0, 1, 2, 3, 4, 5, 6, 7];
    const directions = [0, 1, 2, 3, 4].map((j) => eight.map((d) => sign(j, d) / Math.sqrt(8)));
    const far = [1000, 130, 110, 90].map((strength) => Math.sqrt(strength) / 100);
    const rows = eight.map((i) => eight.map((d) => far.reduce((sum, x, j) => sum + sign(i, j + 1) * x * directions[j][d], 2 * directions[4][d])));
    const part = opq.train({ data: Float32Array.from(rows.flat()), dim: 8, count: 8 }, { m: 2, opq_iters: 0 }, 1);
    // How much of each direction lies in the first of the two parts: the strongest and the weakest share it.
    const inFirst = rowsOf(changeAll(part, vectorsOf(directions))).map((turned) => dot(turned, 0, turned, 0, 4));
    [1, 0, 0, 1].forEach((share, j) => expect(inFirst[j]).toBeCloseTo(share, 6));
  });

  it("does most of it by sharing out the directions, and the rest by learning", () => {
    // 36% of the loss is left without a round, and 76% of that after 16. It would be 87% if the codebooks did not learn along.
    // Measured with six seeds: 35 to 36%, 73 to 84% and 82 to 91%.
    const [sharedOut, learned] = [0, 16].map((opq_iters) => lossAfter(usual.stored, { m: 6, opq_iters }, 6, 8));
    expect(sharedOut).toBeLessThan(0.45 * loss(usual.stored, 6, 8));
    expect(learned).toBeLessThan(0.82 * sharedOut);
  });

  it("learns with codebooks no larger than those of the codes, also from fewer vectors than numbers", () => {
    // Measured with six seeds: 9 to 12% of the loss is left. Learned with codebooks for 6 bits, 23 to 44% more than that.
    const right = lossAfter(few, { m: 8, nbits: 4 }, 8, 4);
    expect(right).toBeLessThan(0.15 * loss(few, 8, 4));
    expect(right).toBeLessThan(0.9 * lossAfter(few, { m: 8, nbits: 6 }, 8, 4));
  });

  it("learns the same turn from the same vectors, settings and seed", () => {
    const [once, again] = [1, 1].map(() => changeAll(opq.train(some, { m: 6 }, 7), some).data);
    expect(again).toEqual(once);
  });

  it("learns from 10,000 vectors at most", () => {
    const many = repeated(some, 12_345);
    const [ofAll, ofSample] = [many, sampleOf(many, 10_000, 5)].map((vectors) => changeAll(opq.train(vectors, { m: 6, opq_iters: 0 }, 5), some).data);
    expect(ofAll).toEqual(ofSample);
  });

  it("leaves vectors as they are where there are none to learn from", () => {
    const part = opq.train({ data: new Float32Array(0), dim: 48, count: 0 }, {}, 1);
    expect(changeAll(part, some)).toEqual(some);
  });

  it("writes one vector where it is told to, and changes nothing else", () => {
    const part = opq.train(few, { m: 8, opq_iters: 0 }, 1);
    const from = few.data.slice();
    const to = new Float32Array(3 * 96).fill(7);
    part.apply(from, 5 * 96, to, 96);
    expect(to.subarray(96, 2 * 96)).toEqual(row(changeAll(part, few), 5));
    expect([...to.subarray(0, 96), ...to.subarray(2 * 96)]).toEqual(new Array(2 * 96).fill(7));
    expect(from).toEqual(few.data);
  });

  it("states the size of its rotation, and tells how far it has come", () => {
    const told: number[] = [];
    const part = opq.train(few, { m: 8, opq_iters: 3 }, 1, (done) => told.push(done));
    expect(part.bytes).toBe(96 * 96 * 4);
    expect(told).toEqual([0.25, 0.5, 0.75, 1]);
  });

  it("shares the number of parts with compression, and suggests to learn only where that pays", () => {
    expect(opq.params.map((spec) => spec.key)).toEqual(["m", "opq_iters"]);
    expect(opq.params[0]).toBe(pq.params[0]);
    expect([1, 300, 1000, 1500, 2000, 2500, 3000, 1e5].map((count) => opq.params[1].suggest?.(count, 384))).toEqual([4, 4, 4, 3, 2, 1, 0, 0]);
    expect(opq.factory({ m: 16, nbits: 8, opq_iters: 4 })).toBe("OPQ16");
    expect(opq.dimAfter).toBeUndefined();
  });
});
