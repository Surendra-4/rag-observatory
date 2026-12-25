import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trueNearest } from "@/lib/lab/bench";
import { createLab, type Lab } from "@/lib/lab/client";
import { flat } from "@/lib/lab/flat";
import { placeOnMap, project2d } from "@/lib/lab/pca";
import { RECIPES } from "@/lib/lab/recipes";
import { clusteredVectors, queriesNear } from "@/lib/lab/synthetic";
import type { Anatomy, IndexKind, Recipe, SearchOptions, Vectors } from "@/lib/lab/types";
import { row } from "@/lib/lab/vectors";
import { anywhere } from "./anywhere";
import { ChannelWorker } from "./channelWorker";

/** What goes on while vectors are made up. */
const making = vi.hoisted(() => ({ whileMaking: () => {} }));
vi.mock("@/lib/lab/synthetic", async (original) => {
  const real = await original<typeof import("@/lib/lab/synthetic")>();
  return { ...real, clusteredVectors: (...how: Parameters<typeof clusteredVectors>) => { making.whileMaking(); return real.clusteredVectors(...how); } };
});

/** What the recipe below was asked to do, in order: "build 5" for a build with 5 cells, "search" for a search. */
let events: string[] = [];
/** The settings its builds came with. */
let given: Record<string, number>[] = [];
/** The settings its searches came with. */
let asked: (SearchOptions | undefined)[] = [];
/** What goes on in the middle of its builds. */
let whileBuilding: (report: (done: number) => void) => void = () => {};
/** How many cells it ends up with, where that is not what was asked for. */
let cellsInTheEnd: number | undefined;

/** An exact scan with settings, which can be watched and disturbed. */
const clusters: Recipe = {
  kind: "ivf",
  name: "Clusters",
  params: [
    { key: "nlist", label: "Cells", when: "build", min: 1, max: 64, step: 1, default: 16 },
    { key: "nprobe", label: "Cells searched", when: "search", min: 1, max: 64, step: 1, default: 8 },
  ],
  build(vectors, params, seed, onProgress) {
    events.push(`build ${params.nlist}`);
    given.push(params);
    whileBuilding(onProgress ?? (() => {}));
    const exact = flat.build(vectors, {}, 0);
    const cellOf = new Int32Array(vectors.count).fill(seed);
    return {
      ...exact,
      kind: "ivf",
      params: { nlist: cellsInTheEnd ?? params.nlist, nprobe: 8 }, // names a search setting too, which must not get in the way of a search
      bytes: 4 * vectors.count,
      search(query, k, options) {
        events.push("search");
        asked.push(options);
        return { ...exact.search(query, k), steps: options?.explain ? [{ type: "cells", probed: [2, 0] }] : undefined };
      },
      anatomy: () => ({ kind: "ivf", nlist: params.nlist, centroids: new Float32Array(8), cellOf: cellOf.slice() }),
    };
  },
};

const vectors = anywhere(300, 8, 1);
const questions = anywhere(4, 8, 2);
const question = row(questions, 0);
const aborted = { name: "AbortError" };
const offered = [...RECIPES];
let lab: Lab;

beforeEach(() => {
  (RECIPES as Recipe[]).splice(0, RECIPES.length, flat, clusters);
  events = [];
  given = [];
  asked = [];
  whileBuilding = () => {};
  making.whileMaking = () => {};
  cellsInTheEnd = undefined;
  ChannelWorker.made = [];
  ChannelWorker.mood = "works";
  lab = createLab();
});

afterEach(() => {
  lab.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  (RECIPES as Recipe[]).splice(0, RECIPES.length, ...offered);
});

