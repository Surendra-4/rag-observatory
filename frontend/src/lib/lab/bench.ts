/**
 * Measuring a built index on this device: how much of the truth it finds, and how fast.
 *
 * A search takes microseconds, while browsers blur their clock on purpose: it moves in steps of 0.1 ms, in some
 * of them 1 ms or more. So a single search cannot be timed. Each question is asked over and over until the clock
 * has made enough steps, and the time is shared out over the searches.
 */

import { formatNumber } from "@/lib/utils/format";
import { recallOver, summarizeTimes, TIE, type TimeSummary } from "./metrics";
import type { BuiltIndex, Hit, SearchOptions, Vectors } from "./types";
import { row } from "./vectors";

/** What long work is given: someone to tell how far it is, from 0 to 1, and a way to be stopped. */
export type Run = { onProgress?: (done: number) => void; signal?: AbortSignal };

export type BenchmarkInput = {
  /** One row per question. */
  questions: Vectors;
  /** For each question its true nearest k, from the exact scan: what `trueHits` of the lab gives. */
  truth: Hit[][];
  k: number;
  /** Search settings under their ParamSpec key. */
  settings: Readonly<Record<string, number>>;
};

export type Benchmark = {
  k: number;
  /** The search settings it was measured with. */
  settings: Readonly<Record<string, number>>;
  /** Recall at k: the share of the true nearest k that was found, averaged over the questions. */
  recall: number;
  /** The same for each question, in the order they were given. */
  recallPerQuestion: number[];
  /** Milliseconds one question takes, over all the questions. */
  time: TimeSummary;
  /** Asked one after another, on this device. */
  questionsPerSecond: number;
  /** Comparisons for one question, on average, as the index counts them. */
  compared: number;
  /** The share of the stored vectors a question was compared with, on average, whole or as codes. Never above 1: centroids are no vectors of the index, and one that is checked again counts once. */
  comparedShare: number;
  timing: Timing;
};

/** How the times were taken. */
type Timing = {
  /** The smallest step this browser's clock makes, in milliseconds. */
  clockStepMs: number;
  /** Each question was repeated until at least this long had passed. */
  blockMs: number;
  /** That was done this many times for each question, and the fastest counts. */
  rounds: number;
  /** Searches made before the clock was looked at. */
  warmUpSearches: number;
  /** Searches made while it ran. */
  timedSearches: number;
  /** All of this in words, to stand beside the numbers. */
  note: string;
};

/** A question is repeated for this many steps of the clock, so that its coarseness is about a tenth of the time at most, */
const CLOCK_STEPS = 10;
/** and for this long however fine the clock is. The shorter it is, the likelier it falls between two pieces of other work. */
const MIN_BLOCK_MS = 1;
/**
 * One round goes through all the questions, and of its times in all of them a question keeps the fastest: whatever else the
 * device does can only add to them. On a core shared with a program that never rests, the fastest of 5 was 2% off and the
 * middle of 3 more than twice as long as the truth. With a clock that moves only once a millisecond a block is too long to
 * fall between two turns of such a program, and then both are twice as long.
 */
const ROUNDS = 5;
/** A browser runs new code slowly until it has compiled it, so searches go untimed for at least this long. */
const WARM_UP_MS = 100;
/** Work makes way for messages this often: a wish to stop, or a search on the same index. */
const PAUSE_EVERY_MS = 50;

/**
 * The true nearest k of a question, from the exact scan, best first. It goes on past k with any that are exactly
 * as close as the k-th, because each of those is as right an answer.
 */
export function trueNearest(exact: BuiltIndex, question: Float32Array, k: number): Hit[] {
  for (let reach = k + 1; ; reach *= 2) {
    const { hits } = exact.search(question, reach);
    const last = hits[Math.min(k, hits.length) - 1].score;
    const end = hits.findIndex((hit) => hit.score < last - TIE);
    if (end >= 0) return hits.slice(0, end);
    if (hits.length < reach) return hits;
  }
}

