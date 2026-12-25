import { describe, expect, it } from "vitest";
import { flat } from "@/lib/lab/flat";
import type { Hit, Vectors } from "@/lib/lab/types";
import { normalizeRows, rng, row } from "@/lib/lab/vectors";

function randomVectors(count: number, dim: number, seed: number): Vectors {
  const random = rng(seed);
  const data = new Float32Array(count * dim).map(() => random() - 0.5);
  normalizeRows(data, dim);
  return { data, dim, count };
}

/** The true answer the slow way: score everything, sort everything, cut. */
function nearest({ data, dim, count }: Vectors, query: Float32Array, k: number): Hit[] {
  const hits: Hit[] = [];
  for (let id = 0; id < count; id++) {
    let score = 0;
    for (let i = 0; i < dim; i++) score += query[i] * data[id * dim + i];
    hits.push({ id, score });
  }
  return hits.sort((a, b) => b.score - a.score || a.id - b.id).slice(0, k);
}

describe("the exact scan", () => {
  it("finds what scoring and sorting everything finds", () => {
    for (const [count, dim] of [[1, 3], [2, 1], [50, 2], [1000, 16], [700, 384]]) {
      const vectors = randomVectors(count, dim, count + dim);
      const index = flat.build(vectors, {}, 1);
      const queries = randomVectors(5, dim, 99);
      for (let q = 0; q < queries.count; q++) {
        for (const k of [0, 1, 10, count, count + 5]) {
          const { hits, compared } = index.search(row(queries, q), k);
          expect(hits, `${count} x ${dim}, k = ${k}`).toEqual(nearest(vectors, row(queries, q), k));
          expect(compared).toBe(count);
        }
      }
    }
  });

  it("puts a stored vector first when asked for itself", () => {
    const vectors = randomVectors(300, 32, 4);
    const index = flat.build(vectors, {}, 1);
    for (const id of [0, 150, 299]) {
      const [first] = index.search(row(vectors, id), 1).hits;
      expect(first.id).toBe(id);
      expect(first.score).toBeCloseTo(1, 6);
    }
  });

  it("lists copies of a vector together, in the order they are stored", () => {
    const one = randomVectors(1, 24, 8);
    const others = randomVectors(4, 24, 9);
    // Rows 1, 3 and 4 are the same vector.
    const vectors: Vectors = { data: new Float32Array(7 * 24), dim: 24, count: 7 };
    const rows = [row(others, 0), one.data, row(others, 1), one.data, one.data, row(others, 2), row(others, 3)];
    for (const [i, values] of rows.entries()) row(vectors, i).set(values);
    const { hits } = flat.build(vectors, {}, 1).search(one.data, 3);
    expect(hits.map((hit) => hit.id)).toEqual([1, 3, 4]);
    expect(new Set(hits.map((hit) => hit.score)).size).toBe(1);
  });

  it("answers with nothing when nothing is stored", () => {
    const index = flat.build({ data: new Float32Array(0), dim: 8, count: 0 }, {}, 1);
    expect(index.search(new Float32Array(8), 10)).toMatchObject({ hits: [], compared: 0 });
  });

  it("gives everything for a k beyond all counting", () => {
    const vectors = randomVectors(20, 8, 3);
    const index = flat.build(vectors, {}, 1);
    expect(index.search(row(vectors, 0), Infinity).hits).toEqual(nearest(vectors, row(vectors, 0), 20));
    expect(index.search(row(vectors, 0), 1e12).hits).toHaveLength(20);
  });

  it("refuses a question of another size than the vectors", () => {
    const index = flat.build(randomVectors(20, 8, 3), {}, 1);
    expect(() => index.search(new Float32Array(7), 3)).toThrow(RangeError);
    expect(() => index.search(new Float32Array(9), 3)).toThrow(RangeError);
  });

  it("has no steps of its own to show: an empty list when asked, none otherwise", () => {
    const vectors = randomVectors(5, 4, 1);
    const index = flat.build(vectors, {}, 1);
    expect(index.search(row(vectors, 0), 2, { explain: true }).steps).toEqual([]);
    expect(index.search(row(vectors, 0), 2).steps).toBeUndefined();
  });

  it("needs no memory beside the vectors", () => {
    const index = flat.build(randomVectors(5, 4, 1), {}, 1);
    expect(index).toMatchObject({ kind: "flat", params: {}, count: 5, dim: 4, bytes: 0, keepsVectors: true });
    expect(index.anatomy()).toEqual({ kind: "flat" });
  });
});
