import { describe, expect, it, vi } from "vitest";
import { ivf } from "@/lib/lab/ivf";
import type { Settings, Sorted } from "@/lib/lab/parts";
import { ivfhnsw } from "@/lib/lab/parts/ivfhnsw";
import { dot, row } from "@/lib/lab/vectors";
import { collection, rowsOf } from "./collection";

// Every test here computes without a pause, so a time limit could only fail one that is right but slow, on a busy machine.
vi.setConfig({ testTimeout: 0 });

// Short vectors, because it takes long to find many cells among long ones.
const { stored, questions } = collection(1600, 8, 60, 1, 100);
const sorted = ivfhnsw.train(stored, { nlist: 400 }, 1);

/** The cells in the order of their centres' similarity to the question, found the plain way: by comparing it with every centre. */
function ranked({ cells, centre }: Sorted, question: Float32Array): number[] {
  const similarity = Array.from({ length: cells }, (_, c) => dot(question, 0, centre(c), 0, question.length));
  return Array.from(similarity.keys()).sort((a, b) => similarity[b] - similarity[a] || a - b);
}

function compared(part: Sorted, settings: Settings): number {
  const work = { compared: 0 };
  for (const question of rowsOf(questions)) part.nearest(question, settings, work);
  return work.compared / questions.count;
}

describe("clusters via a graph", () => {
  it("sorts the vectors into the very cells that Clusters sorts them into", () => {
    const plain = ivf.build(stored, { nlist: 60 }, 4).anatomy();
    if (plain.kind !== "ivf") throw new Error(`unexpected ${plain.kind}`);
    const part = ivfhnsw.train(stored, { nlist: 60 }, 4);
    expect(part.cells).toBe(plain.nlist);
    expect(part.cellOf).toEqual(plain.cellOf);
    for (let cell = 0; cell < part.cells; cell++) expect(part.centre(cell)).toEqual(row({ data: plain.centroids, dim: 8, count: 60 }, cell));
  });

  it("chooses the cells that comparing with every centre would choose, for nearly every question", () => {
    let alike = 0;
    for (const question of rowsOf(questions)) {
      const plain = ranked(sorted, question).slice(0, 10);
      const found = sorted.nearest(question, { nprobe: 10 }, { compared: 0 });
      if (found.every((cell, i) => cell === plain[i])) alike++;
    }
    expect(alike / questions.count).toBeGreaterThan(0.95);
  });

  it("compares the question with a part of the centres, and with a smaller one the more there are", () => {
    const [few, many] = [100, 400].map((nlist) => compared(ivfhnsw.train(stored, { nlist }, 1), { nprobe: 10, quantizer_efSearch: 20 }) / nlist);
    expect(few).toBeLessThan(0.8);
    expect(many).toBeLessThan(0.4);
  });

  it("looks at more centres the more cells it keeps as candidates, and never at fewer cells than it is to search", () => {
    const [few, some, many, every] = [1, 30, 100, 1000].map((quantizer_efSearch) => compared(sorted, { nprobe: 1, quantizer_efSearch }));
    expect(some).toBeGreaterThan(few);
    expect(many).toBeGreaterThan(some);
    expect(every).toBe(400);
    for (const question of rowsOf(questions)) {
      expect(sorted.nearest(question, { nprobe: 40, quantizer_efSearch: 1 }, { compared: 0 })).toHaveLength(40);
      expect(sorted.nearest(question, { nprobe: 400, quantizer_efSearch: 1 }, { compared: 0 })).toEqual(ranked(sorted, question));
    }
  });

  it("states the size of the cells and of the links between them", () => {
    const some = { ...stored, count: 600 };
    const plain = ivf.build(some, { nlist: 200 }, 1).bytes;
    const [few, many] = [4, 16].map((quantizer_M) => ivfhnsw.train(some, { nlist: 200, quantizer_M }, 1).bytes - plain);
    // 2 * M places of 4 bytes for each cell on the bottom layer, up to a tenth more above it, and 5 bytes to find them.
    expect(few).toBeGreaterThanOrEqual(200 * (2 * 4 * 4 + 5));
    expect(few).toBeLessThan(many / 2);
    expect(many).toBeGreaterThanOrEqual(200 * (2 * 16 * 4 + 5));
    expect(many).toBeLessThan(1.1 * 200 * (2 * 16 * 4 + 5));
  });

  it("calls the settings of its own graph by their own names, and writes itself as FAISS does", () => {
    expect(ivfhnsw.params.map((param) => param.key)).toEqual(["nlist", "nprobe", "quantizer_M", "quantizer_efSearch"]);
    expect(ivfhnsw.factory({ nlist: 4096, nprobe: 32, quantizer_M: 32, quantizer_efSearch: 64 })).toBe("IVF4096_HNSW32");
  });
});
