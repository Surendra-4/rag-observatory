import { describe, expect, it } from "vitest";
import exampleFile from "@/content/example/library.json";
import { closestSentence, excerpt, foundBy, readable, referenceFor, withMark } from "@/lib/utils/evidence";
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

  it("marks what a passage has of the sentence it begins inside of only when no whole sentence will do", () => {
    const text = "is the substance of the Milky Way galaxy. A telescope shows the Milky Way as a crowd of stars. It rained.";
    const asked = "What is the Milky Way galaxy, its substance?";
    expect(closestSentence(text, asked)?.marked).toMatch(/^is the substance/);
    expect(closestSentence(text, asked, true)?.marked).toBe("A telescope shows the Milky Way as a crowd of stars.");
    expect(closestSentence("is the substance of the Milky Way galaxy. It rained.", asked, true)?.marked).toMatch(/^is the substance/);
  });

  it("does not take the stop after a title or an initial for the end of a sentence", () => {
    const text = "It was late. The plan came from Mr. J. T. Maston of the Gun Club. Nobody slept.";
    expect(closestSentence(text, "Whose plan was it, Maston of the Gun Club?")?.marked).toBe("The plan came from Mr. J. T. Maston of the Gun Club.");
  });

  it("works in other scripts", () => {
    expect(closestSentence("Кошки спят. Собаки лают.", "почему собаки лают")?.marked).toBe("Собаки лают.");
  });
});

