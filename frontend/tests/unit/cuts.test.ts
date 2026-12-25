import { describe, expect, it } from "vitest";
import { beginningOf, between, carriedOver, lengthOf, stretchesOf, whyOther } from "@/components/files/cuts";
import type { ChunkPreview, DocumentInNumbers, DocumentPassage } from "@/lib/api/study";

/** Passages as they are stored, all on one page unless `pages` says otherwise. */
const stored = (texts: string[], pages: Array<number | null> = []): DocumentPassage[] =>
  texts.map((text, i) => ({ chunk_id: `c:${i}`, chunk_index: i, page_number: pages[i] ?? null, text, chars: text.length }));

describe("between", () => {
  it("names both ends, or one length when all are as long", () => {
    expect(between(212, 1498)).toBe("212 to 1,498 characters");
    expect(between(212, 212)).toBe("212 characters");
    expect(between(1, 1)).toBe("1 character");
  });
});

describe("lengthOf", () => {
  it("is how long a passage is, and how much of it is here when the rest did not come", () => {
    const [whole] = stored(["The rent is due."]);
    expect(lengthOf(whole)).toBe("16 characters");
    expect(lengthOf({ ...whole, text: "x".repeat(20_000), chars: 45_210 })).toBe("the first 20,000 of 45,210 characters");
  });

  it("counts an emoji as one character, as the server does", () => {
    const [passage] = stored(["Well done 👍"]);
    expect(lengthOf({ ...passage, chars: 11 })).toBe("11 characters");
    expect(lengthOf({ ...passage, chars: 12 })).toBe("the first 11 of 12 characters");
  });
});

describe("carriedOver", () => {
  const FIRST = "The rent is due on the first day of every month.";
  const NEXT = "day of every month. A dog needs the owner's word.";
  const [first, next] = stored([FIRST, NEXT]);

  it("counts what a passage repeats from the end of the one before it", () => {
    expect(carriedOver(next, first, 20)).toBe("day of every month.".length);
    expect(carriedOver(first, undefined, 20)).toBe(0);
  });

  it("is nothing across two pages, because every page is cut on its own", () => {
    const [last, start] = stored([FIRST, NEXT], [1, 2]);
    expect(carriedOver(start, last, 20)).toBe(0);
  });

  it("is not looked for where the one before did not come whole, because its end is not known", () => {
    expect(carriedOver(next, { ...first, chars: first.chars + 1 }, 20)).toBe(0);
  });

  it("still finds it in a file that was cut with a larger overlap than the server uses now", () => {
    expect(carriedOver(next, first, 0)).toBe("day of every month.".length);
    expect(carriedOver(next, first, 10)).toBe("day of every month.".length);
  });

  it("takes the longest repeat within today's overlap when the text repeats itself", () => {
    const [before, after] = stored(["ha ha ha ha ha ha", "ha ha ha ha ho"]);
    expect(carriedOver(after, before, 5)).toBe("ha ha".length);
    expect(carriedOver(after, before, 11)).toBe("ha ha ha ha".length);
  });

  it("does not take a letter or two for a repeat, unless the overlap is that small", () => {
    const [before, after] = stored(["Bring a pen and a", "a ruler."]);
    expect(carriedOver(after, before, 50)).toBe(0);
    const [short, small] = stored(["Bring a pen and", "and a ruler."]);
    expect(carriedOver(small, short, 50)).toBe(0);
    expect(carriedOver(small, short, 5)).toBe("and".length);
  });

  it("finds a whole passage repeated when that is shorter than the least that counts", () => {
    const [before, after] = stored(["Yes.", "Yes. No."]);
    expect(carriedOver(after, before, 50)).toBe("Yes.".length);
  });
});

describe("beginningOf", () => {
  it("puts the passages together again, with nothing twice", () => {
    expect(beginningOf(stored(["One two three four.", "three four. Five six seven.", " six seven. Eight."]), 11)).toEqual({ text: "One two three four. Five six seven. Eight.", passages: 3, acrossPages: false });
  });

  it("puts a space where nothing was repeated, and an empty line between two pages", () => {
    expect(beginningOf(stored(["The first page.", "Its second half.", "Another page."], [1, 1, 2]), 0)).toEqual({ text: "The first page. Its second half.\n\nAnother page.", passages: 3, acrossPages: true });
  });

  it("stops after the passage that makes it long enough, and never inside one", () => {
    const passages = stored(["aaaa bbbb", "cccc dddd", "eeee ffff"]);
    expect(beginningOf(passages, 0, 12)).toMatchObject({ text: "aaaa bbbb cccc dddd", passages: 2 });
    expect(beginningOf(passages, 0, 1)).toMatchObject({ text: "aaaa bbbb", passages: 1 });
    expect(beginningOf([], 50)).toEqual({ text: "", passages: 0, acrossPages: false });
  });
});

