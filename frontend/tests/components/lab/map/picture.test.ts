import { describe, expect, it } from "vitest";
import { cellsOf } from "@/components/lab/map/cells";
import { linksOf, walkOf } from "@/components/lab/map/graph";
import type { Picture } from "@/components/lab/map/paint";
import { cellsPicture, filesPicture, graphPicture } from "@/components/lab/map/picture";
import { LOOKS, looksFor, SHAPES, TONES, type Look } from "@/components/lab/map/tints";
import type { Palette } from "@/components/lab/map/usePalette";
import type { Anatomy, SearchStep } from "@/lib/lab/types";

const palette: Palette = {
  tones: TONES.map((_, i) => `ink ${i}`),
  page: "page", sunken: "sunken", strong: "strong", index: "index",
};
/** Six dots in a row, one apart: dot 4 lies at (4, 0). */
const points = Float32Array.from({ length: 12 }, (_, i) => (i % 2 ? 0 : i / 2));
const ground = { points, ids: Int32Array.from([5, 4, 3, 2, 1, 0]), palette };
const ALL = [0, 1, 2, 3, 4, 5];

const lookOf = ({ ids, styleOf, styles }: Picture, id: number) => styles[styleOf[ids.indexOf(id)]];
/** The lines of a picture as [from, to] along the row, those drawn first first. */
const lines = ({ strokes }: Picture) => strokes.flatMap(({ ends, ...pen }) => Array.from({ length: ends.length / 4 }, (_, i) => ({ from: ends[4 * i], to: ends[4 * i + 2], ...pen })));

describe("the map by file", () => {
  const groupOf = Uint16Array.from([0, 0, 1, 1, 2, 2]);
  const looks: Look[] = [{ shape: 3, tone: 0, fill: "full" }, { shape: 5, tone: 2, fill: "full" }, { shape: 3, tone: 1, fill: "none" }];

  it("draws each dot the way its file is told apart, in the order the dots came in", () => {
    const picture = filesPicture(ground, groupOf, looks, new Set());
    expect(lookOf(picture, 1)).toEqual({ fill: "ink 0", line: "ink 0", alpha: 1, size: 1, hollow: false, shape: SHAPES[3] });
    expect(lookOf(picture, 3)).toEqual({ fill: "ink 2", line: "ink 2", alpha: 1, size: 1, hollow: false, shape: SHAPES[5] });
    expect(lookOf(picture, 5)).toEqual({ fill: "page", line: "ink 1", alpha: 1, size: 1, hollow: true, shape: SHAPES[3] });
    expect([...picture.ids]).toEqual([5, 4, 3, 2, 1, 0]);
  });

  it("draws a file as the legend has it however many there are", () => {
    const howMany = 300;
    const [ids, all] = [Int32Array.from({ length: howMany }, (_, i) => i), looksFor(Array(howMany).fill(null))];
    const picture = filesPicture({ points: new Float32Array(2 * howMany), ids, palette }, Uint16Array.from(ids), all, new Set());
    for (const file of [0, 7, 8, 15, 16, LOOKS - 1, LOOKS, 299]) {
      const { shape, tone, fill } = all[file];
      expect(lookOf(picture, file)).toMatchObject({ shape: SHAPES[shape], line: `ink ${tone}`, hollow: fill === "none" });
    }
  });

  it("lets the other dots step back where a search found some", () => {
    const [none, some] = [false, true].map((found) => filesPicture(ground, groupOf, looks, new Set(), found).strength!);
    expect(some).toBeLessThan(none);
  });

  it("fades what a filter left out and draws it under the rest, but keeps it in sight", () => {
    const picture = filesPicture(ground, groupOf, looks, new Set([1]));
    expect([...picture.ids]).toEqual([5, 4, 1, 0, 3, 2]);
    expect(lookOf(picture, 2)).toMatchObject({ fill: "ink 2", alpha: 1 });
    for (const id of [0, 1, 4, 5]) {
      expect(lookOf(picture, id)).toMatchObject({ fill: "sunken", line: "strong" });
      expect(lookOf(picture, id).alpha).toBeGreaterThan(0.2);
      expect(lookOf(picture, id).alpha).toBeLessThan(0.5);
    }
  });

  it("gives made-up vectors, which belong to no file, no file's shape or tone", () => {
    const picture = filesPicture(ground, null, [], new Set());
    for (const id of ALL) expect(lookOf(picture, id)).toEqual({ fill: "strong", line: "strong", alpha: 1, size: 0.85 });
  });
});

