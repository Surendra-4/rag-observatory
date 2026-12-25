import { describe, expect, it } from "vitest";
import { cellOfEach, nearestCells, sortIntoCells } from "@/lib/lab/ivf";
import type { Sorted } from "@/lib/lab/parts";
import { ivf } from "@/lib/lab/parts/ivf";
import { pq } from "@/lib/lab/parts/pq";
import { codeBytes, codeScore, compress, tablesFor } from "@/lib/lab/pq";
import { dot } from "@/lib/lab/vectors";
import { collection, rowsOf } from "./collection";

const { stored, questions } = collection(120, 16, 6, 1, 6);

describe("clusters as a part", () => {
  const cells = sortIntoCells(stored, 7, 3);
  const sorted = ivf.train(stored, { nlist: 7 }, 3);

  it("are the cells of the index of that name: who is in them, their centres and their bytes", () => {
    expect(sorted.cells).toBe(7);
    expect(sorted.cellOf).toEqual(cellOfEach(cells));
    expect(sorted.bytes).toBe(4 * (7 * 16 + 120 + 8));
    for (let cell = 0; cell < 7; cell++) {
      expect([...sorted.members(cell)]).toEqual([...stored.data.keys()].filter((id) => sorted.cellOf[id] === cell));
      expect(sorted.centre(cell)).toEqual(cells.centroids.slice(cell * 16, (cell + 1) * 16));
    }
  });

  it("give the nearest cells first, and count one comparison with each centre", () => {
    for (const question of rowsOf(questions)) {
      const work = { compared: 5 };
      expect(sorted.nearest(question, { nprobe: 3 }, work)).toEqual(nearestCells(cells, question, 3).map((cell) => cell.id));
      expect(work.compared).toBe(12);
    }
  });

  it("are written as FAISS does", () => {
    expect(ivf.factory({ nlist: 64, nprobe: 8 })).toBe("IVF64");
  });
});

describe("codes as a part", () => {
  const settings = { m: 5, nbits: 6 };
  const scores = (sorted: Sorted | null) => {
    const kept = pq.train(stored, settings, 3, sorted);
    return rowsOf(questions).map((question) => {
      const score = kept.scorer(question);
      return Array.from({ length: 120 }, (_, id) => score(id, sorted ? sorted.cellOf[id] : -1));
    });
  };

  it("are those of the index of that name", () => {
    const codes = compress(stored, { parts: 5, nbits: 6, seed: 3 });
    const kept = pq.train(stored, settings, 3, null);
    expect(kept.bytes).toBe(codeBytes(codes));
    expect(scores(null)).toEqual(rowsOf(questions).map((question) => {
      const tables = tablesFor(codes, question);
      return Array.from({ length: 120 }, (_, id) => codeScore(codes, tables, id));
    }));
    expect(pq.factory(settings)).toBe("PQ5x6");
  });

  const sorted = ivf.train(stored, { nlist: 7 }, 3);
  /** What the scores must be when the centre of a cell is taken off its vectors and counted by itself. */
  const aroundCentres = ({ cellOf, centre }: Sorted) => {
    const left = { ...stored, data: stored.data.map((number, at) => number - centre(cellOf[Math.floor(at / 16)])[at % 16]) };
    const codes = compress(left, { parts: 5, nbits: 6, seed: 3 });
    return rowsOf(questions).map((question) => {
      const tables = tablesFor(codes, question);
      return Array.from(cellOf, (cell, id) => dot(question, 0, centre(cell), 0, 16) + codeScore(codes, tables, id));
    });
  };

  it("describe, in cells, what is left of a vector after its cell's centre", () => {
    expect(scores(sorted)).toEqual(aroundCentres(sorted));
  });

  it("compare a question with the centre of a cell once for all of its vectors", () => {
    const asked: number[] = [];
    const kept = pq.train(stored, settings, 3, { ...sorted, centre: (cell) => (asked.push(cell), sorted.centre(cell)) });
    const score = kept.scorer(rowsOf(questions)[0]);
    asked.length = 0; // it was asked for them in training too
    for (const cell of [2, 0]) for (const id of sorted.members(cell)) score(id, cell);
    expect(asked).toEqual([2, 0]);
  });
});
