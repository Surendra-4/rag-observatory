import { describe, expect, it } from "vitest";
import { besides, whatItDid, type Searched } from "@/components/indexes/lab/measure/found";
import { choicesFor } from "@/lib/lab/custom";
import type { Plan } from "@/lib/lab/parts";
import type { Hit, IndexKind, SearchResult, SearchStep } from "@/lib/lab/types";
import { INDEXES } from "@/lib/learn/indexes";
import { SEARCH_WORDS } from "@/lib/learn/parts";
import { indexOf } from "../madeUp";

/** Each passage has a score of its own, as two that are equally close count as the same. */
const hits = (...ids: number[]): Hit[] => ids.map((id) => ({ id, score: 0.99 - id / 100 }));
const cells = (...probed: number[]): SearchStep => ({ type: "cells", probed });
const layer = (level: number, entered: number, left: number, ...visited: number[]): SearchStep => ({ type: "layer", level, entered, left, visited });
const leaf = (tree: number, crossed: number, planes: number, ...members: number[]): SearchStep => ({ type: "leaf", tree, leaf: 0, crossed, planes, members });
const codes = (scanned: number): SearchStep => ({ type: "codes", scanned });
const again = (...candidates: number[]): SearchStep => ({ type: "rerank", candidates });

/** The settings of "Your own" with these parts. */
const ownWith = (plan: Partial<Plan>, settings: Record<string, number> = {}) => ({ ...choicesFor({ change: null, sort: null, keep: null, visit: "scan", ...plan }), ...settings });

describe("found and missed", () => {
  const beside = (result: Omit<SearchResult, "passages">, truth: Hit[], { kind = "ivfpq", params = {}, cellOf }: { kind?: IndexKind; params?: Record<string, number>; cellOf?: Int32Array } = {}) =>
    besides({ index: indexOf(kind, { params }), result: { ...result, passages: result.compared }, cells: cellOf ? { nlist: 16, cellOf } : null }, truth);

  it("lists both in their own order, and says where a passage stands in the other", () => {
    const { own, exact, right } = beside({ hits: hits(7, 3, 9), compared: 40 }, hits(3, 7, 5));
    expect(own.map(({ mark: { id, kind, place }, note }) => [id, kind, place, note])).toEqual([
      [7, "found", 1, "2nd in the exact scan"], [3, "found", 2, "1st in the exact scan"], [9, "instead", 3, "Not one of the 3 nearest"],
    ]);
    expect(exact.map(({ mark: { id, kind, place } }) => [id, kind, place])).toEqual([[3, "found", 1], [7, "found", 2], [5, "missed", 3]]);
    expect(right).toBe(2);
  });

  it("says nothing where both agree", () => {
    const { own, exact, right } = beside({ hits: hits(3, 7), compared: 40 }, hits(3, 7));
    expect([...own, ...exact].map(({ note }) => note)).toEqual([null, null, null, null]);
    expect(right).toBe(2);
  });

  it("has only the exact scan where no index was asked", () => {
    const { own, exact, right, estimated } = besides(null, hits(3, 7));
    expect([...own, ...exact].map(({ mark: { id, kind }, note }) => [id, kind, note])).toEqual([[3, "found", null], [7, "found", null], [3, "found", null], [7, "found", null]]);
    expect([right, estimated]).toEqual([2, false]);
  });

  it("misses nothing when it returns the other of two passages with the same text", () => {
    const { own, exact, right } = beside({ hits: [{ id: 8, score: 0.9 }], compared: 40 }, [{ id: 3, score: 0.9 }]);
    expect([own[0], exact[0]].map(({ mark, note }) => [mark.kind, note])).toEqual([["found", null], ["found", null]]);
    expect(right).toBe(1);
  });

  it("speaks of one nearest as one", () => {
    expect(beside({ hits: hits(8), compared: 40 }, [{ id: 3, score: 0.95 }]).own[0].note).toBe("Not the nearest one");
  });

  it("knows estimated scores: those of codes, until they are checked again with the full vectors", () => {
    const estimated = (...steps: SearchStep[]) => beside({ hits: hits(3), compared: 1, steps }, hits(3)).estimated;
    expect([estimated(), estimated(cells(4)), estimated(codes(40)), estimated(cells(4), codes(40)), estimated(codes(40), again(3))]).toEqual([false, false, true, true, false]);
  });

  it("says why each kind of index missed one", () => {
    const cellOf = Int32Array.of(4, 4, 11);
    const why = (steps: SearchStep[], id: number, kind: IndexKind = "ivfpq", params?: Record<string, number>) =>
      beside({ hits: [], compared: 1, steps }, [{ id, score: 0.9 }], { kind, params, cellOf: steps.some(({ type }) => type === "cells") ? cellOf : undefined }).exact[0].note;
    expect(why([cells(4)], 2, "ivf")).toBe("Missed. It is in cell 12, which was not searched.");
    expect(why([layer(0, 0, 0, 0)], 2, "hnsw")).toBe("Missed. No link that was followed leads to it.");
    expect(why([cells(4), codes(40)], 1)).toBe("Missed. Its code scored too low.");
    expect(why([codes(40)], 2, "pq")).toBe("Missed. Its code scored too low.");
    expect(why([codes(40), again(0)], 2, "pq")).toBe("Missed. Its code scored too low to be re-checked.");

    expect(why([leaf(0, 0, 3, 0, 1)], 2, "trees")).toBe("Missed. None of the opened leaves holds it.");
    // A graph over codes can miss a passage it met, or one it never came to.
    const met = [layer(1, 0, 0, 0, 2), layer(0, 0, 1, 0, 1), codes(4), again(0)];
    expect(why(met, 1, "hnswpq")).toBe("Missed. Its code scored too low to be re-checked.");
    expect(why(met, 2, "hnswpq")).toBe("Missed. No link that was followed leads to it.");
    // Each short form by its own name.
    expect(why([codes(40)], 2, "sq")).toBe("Missed. Its rounded vector scored too low.");
    expect(why([codes(40), again(0)], 2, "lsh")).toBe("Missed. Its signature scored too low to be re-checked.");
    expect(why([codes(40)], 2, "custom", ownWith({ change: "pca" }))).toBe("Missed. Its shorter vector scored too low.");
    expect(why([cells(4), codes(40)], 2, "custom", ownWith({ sort: "ivf", keep: "sq" }))).toBe("Missed. It is in cell 12, which was not searched.");
    // Where whole vectors are compared there is no code to blame.
    expect(why([cells(4)], 1, "ivf")).toBe("Missed. It was compared, and still not returned.");
  });
});