describe.each([["on the page's own thread", false], ["in workers", true]])("the lab %s", (_, workers) => {
  beforeEach(async () => {
    if (workers) vi.stubGlobal("Worker", ChannelWorker);
    await lab.load(vectors);
    expect(ChannelWorker.made).toHaveLength(workers ? 1 : 0);
  });

  it("says where it works, so that a page can warn before it stands still", async () => {
    expect(lab.onPageThread).toBe(!workers);
    await lab.build({ kind: "ivf" });
    expect(lab.onPageThread).toBe(!workers);
    // A browser without workers has nothing wrong with it.
    expect(lab.workerProblem).toBeNull();
  });

  it("refuses passages with a number missing, which no search could ever find", async () => {
    const holed = { ...vectors, data: vectors.data.slice() };
    holed.data[11] = NaN;
    await expect(lab.load(holed)).rejects.toThrow("The vectors of your passages did not arrive whole. Load them again.");
  });

  it("refuses a setting that is no number and a choice there is not, instead of building something else", async () => {
    await expect(lab.build({ kind: "ivf", params: { nlist: NaN } })).rejects.toThrow("Cells must be a number.");
    await expect(lab.build({ kind: "custom", params: { keep: 9 } })).rejects.toThrow("Short form has no choice number 9.");
    const index = await lab.build({ kind: "ivf" });
    await expect(lab.search(index.id, row(questions, 0), 3, { nprobe: NaN })).rejects.toThrow("Cells searched must be a number.");
  });

  it("gives the answers of the code underneath", async () => {
    const exact = flat.build(vectors, {}, 0);
    const each = Array.from({ length: questions.count }, (_, i) => row(questions, i));

    const index = await lab.build({ kind: "flat" });
    expect(index).toEqual({
      id: index.id, kind: "flat", params: {}, settings: {}, seed: 1, count: 300, dim: 8, bytes: 0, keepsVectors: true, buildMs: expect.any(Number),
    });
    for (const one of each) expect(await lab.search(index.id, one, 10)).toEqual(exact.search(one, 10));
    const truth = await lab.trueHits(questions, 10);
    expect(truth).toEqual(each.map((one) => trueNearest(exact, one, 10)));
    expect(await lab.anatomy(index.id)).toEqual(exact.anatomy());
    const result = await lab.benchmark(index.id, { questions, truth, k: 10 });
    expect(result).toMatchObject({ recall: 1, recallPerQuestion: [1, 1, 1, 1], compared: 300, comparedShare: 1, settings: {} });
  });

  it("leaves the page's own vectors where they are, also when it is handed a window on them", async () => {
    const before = vectors.data.slice();
    const index = await lab.build({ kind: "flat" });
    await lab.search(index.id, row(vectors, 3), 5);
    const some: Vectors = { data: vectors.data.subarray(0, 16), dim: 8, count: 2 };
    await lab.benchmark(index.id, { questions: some, truth: await lab.trueHits(some, 5), k: 5 });
    expect(vectors.data).toEqual(before);
  });

  it("builds over vectors of its own, which the page cannot spoil afterwards", async () => {
    const mine = { ...vectors, data: vectors.data.slice() };
    await lab.load(mine);
    const index = await lab.build({ kind: "flat" });
    mine.data.fill(0);
    expect(await lab.search(index.id, question, 5)).toEqual(flat.build(vectors, {}, 0).search(question, 5));
    expect(await lab.trueHits(questions, 5)).toEqual([0, 1, 2, 3].map((i) => flat.build(vectors, {}, 0).search(row(questions, i), 5).hits));
  });

  it("builds with the settings and the seed asked for, and what it suggests for the rest", async () => {
    expect(await lab.build({ kind: "ivf", params: { nlist: 5 }, seed: 7 })).toMatchObject({ seed: 7, bytes: 1200, settings: { nprobe: 5 } });
    expect(await lab.build({ kind: "ivf" })).toMatchObject({ settings: { nprobe: 8 } });
    // The search settings go along: whether a compressed index has to keep the vectors depends on them.
    expect(given).toEqual([{ nlist: 5, nprobe: 5 }, { nlist: 16, nprobe: 8 }]);
  });

  it("searches and measures with the settings an index was built with, unless it is given others", async () => {
    const index = await lab.build({ kind: "ivf", params: { nlist: 5, nprobe: 3 } });
    expect(index.settings).toEqual({ nprobe: 3 });
    await lab.search(index.id, question, 3);
    await lab.search(index.id, question, 3, { nprobe: 2 });
    await lab.search(index.id, question, 3, { nprobe: undefined });
    await lab.search(index.id, question, 3, { nprobe: 1, nlist: 60 });
    expect(asked).toEqual([{ nprobe: 3 }, { nprobe: 2 }, { nprobe: 3 }, { nprobe: 1 }]);

    asked = [];
    const truth = await lab.trueHits(questions, 3);
    expect((await lab.benchmark(index.id, { questions, truth, k: 3 })).settings).toEqual({ nprobe: 3 });
    expect((await lab.benchmark(index.id, { questions, truth, k: 3, settings: { nprobe: 2 } })).settings).toEqual({ nprobe: 2 });
    expect([...new Set(asked.map((options) => options?.nprobe))]).toEqual([3, 2]);
  });

  it("goes by the index as it turned out, which can have fewer cells than were asked for", async () => {
    cellsInTheEnd = 3;
    const index = await lab.build({ kind: "ivf", params: { nlist: 5, nprobe: 4 } });
    expect(index).toMatchObject({ params: { nlist: 3 }, settings: { nprobe: 3 } });
    await lab.search(index.id, question, 3);
    expect(asked).toEqual([{ nprobe: 3 }]);
    await expect(lab.search(index.id, question, 3, { nprobe: 4 })).rejects.toThrow("Cells searched cannot be more than the number of cells, 3.");
  });

  it("holds nothing against a search that is about the index and not about the search", async () => {
    cellsInTheEnd = 70; // more than anyone may ask for
    const index = await lab.build({ kind: "ivf", params: { nlist: 5 } });
    await lab.search(index.id, question, 3, { nprobe: 60 });
    expect(asked).toEqual([{ nprobe: 60 }]);
  });

  it("brings back the steps of a search when they are asked for", async () => {
    const index = await lab.build({ kind: "ivf" });
    expect((await lab.search(index.id, question, 3)).steps).toBeUndefined();
    expect((await lab.search(index.id, question, 3, { explain: true })).steps).toEqual([{ type: "cells", probed: [2, 0] }]);
  });

  it("hands out a copy of what was built, so that drawing it cannot harm the index", async () => {
    const index = await lab.build({ kind: "ivf", params: { nlist: 5 }, seed: 3 });
    const anatomy = (await lab.anatomy(index.id)) as Extract<Anatomy, { kind: "ivf" }>;
    expect(anatomy.cellOf).toEqual(new Int32Array(300).fill(3));
    anatomy.cellOf.fill(9);
    expect(await lab.anatomy(index.id)).toEqual({ kind: "ivf", nlist: 5, centroids: new Float32Array(8), cellOf: new Int32Array(300).fill(3) });
  });

  it("draws the map of the vectors where they already are, and a question can be placed on it", async () => {
    const map = await lab.project();
    expect(map).toEqual(project2d(vectors, 1));
    expect(placeOnMap(map, question)).toEqual(placeOnMap(project2d(vectors, 1), question));
    expect(ChannelWorker.made.map((worker) => worker.moved)).toEqual(workers ? [[300 * 8 * 4]] : []);
  });

  it("makes up vectors for a stress test where they are needed, without sending them", async () => {
    const old = await lab.build({ kind: "flat" });
    const nearby = await lab.loadMadeUp({ count: 500, dim: 8, clusters: 5, seed: 2, questions: 6 });
    await expect(lab.search(old.id, question, 3)).rejects.toThrow("This index is no longer here.");

    const madeUp = clusteredVectors(500, 8, 5, 2);
    const exact = flat.build(madeUp, {}, 0);
    expect(nearby).toEqual(queriesNear(madeUp, 6, 2));
    const index = await lab.build({ kind: "ivf" });
    expect(index).toMatchObject({ count: 500, dim: 8 });
    expect((await lab.search(index.id, question, 5)).hits).toEqual(exact.search(question, 5).hits);
    expect(await lab.trueHits(nearby, 5)).toEqual([0, 1, 2, 3, 4, 5].map((i) => exact.search(row(nearby, i), 5).hits));
    expect(await lab.project()).toEqual(project2d(madeUp, 1));
    // All that went over since: six questions to the exact scan, and one to the index.
    expect(ChannelWorker.made.slice(2).map((worker) => worker.moved)).toEqual(workers ? [[6 * 8 * 4], [8 * 4]] : []);
  });

  it("does not count the making of vectors as time to build", async () => {
    // A clock that goes on only while something is made or built, so that no other work on this machine counts.
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    making.whileMaking = () => { now += 5000; };
    whileBuilding = () => { now += 40; };
    await lab.loadMadeUp({ count: 50, dim: 8, clusters: 5, seed: 1, questions: 1 });
    expect((await lab.build({ kind: "ivf" })).buildMs).toBe(40);
    expect(now).toBe(10_040);
  });

  it("says how far a build is, but not a thousand times", async () => {
    whileBuilding = (report) => { for (let i = 1; i <= 1000; i++) report(i / 1000); };
    const told: number[] = [];
    await lab.build({ kind: "ivf" }, { onProgress: (done) => told.push(done) });
    expect(told[0]).toBe(0);
    expect(told.length).toBeLessThan(10);

    whileBuilding = (report) => { for (let i = 1; i <= 4; i++) { spend(60); report(i / 4); } };
    const slowly: number[] = [];
    await lab.build({ kind: "ivf" }, { onProgress: (done) => slowly.push(done) });
    expect(slowly).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });

  it("does one build or benchmark at a time, in the order they were asked for", async () => {
    const index = await lab.build({ kind: "ivf", params: { nlist: 1 } });
    const truth = await lab.trueHits(questions, 3);
    events = [];
    await Promise.all([
      lab.benchmark(index.id, { questions, truth, k: 3 }),
      lab.build({ kind: "ivf", params: { nlist: 2 } }),
      lab.build({ kind: "ivf", params: { nlist: 3 } }),
    ]);
    expect(events.indexOf("build 2")).toBe(events.lastIndexOf("search") + 1);
    expect(events.slice(-2)).toEqual(["build 2", "build 3"]);
  });

  it("does so across labs too, so that a stress test does not spoil the times of the others", async () => {
    const stress = createLab();
    await stress.loadMadeUp({ count: 50, dim: 8, clusters: 2, seed: 1, questions: 1 });
    const index = await lab.build({ kind: "ivf" });
    const truth = await lab.trueHits(questions, 3);
    await Promise.all([lab.benchmark(index.id, { questions, truth, k: 3 }), stress.build({ kind: "ivf", params: { nlist: 2 } })]);
    expect(events.at(-1)).toBe("build 2");
    stress.close();
  });

  it("keeps the rest of what a stress test asks for out of a benchmark too: its vectors, its map and its true nearest", async () => {
    const stress = createLab();
    const index = await lab.build({ kind: "ivf" });
    const truth = await lab.trueHits(questions, 3);
    events = [];
    making.whileMaking = () => { events.push("make"); };
    const told: number[] = [];
    const run = { onProgress: (done: number) => { told.push(done); } };
    const measuring = lab.benchmark(index.id, { questions, truth, k: 3 });
    const nearby = await stress.loadMadeUp({ count: 50, dim: 8, clusters: 2, seed: 1, questions: 2 }, run);
    await measuring;
    expect(events.indexOf("make")).toBe(events.lastIndexOf("search") + 1);
    expect(told).toEqual([0]); // that its turn has come

    const order: string[] = [];
    const after = (what: string) => () => { order.push(what); };
    await Promise.all([
      lab.benchmark(index.id, { questions, truth, k: 3 }).then(after("measured")),
      stress.project().then(after("map")),
      stress.trueHits(nearby, 3, run).then(after("truth")),
    ]);
    expect(order).toEqual(["measured", "map", "truth"]);
    expect(told).toEqual([0, 0]);
    stress.close();
  });

  it("has the exact scan over your passages at once, whatever else goes on: there is nothing to build", async () => {
    const index = await lab.build({ kind: "ivf" });
    const many = anywhere(150, 8, 4); // enough to be busy with for a second
    const truth = await lab.trueHits(many, 3);
    const stop = new AbortController();
    let over = false;
    const measuring = lab.benchmark(index.id, { questions: many, truth, k: 3 }, { signal: stop.signal }).finally(() => { over = true; });
    const other = createLab();
    await other.load(vectors);
    expect(await other.build({ kind: "flat" })).toMatchObject({ kind: "flat", count: 300 });
    expect(over).toBe(false);
    stop.abort();
    await expect(measuring).rejects.toMatchObject(aborted);
    other.close();
  });

  it("lets go of one that is stopped while it waits, without letting the next overtake those before it", async () => {
    const index = await lab.build({ kind: "ivf", params: { nlist: 1 } });
    const truth = await lab.trueHits(questions, 3);
    const stop = new AbortController();
    let measured = false;
    const first = lab.benchmark(index.id, { questions, truth, k: 3 }).then(() => { measured = true; });
    const second = lab.build({ kind: "ivf", params: { nlist: 2 } }, { signal: stop.signal });
    const third = lab.build({ kind: "ivf", params: { nlist: 3 } });
    stop.abort();
    await expect(second).rejects.toMatchObject(aborted);
    expect(measured).toBe(false);

    await Promise.all([first, third]);
    expect(events).not.toContain("build 2");
    expect(events.indexOf("build 3")).toBeGreaterThan(events.lastIndexOf("search"));
  });

  it("does not begin what was stopped before it was asked for", async () => {
    await expect(lab.build({ kind: "ivf" }, { signal: AbortSignal.abort() })).rejects.toMatchObject(aborted);
    await lab.build({ kind: "ivf", params: { nlist: 3 } });
    expect(events).toEqual(["build 3"]);
  });

  it("stops a benchmark when it is asked to, and keeps the index", async () => {
    const index = await lab.build({ kind: "ivf" });
    const many = anywhere(150, 8, 4); // enough to be busy with for a second
    const truth = await lab.trueHits(many, 3);
    const stop = new AbortController();
    const told: number[] = [];
    const run = { signal: stop.signal, onProgress: (done: number) => { told.push(done); if (done > 0) stop.abort(); } };
    await expect(lab.benchmark(index.id, { questions: many, truth, k: 3 }, run)).rejects.toMatchObject(aborted);

    await new Promise((resolve) => setTimeout(resolve, 80));
    const searches = asked.length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(asked).toHaveLength(searches);
    expect(told).toHaveLength(2);
    expect((await lab.search(index.id, question, 3)).hits).toHaveLength(3);
  });

  it("lets go of an index and of what it was doing, and of nothing else", async () => {
    const [kept, dropped] = [await lab.build({ kind: "flat" }), await lab.build({ kind: "ivf" })];
    const truth = await lab.trueHits(questions, 3);
    const measuring = lab.benchmark(dropped.id, { questions, truth, k: 3 });
    lab.drop(dropped.id);
    await expect(measuring).rejects.toMatchObject(aborted);
    await expect(lab.search(dropped.id, question, 3)).rejects.toThrow("This index is no longer here. Build it again.");

    expect((await lab.search(kept.id, question, 3)).hits).toHaveLength(3);
    await expect(lab.benchmark(kept.id, { questions, truth, k: 3 })).resolves.toMatchObject({ recall: 1 });
    expect(ChannelWorker.made.map((worker) => worker.ended)).toEqual(workers ? [false, false, true] : []);
  });

  it("starts afresh with other vectors: what was built over the old ones goes, and so does work on them", async () => {
    const old = await lab.build({ kind: "flat" });
    const building = lab.build({ kind: "ivf" });
    const loading = lab.load(anywhere(20, 4, 3));
    await expect(building).rejects.toMatchObject(aborted);
    await loading;
    await expect(lab.search(old.id, question, 3)).rejects.toThrow("This index is no longer here.");
    expect(await lab.build({ kind: "flat" })).toMatchObject({ count: 20, dim: 4 });
    expect(ChannelWorker.made.map((worker) => worker.ended)).toEqual(workers ? [true, true, true, false, false] : []);
  });

  it("can be put to work as soon as it is given vectors, without waiting for it", async () => {
    const few = anywhere(20, 8, 3);
    const loading = lab.load(few);
    const [index, truth, map] = await Promise.all([lab.build({ kind: "flat" }), lab.trueHits(questions, 2), lab.project()]);
    expect(index).toMatchObject({ count: 20 });
    expect(truth).toHaveLength(4);
    expect(map).toEqual(project2d(few, 1));
    await loading;
  });

  it("can be closed, and used again after another load", async () => {
    const index = await lab.build({ kind: "flat" });
    lab.close();
    await expect(lab.build({ kind: "flat" })).rejects.toThrow("Load your passages first.");
    await expect(lab.trueHits(questions, 3)).rejects.toThrow("Load your passages first.");
    await expect(lab.project()).rejects.toThrow("Load your passages first.");
    await expect(lab.anatomy(index.id)).rejects.toThrow("This index is no longer here.");
    expect(ChannelWorker.made.every((worker) => worker.ended)).toBe(true);

    await lab.load(vectors);
    expect(await lab.build({ kind: "flat" })).toMatchObject({ count: 300 });
  });

  it("can be closed while it is still loading", async () => {
    const loading = lab.load(vectors);
    lab.close();
    await expect(loading).rejects.toMatchObject(aborted);
    const making = lab.loadMadeUp({ count: 50, dim: 8, clusters: 2, seed: 1, questions: 1 });
    lab.close();
    await expect(making).rejects.toMatchObject(aborted);
    expect(ChannelWorker.made.every((worker) => worker.ended)).toBe(true);
  });

  it("says in plain words what is wrong with what it is asked", async () => {
    const { id } = await lab.build({ kind: "ivf", params: { nlist: 5 } });
    const truth = await lab.trueHits(questions, 3);
    const none = anywhere(0, 8, 1);
    const wrong: [Promise<unknown>, string][] = [
      [lab.build({ kind: "nope" as IndexKind }), "The lab has no recipe called “nope”."],
      [lab.build({ kind: "ivf", params: { nlist: 0, nprobe: 65 } }), "Cells cannot be less than 1. Cells searched cannot be more than 64."],
      [lab.search(id, question, 3, { nprobe: 6 }), "Cells searched cannot be more than the number of cells, 5."],
      [lab.search(id, question, 3, { nprob: 1 }), "Clusters has no setting called “nprob”."],
      [lab.search(id, question.slice(0, 4), 3), "This question has 4 numbers and your passages have 8. Both must come from the same embedding model."],
      [lab.search(id, question, 0), "Ask for at least 1 passage."],
      [lab.trueHits(anywhere(1, 4, 1), 3), "This question has 4 numbers and your passages have 8. Both must come from the same embedding model."],
      [lab.trueHits(questions, 2.5), "Ask for at least 1 passage."],
      [lab.benchmark(id, { questions: none, truth: [], k: 3 }), "Choose at least one question to measure with."],
      [lab.benchmark(id, { questions, truth: truth.slice(1), k: 3 }), "These are not the true nearest 3 of these questions. Find them first."],
      [lab.benchmark(id, { questions, truth, k: 10 }), "These are not the true nearest 10 of these questions. Find them first."],
      [lab.benchmark(id, { questions, truth, k: 3, settings: { nprobe: 6 } }), "Cells searched cannot be more than the number of cells, 5."],
    ];
    const outcomes = await Promise.allSettled(wrong.map(([promise]) => promise));
    expect(outcomes.map((outcome) => (outcome.status === "rejected" ? outcome.reason.message : "nothing"))).toEqual(wrong.map(([, message]) => message));

    await expect(lab.load(none)).rejects.toThrow("There are no passages to build an index over.");
    await expect(lab.load({ ...vectors, count: 301 })).rejects.toThrow("The vectors of your passages did not arrive whole. Load them again.");
    for (const wrongly of [{ count: NaN }, { dim: 0 }, { clusters: 2.5 }]) {
      const making = lab.loadMadeUp({ count: 50, dim: 8, clusters: 2, seed: 1, questions: 1, ...wrongly });
      await expect(making).rejects.toThrow("Made-up vectors need at least 1 vector, 1 number in each and 1 group.");
    }
  });

  it("says in plain words when a build fails, and goes on with the next", async () => {
    whileBuilding = () => { throw new TypeError("x is not a function"); };
    await expect(lab.build({ kind: "ivf" })).rejects.toThrow("The lab could not finish this: x is not a function.");
    whileBuilding = () => { throw new RangeError("Array buffer allocation failed"); };
    await expect(lab.build({ kind: "ivf" })).rejects.toThrow("This device does not have enough memory for that. Try fewer passages or smaller settings.");
    whileBuilding = () => {};
    expect(await lab.build({ kind: "ivf" })).toMatchObject({ kind: "ivf" });
    expect(ChannelWorker.made.map((worker) => worker.ended)).toEqual(workers ? [false, true, true, false] : []);
  });
});

