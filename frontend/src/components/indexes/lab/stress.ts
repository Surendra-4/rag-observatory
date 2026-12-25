/** What the stress test offers: its sizes, the settings each index starts from, what all of it costs, and the outcome in words. */

import { againstExact, bestTrade, closest, exactOf, type Measured } from "@/components/charts/trade";
import { dotEach } from "@/lib/lab/kmeans";
import type { Settings } from "@/lib/lab/parts";
import { EVERY_RECIPE, RECIPES, recipeFor, suggestedParams } from "@/lib/lab/recipes";
import type { IndexKind, Recipe } from "@/lib/lab/types";
import { formatBytes, formatRatio, formatShare, formatTime, plural } from "@/lib/utils/format";
import { numbersLeft, partsIn, planOf, withItsParts, type PartId } from "./plan";

export type Size = {
  /** How many vectors. */
  count: number;
  /** How many numbers each has. */
  dim: number;
};

/** An index to build, with all its settings. */
export type Choice = { kind: IndexKind; settings: Settings };

export const COUNTS = [20_000, 50_000, 100_000] as const;
export const DIMS = [384, 128] as const;

/** The exact scan is always in the test: it says which vectors are the true nearest. */
const besideTheScan = (recipes: readonly Recipe[]): IndexKind[] => recipes.map(({ kind }) => kind).filter((kind) => kind !== "flat");

/** What can be ticked. */
export const CHOICES: readonly IndexKind[] = besideTheScan(EVERY_RECIPE);

/** What is ticked at the start. All of them would take several times as long. */
export const TICKED: readonly IndexKind[] = besideTheScan(RECIPES);

/** How many questions each index is measured with, and how many vectors each asks for. */
export const QUESTIONS = 50;
export const NEAREST = 10;

/** The same vectors every time, so that two runs can be compared. */
export const SEED = 1;

/**
 * In how many groups the made-up vectors lie, which decides how hard they are to search. With more groups than this a cell
 * holds pieces of several, and Clusters finds far less than among real passages: 59% instead of 94% of the true nearest,
 * with 200 groups among 20,000 vectors. Shorter vectors leave less room between the groups, so they get fewer.
 */
export const groupsIn = ({ count, dim }: Size): number => Math.round(Math.sqrt(count) * (dim < 256 ? 0.32 : 0.5));

/**
 * What each index starts from: what the lab suggests for this many vectors. Settings already `chosen` stay, and move no
 * other one unless it would not fit.
 */
export const startingSettings = (kind: IndexKind, { count, dim }: Size, chosen?: Settings): Record<string, number> =>
  suggestedParams(recipeFor(kind), count, dim, withItsParts(kind, chosen));

/** One copy of the vectors, in bytes. */
export const vectorBytes = ({ count, dim }: Size): number => count * dim * 4;

/** What a part holds while an index is built, in copies of the vectors: changed ones, one half of each, or short forms. The others hold little. */
const PART_COPIES: Partial<Record<PartId, (settings: Settings, dim: number) => number>> = {
  opq: () => 1,
  pca: ({ pca_d }, dim) => pca_d / dim,
  imi: () => 0.5,
  sq: ({ sq_bits }) => sq_bits / 32,
};

function copiesFor({ kind, settings }: Choice, dim: number): number {
  const plan = planOf({ kind, params: settings });
  // With 32 to a leaf, each tree keeps a plane, which is as long as a vector, for about every 23 vectors. While they grow they need that room twice.
  if (!plan) return (3 * settings.n_trees) / settings.leaf_size;
  return partsIn(plan).reduce((sum, { id }) => sum + (PART_COPIES[id]?.(settings, dim) ?? 0), 0);
}

/**
 * The most memory the test takes at one time. The vectors are there twice, once to know the true nearest and once in the
 * index being built. The rest is for building, and for what the browser has not cleared away yet: as measured in Chromium
 * at every size for the indexes that are ticked at the start, and in Node for what the others need more.
 */
export const memoryFor = (size: Size, choices: readonly Choice[] = []): number =>
  120e6 + (2.2 + Math.max(0, ...choices.map((choice) => copiesFor(choice, size.dim)))) * vectorBytes(size);

