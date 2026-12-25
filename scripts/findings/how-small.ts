/**
 * Measures how small a vector can get before search suffers, for the post of that name.
 *
 * There are five ways to keep less of a vector, and each is tried at several sizes. The index lab's own code builds them:
 * "Your own", with one pile, one short form, and every vector of the pile scored. For each it is measured which share of
 * the true nearest ten its short forms find alone, and which share they find when the best of them are checked again
 * against the whole vectors. Some are measured again in smaller libraries.
 *
 * From the repository's root, with a FOLDER for the vectors:
 *
 *   python scripts/findings/how_small_vectors.py FOLDER
 *   frontend/node_modules/.bin/esbuild scripts/findings/how-small.ts --bundle --platform=node --format=esm \
 *     --tsconfig=frontend/tsconfig.json --outfile=FOLDER/how-small.mjs
 *   node FOLDER/how-small.mjs FOLDER
 *
 * It writes frontend/src/content/findings/how-small.json. The same vectors give the same numbers every time.
 */

import { fork, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { indexName, indexTerm } from "@/components/charts/indexKinds";
import type { Made, Results, Sweep } from "@/lib/findings/types";
import { trueNearest } from "@/lib/lab/bench";
import { choicesFor } from "@/lib/lab/custom";
import { flat } from "@/lib/lab/flat";
import { recallAtK } from "@/lib/lab/metrics";
import type { Plan } from "@/lib/lab/parts";
import { EVERY_PART } from "@/lib/lab/parts/registry";
import { recipeFor } from "@/lib/lab/recipes";
import type { Hit, Vectors } from "@/lib/lab/types";
import { dot, row } from "@/lib/lab/vectors";

const RESULTS = "frontend/src/content/findings/how-small.json";
/** The code that the numbers come from. */
const PIPELINE = ["frontend/src/lib/lab", "scripts/findings", "src/chunker.py", "src/onnx_models.py"];

const DIM = 384;
const WHOLE = DIM * Float32Array.BYTES_PER_ELEMENT;
const K = 10;
const SEED = 1;
/** Codes begin with typical parts picked at random. Some are built from these beginnings too, to see how much hangs on it. */
const OTHER_SEEDS = [2, 3];
/** Of the true nearest ten. A search that finds less is said to suffer. */
const ENOUGH = 0.95;
/** How many of the best are checked again: none, some, most. */
const CHECKED = [0, 50, 100] as const;
const MOST = CHECKED[2];
/** The papers are dealt into this many libraries of about the same size. Each question is asked in the one that has its paper. */
const DEALT = [18, 6] as const;
/** Measurements that run at once, each in a process of its own. */
const AT_ONCE = 8;

// ------------------------------------------------------------------------------------------------ what is tried

type Way = { name: string; term: string };
/** One size of one way: the bytes it keeps of a vector, and the settings of "Your own" that build it. */
type Size = { way: Way; kept: string; bytes: number; settings: Readonly<Record<string, number>> };

const WAYS: readonly Way[] = [
  ...(["sq", "pq", "opq", "lsh"] as const).map((kind) => ({ name: indexName(kind), term: indexTerm(kind) })),
  { name: EVERY_PART.pca.name, term: "PCA" },
];
const [ROUNDED, CODES, TURNED, SIGNATURES, FEWER] = WAYS;
const PARTS = [128, 64, 32, 16, 8];
/** Rounds of learning the turn. The lab suggests none for this many passages, but some for the smaller libraries, which would then differ in more than their size. */
const LEARNED = 0;

/** One pile and every vector of it scored, so that only what is kept of a vector changes. */
const onePile = (change: Plan["change"], keep: Plan["keep"]) => choicesFor({ change, sort: null, keep, visit: "scan" });

const SIZES: readonly Size[] = [
  ...[8, 6, 4].map((bits) => ({ way: ROUNDED, kept: `${bits} bits a number`, bytes: (DIM * bits) / 8, settings: { ...onePile(null, "sq"), sq_bits: bits } })),
  ...PARTS.map((m) => ({ way: CODES, kept: `${m} parts`, bytes: m, settings: { ...onePile(null, "pq"), m, nbits: 8 } })),
  ...PARTS.map((m) => ({ way: TURNED, kept: `${m} parts`, bytes: m, settings: { ...onePile("opq", "pq"), m, nbits: 8, opq_iters: LEARNED } })),
  ...[1024, 512, 256, 128, 64].map((bits) => ({ way: SIGNATURES, kept: `${bits} bits`, bytes: bits / 8, settings: { ...onePile(null, "lsh"), lsh_bits: bits } })),
  ...[256, 128, 96, 64, 32, 16, 8].map((numbers) => ({
    way: FEWER, kept: `${numbers} numbers`, bytes: numbers * Float32Array.BYTES_PER_ELEMENT, settings: { ...onePile("pca", null), pca_d: numbers },
  })),
];

function sizeOf(way: Way, bytes: number): Size {
  const size = SIZES.find((one) => one.way === way && one.bytes === bytes);
  if (!size) throw new Error(`${way.name} is not tried at ${bytes} bytes.`);
  return size;
}

/** What is measured again in the smaller libraries, and with how many of the best checked again. */
const IN_SMALLER = [
  { size: sizeOf(ROUNDED, 384), checked: 0 }, { size: sizeOf(ROUNDED, 288), checked: 0 }, { size: sizeOf(ROUNDED, 192), checked: 0 },
  { size: sizeOf(TURNED, 64), checked: 0 }, { size: sizeOf(TURNED, 32), checked: 0 }, { size: sizeOf(TURNED, 32), checked: MOST }, { size: sizeOf(TURNED, 16), checked: MOST },
] as const;
/** What is built from other beginnings too. */
const BEGUN_AGAIN = [sizeOf(CODES, 64), sizeOf(CODES, 32), sizeOf(TURNED, 64), sizeOf(TURNED, 32)];

// ------------------------------------------------------------------------------------------------ the libraries

/** What `how_small_vectors.py` says about the vectors it made. */
type VectorsFile = Pick<Made, "models" | "settings" | "seconds"> & { data: Made["data"][number]; papers: { passages: number; questions: number }[] };
type Library = { stored: Vectors; asked: Vectors };

const aboutVectors = (folder: string) => JSON.parse(readFileSync(join(folder, "vectors.json"), "utf8")) as VectorsFile;

/** The papers dealt out like cards: the first to the first library, the second to the second, and so on. */
function librariesOf(folder: string, howMany: number): Library[] {
  const { papers } = aboutVectors(folder);
  const stored = deal(join(folder, "passages.f32"), papers.map((paper) => paper.passages), howMany);
  const asked = deal(join(folder, "questions.f32"), papers.map((paper) => paper.questions), howMany);
  return stored.map((one, l) => ({ stored: one, asked: asked[l] }));
}

function deal(file: string, rowsOfEach: readonly number[], howMany: number): Vectors[] {
  const data = new Float32Array(new Uint8Array(readFileSync(file)).buffer);
  const dealt: number[][] = Array.from({ length: howMany }, () => []);
  let next = 0;
  rowsOfEach.forEach((rows, paper) => {
    for (const end = next + rows; next < end; next++) dealt[paper % howMany].push(next);
  });
  return dealt.map((rows) => rowsOf({ data, dim: DIM, count: next }, rows));
}

function rowsOf(vectors: Vectors, rows: readonly number[]): Vectors {
  const data = new Float32Array(rows.length * DIM);
  rows.forEach((from, to) => data.set(row(vectors, from), to * DIM));
  return { data, dim: DIM, count: rows.length };
}

const questionsOf = ({ asked }: Library): Float32Array[] => Array.from({ length: asked.count }, (_, q) => row(asked, q));

/** The paper that each question is about, library by library. */
function papersAsked(folder: string, howMany: number): number[] {
  const { papers } = aboutVectors(folder);
  return Array.from({ length: howMany }, (_, l) => papers.flatMap(({ questions }, p) => (p % howMany === l ? Array<number>(questions).fill(p) : []))).flat();
}

// ------------------------------------------------------------------------------------------------ one measurement

/** What a process is asked to measure. `truth` has the true nearest of every question, library by library. */
type Job = { folder: string; howMany: number; size: Size; seed: number; truth: Hit[][][] };
type Measured = {
  /** For each number of the best checked again: the share of the true nearest ten found, question by question. */
  shares: number[][];
  /** For each question, whether the nearest one of all is among the ten that the short forms find alone: 1 or 0. */
  nearest: number[];
  /** Bytes the index keeps beside the short forms, whatever the number of passages. */
  tables: number;
};

function measure({ folder, howMany, size, seed, truth }: Job): Measured {
  const measured: Measured = { shares: CHECKED.map(() => []), nearest: [], tables: 0 };
  for (const [l, library] of librariesOf(folder, howMany).entries()) {
    const { stored } = library;
    const index = recipeFor("custom").build(stored, { ...size.settings, rerank: 0 }, seed);
    measured.tables = index.bytes - size.bytes * stored.count;
    questionsOf(library).forEach((question, q) => {
      const found = CHECKED.map((rerank) => index.search(question, K, { rerank }).hits);
      found.forEach((hits, c) => measured.shares[c].push(recallAtK(hits, truth[l][q], K)));
      measured.nearest.push(found[0].some(({ id }) => id === truth[l][q][0].id) ? 1 : 0);
    });
  }
  return measured;
}

function inOwnProcess(job: Job): Promise<Measured> {
  return new Promise((resolve, reject) => {
    const child = fork(process.argv[1], { serialization: "advanced" });
    child.once("message", (measured) => resolve(measured as Measured));
    child.once("error", reject);
    child.once("exit", (code) => { if (code !== 0) reject(new Error(`A measurement ended with code ${code}.`)); });
    child.send(job);
  });
}

/** Gives what was measured in the order of the jobs. */
async function measureAll(jobs: readonly Job[]): Promise<Measured[]> {
  const results: Measured[] = [];
  const waiting = [...jobs.entries()];
  let done = 0;
  const takeTurns = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [place, job] = next;
      results[place] = await inOwnProcess(job);
      const { howMany, size, seed } = job;
      console.log(`${++done} of ${jobs.length}: ${size.way.name}, ${size.kept}, seed ${seed}, libraries: ${howMany}`);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, takeTurns));
  return results;
}

