/**
 * The course "How it works": what a chapter is made of, and how its text is read. The chapters are in `src/content/course`.
 * They are drawn on the server (`components/learn/course`) and written out as Markdown (`lib/seo/chapterText.ts`), both from
 * here. Nothing of this goes to the browser: with it would go the results of every finding.
 */

import library from "@/content/example/library.json";
import questionsFile from "@/content/example/questions.json";
import { POSTS } from "@/content/findings";
import { METRICS, STAGES } from "@/content/pipelines";
import type { ExampleQuestion } from "@/lib/example/types";
import { quoted, readText, type Piece } from "@/lib/findings/text";
import type { Results } from "@/lib/findings/types";
import { isUnit, printerFor } from "@/lib/findings/units";
import type { ChapterSlug } from "./addresses";
import { DEFAULTS, REWORDING_DEFAULTS } from "./defaults";
import type { FindingSlug } from "./findings";
import type { GlossaryId } from "./glossary";
import { WORKED } from "./measuring";
import { partHref, stageHref, type Written } from "./rooms";
import { HOSTED } from "./running";
import type { StepId } from "./steps";
import { learnHref } from "./terms";

/**
 * Text of a chapter, marked as that of a finding is (`lib/findings/types.ts`), with links beside it:
 *
 *   {chunk-size/default_size:chars}   a number from the results file of a finding, as "500 characters". `site/…`, `bm25/…`, `server/…`,
 *                                     `hosted/…`, `worked/…` and `example/…` are in `FACTS` below. A measured number is never typed into a sentence.
 *   [what it says](learn:step-embed)  a link to a place of the course, wherever that is now
 *   [what it says](/findings/…)       a link to another page of the site
 *   [what it says](https://…)         a source. A number that others found stands in the sentence with the link to them.
 *   [Second reading](build:second_reading), [Cost](measure:cost), [Compare two](evaluate:compare)
 *                                     a stage of Build, a metric of Evaluate and a part of it, each by the name it has there. Only in
 *                                     what a site with these rooms says: see `rooms.ts`.
 *   *so* and `so`                     italics, for the name of a thing on the page or in a file, and code
 */
export type Text = string;

/** One of several ways to do something: its plain name, its usual term, what it does, and what it takes. */
export type Way = { name: string; term?: string; text: Text; costs?: Text };

export type Block =
  | { type: "p"; text: Text }
  | { type: "list"; items: readonly Text[]; numbered?: boolean }
  | { type: "ways"; ways: readonly Way[]; numbered?: boolean }
  /** Beside the text: a word explained, or a caveat. */
  | { type: "note"; title: string; text: Text }
  /**
   * Things side by side. The first column names the row. The others hold numbers, set to the right: each quoted from a finding, or
   * with `of: "sums"` worked out as the caption says. With `of: "words"` they hold text.
   */
  | { type: "table"; of?: "words" | "sums"; title: string; head: readonly string[]; rows: readonly (readonly Text[])[]; caption?: Text }
  | { type: "figure"; of: FigureId; caption: Text }
  /** A question of the example on the home page, with a passage it found and what the answer says from it. */
  | { type: "example"; question: string; citation: number; text: Text }
  /** A step of this site's own pipeline, in the words of `steps.ts`, at the address it has always had. */
  | { type: "step"; id: StepId }
  /** Every kind of vector index with its settings, in the words of `indexes.ts`, at the addresses they have always had. */
  | { type: "kinds" }
  /**
   * The last words of a section, in ordinary sentences: what a thing costs, when to skip it, and what this site does. Each is
   * written to stand by itself, and any of them can be left out: a section with no real trade-off says nothing of one.
   */
  | { type: "sum"; costs?: Text; without?: Text; here?: Text };

export type FigureId = "idea" | "ways-to-cut" | "reading-order" | "alike" | "the-prompt" | "found";

export type Section = { id: string; title: string; blocks: readonly Block[] };

type Experiments = { experiments: readonly string[] };
type InARoom = { text: Text; href: string; label: string };

export type Chapter = {
  slug: ChapterSlug;
  /** The usual term of its subject, to stand after its name. */
  term?: string;
  /** What it teaches, in a sentence or two under its name. */
  line: Text;
  /** What the reader can do once they have read it, as the end of the sentence that starts with `ABLE`. */
  able: Text;
  /** What a search result says of it, in the terms people search with. */
  head: { title: string; description: string };
  /** What the chapter is about, for search engines. */
  about: GlossaryId;
  sections: readonly Section[];
  /** What it does not cover, with the way there. */
  leavesOut: readonly Text[];
  /** Where its subject can be tried: with experiments of the lab guide, or in a room as the text says. */
  tryIt: Experiments | InARoom | (Experiments & InARoom);
  /**
   * What the Build room lets people choose of it, and what the Evaluate room measures of it, for a site that does not know its server:
   * the browser shows them once that server has said that it has the rooms. A site that knows says it in its place instead (`courseFor`).
   */
  build?: Text;
  evaluate?: Text;
  /** The findings that measured it, if any did, and what nobody has measured here. */
  measured: { by: readonly FindingSlug[]; not: Text };
};

