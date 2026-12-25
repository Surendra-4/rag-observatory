import { describe, expect, it } from "vitest";
import { problemsIn } from "@/lib/findings/check";
import type { Block, Post, Results, SectionId } from "@/lib/findings/types";

const results: Results = {
  made: {
    script: "scripts/findings/cut.py", on: "2026-12-24", commit: "abc1234", seconds: 90,
    data: [{ name: "Papers", what: "Some papers.", license: "CC BY 4.0", source: "https://example.org/papers" }],
    models: { embedding: "all-MiniLM-L6-v2" }, settings: { passages: 10 }, machine: "A laptop",
  },
  facts: { recall: 0.864, best: "Word search", size: 500 },
  sweeps: {
    size: {
      title: "Found by passage size", x: { label: "Passage size", unit: "chars", log: true }, y: { label: "Found", unit: "share" }, usual: 500,
      series: [{ name: "Word search", points: [{ x: 250, y: 0.8 }, { x: 500, y: 0.864 }] }],
    },
  },
  bars: { search: { title: "Found by each search", y: { label: "Found", unit: "share" }, bars: [{ name: "Word search", value: 0.864 }] } },
  tables: { all: { title: "All of it", columns: [{ key: "size", label: "Passage size", unit: "chars" }, { key: "found", label: "Found", unit: "share" }], rows: [{ size: 500, found: "not measured" }] } },
};

const text = (words: string): Block => ({ type: "p", text: words });
const wayIn: Block = { type: "try", text: "Cut a file of your own.", href: "/files?cut=1", label: "Open Files" };

/** A sound post, with something else in one of its sections or in its results. */
function post(changed: Partial<Record<SectionId, Block[]>> = {}, other: Partial<Post> = {}, measured: Partial<Results> = {}): Post {
  const ids: SectionId[] = ["tested", "result", "means", "do", "wrong", "try"];
  return {
    slug: "cut", title: "How long should a passage be?", answer: "Short. It found {recall:share}.", date: "2026-12-24", topics: ["passages"],
    results: { ...results, ...measured },
    sections: ids.map((id) => ({ id, title: "A title", blocks: changed[id] ?? (id === "try" ? [wayIn] : [text("Some words.")]) })),
    ...other,
  };
}

describe("a sound post", () => {
  it("has no problems, with every kind of block in it", () => {
    const blocks: Block[] = [
      text("*{best}* found {recall:share} at {size:chars}. I sent the best 5."),
      { type: "list", items: ["`chunk_size={size:plain}`", "One digit: 5."] },
      { type: "sweep", of: "size", caption: "It rises to {recall:share}." },
      { type: "bars", of: "search", caption: "One search." },
      { type: "table", of: "all" },
      { type: "sets", of: [{ bars: "search", name: "Papers" }, { bars: "search", name: "Articles" }], caption: "Two sets." },
      { type: "note", title: "BM25", text: "Word search." },
    ];
    expect(problemsIn(post({ result: blocks }))).toEqual([]);
  });
});

describe("a text", () => {
  const problems = (words: string) => problemsIn(post({ means: [text(words)] }));

  it("that quotes a fact the results do not have is found, wherever it stands", () => {
    expect(problems("It found {reach:share}.")).toEqual(["cut, means: {reach:share} quotes a fact that the results do not have. In “It found {reach:share}.”"]);
    const elsewhere: Block[] = [
      { type: "list", items: ["Fine.", "{one:share}"] }, { type: "sweep", of: "size", caption: "{two:share}" }, { type: "bars", of: "search", caption: "{three:share}" },
      { type: "table", of: "all", caption: "{four:share}" }, { type: "note", title: "{five}", text: "{six:share}" }, { ...wayIn, text: "{seven:share}", label: "{eight:share}" } as Block, text("*{nine:share}* `{ten:share}`"),
    ];
    const found = problemsIn(post({ do: elsewhere }, { title: "{eleven:share}", answer: "{recall:share} {twelve:share}" }));
    for (const name of ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]) expect(found.join("\n")).toContain(`{${name}`);
  });

  it("is not taken in by what every object has", () => {
    expect(problems("It was {constructor}.").join()).toContain("do not have");
    expect(problemsIn(post({ result: [{ type: "bars", of: "toString", caption: "x" }] })).join()).toContain("no bars “toString”");
  });

  it("that quotes a number without its unit, or a word with one, is found", () => {
    expect(problems("It found {recall}.").join()).toContain("{recall} needs a unit");
    expect(problems("It found {recall:percent}.").join()).toContain("{recall:percent} needs a unit");
    expect(problems("It was {best:share}.").join()).toContain("{best:share} gives a unit to a word");
  });

  it("that quotes a number as something it cannot be is found", () => {
    expect(problems("It found {size:share}.").join()).toContain("500 is no share");
  });

  it("with a number typed by hand is found, though not in code", () => {
    expect(problems("It found 86% of them at 500 characters.")).toHaveLength(2);
    expect(problems("It missed {size:count} of 8.").join()).toContain("“… of 8” was typed by hand");
    expect(problems("Set `chunk_size=500` and use FAISS `1.16`.")).toEqual([]);
    expect(problemsIn(post({}, { title: "Are 500 characters enough?" })).join()).toContain("“500 characters” was typed by hand");
  });

  it("with a mark that has no partner is found", () => {
    for (const words of ["It found {recall:share.", "It was *so.", "It was `so.", "It found recall:share}.", "It was [so."]) expect(problems(words).join()).toContain("has no partner");
  });
});

