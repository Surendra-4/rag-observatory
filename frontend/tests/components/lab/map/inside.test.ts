import { describe, expect, it } from "vitest";
import { insideOf, kindOf, termOf } from "@/components/lab/map/inside";
import { EVERY_RECIPE, recipeFor, suggestedParams } from "@/lib/lab/recipes";
import { clusteredVectors } from "@/lib/lab/synthetic";
import type { Anatomy, IndexKind } from "@/lib/lab/types";
import { INDEXES } from "@/lib/learn/indexes";

const vectors = clusteredVectors(120, 16, 6, 3);

/** What the lab builds, and not what a test thinks it does. */
function built(kind: IndexKind, chosen: Record<string, number> = {}): Anatomy {
  const recipe = recipeFor(kind);
  return recipe.build(vectors, suggestedParams(recipe, vectors.count, vectors.dim, chosen), 1).anatomy();
}

const NOTHING = null;
const INSIDE: Record<IndexKind, object | null> = {
  flat: NOTHING,
  ivf: { kind: "cells", centred: true, scanned: true, keep: null },
  trees: { kind: "trees" },
  imi: { kind: "cells", centred: false, scanned: false, keep: null },
  ivfhnsw: { kind: "cells", centred: true, scanned: false, keep: null },
  hnsw: { kind: "graph", keep: null },
  sq: NOTHING, pq: NOTHING, opq: NOTHING, lsh: NOTHING,
  ivfpq: { kind: "cells", centred: true, scanned: true, keep: "pq" },
  hnswpq: { kind: "graph", keep: "pq" },
  opqivfpq: { kind: "cells", centred: true, scanned: true, keep: "pq" },
  custom: { kind: "cells", centred: true, scanned: true, keep: "sq" },
};

describe("what there is to see inside an index", () => {
  it.each(EVERY_RECIPE)("$name ($term)", ({ kind }) => {
    const inside = insideOf(built(kind));
    if (INSIDE[kind]) expect(inside).toMatchObject(INSIDE[kind]);
    else expect(inside).toBeNull();
  });

  it("has a place for every passage", () => {
    const cells = insideOf(built("imi"));
    if (cells?.kind !== "cells") throw new Error("no cells");
    expect(cells.cellOf).toHaveLength(vectors.count);
    expect(Math.max(...cells.cellOf)).toBeLessThan(cells.nlist);
    const graph = insideOf(built("hnswpq"));
    if (graph?.kind !== "graph") throw new Error("no graph");
    expect(graph.graph.levelOf).toHaveLength(vectors.count);
    expect(graph.graph.links0).toHaveLength(vectors.count * 2 * graph.graph.M);
  });

  it("is the graph, when a person puts one over short forms", () => {
    expect(insideOf(built("custom", { sort: 0, visit: 1 }))).toMatchObject({ kind: "graph", keep: "sq" });
  });
});

describe("the kind of an index on the map", () => {
  it("can be read off what was built", () => {
    for (const { kind } of EVERY_RECIPE) expect(kindOf({ anatomy: built(kind) })).toBe(kind);
  });

  it("is what the page says it is: an index of a person's own may have the parts of a named one", () => {
    const anatomy = built("custom", { change: 1, sort: 1, keep: 2 });
    expect(kindOf({ anatomy })).toBe("opqivfpq");
    expect(kindOf({ anatomy, kind: "custom" })).toBe("custom");
  });
});

describe("the term for an index on the map", () => {
  it("is the usual one for its kind", () => {
    for (const { kind } of EVERY_RECIPE) if (kind !== "custom") expect(termOf({ anatomy: built(kind) })).toBe(INDEXES[kind].term);
  });

  it("is what FAISS calls it, when it is a person's own", () => {
    expect(termOf({ anatomy: built("custom", { nlist: 8 }) })).toBe("IVF8,SQ8,Refine(Flat)");
    const anatomy = built("custom", { change: 1, sort: 1, keep: 2, nlist: 8, m: 4, rerank: 0 });
    expect(termOf({ anatomy, kind: "custom" })).toMatch(/^OPQ4\S*,IVF8,PQ4x\d$/);
    expect(termOf({ anatomy })).toBe("OPQ-IVF-PQ");
  });

  it("is missing where FAISS has nothing like it, such as signatures in cells", () => {
    expect(termOf({ anatomy: built("custom", { keep: 3 }) })).toBeUndefined();
  });
});
