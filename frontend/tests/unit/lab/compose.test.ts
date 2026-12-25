import { describe, expect, it } from "vitest";
import { compose, inFaiss, problemsOf, settingsOf, type Parts } from "@/lib/lab/compose";
import { flat } from "@/lib/lab/flat";
import { ivf } from "@/lib/lab/ivf";
import { ivfpq } from "@/lib/lab/ivfpq";
import type { Plan } from "@/lib/lab/parts";
import { pq } from "@/lib/lab/pq";
import type { Hit, SearchStep, Vectors } from "@/lib/lab/types";
import { dot, row } from "@/lib/lab/vectors";
import { collection, exactHits, rowsOf, vectorsOf } from "./collection";
import { standIns } from "./standIns";

const { stored, questions } = collection(200, 24, 8, 1, 8);
const asked = rowsOf(questions);

const planOf = (chosen: Partial<Plan>): Plan => ({ change: null, sort: null, keep: null, visit: "scan", ...chosen });

type Given = { settings?: Record<string, number>; seed?: number; vectors?: Vectors; parts?: Parts; onProgress?: (done: number) => void };
const build = (chosen: Partial<Plan>, { settings = {}, seed = 1, vectors = stored, parts = standIns, onProgress }: Given = {}) =>
  compose({ kind: "custom", plan: planOf(chosen), parts }, vectors, settings, seed, onProgress);

const everyPlan = [null, "opq", "pca"].flatMap((change) => [null, "ivf", "ivfhnsw", "imi"].flatMap((sort) =>
  [null, "sq", "pq", "lsh"].flatMap((keep) => ["scan", "graph"].map((visit) => ({ change, sort, keep, visit }) as Plan)),
));
const named = (plans: Plan[]) => plans.map((plan) => [Object.values(plan).map((part) => part ?? "-").join(" "), plan] as const);
const sensible = everyPlan.filter((plan) => !(plan.sort && plan.visit === "graph"));

/** The same hits, with scores equal up to the rounding of a 32-bit number. */
function expectClose(hits: Hit[], expected: Hit[]): void {
  expect(hits.map((hit) => hit.id)).toEqual(expected.map((hit) => hit.id));
  hits.forEach((hit, i) => expect(hit.score).toBeCloseTo(expected[i].score, 5));
}

describe("an index put together from the parts of one the lab has", () => {
  it("is the exact scan when no part is chosen", () => {
    const index = build({});
    const scan = flat.build(stored, {}, 1);
    for (const question of asked) {
      expect(index.search(question, 10)).toEqual(scan.search(question, 10));
      expect(index.search(question, 10, { explain: true })).toEqual(scan.search(question, 10, { explain: true }));
    }
    expect(index).toMatchObject({ kind: "custom", params: {}, count: 200, dim: 24, bytes: 0, keepsVectors: true });
    expect(index.anatomy()).toEqual({ kind: "composed", plan: planOf({}), factory: "Flat", built: [], cells: null, graph: null });
  });

  it.each([
    [ivf, { sort: "ivf" }],
    [pq, { keep: "pq" }],
    [ivfpq, { sort: "ivf", keep: "pq" }],
  ] as const)("is the same as $name, down to the last digit", (recipe, chosen) => {
    for (const seed of [1, 7]) {
      for (const settings of [{}, { nlist: 5, nprobe: 3, m: 7, nbits: 5, rerank: 45 }] as Record<string, number>[]) {
        const index = build(chosen, { settings, seed });
        const same = recipe.build(stored, settings, seed);
        const { params, bytes, keepsVectors } = same;
        expect(index).toMatchObject({ params, bytes, keepsVectors });
        for (const question of asked) {
          for (const k of [1, 10, 500]) {
            expect(index.search(question, k)).toEqual(same.search(question, k));
            const options = { explain: true, nprobe: 4, rerank: 20 };
            expect(index.search(question, k, options)).toEqual(same.search(question, k, options));
          }
        }
      }
    }
  });
});