// ------------------------------------------------------------------------------------------------ what it comes to

const average = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;
const middleOf = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1];

/**
 * How far the average of these may be from that of all questions one could ask: in 95 of 100 cases, no farther than this.
 * Questions about one paper are alike, so papers are counted here, and not questions.
 */
function giveOrTake(values: readonly number[], papers: readonly number[]): number {
  const mean = average(values);
  const ofPaper = new Map<number, number>();
  values.forEach((value, q) => ofPaper.set(papers[q], (ofPaper.get(papers[q]) ?? 0) + value - mean));
  const squares = [...ofPaper.values()].reduce((sum, value) => sum + value ** 2, 0);
  return (1.96 * Math.sqrt((squares * ofPaper.size) / (ofPaper.size - 1))) / values.length;
}

const asShare = (values: readonly number[]): number => Number(average(values).toFixed(4));
const asTimes = (times: number): number => Number(times.toPrecision(2));
/** In points, between the percentages as they are printed: whoever subtracts one from the other gets the same. */
const pointsBetween = (more: number, less: number): number => Number((Math.round(more * 1000) / 10 - Math.round(less * 1000) / 10).toFixed(1));

const inPoints = (points: number): string => `${points} ${points === 1 ? "point" : "points"}`;

/** For the question in the middle: how many times as wide the gap between its tenth and its eleventh nearest is as what rounding moves a score by. */
function gapAgainstRounding(library: Library, bits: number): number {
  const { stored } = library;
  const exact = flat.build(stored, {}, SEED);
  const rounded = recipeFor("sq").build(stored, { sq_bits: bits, rerank: 0 }, SEED);
  return middleOf(questionsOf(library).map((question) => {
    const { hits } = exact.search(question, K + 1);
    const moved = rounded.search(question, K).hits.map(({ id, score }) => Math.abs(score - dot(question, 0, stored.data, id * DIM, DIM)));
    return (hits[K - 1].score - hits[K].score) / average(moved);
  }));
}

