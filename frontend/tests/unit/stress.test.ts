import { afterEach, describe, expect, test, vi } from "vitest";
import {
  buildTime, CHOICES, COUNTS, DIMS, groupsIn, growth, isPhone, memoryFor, outcome, roughMemory, roughTime, speedOfDevice, startingSettings, testTime, TICKED, tooLarge, type Choice, type Size,
} from "@/components/indexes/lab/stress";
import { indexName } from "@/components/charts/indexKinds";
import type { Measured } from "@/components/charts/trade";
import { choicesFor } from "@/lib/lab/custom";
import type { Plan } from "@/lib/lab/parts";
import { checkParams, recipeFor } from "@/lib/lab/recipes";
import type { IndexKind } from "@/lib/lab/types";
import { formatShare } from "@/lib/utils/format";

const SMALLEST: Size = { count: 20_000, dim: 384 };
const LARGEST: Size = { count: 100_000, dim: 384 };
const SIZES = COUNTS.flatMap((count) => DIMS.map((dim) => ({ count, dim })));
const allFor = (size: Size, kinds = CHOICES): Choice[] => kinds.map((kind) => ({ kind, settings: startingSettings(kind, size) }));

describe("the settings a test starts from", () => {
  test("can be used at every size it offers", () => {
    for (const size of SIZES) {
      for (const { kind, settings } of allFor(size)) {
        // Two-part clusters have no setting for the number of their cells, which others go by.
        expect(Object.values(settings).every(Number.isInteger), `${kind} over ${size.count}: ${JSON.stringify(settings)}`).toBe(true);
        expect(checkParams(recipeFor(kind), settings, size.count, size.dim), `${kind} over ${size.count}`).toEqual([]);
      }
    }
  });

  test("give what is compressed a second look, without which it finds two thirds of the true nearest", () => {
    expect(startingSettings("pq", SMALLEST).rerank).toBe(100);
    expect(startingSettings("ivfpq", SMALLEST).rerank).toBe(100);
    expect(startingSettings("ivf", SMALLEST)).not.toHaveProperty("rerank");
  });

  test("search more cells where there are more, but not as many more", () => {
    expect(SIZES.map((size) => startingSettings("ivf", size).nprobe)).toEqual([18, 18, 23, 23, 27, 27]);
    expect(startingSettings("ivfpq", LARGEST)).toMatchObject({ nlist: 316, nprobe: 27 });
  });

  test("leave what somebody chose, and move nothing else that still fits", () => {
    expect(startingSettings("ivf", SMALLEST, { nlist: 80 })).toEqual({ nlist: 80, nprobe: 18 });
    expect(startingSettings("ivf", SMALLEST, { nlist: 5 })).toEqual({ nlist: 5, nprobe: 5 });
    expect(startingSettings("ivf", SMALLEST, { nprobe: 3 })).toEqual({ nlist: 141, nprobe: 3 });
    expect(startingSettings("ivfpq", SMALLEST, { rerank: 0 }).rerank).toBe(0);
  });

  test("keep every part someone chose for their own, also two that do not go together", () => {
    const settings = startingSettings("custom", SMALLEST, { visit: 1 });
    expect(settings).toMatchObject({ change: 0, sort: 1, keep: 1, visit: 1, nlist: 141, M: 16 });
    expect(checkParams(recipeFor("custom"), settings, SMALLEST.count, SMALLEST.dim).map(({ key }) => key)).toEqual(["sort"]);
  });

  test("grow with the vectors", () => {
    expect(startingSettings("ivf", LARGEST).nlist).toBeGreaterThan(startingSettings("ivf", SMALLEST).nlist);
  });
});

test("every index can be ticked but the exact scan, which cannot be left out, and the first ones are", () => {
  expect(CHOICES).toEqual(["ivf", "trees", "imi", "ivfhnsw", "hnsw", "sq", "pq", "opq", "lsh", "ivfpq", "hnswpq", "opqivfpq", "custom"]);
  expect(TICKED).toEqual(["ivf", "hnsw", "pq", "ivfpq"]);
});