describe("what the stations hand on", () => {
  it("is the changed vectors, and the question is changed as they are", () => {
    const turned = build({ change: "opq" });
    for (const question of asked) expectClose(turned.search(question, 10).hits, exactHits(stored, question, 10));

    const settings = { pca_d: 8, nlist: 6, nprobe: 3, m: 4, nbits: 6, rerank: 0 };
    const index = build({ change: "pca", sort: "ivf", keep: "pq" }, { settings });
    const cut = { data: Float32Array.from(rowsOf(stored).flatMap((vector) => [...vector.subarray(0, 8)])), dim: 8, count: 200 };
    const same = ivfpq.build(cut, settings, 1);
    for (const question of asked) expect(index.search(question, 10)).toEqual(same.search(question.slice(0, 8), 10));
  });

  it("is a shortlist by scores that are not exact, and the last check goes back to the vectors of the passages", () => {
    const index = build({ change: "pca" }, { settings: { pca_d: 6, rerank: 30 } });
    for (const question of asked) {
      const byScore = index.search(question, 30, { rerank: 0 });
      for (const { id, score } of byScore.hits) expect(score).toBe(dot(question, 0, row(stored, id), 0, 6));
      const candidates = byScore.hits.map((hit) => hit.id);
      const { hits, compared, steps } = index.search(question, 5, { explain: true });
      expect(steps).toEqual([{ type: "codes", scanned: 200 }, { type: "rerank", candidates }]);
      expect(hits).toEqual(exactHits(stored, question, 200).filter(({ id }) => candidates.includes(id)).slice(0, 5));
      expect(compared).toBe(230);
    }
  });

  it("is the way to score a vector, for the graph that chooses which", () => {
    const graph = build({ keep: "sq", visit: "graph" }, { settings: { rerank: 0 } });
    const scan = build({ keep: "sq" }, { settings: { rerank: 0 } });
    for (const question of asked) expect(graph.search(question, 10)).toEqual(scan.search(question, 10));
  });

  it("is as many candidates of a graph as are asked for, re-checked or kept in view, whichever is the most", () => {
    const views: number[] = [];
    const hnsw: Parts["hnsw"] = {
      ...standIns.hnsw,
      build(...given) {
        const graph = standIns.hnsw.build(...given);
        return { ...graph, search: (score, ef, work, steps) => (views.push(ef), graph.search(score, ef, work, steps)) };
      },
    };
    const index = build({ keep: "sq", visit: "graph" }, { parts: { ...standIns, hnsw } });
    const [question] = asked;
    expect(index.search(question, 10, { efSearch: 5, rerank: 0 }).hits).toHaveLength(10);
    expect(index.search(question, 10, { efSearch: 5, rerank: 30 }).compared).toBe(230);
    expect(index.search(question, 10, { efSearch: 50, rerank: 30 }).compared).toBe(230);
    expect(index.search(question, 1e12, { rerank: 0 }).hits).toHaveLength(200);
    expect(views).toEqual([10, 30, 50, 200]);
  });
});

