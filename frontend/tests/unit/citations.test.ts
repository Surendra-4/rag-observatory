import { describe, expect, it } from "vitest";
import { citedPassages, splitCitations, withoutCitations } from "@/lib/utils/citations";

describe("citations", () => {
  it("turns marks into passage numbers, placed after the sentence they support", () => {
    expect(splitCitations("Three weeks [1]. No subletting [2][3].", 3)).toEqual(["Three weeks.", 1, " No subletting.", 2, 3]);
    expect(splitCitations("Both say so [1, 3], and more [1] [1]", 3)).toEqual(["Both say so,", 1, 3, " and more", 1]);
    expect(citedPassages("Three [2]. Weeks [1][2]. Stay [7].", 3)).toEqual([2, 1]);
  });

  it("leaves a number alone when there is no such passage", () => {
    expect(splitCitations("See clause [12] and note [0].", 3)).toEqual(["See clause [12] and note [0]."]);
    expect(splitCitations("Mixed [1, 9] stays whole, [2] does not.", 2)).toEqual(["Mixed [1, 9] stays whole,", 2, " does not."]);
  });

  it("copes with an answer that is still arriving", () => {
    expect(splitCitations("Three weeks [1", 3)).toEqual(["Three weeks [1"]);
    expect(splitCitations("", 3)).toEqual([]);
  });

  it("gives the plain prose back", () => {
    expect(withoutCitations("Three weeks [1]. No subletting [2][3].")).toBe("Three weeks. No subletting.");
  });
});