/** Keeps the thread busy, as a build does. */
function spend(ms: number): void {
  const start = performance.now();
  while (performance.now() - start < ms);
}

describe("a build on the page's own thread", () => {
  beforeEach(() => lab.load(vectors));

  it("leaves the page time to draw that it has begun", async () => {
    whileBuilding = () => { events.push("busy"); };
    await lab.build({ kind: "ivf", params: { nlist: 2 } }, { onProgress: () => setTimeout(() => events.push("drawn"), 17) });
    expect(events).toEqual(["drawn", "build 2", "busy"]);
  });

  it("does not begin any more once it is stopped in that time", async () => {
    const stop = new AbortController();
    const building = lab.build({ kind: "ivf" }, { signal: stop.signal, onProgress: () => stop.abort() });
    await expect(building).rejects.toMatchObject(aborted);
    await lab.build({ kind: "ivf", params: { nlist: 2 } });
    expect(events).toEqual(["build 2"]);
  });

  it("ends at its next progress once it is stopped", async () => {
    let reports = 0;
    whileBuilding = (report) => { for (reports = 1; reports <= 100; reports++) { spend(10); report(reports / 100); } };
    const stop = new AbortController();
    const run = { signal: stop.signal, onProgress: (done: number) => { if (done > 0) stop.abort(); } };
    await expect(lab.build({ kind: "ivf" }, run)).rejects.toMatchObject(aborted);
    expect(reports).toBeLessThan(20);

    whileBuilding = () => {};
    expect(await lab.build({ kind: "ivf" })).toMatchObject({ kind: "ivf" });
  });
});