describe("the map by cell", () => {
  const cellOf = Int32Array.from([0, 0, 1, 1, 3, 3]); // the third cell is empty
  const cells = cellsOf(points, cellOf, 4);
  const lineTo = (picture: Picture, id: number) => lines(picture).find(({ to }) => to === id)!;
  /** Where the centers are that are drawn as closed, and as open. */
  const centers = (picture: Picture) => picture.centres.map(({ at }) => at.filter((_, i) => i % 2 === 0));

  it("ties every dot to the center of its cell, all in the tone of the cell, and marks no empty one", () => {
    const picture = cellsPicture(ground, cells, null);
    expect(ALL.map((id) => lineTo(picture, id).from)).toEqual([0.5, 0.5, 2.5, 2.5, 4.5, 4.5]);
    expect(ALL.map((id) => lineTo(picture, id).colour)).toEqual(ALL.map((id) => lookOf(picture, id).line));
    expect(new Set(ALL.map((id) => lookOf(picture, id).line)).size).toBe(3);
    expect(centers(picture)).toEqual([[], [0.5, 2.5, 4.5]]);
    for (const id of ALL) expect(lookOf(picture, id).alpha).toBe(1);
  });

  it("has the cells a search opened in solid ink, on top, and the ones it left closed as grey rings", () => {
    const picture = cellsPicture(ground, cells, [1]);
    expect([2, 3].map((id) => lookOf(picture, id))).toEqual([2, 3].map(() => expect.objectContaining({ fill: "ink 0", hollow: false })));
    expect(centers(picture)).toEqual([[0.5, 4.5], [2.5]]);
    expect(picture.centres.map(({ fill }) => fill)).toEqual(["page", "index"]);
    expect([...picture.ids].slice(-2)).toEqual([3, 2]);
    expect(ALL.map((id) => lookOf(picture, id).line === "strong")).toEqual([true, true, false, false, true, true]);
    expect(lookOf(picture, 0)).toMatchObject({ hollow: true, alpha: 1 }); // faded, they were lost on the dark ground
    expect(lines(picture).slice(-2).map(({ to }) => to)).toEqual([3, 2]);
    expect(lineTo(picture, 2).alpha).toBeGreaterThan(4 * lineTo(picture, 0).alpha);
  });

  it("has every cell closed before the first step of a search, unlike without one", () => {
    expect(centers(cellsPicture(ground, cells, []))).toEqual([[0.5, 2.5, 4.5], []]);
  });

  it("covers no dot that is alone with a center: not in a cell of one passage, nor where one of its passages is drawn", () => {
    const some = cellsOf(points, Int32Array.from([0, 0, 0, 1, 2, 2]), 3);
    expect(centers(cellsPicture(ground, some, null))).toEqual([[], [1, 4.5]]);
    expect(centers(cellsPicture({ ...ground, ids: Int32Array.from([4, 2, 1, 0]) }, some, null))).toEqual([[], [1]]);
  });

  it("marks only the cells a search opened where there are hundreds: so many centers would hide the dots", () => {
    const pairs = (howMany: number, opened: number[] | null) => {
      const ids = Int32Array.from({ length: 2 * howMany }, (_, i) => i);
      const row = Float32Array.from({ length: 4 * howMany }, (_, i) => i);
      return cellsPicture({ points: row, ids, palette }, cellsOf(row, ids.map((id) => id >> 1), 4096), opened).centres.map(({ at }) => at.length / 2);
    };
    expect([pairs(100, null), pairs(100, [3, 7])]).toEqual([[0, 100], [98, 2]]);
    expect([pairs(500, null), pairs(500, [3, 7])]).toEqual([[0, 0], [0, 2]]);
  });
});

describe("the map as a graph", () => {
  /** A chain of six, with the first and the fourth on the upper layer too. */
  const graph: Extract<Anatomy, { kind: "hnsw" }> = {
    kind: "hnsw", M: 1, levels: 2, entry: 0, levelOf: Uint8Array.from([1, 0, 0, 1, 0, 0]),
    links0: Int32Array.from([1, -1, 0, 2, 1, 3, 2, 4, 3, 5, 4, -1]), upper: [Int32Array.from([0, 3, 3, 0])],
  };
  const links = linksOf(graph, 0, points, ground.ids);
  const steps: SearchStep[] = [{ type: "layer", level: 1, entered: 0, left: 3, visited: [0, 3] }, { type: "layer", level: 0, entered: 3, left: 4, visited: [2, 4, 5] }];
  const walk = walkOf(graph, steps);

  it("draws a dot larger the higher the layer it is on, over the links", () => {
    const picture = graphPicture(ground, graph, links, null, 0, 0);
    expect(lookOf(picture, 0).line).toBe("index");
    expect(lookOf(picture, 1).line).toBe("strong");
    expect(picture.links).toMatchObject({ pairs: links.pairs, ends: links.ends, colour: "index" });
    expect(lines(picture)).toEqual([]);
    const higher = graphPicture(ground, { ...graph, levelOf: Uint8Array.from([0, 1, 2, 0, 0, 0]) }, links, null, 0, 0);
    const [bottom, first, second] = ALL.map((id) => lookOf(higher, id).size);
    expect(first).toBeGreaterThan(bottom);
    expect(second).toBeGreaterThan(first);
  });

  it("fills the dots a search has compared so far, on top, and joins each to the one it came from", () => {
    const after = (steps: number) => graphPicture(ground, graph, links, walk, steps, 0);
    const filled = (picture: Picture) => ALL.filter((id) => lookOf(picture, id).fill === "index");
    const joined = (picture: Picture) => lines(picture).map(({ from, to }) => [from, to]);
    expect([filled(after(0)), joined(after(0))]).toEqual([[], []]);
    expect([filled(after(1)), joined(after(1))]).toEqual([[0], []]); // where it starts, it came from nowhere
    expect([filled(after(4)), joined(after(4))]).toEqual([[0, 2, 3, 4], [[0, 3], [3, 2], [3, 4]]]);
    expect([...after(4).ids].slice(-4).sort()).toEqual([0, 2, 3, 4]);
    expect(after(4).links!.alpha).toBeLessThan(graphPicture(ground, graph, links, null, 0, 0).links!.alpha);
  });

  it("fades the dots that are not on the layer the search is on, until it comes down", () => {
    const faded = (layer: number) => ALL.filter((id) => lookOf(graphPicture(ground, graph, links, walk, 1, layer), id).alpha < 0.5);
    expect(faded(1)).toEqual([1, 2, 4, 5]);
    expect(faded(0)).toEqual([]);
  });

  it("draws a dot on a very high layer like one on the fourth", () => {
    const high = { ...graph, levelOf: Uint8Array.from([9, 4, 3, 0, 0, 0]) };
    const picture = graphPicture(ground, high, links, null, 0, 0);
    expect(lookOf(picture, 0)).toEqual(lookOf(picture, 1));
    expect(lookOf(picture, 1).size).toBeGreaterThan(lookOf(picture, 2).size);
  });
});
