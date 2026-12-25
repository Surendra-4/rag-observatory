import { describe, expect, it } from "vitest";
import { indexShape, indexTerm } from "@/components/charts/indexKinds";
import { barAbout, CORAL, lineAbout, looksOf, markShape } from "@/components/findings/looks";
import { FAMILIES } from "@/lib/lab/recipes";
import type { Block, Post, Sweep } from "@/lib/findings/types";
import { post as sample } from "../../setup/samplePost";

type Named = { name: string; term?: string };
const named = (names: readonly (string | Named)[]): Named[] => names.map((one) => (typeof one === "string" ? { name: one } : one));
const axis = { label: "x", unit: "share" } as const;

/** The looks of a post with these charts, which stand in it in this order. `about` names a line of some of them. */
function looks(charts: Record<string, readonly (string | Named)[]>, about: Record<string, string> = {}) {
  const sweeps = Object.entries(charts).map(([of, names]): [string, Sweep] => [of, { title: of, x: axis, y: axis, series: named(names).map((one) => ({ ...one, points: [{ x: 0, y: 0 }] })) }]);
  const blocks = sweeps.map(([of]): Block => ({ type: "sweep", of, caption: "", about: about[of] }));
  const post: Post = { ...sample, sections: [{ id: "result", title: "", blocks }], results: { ...sample.results, sweeps: Object.fromEntries(sweeps) } };
  return looksOf(post);
}
const marks = (...of: Parameters<typeof looks>) => Object.fromEntries(Object.entries(looks(...of)).map(([chart, { lines }]) => [chart, lines.map(({ mark }) => mark)]));

describe("the mark of a line", () => {
  it("is another one for each line of a chart", () => {
    expect(new Set(marks({ a: ["one", "two", "three", "four", "five"] }).a).size).toBe(5);
  });

  it("goes with the name, from one chart of a post to the next", () => {
    const { a, b, c } = marks({ a: ["Word search", "Meaning search"], b: ["Merged", "Meaning search"], c: ["Merged", "Word search"] });
    expect(b[1]).toBe(a[1]);
    expect(c).toEqual([b[0], a[0]]);
    expect(new Set([...a, ...b]).size).toBe(3);
  });

  it("is a kind's own where the line stands for one, by its name or its usual term, for every kind there is", () => {
    expect(marks({ a: [{ name: "Graph, 16 links", term: "HNSW" }, "Exact scan", { name: "Compressed", term: "PQ" }] }).a).toEqual(["hnsw", "flat", "pq"]);
    const every = FAMILIES.flatMap(({ kinds }) => kinds);
    for (const kind of every) expect(marks({ a: [{ name: "x", term: indexTerm(kind) }, "Fewer numbers"] }).a[0]).toBe(kind);
  });

  it("is never that of a kind where the line stands for none", () => {
    const { a } = marks({ a: [{ name: "Rounded", term: "SQ" }, { name: "Rotated + compressed", term: "OPQ" }, { name: "Compressed", term: "PQ" }, { name: "Signatures", term: "LSH" }, "Fewer numbers"] });
    expect(a.slice(0, 4)).toEqual(["sq", "opq", "pq", "lsh"]);
    expect(FAMILIES.flatMap(({ kinds }) => kinds).map(indexShape)).not.toContain(markShape(a[4]));
  });

  it("is the same for a search in every post", () => {
    const { a, b } = marks({ a: ["10 from each", "20 from each", "50 from each"], b: ["Word search", "Merged"] });
    expect(b).toEqual(marks({ z: ["Word search", "Merged"] }).z);
    // The names that came first left those alone, as long as there were others.
    expect(b).not.toContain(a[0]);
  });

  it("says so where there are more lines than marks, and does not draw two alike", () => {
    expect(() => looks({ a: ["1", "2", "3", "4", "5", "6"] })).toThrow("no mark left for “6”");
  });

  it("is another one after all where two names met that had the same before", () => {
    expect(new Set(marks({ a: ["1", "2", "3", "4", "5"], b: ["6", "7"], c: ["1", "6", "2", "7"] }).c).size).toBe(4);
  });
});

describe("the ink of a line", () => {
  const strokes = (lines: readonly { color: string; dash?: string }[]) => lines.map(({ color, dash }) => `${color} ${dash}`);

  it("is the one colour for the line that the chart is about, and for no other", () => {
    const { a, b } = looks({ a: ["1", "2", "3", "4", "5"], b: ["1", "2", "3"] }, { b: "3" });
    expect(a.lines.map(({ color }) => color === CORAL)).toEqual([true, false, false, false, false]);
    expect(b.lines.map(({ color }) => color === CORAL)).toEqual([false, false, true]);
    expect([a.about, b.about]).toEqual([0, 2]);
  });

  it("tells all lines of a chart apart, also when two stand for the same kind", () => {
    const { a, b } = looks({ a: ["1", "2", "3", "4", "5"], b: ["Graph, 8 links", "Graph, 16 links", "Graph, 32 links"].map((name) => ({ name, term: "HNSW" })) });
    expect(new Set(strokes(a.lines)).size).toBe(5);
    expect(new Set(strokes(b.lines)).size).toBe(3);
  });

  it("goes with the name to every chart that is not about it", () => {
    const { a, b } = looks({ a: ["1", "2", "3"], b: ["3", "1", "2"] }, { a: "1", b: "1" });
    const [, two, three] = strokes(a.lines);
    expect([strokes(b.lines)[2], strokes(b.lines)[0]]).toEqual([two, three]);
  });
});

describe("what a chart is about", () => {
  it("is the line its author names, else the one this site starts with, else its own search, else the first", () => {
    const lines = [{ name: "Word search" }, { name: "Merged" }, { name: "Passages of 500", usual: true }];
    expect(lineAbout(lines, "Word search")).toBe(0);
    expect(lineAbout(lines)).toBe(2);
    expect(lineAbout(lines.slice(0, 2))).toBe(1);
    expect(lineAbout(lines.slice(0, 1))).toBe(0);
  });

  it("is a bar only where one is named, or stands for this site's own search", () => {
    const bars = ["Word search", "Merged"].map((name) => ({ name, value: 1 }));
    expect(barAbout({ bars })).toBe(1);
    expect(barAbout({ bars }, "Word search")).toBe(0);
    expect(barAbout({ bars: bars.slice(0, 1) })).toBe(-1);
  });
});
