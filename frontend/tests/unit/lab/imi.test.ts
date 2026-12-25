import { describe, expect, it, vi } from "vitest";
import type { Sorted } from "@/lib/lab/parts";
import { imi } from "@/lib/lab/parts/imi";
import { normalizeRows, row } from "@/lib/lab/vectors";
import { collection, rowsOf } from "./collection";

// Every test here computes without a pause, so a time limit could only fail one that is right but slow, on a busy machine.
vi.setConfig({ testTimeout: 0 });

const { stored, questions } = collection(1200, 24, 15, 1);
const sorted = imi.train(stored, { imi_bits: 4 }, 1);
const ALL = { nprobe: 4096 };

/** How far apart two vectors are, squared. */
const between = (a: Float32Array, b: Float32Array) => a.reduce((sum, x, d) => sum + (x - b[d]) ** 2, 0);
const cellsWithVectors = (part: Sorted) => Array.from({ length: part.cells }, (_, cell) => cell).filter((cell) => part.members(cell).length > 0);

describe("two-part clusters", () => {
  it("makes a cell of every pair of centres, and puts each vector into the one whose centre is nearest", () => {
    expect(sorted.cells).toBe(16 * 16);
    const centres = Array.from({ length: sorted.cells }, (_, cell) => sorted.centre(cell));
    rowsOf(stored).forEach((vector, i) => {
      const nearest = Math.min(...centres.map((centre) => between(vector, centre)));
      expect(between(vector, centres[sorted.cellOf[i]])).toBeCloseTo(nearest, 6);
    });
  });

  it("goes through the cells from the nearest to the farthest, as putting them all in order by distance does", () => {
    const filled = cellsWithVectors(sorted);
    for (const question of rowsOf(questions)) {
      const distances = filled.map((cell) => between(question, sorted.centre(cell))).sort((a, b) => a - b);
      const visited = sorted.nearest(question, ALL, { compared: 0 });
      expect(new Set(visited)).toEqual(new Set(filled));
      visited.forEach((cell, i) => expect(between(question, sorted.centre(cell))).toBeCloseTo(distances[i], 6));
      expect(sorted.nearest(question, { nprobe: 9 }, { compared: 0 })).toEqual(visited.slice(0, 9));
    }
  });

  it("passes over empty cells without counting them", () => {
    const fine = imi.train(stored, { imi_bits: 6 }, 1);
    const filled = cellsWithVectors(fine);
    expect(filled.length).toBeLessThan(0.3 * fine.cells);
    for (const question of rowsOf(questions)) {
      expect(fine.nearest(question, { nprobe: 50 }, { compared: 0 }).filter((cell) => fine.members(cell).length > 0)).toHaveLength(50);
      expect(fine.nearest(question, ALL, { compared: 0 })).toHaveLength(filled.length);
    }
  });

  it("begins with a vector's own cell when that vector is the question", () => {
    rowsOf(stored).forEach((vector, i) => expect(sorted.nearest(vector, { nprobe: 1 }, { compared: 0 })).toEqual([sorted.cellOf[i]]));
  });

  it("compares the question with the centres of the two halves and no others, however many cells they make", () => {
    for (const [imi_bits, compared] of [[2, 8], [4, 32], [6, 128]]) {
      const part = imi.train(stored, { imi_bits }, 1);
      for (const settings of [{ nprobe: 1 }, ALL]) {
        const work = { compared: 0 };
        part.nearest(row(questions, 0), settings, work);
        expect(work.compared).toBe(compared);
      }
    }
  });

  it("cuts vectors of an odd length into two parts of nearly the same length", () => {
    const odd = { data: stored.data.slice(0, 200 * 7), dim: 7, count: 200 };
    normalizeRows(odd.data, 7);
    const part = imi.train(odd, { imi_bits: 3 }, 1);
    expect(part.bytes).toBe((8 * 7 + 16 + 200 + 65) * 4);
    rowsOf(odd).forEach((vector, i) => {
      const distances = Array.from({ length: part.cells }, (_, cell) => between(vector, part.centre(cell)));
      expect(distances[part.cellOf[i]]).toBeCloseTo(Math.min(...distances), 6);
    });
  });

  it("finds other centres for both halves from another seed", () => {
    const other = imi.train(stored, { imi_bits: 4 }, 2);
    for (const from of [0, 12]) {
      // Cell 17 * c is the pair of the centres c of both halves.
      const [centres, others] = [sorted, other].map((part) => Array.from({ length: 16 }, (_, c) => part.centre(17 * c).slice(from, from + 12)));
      expect(others).not.toEqual(centres);
    }
  });

  it("states the size of what it keeps: the centres and half their squared lengths, a number per vector, and where each cell starts", () => {
    expect(sorted.bytes).toBe((16 * 24 + 2 * 16 + 1200 + 257) * 4);
  });

  it("calls the bits of its halves by their own name, and writes itself as FAISS does", () => {
    expect(imi.params.map((param) => param.key)).toEqual(["imi_bits", "nprobe"]);
    expect(imi.factory({ imi_bits: 8, nprobe: 64 })).toBe("IMI2x8");
  });
});
