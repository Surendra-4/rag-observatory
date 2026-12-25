import { describe, expect, it } from "vitest";
import { choicesFor } from "@/lib/lab/custom";
import { hnsw } from "@/lib/lab/hnsw";
import { PLANS, type Plan } from "@/lib/lab/parts";
import { COMPOSED } from "@/lib/lab/parts/registry";
import { checkParams, suggestedParams } from "@/lib/lab/recipes";
import type { Hit, SearchStep, Vectors } from "@/lib/lab/types";
import { collection, exactHits, rowsOf, vectorsOf } from "./collection";

const own = COMPOSED.at(-1)!;
const everyPlan = [null, "opq", "pca"].flatMap((change) => [null, "ivf", "ivfhnsw", "imi"].flatMap((sort) =>
  [null, "sq", "pq", "lsh"].flatMap((keep) => ["scan", "graph"].map((visit) => ({ change, sort, keep, visit }) as Plan)),
)).filter((plan) => !(plan.sort && plan.visit === "graph"));
const { stored, questions } = collection(300, 24, 10, 1, 4);
const asked = rowsOf(questions);
/** Search settings that leave nothing out: every cell, the whole graph, and every score taken again from the vectors. */
const everything = { nprobe: 65_536, rerank: 500, efSearch: 1000, quantizer_efSearch: 1000 };

function expectClose(hits: Hit[], expected: Hit[]): void {
  expect(hits.map((hit) => hit.id)).toEqual(expected.map((hit) => hit.id));
  hits.forEach((hit, i) => expect(hit.score).toBeCloseTo(expected[i].score, 5));
}

describe.each(everyPlan.map((plan) => [own.nameOf(choicesFor(plan)), plan] as const))("%s", (_, plan) => {
  const build = (vectors: Vectors = stored, more: Record<string, number> = {}) => own.build(vectors, { ...choicesFor(plan), ...more }, 1);

  it("finds the true nearest when nothing is left out", () => {
    const index = build();
    for (const question of asked) expectClose(index.search(question, 1e12, everything).hits, exactHits(stored, question, 300));
    const one = vectorsOf([[3, 1, 0, 2, 5, 1, 2, 2]]);
    const [question] = rowsOf(vectorsOf([[1, 1, 1, 1, 1, 1, 1, 1]]));
    expectClose(build(one).search(question, 3, everything).hits, exactHits(one, question, 3));
    expect(build({ data: new Float32Array(0), dim: 8, count: 0 }).search(question, 3, { explain: true }).hits).toEqual([]);
  });

  it("counts every comparison, whether it tells its steps or not", () => {
    const index = build(stored, { rerank: 20 });
    const { cells } = index.anatomy();
    for (const question of asked) {
      const { steps = [], ...result } = index.search(question, 5, { explain: true });
      expect(index.search(question, 5)).toEqual(result);
      const step = <Type extends SearchStep["type"]>(type: Type) => steps.find((one): one is Extract<SearchStep, { type: Type }> => one.type === type);
      const inReach = cells?.cellOf.filter((cell) => step("cells")?.probed.includes(cell)).length;
      if (!cells || !inReach) continue;
      const others = result.compared - inReach - (step("rerank")?.candidates.length ?? 0);
      expect(others).toBeGreaterThan(0); // the centres it compared the question with
      expect(others).toBeLessThanOrEqual(cells.nlist);
    }
  });

  it("is suggested settings that can be used, whatever the number of passages", () => {
    for (const [count, dim] of [[1, 8], [300, 384], [3000, 768], [100_000, 384]]) {
      const settings = suggestedParams(own, count, dim, choicesFor(plan));
      expect(checkParams(own, settings, count, dim), JSON.stringify(settings)).toEqual([]);
    }
  });
});

it("a graph over whole vectors is the recipe called Graph", () => {
  const settings = { M: 6, efConstruction: 40, efSearch: 30 };
  const index = own.build(stored, { ...choicesFor({ change: null, sort: null, keep: null, visit: "graph" }), ...settings }, 4);
  const same = hnsw.build(stored, settings, 4);
  for (const question of asked) expect(index.search(question, 10, { explain: true })).toEqual(same.search(question, 10, { explain: true }));
  expect(index.bytes).toBe(same.bytes);
});

it("a named kind is called what its parts are called", () => {
  const names = Object.fromEntries(Object.entries(PLANS).map(([kind, plan]) => [kind, own.nameOf(choicesFor(plan))]));
  expect(names).toEqual(Object.fromEntries(COMPOSED.filter(({ kind }) => kind !== "custom").map(({ kind, name }) => [kind, name])));
});