test("there are fewer groups than cells at every size, or Clusters would find far less than among real passages", () => {
  for (const size of SIZES) expect(groupsIn(size)).toBeLessThanOrEqual(startingSettings("ivf", size).nlist * 0.5 + 1);
  expect(groupsIn({ count: 20_000, dim: 128 })).toBeLessThan(groupsIn({ count: 20_000, dim: 384 }));
});

describe("what a device can take", () => {
  test("a computer can do every size", () => {
    expect(SIZES.filter((size) => tooLarge(size, false))).toEqual([]);
  });

  test("a phone gets the smaller ones, and at least one of each length", () => {
    const left = SIZES.filter((size) => !tooLarge(size, true));
    expect(left.length).toBeLessThan(SIZES.length);
    for (const dim of DIMS) expect(left.some((size) => size.dim === dim)).toBe(true);
    expect(tooLarge(LARGEST, true)).toBe(true);
  });

  test("more vectors take more memory, and longer ones as well", () => {
    expect(memoryFor(LARGEST)).toBeGreaterThan(memoryFor(SMALLEST));
    expect(memoryFor({ count: 20_000, dim: 128 })).toBeLessThan(memoryFor(SMALLEST));
  });

  test("an index that makes changed vectors, or a forest, takes more memory, and only the largest of them counts", () => {
    const withAll = (...kinds: IndexKind[]) => memoryFor(SMALLEST, allFor(SMALLEST, kinds));
    expect(withAll(...TICKED)).toBe(memoryFor(SMALLEST));
    expect(withAll("opq") - memoryFor(SMALLEST)).toBeCloseTo(20_000 * 384 * 4); // a turned copy
    for (const kind of ["trees", "imi", "sq", "opqivfpq", "custom"] as const) expect(withAll(kind), kind).toBeGreaterThan(memoryFor(SMALLEST));
    expect(withAll("sq", "opq", "ivf")).toBe(withAll("opq"));
  });

  test("so a phone has no room for those at a size that others fit", () => {
    expect(tooLarge(SMALLEST, true, allFor(SMALLEST, TICKED))).toBe(false);
    expect(tooLarge(SMALLEST, true, allFor(SMALLEST, ["opq"]))).toBe(true);
    const short = { count: 20_000, dim: 128 };
    expect(tooLarge(short, true, allFor(short))).toBe(false);
    expect(tooLarge(LARGEST, false, allFor(LARGEST))).toBe(false);
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  test("a phone is known by its screen, held either way, and not by the size of a window", () => {
    vi.stubGlobal("screen", { width: 412, height: 915 });
    expect(isPhone()).toBe(true);
    vi.stubGlobal("screen", { width: 915, height: 412 });
    expect(isPhone()).toBe(true);
    vi.stubGlobal("screen", { width: 1440, height: 900 });
    vi.stubGlobal("innerWidth", 390);
    expect(isPhone()).toBe(false);
  });
});

describe("how long it takes", () => {
  const graph = { kind: "hnsw", settings: startingSettings("hnsw", SMALLEST) } as const;

  test("an index takes longer with more vectors, with more work asked of it, and on a slower device", () => {
    const usual = buildTime(graph, SMALLEST);
    expect(buildTime(graph, LARGEST)).toBeGreaterThan(4 * usual);
    expect(buildTime({ ...graph, settings: { ...graph.settings, efConstruction: 400 } }, SMALLEST)).toBeGreaterThan(1.5 * usual);
    const speed = 1e6;
    expect(buildTime(graph, SMALLEST, speed / 2)).toBeCloseTo(2 * buildTime(graph, SMALLEST, speed));
  });

  test("the whole test is longer than its builds, and shorter with an index left out", () => {
    const all = allFor(SMALLEST, TICKED);
    const builds = all.reduce((sum, choice) => sum + buildTime(choice, SMALLEST), 0);
    expect(testTime(all, SMALLEST)).toBeGreaterThan(builds);
    expect(testTime(all, SMALLEST)).toBeLessThan(1.5 * builds);
    expect(testTime(all.slice(1), SMALLEST)).toBeLessThan(testTime(all, SMALLEST));
  });

  describe("how fast a device is", () => {
    const work = 8 * 512 * 384;

    test("follows from the best of several tries", () => {
      let clock = 0;
      const steps = [0, 9, 4, 4, 2];
      expect(speedOfDevice(() => (clock += steps.shift() ?? 4))).toBeCloseTo(work / 2);
    });

    test("is known as well by a clock too coarse to see one try", () => {
      let time = 0;
      expect(speedOfDevice(() => Math.floor((time += 0.5)))).toBeCloseTo(work / 0.5);
    });

    test("is taken to be the usual when the clock shows nothing at all", () => {
      const speed = speedOfDevice(() => 5);
      expect(speed).toBeGreaterThan(1e5);
      expect(speed).toBeLessThan(1e7);
    });
  });

  test("is about what it was in Chromium, on the computer the times come from", () => {
    // Seconds for all five, on a quiet server, at 20,000 vectors of 384 and of 128 numbers.
    expect(testTime(allFor(SMALLEST, TICKED), SMALLEST) / 1000).toBeCloseTo(76, -1);
    const short = { count: 20_000, dim: 128 };
    expect(testTime(allFor(short, TICKED), short) / 1000).toBeCloseTo(33, -1);
  });

  // Seconds each took to build over 20,000 vectors of 384 and of 128 numbers, on the same computer, in Node.
  test.each<[IndexKind, number, number]>([
    ["trees", 3.8, 1.4], ["imi", 5.8, 2], ["ivfhnsw", 51, 17], ["opq", 20, 5.5], ["opqivfpq", 24, 7.5], ["custom", 5.8, 2.3],
  ])("is about what it was for the later kinds: %s", (kind, long, short) => {
    const seconds = (size: Size) => buildTime({ kind, settings: startingSettings(kind, size) }, size) / 1000;
    for (const [guess, measured] of [[seconds(SMALLEST), long], [seconds({ count: 20_000, dim: 128 }), short]]) {
      expect(guess).toBeGreaterThan(measured / 1.4);
      expect(guess).toBeLessThan(measured * 1.4);
    }
  });

  describe("an index made of parts", () => {
    const own = (plan: Partial<Plan>, settings: Record<string, number> = {}): Choice =>
      ({ kind: "custom", settings: startingSettings("custom", SMALLEST, { ...choicesFor({ change: null, sort: null, keep: null, visit: "scan", ...plan }), ...settings }) });
    const alone = (kind: IndexKind) => buildTime({ kind, settings: startingSettings(kind, SMALLEST) }, SMALLEST);

    test("takes as long as all its parts together", () => {
      expect(buildTime(own({ sort: "ivf", keep: "pq" }), SMALLEST)).toBeCloseTo(alone("ivf") + alone("pq"));
      expect(alone("ivfpq")).toBeCloseTo(alone("ivf") + alone("pq"));
      expect(alone("hnswpq")).toBeCloseTo(alone("hnsw") + alone("pq"));
    });

    test("has less to do after a change to fewer numbers, and more with each round of learning a turn", () => {
      const few = own({ change: "pca", sort: "ivf" }, { pca_d: 64 });
      expect(buildTime(few, SMALLEST)).toBeLessThan(alone("ivf"));
      const turned = (rounds: number) => buildTime(own({ change: "opq" }, { opq_iters: rounds }), SMALLEST);
      expect(turned(4)).toBeGreaterThan(2 * turned(0));
    });
  });

  test("an index that reads every vector is asked for as long as the exact scan, and one that reads short codes is not", () => {
    const asking = (kind: IndexKind) => testTime(allFor(SMALLEST, [kind]), SMALLEST) - buildTime(allFor(SMALLEST, [kind])[0], SMALLEST);
    expect(asking("sq")).toBeGreaterThan(asking("ivf") + 3000);
    expect(asking("pq")).toBeCloseTo(asking("ivf"));
    expect(asking("custom")).toBeCloseTo(asking("ivf")); // rounded as well, but in cells
    expect(asking("trees")).toBeGreaterThan(asking("ivf") + 1000); // a third of the vectors, one by one
  });

  test("is said no more exactly than it is known", () => {
    expect([900, 7400, 7600, 12_000, 44_000, 56_000, 100_000, 185_000].map(roughTime)).toEqual([
      "a few seconds", "a few seconds", "about 10 seconds", "about 10 seconds", "about 40 seconds", "about 1 minute", "about 2 minutes", "about 3 minutes",
    ]);
  });

  test("and memory to the nearest ten megabytes", () => {
    expect([187_600_000, 142_000_000].map(roughMemory)).toEqual(["about 180 MB", "about 140 MB"]);
  });
});

describe("the outcome in one sentence", () => {
  const index = (kind: IndexKind, recall: number, ms: number, name = indexName(kind)): Measured => ({ id: kind, kind, name, recall, ms });
  const exact = index("flat", 1, 10);

  test("is about the fastest that finds enough", () => {
    expect(outcome([exact, index("ivf", 0.974, 1.25), index("hnsw", 0.998, 0.8), index("ivfpq", 0.62, 0.3)])).toBe(
      "Graph found 99.8% of the true nearest vectors in 0.8 ms a question, 13 times as fast as the exact scan.",
    );
  });

  test("calls every index and gives every share as the chart, the steps and the table do", () => {
    expect(outcome([exact, index("ivfpq", 0.978, 1)])).toContain("Clusters + compressed found 97.8% of the true nearest vectors in ");
    expect(outcome([exact, index("custom", 0.97, 1, "Your own: graph + compressed")])).toContain("Your own: graph + compressed found 97% of the true nearest vectors in ");
    for (const recall of [0.29, 0.5, 0.978, 0.9999, 1]) for (const kind of CHOICES) {
      expect(outcome([exact, index(kind, recall, 1)])).toContain(`${indexName(kind)} found ${formatShare(recall)} of the true nearest`);
    }
  });

  test("where none finds enough, it is about the one that found the most", () => {
    expect(outcome([exact, index("ivf", 0.6, 1), index("ivfpq", 0.5, 0.5)])).toBe("Clusters found 60% of the true nearest vectors in 1 ms a question, 10 times as fast as the exact scan.");
  });

  test("says it as well when nothing was faster than the exact scan", () => {
    expect(outcome([exact, index("pq", 0.99, 20)])).toBe("Compressed found 99% of the true nearest vectors in 20 ms a question, 2 times as long as the exact scan.");
  });

  test("waits until there is something to hold against the exact scan", () => {
    expect(outcome([])).toBeNull();
    expect(outcome([exact])).toBeNull();
    expect(outcome([index("ivf", 0.97, 1), index("hnsw", 0.99, 1)])).toBeNull();
  });
});

describe("more vectors in one sentence", () => {
  const graph = { name: "Graph", ratio: 1.52 };
  test("holds the exact scan against the index that grew the least", () => {
    expect(growth(5, { exact: 5.32, others: [{ name: "Clusters", ratio: 2.1 }, graph] })).toBe("With 5 times as many vectors the exact scan takes 5.3 times as long, and Graph 1.5 times as long.");
    expect(growth(2.5, { exact: 2.5, others: [{ name: "Clusters", ratio: 1.02 }] })).toBe("With 2.5 times as many vectors the exact scan takes 2.5 times as long, and Clusters about as long.");
  });

  test("says nothing without both of them", () => {
    expect(growth(5, { exact: 5, others: [] })).toBeNull();
    expect(growth(5, { exact: undefined, others: [graph] })).toBeNull();
  });
});