describe.each(named(sensible))("change, sort, keep, visit: %s", (_, plan) => {
  const parts = Object.entries({ ...plan, visit: plan.visit === "graph" ? "hnsw" : null }).filter(([, part]) => part);
  const exact = !plan.keep && plan.change !== "pca";
  /** Search settings that leave nothing out: every cell, and every score taken again from the vectors of the passages. */
  const everything = { nprobe: 64, rerank: 500 };
  const { stored, questions } = collection(90, 16, 5, 2, 4);
  const asked = rowsOf(questions);

  it("finds the true nearest when nothing is left out, and all there are when asked for more", () => {
    const index = build(plan, { vectors: stored });
    for (const question of asked) expectClose(index.search(question, 1e12, everything).hits, exactHits(stored, question, 90));
  });

  it("tells every step, and counts what was compared in each", () => {
    const index = build(plan, { vectors: stored, settings: { nlist: 7, nprobe: 2, rerank: 20 } });
    for (const question of asked) {
      const { steps = [], ...result } = index.search(question, 5, { explain: true });
      expect(index.search(question, 5)).toEqual(result);
      expect(index.search(question, 5)).not.toHaveProperty("steps");
      expect(steps.map(({ type }) => type)).toEqual([
        ...(plan.sort ? ["cells"] : []), ...(plan.visit === "graph" ? ["layer"] : []), ...(exact ? [] : ["codes", "rerank"]),
      ]);
      const step = <Type extends SearchStep["type"]>(type: Type) => steps.find((one): one is Extract<SearchStep, { type: Type }> => one.type === type);
      const { cells } = index.anatomy();
      const inReach = cells ? cells.cellOf.filter((cell) => step("cells")?.probed.includes(cell)).length : 90;
      expect(step("codes")?.scanned ?? inReach).toBe(inReach);
      expect(result.compared).toBe((cells?.nlist ?? 0) + inReach + (step("rerank")?.candidates.length ?? 0));
    }
  });

  it("says what each station did, and that adds up to what the index keeps", () => {
    const index = build(plan, { vectors: stored, settings: { rerank: 0 } });
    const { built } = index.anatomy();
    expect(built.map(({ station, part }) => [station, part])).toEqual(parts);
    for (const { ms } of built) expect(Number.isFinite(ms) && ms >= 0).toBe(true);
    expect(built.reduce((sum, { bytes }) => sum + bytes, 0)).toBe(index.bytes);
    // Changed vectors that are searched in are part of the index. The passages' own are not, wherever they are read.
    const changedOnes = 90 * 4 * (plan.change === "pca" ? 8 : 16);
    if (plan.change) expect(built[0].bytes >= changedOnes).toBe(!plan.keep);
    expect(index.keepsVectors).toBe(!plan.change && !plan.keep);
    expect(build(plan, { vectors: stored, settings: { rerank: 10 } }).keepsVectors).toBe(!exact || !plan.change);
  });

  it("is the same for the same seed", () => {
    const [first, second] = [3, 3].map((seed) => build(plan, { vectors: stored, seed }));
    const timeless = ({ built, ...rest }: ReturnType<typeof first.anatomy>) => ({ ...rest, built: built.map(({ bytes }) => bytes) });
    expect(timeless(second.anatomy())).toEqual(timeless(first.anatomy()));
    for (const question of asked) expect(second.search(question, 10)).toEqual(first.search(question, 10));
  });

  it("tells how far a build is, from 0 to 1 and never back, with every station moving it on", () => {
    const told: number[] = [];
    build(plan, { vectors: stored, onProgress: (done) => told.push(done) });
    expect(told).toEqual([...told].sort((a, b) => a - b));
    expect(told[0] ?? 0).toBeGreaterThanOrEqual(0);
    expect(told.at(-1)).toBe(parts.length ? 1 : undefined);
    expect(new Set(told).size).toBeGreaterThanOrEqual(parts.length);
  });

  it("works with one vector and with none, and refuses a question that is not as long as the vectors", () => {
    const one = vectorsOf([[3, 1, 0, 2, 5, 1, 2, 2]]);
    const [question] = rowsOf(vectorsOf([[1, 1, 1, 1, 1, 1, 1, 1]]));
    expectClose(build(plan, { vectors: one }).search(question, 3, everything).hits, exactHits(one, question, 3));
    const none = build(plan, { vectors: { data: new Float32Array(0), dim: 8, count: 0 } });
    expect(none.search(question, 3).hits).toEqual([]);
    expect(() => none.search(new Float32Array(9), 3)).toThrow("a query of 9 numbers cannot be compared with vectors of 8");
  });
});

describe("the settings of a plan", () => {
  const keys = (chosen: Partial<Plan>) => settingsOf(planOf(chosen), standIns).map(({ station, spec }) => `${station}: ${spec.key}`);

  it("stand in the order of the stations, each of them once, and the last check only where scores are not exact", () => {
    expect(keys({})).toEqual([]);
    expect(keys({ sort: "ivf" })).toEqual(["sort: nlist", "sort: nprobe"]);
    expect(keys({ change: "opq", sort: "ivf", keep: "pq" })).toEqual([
      "change: m", "change: opq_iters", "sort: nlist", "sort: nprobe", "keep: nbits", "null: rerank",
    ]);
    expect(keys({ change: "opq", visit: "graph" })).toEqual(["change: m", "change: opq_iters", "visit: M", "visit: efConstruction", "visit: efSearch"]);
    expect(keys({ change: "pca" })).toEqual(["change: pca_d", "null: rerank"]);
  });

  it("are suggested where none is given, kept within their range, and no more than there are numbers or different vectors", () => {
    expect(build({ keep: "pq" }).params).toEqual({ m: 3, nbits: 4 });
    expect(build({ keep: "pq" }, { settings: { m: 1000, nbits: -1 } }).params).toEqual({ m: 24, nbits: 4 });
    expect(build({ keep: "sq" }, { settings: { sq_bits: 5 } }).params).toEqual({ sq_bits: 6 });
    expect(build({ change: "opq", keep: "pq" }, { settings: { m: 30 } }).params).toEqual({ m: 24, opq_iters: 4, nbits: 4 });
    expect(build({ change: "pca", keep: "pq" }, { settings: { pca_d: 500 } }).params).toEqual({ pca_d: 24, m: 3, nbits: 4 });
    expect(build({ change: "pca", keep: "pq" }, { settings: { pca_d: 16 } }).params).toEqual({ pca_d: 16, m: 2, nbits: 4 }); // a third fewer parts for a third fewer numbers
    const copies = vectorsOf(Array.from({ length: 30 }, (_, i) => [1, i % 3, 0, 0]));
    expect(build({ sort: "ivf" }, { settings: { nlist: 9 }, vectors: copies }).params).toEqual({ nlist: 3 });
  });

  it("are those of the search before those of the build", () => {
    const usual = build({ sort: "ivf", keep: "sq" });
    const chosen = build({ sort: "ivf", keep: "sq" }, { settings: { nprobe: 2, rerank: 30 } });
    for (const question of asked) {
      expect(chosen.search(question, 10)).toEqual(usual.search(question, 10, { nprobe: 2, rerank: 30 }));
      expect(chosen.search(question, 10, { nprobe: 4, rerank: 0 })).toEqual(usual.search(question, 10, { nprobe: 4, rerank: 0 }));
      expect(chosen.search(question, 10, { rerank: 1e9 })).toEqual(usual.search(question, 10, { nprobe: 2, rerank: 500 }));
    }
  });
});