/** What a phone can spare. Its browser closes a page that takes much more. */
const PHONE_MEMORY = 200e6;

/** Whether this device should not be asked for a test of this size, with these indexes in it. */
export const tooLarge = (size: Size, phone: boolean, choices?: readonly Choice[]): boolean => phone && memoryFor(size, choices) > PHONE_MEMORY;

/** How many numbers a computer multiplies and adds up in a millisecond, on which the times below were measured. */
const MEASURED_ON = 1.4e6;

/**
 * The same for this device, for guessing how long a build takes here. It is a few milliseconds of the work a build
 * consists of, and the best of several tries counts, because the first ones run before the browser has compiled it and
 * others are interrupted.
 */
export function speedOfDevice(now: () => number = () => performance.now()): number {
  const [rows, dim, questions, tries] = [512, 384, 8, 12];
  const vectors = new Float32Array(rows * dim).fill(0.05);
  const products = new Float32Array(rows);
  const start = now();
  let [best, last] = [Infinity, start];
  for (let i = 0; i < tries; i++) {
    for (let q = 0; q < questions; q++) dotEach(vectors, q * dim, vectors, dim, products);
    const end = now();
    best = Math.min(best, end - last);
    last = end;
  }
  // A clock that moves in whole milliseconds can miss one try, but not all of them.
  const ms = best > 0 ? best : (last - start) / tries;
  return ms > 0 ? (questions * rows * dim) / ms : MEASURED_ON;
}

/**
 * The pairs of vectors that are compared to find `centres` among so many vectors, and to put each vector with the nearest.
 * It is found with 64 vectors for each centre, and every vector is compared once more at the end.
 */
const learning = (count: number, centres: number, rounds: number): number => (Math.min(count, 64 * centres) * (rounds + 1) + count) * centres;

/** Milliseconds for comparing so many pairs of vectors. What else is done for each pair takes as long as 50 numbers more, and `rate` is lower where they lie far apart in memory. */
const comparing = (pairs: number, dim: number, rate = MEASURED_ON): number => (pairs * (dim + 50)) / rate;

/** The pairs that are compared to grow trees: each vector with a plane at every fork on its way to a leaf, and at each fork a few to place the plane. */
const growing = ({ n_trees, leaf_size }: Settings, count: number): number => n_trees * count * (2.2 * Math.log2(Math.max(count / leaf_size, 1)) + 600 / leaf_size);

/** How many vectors a change is learned from at most. */
const SAMPLE = 10_000;

const cells = ({ nlist }: Settings, { count, dim }: Size): number => comparing(learning(count, nlist, 10), dim, 1.24e6);

/** How long each part takes to build, in milliseconds on the computer the times were measured on. */
const PART_TIMES: Readonly<Record<PartId, (settings: Settings, size: Size) => number>> = {
  // Changing a vector compares it with one direction for every number it will have. Learning the directions does the same to a sample, and each round more takes 2.5 times as long as that.
  opq: ({ opq_iters }, { count, dim }) => comparing((count + Math.min(count, SAMPLE) * (1 + 2.5 * opq_iters)) * dim, dim),
  pca: ({ pca_d }, { count, dim }) => comparing(count * pca_d + (Math.min(count, SAMPLE) * dim) / 2, dim),
  ivf: cells,
  ivfhnsw: cells, // the graph over the centers takes no time worth counting
  imi: ({ imi_bits }, { count, dim }) => 2 * comparing(learning(count, 2 ** imi_bits, 10), dim / 2, 1.24e6),
  // Half a second at 20,000 vectors.
  sq: () => 0,
  lsh: () => 0,
  pq: ({ nbits }, { count, dim }) => comparing(learning(count, 2 ** nbits, 4), dim, 0.79e6),
  hnsw: ({ M, efConstruction }, { count, dim }) => comparing(count ** 1.2 * (efConstruction + 2 * M), dim, 0.332e6),
};