describe("the lab's workers", () => {
  beforeEach(() => vi.stubGlobal("Worker", ChannelWorker));
  const latest = () => ChannelWorker.made.at(-1)!;

  it("are only started for vectors, and get those without another copy, and nothing that lies beside them", async () => {
    expect(ChannelWorker.made).toEqual([]);
    const data = new Float32Array(5000);
    data.set(vectors.data);
    await lab.load({ ...vectors, data });
    const index = await lab.build({ kind: "flat" });
    await lab.search(index.id, question, 3);
    expect(ChannelWorker.made.map((worker) => worker.moved)).toEqual([[300 * 8 * 4], [300 * 8 * 4, 8 * 4]]);
  });

  it("stop a build by ending, whatever it is in the middle of, while the other indexes go on answering", async () => {
    await lab.load(vectors);
    const other = await lab.build({ kind: "flat" });
    ChannelWorker.mood = "hangs";
    const stop = new AbortController();
    const building = lab.build({ kind: "ivf" }, { signal: stop.signal });
    expect((await lab.search(other.id, question, 3)).hits).toHaveLength(3);
    const stuck = latest();
    stop.abort();
    await expect(building).rejects.toMatchObject(aborted);
    expect(stuck.ended).toBe(true);

    ChannelWorker.mood = "works";
    expect(await lab.build({ kind: "ivf" })).toMatchObject({ kind: "ivf" });
    expect((await lab.search(other.id, question, 3)).hits).toHaveLength(3);
  });

  it("can be stopped before they have started, and hold up nobody", async () => {
    await lab.load(vectors);
    ChannelWorker.mood = "never starts";
    const stop = new AbortController();
    const building = lab.build({ kind: "ivf" }, { signal: stop.signal });
    stop.abort();
    await expect(building).rejects.toMatchObject(aborted);
    expect(latest().ended).toBe(true);

    ChannelWorker.mood = "works";
    expect(await lab.build({ kind: "ivf" })).toMatchObject({ kind: "ivf" });
  });

  it("are done without when their script does not load, and the console and the lab say so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    ChannelWorker.mood = "does not load";
    await lab.load(vectors);
    expect(lab.workerProblem).toMatch(/^The part of this page that builds indexes in the background did not start\./);
    const index = await lab.build({ kind: "flat" });
    expect((await lab.search(index.id, question, 3)).hits).toEqual(flat.build(vectors, {}, 0).search(question, 3).hits);
    expect(ChannelWorker.made.map((worker) => [worker.ended, worker.moved])).toEqual([[true, []], [true, []]]);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toBe("The index lab works on the page's own thread, because its worker did not start.");
  });

  it("are done without when the browser refuses to make one, and the console says why", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const refusal = new Error("refused by the security policy");
    vi.stubGlobal("Worker", class { constructor() { throw refusal; } });
    await lab.load(vectors);
    expect(lab.onPageThread).toBe(true);
    expect(lab.workerProblem).not.toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.any(String), refusal);
  });

  it("run the script that the lab names", async () => {
    // A worker as a browser makes it: the script at that address, in a scope of its own. No other test would miss the file.
    vi.stubGlobal("Worker", class {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      onerror: ((why: unknown) => void) | null = null;
      private readonly scope = {
        onmessage: null as ((event: { data: unknown }) => void) | null,
        postMessage: (data: unknown) => { this.onmessage?.({ data: structuredClone(data) }); },
      };
      constructor(address: URL) {
        vi.resetModules();
        vi.stubGlobal("self", this.scope);
        // Vitest gives addresses on a site whose root is this folder.
        import(/* @vite-ignore */ path.join(process.cwd(), address.pathname)).catch((why) => this.onerror?.(why)).finally(() => vi.stubGlobal("self", window));
      }
      postMessage(data: unknown) { this.scope.onmessage?.({ data: structuredClone(data) }); }
      terminate() { this.scope.onmessage = null; }
    });
    await lab.load(vectors);
    expect(lab.onPageThread).toBe(false);
    expect(await lab.trueHits(questions, 3)).toEqual([0, 1, 2, 3].map((i) => flat.build(vectors, {}, 0).search(row(questions, i), 3).hits));
  });

  it("are not taken for granted: the lab says so once one of them could not be had", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await lab.load(vectors);
    ChannelWorker.mood = "does not load"; // after a new version came out, say
    await lab.build({ kind: "flat" });
    expect(lab.onPageThread).toBe(true);
    ChannelWorker.mood = "works";
    await lab.load(vectors);
    expect([lab.onPageThread, lab.workerProblem]).toEqual([false, null]);
  });

  it("do not leave anyone waiting when one breaks down", async () => {
    await lab.load(vectors);
    ChannelWorker.mood = "hangs";
    const building = lab.build({ kind: "ivf" });
    await vi.waitFor(() => expect(latest().moved).toHaveLength(1));
    latest().onerror?.();
    await expect(building).rejects.toThrow("The lab could not finish this: its worker stopped.");
  });

  it.each(["onerror", "onmessageerror"] as const)("are of no more use after that (%s): whoever asks for something later hears so at once, and the others get their turn", async (breaksDown) => {
    await lab.load(vectors);
    const index = await lab.build({ kind: "ivf" });
    const truth = await lab.trueHits(questions, 3);
    const broken = latest();
    broken[breaksDown]?.();
    expect(broken.ended).toBe(true);
    const lost = "The lab could not finish this: its worker stopped. Build the index again, or reload the page.";
    await expect(lab.search(index.id, question, 3)).rejects.toThrow(lost);
    const measuring = lab.benchmark(index.id, { questions, truth, k: 3 });
    const next = lab.build({ kind: "ivf", params: { nlist: 2 } });
    await expect(measuring).rejects.toThrow(lost);
    expect(await next).toMatchObject({ kind: "ivf" });
  });
});
