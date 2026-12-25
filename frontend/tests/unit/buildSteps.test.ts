import { describe, expect, it } from "vitest";
import { buildSteps } from "@/components/indexes/lab/buildSteps";
import { choicesFor } from "@/lib/lab/custom";
import { recipeFor, suggestedParams } from "@/lib/lab/recipes";
import { clusteredVectors } from "@/lib/lab/synthetic";
import type { Anatomy, IndexKind } from "@/lib/lab/types";
import { formatBytes, formatTime } from "@/lib/utils/format";

const vectors = clusteredVectors(500, 24, 12, 1);

/** The steps of a real build, with the settings given and what is suggested for the rest. */
function built(kind: IndexKind, params: Record<string, number> = {}) {
  const recipe = recipeFor(kind);
  const index = recipe.build(vectors, suggestedParams(recipe, vectors.count, vectors.dim, params), 1);
  const anatomy = index.anatomy();
  return { anatomy, steps: buildSteps(index, anatomy) };
}
const inside = <K extends Anatomy["kind"]>(anatomy: Anatomy, _kind: K) => anatomy as Extract<Anatomy, { kind: K }>;

describe("what a build did", () => {
  it("is told of the cells as they turned out", () => {
    const { anatomy, steps } = built("ivf", { nlist: 20 });
    const { cellOf } = inside(anatomy, "ivf");
    const sizes = Array.from({ length: 20 }, (_, cell) => cellOf.filter((one) => one === cell).length);
    expect(Math.min(...sizes)).toBeLessThan(Math.max(...sizes));
    expect(steps).toEqual([
      { name: "Find the centers", result: "20 centers, one for each cell" },
      { name: "Sort the passages into cells", result: `${Math.min(...sizes)} to ${Math.max(...sizes)} passages in each` },
    ]);
    expect(built("ivf", { nlist: 1 }).steps.map(({ result }) => result)).toEqual(["1 center, one for each cell", "500 passages in each"]);
  });

  it("is told of the graph's layers and links", () => {
    const { anatomy, steps } = built("hnsw", { M: 4 });
    const { levels, levelOf, links0, upper } = inside(anatomy, "hnsw");
    expect(levels).toBeGreaterThan(2);
    const above = Array.from({ length: levels - 1 }, (_, i) => levelOf.filter((highest) => highest > i).length);
    const links = links0.filter((id) => id >= 0).length + upper.reduce((sum, pairs) => sum + pairs.length / 2, 0);
    expect(steps).toEqual([
      { name: "Spread the passages over layers", result: `500 at the bottom, then ${above.join(", then ")}` },
      { name: "Link each passage to near ones", result: `${links.toLocaleString("en-US")} links, ${Math.round(links / 500)} for each on average` },
    ]);
  });

  it("is told of a graph that needs one layer only", () => {
    const anatomy: Anatomy = { kind: "hnsw", M: 2, levels: 1, levelOf: new Uint8Array(2), entry: 0, links0: Int32Array.of(1, -1, -1, -1, 0, -1, -1, -1), upper: [] };
    expect(buildSteps({ kind: "hnsw", params: { M: 2 }, count: 2, dim: 8 }, anatomy).map(({ result }) => result)).toEqual(["All of them on one layer", "2 links, 1 for each on average"]);
  });

  it("is told of the codes, whose parts can differ by one number", () => {
    expect(built("pq", { m: 7, nbits: 5 }).steps).toEqual([
      { name: "Cut the vectors into parts", result: "7 parts of 3 to 4 numbers" },
      { name: "Learn a codebook for each part", result: "7 codebooks, each with up to 32 typical parts" },
      { name: "Write the codes", result: "5 bytes for each passage, where its vector takes 96" },
    ]);
  });

  it("is told of cells first and codes after where an index has both", () => {
    const { steps } = built("ivfpq", { nlist: 10, m: 6, nbits: 4 });
    expect(steps.map(({ name }) => name)).toEqual([
      "Find the centers", "Sort the passages into cells", "Subtract the centers", "Cut the differences into parts", "Learn a codebook for each part", "Write the codes",
    ]);
    expect(steps[3].result).toBe("6 parts of 4 numbers");
    expect(steps[5].result).toBe("3 bytes for each passage, where its vector takes 96");
  });

  it("is told of the trees and how full their leaves are", () => {
    const { anatomy, steps } = built("trees", { n_trees: 3, leaf_size: 20 });
    const { trees } = inside(anatomy, "trees");
    const sizes = trees.flatMap(({ leafSizes }) => [...leafSizes]);
    const leaves = trees.map(({ leafSizes }) => leafSizes.length);
    expect(Math.min(...sizes)).toBeLessThan(Math.max(...sizes));
    expect(steps).toEqual([
      { name: "Grow the trees", result: `3 trees, up to ${Math.max(...trees.map(({ depth }) => depth))} cuts from the root to a leaf` },
      { name: "Fill the leaves", result: `${Math.min(...leaves)} to ${Math.max(...leaves)} leaves in each tree, with ${Math.min(...sizes)} to ${Math.max(...sizes)} passages, ${Math.round(1500 / sizes.length)} on average` },
    ]);
    // So few vectors that no plane is needed.
    expect(built("trees", { n_trees: 1, leaf_size: 500 }).steps.map(({ result }) => result)).toEqual(["1 tree, up to 0 cuts from the root to a leaf", "1 leaf in each tree, with 500 passages, 500 on average"]);
  });

  it("names the steps already while the inside of the index is on its way", () => {
    expect(buildSteps({ kind: "ivf", params: { nlist: 4 }, count: 9, dim: 8 }, null)).toEqual([
      { name: "Find the centers", result: null }, { name: "Sort the passages into cells", result: null },
    ]);
    expect(buildSteps({ kind: "hnsw", params: { M: 4 }, count: 9, dim: 8 }, null).map(({ result }) => result)).toEqual([null, null]);
    expect(buildSteps({ kind: "flat", params: {}, count: 9, dim: 8 }, { kind: "flat" })).toEqual([]);
  });
});

