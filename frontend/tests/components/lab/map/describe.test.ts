import { describe as group, expect, it } from "vitest";
import { describe, type Shown, type Summary } from "@/components/lab/map/describe";
import type { Mark } from "@/components/lab/map/marks";

const plain: Shown = { count: 218, drawn: 218, files: 4, picked: [], question: "your question", nearest: null, marks: [], checked: false };
const mark = (kind: Mark["kind"], place: number): Mark => ({ id: place, kind, place });
const three = [mark("found", 1), mark("found", 2), mark("found", 3)];
const oneMissed = [mark("found", 1), mark("instead", 2), mark("found", 3), mark("missed", 2)];

const cells: Summary = { kind: "cells", cells: 16, filled: 16, centred: true, keep: null, opened: 2, compared: 31 };
const leaves: Summary = { kind: "leaves", leaves: 26, tree: 0, trees: 8, opened: 6, elsewhere: 31, compared: 190 };
const graph: Summary = { kind: "graph", layers: 3, keep: null, start: "Handbook, passage 4", compared: 43 };

group("the map in one sentence", () => {
  it("says how much is there and where the question landed", () => {
    expect(describe({ ...plain, nearest: "Handbook, passage 12", marks: three })).toBe("218 passages from 4 files; your question sits nearest to Handbook, passage 12.");
  });

  it("calls the question what it is told to, in every sentence that names it", () => {
    const example = { ...plain, question: "the example question", nearest: "Handbook, passage 12" };
    expect(describe(example)).toBe("218 passages from 4 files; the example question sits nearest to Handbook, passage 12.");
    expect(describe({ ...example, index: cells })).toMatch(/compared the example question with 31 passages\.$/);
    expect(describe({ ...example, index: leaves })).toMatch(/compared the example question with 190 passages\.$/);
    expect(describe({ ...example, index: graph })).toMatch(/compared the example question with 43 of them\.$/);
  });

  it("explains nearness while there is no question, and says nothing of it for a single passage", () => {
    expect(describe(plain)).toBe("218 passages from 4 files; dots close together usually say similar things.");
    expect(describe({ ...plain, count: 1, drawn: 1, files: 1 })).toBe("1 passage from 1 file.");
  });

  it("names the files that a filter leaves standing out, and speaks of no colour, since they have none", () => {
    expect(describe({ ...plain, picked: ["Handbook.pdf", "Notes.txt"] })).toMatch(/; only those of Handbook\.pdf and Notes\.txt stand out\.$/);
    expect(describe({ ...plain, picked: ["a", "b", "c", "d"] })).toMatch(/; only those of a, b and 2 more stand out\.$/);
  });

  it("says when only a sample is drawn, of how many", () => {
    expect(describe({ ...plain, count: 100_000, drawn: 6003, files: 0 })).toMatch(/^A sample of 6,003 from 100,000 made-up vectors; /);
  });

  it("says what an index with cells did in a search", () => {
    expect(describe({ ...plain, marks: three, checked: true, index: cells }))
      .toBe("218 passages from 4 files, sorted into 16 cells; the search opened 2 of them, compared your question with 31 passages and found all of the 3 nearest.");
    expect(describe({ ...plain, marks: oneMissed, checked: true, index: cells })).toMatch(/with 31 passages and missed 1 of the 3 nearest\.$/);
    expect(describe({ ...plain, index: { ...cells, opened: 1, compared: 1 } })).toMatch(/the search opened 1 of them and compared your question with 1 passage\.$/);
  });

  it("says how many of its cells hold anything where most do not", () => {
    expect(describe({ ...plain, index: { ...cells, cells: 4096, filled: 387, opened: 110 } })).toMatch(/, sorted into 387 of 4,096 cells; the search opened 110 of them and /);
  });

  it("says what an index of trees did in a search, seen from one of them", () => {
    expect(describe({ ...plain, marks: three, checked: true, index: leaves }))
      .toBe("218 passages from 4 files, sorted into 26 leaves by tree 1 of 8; the search opened 6 of them and 31 in the other trees, compared your question with 190 passages and found all of the 3 nearest.");
    expect(describe({ ...plain, marks: three, checked: true, index: { ...leaves, tree: 7, opened: 0 } })).toMatch(/by tree 8 of 8; the search opened none of them and 31 in the other trees, compared/);
    expect(describe({ ...plain, marks: three, checked: true, index: { ...leaves, trees: 2 } })).toMatch(/opened 6 of them and 31 in the other tree, compared/);
    expect(describe({ ...plain, index: { ...leaves, trees: 1, elsewhere: 0 } })).toMatch(/sorted into 26 leaves by one tree; the search opened 6 of them and compared/);
  });

  it("says what the lines are while there is no search", () => {
    const none = { opened: null, compared: 0 };
    expect(describe({ ...plain, index: { ...cells, ...none } })).toMatch(/sorted into 16 cells; each line ties a dot to the center of its cell\.$/);
    expect(describe({ ...plain, index: { ...cells, ...none, centred: false } })).toMatch(/; each line ties a dot to the middle of its cell\.$/);
    expect(describe({ ...plain, index: { ...leaves, ...none, elsewhere: 0 } })).toMatch(/sorted into 26 leaves by tree 1 of 8; each line ties a dot to the middle of its leaf\.$/);
  });

  it("says what an index with a graph did in a search", () => {
    expect(describe({ ...plain, marks: oneMissed, checked: true, index: graph }))
      .toBe("218 passages from 4 files, linked into a graph of 3 layers; the search started at Handbook, passage 4, compared your question with 43 of them and missed 1 of the 3 nearest.");
    expect(describe({ ...plain, index: { ...graph, start: null } })).toMatch(/graph of 3 layers; the larger a dot, the more layers it is on\.$/);
  });

  it("says what the question was compared with where an index keeps less than the passages, in the words of that index", () => {
    const said = (index: Summary) => /compared your question with (.+)\.$/.exec(describe({ ...plain, index }))?.[1];
    expect([cells, graph].map((index) => said({ ...index, keep: "pq" }))).toEqual(["31 compressed passages", "43 compressed passages"]);
    expect([cells, graph].map((index) => said({ ...index, keep: "sq" }))).toEqual(["31 rounded passages", "43 rounded passages"]);
    expect([cells, graph].map((index) => said({ ...index, keep: "lsh" }))).toEqual(["the signatures of 31 passages", "the signatures of 43 passages"]);
  });

  it("never claims that nothing was missed without the exact scan to know it from", () => {
    for (const index of [cells, leaves, graph]) expect(describe({ ...plain, marks: three, checked: false, index })).not.toMatch(/nearest/);
  });

  it("speaks of vectors, not passages, when they are made up", () => {
    const text = describe({ ...plain, files: 0, question: "the question", marks: three, checked: true, index: { ...cells, cells: 256, filled: 256, opened: 8, compared: 3120 } });
    expect(text).toBe("218 made-up vectors, sorted into 256 cells; the search opened 8 of them, compared the question with 3,120 vectors and found all of the 3 nearest.");
  });
});
