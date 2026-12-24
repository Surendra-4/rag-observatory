import { describe, expect, it } from "vitest";
import { closestSentence, excerpt, foundBy, readable, referenceFor } from "@/lib/utils/evidence";
import type { RetrievalResult } from "@/lib/api";
import { safeNext } from "@/lib/utils/paths";

describe("closestSentence", () => {
  const passage = "Rent is due on the first. Guests may stay for three weeks. Keys cost eighteen pounds.";

  it("finds the sentence that shares the most words, and loses no text", () => {
    const found = closestSentence(passage, "how long may a guest stay?")!;
    expect(found.marked).toBe("Guests may stay for three weeks.");
    expect(found.before + found.marked + found.after).toBe(passage);
  });

  it("marks nothing when no meaningful word is shared", () => {
    expect(closestSentence(passage, "what is it?")).toBeNull();
    expect(closestSentence(passage, "photosynthesis")).toBeNull();
  });

  it("does not mark a sentence on one ordinary word in common", () => {
    expect(closestSentence("Rent is due on the first of the month.", "Can friends stay for a month?")).toBeNull();
    expect(closestSentence("Rent is due on the first of the month.", "month")?.marked).toBe("Rent is due on the first of the month.");
    // A long answer shares stray words with everything.
    const answer = "Can friends stay for a month? Not for a whole month. Guests may stay for up to three weeks in a row. Ask the landlord first, and do not rent it out.";
    expect(closestSentence("Rent is due on the first day of each month.", answer)).toBeNull();
    expect(closestSentence("No subletting. Guests may stay for up to three weeks in a row.", answer)?.marked).toMatch(/^Guests/);
    expect(closestSentence("If the display shows F1, the pressure is low. Call us.", "The boiler says F1")?.marked).toMatch(/F1/);
  });

  it("works in other scripts", () => {
    expect(closestSentence("Кошки спят. Собаки лают.", "почему собаки лают")?.marked).toBe("Собаки лают.");
  });
});

describe("readable", () => {
  it("drops broken words at the cuts and says there is more", () => {
    expect(readable({ text: "art of the home. Guests may stay.", chunk_index: 3 })).toEqual({ text: "of the home. Guests may stay.", before: true, after: false });
    const long = readable({ text: "Whole words here. ".repeat(25) + "and then brok", chunk_index: 0 });
    expect(long.after).toBe(true);
    expect(long.text.endsWith("and then")).toBe(true);
  });

  it("leaves complete passages alone", () => {
    for (const p of [{ text: "Whole sentence.", chunk_index: 2 }, { text: "lower case title", chunk_index: 0 }, { text: "oneword", chunk_index: 2 }]) {
      expect(readable(p)).toEqual({ text: p.text, before: false, after: false });
    }
  });
});

describe("foundBy", () => {
  it("describes each way a passage can be found", () => {
    expect(foundBy({ bm25_rank: 3, vector_rank: 12 })).toBe("Placed 3rd for your words and 12th for your meaning");
    expect(foundBy({ bm25_rank: null, vector_rank: 21 })).toBe("Placed 21st for your meaning");
    expect(foundBy({ bm25_rank: 2, vector_rank: null })).toBe("Placed 2nd for your words");
  });

});

describe("safeNext", () => {
  it("is not fooled by characters a browser drops from an address", () => {
    // A browser takes tabs and line breaks out of an address, so "/<tab>/other.example" is "//other.example": another site.
    for (const bad of ["/\t/other.example", "/\n/other.example", "/\r/other.example/path", "/\t\\other.example"]) {
      expect(safeNext(bad)).toBe("/ask");
    }
    expect(safeNext("/files/abc?tab=steps#cut")).toBe("/files/abc?tab=steps#cut");
  });

  it("is not fooled by dots that leave two slashes at the start of the path", () => {
    for (const bad of ["/.//other.example", "/files/..//other.example", "/.\\/other.example", "/%2e//other.example", "/./\t/other.example/path?a=1"]) {
      expect(safeNext(bad)).toBe("/ask");
    }
    expect(safeNext("/files/../ask")).toBe("/ask");
    expect(safeNext("/files//abc")).toBe("/files//abc");
  });

  it("only follows paths on this site", () => {
    expect(safeNext("/library")).toBe("/library");
    for (const bad of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)"]) {
      expect(safeNext(bad)).toBe("/ask");
    }
  });
});

describe("referenceFor", () => {
  const source = { text: "The tenant may not sublet any part of the home. Guests may stay for three weeks.", chunk_index: 0 } as RetrievalResult;
  const marked = (answer: string) => closestSentence(source.text, referenceFor("Can friends stay?", answer, [source]))?.marked;

  it("marks what the answer opens with, not what it adds later", () => {
    expect(marked("No. Guests may stay for three weeks. Also, the tenant may not sublet any part of the home.")).toMatch(/^Guests/);
  });

  it("uses the whole answer when the opening matches nothing", () => {
    expect(marked("Good question. Here goes. The tenant may not sublet any part of the home.")).toMatch(/sublet/);
  });
});

describe("excerpt", () => {
  const text = "Alpha beta gamma. ".repeat(20) + "The marked one. " + "Delta epsilon zeta. ".repeat(20);

  it("keeps a little context around the marked sentence, in whole words", () => {
    const found = closestSentence(text, "marked one")!;
    const short = excerpt(text, found);
    expect(short.cutBefore && short.cutAfter).toBe(true);
    expect(found.before.endsWith(short.before)).toBe(true);
    expect(found.after.startsWith(short.after)).toBe(true);
    expect((short.before + short.after).length).toBeLessThan(240);
  });

  it("shows the opening when nothing is marked, and all of a short passage", () => {
    expect(excerpt(text, null).before.length).toBeLessThan(240);
    expect(excerpt("Short.", null)).toEqual({ before: "Short.", after: "", cutBefore: false, cutAfter: false });
  });
});
