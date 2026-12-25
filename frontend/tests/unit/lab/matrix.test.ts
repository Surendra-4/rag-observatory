import { describe, expect, it } from "vitest";
import { centred, closestRotation, products, sampleOf, strongestFirst } from "@/lib/lab/parts/matrix";
import type { Vectors } from "@/lib/lab/types";
import { rng } from "@/lib/lab/vectors";

const N = 12;

function randomMatrix(seed: number, n = N): Float64Array {
  const random = rng(seed);
  return Float64Array.from({ length: n * n }, () => 2 * random() - 1);
}

function times(a: Float64Array, b: Float64Array, n = N): Float64Array {
  const product = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) product[i * n + j] += a[i * n + k] * b[k * n + j];
  return product;
}

function flipped(a: Float64Array, n = N): Float64Array {
  return a.map((_, at) => a[(at % n) * n + Math.floor(at / n)]);
}

/** The matrix that stretches along the given directions (rows at right angles, of length 1) by the given strengths. */
function stretch(rows: Float64Array, strengths: ArrayLike<number>, n = N): Float64Array {
  return times(flipped(rows, n), rows.map((x, at) => x * strengths[Math.floor(at / n)]), n);
}

function identity(n = N): Float64Array {
  return new Float64Array(n * n).map((_, at) => (at % (n + 1) === 0 ? 1 : 0));
}

/** Directions at right angles, made without the functions under test: each row loses what it has along those before it. */
function rightAngles(seed: number, n = N): Float64Array {
  const rows = randomMatrix(seed, n);
  for (let r = 0; r < n; r++) {
    const own = rows.subarray(r * n, (r + 1) * n);
    for (let twice = 0; twice < 2; twice++) {
      for (let before = 0; before < r; before++) {
        const other = rows.subarray(before * n, (before + 1) * n);
        const along = own.reduce((sum, x, i) => sum + x * other[i], 0);
        own.forEach((x, i) => (own[i] = x - along * other[i]));
      }
    }
    const length = Math.hypot(...own);
    own.forEach((x, i) => (own[i] = x / length));
  }
  return rows;
}

function farthestApart(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return Array.from(a).reduce((most, x, i) => Math.max(most, Math.abs(x - b[i])), 0);
}

describe("strongestFirst", () => {
  it("finds two directions that can be checked by hand", () => {
    const { rows, strengths } = strongestFirst(Float64Array.of(2, 1, 1, 2), 2);
    expect(farthestApart(strengths, [3, 1])).toBeLessThan(1e-14);
    expect(Math.abs(rows[0] + rows[1])).toBeCloseTo(Math.SQRT2, 14);
    expect(rows[2] + rows[3]).toBeCloseTo(0, 14);
  });

  it("finds the directions and the strengths that a matrix was made from, the strongest first", () => {
    const made = rightAngles(1);
    const strengths = [900, 80, 60, 7, 6, 5, 4, 3, 2, 1, 0.5, 0.001];
    // Given in another order than they come back in.
    const found = strongestFirst(stretch(made, [...strengths].reverse()), N);
    expect(farthestApart(found.strengths, strengths)).toBeLessThan(1e-11);
    const agreement = times(found.rows, flipped(made));
    for (let r = 0; r < N; r++) expect(Math.abs(agreement[r * N + (N - 1 - r)])).toBeCloseTo(1, 9);
  });

  it.each([
    ["with strengths of both signs", stretch(rightAngles(2), [5, 4, 3, 2, 1, 0, -1, -2, -3, -4, -5, -6])],
    ["with equal strengths", stretch(rightAngles(3), [2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1])],
    ["with one direction only", stretch(rightAngles(4), [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])],
    ["with strengths far apart", stretch(rightAngles(5), Array.from({ length: N }, (_, i) => 10 ** -i))],
    ["with numbers as small as rounding leaves behind", stretch(rightAngles(6), Array.from({ length: N }, (_, i) => 1e-30 * i))],
    ["on its diagonal only", identity().map((x, at) => x * (at % 5))],
    ["with only traces off three diagonals", identity().map((_, at) => (Math.abs(Math.floor(at / N) - (at % N)) < 2 ? 1 : 1e-7))],
    ["of ones", new Float64Array(N * N).fill(1)],
    ["of zeros", new Float64Array(N * N)],
  ])("takes apart a matrix %s: directions at right angles that make up the same matrix", (_, matrix) => {
    const before = matrix.slice();
    const { rows, strengths } = strongestFirst(matrix, N);
    expect(matrix).toEqual(before);
    expect(farthestApart(times(rows, flipped(rows)), identity())).toBeLessThan(1e-13);
    expect(farthestApart(stretch(rows, strengths), matrix)).toBeLessThanOrEqual(1e-13 * Math.max(...matrix.map(Math.abs)));
    expect(strengths).toEqual(strengths.slice().sort((a, b) => b - a));
  });

  it("takes a matrix of one number, and of none", () => {
    expect(strongestFirst(Float64Array.of(7), 1)).toEqual({ rows: Float64Array.of(1), strengths: Float64Array.of(7) });
    expect(strongestFirst(new Float64Array(0), 0).rows).toHaveLength(0);
  });
});