/** About how long an index takes to build, in milliseconds. `speed` is what `speedOfDevice` says. */
export function buildTime({ kind, settings }: Choice, size: Size, speed: number = MEASURED_ON): number {
  const plan = planOf({ kind, params: settings });
  const changed = { ...size, dim: numbersLeft(plan, settings, size.dim) };
  const ms = plan
    ? partsIn(plan).reduce((sum, { station, id }) => sum + PART_TIMES[id](settings, station === "change" ? size : changed), 0)
    : comparing(growing(settings, size.count), size.dim);
  return (ms * MEASURED_ON) / speed;
}

/** What a question takes against the exact scan, where it reads all there is, whole or rounded, or the leaves of trees. Codes, signatures and the few vectors that others compare are soon read. */
function scanned({ kind, settings }: Choice, { count, dim }: Size): number {
  const plan = planOf({ kind, params: settings });
  // What is in the leaves lies all over the memory, and took about twice as long to read as in the scan.
  if (!plan) return (2 * settings.search_k) / count;
  const readsAll = !plan.sort && plan.visit === "scan" && (!plan.keep || plan.keep === "sq");
  return readsAll ? numbersLeft(plan, settings, dim) / dim : 0;
}

/** About how long the whole test takes: every index makes the vectors for itself, is built, and is asked the questions. */
export function testTime(choices: readonly Choice[], size: Size, speed: number = MEASURED_ON): number {
  const making = (size.count * size.dim) / 20e3;
  // Each question is asked over and over, to warm up and to measure. Only what reads every vector takes long over it.
  const scan = (size.count * size.dim) / 0.9e6;
  const scans = choices.reduce((sum, choice) => sum + scanned(choice, size), 1);
  const work = making * (choices.length + 2) + scan * scans * QUESTIONS * 8.5;
  return choices.reduce((sum, choice) => sum + buildTime(choice, size, speed), (work * MEASURED_ON) / speed + 700 * choices.length);
}

/** As exact as a guess can be: "a few seconds", "about 40 seconds", "about 3 minutes". */
export function roughTime(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 7.5) return "a few seconds";
  if (seconds < 55) return `about ${Math.round(seconds / 10) * 10} seconds`;
  return `about ${plural(Math.max(Math.round(seconds / 60), 1), "minute")}`;
}

/** The same for memory: "about 180 MB". */
export const roughMemory = (bytes: number): string => `about ${formatBytes(Math.round(bytes / (10 * 2 ** 20)) * 10 * 2 ** 20)}`;

/** Whether this is a phone. A small window on a computer is not one. */
export const isPhone = (): boolean => Math.min(window.screen.width, window.screen.height) < 600;

/**
 * What came out, in one sentence: "Graph found 99.8% of the true nearest vectors in 0.82 ms a question, 13 times as fast as
 * the exact scan." It names an index and its numbers as the chart and the table do. It is about the best trade, or about the
 * one that found the most where that is the exact scan or there is none. Null until there is an index to hold against the
 * exact scan.
 */
export function outcome(measured: readonly Measured[]): string | null {
  const exact = exactOf(measured);
  const others = measured.filter((index) => index !== exact);
  if (!exact || !others.length) return null;
  const best = bestTrade(measured);
  const { name, recall, ms } = best && best !== exact ? best : closest(others);
  return `${name} found ${formatShare(recall)} of the true nearest vectors in ${formatTime(ms)} a question, ${againstExact({ ms }, exact)}.`;
}

/** "5.3 times as long", or "about as long". */
export const asLong = (ratio: number): string => (formatRatio(ratio) === "1" ? "about as long" : `${formatRatio(ratio)} times as long`);

/**
 * What more vectors do, in one sentence: "With 5 times as many vectors the exact scan takes 5.3 times as long, and Graph 1.5
 * times as long." The other one is the index that grew the least. `slower`: how many times as long each takes, the exact scan
 * and then the others under the names they have in the table.
 */
export function growth(times: number, slower: { exact: number | undefined; others: readonly { name: string; ratio: number }[] }): string | null {
  const { exact, others } = slower;
  const [least] = [...others].sort((a, b) => a.ratio - b.ratio);
  if (exact === undefined || !least) return null;
  return `With ${formatRatio(times)} times as many vectors the exact scan takes ${asLong(exact)}, and ${least.name} ${asLong(least.ratio)}.`;
}
