import { describe, expect, it } from "vitest";
import { typedNumbers } from "@/lib/findings/typed";

describe("a number typed by hand", () => {
  it.each([
    ["It found 86% of them.", "86%"],
    ["It found 86 percent of them.", "86 percent"],
    ["That took 1.4 ms.", "1.4 ms"],
    ["That took 2 seconds.", "2 seconds"],
    ["Cut at 500 characters.", "500 characters"],
    ["It was 3 times as slow.", "3 times"],
    ["It was 3x as slow.", "3x"],
    ["It gained 5 points.", "5 points"],
    ["An MRR of 0.73.", "0.73"],
    ["I asked 300 questions.", "300"],
    ["I asked 2,000 questions.", "2,000"],
    ["It missed 14 of 300.", "14 of 300"],
    ["It missed 3 of the 8.", "3 of the 8"],
    ["That is 1 in 5 questions.", "1 in 5"],
    ["With 1 million vectors.", "1 million"],
    ["Vectors of 384-dimensional space.", "384"],
    ["It keeps 5 KB.", "5 KB"],
    ["A 10th place.", "10"],
  ])("is found in “%s”", (text, number) => {
    expect(typedNumbers(text)).toEqual([number]);
  });

  it("is found as often as there are any, in their order", () => {
    expect(typedNumbers("From 40% to 60%, then 3 of 8.")).toEqual(["40%", "60%", "3 of 8"]);
  });

  it.each([
    "I sent the best 5 passages.",
    "Word search (BM25) and recall@5 with all-MiniLM-L6-v2, ms-marco-MiniLM-L-12-v2 or the top-10.",
    "Codes of 8 bits, or 4-bit ones.",
    "BM25 is from the 1990s, the graph from 2016.",
    "I ran it on 24 December 2026, and the first 5 in 2026.",
    "Half of them, two seconds, three times.",
    "Step 3 comes 1st.",
  ])("is not seen in “%s”", (text) => {
    expect(typedNumbers(text)).toEqual([]);
  });
});