describe("a term", () => {
  it("leads to the glossary once, from running text", () => {
    const blocks: Block[] = [text("Word search ([BM25](bm25))."), { type: "list", items: ["The [merge](rrf)."] }, { type: "note", title: "Recall", text: "The [share](recall)." }];
    expect(problemsIn(post({ means: blocks }))).toEqual([]);
    expect(problemsIn(post({ means: [...blocks, text("[BM25](bm25) again.")] }))).toEqual(["cut, the terms: “bm25” is there twice"]);
    expect(problemsIn(post({ means: [text("[Magic](magic).")] }))).toEqual(["cut, the terms: the glossary has no “magic”"]);
  });

  it("is not linked where all of the text is a link already, or can be none", () => {
    const caption: Block = { type: "sweep", of: "size", caption: "The [share](recall)." };
    const changed = post({ result: [caption] }, { title: "What is [BM25](bm25)?", answer: "[Short](chunk). It found {recall:share}." });
    expect(problemsIn(changed).filter((problem) => problem.includes("there can be no link"))).toHaveLength(3);
  });
});

describe("the answer", () => {
  it("is found where its first sentence, the verdict, quotes more than one number", () => {
    const answer = (words: string) => problemsIn(post({}, { answer: words }));
    expect(answer("{best}, with {recall:share}. At {size:chars}, it was {recall:share}.")).toEqual([]);
    expect(answer("Short: {recall:share} at {size:chars}. That is all.").join()).toContain("its first sentence, which stands alone in the list, quotes 2 numbers");
  });
});

describe("a chart of several sets", () => {
  const problems = (names: string[], bars: Results["bars"] = {}) =>
    problemsIn(post({ result: [{ type: "sets", of: names.map((bars) => ({ bars, name: "Papers" })), caption: "All of them." }] }, {}, { bars: { ...results.bars, ...bars } })).join();
  const { search } = results.bars;

  it("needs two sets that the results have, which measure the same share", () => {
    expect(problems(["search"])).toContain("needs two at least");
    expect(problems(["search", "lost"])).toContain("no bars “lost”");
    expect(problems(["search", "other"], { other: { ...search, title: "Something else" } })).toContain("do not all measure the same");
    const timed = { ...search, y: { label: "Time", unit: "ms" as const } };
    expect(problems(["one", "two"], { one: timed, two: timed })).toContain("can only show shares");
  });
});

describe("a post", () => {
  it("has its six sections in their order, each with something in it", () => {
    const { sections } = post();
    expect(problemsIn(post({}, { sections: sections.slice(1) })).join()).toContain("should be tested, result, means, do, wrong, try");
    expect(problemsIn(post({}, { sections: [...sections].reverse() })).join()).toContain("should be tested, result");
    expect(problemsIn(post({ means: [] }))).toEqual(["cut, means: there is nothing in it"]);
  });

  it("ends in a way into a room, on this site", () => {
    expect(problemsIn(post({ try: [text("Try it.")] })).join()).toContain("no way into a room");
    expect(problemsIn(post({ try: [{ ...wayIn, href: "//elsewhere.example" } as Block] })).join()).toContain("does not begin with “/”");
  });

  it("has an answer with a number, a real day, one to three topics and a slug that can be an address", () => {
    expect(problemsIn(post({}, { answer: "Short ones." })).join()).toContain("quotes no number");
    expect(problemsIn(post({}, { date: "2026-02-30" })).join()).toContain("“2026-02-30” is no day");
    expect(problemsIn(post({}, { date: "24 December" })).join()).toContain("is no day");
    expect(problemsIn(post({}, { topics: [] })).join()).toContain("one to three");
    expect(problemsIn(post({}, { slug: "Cut size" })).join()).toContain("the slug");
  });

  it("names charts and tables that the results have", () => {
    const blocks: Block[] = [{ type: "sweep", of: "a", caption: "x" }, { type: "bars", of: "b", caption: "x" }, { type: "table", of: "c" }];
    expect(problemsIn(post({ result: blocks }))).toEqual(["cut, result: the results have no sweep “a”", "cut, result: the results have no bars “b”", "cut, result: the results have no table “c”"]);
  });
});

