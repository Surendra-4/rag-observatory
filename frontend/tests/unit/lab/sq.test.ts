import { describe, expect, it } from "vitest";
import { sq } from "@/lib/lab/parts/sq";
import type { Vectors } from "@/lib/lab/types";
import { dot, row } from "@/lib/lab/vectors";
import { collection, rowsOf, vectorsOf } from "./collection";
import { recallOf } from "./kept";

const WIDTHS = [4, 6, 8];
const rounded = (vectors: Vectors, sq_bits: number) => sq.train(vectors, { sq_bits }, 1, null);

describe.each([
  ["3,000 vectors of 32 numbers", collection(3000, 32, 40, 1)],
  ["500 vectors of 384 numbers", collection(500, 384, 12, 2)],
])("sq over %s", (_, { stored, questions }) => {
  const kept = WIDTHS.map((bits) => rounded(stored, bits));

  it("finds nearly all of the true neighbours with 8 bits, and more the more bits there are", () => {
    const [four, six, eight] = kept.map((one) => recallOf(one, stored, questions));
    expect(eight).toBeGreaterThan(0.98);
    expect(six).toBeGreaterThan(0.95);
    expect(four).toBeGreaterThan(0.8);
    expect(eight).toBeGreaterThan(six);
    expect(six).toBeGreaterThan(four);
  });

  it("finds all of them once the best 50 are checked again, however few the bits", () => {
    for (const one of kept) expect(recallOf(one, stored, questions, 50)).toBe(1);
  });

  it("states the size of its scales and of the numbers it keeps", () => {
    const { count, dim } = stored;
    expect(kept.map((one) => one.bytes)).toEqual(WIDTHS.map((bits) => 2 * dim * 4 + (count * dim * bits) / 8));
  });
});

describe("sq", () => {
  it("scores a question against the middle of the piece each number lies in, whatever the length of the vectors", () => {
    for (const dim of [1, 2, 3, 5, 30]) {
      const { stored, questions } = collection(300, dim, 5, dim, 5);
      const rows = rowsOf(stored);
      for (const bits of WIDTHS) {
        const middles = Array.from({ length: dim }, (_, d) => {
          const numbers = rows.map((numbersOf) => numbersOf[d]);
          const smallest = Math.min(...numbers);
          const width = (Math.max(...numbers) - smallest) / 2 ** bits;
          return numbers.map((number) => smallest + (Math.min(Math.floor((number - smallest) / width), 2 ** bits - 1) + 0.5) * width);
        });
        const kept = rounded(stored, bits);
        for (const question of rowsOf(questions)) {
          const score = kept.scorer(question);
          const off = rows.map((_, i) => Math.abs(score(i, -1) - question.reduce((sum, number, d) => sum + number * middles[d][i], 0)));
          expect(Math.max(...off), `${dim} numbers of ${bits} bits`).toBeLessThan(1e-5);
        }
      }
    }
  });

  it("loses nothing at a position where all vectors have the same number", () => {
    // The first and the last number are the same everywhere, and the two in between are the ends of their ranges.
    const stored: Vectors = { data: Float32Array.of(0.1, 0.5, -0.3, 0.7, 0.1, -0.5, 0.2, 0.7), dim: 4, count: 2 };
    const [question] = rowsOf(vectorsOf([[3, 0, 0, -5]]));
    for (const bits of WIDTHS) {
      const score = rounded(stored, bits).scorer(question);
      for (const id of [0, 1]) expect(score(id, -1)).toBe(dot(question, 0, row(stored, id), 0, 4));
    }
  });

  it("refuses bits that are not a number, and does not take the usual ones instead", () => {
    const stored = vectorsOf([[1, 0], [0, 1]]);
    expect(() => rounded(stored, NaN)).toThrow("Bits per number must be a number, not “NaN”.");
  });

  it("is called what FAISS calls it, with the bits it was made with", () => {
    expect(WIDTHS.map((sq_bits) => sq.factory({ sq_bits }))).toEqual(["SQ4", "SQ6", "SQ8"]);
    expect(sq.factory({})).toBe("SQ8");
  });
});
