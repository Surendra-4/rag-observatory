/**
 * Findings: experiments, written up. A post is data: what was measured (a results file that a script in this
 * repository wrote) and what is said about it (blocks of text that quote their numbers from that file).
 *
 * This file is the contract between the people who run an experiment and write its post
 * (`src/content/findings/<slug>.json` and `<slug>.ts`) and the pages that show it (`src/components/findings`).
 */

/** How a number is printed: 0.86 as "86%", 1.4 as "1.4 ms", 1536 as "1.5 KB", 500 as "500 characters", 3.2 as "3.2 times". */
export type Unit = "share" | "ms" | "s" | "count" | "bytes" | "chars" | "times" | "plain";

export type Axis = {
  /** What is counted along it, in plain words: "Passage size". */
  label: string;
  unit: Unit;
  /** The values that were tried multiply (200, 400, 800): space them evenly. */
  log?: boolean;
};

/** One line of a chart: a name, and a point for each value that was tried. */
export type Series = {
  /** The plain name: "Word search". */
  name: string;
  /** The usual term beside it: "BM25". */
  term?: string;
  points: readonly { x: number; y: number }[];
  /** Where the lines are values of another setting: this is the one the product starts with, and the chart starts on it. */
  usual?: boolean;
};

/** What happened to one measure as one setting was changed. */
export type Sweep = {
  title: string;
  x: Axis;
  y: Axis;
  series: readonly Series[];
  /** The value the product starts with, to be marked on the chart. */
  usual?: number;
};

/** One measure of a few named things, side by side. */
export type Bars = {
  title: string;
  y: Axis;
  bars: readonly { name: string; term?: string; value: number }[];
};

export type Column = { key: string; label: string; unit: Unit | "text" };

/** The numbers behind a chart, or more of them than a chart can hold. */
export type Table = {
  title: string;
  columns: readonly Column[];
  rows: readonly Readonly<Record<string, number | string>>[];
};

/** What made the numbers, so that anyone can make them again. */
export type Made = {
  /** The script, from the repository's root: "scripts/findings/chunk_size.py". */
  script: string;
  /** The day it ran, as 2026-12-24. */
  on: string;
  /** The commit of the pipeline code it ran, or "uncommitted" with the day. */
  commit: string;
  /** How long the whole run took. */
  seconds: number;
  data: readonly {
    name: string;
    /** What it is, in a sentence, and how much of it was used. */
    what: string;
    license: string;
    /** Where it comes from: an address. */
    source: string;
    version?: string;
  }[];
  /** What did the work, by role: { embedding: "…", "second reading": "…" }. */
  models: Readonly<Record<string, string>>;
  /** Every setting that was held fixed. */
  settings: Readonly<Record<string, number | string | boolean>>;
  /** What it ran on, in a few words: time measurements mean nothing without it. */
  machine: string;
};

/** A results file: `src/content/findings/<slug>.json`, written by `made.script` and by nothing else. */
export type Results = {
  made: Made;
  /** Single numbers and words that sentences quote, by name. */
  facts: Readonly<Record<string, number | string>>;
  sweeps: Readonly<Record<string, Sweep>>;
  bars: Readonly<Record<string, Bars>>;
  tables: Readonly<Record<string, Table>>;
};

/**
 * Text that may quote the results: "{recall_at_5:share}" prints the fact `recall_at_5` as a share ("86%"),
 * "{best_size:chars}" as characters ("500 characters"), "{best_name}" a word as it stands. A measured number is
 * never typed into a sentence: it is quoted from the file, so that the text cannot drift from the data.
 * "*so*" sets a word in italics and "`so`" as code. "[BM25](bm25)" leads to a term of the glossary, by its id there: once in
 * a post, where the term first stands, and only in a paragraph, a list or a note. There is no other markup.
 */
export type Text = string;

/**
 * `about` of a chart is the name of the line or the bar that it is about, which is drawn in the one colour. Without it that
 * is the line of the setting this site starts with, or else "Merged", its own search, or else the first line. Of bars it can be none.
 */
export type Block =
  | { type: "p"; text: Text }
  | { type: "list"; items: readonly Text[]; numbered?: boolean }
  /** A chart of `results.sweeps[of]`, with the sentence that says what to see in it. */
  | { type: "sweep"; of: string; caption: Text; about?: string }
  /** A chart of `results.bars[of]`. */
  | { type: "bars"; of: string; caption: Text; about?: string }
  /** Several charts of `results.bars` that measure the same share, each on one set of files, as one chart: each under the name of its set. */
  | { type: "sets"; of: readonly { bars: string; name: Text }[]; caption: Text; about?: string }
  /** `results.tables[of]`. */
  | { type: "table"; of: string; caption?: Text }
  /** Beside the text: a term explained, or a caveat. */
  | { type: "note"; title: string; text: Text }
  /** The way into a room, where the reader can do the same on their own files. `href` begins with "/". */
  | { type: "try"; text: Text; href: string; label: string };

/** The parts of a post, always in this order. */
export type SectionId = "tested" | "result" | "means" | "do" | "wrong" | "try";

export type Post = {
  /** In the address: "chunk-size". */
  slug: string;
  /** The question, as someone would ask it. */
  title: string;
  /** The short answer: two or three sentences, with the one number that carries it. The first is the verdict, which stands alone in the list, and quotes one number at most. */
  answer: Text;
  /** What a search result says of it, in the terms people search with. Without it, that is the question and the short answer. */
  head?: { title: Text; description: Text };
  /** Two or three ways on, at its end: the part of the guide that explains its subject, and the posts nearest to it. */
  next?: readonly { href: string; label: string }[];
  /** The day it was written, as 2026-12-24. */
  date: string;
  /** One to three plain words to find it by: "passages", "search". */
  topics: readonly string[];
  results: Results;
  /**
   * The small chart beside the question in the list: one of the charts of this post, by its `of`, and the fact that says at
   * which value its mark stands. Without it that is the first chart, marked where this site starts, or at the end of the line.
   */
  chart?: { of?: string; at?: string };
  /**
   * The figure of the mail about this post (lib/findings/mail.ts). `of` names a sweep or bars of the results: of a sweep the
   * line that it is about is drawn. Without it that is the chart in the list, where it is one row of bars or one line.
   * `source` is the sentence under it that says where the numbers are from; without it the data is named.
   */
  mailed?: { of?: string; source?: Text };
  /** What I tested; what came out; what I think it means; what I would do; where this could be wrong; try it yourself. */
  sections: readonly { id: SectionId; title: string; blocks: readonly Block[] }[];
};
