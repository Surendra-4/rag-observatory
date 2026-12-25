import { describe, expect, it } from "vitest";
import { firstSentence, plainText, readText } from "@/lib/findings/text";

const facts = { recall: 0.864, size: 500, best: "Word search", gain: 5.2 };

describe("the text of a post", () => {
  it("is words, quotes, italics and code, in their order", () => {
    expect(readText("At {size:chars} I found {recall:share}, *not* more, with `rrf_k`.")).toEqual([
      { type: "words", text: "At " },
      { type: "quote", name: "size", unit: "chars" },
      { type: "words", text: " I found " },
      { type: "quote", name: "recall", unit: "share" },
      { type: "words", text: ", " },
      { type: "italics", pieces: [{ type: "words", text: "not" }] },
      { type: "words", text: " more, with " },
      { type: "code", pieces: [{ type: "words", text: "rrf_k" }] },
      { type: "words", text: "." },
    ]);
  });

  it("can quote inside italics and inside code, where other braces stay braces", () => {
    expect(readText("*{best}*")).toEqual([{ type: "italics", pieces: [{ type: "quote", name: "best", unit: undefined }] }]);
    expect(readText('`chunk_size={size:plain}` `{"a": 1}`')).toEqual([
      { type: "code", pieces: [{ type: "words", text: "chunk_size=" }, { type: "quote", name: "size", unit: "plain" }] },
      { type: "words", text: " " },
      { type: "code", pieces: [{ type: "words", text: '{"a": 1}' }] },
    ]);
  });

  it("can lead to a term of the glossary, with a quote or italics in its words", () => {
    expect(readText("Word search ([BM25](bm25)), its [*recall* at {size:count}](recall).")).toEqual([
      { type: "words", text: "Word search (" },
      { type: "term", id: "bm25", pieces: [{ type: "words", text: "BM25" }] },
      { type: "words", text: "), its " },
      { type: "term", id: "recall", pieces: [{ type: "italics", pieces: [{ type: "words", text: "recall" }] }, { type: "words", text: " at " }, { type: "quote", name: "size", unit: "count" }] },
      { type: "words", text: "." },
    ]);
    expect(plainText("Word search ([BM25](bm25))", facts)).toBe("Word search (BM25)");
  });

  it("reads as one plain line where there can be no markup", () => {
    expect(plainText("*{best}* found {recall:share} at {size:chars}, {gain:plain} points more. Set `size={size:plain}`.", facts))
      .toBe("Word search found 86.4% at 500 characters, 5.2 points more. Set size=500.");
  });

  it("has a first sentence, which ends where a sentence does and nowhere in a number or a quote", () => {
    expect(firstSentence("Up to {size:chars}, or 1.5 times that. More is not better.")).toBe("Up to {size:chars}, or 1.5 times that.");
    expect(firstSentence("Is it {a.b:share}? Yes.")).toBe("Is it {a.b:share}?");
    expect(firstSentence("Only one, without an end")).toBe("Only one, without an end");
  });

  it("does not go on without a fact that it quotes", () => {
    expect(() => plainText("It found {reach:share}.", facts)).toThrow("reach");
  });

  it("does not print a number whose unit is missing or is none: it would look like another number", () => {
    expect(() => plainText("It found {recall}.", facts)).toThrow("“recall” without a unit");
    expect(() => plainText("It found {recall:percent}.", facts)).toThrow("“percent”");
    expect(plainText("{best} was best.", facts)).toBe("Word search was best.");
  });

  it("does not print a number that its unit cannot have", () => {
    expect(() => plainText("It found {size:share}.", facts)).toThrow("500 cannot be printed as “share”");
  });
});
