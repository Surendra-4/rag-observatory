import { describe, expect, it } from "vitest";
import { indexName, indexTerm } from "@/components/charts/indexKinds";
import { checkParams, EVERY_RECIPE, fitParams, RECIPES, recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { IndexKind, ParamSpec, Recipe } from "@/lib/lab/types";
import { INDEXES, SETTINGS, type SettingKey } from "@/lib/learn/indexes";
import { collection, rowsOf } from "./collection";

const recipe = (kind: IndexKind, name: string, params: ParamSpec[]): Recipe => ({
  kind, name, params, build: () => { throw new Error("not needed here"); },
});

// The search setting comes first on purpose: what fits it depends on the setting after it.
const clusters = recipe("ivf", "Clusters", [
  { key: "nprobe", label: "Cells searched", when: "search", min: 1, max: 4096, step: 1, default: 8 },
  { key: "nlist", label: "Cells", when: "build", min: 1, max: 4096, step: 1, default: 100, suggest: (count) => 4 * Math.sqrt(count) },
]);
const graph = recipe("hnsw", "Graph", [
  { key: "M", label: "Links per passage", when: "build", min: 4, max: 64, step: 4, default: 16, suggest: (count) => count / 100 },
  { key: "efSearch", label: "Passages kept in view", when: "search", min: 10, max: 500, step: 10, default: 50 },
]);
const compressed = recipe("pq", "Compressed", [
  { key: "m", label: "Pieces", when: "build", min: 1, max: 96, step: 1, default: 48 },
  { key: "nbits", label: "Bits per piece", when: "build", min: 4, max: 9, step: 4, default: 8 },
]);

const messages = (of: Recipe, params: Record<string, number>, count = 1000, dim = 384) =>
  checkParams(of, params, count, dim).map((problem) => problem.message);

describe("what is wrong with a setting", () => {
  it("is nothing when it can be used", () => {
    expect(messages(clusters, { nlist: 1000, nprobe: 1000 })).toEqual([]);
    expect(messages(graph, { M: 64, efSearch: 10 })).toEqual([]);
    expect(messages(compressed, { m: 96, nbits: 8 })).toEqual([]);
    expect(messages(recipeFor("flat"), {})).toEqual([]);
  });

  it("is that it is not a number", () => {
    expect(messages(clusters, { nlist: NaN })).toEqual(["Cells must be a number."]);
    expect(messages(clusters, { nlist: Infinity })).toEqual(["Cells must be a number."]);
  });

  it("is that it is too low or too high", () => {
    expect(messages(clusters, { nlist: 0 })).toEqual(["Cells cannot be less than 1."]);
    expect(messages(clusters, { nlist: 5000 }, 100_000)).toEqual(["Cells cannot be more than 4,096."]);
  });

  it("is that it falls between two steps, with the values on either side", () => {
    expect(messages(graph, { M: 14 })).toEqual(["Links per passage can be 12 or 16, not 14."]);
    expect(messages(clusters, { nlist: 9.5 })).toEqual(["Cells can be 9 or 10, not 9.5."]);
    expect(messages(compressed, { nbits: 9 })).toEqual(["Bits per piece can be 8, not 9."]);
  });

  it("is that there would be more cells than passages", () => {
    expect(messages(clusters, { nlist: 51 }, 50)).toEqual(["Cells cannot be more than the number of passages, 50."]);
  });

  it("is that a setting counts more passages than there are", () => {
    expect([0, 26, 27].map((rerank) => messages(recipeFor("pq"), { rerank }, 26))).toEqual([[], [], ["Passages re-checked cannot be more than the number of passages, 26."]]);
    expect(messages(recipeFor("trees"), { search_k: 27 }, 26)).toEqual(["Candidates collected cannot be more than the number of passages, 26."]);
    expect(messages(recipeFor("hnsw"), { efSearch: 27 }, 26)).toEqual(["Candidates while searching cannot be more than the number of passages, 26."]);
    expect(suggestedParams(recipeFor("pq"), 8, 384).rerank).toBe(8);
  });

  it("is that more cells would be searched than there are", () => {
    expect(messages(clusters, { nprobe: 21, nlist: 20 })).toEqual(["Cells searched cannot be more than the number of cells, 20."]);
  });

  it("is that a vector would be cut into more pieces than it has numbers", () => {
    expect(messages(compressed, { m: 9 }, 1000, 8)).toEqual(["Pieces cannot be more than the numbers in a vector, 8."]);
    expect(messages(compressed, { m: 50 })).toEqual([]); // 384 numbers do not divide by 50, so some pieces are longer
  });

  it("is that the recipe does not have it", () => {
    expect(messages(clusters, { nprob: 4 })).toEqual(["Clusters has no setting called “nprob”."]);
  });

  it("is said of every setting that has something wrong, under its key", () => {
    const problems = checkParams(clusters, { nlist: 0, nprobe: -1 }, 1000, 384);
    expect(problems.map((problem) => problem.key).sort()).toEqual(["nlist", "nprobe"]);
  });
});

describe("suggested settings", () => {
  it("are what the recipe suggests for these passages, or its default", () => {
    expect(suggestedParams(clusters, 2500, 384)).toEqual({ nlist: 200, nprobe: 8 });
    expect(suggestedParams(recipeFor("flat"), 2500, 384)).toEqual({});
  });

  it("are brought within the limits and onto the steps of the setting", () => {
    expect(suggestedParams(graph, 100, 384).M).toBe(4);
    expect(suggestedParams(graph, 1500, 384).M).toBe(12);
    expect(suggestedParams(graph, 1_000_000, 384).M).toBe(64);
  });

  it("are lowered to what the passages allow", () => {
    expect(suggestedParams(clusters, 9, 384)).toEqual({ nlist: 9, nprobe: 8 });
    expect(suggestedParams(clusters, 1, 384)).toEqual({ nlist: 1, nprobe: 1 });
    expect(suggestedParams(compressed, 1000, 20).m).toBe(20);
  });

  it("leave alone what is chosen already, and fit the rest to it", () => {
    expect(suggestedParams(clusters, 2500, 384, { nlist: 3 })).toEqual({ nlist: 3, nprobe: 3 });
    expect(suggestedParams(clusters, 2500, 384, { nprobe: 40 })).toEqual({ nlist: 200, nprobe: 40 });
  });

  it("can be replaced by what is wanted, which is fitted in the same way", () => {
    expect(fitParams(clusters, 2500, 384, { nlist: 30 }, { nlist: 9, nprobe: 20 })).toEqual({ nlist: 30, nprobe: 20 });
    expect(fitParams(clusters, 2500, 384, { nlist: 3 }, { nprobe: 20 })).toEqual({ nlist: 3, nprobe: 3 });
  });
});

describe("what is suggested for a library of any size", () => {
  const suggested = (kind: IndexKind, count: number) => suggestedParams(recipeFor(kind), count, 384);

  it("never counts more passages than there are", () => {
    for (const count of [1, 3, 8, 26, 60, 200]) {
      for (const { kind } of EVERY_RECIPE) {
        for (const key of ["nlist", "nprobe", "rerank", "search_k", "efSearch"]) expect(suggested(kind, count)[key] ?? 0, `${key} of ${kind} for ${count}`).toBeLessThanOrEqual(count);
      }
    }
  });

  it("leaves a small one something to miss: a search does not come past everything", () => {
    const few = collection(26, 384, 6, 8);
    for (const kind of ["ivf", "trees", "imi", "ivfhnsw", "hnsw"] as const) {
      const index = recipeFor(kind).build(few.stored, suggested(kind, 26), 1);
      const met = rowsOf(few.questions).map((question) => index.search(question, 3).passages);
      expect(met.reduce((sum, one) => sum + one, 0) / met.length, kind).toBeLessThan(25);
    }
  });

  // The post on indexes was measured with these, but for Trees: there it had 190, 600 and 3,480.
  it.each([[300, 7, 35, 200, 30], [3000, 12, 110, 1480, 100], [100_000, 27, 633, 24_490, 100]])("is what was measured to be good from 300 on: %i passages", (count, cells, pairs, collected, checked) => {
    expect([suggested("ivf", count).nprobe, suggested("imi", count).nprobe, suggested("trees", count).search_k, suggested("pq", count).rerank]).toEqual([cells, pairs, collected, checked]);
    expect(suggested("hnsw", count)).toEqual({ M: 16, efConstruction: 100, efSearch: 64 });
  });
});

describe("how many passages a search says it compared", () => {
  it.each(EVERY_RECIPE.map((one) => [one.name, one] as const))("%s: each once, however often it was checked and whatever else was compared", (_, one) => {
    const { stored, questions } = collection(60, 24, 6, 3);
    const most = suggestedParams(one, 60, 24, Object.fromEntries(["rerank", "search_k", "efSearch"].filter((key) => one.params.some((spec) => spec.key === key)).map((key) => [key, 60])));
    const index = one.build(stored, most, 1);
    for (const question of rowsOf(questions)) {
      const { passages, compared, steps = [] } = index.search(question, 5, { ...most, explain: true });
      expect(passages).toBeGreaterThanOrEqual(5);
      expect(passages).toBeLessThanOrEqual(60);
      expect(compared).toBeGreaterThanOrEqual(passages);
      const checked = steps.find((step) => step.type === "rerank")?.candidates ?? [];
      expect(checked.length).toBeLessThanOrEqual(passages);
    }
  });
});

describe("the recipes on offer", () => {
  it("have one recipe of each kind", () => {
    const kinds = RECIPES.map((one) => one.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(kinds.map((kind) => recipeFor(kind).kind)).toEqual(kinds);
    expect(() => recipeFor("nope" as IndexKind)).toThrow("The lab has no recipe called “nope”.");
  });

  it.each(EVERY_RECIPE)("$name has the same names in the explanations and the charts, and so have its settings", ({ kind, name, params }) => {
    expect([INDEXES[kind].name, indexName(kind)]).toEqual([name, name]);
    expect(indexTerm(kind)).toBe(INDEXES[kind].term);
    // A choice between parts is explained where it is made.
    const settings = params.filter(({ choices }) => !choices);
    expect(settings.map(({ key }) => [key, SETTINGS[key as SettingKey].label])).toEqual(settings.map(({ key, label }) => [key, label]));
  });

  it.each([...RECIPES, clusters, graph, compressed].map((one) => [one.name, one] as const))("%s: what is suggested can always be used", (_, one) => {
    for (const count of [1, 2, 7, 50, 812, 3000, 100_000]) {
      for (const dim of [8, 384, 768, 1024]) {
        const params = suggestedParams(one, count, dim);
        expect(Object.keys(params).sort()).toEqual(one.params.map((spec) => spec.key).sort());
        expect(checkParams(one, params, count, dim), `${count} passages of ${dim}: ${JSON.stringify(params)}`).toEqual([]);
      }
    }
  });
});