describe("what a chart is about", () => {
  const sweep = { type: "sweep", of: "size", caption: "It rises." } as const;

  it("is a line or a bar that is in it", () => {
    expect(problemsIn(post({ result: [{ ...sweep, about: "Word search" }, { type: "bars", of: "search", caption: "One.", about: "Word search" }] }))).toEqual([]);
    expect(problemsIn(post({ result: [{ ...sweep, about: "Merged" }, { type: "bars", of: "search", caption: "One.", about: "Merged" }] }))).toEqual([
      "cut, result: a chart is about “Merged”, which is not in it", "cut, result: a chart is about “Merged”, which is not in it",
    ]);
  });

  it("is in the list a chart of the post, with its mark on one of the points", () => {
    expect(problemsIn(post({ result: [sweep] }, { chart: { of: "size", at: "size" } }))).toEqual([]);
    expect(problemsIn(post({ result: [sweep] }, { chart: { of: "time" } }))).toEqual(["cut, the chart in the list: no chart of the post is of “time”"]);
    expect(problemsIn(post({ result: [sweep] }, { chart: { at: "recall" } }))).toEqual(["cut, the chart in the list: its mark stands at “recall”, where the chart has no point"]);
  });
});

describe("the results", () => {
  const { size } = results.sweeps;
  const line = (name: string, points = [{ x: 250, y: 0.5 }]) => ({ name, points });
  const found = (measured: Partial<Results>) => problemsIn(post({}, {}, measured)).join("\n");
  /** As a results file can be, whose units nobody has looked at. */
  const unknown = "percent" as "share";

  it("have units that there are, and numbers that fit them", () => {
    expect(found({ sweeps: { size: { ...size, x: { label: "Passage size", unit: unknown } } } })).toContain("the unit “percent”");
    expect(found({ sweeps: { size: { ...size, series: [line("a", [{ x: 250, y: 86 }])] } } })).toContain("86 is no share");
    expect(found({ sweeps: { size: { ...size, series: [line("a", [{ x: 0, y: 0.5 }])] } } })).toContain("0 has no place on an axis whose steps multiply");
    expect(found({ bars: { search: { ...results.bars.search, bars: [{ name: "a", value: -1 }] } } })).toContain("-1 is no share");
    expect(found({ tables: { all: { ...results.tables.all, columns: [{ key: "size", label: "x", unit: unknown }] } } })).toContain("the unit “percent”");
  });

  it("have one to five lines in a chart, each with a name of its own and at least one point", () => {
    expect(found({ sweeps: { size: { ...size, series: [] } } })).toContain("it has 0 lines");
    expect(found({ sweeps: { size: { ...size, series: ["a", "b", "c", "d", "e", "f"].map((name) => line(name)) } } })).toContain("it has 6 lines");
    expect(found({ sweeps: { size: { ...size, series: [line("a"), line("a")] } } })).toContain("“a” is there twice");
    expect(found({ sweeps: { size: { ...size, series: [line("a", [])] } } })).toContain("“a” has no points");
  });

  it("have a number or a word in every place of a table", () => {
    const rows = [{ size: 500, found: 0.8 }, { size: 700 }] as unknown as Results["tables"][string]["rows"];
    expect(found({ tables: { all: { ...results.tables.all, rows } } })).toContain("“found” of row 2: undefined is neither a number nor a word");
  });

  it("say when they were made, and on what, with its licence and its address", () => {
    const { made } = results;
    expect(found({ made: { ...made, on: "yesterday" } })).toContain("“yesterday” is no day");
    expect(found({ made: { ...made, data: [] } })).toContain("does not say what it was measured on");
    expect(found({ made: { ...made, data: [{ ...made.data[0], license: "", source: "a disk" }] } })).toMatch(/licence of “Papers” is missing[^]*is no address: “a disk”/);
  });
});
