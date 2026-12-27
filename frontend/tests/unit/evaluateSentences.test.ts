import { describe, expect, it } from "vitest";
import { sentencesOf } from "@/lib/evaluate/sentences";

describe("a text in pieces to mark", () => {
  it("is cut at every sentence and every line, and loses nothing", () => {
    const text = "Sleep keeps memories. A nap helps too.\n# Study skills\nPlan the week.";
    expect(sentencesOf(text)).toEqual(["Sleep keeps memories. ", "A nap helps too.\n", "# Study skills\n", "Plan the week."]);
    expect(sentencesOf(text).join("")).toBe(text);
  });

  it("keeps the number of an item with its words", () => {
    expect(sentencesOf("1. Which gas is used up?\n2. Where does it happen?\nb) In the leaf.")).toEqual(["1. Which gas is used up?\n", "2. Where does it happen?\n", "b) In the leaf."]);
    expect(sentencesOf("It is in table 3. The rest is not.")).toEqual(["It is in table 3. ", "The rest is not."]);
    // A passage that was cut between a number and its words.
    expect(sentencesOf("Where does it happen? 3.")).toEqual(["Where does it happen? 3."]);
    expect(sentencesOf("3.")).toEqual(["3."]);
  });
});
