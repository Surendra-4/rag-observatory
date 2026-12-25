import { describe, expect, it } from "vitest";
import { marksOf } from "@/components/lab/map/marks";

const brief = (marks: ReturnType<typeof marksOf>) => marks.map(({ id, kind, place }) => `${id} ${kind} ${place}`);

describe("what a search found, set against the exact scan", () => {
  it("numbers what was found in the order it came", () => {
    expect(brief(marksOf([{ id: 7 }, { id: 3 }, { id: 5 }]))).toEqual(["7 found 1", "3 found 2", "5 found 3"]);
  });

  it("marks what the index missed, and what it returned instead", () => {
    const found = [{ id: 1, score: 0.9 }, { id: 2, score: 0.8 }, { id: 9, score: 0.5 }];
    const exact = [{ id: 1, score: 0.9 }, { id: 3, score: 0.85 }, { id: 2, score: 0.8 }];
    expect(brief(marksOf(found, exact))).toEqual(["1 found 1", "2 found 2", "9 instead 3", "3 missed 2"]);
  });

  it("calls nothing missed when the index found the same passages in another order", () => {
    expect(brief(marksOf([{ id: 2 }, { id: 1 }], [{ id: 1 }, { id: 2 }]))).toEqual(["2 found 1", "1 found 2"]);
  });

  it("does not hold it against an index that it returned the other one of two equal passages", () => {
    const found = [{ id: 1, score: 0.9 }, { id: 5, score: 0.7 }];
    const exact = [{ id: 1, score: 0.9 }, { id: 4, score: 0.7 }];
    expect(brief(marksOf(found, exact))).toEqual(["1 found 1", "5 found 2"]);
  });

  it("counts as the benchmark does where others are exactly as close as the last one asked for", () => {
    // Asked for two; the exact scan lists 2, 3 and 4 because all three are equally close.
    const exact = [{ id: 1, score: 0.9 }, { id: 2, score: 0.7 }, { id: 3, score: 0.7 }, { id: 4, score: 0.700001 }];
    expect(brief(marksOf([{ id: 1, score: 0.9 }, { id: 2, score: 0.7 }], exact))).toEqual(["1 found 1", "2 found 2"]);
    expect(brief(marksOf([{ id: 1, score: 0.9 }, { id: 4, score: 0.700001 }], exact))).toEqual(["1 found 1", "4 found 2"]);
    // Asked for three, so two of the equally close ones belong there.
    expect(brief(marksOf([{ id: 1, score: 0.9 }, { id: 2, score: 0.7 }, { id: 3, score: 0.7 }], exact))).toEqual(["1 found 1", "2 found 2", "3 found 3"]);
    // An index that compresses gives scores of its own.
    expect(brief(marksOf([{ id: 1, score: 0.86 }, { id: 4, score: 0.65 }], exact))).toEqual(["1 found 1", "4 found 2"]);
    // Two of the three are no replacement for the closer one.
    expect(brief(marksOf([{ id: 2, score: 0.7 }, { id: 3, score: 0.7 }], exact))).toEqual(["2 found 1", "3 instead 2", "1 missed 1"]);
  });

  it("marks everything the exact scan found when the index found nothing", () => {
    expect(brief(marksOf([], [{ id: 4, score: 0.7 }]))).toEqual(["4 missed 1"]);
  });
});
