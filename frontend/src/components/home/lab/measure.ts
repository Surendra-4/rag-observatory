/** Measuring an index of the example against the exact scan. */

import type { LabIndex } from "@/lib/lab/client";
import { recallOver } from "@/lib/lab/metrics";
import { row } from "@/lib/lab/vectors";
import { K, type Example } from "./example";

type Settings = LabIndex["settings"];

/** What a search finds and what it costs, on average. Both are the same every time, so one search for each question will do. */
export type Tally = {
  /** The share of the true nearest that was found. */
  recall: number;
  /** How many passages one question was compared with. */
  compared: number;
};

export async function tally({ lab, asked, truth }: Example, id: string, settings: Settings): Promise<Tally> {
  const results = await Promise.all(Array.from({ length: asked.count }, (_, i) => lab.search(id, row(asked, i), K, settings)));
  return {
    recall: recallOver(results.map(({ hits }) => hits), truth, K).average,
    compared: results.reduce((sum, { passages }) => sum + passages, 0) / results.length,
  };
}

export type Timed = {
  /** Milliseconds for one question. */
  ms: number;
  /** How the clock was read. */
  note: string;
};

/** Takes a tenth of a second or more: a search is too short to be timed once. */
export async function time({ lab, asked, truth }: Example, id: string, settings: Settings, signal: AbortSignal): Promise<Timed> {
  const { time: { median }, timing: { note } } = await lab.benchmark(id, { questions: asked, truth, k: K, settings }, { signal });
  return { ms: median, note };
}

/** What the exact scan takes for a question. Null while that is not known. After an `error` it stays so, unless it is timed `again`. */
export type ExactTime = { ms: number | null; error: Error | null; again: () => void };

export async function timeExact(example: Example, signal: AbortSignal): Promise<Timed> {
  const { id } = await example.lab.build({ kind: "flat" }, { signal });
  try {
    return await time(example, id, {}, signal);
  } finally {
    example.lab.drop(id);
  }
}