describe("whyOther", () => {
  const cut = { chunk_size: 500, overlap: 50 };
  const doc = { passages: 2, shortest_passage: 163, longest_passage: 466, format: "pdf", cut } as DocumentInNumbers;
  const tried = (chars: number[], sizes = cut) => ({ ...sizes, passages: chars.map((n) => ({ chars: n })) }) as ChunkPreview;
  const whole = { text: "", passages: 2, acrossPages: false };

  it("says nothing where the numbers are the stored ones, or other sizes are tried", () => {
    expect(whyOther(doc, whole, tried([163, 466]))).toBeNull();
    expect(whyOther(doc, { ...whole, acrossPages: true }, tried([120, 180], { chunk_size: 200, overlap: 50 }))).toBeNull();
    expect(whyOther(doc, { ...whole, acrossPages: true }, tried([120, 180], { chunk_size: 500, overlap: 0 }))).toBeNull();
  });

  it("gives the reason, by the name that the pages of such a file have", () => {
    const [across, part] = [{ ...whole, acrossPages: true }, { ...whole, passages: 1 }];
    expect(whyOther(doc, across, tried([195, 486]))).toBe("The stored passages have other numbers, because each page of the file was cut on its own.");
    expect(whyOther({ ...doc, format: "xlsx" }, across, tried([195, 486]))).toMatch(/because each sheet of the file/);
    expect(whyOther(doc, part, tried([163]))).toBe("The stored passages have other numbers, because this is only the beginning of the file.");
    expect(whyOther(doc, { ...part, acrossPages: true }, tried([163]))).toBe("The stored passages have other numbers, because this is only the beginning of the file and each page of the file was cut on its own.");
    expect(whyOther(doc, whole, tried([163, 470]))).toBe("The stored passages have other numbers, because the file was cut with other sizes or by an earlier version of this site.");
  });
});

describe("stretchesOf", () => {
  const whole = (text: string, texts: string[], overlap: number) =>
    stretchesOf(text, texts.map((t) => ({ text: t })), overlap).map((s) => s.gap + s.own + s.shared).join("");

  it("divides a text into what each passage adds, and marks what the next one begins with", () => {
    const TEXT = "One two three. Four five six. Seven eight.";
    expect(stretchesOf(TEXT, [{ text: "One two three." }, { text: "two three. Four five six." }, { text: "five six. Seven eight." }], 10)).toEqual([
      { gap: "", own: "One ", shared: "two three." },
      { gap: " ", own: "Four ", shared: "five six." },
      { gap: " ", own: "Seven eight.", shared: "" },
    ]);
  });

  it("shares nothing without an overlap, also where a passage begins like the one before ended", () => {
    expect(stretchesOf("no no no no", [{ text: "no no" }, { text: "no no" }], 0)).toEqual([
      { gap: "", own: "no no", shared: "" },
      { gap: " ", own: "no no", shared: "" },
    ]);
  });

  it("keeps the text as it was written where the server has changed its white space", () => {
    const TEXT = "One two.\n\n  Three   four.\nFive.";
    const cut = ["One two. Three   four.", "four. Five."];
    expect(whole(TEXT, cut, 6)).toBe(TEXT);
    expect(stretchesOf(TEXT, cut.map((text) => ({ text })), 6)[0]).toEqual({ gap: "", own: "One two.\n\n  Three   ", shared: "four." });
  });

  it("holds when a passage is shorter than the overlap, so that the next one repeats it whole", () => {
    const TEXT = "Aaaa bbbb cccc. No. Dddd eeee.";
    const cut = ["Aaaa bbbb cccc.", "bbbb cccc. No.", "cccc. No. Dddd eeee."];
    const stretches = stretchesOf(TEXT, cut.map((text) => ({ text })), 10);
    expect(stretches[1]).toEqual({ gap: " ", own: "", shared: "No." });
    expect(whole(TEXT, cut, 10)).toBe(TEXT);
  });
});