/** Measures a built index. `now` is the clock, in milliseconds. */
export async function benchmark(
  index: BuiltIndex,
  { questions, truth, k, settings }: BenchmarkInput,
  { onProgress, signal }: Run = {},
  now: () => number = () => performance.now(),
): Promise<Benchmark> {
  // Recording the steps of a search takes time, so that is off here whatever the settings say.
  const options: SearchOptions = { ...settings, explain: false };
  const asked = Array.from({ length: questions.count }, (_, i) => row(questions, i));

  const pieces = asked.length * (1 + ROUNDS);
  let done = 0;
  let paused = now();
  const pieceDone = async () => {
    done++;
    if (now() - paused < PAUSE_EVERY_MS) return;
    onProgress?.(done / pieces);
    await pause();
    throwIfStopped(signal);
    paused = now();
  };

  throwIfStopped(signal);
  onProgress?.(0);
  const clockStepMs = smallestStep(now);
  const blockMs = Math.max(MIN_BLOCK_MS, CLOCK_STEPS * clockStepMs);

  // Once through all the questions for what is found, which is the same every time. It also starts the warm-up.
  const found: Hit[][] = [];
  let compared = 0;
  let passages = 0;
  const start = now();
  for (const question of asked) {
    const result = index.search(question, k, options);
    found.push(result.hits);
    compared += result.compared;
    passages += result.passages;
    await pieceDone();
  }
  let warmUpSearches = asked.length;
  for (; now() - start < WARM_UP_MS; warmUpSearches++) index.search(asked[warmUpSearches % asked.length], k, options);

  const blocks: number[][] = asked.map(() => []);
  let timedSearches = 0;
  for (let round = 0; round < ROUNDS; round++) {
    for (const [i, question] of asked.entries()) {
      const { ms, searches } = timeBlock(() => index.search(question, k, options), blockMs, now);
      blocks[i].push(ms);
      timedSearches += searches;
      await pieceDone();
    }
  }
  onProgress?.(1);

  const recall = recallOver(found, truth, k);
  const time = summarizeTimes(blocks.map((times) => Math.min(...times)));
  return {
    k,
    settings,
    recall: recall.average,
    recallPerQuestion: recall.perQuestion,
    time,
    questionsPerSecond: 1000 / time.mean,
    compared: compared / asked.length,
    comparedShare: passages / asked.length / index.count,
    timing: {
      clockStepMs,
      blockMs,
      rounds: ROUNDS,
      warmUpSearches,
      timedSearches,
      note:
        "Timed on this device. After a warm-up, each question was repeated for at least " +
        `${formatNumber(blockMs)} ms, in ${ROUNDS} separate rounds. The fastest of its ${ROUNDS} times counts, because whatever else the ` +
        "device does can only make a search slower. " +
        `This browser’s clock moves in steps of ${clockStepMs} ms.`,
    },
  };
}

/** The smallest step the clock makes, in milliseconds: it is read until it has moved ten times. */
function smallestStep(now: () => number): number {
  let smallest = Infinity;
  let last = now();
  for (let moves = 0; moves < 10; moves++) {
    let time = now();
    for (let reads = 0; time === last; reads++) {
      if (reads > 1e7) throw new Error("this browser’s clock stands still, so speed cannot be measured");
      time = now();
    }
    smallest = Math.min(smallest, time - last);
    last = time;
  }
  return Number(smallest.toPrecision(3));
}

/** Milliseconds one search takes: it is repeated until the block is long enough for the clock. */
function timeBlock(search: () => void, blockMs: number, now: () => number): { ms: number; searches: number } {
  const start = now();
  let searches = 0;
  let elapsed = 0;
  // Until the clock moves they double. From then on it tells how many are still missing, so it is read a few times only.
  for (let more = 1; elapsed < blockMs; more = elapsed ? Math.ceil((searches * (blockMs - elapsed)) / elapsed) : searches) {
    for (let i = 0; i < more; i++) search();
    searches += more;
    elapsed = now() - start;
  }
  return { ms: elapsed / searches, searches };
}

/** Lets whatever is waiting have its turn: messages, and on the page's own thread clicks and painting too. */
export const pause = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What work ends with when it was stopped: the same kind of error as a request that was called off. */
export const stopped = () => new DOMException("This was stopped.", "AbortError");

export function throwIfStopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw stopped();
}