describe("what an index did", () => {
  /** `inside`: how many passages the searched cells hold together. */
  const did = (kind: IndexKind, params: Record<string, number>, steps: SearchStep[], { compared = 40, nlist = params.nlist, inside = 24 } = {}) => {
    const probed = steps.find((step) => step.type === "cells")?.probed;
    // The others are in no cell that was opened.
    const cellOf = Int32Array.from({ length: 1000 }, (_, i) => (i < inside ? probed?.[i % probed.length] ?? 0 : -1));
    const searched: Searched = { index: indexOf(kind, { params }), result: { hits: hits(1, 2), compared, passages: inside, steps }, cells: probed ? { nlist, cellOf } : null };
    return whatItDid(searched, (id) => `passage ${id}`);
  };
  const said = (all: ReturnType<typeof did>) => all.map(({ name, result }) => [name, result]);

  it("clusters: which cells, and how many passages were in them", () => {
    const all = did("ivf", { nlist: 16 }, [cells(6, 11, 2)]);
    expect(said(all)).toEqual([
      ["Compare with the centers", "16 centers compared"], ["Pick the nearest cells", "Cells 7, 12 and 3, out of 16"],
      ["Compare with what is in them", "24 passages compared"], ["Return the best", "2 passages returned"],
    ]);
    expect(all.map(({ about }) => about)).toEqual(INDEXES.ivf.search);
  });

  it("names one cell as one, all of them as all, and only the first dozen of many", () => {
    const picked = (nlist: number, ...probed: number[]) => did("ivf", { nlist }, [cells(...probed)])[1].result;
    expect(picked(16, 4)).toBe("Cell 5, out of 16");
    expect(picked(3, 0, 1, 2)).toBe("All 3 cells");
    expect(picked(64, ...Array.from({ length: 13 }, (_, i) => i))).toBe("Cells 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 and 13, out of 64");
    expect(picked(64, ...Array.from({ length: 20 }, (_, i) => i))).toBe("Cells 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 and 8 more, out of 64");
  });

  it("the graph: down its layers, from where to where", () => {
    const all = did("hnsw", { M: 16 }, [layer(2, 5, 5, 5), layer(1, 5, 9, 5, 8, 9), layer(0, 9, 1, 9, 1)]);
    expect(said(all)).toEqual([
      ["Layer 2", "1 passage compared, staying at passage 5"], ["Layer 1", "3 passages compared, moving from passage 5 to passage 9"], ["Bottom layer", "2 passages compared, moving from passage 9 to passage 1"],
    ]);
    const [enter, step, down, bottom] = INDEXES.hnsw.search;
    expect(all.map(({ about }) => about)).toEqual([`${enter} ${step}`, down, bottom]);
  });

  it("codes: the parts, how many codes, and what was re-checked", () => {
    const params = { m: 4, nbits: 4, nlist: 8 };
    expect(said(did("pq", params, [codes(120)], { compared: 120 }))).toEqual([
      ["Cut the question into parts", "4 parts of 96 numbers"], ["Compare with the codebooks", "4 parts, each with 16 typical parts"], ["Score every code", "120 codes scored"], ["Return the best", "2 passages returned"],
    ]);
    const all = did("ivfpq", params, [cells(1), codes(30), again(1, 2, 3)], { inside: 30 });
    expect(said(all)).toEqual([
      ["Pick the nearest cells", "Cell 2, out of 8"], ["Compare with the codebooks", "4 parts, each with 16 typical parts"], ["Score the codes in them", "30 codes scored"],
      ["Re-check the best", "3 passages compared again in full, 2 returned"],
    ]);
    expect(all.map(({ about }) => about)).toEqual(INDEXES.ivfpq.search);
  });

  it("cuts a question that does not come out even like the vectors", () => {
    expect(did("pq", { m: 36, nbits: 8 }, [codes(120)], { compared: 120 })[0].result).toBe("36 parts of 10 to 11 numbers");
  });

  it("changes the question first where the vectors were changed", () => {
    const rotated = did("opq", { m: 4, nbits: 4 }, [codes(120), again(1, 2)], { compared: 122 });
    expect(said(rotated)).toEqual([
      ["Change the question", "Turned like the vectors"], ["Cut the question into parts", "4 parts of 96 numbers"], ["Compare with the codebooks", "4 parts, each with 16 typical parts"],
      ["Score every code", "120 codes scored"], ["Re-check the best", "2 passages compared again in full, 2 returned"],
    ]);
    expect(rotated[0].about).toBe(SEARCH_WORDS.turned);
    // Shorter vectors are a short form of their own, and there are fewer numbers to cut into parts.
    expect(said(did("custom", ownWith({ change: "pca" }, { pca_d: 128 }), [codes(1000)], { compared: 1000 }))).toEqual([
      ["Change the question", "384 numbers became 128"], ["Score every shorter vector", "1,000 shorter vectors scored"], ["Return the best", "2 passages returned"],
    ]);
    expect(did("custom", ownWith({ change: "pca", keep: "pq" }, { pca_d: 128, m: 16, nbits: 8 }), [codes(1000)], { compared: 1000 })[1].result).toBe("16 parts of 8 numbers");
    // A turn alone leaves every score exact.
    expect(said(did("custom", ownWith({ change: "opq" }, { m: 16 }), [], { compared: 1000 }))).toEqual([
      ["Change the question", "Turned like the vectors"], ["Compare with every vector", "1,000 passages compared"], ["Return the best", "2 passages returned"],
    ]);
  });

  it("all three ideas in one: the change, the cells, the codes and the check", () => {
    const all = did("opqivfpq", { m: 4, nbits: 4, nlist: 8 }, [cells(1), codes(30), again(1, 2, 3)], { compared: 41, inside: 30 });
    expect(all.map(({ name }) => name)).toEqual(["Change the question", "Pick the nearest cells", "Compare with the codebooks", "Score the codes in them", "Re-check the best"]);
  });

  it("tells the centers that were met from the passages in the cells", () => {
    // By a graph over 50 centers, of which it met 20.
    const byGraph = did("ivfhnsw", { nlist: 50 }, [cells(6, 11)], { compared: 44 });
    expect(said(byGraph)).toEqual([
      ["Follow the links between centers", "20 of 50 centers compared"], ["Pick the nearest cells", "Cells 7 and 12, out of 50"], ["Compare with what is in them", "24 passages compared"], ["Return the best", "2 passages returned"],
    ]);
    expect(byGraph[0].about).toBe(SEARCH_WORDS.centersByGraph);
    // Two halves with 16 centers each make 256 cells.
    const inHalves = did("imi", { imi_bits: 4 }, [cells(255, 11)], { compared: 56, nlist: 256 });
    expect(said(inHalves).slice(0, 3)).toEqual([["Compare each half with its centers", "32 centers compared"], ["Pick the nearest cells", "Cells 256 and 12, out of 256"], ["Compare with what is in them", "24 passages compared"]]);
    // With a short form and a check, those are not centers either.
    const rounded = did("custom", ownWith({ sort: "imi", keep: "sq" }, { imi_bits: 4 }), [cells(3), codes(24), again(1, 2, 3, 4)], { compared: 60, nlist: 256 });
    expect(said(rounded)).toEqual([
      ["Compare each half with its centers", "32 centers compared"], ["Pick the nearest cells", "Cell 4, out of 256"], ["Score the rounded vectors in them", "24 rounded vectors scored"],
      ["Re-check the best", "4 passages compared again in full, 2 returned"],
    ]);
  });

  it("a graph over short forms: scored on the way, then checked", () => {
    const steps = [layer(1, 5, 9, 5, 8, 9), layer(0, 9, 1, 9, 1), codes(5), again(1, 9)];
    const all = did("hnswpq", { M: 16, m: 4, nbits: 4 }, steps, { compared: 7 });
    expect(said(all)).toEqual([
      ["Compare with the codebooks", "4 parts, each with 16 typical parts"], ["Layer 1", "3 codes scored, moving from passage 5 to passage 9"], ["Bottom layer", "2 codes scored, moving from passage 9 to passage 1"],
      ["Re-check the best", "2 passages compared again in full, 2 returned"],
    ]);
    // What it returns comes after the check, so the text on the bottom layer must not say it already does.
    expect(all[2].about).toBe(SEARCH_WORDS.bottomLayer);
    expect(did("custom", ownWith({ keep: "lsh", visit: "graph" }), steps)[0].result).toBe("3 signatures scored, moving from passage 5 to passage 9");
  });

  it("the trees: down each of them, then across the closest planes", () => {
    const steps = [leaf(0, 0, 4, 1, 2), leaf(1, 0, 5, 2, 3), leaf(1, 0.1, 1, 4, 5, 6)];
    const all = did("trees", { n_trees: 2 }, steps, { compared: 16 });
    expect(said(all)).toEqual([
      ["Go down the trees", "9 planes tested, and one leaf opened in each of the 2 trees"], ["Open the leaves next to them", "1 more plane tested, and 1 more leaf opened"],
      ["Compare with what is in them", "6 passages compared"], ["Return the best", "2 passages returned"],
    ]);
    expect(all.every(({ about }) => about.length > 0)).toBe(true);
  });

  it("the trees, when the first leaves hold enough", () => {
    expect(said(did("trees", { n_trees: 12 }, [leaf(0, 0, 4, 1, 2)], { compared: 6 })).slice(0, 2)).toEqual([
      ["Go down the trees", "4 planes tested, and one leaf opened in 1 of the 12 trees"], ["Compare with what is in them", "2 passages compared"],
    ]);
    expect(did("trees", { n_trees: 1 }, [leaf(0, 0, 1, 1, 2)], { compared: 3 })[0].result).toBe("1 plane tested, and one leaf opened in the tree");
  });
});
