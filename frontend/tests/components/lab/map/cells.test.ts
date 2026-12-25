import { describe, expect, it } from "vitest";
import { cellsOf, openedCells } from "@/components/lab/map/cells";
import { TONES } from "@/components/lab/map/tints";
import { rng } from "@/lib/lab/vectors";

describe("the cells of an index on the map", () => {
  it("have their middle at the mean of their dots", () => {
    const points = Float32Array.from([0, 0, 1, 0.5, 0.5, 1, -1, -1]);
    const { centres, sizes, filled } = cellsOf(points, Int32Array.from([0, 0, 0, 2]), 3);
    expect([...sizes]).toEqual([3, 0, 1]);
    expect(filled).toBe(2);
    expect([...centres.slice(0, 2)]).toEqual([0.5, 0.5]);
    expect([...centres.slice(4)]).toEqual([-1, -1]);
    expect([...centres].some(Number.isNaN)).toBe(false); // the second cell is empty
  });

  /** One dot in every cell that holds any, and how many cells there are for each of those. */
  it.each([[60, 1], [300, 200]])("differ in tone from the cell next to them: %i cells, each the first of %i that are empty but for it", (filled, apart) => {
    const next = rng(8);
    const points = Float32Array.from({ length: filled * 2 }, () => next());
    const cellOf = Int32Array.from({ length: filled }, (_, i) => i * apart);
    const cells = cellsOf(points, cellOf, filled * apart);
    expect(cells.filled).toBe(filled);
    for (let a = 0; a < filled; a++) {
      let nearest = -1;
      let least = Infinity;
      for (let b = 0; b < filled; b++) {
        const distance = Math.hypot(points[2 * a] - points[2 * b], points[2 * a + 1] - points[2 * b + 1]);
        if (b !== a && distance < least) [nearest, least] = [b, distance];
      }
      expect(cells.tone[cellOf[a]]).not.toBe(cells.tone[cellOf[nearest]]);
    }
    const used = TONES.map((_, tone) => [...cellOf].filter((cell) => cells.tone[cell] === tone).length);
    expect(Math.min(...used)).toBeGreaterThan(filled / 6);
  });

  it("are opened in the order the search took them, unlike without a search", () => {
    expect(openedCells([{ type: "cells", probed: [4, 0, 2] }, { type: "codes", scanned: 90 }])).toEqual([4, 0, 2]);
    expect(openedCells([{ type: "codes", scanned: 90 }])).toBeNull();
    expect(openedCells(undefined)).toBeNull();
  });
});