describe("readable", () => {
  it("keeps every word of a passage that begins in the middle of a sentence, and says there is more before it", () => {
    for (const text of ["part of the home. Guests may stay.", "’s surface and makes it smooth.", "-one parts of oxygen.", ", and then they left."]) {
      expect(readable({ text, chunk_index: 3 })).toEqual({ text, before: true });
    }
  });

  it("drops the stop that ended a sentence, and the line before a cell of a table", () => {
    const begins = (text: string) => readable({ text, chunk_index: 3 });
    expect(begins("? The best gap grows.")).toEqual({ text: "The best gap grows.", before: true });
    expect(begins("| Orbited the Moon from October 2007 | China")).toEqual({ text: "Orbited the Moon from October 2007 | China", before: true });
    expect(begins(".” Then they left.")).toEqual({ text: "Then they left.", before: true });
  });

  it("keeps a number, and says that there is more before it", () => {
    expect(readable({ text: "308 photographs were taken.", chunk_index: 3 })).toEqual({ text: "308 photographs were taken.", before: true });
    expect(readable({ text: "4,308 photographs were taken.", chunk_index: 0 })).toEqual({ text: "4,308 photographs were taken.", before: false });
  });

  // Stored by the version before, whose passages began 50 characters back from the end of the one in front, wherever that was.
  it("leaves out what is left of a cut word where the server says that the first one is that", () => {
    const old = (text: string) => readable({ text, chunk_index: 3, begins_mid_word: true });
    expect(old("eep helps memory. Rereading does not.")).toEqual({ text: "helps memory. Rereading does not.", before: true });
    expect(old("08 photographs were taken.")).toEqual({ text: "photographs were taken.", before: true });
    expect(old("ept. The best gap grows.")).toEqual({ text: "The best gap grows.", before: true });
    expect(old("rth | China | 2007")).toEqual({ text: "China | 2007", before: true });
    const passage = { text: "eep helps memory. Rereading only makes a text familiar.", chunk_index: 3, begins_mid_word: true };
    expect(withMark(passage, "Does rereading make a text familiar?")).toMatchObject({ text: "helps memory. Rereading only makes a text familiar.", found: { before: "helps memory. ", marked: "Rereading only makes a text familiar." } });
  });

  it("keeps a whole first word, in small letters too, where it does not say so", () => {
    for (const begins_mid_word of [undefined, false]) {
      expect(readable({ text: "sleep helps memory.", chunk_index: 3, begins_mid_word })).toEqual({ text: "sleep helps memory.", before: true });
    }
    expect(readable({ text: "eep", chunk_index: 3, begins_mid_word: true }).text).toBe("eep"); // there is nothing else to show
  });

  it("finds no passage of the example that begins inside a word", () => {
    const { passages } = exampleFile;
    // A passage begins with the last words of the one before it. What stands before those is not in the passage.
    const shared = ({ text }: { text: string }, i: number) => {
      const previous = passages[i - 1].text;
      let length = Math.min(previous.length, text.length);
      while (length && !previous.endsWith(text.slice(0, length))) length--;
      return { length, before: previous.at(-length - 1) ?? " " };
    };
    const later = passages.map((passage, i) => passage.chunk_index ? { text: passage.text, ...shared(passage, i) } : null).filter((passage) => passage !== null);
    expect(later.filter(({ length }) => length > 0).length).toBeGreaterThan(200);
    expect(later.filter(({ length, before }) => length > 0 && /\S/.test(before)).map(({ text }) => text.slice(0, 40))).toEqual([]);
  });

  it("keeps the last word of a long passage, whatever it ends in", () => {
    const table = `${"Room | Rent | Deposit | ".repeat(20)}Attic | 640 | included`;
    for (const text of [table, `${table},`, "Whole words here. ".repeat(25) + "and then more"]) {
      expect(readable({ text, chunk_index: 0 })).toEqual({ text, before: false });
    }
  });

  const PDF = "How memory works\nRereading makes a text feel familiar, and it is easy to take that for knowing it. A test shows\nwhat is missing while there is still time to learn it. It does not have to be a formal test.";

  it("leaves out the line breaks that the width of a page made, by the kind of the file, and keeps the others", () => {
    expect(readable({ text: PDF, chunk_index: 0, document_name: "How memory works.pdf" }).text).toBe(PDF.replace("shows\nwhat", "shows what"));
    const rows = "Apollo 11 | 16 July 1969 | Saturn V | United States | Moon | First landing on the Moon by people\nLuna 16 | 12 September 1970 | Proton";
    expect(readable({ text: rows, chunk_index: 0, document_name: "missions.csv" }).text).toBe(rows);
  });

  it("joins a first line of which only the end is here, however short that is", () => {
    const text = "far more.\nrereading makes a text feel familiar, and it is easy to take that for knowing it, as everyone\nhas seen.";
    expect(readable({ text, chunk_index: 4, document_name: "a.pdf" })).toEqual({ text: text.replaceAll("\n", " "), before: true });
    expect(readable({ text: text.replace("far", "Far"), chunk_index: 4, document_name: "a.pdf" }).text).toMatch(/^Far more\.\n/); // a line of its own, as far as anyone can tell
  });

  it("is cut into sentences after that, so that what is marked is a whole one", () => {
    const { text, found } = withMark({ text: PDF, chunk_index: 0, document_name: "How memory works.pdf" }, "what is missing while there is still time to learn it?");
    expect(found?.marked).toBe("A test shows what is missing while there is still time to learn it.");
    expect(found && found.before + found.marked + found.after).toBe(text);
    expect(withMark({ text: PDF, chunk_index: 0 }, undefined).found).toBeNull();
  });

  it("leaves complete passages alone", () => {
    for (const p of [
      { text: "Whole sentence.", chunk_index: 2 }, { text: "lower case title", chunk_index: 0 }, { text: "oneword", chunk_index: 2 }, { text: ".NET runs here.", chunk_index: 2 },
      { text: "- Guests may stay", chunk_index: 2 }, { text: "‘Guests may stay,’ he said.", chunk_index: 2 }, { text: "| Room | Rent", chunk_index: 0 },
    ]) {
      expect(readable(p)).toEqual({ text: p.text, before: false });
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
      expect(safeNext(bad)).toBe("/");
    }
    expect(safeNext("/files/abc?tab=steps#cut")).toBe("/files/abc?tab=steps#cut");
  });

  it("is not fooled by dots that leave two slashes at the start of the path", () => {
    for (const bad of ["/.//other.example", "/files/..//other.example", "/.\\/other.example", "/%2e//other.example", "/./\t/other.example/path?a=1"]) {
      expect(safeNext(bad)).toBe("/");
    }
    expect(safeNext("/files/../ask")).toBe("/ask");
    expect(safeNext("/files//abc")).toBe("/files//abc");
  });

  it("only follows paths on this site", () => {
    for (const good of ["/library", "/ask", "/"]) expect(safeNext(good)).toBe(good);
    for (const bad of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)"]) {
      expect(safeNext(bad)).toBe("/");
    }
  });

  it("does not lead to a page that signs someone in, where a link can bring a token of its writer's", () => {
    for (const bad of ["/auth/callback#access_token=x", "/files/../auth/callback#access_token=x", "/auth", "/login?next=/files", "/signup", "/reset?token=x", "/reset/"]) {
      expect(safeNext(bad)).toBe("/");
    }
    expect(safeNext("/authors")).toBe("/authors");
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