/** The commit of the code that ran, unless something in it was changed since. */
function commitOn(day: string): string {
  const git = (...words: string[]) => spawnSync("git", words, { encoding: "utf8" });
  const changed = git("status", "--porcelain", "--", ...PIPELINE);
  return changed.status === 0 && changed.stdout === "" ? git("rev-parse", "--short", "HEAD").stdout.trim() : `uncommitted, ${day}`;
}

async function main(folder: string): Promise<void> {
  const started = performance.now();
  const [whole] = librariesOf(folder, 1);
  const { stored, asked } = whole;

  const jobsIn = (howMany: number, runs: readonly Pick<Job, "size" | "seed">[]): Job[] => {
    const truth = librariesOf(folder, howMany).map((library) => {
      const exact = flat.build(library.stored, {}, SEED);
      return questionsOf(library).map((question) => trueNearest(exact, question, K));
    });
    return runs.map((run) => ({ folder, howMany, truth, ...run }));
  };
  const again = SIZES.filter((size) => IN_SMALLER.some((one) => one.size === size));
  const jobs = [
    ...jobsIn(1, [
      ...SIZES.map((size) => ({ size, seed: SEED })),
      ...OTHER_SEEDS.flatMap((seed) => BEGUN_AGAIN.map((size) => ({ size, seed }))),
    ]),
    ...DEALT.flatMap((howMany) => jobsIn(howMany, again.map((size) => ({ size, seed: SEED })))),
  ];
  const results = await measureAll(jobs);
  const measuredOf = (size: Size, howMany = 1, seed = SEED): Measured => {
    const at = jobs.findIndex((job) => job.size === size && job.howMany === howMany && job.seed === seed);
    if (at < 0) throw new Error(`Not measured: ${size.way.name}, ${size.kept}, seed ${seed}, libraries: ${howMany}.`);
    return results[at];
  };

  const lines = SIZES.map((size) => {
    const { shares, nearest, tables } = measuredOf(size);
    const [alone, checkedSome, checkedMost] = shares.map(asShare);
    return { size, alone, checkedSome, checkedMost, nearest: asShare(nearest), tables };
  });
  type Line = (typeof lines)[number];
  const lineOf = (way: Way, bytes: number): Line => lines[SIZES.indexOf(sizeOf(way, bytes))];
  /** Of the smallest size at which some way finds enough, the way that finds most. */
  const smallest = (found: (line: Line) => number): Line =>
    lines.filter((line) => found(line) >= ENOUGH).reduce((a, b) => (b.size.bytes < a.size.bytes || (b.size.bytes === a.size.bytes && found(b) > found(a)) ? b : a));

  const [rounded8, rounded4] = [384, 192].map((bytes) => lineOf(ROUNDED, bytes));
  const fewer = lineOf(FEWER, rounded8.size.bytes);
  const [codes, turned, signatures, fewest] = [CODES, TURNED, SIGNATURES, FEWER].map((way) => lineOf(way, 64));
  const alone = smallest((line) => line.alone);
  const checked = smallest((line) => line.checkedMost);
  /** What one of the smaller libraries holds, to the nearest hundred. */
  const [fewPassages, somePassages] = DEALT.map((howMany) => Math.round(stored.count / howMany / 100) * 100);
  const margins = jobs.flatMap(({ howMany }, j) => results[j].shares.map((values) => giveOrTake(values, papersAsked(folder, howMany))));
  const apart = BEGUN_AGAIN.flatMap((size) => CHECKED.map((_, c) => {
    const shares = [SEED, ...OTHER_SEEDS].map((seed) => asShare(measuredOf(size, 1, seed).shares[c]));
    return pointsBetween(Math.max(...shares), Math.min(...shares));
  }));

  const sweep = (title: string, found: (line: Line) => number): Sweep => ({
    title,
    x: { label: "Bytes kept of each vector", unit: "bytes", log: true },
    y: { label: "Share of the true nearest ten found", unit: "share" },
    series: WAYS.map((way) => ({ ...way, points: lines.filter(({ size }) => size.way === way).map((line) => ({ x: line.size.bytes, y: found(line) })) })),
    usual: WHOLE,
  });
  const vectors = aboutVectors(folder);
  const day = new Date().toISOString().slice(0, 10);

  const written: Results = {
    made: {
      script: "scripts/findings/how-small.ts",
      on: day,
      commit: commitOn(day),
      seconds: vectors.seconds + Math.round((performance.now() - started) / 1000),
      data: [vectors.data],
      models: vectors.models,
      settings: {
        ...vectors.settings,
        "nearest asked for": K,
        "bits for a part of a code": 8,
        "rounds of learning the turn": LEARNED,
        "random seed": SEED,
      },
      machine: `${cpus()[0].model.trim()}, ${cpus().length} threads, Node ${process.versions.node}`,
    },
    facts: {
      numbers: DIM, whole_bits: 8 * Float32Array.BYTES_PER_ELEMENT, whole_bytes: WHOLE,
      papers: vectors.papers.length, passages: stored.count, questions: asked.count, library_bytes: WHOLE * stored.count,
      enough: ENOUGH, checked: MOST,

      smallest_alone_kept: alone.size.kept, smallest_alone_bytes: alone.size.bytes, smallest_alone: alone.alone,
      smallest_checked_bytes: checked.size.bytes, smallest_checked: checked.checkedMost, smallest_checked_unchecked: checked.alone,

      rounded_8_bytes: rounded8.size.bytes, rounded_8: rounded8.alone, rounded_8_lost: pointsBetween(1, rounded8.alone),
      rounded_4: rounded4.alone, rounded_4_nearest: rounded4.nearest,
      gap_rounded_8: asTimes(gapAgainstRounding(whole, 8)), gap_rounded_4: asTimes(gapAgainstRounding(whole, 4)),
      fewer_numbers: fewer.size.settings.pca_d, fewer: fewer.alone,

      short_bytes: turned.size.bytes, short_turned: turned.alone, short_codes: codes.alone, short_signatures: signatures.alone, short_fewer: fewest.alone,
      turning_gains: pointsBetween(turned.alone, codes.alone),

      tables_bytes: checked.tables,
      rounding_smaller_below: Math.ceil((checked.tables - rounded8.tables) / (rounded8.size.bytes - checked.size.bytes)),

      few_passages: fewPassages, smallest_checked_unchecked_few: asShare(measuredOf(checked.size, DEALT[0]).shares[0]),
      give_or_take: Number((100 * Math.max(...margins)).toFixed(1)), beginnings_apart: inPoints(Math.max(...apart)),
    },
    sweeps: {
      alone: sweep("Found by the short forms alone", (line) => line.alone),
      checked: sweep(`Found when the best ${MOST} are checked again`, (line) => line.checkedMost),
    },
    bars: {},
    tables: {
      sizes: {
        title: "Every size I tried",
        columns: [
          { key: "way", label: "Way", unit: "text" }, { key: "kept", label: "Kept", unit: "text" }, { key: "bytes", label: "Size of a vector", unit: "bytes" },
          { key: "alone", label: "Found alone", unit: "share" }, { key: "checked_some", label: `Found, best ${CHECKED[1]} checked`, unit: "share" },
          { key: "checked_most", label: `Found, best ${MOST} checked`, unit: "share" },
        ],
        rows: [
          { way: flat.name, kept: "everything", bytes: WHOLE, alone: 1, checked_some: "not needed", checked_most: "not needed" },
          ...lines.map(({ size: { way, kept, bytes }, alone, checkedSome, checkedMost }) =>
            ({ way: way.name, kept, bytes, alone, checked_some: checkedSome, checked_most: checkedMost })),
        ],
      },
      libraries: {
        title: "The same questions in smaller libraries",
        columns: [
          { key: "way", label: "Way", unit: "text" }, { key: "bytes", label: "Size of a vector", unit: "bytes" }, { key: "checked", label: "Checked again", unit: "text" },
          { key: "few", label: `About ${fewPassages.toLocaleString("en-US")} passages`, unit: "share" },
          { key: "some", label: `About ${somePassages.toLocaleString("en-US")} passages`, unit: "share" },
          { key: "all", label: `All ${stored.count.toLocaleString("en-US")} passages`, unit: "share" },
        ],
        rows: IN_SMALLER.map(({ size, checked }) => {
          const [few, some, all] = [...DEALT, 1].map((howMany) => asShare(measuredOf(size, howMany).shares[CHECKED.indexOf(checked)]));
          return { way: size.way.name, bytes: size.bytes, checked: checked ? `best ${checked}` : "none", few, some, all };
        }),
      },
    },
  };
  writeFileSync(RESULTS, `${JSON.stringify(written, null, 1)}\n`);
  console.log(`${RESULTS} written after ${written.made.seconds} s, ${vectors.seconds} of them for the vectors`);
}

if (process.send) {
  process.once("message", (job) => {
    process.send?.(measure(job as Job));
    process.disconnect();
  });
} else if (process.argv[2]) {
  await main(process.argv[2]);
} else {
  throw new Error("Which folder has the vectors? Give it as the first word.");
}
