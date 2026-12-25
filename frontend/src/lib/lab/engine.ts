/**
 * The lab's work, wherever it is done: in a worker (worker.ts), or on the page's own thread where there is none.
 *
 * An engine holds one index and the vectors it was built over, and every index has an engine of its own. A recipe
 * builds in one go, so a worker in the middle of a build cannot hear that it should stop: ending the worker is the
 * only sure way, and this way that costs no other index.
 */

import { benchmark, pause, throwIfStopped, trueNearest, type Benchmark, type BenchmarkInput, type Run } from "./bench";
import { project2d, type Projection } from "./pca";
import { recipeFor } from "./recipes";
import { clusteredVectors, queriesNear } from "./synthetic";
import type { Anatomy, BuiltIndex, Hit, IndexKind, SearchOptions, SearchResult, Vectors } from "./types";
import { row } from "./vectors";

/**
 * Made-up vectors in groups, for a stress test. The same four numbers always make the same vectors, so an engine makes
 * them for itself and they are never sent.
 */
export type MadeUp = { count: number; dim: number; clusters: number; seed: number };

export type BuildInput = { kind: IndexKind; vectors: Vectors | MadeUp; params: Readonly<Record<string, number>>; seed: number };

/** What there is to say of an index once it stands. */
export type Built = Pick<BuiltIndex, "params" | "count" | "dim" | "bytes" | "keepsVectors"> & {
  /** Milliseconds the build took, on this device. */
  buildMs: number;
};

export type Engine = {
  /** Comes before everything else. */
  build(input: BuildInput, run: Run): Promise<Built>;
  search(input: { query: Float32Array; k: number; options: SearchOptions }): Promise<SearchResult>;
  /** The true nearest k of each question. Only an exact scan knows them. */
  trueHits(input: { questions: Vectors; k: number }): Promise<Hit[][]>;
  benchmark(input: BenchmarkInput, run: Run): Promise<Benchmark>;
  anatomy(): Promise<Anatomy>;
  /** The map of the vectors. */
  project(): Promise<Projection>;
  /** Made-up questions, each near one of the vectors. */
  questionsNear(input: { count: number; seed: number }): Promise<Vectors>;
};

/** A recipe may report progress for every single vector; this often is enough to draw it. */
const PROGRESS_EVERY_MS = 50;
/** Long enough for a page to draw once. On its own thread, a build holds it still until it is done. */
const DRAW_FIRST_MS = 30;

export function createEngine(): Engine {
  let held: { index: BuiltIndex; vectors: Vectors } | null = null;
  const built = () => {
    if (!held) throw new Error("nothing has been built yet");
    return held;
  };
  return {
    async build({ kind, vectors: wanted, params, seed }, { onProgress, signal }) {
      onProgress?.(0);
      await pause(DRAW_FIRST_MS);
      throwIfStopped(signal);
      const vectors = "data" in wanted ? wanted : clusteredVectors(wanted.count, wanted.dim, wanted.clusters, wanted.seed);
      const start = performance.now();
      let told = start;
      const index = recipeFor(kind).build(vectors, params, seed, (done) => {
        throwIfStopped(signal);
        if (performance.now() - told < PROGRESS_EVERY_MS) return;
        told = performance.now();
        onProgress?.(done);
      });
      const buildMs = performance.now() - start;
      held = { index, vectors };
      const { count, dim, bytes, keepsVectors } = index;
      return { params: index.params, count, dim, bytes, keepsVectors, buildMs };
    },
    search: async ({ query, k, options }) => built().index.search(query, k, options),
    trueHits: async ({ questions, k }) => Array.from({ length: questions.count }, (_, i) => trueNearest(built().index, row(questions, i), k)),
    benchmark: async (input, run) => benchmark(built().index, input, run),
    anatomy: async () => built().index.anatomy(),
    project: async () => project2d(built().vectors, 1),
    questionsNear: async ({ count, seed }) => queriesNear(built().vectors, count, seed),
  };
}

/** What goes to a worker: a piece of work, or word that an earlier one should stop. */
export type Message = { call: number; work: keyof Engine; input: unknown } | { call: number; stop: true };

/** What comes back. The first of all says only that the worker has started. */
export type Reply =
  | { call: 0; started: true }
  | { call: number; progress: number }
  | { call: number; value: unknown }
  | { call: number; error: string };

/** Has an engine do what the messages at this end of a channel ask for: a worker's own scope, or a port. */
export function serve(port: {
  onmessage: ((event: MessageEvent<Message>) => void) | null;
  postMessage(message: Reply): void;
}): void {
  const engine = createEngine();
  const running = new Map<number, AbortController>();
  port.onmessage = async ({ data }) => {
    const { call } = data;
    if ("stop" in data) return running.get(call)?.abort();
    const stop = new AbortController();
    running.set(call, stop);
    try {
      const work = engine[data.work] as (input: unknown, run: Run) => Promise<unknown>;
      const value = await work(data.input, { signal: stop.signal, onProgress: (progress) => port.postMessage({ call, progress }) });
      port.postMessage({ call, value });
    } catch (error) {
      port.postMessage({ call, error: error instanceof Error ? error.message : String(error) });
    } finally {
      running.delete(call);
    }
  };
  port.postMessage({ call: 0, started: true });
}