describe("closestRotation", () => {
  it("gives back the turn, or the mirror image, that a stretched matrix was made from", () => {
    for (const seed of [1, 2, 3, 4]) {
      const turn = rightAngles(seed);
      if (seed % 2 === 0) for (let i = 0; i < N; i++) turn[i] = -turn[i];
      const stretched = times(turn, stretch(rightAngles(seed + 10), Array.from({ length: N }, (_, i) => 1 + 3 * i)));
      expect(farthestApart(closestRotation(stretched, N), turn)).toBeLessThan(1e-12);
    }
  });

  it("comes closer to the matrix than any small turn away from it", () => {
    const matrix = randomMatrix(5);
    const closest = closestRotation(matrix, N);
    const distance = (a: Float64Array) => Math.hypot(...a.map((x, i) => x - matrix[i]));
    const random = rng(6);
    for (let i = 0; i < 50; i++) {
      const [a, b] = [Math.floor(random() * N), Math.floor(random() * (N - 1))];
      const other = b < a ? b : b + 1;
      const angle = (random() - 0.5) / 10;
      const away = closest.slice();
      for (let c = 0; c < N; c++) {
        away[a * N + c] = Math.cos(angle) * closest[a * N + c] + Math.sin(angle) * closest[other * N + c];
        away[other * N + c] = Math.cos(angle) * closest[other * N + c] - Math.sin(angle) * closest[a * N + c];
      }
      expect(distance(away)).toBeGreaterThan(distance(closest));
    }
  });

  it("completes a turn that is known in a few directions only", () => {
    const turn = rightAngles(7);
    const known = rightAngles(8);
    // The matrix sends four directions where the turn does, and all others to nothing.
    const some = stretch(known, [4, 3, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    const found = closestRotation(times(turn, some), N);
    expect(farthestApart(times(found, flipped(found)), identity())).toBeLessThan(1e-13);
    const [sent, expected] = [found, turn].map((matrix) => flipped(times(matrix, flipped(known))));
    expect(farthestApart(sent.subarray(0, 4 * N), expected.subarray(0, 4 * N))).toBeLessThan(1e-12);
    expect(farthestApart(sent, expected)).toBeGreaterThan(0.1);
  });

  it("makes a turn of a matrix of zeros too", () => {
    const found = closestRotation(new Float64Array(N * N), N);
    expect(farthestApart(times(found, flipped(found)), identity())).toBeLessThan(1e-15);
  });
});

/** Vectors of two numbers that tell which one they are. */
const numbered = (count: number): Vectors => ({
  data: Float32Array.from({ length: count * 2 }, (_, at) => (at % 2 === 0 ? Math.floor(at / 2) : -Math.floor(at / 2))),
  dim: 2,
  count,
});

describe("sampleOf", () => {
  it("takes one whole vector from each of as many equal stretches as are wanted", () => {
    const { data, dim, count } = sampleOf(numbered(1000), 100, 1);
    expect([dim, count, data.length]).toEqual([2, 100, 200]);
    for (let i = 0; i < 100; i++) {
      expect(Math.floor(data[i * 2] / 10)).toBe(i);
      expect(data[i * 2 + 1]).toBe(-data[i * 2]);
    }
  });

  it("takes the same ones for the same seed, and others for another", () => {
    const [once, again, other] = [1, 1, 2].map((seed) => sampleOf(numbered(1000), 100, seed).data);
    expect(again).toEqual(once);
    expect(other).not.toEqual(once);
  });

  it("takes all vectors when there are no more than wanted", () => {
    const all = numbered(100);
    expect(sampleOf(all, 100, 1)).toBe(all);
  });
});

describe("centred and products", () => {
  it("takes the average out of vectors, and leaves the given ones as they were", () => {
    const vectors: Vectors = { data: Float32Array.of(1, 10, 2, 20, 6, 60), dim: 2, count: 3 };
    expect(centred(vectors)).toEqual(Float32Array.of(-2, -20, -1, -10, 3, 30));
    expect(vectors.data).toEqual(Float32Array.of(1, 10, 2, 20, 6, 60));
    expect(centred({ data: new Float32Array(0), dim: 2, count: 0 })).toHaveLength(0);
  });

  it.each([0, 1, 3, 4, 5, 8, 10])("adds up the products of every two numbers over %i rows", (count) => {
    const rows = Float64Array.from({ length: count * 3 }, (_, at) => (at * 7) % 11);
    const sum = (i: number, j: number) => Array.from({ length: count }, (_, r) => rows[r * 3 + i] * rows[r * 3 + j]).reduce((a, b) => a + b, 0);
    expect(products(rows, 3)).toEqual(Float64Array.from({ length: 9 }, (_, at) => sum(Math.floor(at / 3), at % 3)));
  });
});
