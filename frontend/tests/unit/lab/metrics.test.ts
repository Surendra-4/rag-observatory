import { describe, expect, it } from "vitest";
import { recallAtK, recallOver, summarizeTimes } from "@/lib/lab/metrics";
import type { Hit } from "@/lib/lab/types";

/** Hits with these ids, best first, each clearly less close than the one before. */
const hits = (...ids: number[]): Hit[] => ids.map((id, place) => ({ id, score: 1 - place / 10 }));

describe("recall at k", () => {
  it("is the share of the true nearest k that were found, in whatever order", () => {
    expect(recallAtK(hits(9, 4, 1), hits(1, 4, 7), 3)).toBeCloseTo(2 / 3);
    expect(recallAtK(hits(7, 1, 4), hits(1, 4, 7), 3)).toBe(1);
    expect(recallAtK(hits(8, 9), hits(1, 4, 7), 3)).toBe(0);
  });

  it("is out of what there is to find where fewer than k are stored", () => {
    expect(recallAtK(hits(1, 0), hits(0, 1), 10)).toBe(1);
    expect(recallAtK(hits(1), hits(0, 1), 10)).toBe(0.5);
    expect(recallAtK([], [], 10)).toBe(1);
  });

  it("looks at the first k that were found and no further", () => {
    expect(recallAtK(hits(8, 1, 4), hits(1, 4), 2)).toBe(0.5);
  });

  it("counts a passage once, however often an index names it", () => {
    expect(recallAtK(hits(1, 1, 1), hits(1, 4, 7), 3)).toBeCloseTo(1 / 3);
  });

  it("goes by the passage, not by the score an index gives it: compressed scores are only estimates", () => {
    expect(recallAtK([{ id: 9, score: 5 }, { id: 1, score: -5 }], hits(1, 4), 2)).toBe(0.5);
  });

  it("takes any of those exactly as close as the k-th, but not in place of a closer one", () => {
    // The true nearest two: passage 1, and then any one of three copies.
    const truth = [{ id: 1, score: 0.9 }, { id: 4, score: 0.5 }, { id: 5, score: 0.5 }, { id: 6, score: 0.499999 }];
    expect(recallAtK(hits(1, 4), truth, 2)).toBe(1);
    expect(recallAtK(hits(1, 6), truth, 2)).toBe(1);
    expect(recallAtK(hits(5, 6), truth, 2)).toBe(0.5);
    // Copies can differ in the last digits, so the first of these three is not closer than the others.
    const copies = [{ id: 4, score: 0.5000001 }, { id: 5, score: 0.5 }, { id: 6, score: 0.499999 }];
    expect(recallAtK(hits(5, 6), copies, 2)).toBe(1);
  });

  it("is given for each question and on average", () => {
    const found = [hits(1, 2), hits(3, 9), hits(8, 9)];
    const truth = [hits(1, 2), hits(3, 4), hits(5, 6)];
    expect(recallOver(found, truth, 2)).toEqual({ average: 0.5, perQuestion: [1, 0.5, 0] });
  });
});

describe("a list of times at a glance", () => {
  it("gives the mean, the middle, the 95th percentile and the slowest, whatever the order", () => {
    const times = [5, 1, 4, 2, 18];
    expect(summarizeTimes(times)).toEqual({ mean: 6, median: 4, p95: expect.closeTo(15.4), slowest: 18 });
    expect(times).toEqual([5, 1, 4, 2, 18]);
  });

  it("puts the middle of an even number of times halfway between the two in the middle", () => {
    expect(summarizeTimes([10, 1, 3, 2]).median).toBe(2.5);
  });

  it("agrees with numpy, which the server uses, on the 95th percentile", () => {
    // np.percentile(np.arange(1, 101), 95) == 95.05
    const times = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect(summarizeTimes(times)).toEqual({ mean: 50.5, median: 50.5, p95: expect.closeTo(95.05), slowest: 100 });
  });

  it("is that one time when there is only one", () => {
    expect(summarizeTimes([7])).toEqual({ mean: 7, median: 7, p95: 7, slowest: 7 });
  });
});
