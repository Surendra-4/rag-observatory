import { describe, expect, it } from "vitest";
import { benchmark, trueNearest, type Run } from "@/lib/lab/bench";
import { flat } from "@/lib/lab/flat";
import type { BuiltIndex, Hit, SearchOptions, Vectors } from "@/lib/lab/types";
import { row } from "@/lib/lab/vectors";
import { anywhere } from "./anywhere";

/** Questions of one number each: which question it is. The indexes below answer by that. */
const numbered = (count: number): Vectors => ({ data: Float32Array.from({ length: count }, (_, i) => i), dim: 1, count });
const hits = (...ids: number[]): Hit[] => ids.map((id, place) => ({ id, score: 1 - place / 100 }));

/** A device where time passes only while an index works or the clock is read, on a clock that shows it in steps. */
function device(stepMs: number) {
  let time = 0;
  return {
    spend: (ms: number) => { time += ms; },
    time: () => time,
    now: () => {
      time += 0.0001;
      return Math.floor(time / stepMs) * stepMs;
    },
  };
}

/** One of 100 passages that answers as it is told to, and takes as long over it as it is told to. */
function scripted(
  answer: (question: number, options: SearchOptions | undefined) => { ids?: number[]; compared?: number; passages?: number; ms?: number },
  spend: (ms: number) => void,
): BuiltIndex {
  return {
    kind: "ivf",
    params: {},
    count: 100,
    dim: 1,
    bytes: 0,
    keepsVectors: true,
    search(query, _k, options) {
      const { ids = [0], compared = 0, passages = compared, ms = 0.04 } = answer(query[0], options);
      spend(ms);
      return { hits: hits(...ids), compared, passages };
    },
    anatomy: () => ({ kind: "flat" }),
  };
}

const wanting = (count: number) => ({ questions: numbered(count), truth: Array.from({ length: count }, () => hits(0)), k: 1, settings: {} });

describe("the true nearest", () => {
  it("are what the exact scan finds", () => {
    const exact = flat.build(anywhere(50, 8, 1), {}, 0);
    const question = row(anywhere(1, 8, 2), 0);
    expect(trueNearest(exact, question, 5)).toEqual(exact.search(question, 5).hits);
    expect(trueNearest(exact, question, 200)).toHaveLength(50);
  });

  it("go on past k with those exactly as close as the k-th", () => {
    // 1, 3 and 4 are copies of one vector, the last of them off in the last digits.
    const copies: Vectors = { data: Float32Array.from([1, 0, 0, 1, 0.6, 0.8, 0, 1, 0, 0.9999995]), dim: 2, count: 5 };
    const exact = flat.build(copies, {}, 0);
    const ids = (k: number) => trueNearest(exact, Float32Array.from([0, 1]), k).map((hit) => hit.id);
    expect(ids(1)).toEqual([1, 3, 4]);
    expect(ids(3)).toEqual([1, 3, 4]);
    expect(ids(4)).toEqual([1, 3, 4, 2]);
  });
});

describe("what an index finds", () => {
  it("is everything when the exact scan is measured against itself", async () => {
    const exact = flat.build(anywhere(200, 8, 1), {}, 0);
    const questions = anywhere(5, 8, 2);
    const truth = Array.from({ length: 5 }, (_, i) => trueNearest(exact, row(questions, i), 10));
    const result = await benchmark(exact, { questions, truth, k: 10, settings: {} });

    expect(result).toMatchObject({ k: 10, recall: 1, recallPerQuestion: [1, 1, 1, 1, 1], compared: 200, comparedShare: 1 });
    expect(result.time.median).toBeGreaterThan(0);
  });

  it("is measured as you would by hand when it answers wrongly", async () => {
    const { spend, now } = device(0.1);
    // Ten more comparisons than passages: with centers, say.
    const index = scripted((question) => (question === 0 ? { ids: [0, 1, 9, 8], compared: 20, passages: 10 } : { ids: [9, 4, 8, 10], compared: 40, passages: 30 }), spend);
    const truth = [hits(0, 1, 2, 3), hits(4, 5, 6, 7)];
    const result = await benchmark(index, { questions: numbered(2), truth, k: 4, settings: {} }, {}, now);

    expect(result.recallPerQuestion).toEqual([0.5, 0.25]);
    expect(result.recall).toBe(0.375);
    expect(result.compared).toBe(30);
    expect(result.comparedShare).toBe(0.2);
  });

  it("is looked for with the settings asked for, and never with the steps recorded", async () => {
    const { spend, now } = device(0.1);
    const seen = new Set<string>();
    const index = scripted((_, options) => {
      seen.add(JSON.stringify(options));
      return {};
    }, spend);
    const settings = { nprobe: 4, explain: 1 };
    await benchmark(index, { ...wanting(3), settings }, {}, now);

    expect([...seen]).toEqual([JSON.stringify({ nprobe: 4, explain: false })]);
  });
});

