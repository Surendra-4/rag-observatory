import { describe, expect, it, vi } from "vitest";
import type { Settings, Sorted } from "@/lib/lab/parts";
import { imi } from "@/lib/lab/parts/imi";
import { ivfhnsw } from "@/lib/lab/parts/ivfhnsw";
import type { Hit, Vectors } from "@/lib/lab/types";
import { TopK, dot } from "@/lib/lab/vectors";
import { collection, exactHits, rowsOf, vectorsOf } from "./collection";

// Every test here computes without a pause, so a time limit could only fail one that is right but slow, on a busy machine.
vi.setConfig({ testTimeout: 0 });

const { stored, questions } = collection(1500, 32, 20, 1);
const EVERY = { nprobe: 1e6, quantizer_efSearch: 1e6 };

/** What the engine does with the cells it is handed: compares the question with every vector in them. */
function search(sorted: Sorted, { data, dim, count }: Vectors, question: Float32Array, k: number, settings: Settings): { hits: Hit[]; scanned: number } {
  const top = new TopK(Math.min(k, count));
  let scanned = 0;
  for (const cell of sorted.nearest(question, settings, { compared: 0 })) {
    for (const id of sorted.members(cell)) top.offer(id, dot(question, 0, data, id * dim, dim));
    scanned += sorted.members(cell).length;
  }
  return { hits: top.sorted(), scanned };
}

/** The share of the true nearest 10 that is found, and the share of the vectors it takes. */
function measure(sorted: Sorted, settings: Settings): { found: number; scanned: number } {
  let found = 0;
  let scanned = 0;
  for (const question of rowsOf(questions)) {
    const nearest = new Set(exactHits(stored, question, 10).map((hit) => hit.id));
    const result = search(sorted, stored, question, 10, settings);
    found += result.hits.filter((hit) => nearest.has(hit.id)).length / 10 / questions.count;
    scanned += result.scanned / stored.count / questions.count;
  }
  return { found, scanned };
}

// What holds for every way of sorting the vectors into cells.
describe.each([ivfhnsw, imi])("$name", (maker) => {
  const sorted = maker.train(stored, {}, 1);

  it("puts every vector into one cell, and says into which", () => {
    const met = new Int32Array(stored.count);
    for (let cell = 0; cell < sorted.cells; cell++) {
      for (const id of sorted.members(cell)) {
        met[id]++;
        expect(sorted.cellOf[id]).toBe(cell);
      }
    }
    expect(met.every((times) => times === 1)).toBe(true);
  });

  it("gives exactly the results of the exact scan when every cell is searched", () => {
    for (const question of rowsOf(questions)) {
      expect(search(sorted, stored, question, 10, EVERY)).toEqual({ hits: exactHits(stored, question, 10), scanned: stored.count });
    }
  });

  it("finds more of the true neighbours the more cells it searches", () => {
    const shares = [1, 3, 9, 27].map((nprobe) => measure(sorted, { ...EVERY, nprobe }).found);
    for (let i = 1; i < shares.length; i++) expect(shares[i]).toBeGreaterThan(shares[i - 1] + 0.05);
  });

  it("as suggested, finds more than nine in ten of them and leaves most vectors alone", () => {
    const { found, scanned } = measure(sorted, {});
    expect(found).toBeGreaterThan(0.9);
    expect(scanned).toBeLessThan(0.25);
  });

  it("hands out as many cells as it was asked for, no two the same, and only adds to the work there was", () => {
    for (const question of rowsOf(questions)) {
      const [work, other] = [{ compared: 0 }, { compared: 5 }];
      const cells = sorted.nearest(question, { nprobe: 7 }, work);
      expect(new Set(cells).size).toBe(7);
      expect(sorted.nearest(question, { nprobe: 7 }, other)).toEqual(cells);
      expect(work.compared).toBeGreaterThan(0);
      expect(other.compared).toBe(work.compared + 5);
    }
  });

  it("works for no vector, for one, for many that are the same, and with more cells than vectors", () => {
    const sort = (vectors: Vectors) => maker.train(vectors, { nlist: 300, imi_bits: 8 }, 1);
    const none = sort({ data: new Float32Array(0), dim: 4, count: 0 });
    expect(none.cells).toBe(0);
    expect(none.nearest(new Float32Array(4).fill(0.5), {}, { compared: 0 })).toEqual([]);

    const one = vectorsOf([[3, 1, 0, 2, 5]]);
    expect(search(sort(one), one, one.data, 3, {}).hits).toEqual(exactHits(one, one.data, 3));

    const same = vectorsOf(Array.from({ length: 200 }, () => [1, 2, 3, 4]));
    expect(sort(same).cells).toBe(1);
    expect(search(sort(same), same, same.data.slice(0, 4), 200, {}).hits).toHaveLength(200);

    const few = { ...stored, data: stored.data.slice(0, 9 * stored.dim), count: 9 };
    const part = sort(few);
    for (const question of rowsOf(questions)) {
      expect(search(part, few, question, 9, EVERY).hits).toEqual(exactHits(few, question, 9));
      // Every vector is alone in its cell and is the centre of it, so the nearest cell holds the nearest vector.
      expect(search(part, few, question, 9, { nprobe: 1 }).hits).toEqual(exactHits(few, question, 1));
    }
  });

  it("gives the same cells for the same seed, and others for another", () => {
    const again = maker.train(stored, {}, 1);
    expect(again.cellOf).toEqual(sorted.cellOf);
    for (const question of rowsOf(questions)) expect(again.nearest(question, {}, { compared: 0 })).toEqual(sorted.nearest(question, {}, { compared: 0 }));
    expect(maker.train(stored, {}, 2).cellOf).not.toEqual(sorted.cellOf);
  });

  it("searches with the settings it was trained with, unless a search brings its own", () => {
    const narrow = maker.train(stored, { nprobe: 3 }, 1);
    for (const question of rowsOf(questions)) {
      expect(narrow.nearest(question, {}, { compared: 0 })).toEqual(sorted.nearest(question, { nprobe: 3 }, { compared: 0 }));
      expect(narrow.nearest(question, { nprobe: 5 }, { compared: 0 })).toEqual(sorted.nearest(question, { nprobe: 5 }, { compared: 0 }));
    }
  });

  it("suggests settings within their range for any number of vectors", () => {
    for (const spec of maker.params) {
      for (const count of [0, 1, 2, 50, 300, 3000, 20_000, 100_000, 1e10]) {
        const value = spec.suggest?.(count, 384) ?? spec.default;
        expect(Number.isInteger(value) && value >= spec.min && value <= spec.max, `${spec.key} for ${count}: ${value}`).toBe(true);
      }
    }
  });

  it("leaves the vectors as they are, and needs them no more once it is trained", () => {
    const own = { ...stored, data: stored.data.slice() };
    const part = maker.train(own, {}, 1);
    expect(own.data).toEqual(stored.data);
    own.data.fill(0);
    for (const question of rowsOf(questions)) expect(part.nearest(question, {}, { compared: 0 })).toEqual(sorted.nearest(question, {}, { compared: 0 }));
  });

  it("reports its progress from 0 to 1 and never goes back", () => {
    const told: number[] = [];
    maker.train(stored, {}, 1, (done) => told.push(done));
    expect(told.length).toBeGreaterThan(5);
    expect(told).toEqual([...told].sort((a, b) => a - b));
    expect(told[0]).toBeLessThan(0.2);
    expect(told.at(-1)).toBe(1);
  });
});
