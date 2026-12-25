import { describe, expect, it } from "vitest";
import { ivf } from "@/lib/lab/ivf";
import { ivfpq } from "@/lib/lab/ivfpq";
import { pq } from "@/lib/lab/pq";
import type { Hit, Vectors } from "@/lib/lab/types";
import { collection, exactHits, rowsOf, vectorsOf } from "./collection";

/** Search settings that leave nothing out: every cell, and every score taken again from the real vectors. */
const everything = { nprobe: 1024, rerank: 500 };
const { stored, questions } = collection(300, 24, 10, 1, 20);

/** The same hits, with scores equal up to the rounding of a 32-bit number. */
function expectClose(hits: Hit[], expected: Hit[]): void {
  expect(hits.map((hit) => hit.id)).toEqual(expected.map((hit) => hit.id));
  hits.forEach((hit, i) => expect(hit.score).toBeCloseTo(expected[i].score, 5));
}

// What holds for each of the recipes made with k-means.
describe.each([ivf, pq, ivfpq])("$term", (recipe) => {
  it("gives every vector, in the exact order, when asked for more than there are, however many", () => {
    const index = recipe.build(stored, {}, 1);
    for (const question of rowsOf(questions)) {
      expect(index.search(question, 1e12, everything).hits).toEqual(exactHits(stored, question, 300));
    }
  });

  it("refuses a question that is not as long as the vectors", () => {
    const index = recipe.build(stored, {}, 1);
    expect(() => index.search(new Float32Array(25).fill(0.2), 10)).toThrow("a query of 25 numbers cannot be compared with vectors of 24");
  });

  it("works with one vector", () => {
    const one = vectorsOf([[3, 1, 0, 2, 5]]);
    const index = recipe.build(one, {}, 1);
    const [question] = rowsOf(vectorsOf([[1, 1, 1, 1, 1]]));
    expectClose(index.search(question, 3).hits, exactHits(one, question, 3));
    expect(index.search(question, 3).hits).toHaveLength(1);
  });

  it("works with nothing at all", () => {
    const index = recipe.build({ data: new Float32Array(0), dim: 4, count: 0 }, {}, 1);
    expect(index.search(new Float32Array(4).fill(0.5), 3)).toEqual({ hits: [], compared: 0, passages: 0 });
  });

  it("works with more cells, parts and codebook entries than there are vectors and numbers", () => {
    const few: Vectors = { ...stored, data: stored.data.slice(0, 9 * 24), count: 9 };
    const index = recipe.build(few, { nlist: 50, m: 100, nbits: 8 }, 1);
    // Every vector is then a cell or an entry of its own, so nothing is lost and the scores are the real ones.
    for (const question of rowsOf(questions)) expectClose(index.search(question, 9, { nprobe: 50, rerank: 0 }).hits, exactHits(few, question, 9));
    const made: Record<string, number> = { nlist: 9, m: 24, nbits: 8 };
    for (const [key, value] of Object.entries(index.params)) expect(value, key).toBe(made[key]);
  });

  it("finds all copies of a vector, lowest numbers first", () => {
    const rows = Array.from({ length: 90 }, (_, i) => [[1, 0, 0, 0], [0, 1, 0, 1], [0, 0, 1, 0]][i % 3]);
    const index = recipe.build(vectorsOf(rows), {}, 1);
    for (const rerank of [0, 90]) {
      const { hits } = index.search(vectorsOf([[1, 2, 0, 2]]).data, 30, { nprobe: 1, rerank });
      expect(hits.map((hit) => hit.id)).toEqual(Array.from({ length: 30 }, (_, i) => 3 * i + 1));
      expect(new Set(hits.map((hit) => hit.score)).size).toBe(1);
    }
  });

  it("gives the same index and results for the same seed, and another index for another", () => {
    const [first, second, other] = [7, 7, 8].map((seed) => recipe.build(stored, {}, seed));
    expect(second.anatomy()).toEqual(first.anatomy());
    expect(other.anatomy()).not.toEqual(first.anatomy());
    for (const question of rowsOf(questions)) expect(second.search(question, 10)).toEqual(first.search(question, 10));
  });

  it("keeps settings within their range, and takes the suggestion where there is none", () => {
    const suggested = recipe.build(stored, {}, 1);
    for (const spec of recipe.params) {
      const value = spec.suggest?.(300, 24) ?? spec.default;
      expect(value).toBeGreaterThanOrEqual(spec.min);
      expect(value).toBeLessThanOrEqual(spec.max);
      if (spec.when === "search") continue;
      expect(suggested.params[spec.key]).toBe(value);
      const built = (given: number) => recipe.build(stored, { [spec.key]: given }, 1).params[spec.key];
      expect(built(-5)).toBe(spec.min);
      expect(built(spec.min + 1.4)).toBe(spec.min + 1);
      expect(() => built(NaN)).toThrow(`${spec.label} must be a number, not “NaN”.`);
    }
  });

  it("lets a setting given with a search win over the one given with the build", () => {
    const usual = recipe.build(stored, {}, 1);
    const changed = recipe.build(stored, { nprobe: 2, rerank: 30 }, 1);
    for (const question of rowsOf(questions)) {
      expect(changed.search(question, 10)).toEqual(usual.search(question, 10, { nprobe: 2, rerank: 30 }));
      expect(changed.search(question, 10, { nprobe: 4, rerank: 0 })).toEqual(usual.search(question, 10, { nprobe: 4, rerank: 0 }));
      expect(changed.search(question, 10, everything)).not.toEqual(changed.search(question, 10));
    }
  });

  it("hands out copies: changing what was drawn does not change the index", () => {
    const index = recipe.build(stored, {}, 1);
    const before = rowsOf(questions).map((question) => index.search(question, 10));
    for (const part of Object.values(index.anatomy())) if (ArrayBuffer.isView(part)) new Uint8Array(part.buffer).fill(1);
    expect(rowsOf(questions).map((question) => index.search(question, 10))).toEqual(before);
  });

  it("reports the progress of a build from 0 to 1 and never goes back", () => {
    const told: number[] = [];
    recipe.build(stored, {}, 1, (done) => told.push(done));
    expect(told.length).toBeGreaterThan(5);
    expect(told).toEqual([...told].sort((a, b) => a - b));
    expect(told[0]).toBeLessThan(0.2);
    expect(told.at(-1)).toBe(1);
  });

  it("records the steps of a search only when asked to", () => {
    const index = recipe.build(stored, {}, 1);
    const [question] = rowsOf(questions);
    const { steps, ...rest } = index.search(question, 10, { explain: true });
    expect(steps).toBeDefined();
    expect(index.search(question, 10)).toEqual(rest);
    expect(index.search(question, 10)).not.toHaveProperty("steps");
  });
});
