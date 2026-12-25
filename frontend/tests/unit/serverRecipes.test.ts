import { describe, expect, it } from "vitest";
import { explainSetting, kindOf, recipeName, startingParams, valuesOf } from "@/components/indexes/serverRecipes";
import { SETTINGS } from "@/lib/learn/indexes";
import { RECIPES, recipe } from "../components/indexes/indexServer";

const params = (id: string, passages: number, dim = 384) => startingParams(recipe(id), passages, dim);

describe("the server's recipes beside the lab's", () => {
  it("have the lab's names where the lab has the same kind of index, and their own elsewhere", () => {
    expect(RECIPES.map(({ id }) => recipeName(id, RECIPES))).toEqual([
      "Exact scan", "Graph", "Clusters", "Compressed", "Clusters + compressed", "HNSW-PQ (graph + compressed)", "PQ + Refine-Flat (re-ranked)", "Multi-D-ADC (IVF-PQ, ADC scan)",
    ]);
    expect([kindOf("ivf_pq"), kindOf("hnsw_pq")]).toEqual(["ivfpq", undefined]);
    // An index can be older than the recipes: its own is the only name there is.
    expect(recipeName("imi", RECIPES)).toBe("imi");
  });

  it("explain a setting in the lab's words, and in the server's what only the server has", () => {
    const explain = (id: string, name: string) => explainSetting(recipe(id).params.find((param) => param.name === name)!, recipe(id), RECIPES);
    expect(explain("ivf", "nlist")).toEqual({ label: SETTINGS.nlist.label, what: SETTINGS.nlist.what });
    expect(explain("pq", "pq_m")).toEqual({ label: SETTINGS.m.label, what: SETTINGS.m.what });
    expect(explain("index_refine_flat", "k_factor")).toEqual({
      label: "Candidates per result", what: "The codes pick this many passages for each result asked for, and the full vectors choose among them.",
    });
    // The graph over codes needs other candidates than a graph over whole vectors, and only the server says so.
    expect(explain("hnsw_pq", "efConstruction").what).toBe(`${SETTINGS.efConstruction.what} With few sub-quantizers keep it below 2 x M.`);
    expect(explain("hnsw", "efConstruction").what).toBe(SETTINGS.efConstruction.what);
    expect(explain("hnsw_pq", "M").what).toBe(SETTINGS.M.what);
  });
});

describe("the values a setting can have", () => {
  it("are the divisors of the vector where it has to divide it, and any number elsewhere", () => {
    const [pq_m] = recipe("pq").params;
    expect(valuesOf(pq_m, 384)).toEqual([1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96]);
    expect(valuesOf(pq_m, 100)).toEqual([1, 2, 4, 5, 10, 20, 25, 50]);
    expect(valuesOf(recipe("ivf").params[0], 384)).toBeNull();
    // Before the server has said how long its vectors are, nothing can be left out.
    expect(valuesOf(pq_m, 0)).toBeNull();
  });
});

describe("the settings a recipe starts from", () => {
  it("are the server's own, with about as many cells as the root of the passages", () => {
    expect(params("ivf_pq", 3000)).toEqual({ nlist: 55, nprobe: 8, pq_m: 8, pq_nbits: 8 });
    expect(params("ivf", 40_000)).toEqual({ nlist: 200, nprobe: 8 });
    expect(params("hnsw", 3000)).toEqual({ M: 32, efConstruction: 200, efSearch: 64 });
    expect(params("flat", 3000)).toEqual({});
  });

  it("fit a library that is too small for the server's own", () => {
    // 100 cells and codes of 8 bits would be refused here: one takes 100 passages to learn, the other 256.
    expect(params("ivf_pq", 90)).toEqual({ nlist: 9, nprobe: 8, pq_m: 8, pq_nbits: 6 });
    expect(params("ivf_pq", 256).pq_nbits).toBe(8);
    expect(params("ivf_pq", 255).pq_nbits).toBe(7);
    expect(params("ivf_pq", 9)).toEqual({ nlist: 3, nprobe: 3, pq_m: 8, pq_nbits: 3 });
    expect(params("ivf_pq", 0)).toEqual({ nlist: 1, nprobe: 1, pq_m: 8, pq_nbits: 1 });
  });

  it("divide a vector whose length the server's own do not divide", () => {
    expect(params("pq", 3000, 300).pq_m).toBe(6);
    expect(params("pq", 3000, 768).pq_m).toBe(8);
  });

  it("never leave the range of a setting", () => {
    const [nlist] = recipe("ivf").params;
    expect(startingParams({ ...recipe("ivf"), params: [{ ...nlist, minimum: 20, maximum: 60 }] }, 100, 384)).toEqual({ nlist: 20 });
    expect(startingParams({ ...recipe("ivf"), params: [{ ...nlist, minimum: 20, maximum: 60 }] }, 10_000, 384)).toEqual({ nlist: 60 });
  });
});
