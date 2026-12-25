import { describe, expect, it } from "vitest";
import { flat } from "@/lib/lab/flat";
import { clusteredVectors, queriesNear } from "@/lib/lab/synthetic";
import type { Vectors } from "@/lib/lab/types";
import { dot, row } from "@/lib/lab/vectors";

const alike = (a: Vectors, i: number, b: Vectors, j: number) => dot(a.data, i * a.dim, b.data, j * b.dim, a.dim);

/** The similarities of all pairs of vectors that `wanted` picks. */
function similarities(vectors: Vectors, wanted: (i: number, j: number) => boolean = () => true): number[] {
  const found: number[] = [];
  for (let i = 0; i < vectors.count; i++) for (let j = 0; j < i; j++) if (wanted(i, j)) found.push(alike(vectors, i, vectors, j));
  return found;
}

const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function expectLengthOne(vectors: Vectors): void {
  expect(vectors.data).toHaveLength(vectors.count * vectors.dim);
  for (let i = 0; i < vectors.count; i++) expect(alike(vectors, i, vectors, i)).toBeCloseTo(1, 6);
}

describe("clusteredVectors", () => {
  it("makes the same vectors for the same seed, others for another", () => {
    const vectors = clusteredVectors(200, 16, 5, 1);
    expect([vectors.count, vectors.dim]).toEqual([200, 16]);
    expect(clusteredVectors(200, 16, 5, 1)).toEqual(vectors);
    expect(clusteredVectors(200, 16, 5, 2)).not.toEqual(vectors);
    expectLengthOne(vectors);
  });

  it("puts vector i in group i % clusters: alike within a group, not between groups", () => {
    const vectors = clusteredVectors(400, 128, 4, 1);
    expect(average(similarities(vectors, (i, j) => i % 4 === j % 4))).toBeGreaterThan(0.25);
    expect(Math.abs(average(similarities(vectors, (i, j) => i % 4 !== j % 4)))).toBeLessThan(0.1);
  });

  it("scatters a group as widely as asked, whatever the size of the vectors", () => {
    for (const dim of [48, 384]) {
      for (const spread of [0, 0.3, 1]) {
        // Two vectors at a distance `spread` from a centre of length 1, in unrelated directions, scaled to length 1.
        const wanted = 1 / (1 + spread ** 2);
        const found = average(similarities(clusteredVectors(150, dim, 1, 3, spread)));
        expect(Math.abs(found - wanted), `${dim} numbers, spread ${spread}: ${found}`).toBeLessThan(0.05);
      }
    }
  });

  it("lets them differ along few directions, as embeddings of text do, however many numbers they have", () => {
    for (const dim of [96, 384]) {
      // Vectors scattered along n directions are 1 / sqrt(n) alike, or that much unlike. So wide a spread leaves only the scatter.
      const strays = Math.sqrt(average(similarities(clusteredVectors(150, dim, 1, 1, 1000)).map((value) => value ** 2)));
      expect(1 / strays ** 2, `${dim} numbers`).toBeGreaterThan(12);
      expect(1 / strays ** 2, `${dim} numbers`).toBeLessThan(30);
    }
  });

  it("makes fewer vectors than groups, none, and 100,000 of them", () => {
    expectLengthOne(clusteredVectors(3, 8, 10, 1));
    expect(clusteredVectors(0, 8, 10, 1)).toEqual({ data: new Float32Array(0), dim: 8, count: 0 });
    const many = clusteredVectors(100_000, 128, 100, 1, 0.2);
    expect(alike(many, 99_999, many, 99_999)).toBeCloseTo(1, 6);
    expect(alike(many, 99_999, many, 99)).toBeGreaterThan(0.8);
    expect(alike(many, 99_999, many, 98)).toBeLessThan(0.5);
  });
});

describe("queriesNear", () => {
  const vectors = clusteredVectors(1000, 64, 10, 7);

  it("makes the same queries for the same seed, others for another", () => {
    const queries = queriesNear(vectors, 30, 1);
    expect([queries.count, queries.dim]).toEqual([30, 64]);
    expect(queriesNear(vectors, 30, 1)).toEqual(queries);
    expect(queriesNear(vectors, 30, 2)).not.toEqual(queries);
    expectLengthOne(queries);
  });

  it("puts each query as near to a stored vector as asked", () => {
    const index = flat.build(vectors, {}, 1);
    for (const noise of [0, 0.3, 0.5]) {
      const queries = queriesNear(vectors, 100, 1, noise);
      const nearest = Array.from({ length: 100 }, (_, q) => index.search(row(queries, q), 1).hits[0].score);
      expect(Math.abs(average(nearest) - 1 / Math.sqrt(1 + noise ** 2)), `noise ${noise}`).toBeLessThan(0.02);
    }
  });

  it("picks from all stored vectors, and makes more queries than there are vectors if asked", () => {
    const three = clusteredVectors(3, 64, 3, 1);
    const index = flat.build(three, {}, 1);
    const queries = queriesNear(three, 50, 1);
    const picked = new Set(Array.from({ length: 50 }, (_, q) => index.search(row(queries, q), 1).hits[0].id));
    expect(picked).toEqual(new Set([0, 1, 2]));
  });

  it("does not let queries lean towards the groups made from the same seed", () => {
    const centre = clusteredVectors(1, 256, 1, 5, 0);
    const queries = queriesNear(centre, 20, 5, 1000);
    for (let q = 0; q < queries.count; q++) expect(Math.abs(alike(queries, q, centre, 0))).toBeLessThan(0.3);
  });

  it("has nothing to ask when nothing is stored", () => {
    expect(queriesNear({ data: new Float32Array(0), dim: 4, count: 0 }, 5, 1)).toEqual({ data: new Float32Array(0), dim: 4, count: 0 });
  });
});
