import { describe, expect, it } from "vitest";
import { settingsOf } from "@/lib/lab/compose";
import { choicesFor, composedRecipes, type ComposedRecipe } from "@/lib/lab/custom";
import { PLANS, type ComposedKind, type Plan } from "@/lib/lab/parts";
import { applying, checkParams, suggestedParams } from "@/lib/lab/recipes";
import { collection, rowsOf } from "./collection";
import { standIns } from "./standIns";

const recipes = composedRecipes(standIns);
const recipe = (kind: ComposedKind): ComposedRecipe => recipes.find((one) => one.kind === kind)!;
const own = recipe("custom");
const namedPlans = Object.entries(PLANS) as [keyof typeof PLANS, Plan][];

const everyPlan = [null, "opq", "pca"].flatMap((change) => [null, "ivf", "ivfhnsw", "imi"].flatMap((sort) =>
  [null, "sq", "pq", "lsh"].flatMap((keep) => ["scan", "graph"].map((visit) => ({ change, sort, keep, visit }) as Plan)),
));
const isSensible = (plan: Plan) => !(plan.sort && plan.visit === "graph");

const { stored, questions } = collection(150, 16, 6, 1, 5);
const messages = (of: ComposedRecipe, settings: Record<string, number>, count = 1000, dim = 384) =>
  checkParams(of, settings, count, dim).map((problem) => problem.message);

describe("the recipes made of parts", () => {
  it("are one for each plan with a name, and your own", () => {
    expect(recipes.map(({ kind, name }) => [kind, name])).toEqual([
      ["sq", "Rounded"],
      ["lsh", "Signatures"],
      ["opq", "Rotated + compressed"],
      ["ivfhnsw", "Clusters via a graph"],
      ["hnswpq", "Graph + compressed"],
      ["opqivfpq", "Rotated + clusters + compressed"],
      ["imi", "Two-part clusters"],
      ["custom", "Your own"],
    ]);
  });

  it.each(recipes.map((one) => [one.name, one] as const))("%s: what is suggested can always be used", (_, one) => {
    for (const count of [1, 2, 7, 50, 812, 3000, 100_000]) {
      for (const dim of [8, 384, 768, 1024]) {
        const settings = suggestedParams(one, count, dim);
        expect(Object.keys(settings).sort()).toEqual(applying(one, settings).map((spec) => spec.key).sort());
        expect(messages(one, settings, count, dim), `${count} passages of ${dim}: ${JSON.stringify(settings)}`).toEqual([]);
      }
    }
  });

  it.each(namedPlans)("%s builds its plan, and can be opened as one of your own with the same parts and settings", (kind, plan) => {
    const settings = { ...suggestedParams(recipe(kind), stored.count, stored.dim), nprobe: 2, rerank: 20 };
    const index = recipe(kind).build(stored, settings, 5);
    const same = own.build(stored, { ...choicesFor(plan), ...settings }, 5);
    expect(index).toMatchObject({ kind, count: 150, dim: 16 });
    expect(same).toMatchObject({ kind: "custom", bytes: index.bytes, params: { ...choicesFor(plan), ...index.params } });
    expect(index.anatomy().plan).toEqual(plan);
    expect(own.planOf(same.params)).toEqual(plan);
    for (const question of rowsOf(questions)) {
      expect(same.search(question, 10, { explain: true })).toEqual(index.search(question, 10, { explain: true }));
    }
  });

  it("say how FAISS writes the index their settings make", () => {
    const written = Object.fromEntries(recipes.map((one) => [one.kind, one.inFaiss({ ...suggestedParams(one, 2500, 384), rerank: 0 }, 384).factory]));
    expect(written).toEqual({
      sq: "SQ4", lsh: "LSH256r", opq: "OPQ48,PQ48x8", ivfhnsw: "IVF200_HNSW8,Flat", hnswpq: "HNSW8,PQ48x8", opqivfpq: "OPQ48,IVF50,PQ48x8", imi: "IMI2x5,Flat",
      custom: "IVF50,SQ4",
    });
    expect(own.inFaiss({ keep: 3, nlist: 9, lsh_bits: 256 }, 384)).toEqual({ factory: null, why: "FAISS keeps signatures of this kind only in one pile, not behind cells." });
  });
});

describe("what is suggested", () => {
  it("fits the numbers that are left of a vector, so that FAISS could cut it into the same parts", () => {
    const parts = (pca_d: number) => suggestedParams(own, 2500, 384, { change: 2, sort: 0, keep: 2, visit: 0, pca_d }).m;
    expect([24, 64, 128, 384].map(parts)).toEqual([3, 8, 16, 48]);
    for (const plan of everyPlan.filter((plan) => isSensible(plan) && !(plan.keep === "lsh" && (plan.sort || plan.visit === "graph")))) {
      for (const count of [300, 3000, 20_000, 100_000]) {
        const settings = suggestedParams(own, count, 384, choicesFor(plan));
        expect(own.inFaiss(settings, 384), JSON.stringify(settings)).toEqual({ factory: expect.any(String), why: null });
      }
    }
  });

  it("is what an index takes for a setting it is not given", () => {
    for (const plan of everyPlan.filter(isSensible)) {
      const settings = suggestedParams(own, stored.count, stored.dim, choicesFor(plan));
      expect(settings).toMatchObject(own.build(stored, choicesFor(plan), 1).params);
    }
  });
});

