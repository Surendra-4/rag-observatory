import { describe, expect, it } from "vitest";
import { cellsOf } from "@/components/lab/map/cells";
import { walkOf } from "@/components/lab/map/graph";
import type { CellsInside, Graph } from "@/components/lab/map/inside";
import { leafSearch } from "@/components/lab/map/leaves";
import { readCells, readGraph, readTree } from "@/components/lab/map/reading";
import type { SearchStep } from "@/lib/lab/types";

/** Eight passages in a row. */
const points = Float32Array.from({ length: 16 }, (_, i) => (i % 2 ? 0 : i / 2));

describe("cells", () => {
  const cellOf = Int32Array.from([0, 0, 0, 1, 1, 2, 2, 1999]);
  const inside: CellsInside = { kind: "cells", cellOf, nlist: 2000, centred: true, scanned: true, keep: null };
  const cells = cellsOf(points, cellOf, 2000);
  const read = (opened: number[] | null, more: Partial<CellsInside> = {}) => readCells("passages", { ...inside, ...more }, cells, opened);

  it("are counted as the search opens them, after it compared their centers", () => {
    const { length, progress } = read([1, 0]);
    expect([0, 1, 2].map(progress)).toEqual([
      "2,000 cell centers compared, to choose the nearest",
      "1 of 2 cells opened: 2 of 8 passages compared",
      "2 of 2 cells opened: 5 of 8 passages compared",
    ]);
    expect(length).toBe(2);
  });

  it("are not said to have been compared, every one, by a search that finds the nearest another way", () => {
    expect(read([1, 0], { scanned: false }).progress(0)).toBe("0 of 2 cells opened: 0 of 8 passages compared");
  });

  it("say of a passage where it is, and when that cell was opened", () => {
    const { facts } = read([1, 0]);
    expect(facts(3)).toEqual(["In cell 2 with 1 other, opened 1st"]);
    expect(facts(0)).toEqual(["In cell 1 with 2 others, opened 2nd"]);
    expect(facts(5)).toEqual(["In cell 3 with 1 other, not opened"]);
    expect(facts(7)).toEqual(["Alone in cell 2,000, not opened"]);
    expect(read(null).facts(7)).toEqual(["Alone in cell 2,000"]);
  });

  it("have a key for the signs that are on the map, and no others", () => {
    const words = (opened: number[] | null, more = {}) => read(opened, more).key.map((item) => item.words);
    expect(words(null)).toEqual(["Center of a cell"]);
    expect(words([1])).toEqual(["Center of a cell it opened", "Cell left closed"]);
    expect(words([0, 1, 2, 1999])).toEqual(["Center of a cell it opened"]);
    expect(words(null, { centred: false })).toEqual(["Middle of a cell"]);
    // Of hundreds of cells, only those that were opened are marked.
    const many = Int32Array.from({ length: 1000 }, (_, i) => i >> 1);
    const crowded = cellsOf(new Float32Array(2000), many, 500);
    const wordsOf = (opened: number[] | null) => readCells("passages", { ...inside, cellOf: many, nlist: 500 }, crowded, opened).key.map((item) => item.words);
    expect([wordsOf(null), wordsOf([3])]).toEqual([[], ["Center of a cell it opened"]]);
  });

  it("take their time one by one, but hundreds of them no more than eight seconds together", () => {
    const wait = (howMany: number) => read(Array.from({ length: howMany }, (_, i) => i)).pace(0) * howMany;
    expect(wait(3)).toBe(2100);
    expect(wait(633)).toBeCloseTo(8000);
  });
});

describe("the leaves of a tree", () => {
  const steps: SearchStep[] = [
    { type: "leaf", tree: 0, leaf: 1, crossed: 0, planes: 2, members: [3, 4] },
    { type: "leaf", tree: 1, leaf: 0, crossed: 0, planes: 1, members: [0, 3, 4] },
    { type: "leaf", tree: 0, leaf: 2, crossed: 0.1, planes: 1, members: [5, 6, 7] },
  ];
  const leaves = cellsOf(points, Int32Array.from([0, 0, 0, 1, 1, 2, 2, 2]), 3);
  const read = (tree: number, of: SearchStep[] | undefined = steps) => readTree("passages", 4, tree, leaves, leafSearch(of, tree));

  it("are counted as the search opens them in this tree", () => {
    const { length, progress } = read(0);
    expect([0, 1, 2].map(progress)).toEqual([
      "0 of 2 leaves opened in this tree: 0 of 8 passages", "1 of 2 leaves opened in this tree: 2 of 8 passages", "2 of 2 leaves opened in this tree: 5 of 8 passages",
    ]);
    expect(length).toBe(2);
    expect(read(1).progress(1)).toBe("1 of 1 leaf opened in this tree: 3 of 8 passages");
    expect(read(3).length).toBe(0);
  });

  it("say of a passage in a leaf that stayed closed whether another tree led to it", () => {
    const { facts } = read(0);
    expect(facts(3)).toEqual(["In leaf 2 with 1 other, opened 1st"]);
    expect(facts(0)).toEqual(["In leaf 1 with 2 others, not opened", "Compared in tree 2"]);
    expect(facts(1)).toEqual(["In leaf 1 with 2 others, not opened", "Not compared in this search"]);
    expect(readTree("passages", 4, 0, leaves, null).facts(1)).toEqual(["In leaf 1 with 2 others"]);
  });

  it("have their own words in the key", () => {
    expect(read(0).key.map((item) => item.words)).toEqual(["Middle of a leaf it opened", "Leaf left closed"]);
    expect(read(3).key.map((item) => item.words)).toEqual(["Leaf left closed"]);
    expect(readTree("passages", 4, 0, leaves, null).key.map((item) => item.words)).toEqual(["Middle of a leaf"]);
  });
});

describe("a graph", () => {
  const chain: Graph = {
    M: 1, levels: 2, entry: 0, levelOf: Uint8Array.from([1, 0, 0, 1, 0, 0, 0, 0]),
    links0: Int32Array.from([1, -1, 0, 2, 1, 3, 2, 4, 3, 5, 4, 6, 5, 7, 6, -1]), upper: [Int32Array.from([0, 3, 3, 0])],
  };
  const walk = walkOf(chain, [{ type: "layer", level: 1, entered: 0, left: 3, visited: [0, 3] }, { type: "layer", level: 0, entered: 3, left: 4, visited: [2, 4, 5] }]);
  const read = (of = walk) => readGraph("passages", { kind: "graph", graph: chain, keep: null }, of, (id) => `passage ${id + 1}`);

  it("is followed layer by layer, one passage after the other", () => {
    const { length, progress } = read();
    expect(length).toBe(5);
    expect([0, 2, 4, 5].map(progress)).toEqual([
      "Layer 1: 0 of 8 passages compared", "Bottom layer: 2 of 8 passages compared", "Bottom layer: 4 of 8 passages compared", "Done: 5 of 8 passages compared",
    ]);
  });

  it("says of a passage how it is linked, and when the search came by", () => {
    expect(read().facts(3)).toEqual(["2 links, on 2 layers", "Compared 2nd"]);
    expect(read().facts(7)).toEqual(["1 link, on the bottom layer only", "Not compared in this search"]);
    expect(read(null).facts(7)).toEqual(["1 link, on the bottom layer only"]);
  });

  it("spends about as long on each layer, and no less than a moment on a passage", () => {
    expect(read().pace(0)).toBe(340);
    const long = walkOf(chain, [{ type: "layer", level: 0, entered: 0, left: 1, visited: Array.from({ length: 1000 }, (_, i) => i % 8) }]);
    expect(read(long).pace(0)).toBe(12);
  });
});
