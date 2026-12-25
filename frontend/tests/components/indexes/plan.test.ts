import { describe, expect, it } from "vitest";
import { chosenWith, partsIn, planOf, shortFormOf, suggestedFor, withItsParts } from "@/components/indexes/lab/plan";
import { choicesFor } from "@/lib/lab/custom";
import type { Plan } from "@/lib/lab/parts";
import { EVERY_RECIPE, recipeFor } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";

const own = (plan: Partial<Plan>) => choicesFor({ change: null, sort: null, keep: null, visit: "scan", ...plan });

describe("what an index is made of", () => {
  it("is known of every kind but trees, in the order the vectors go through it", () => {
    const partsOf = (kind: IndexKind) => {
      const plan = planOf({ kind, params: {} });
      return plan && partsIn(plan).map(({ station, id }) => `${station} ${id}`);
    };
    expect(Object.fromEntries(EVERY_RECIPE.map(({ kind }) => [kind, partsOf(kind)]))).toEqual({
      flat: [], ivf: ["sort ivf"], trees: null, imi: ["sort imi"], ivfhnsw: ["sort ivfhnsw"], hnsw: ["visit hnsw"], sq: ["keep sq"], pq: ["keep pq"], opq: ["change opq", "keep pq"],
      lsh: ["keep lsh"], ivfpq: ["sort ivf", "keep pq"], hnswpq: ["keep pq", "visit hnsw"], opqivfpq: ["change opq", "sort ivf", "keep pq"], custom: ["sort ivf", "keep sq"],
    });
  });

  it("tells what a question is scored against in place of the whole vectors", () => {
    const short = (plan: Partial<Plan>) => shortFormOf(planOf({ kind: "custom", params: own(plan) })!);
    expect([short({}), short({ change: "opq", sort: "ivf" }), short({ change: "pca" }), short({ change: "pca", keep: "lsh" }), short({ keep: "sq", visit: "graph" })]).toEqual([null, null, "pca", "lsh", "sq"]);
  });
});

describe("what is chosen", () => {
  it("has all four parts of someone's own index, also those nobody touched", () => {
    expect(withItsParts("custom")).toEqual({ change: 0, sort: 1, keep: 1, visit: 0 });
    expect(withItsParts("custom", { visit: 1, M: 8 })).toEqual({ change: 0, sort: 1, keep: 1, visit: 1, M: 8 });
    expect(withItsParts("ivf", { nlist: 8 })).toEqual({ nlist: 8 });
  });

  it("stays when a part is changed, unless the new one does not allow it", () => {
    const recipe = recipeFor("custom");
    const cells = chosenWith(recipe, own({ sort: "ivfhnsw" }), "nlist", 2000, 5000, 384);
    expect(cells).toMatchObject({ sort: 2, nlist: 2000 });
    const { max } = recipeFor("ivf").params.find(({ key }) => key === "nlist")!;
    expect(max).toBeLessThan(2000);
    expect(chosenWith(recipe, cells, "sort", 1, 5000, 384)).toEqual(own({ sort: "ivf" }));
    const few = { ...cells, nlist: 100 };
    expect(chosenWith(recipe, few, "sort", 1, 5000, 384)).toEqual({ ...own({ sort: "ivf" }), nlist: 100 });
    // What someone chose of a setting is theirs, whether it fits or not: the page says what is wrong with it.
    expect(chosenWith(recipeFor("ivf"), { nprobe: 9 }, "nlist", 3, 5000, 384)).toEqual({ nprobe: 9, nlist: 3 });
  });

  it("decides what is suggested for the rest", () => {
    const recipe = recipeFor("custom");
    const suggested = recipeFor("hnsw").params.find(({ key }) => key === "M")!.default;
    expect(suggestedFor(recipe, { sort: 0, visit: 1, M: 64 }, "M", 5000, 384)).toBe(suggested); // its own value has no say in it
    expect(suggestedFor(recipeFor("ivf"), { nlist: 5, nprobe: 2 }, "nprobe", 5000, 384)).toBe(5);
  });
});