/** A chapter as it is written: with what is only true of a site with the rooms Build and Evaluate beside what is only true without them. */
export type WrittenChapter = Written<Chapter>;

// ---- The numbers it may quote -------------------------------------------- //

/** The word search of the site (`src/bm25_retriever.py`) runs with the settings that its library, bm25s, starts with. */
const BM25 = { k1: 1.5, b: 0.75 } as const;
/** How much a word counts that stands in a passage so many times, beside one that stands there once. The passage is of average length. */
const repeated = (times: number): number => (times * (BM25.k1 + 1)) / (times + BM25.k1);

/** The most rows of a table that are read from a database (`src/loaders/sqlite_loader.py`), how long a search waits for other wordings (`src/config.py`), and how much is kept of a number in the vectors that a pipeline makes (`src/pipelines/sets.py`). */
const SERVER = { rows_of_a_table: 10_000, wait_for_wordings: 10, bits_of_a_pipeline: 16 } as const;

/**
 * Measured on this site's own server on 25 December 2026, while its next version was planned. They belong to no finding and have no
 * results file, so a text that quotes one says where it is from. The first two are processor time for the vectors of 1,000 passages,
 * with both models rounded to 8 bits and one thread. The third is the time to compare a question with every one of 3,000 passages, and the last two are that of a whole search.
 */
const SERVER_TESTS = { minilm_1000: 74, bge_small_1000: 122, scan_3000_ms: 0.32, search_from_ms: 4, search_to_ms: 11 } as const;

/**
 * From the same tests: what a second reader takes for ten passages, the usual one and a much smaller one, and a small judge for an
 * answer of four sentences and three passages. Processor time, in seconds. The usual reader took 0.9 to 1.0.
 */
const READER_TESTS = { usual: 1, small: 0.06, judge: 1.8 } as const;

const QUESTIONS = questionsFile as unknown as readonly ExampleQuestion[];
export const exampleQuestion = (id: string): ExampleQuestion => {
  const question = QUESTIONS.find((one) => one.id === id);
  if (!question) throw new Error(`The example has no question “${id}”.`);
  return question;
};

/** Where the second reader put the passage behind a number of an answer, in words. */
function rereadPlaceOf(id: string, rank: number): string {
  const { citations, steps } = exampleQuestion(id);
  const passage = citations.find((one) => one.rank === rank)?.chunk_id;
  const place = steps.second_reading.passages?.findIndex((one) => one.chunk_id === passage) ?? -1;
  if (place < 0) throw new Error(`The second reading of “${id}” has no passage ${rank}.`);
  return PLACES[place];
}

const PLACES = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

/** Where the passage behind a number of the answer stood in both searches and after the merge, in words. */
function placesOf(id: string, rank: number): Record<"words" | "meaning" | "merged", string> {
  const { citations, steps } = exampleQuestion(id);
  const passage = citations.find((one) => one.rank === rank)?.chunk_id;
  const place = (order: readonly { chunk_id: string }[] | undefined): string => PLACES[order?.findIndex((one) => one.chunk_id === passage) ?? -1] ?? "nowhere";
  return { words: place(steps.word_search.lists[0]?.passages), meaning: place(steps.meaning_search.lists[0]?.passages), merged: place(steps.merge.passages) };
}

/** What a similarity is, shown on a question of the example: words of the first two passages that meaning search found for it, and of the last of its ten. */
const ALIKE = exampleQuestion("food");
const QUOTED: readonly (readonly [place: number, words: string])[] = [
  [1, "he supplied them with sufficient rations for a year. These consisted of preserved meats and vegetables"],
  [2, "They were also supplied with brandy, and took water enough for two months"],
  [10, "The crew activated the scientific experiments, which included a solar wind detector, a passive seismometer, and a laser retroreflector."],
];
export const alike = (): { question: string; passages: readonly { place: number; similarity: number; quote: string }[] } => ({
  question: ALIKE.question,
  passages: QUOTED.map(([place, quote]) => {
    const found = ALIKE.steps.meaning_search.lists[0]?.passages[place - 1];
    if (typeof found?.score !== "number" || !library.passages.find(({ chunk_id }) => chunk_id === found.chunk_id)?.text.includes(quote)) throw new Error(`Place ${place} of the example no longer holds “${quote}”.`);
    return { place, similarity: Math.round(found.score * 100) / 100, quote };
  }),
});

const under = (group: string, facts: Results["facts"]): Results["facts"] => Object.fromEntries(Object.entries(facts).map(([name, value]) => [`${group}/${name}`, value]));

