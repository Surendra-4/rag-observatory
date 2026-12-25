"use client";

import * as React from "react";
import type { Settings } from "@/lib/lab/parts";
import type { Vectors } from "@/lib/lab/types";
import { row } from "@/lib/lab/vectors";
import { count } from "@/lib/usage";
import { useLabRoom, type LabRoomValue, type RoomIndex } from "../room";
import type { Asked } from "./questions";
import { remember } from "./results";
import { vectorsOf } from "./vectors";

/** What a run is doing now. */
export type Stage =
  | { at: "vectors"; done: number; of: number }
  /** `turn`: false until the lab has got to it, after everything asked for earlier. */
  | { at: "truth"; turn: boolean }
  /** `done` of 0.5 is halfway through the first index. */
  | { at: "index"; name: string; turn: boolean; done: number; of: number };

/** How the last run came to its end, and how many of its indexes were measured by then. */
export type Ended = { stopped: boolean; measured: number; of: number };

export interface BenchmarkRun {
  /** Null while nothing runs. */
  stage: Stage | null;
  ended: Ended | null;
  error: Error | null;
  /**
   * Measures these indexes one after another, with the same questions. The room has each result as soon as it is in, so
   * a run that is stopped keeps what it has. Does nothing while another run goes on.
   */
  start: (indexes: readonly RoomIndex[], asked: Asked, settingsOf: (index: RoomIndex) => Settings) => Promise<void>;
  stop: () => void;
}

export function useBenchmark(): BenchmarkRun {
  const room = useLabRoom();
  const latest = React.useRef(room);
  React.useLayoutEffect(() => { latest.current = room; });
  const [stage, setStage] = React.useState<Stage | null>(null);
  const [ended, setEnded] = React.useState<Ended | null>(null);
  const [error, setError] = React.useState<Error | null>(null);
  const running = React.useRef<AbortController | null>(null);

  const stop = React.useCallback(() => running.current?.abort(), []);
  React.useEffect(() => stop, [stop]);

  const start: BenchmarkRun["start"] = async (indexes, asked, settingsOf) => {
    const { lab, data } = latest.current;
    if (!lab || !data || running.current) return;
    const { signal } = (running.current = new AbortController());
    const of = indexes.length;
    let measured = 0;
    // Nothing measured and nothing stopped: the person removed what was to be measured, and knows it.
    const end = () => setEnded(measured || signal.aborted ? { stopped: signal.aborted, measured, of } : null);
    setEnded(null);
    setError(null);
    setStage({ at: "truth", turn: false });
    try {
      const questions = asked.source === "passages" ? rowsOf(data.vectors, asked.list)
        : await vectorsOf(data, asked.list, { signal, onProgress: (done, all) => setStage({ at: "vectors", done, of: all }) });
      setStage({ at: "truth", turn: false });
      const truth = await lab.trueHits(questions, asked.k, { signal, onProgress: () => setStage({ at: "truth", turn: true }) });
      for (const [i, { id, name }] of indexes.entries()) {
        const index = standing(latest.current, id);
        if (!index) continue; // removed before its turn
        setStage({ at: "index", name, turn: false, done: i, of });
        const onProgress = (done: number) => setStage({ at: "index", name, turn: true, done: i + done, of });
        const benchmark = await lab.benchmark(id, { questions, truth, k: asked.k, settings: settingsOf(index) }, { signal, onProgress }).catch(unlessGone(signal));
        if (!benchmark) continue;
        remember(benchmark, asked, standing(latest.current, id)?.benchmark ?? null);
        latest.current.setBenchmark(id, benchmark);
        measured++;
      }
      end();
    } catch (problem) {
      if (signal.aborted) end();
      else setError(problem as Error);
    } finally {
      if (measured) count("benchmark_run", { n: measured });
      running.current = null;
      setStage(null);
    }
  };

  return { stage, ended, error, start, stop };
}

const standing = ({ exact, indexes }: LabRoomValue, id: string) => (exact?.id === id ? exact : indexes.find((index) => index.id === id));

/** An index that is removed while it is measured ends its own part of the run only. */
const unlessGone = (signal: AbortSignal) => (error: Error): null => {
  if (error.name === "AbortError" && !signal.aborted) return null;
  throw error;
};

function rowsOf(vectors: Vectors, rows: readonly number[]): Vectors {
  const { dim } = vectors;
  const data = new Float32Array(rows.length * dim);
  rows.forEach((one, i) => data.set(row(vectors, one), i * dim));
  return { data, dim, count: rows.length };
}
