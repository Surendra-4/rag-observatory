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

  it("reads the other brackets some models write as the same marks", () => {
    expect(splitCitations("The cat is named Bramble【1】.", 3)).toEqual(["The cat is named Bramble.", 1]);
    expect(splitCitations("Both say so 【1】【3】, and one ［2］ more.", 3)).toEqual(["Both say so,", 1, 3, " and one", 2, " more."]);
    expect(splitCitations("In a list 【1, 2】 and mixed [3]【1】", 3)).toEqual(["In a list", 1, 2, " and mixed", 3, 1]);
    expect(citedPassages("Named Bramble 【2】 . Trimmed at 04:10 [1].", 3)).toEqual([2, 1]);
    expect(withoutCitations("The cat is named Bramble 【1】.")).toBe("The cat is named Bramble.");
  });

  it("takes the passage number from a mark that also says where in the passage", () => {
    // The digits after the dagger are lines, not passages: 【1†L3-L5】 cites passage 1 only.
    expect(splitCitations("Trimmed at 04:10 【1†L3-L5】.", 5)).toEqual(["Trimmed at 04:10.", 1]);
    expect(citedPassages("One 【2†source】, two 【1†L10-L12】.", 2)).toEqual([2, 1]);
  });

  it("leaves those brackets alone too when there is no such passage, or the mark is unfinished", () => {
    expect(splitCitations("See 【9】 and ［0］.", 3)).toEqual(["See 【9】 and ［0］."]);
    expect(splitCitations("Three weeks 【1", 3)).toEqual(["Three weeks 【1"]);
    expect(splitCitations("A title in brackets 【Annex】 stays.", 3)).toEqual(["A title in brackets 【Annex】 stays."]);
  });
});