/** Everything a chapter may quote, each under where it is from. */
export const FACTS: Results["facts"] = {
  ...Object.assign({}, ...POSTS.map(({ slug, results }) => under(slug, results.facts))) as Results["facts"],
  ...under("site", {
    passage_size: DEFAULTS.cut.chunk_size, overlap: DEFAULTS.cut.overlap, dimension: DEFAULTS.embedding.dimension,
    fetched: DEFAULTS.search.passages_fetched, constant: DEFAULTS.search.merge_constant, sent: DEFAULTS.search.passages_sent,
    wordings: REWORDING_DEFAULTS.wordings, ...SERVER,
  }),
  ...under("server", SERVER_TESTS),
  ...under("hosted", HOSTED),
  ...under("worked", WORKED),
  ...under("example/alike", { first: alike().passages[0].similarity, last: alike().passages[2].similarity }),
  ...under("bm25", { ...BM25, twice: repeated(2), ten_times: repeated(10), at_most: BM25.k1 + 1 }),
  ...under("example/food", placesOf("food", 1)),
  ...under("example/voyager", placesOf("voyager", 2)),
  ...under("example/water", { ...placesOf("water", 3), reread: rereadPlaceOf("water", 3) }),
  ...under("reader", READER_TESTS),
};

// ---- How its text is read ------------------------------------------------ //

export type Said = Piece | { type: "link"; href: string; pieces: readonly Piece[] };

const LINK = /\[([^\]]+)\]\(([^()\s]+)\)/g;

/** What goes by a name and not by an address, since the address can change. */
const NAMED: Readonly<Record<string, (name: string) => string>> = {
  learn: learnHref,
  build: (id) => stageHref(oneOf(STAGES, id)),
  // The cards of the metrics have no addresses of their own: they stand together in one part.
  measure: (id) => { oneOf(METRICS, id); return partHref("measure"); },
  evaluate: partHref,
};

function oneOf(known: readonly { id: string }[], id: string): string {
  if (!known.some((one) => one.id === id)) throw new Error(`No stage and no metric is called “${id}”.`);
  return id;
}

/** An address as an author writes it. */
function hrefOf(to: string): string {
  const [, kind, name] = /^([a-z]+):([^/].*)$/.exec(to) ?? [];
  return kind && Object.hasOwn(NAMED, kind) ? NAMED[kind](name) : to;
}

export function readSaid(text: Text): Said[] {
  const said: Said[] = [];
  let at = 0;
  for (const match of text.matchAll(LINK)) {
    said.push(...readText(text.slice(at, match.index)), { type: "link", href: hrefOf(match[2]), pieces: readText(match[1]) });
    at = match.index + match[0].length;
  }
  return [...said, ...readText(text.slice(at))];
}

export const say = (name: string, unit?: string): string => quoted(FACTS, name, unit);

/** A text without its marks, for where there can be none: the head of the page, a list for programs. */
export function plainly(text: Text): string {
  const flat = (pieces: readonly Said[]): string => pieces.map((piece) => (piece.type === "words" ? piece.text : piece.type === "quote" ? say(piece.name, piece.unit) : flat(piece.pieces))).join("");
  return flat(readSaid(text));
}

/**
 * The cells of a table as they are printed. Those under each other have the same decimals, as in the tables of a finding: "60.0%"
 * beside "60.5%". The first column names the rows.
 */
export function cellsOf(rows: readonly (readonly Text[])[]): string[][] {
  const quotes = rows.map((row) => row.map((cell) => /^\{([^{}:]+):([a-z]+)\}$/.exec(cell)));
  const printers = rows[0].map((_, column) => {
    const all = quotes.map((row) => row[column]);
    const unit = all[0]?.[2];
    if (!isUnit(unit) || all.some((quote) => quote?.[2] !== unit)) return null;
    return printerFor(unit, all.map((quote) => FACTS[quote![1]] as number));
  });
  return rows.map((row, r) => row.map((cell, c) => { const print = printers[c]; return print ? print(FACTS[quotes[r][c]![1]] as number) : plainly(cell); }));
}

/** What stands after the sections of a chapter, in the contents of its page too. */
export const LEAVES_OUT = "What this chapter leaves out";
export const TRY_IT = { id: "try", title: "Try it yourself" } as const;
export const MEASURED_IN = { id: "measured", title: "Measured here" } as const;
/** What stands before `able`, under the name of every chapter. */
export const ABLE = "After this chapter you can";
type Sum = Extract<Block, { type: "sum" }>;
/** The sentences of a section's last words, those that it has. */
export const saidLast = ({ costs, without, here }: Sum): Text[] => [costs, without, here].filter((text): text is Text => !!text);
/** Those as they are set: what holds anywhere in one paragraph, and what this site does in the next. */
export const lastWords = ({ costs, without, here }: Sum): Text[][] => [[costs, without], [here]].map((part) => part.filter((text): text is Text => !!text)).filter((part) => part.length > 0);
