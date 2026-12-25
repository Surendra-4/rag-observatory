import { describe, expect, it } from "vitest";
import { bitsSet, lsh } from "@/lib/lab/parts/lsh";
import type { Vectors } from "@/lib/lab/types";
import { rng } from "@/lib/lab/vectors";
import { collection, rowsOf, vectorsOf } from "./collection";
import { bestKept, errorOf, recallOf } from "./kept";

const WIDTHS = [64, 256, 1024];
const signed = (vectors: Vectors, lsh_bits: number, seed = 1) => lsh.train(vectors, { lsh_bits }, seed, null);

describe.each([
  ["3,000 vectors of 32 numbers", collection(3000, 32, 40, 1), 64],
  ["500 vectors of 384 numbers", collection(500, 384, 12, 2), 512],
])("lsh over %s", (_, { stored, questions }, size) => {
  const kept = WIDTHS.map((bits) => signed(stored, bits));

  it("finds more of the true neighbours the more planes there are, and nearly all once the best 50 are checked again", () => {
    const [few, some, many] = kept.map((one) => recallOf(one, stored, questions));
    expect(some).toBeGreaterThan(0.55);
    expect(some).toBeGreaterThan(few + 0.1);
    expect(many).toBeGreaterThan(some + 0.1);
    expect(recallOf(kept[1], stored, questions, 50)).toBeGreaterThan(0.93);
    expect(recallOf(kept[2], stored, questions, 50)).toBeGreaterThan(0.99);
  });

  it("gives scores that read like similarities, closer to the true ones the more planes there are", () => {
    const errors = kept.map((one) => errorOf(one, stored, questions));
    expect(errors[0]).toBeLessThan(0.16);
    expect(errors[1]).toBeLessThan(0.6 * errors[0]);
    expect(errors[2]).toBeLessThan(0.6 * errors[1]);
  });

  it("states the size of all that a search reads: the turns that make the planes, the table of similarities, the bits", () => {
    const flips = (bits: number) => 3 * size * Math.ceil(bits / size);
    expect(kept.map((one) => one.bytes)).toEqual(WIDTHS.map((bits) => flips(bits) + 8 * (bits + 1) + (stored.count * bits) / 8));
  });
});

describe("lsh", () => {
  it("tells the angle between two vectors, from none to half a turn, in few dimensions as in many", () => {
    for (const dim of [2, 3, 10, 100]) {
      // Two directions that stand square on each other: along the even positions, and along the odd ones.
      const [even, odd] = rowsOf(vectorsOf([0, 1].map((rest) => Array.from({ length: dim }, (_, d) => (d % 2 === rest ? 1 : 0)))));
      const angles = [0, 30, 60, 90, 120, 150, 180].map((degrees) => (degrees * Math.PI) / 180);
      const stored = vectorsOf(angles.map((angle) => Array.from(even, (x, d) => x * Math.cos(angle) + odd[d] * Math.sin(angle))));
      const score = signed(stored, 1024).scorer(even);
      const off = angles.map((angle, id) => Math.abs(score(id, -1) - Math.cos(angle)));
      expect(Math.max(...off), `${dim} numbers`).toBeLessThan(0.15);
      expect(off[0]).toBe(0);
    }
  });

  it("scores a vector -1 against its opposite: every plane runs between them", () => {
    const { stored } = collection(20, 30, 5, 3);
    const opposite = { ...stored, data: stored.data.map((x) => -x) };
    const kept = signed(opposite, 96);
    rowsOf(stored).forEach((vector, id) => expect(kept.scorer(vector)(id, -1)).toBe(-1));
  });

  it("draws other planes for another seed, which are as good", () => {
    const { stored, questions } = collection(500, 32, 10, 4);
    const [first, second] = [1, 2].map((seed) => signed(stored, 256, seed));
    const [question] = rowsOf(questions);
    expect(bestKept(second, stored, question, 10)).not.toEqual(bestKept(first, stored, question, 10));
    expect(Math.abs(recallOf(second, stored, questions) - recallOf(first, stored, questions))).toBeLessThan(0.1);
  });

  it("counts the bits of a word", () => {
    const random = rng(5);
    const words = [0, -1, 1, -2147483648, 2147483647, ...Array.from({ length: 1000 }, () => (random() * 2 ** 32) | 0)];
    for (const word of words) expect(bitsSet(word), String(word)).toBe((word >>> 0).toString(2).replaceAll("0", "").length);
  });

  it("is called what FAISS calls it when its planes are random", () => {
    expect(WIDTHS.map((lsh_bits) => lsh.factory({ lsh_bits }))).toEqual(["LSH64r", "LSH256r", "LSH1024r"]);
    expect(lsh.factory({})).toBe("LSH512r");
  });
});