describe("what the build of an index made of parts did", () => {
  /** The steps, each checked to end in the time its station took and in what that keeps. */
  function told(kind: IndexKind, params: Record<string, number> = {}) {
    const { anatomy, steps } = built(kind, params);
    const parts = inside(anatomy, "composed").built;
    expect(steps).toHaveLength(parts.length);
    return {
      anatomy: inside(anatomy, "composed"),
      steps: steps.map(({ name, result }, i) => {
        const cost = `. It took ${formatTime(parts[i].ms)} and keeps ${formatBytes(parts[i].bytes)}.`;
        expect(result!.endsWith(cost)).toBe(true);
        return [name, result!.slice(0, -cost.length)];
      }),
    };
  }
  /** How many passages the cells hold. */
  const sizesOf = ({ cells }: Extract<Anatomy, { kind: "composed" }>) => Array.from({ length: cells!.nlist }, (_, cell) => cells!.cellOf.filter((one) => one === cell).length);

  it("is told station by station, each with its time and what it keeps", () => {
    const { anatomy, steps } = told("opqivfpq", { nlist: 10, m: 6, nbits: 4, opq_iters: 1 });
    const sizes = sizesOf(anatomy);
    expect(steps).toEqual([
      ["Turn the vectors", "All of them the same way"],
      ["Sort the passages into cells", `10 cells with ${Math.min(...sizes)} to ${Math.max(...sizes)} passages`],
      ["Write a short code for each vector", "6 parts of 4 numbers: 3 bytes for each passage, where its vector takes 96"],
    ]);
  });

  it("is told of the cells that halves make, many of which are empty", () => {
    const { anatomy, steps } = told("imi", { imi_bits: 4 });
    const filled = sizesOf(anatomy).filter((size) => size > 0).length;
    expect(filled).toBeLessThan(256);
    expect(steps).toEqual([["Sort each half of the vectors", `${filled} of 256 cells have passages`]]);
  });

  it("is told of the graph, over the centers or over the passages", () => {
    const { anatomy, steps } = told("ivfhnsw", { nlist: 30 });
    const sizes = sizesOf(anatomy);
    expect(steps).toEqual([["Sort the passages into cells", `30 cells with ${Math.min(...sizes)} to ${Math.max(...sizes)} passages, and a graph over their centers`]]);
    const linked = told("hnswpq", { M: 4, m: 6, nbits: 4 }).steps;
    expect(linked[0]).toEqual(["Write a short code for each vector", "6 parts of 4 numbers: 3 bytes for each passage, where its vector takes 96"]);
    expect(linked[1]).toEqual(["Link each passage to near ones", expect.stringMatching(/^[\d,]+ links, \d for each on average, on \d layers$/)]);
  });

  it("is told of rounded numbers and of signatures", () => {
    expect(told("sq", { sq_bits: 6 }).steps).toEqual([["Round every number", "6 bits for each: 18 bytes for each passage, where its vector takes 96"]]);
    expect(told("lsh", { lsh_bits: 64 }).steps).toEqual([["Write a signature for each vector", "64 planes: 8 bytes for each passage, where its vector takes 96"]]);
  });

  it("is told of the numbers that are left where there are fewer, also in the parts after", () => {
    const { steps } = told("custom", { ...choicesFor({ change: "pca", sort: null, keep: "pq", visit: "scan" }), pca_d: 16, m: 4, nbits: 4 });
    expect(steps).toEqual([["Keep fewer numbers", "24 numbers become 16"], ["Write a short code for each vector", "4 parts of 4 numbers: 2 bytes for each passage, where its vector takes 96"]]);
  });

  it("makes nothing up where a station that ran left nothing: no “0 cells”", () => {
    const { anatomy } = built("ivfhnsw", { nlist: 10 });
    const broken = { ...inside(anatomy, "composed"), cells: null, graph: null };
    expect(() => buildSteps({ kind: "ivfhnsw", params: { nlist: 10 }, count: 500, dim: 24 }, broken)).toThrow("This index has no cells to show, though it was built with them.");
    const linked = { ...inside(built("hnswpq", { m: 6, nbits: 4 }).anatomy, "composed"), graph: null };
    expect(() => buildSteps({ kind: "hnswpq", params: { m: 6, nbits: 4, M: 16 }, count: 500, dim: 24 }, linked)).toThrow("This index has no links to show");
  });

  it("names the stations of every such kind before its inside is there", () => {
    const names = (kind: IndexKind, params: Record<string, number> = {}) => {
      const steps = buildSteps({ kind, params, count: 9, dim: 8 }, null);
      expect(steps.every(({ result }) => result === null)).toBe(true);
      return steps.map(({ name }) => name);
    };
    expect(names("opq")).toEqual(["Turn the vectors", "Write a short code for each vector"]);
    expect(names("custom", { ...choicesFor({ change: "pca", sort: null, keep: "sq", visit: "graph" }) })).toEqual(["Keep fewer numbers", "Round every number", "Link each passage to near ones"]);
    expect(names("trees")).toEqual(["Grow the trees", "Fill the leaves"]);
  });
});