describe("a plan that makes no sense is refused", () => {
  it("when a graph is to visit cells", () => {
    const message = "A graph links all passages in one pile, so it cannot be combined with cells. Leave out the cells, or leave out the graph.";
    expect(() => build({ sort: "ivf", visit: "graph" })).toThrow(message);
    expect(problemsOf(planOf({ sort: "imi", visit: "graph" }), standIns, {}, 24)).toEqual([{ key: "sort", message }]);
  });

  it("when a vector is to be cut into more parts than the change leaves numbers", () => {
    const message = "Parts per vector cannot be more than the 8 numbers that Fewer numbers (PCA) leaves of a vector. Choose fewer parts, or keep more numbers.";
    expect(() => build({ change: "pca", keep: "pq" }, { settings: { pca_d: 8, m: 12 } })).toThrow(message);
    expect(build({ change: "pca", keep: "pq" }, { settings: { pca_d: 8, m: 8 } }).params.m).toBe(8);
    expect(build({ change: "pca", keep: "sq" }, { settings: { pca_d: 8, m: 12 } }).params).toEqual({ pca_d: 8, sq_bits: 4 }); // nothing is cut here
  });

  it("and settings that are not there yet are no problem", () => {
    for (const plan of sensible) expect(problemsOf(plan, standIns, {}, 24)).toEqual([]);
  });
});

describe("a build", () => {
  it("stops when its progress is told that nobody waits for it any more", () => {
    const stop = () => { throw new DOMException("stopped", "AbortError"); };
    expect(() => build({ sort: "ivf" }, { onProgress: stop })).toThrow("stopped");
  });

  it("gives a station that does more of the work more of the way", () => {
    let now = 0;
    /** How far a build is when each of its stations starts. */
    const startsWith = (vectors: Vectors) => {
      const starts: Record<string, number> = {};
      const noted = <Maker extends object>(id: string, maker: Maker, does: keyof Maker): Maker =>
        ({ ...maker, [does]: (...given: unknown[]) => ((starts[id] = now), (maker[does] as (...all: unknown[]) => unknown)(...given)) });
      const parts: Parts = {
        ...standIns,
        opq: noted("change", standIns.opq, "train"), sq: noted("keep", standIns.sq, "train"), hnsw: noted("visit", standIns.hnsw, "build"),
      };
      now = 0;
      build({ change: "opq", keep: "sq", visit: "graph" }, { vectors, parts, onProgress: (done) => (now = done) });
      return starts;
    };
    const many = startsWith(stored);
    expect(many.change).toBe(0);
    expect(many.keep).toBeGreaterThan(0.5); // finding a rotation takes longest, and rounding hardly any time
    expect(many.visit - many.keep).toBeLessThan(0.01);
    // A rotation takes about as long to find for a few vectors as for many. Linking them does not.
    const few = startsWith(collection(20, 24, 2, 1, 1).stored);
    expect(1 - few.visit).toBeLessThan((1 - many.visit) / 5);
  });

  it("counts learning a change as most of it, and then every vector that is changed", () => {
    const told: number[] = [];
    const { stored: many } = collection(3000, 2, 2, 1, 1);
    build({ change: "opq" }, { vectors: many, onProgress: (done) => told.push(done) });
    const [halfLearned, learned, ...changing] = told; // the stand-in tells of the half of its work and of the end
    expect(halfLearned).toBeCloseTo(learned / 2);
    expect(learned).toBeGreaterThan(0.5);
    expect(changing).toEqual([learned, expect.closeTo(learned + (1024 / 3000) * (1 - learned)), expect.closeTo(learned + (2048 / 3000) * (1 - learned)), 1]);
  });
});

