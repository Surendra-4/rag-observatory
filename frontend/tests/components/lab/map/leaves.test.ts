import { describe, expect, it } from "vitest";
import { leafSearch } from "@/components/lab/map/leaves";
import { trees } from "@/lib/lab/trees";
import { clusteredVectors, queriesNear } from "@/lib/lab/synthetic";
import type { SearchStep } from "@/lib/lab/types";
import { row } from "@/lib/lab/vectors";

const steps: SearchStep[] = [
  { type: "leaf", tree: 0, leaf: 2, crossed: 0, planes: 3, members: [4, 7, 9] },
  { type: "leaf", tree: 1, leaf: 0, crossed: 0, planes: 2, members: [4, 5] },
  { type: "leaf", tree: 0, leaf: 1, crossed: 0.04, planes: 1, members: [1, 5] },
];

describe("one search through the trees of an index", () => {
  it("is seen from the tree on the map: its leaves in the order they were opened, and how many the others had", () => {
    expect(leafSearch(steps, 0)).toMatchObject({ opened: [2, 1], elsewhere: 1 });
    expect(leafSearch(steps, 1)).toMatchObject({ opened: [0], elsewhere: 2 });
  });

  it("says of every passage it compared which tree it was in first", () => {
    for (const tree of [0, 1]) expect([...leafSearch(steps, tree)!.metIn]).toEqual([[4, 0], [7, 0], [9, 0], [5, 1], [1, 0]]);
  });

  it("may end before it comes to a tree, which is not the same as no search", () => {
    expect(leafSearch(steps, 2)).toMatchObject({ opened: [], elsewhere: 3 });
    expect(leafSearch(undefined, 0)).toBeNull();
    expect(leafSearch([], 0)).toBeNull();
  });

  it("counts what the lab counts: every passage once, and beside that the planes it tested", () => {
    const vectors = clusteredVectors(400, 16, 8, 3);
    const index = trees.build(vectors, { n_trees: 5, leaf_size: 20 }, 1);
    const { steps, compared } = index.search(row(queriesNear(vectors, 1, 4), 0), 5, { search_k: 120, explain: true });
    const planes = steps!.reduce((sum, step) => sum + step.planes, 0);
    expect(leafSearch(steps, 0)!.metIn.size).toBe(compared - planes);
  });
});