describe("how long an index takes", () => {
  it.each([0.005, 0.1, 1, 16])("is right to within a tenth for a search of 0.04 ms on a clock that moves in steps of %s ms", async (step) => {
    const { spend, now } = device(step);
    const { time, questionsPerSecond, timing } = await benchmark(scripted(() => ({ ms: 0.04 }), spend), wanting(5), {}, now);

    for (const ms of [time.mean, time.median, time.p95, time.slowest]) expect(Math.abs(ms / 0.04 - 1)).toBeLessThan(0.1);
    expect(Math.abs(questionsPerSecond / 25_000 - 1)).toBeLessThan(0.1);
    expect(timing.clockStepMs).toBeCloseTo(step);
    expect(timing.blockMs).toBeCloseTo(Math.max(1, 10 * step));
  });

  it("tells slow questions from quick ones", async () => {
    const { spend, now } = device(0.1);
    const index = scripted((question) => ({ ms: question < 18 ? 0.1 : 1 }), spend);
    const { time, questionsPerSecond } = await benchmark(index, wanting(20), {}, now);

    expect(time.median).toBeCloseTo(0.1, 1);
    expect(time.p95).toBeCloseTo(1, 1);
    expect(time.mean).toBeCloseTo(0.19, 1);
    expect(questionsPerSecond).toBeCloseTo(1000 / time.mean);
  });

  it("leaves out the slow start, before the browser has compiled the search", async () => {
    const { spend, time: soFar, now } = device(0.1);
    const { time } = await benchmark(scripted(() => ({ ms: soFar() < 80 ? 0.4 : 0.04 }), spend), wanting(3), {}, now);
    expect(time.slowest).toBeLessThan(0.05);
  });

  it("is what the search takes by itself, also where it has the device only half of the time", async () => {
    const { spend, time: soFar, now } = device(0.1);
    // Of every 8 ms another program has the first 4, and a search waits until they are over.
    const index = scripted(() => ({ ms: Math.max(0, 4 - (soFar() % 8)) + 0.04 }), spend);
    const { time } = await benchmark(index, wanting(30), {}, now);
    expect(time.median).toBeLessThan(0.05);
    expect(time.p95).toBeLessThan(0.05);
  });

  it.each([0.005, 0.1, 1])("takes no more searches than the clock needs, when that moves in steps of %s ms", async (step) => {
    const { spend, now } = device(step);
    const { timing } = await benchmark(scripted(() => ({ ms: 0.04 }), spend), wanting(20), {}, now);
    const needed = (20 * timing.rounds * timing.blockMs) / 0.04;
    expect(timing.timedSearches).toBeGreaterThan(needed * 0.9);
    expect(timing.timedSearches).toBeLessThan(needed * 1.25);
  });

  it("is not thrown off by one hiccup of the device", async () => {
    const { spend, time: soFar, now } = device(0.1);
    let hiccups = 0;
    const index = scripted(() => ({ ms: soFar() > 130 && !hiccups++ ? 30 : 0.04 }), spend);
    const { time } = await benchmark(index, wanting(10), {}, now);

    expect(hiccups).toBeGreaterThan(0);
    expect(time.slowest).toBeLessThan(0.05);
  });

  it("comes with how it was timed", async () => {
    const { spend, now } = device(0.1);
    let searches = 0;
    const index = scripted(() => {
      searches++;
      return { ms: 0.5 };
    }, spend);
    const { timing } = await benchmark(index, wanting(4), {}, now);

    expect(timing).toMatchObject({ clockStepMs: 0.1, blockMs: 1, rounds: 5 });
    expect(timing.warmUpSearches * 0.5).toBeGreaterThanOrEqual(99);
    expect(timing.warmUpSearches + timing.timedSearches).toBe(searches);
    expect(timing.note).toBe(
      "Timed on this device. After a warm-up, each question was repeated for at least 1 ms, in 5 separate rounds. " +
        "The fastest of its 5 times counts, because whatever else the device does can only make a search slower. This browser’s clock moves in steps of 0.1 ms.",
    );
  });

  it("cannot be told from a clock that stands still, and says so instead of never ending", async () => {
    await expect(benchmark(scripted(() => ({}), () => {}), wanting(2), {}, () => 5)).rejects.toThrow("this browser’s clock stands still");
  });
});

describe("while it is being measured", () => {
  const measure = (questions: number, run: Run) => {
    const { spend, now } = device(0.1);
    let searches = 0;
    const index = scripted(() => {
      searches++;
      return { ms: 5 };
    }, spend);
    return { result: benchmark(index, wanting(questions), run, now), searches: () => searches };
  };

  it("says how far it is, from 0 to 1 and never backwards", async () => {
    const told: number[] = [];
    await measure(41, { onProgress: (done) => told.push(done) }).result; // with 41 the end falls between two reports

    expect(told[0]).toBe(0);
    expect(told.at(-1)).toBe(1);
    expect(told.length).toBeGreaterThan(5);
    expect(told).toEqual([...told].sort((a, b) => a - b));
  });

  it("stops when it is asked to", async () => {
    const stop = new AbortController();
    const told: number[] = [];
    const { result, searches } = measure(40, {
      signal: stop.signal,
      onProgress: (done) => {
        told.push(done);
        if (done > 0.3) stop.abort();
      },
    });

    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    const made = searches();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(searches()).toBe(made);
    expect(told.at(-1)).toBeLessThan(0.5);
  });

  it("does not even begin when it was stopped before", async () => {
    const { result, searches } = measure(3, { signal: AbortSignal.abort() });
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(searches()).toBe(0);
  });
});