describe("what was built, for drawing it", () => {
  it("is a copy: changing it does not change the index", () => {
    const index = build({ sort: "ivf", keep: "pq" });
    const before = asked.map((question) => index.search(question, 10));
    const untouched = structuredClone(index.anatomy());
    const { cells, plan, built } = index.anatomy();
    cells?.cellOf.fill(0);
    plan.keep = null;
    built[0].bytes = 0;
    expect(asked.map((question) => index.search(question, 10))).toEqual(before);
    expect(index.anatomy()).toEqual(untouched);
  });
});

describe("the same index in FAISS", () => {
  const settings = { m: 8, opq_iters: 4, pca_d: 16, nlist: 64, nprobe: 4, quantizer_M: 16, imi_bits: 5, sq_bits: 8, nbits: 8, lsh_bits: 256, M: 32, rerank: 0 };
  const inOrder = ({ change, sort, keep, visit }: Plan) => [change, sort, visit === "graph" ? "hnsw" : null, keep ?? "flat"].filter((part) => part !== null);
  const written: Record<string, string> = {
    opq: "OPQ8", pca: "PCA16", ivf: "IVF64", ivfhnsw: "IVF64_HNSW16", imi: "IMI2x5", hnsw: "HNSW32", sq: "SQ8", pq: "PQ8x8", lsh: "LSH256r", flat: "Flat",
  };

  it.each(named(everyPlan))("%s", (_, plan) => {
    const found = inFaiss(plan, standIns, settings, 24);
    if (plan.sort && plan.visit === "graph") {
      expect(found).toEqual({ factory: null, why: expect.stringContaining("cannot be combined with cells") });
    } else if (plan.keep === "lsh" && plan.sort) {
      expect(found).toEqual({ factory: null, why: "FAISS keeps signatures of this kind only in one pile, not behind cells." });
    } else if (plan.keep === "lsh" && plan.visit === "graph") {
      expect(found).toEqual({ factory: null, why: "FAISS keeps signatures of this kind only in one pile, not behind a graph." });
    } else {
      const string = inOrder(plan).map((part) => written[part]).join(",");
      expect(found).toEqual({ factory: string, why: null });
      const exact = !plan.keep && plan.change !== "pca";
      expect(inFaiss(plan, standIns, { ...settings, rerank: 50 }, 24).factory).toBe(exact ? string : `${string},Refine(Flat)`);
    }
  });

  it("does not exist where a vector would be cut into parts of different lengths", () => {
    const why = (chosen: Partial<Plan>, changes: Record<string, number>) => inFaiss(planOf(chosen), standIns, { ...settings, ...changes }, 24).why;
    const uneven = (numbers: number, pieces: number) =>
      `FAISS cuts a vector only into parts of the same length, and ${numbers} numbers cannot be cut into ${pieces} of those.`;
    expect(why({ keep: "pq" }, { m: 5 })).toBe(uneven(24, 5));
    expect(why({ change: "opq" }, { m: 5 })).toBe(uneven(24, 5));
    expect(why({ change: "pca", keep: "pq" }, { m: 6 })).toBe(uneven(16, 6));
    expect(why({ change: "pca", sort: "imi" }, { pca_d: 15 })).toBe(uneven(15, 2));
    expect(why({ change: "pca", keep: "sq" }, { m: 5, pca_d: 15 })).toBeNull();
  });

  it("is told with the settings the index ended up with", () => {
    const { factory } = build({ sort: "ivf", keep: "pq" }, { settings: { nlist: 5, m: 1000, nbits: 6, rerank: 10 } }).anatomy();
    expect(factory).toBe("IVF5,PQ24x6,Refine(Flat)");
    expect(build({ sort: "ivf", keep: "lsh" }).anatomy().factory).toBeNull();
  });
});