describe("your own", () => {
  it("has a choice at each station, and the settings of what can be chosen there right after it", () => {
    const choices = own.params.filter((spec) => spec.choices);
    expect(choices.map(({ key, choices }) => [key, choices?.map(({ value, label, term }) => `${value} ${label}${term ? ` (${term})` : ""}`)])).toEqual([
      ["change", ["0 Leave as they are", "1 Rotated (OPQ)", "2 Fewer numbers (PCA)"]],
      ["sort", ["0 One pile", "1 Clusters (IVF)", "2 Clusters via a graph (IVF-HNSW)", "3 Two-part clusters (IMI)"]],
      ["keep", ["0 Whole vectors (Flat)", "1 Rounded (SQ)", "2 Compressed (PQ)", "3 Signatures (LSH)"]],
      ["visit", ["0 Every vector of the chosen part", "1 Follow a graph (HNSW)"]],
    ]);
    const chosen = { change: 1, sort: 2, keep: 2, visit: 0 };
    expect(applying(own, chosen).map((spec) => spec.key)).toEqual([
      "change", "m", "opq_iters", "sort", "nlist", "nprobe", "quantizer_M", "quantizer_efSearch", "keep", "nbits", "visit", "rerank",
    ]);
  });

  it("asks for the settings of the chosen parts, each once and with the values that suit them, whatever the plan", () => {
    for (const plan of everyPlan) {
      const chosen = choicesFor(plan);
      expect(own.planOf(chosen)).toEqual(plan);
      const asked = applying(own, chosen).filter((spec) => !spec.choices).map(({ only: _, ...spec }) => spec);
      expect(asked, JSON.stringify(plan)).toEqual(settingsOf(plan, standIns).map(({ spec }) => spec));
    }
  });

  it("suggests settings that can be used for every plan that makes sense", () => {
    for (const plan of everyPlan.filter(isSensible)) {
      for (const [count, dim] of [[1, 8], [300, 384], [100_000, 384]]) {
        const settings = suggestedParams(own, count, dim, choicesFor(plan));
        expect(settings).toMatchObject(choicesFor(plan));
        expect(messages(own, settings, count, dim), JSON.stringify(settings)).toEqual([]);
      }
    }
  });

  it("is clusters of rounded vectors until something else is chosen", () => {
    const plan: Plan = { change: null, sort: "ivf", keep: "sq", visit: "scan" };
    expect(own.planOf({})).toEqual(plan);
    expect(suggestedParams(own, 2500, 384)).toMatchObject(choicesFor(plan));
    expect(own.build(stored, {}, 1).anatomy().plan).toEqual(plan);
  });

  it("gives up the cells for a graph, unless they were chosen too: then it says why that does not go", () => {
    expect(suggestedParams(own, 1000, 384, { visit: 1 })).toMatchObject({ sort: 0, visit: 1 });
    const both = suggestedParams(own, 1000, 384, { sort: 1, visit: 1 });
    expect(checkParams(own, both, 1000, 384)).toEqual([
      { key: "sort", message: "A graph links all passages in one pile, so it cannot be combined with cells. Leave out the cells, or leave out the graph." },
    ]);
  });

  it("takes the range of a setting from the part that is chosen", () => {
    expect(messages(own, { sort: 1, nlist: 2000 }, 5000)).toEqual(["Cells cannot be more than 1,024."]);
    expect(messages(own, { sort: 2, nlist: 2000 }, 5000)).toEqual([]);
    expect(messages(own, { sort: 2, nlist: 5000 }, 9000)).toEqual(["Cells cannot be more than 4,096."]);
    expect(messages(own, { sort: 3, nlist: 5, imi_bits: 2, nprobe: 16 })).toEqual([]);
    expect(messages(own, { sort: 3, nlist: 5, imi_bits: 2, nprobe: 17 })).toEqual(["Cells searched cannot be more than the number of cells, 16."]);
  });

  it("does not mind settings of parts that are not chosen, and says what is wrong with a choice", () => {
    const pile = { change: 0, sort: 0, keep: 1, visit: 0 };
    expect(messages(own, { ...pile, nlist: -5, lsh_bits: 7 })).toEqual([]);
    expect(suggestedParams(own, 1000, 384, { ...pile, nlist: 9 })).not.toHaveProperty("nlist");
    expect(messages(own, { ...pile, keep: 4 })).toEqual(["Short form must be one of these: Whole vectors, Rounded, Compressed, Signatures."]);
    // Built all the same it would be another index than was asked for, so it is not.
    const unknown = "Short form has no choice number 4. It has 4, counted from 0.";
    expect(() => own.build(stored, { ...pile, keep: 4 }, 1)).toThrow(unknown);
    expect(() => suggestedParams(own, 1000, 384, { ...pile, keep: 4 })).toThrow(unknown);
    expect(() => own.nameOf({ visit: 0.5 })).toThrow("Visit has no choice number 0.5.");
  });

  it("is called after its parts", () => {
    expect(own.nameOf(choicesFor({ change: "pca", sort: "ivf", keep: "sq", visit: "scan" }))).toBe("Fewer numbers + clusters + rounded");
    expect(own.nameOf(choicesFor({ change: null, sort: null, keep: null, visit: "scan" }))).toBe("Exact scan");
    for (const [kind, plan] of namedPlans) {
      expect(own.nameOf(choicesFor(plan))).toBe(recipe(kind).name);
      expect(recipe(kind).nameOf({})).toBe(recipe(kind).name);
    }
  });
});
